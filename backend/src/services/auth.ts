import { autoApproveKyc } from '../lib/flags.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Device, Otp, OtpChannel, SecurityTicket, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { p256PublicKeyFromX963, sha256Hex, verifyP256Der } from '../lib/crypto.js';
import { assertDeliverableEmail, isPlaceholderEmail } from '../lib/email-validator.js';
import { AppError } from '../lib/errors.js';
import { sameName } from '../lib/names.js';
import { hashPassword as scryptHash, isScryptHash, verifyPassword as scryptVerify, verifyPasswordSync } from '../lib/password.js';
import { KeyedMutex, type ServiceDeps } from './deps.js';
import { FACE_MISMATCH_MESSAGE, FACE_PENDING_MESSAGE, FaceVerifier, IDENTITY_LOCKED_MESSAGE, isFaceRequired } from './identity.js';
import { assertNotFrozen } from './runtime-config.js';

export interface AuthSessionResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  deviceId: string;
  user: User;
}

export interface AccessClaims {
  userId: string;
  deviceId: string;
  sessionFamilyId: string;
}

export interface ContactOtpRequestResult {
  otpId: string;
  channel: OtpChannel;
  maskedDestination: string;
  expiresAt: Date;
  emailOtpAvailable: boolean;
}

export interface StepUpChallenge {
  ticketId: string;
  phoneMasked: string;
  emailMasked: string;
  requiresFace: boolean;
  /** false si el correo es un marcador de posición o no hay proveedor de correo: solo se exige el código del celular. */
  requiresEmail: boolean;
  expiresAt: Date;
}

export type PasswordLoginResult = { kind: 'session'; session: AuthSessionResult } | { kind: 'step_up'; stepUp: StepUpChallenge };

export type StepUpVerifyResult =
  | { kind: 'session'; session: AuthSessionResult }
  | { kind: 'face'; face: { ticketId: string; token: string; levelName: string } };

const DEV_OTP_CODE = '123456';
export const STEP_UP_TTL_MS = 10 * 60_000;
export const STEP_UP_MAX_ATTEMPTS = 5;
/** Envío inicial + 3 reenvíos. */
export const STEP_UP_MAX_SENDS = 4;
export const STEP_UP_RESEND_COOLDOWN_MS = 30_000;
/** Bloqueo por cuenta: tras N fallos de contraseña/PIN (o de códigos del step-up) la cuenta se bloquea LOCK_MS. */
export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_LOCK_MS = 15 * 60_000;
/** Throttle de envíos de OTP por celular (costo SMS/WhatsApp): máx. por hora y separación mínima entre envíos. */
export const OTP_SEND_MAX_PER_HOUR = 5;
export const OTP_SEND_MIN_INTERVAL_MS = 30_000;
const OTP_SEND_WINDOW_MS = 3_600_000;
/** Tope de entradas de los mapas en memoria (anti-crecimiento por claves controladas por el atacante). */
const MEMORY_MAP_CAP = 10_000;
const STEP_UP_EXPIRED_MESSAGE = 'Tu verificación venció. Por seguridad, inicia sesión de nuevo.';
const ACCOUNT_EXISTS_MESSAGE = 'Ya tienes una cuenta con este celular. Ingresa con tu contraseña o recupérala.';

export class AuthService {
  private readonly jwtKey: Uint8Array;
  private readonly face: FaceVerifier;

  /** Envíos de OTP por celular (marcas de tiempo, ms). En memoria del proceso: con varias instancias, mover a Redis/PostgreSQL. */
  private readonly otpSends = new Map<string, number[]>();
  /** Fallos de login de celulares inexistentes: misma política de bloqueo que cuentas reales (no enumerar usuarios). */
  private readonly unknownLogins = new Map<string, { fails: number; lockedUntil: number }>();
  /** Tickets señuelo de recuperación para celulares inexistentes (misma forma de respuesta que un ticket real). */
  private readonly decoyTickets = new Map<string, { attempts: number; sends: number; lastSentAt: number; expiresAt: number }>();
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly d: ServiceDeps,
    private readonly mutex: KeyedMutex = new KeyedMutex(),
  ) {
    this.jwtKey = new TextEncoder().encode(d.config.JWT_SECRET);
    this.face = new FaceVerifier(d);
  }

  private hashOtp(otpId: string, code: string): string {
    return createHmac('sha256', this.d.config.JWT_SECRET).update(`${otpId}:${code}`).digest('hex');
  }

  /** Esquema ANTIGUO (HMAC-SHA256 hex). Solo para verificar hashes heredados y para flujos síncronos de Empresas/recaudadores. */
  private hashPassword(userId: string, password: string): string {
    return createHmac('sha256', this.d.config.JWT_SECRET).update(`${userId}:${password}`).digest('hex');
  }

  /** Hash para contraseñas NUEVAS o cambiadas: scrypt con sal propia (`scrypt$N$r$p$salt$hash`, lib/password.ts). */
  private newPasswordHash(password: string): Promise<string> {
    return scryptHash(password);
  }

  private legacyMatches(userId: string, stored: string, password: string): boolean {
    const expected = Buffer.from(stored, 'hex');
    const actual = Buffer.from(this.hashPassword(userId, password), 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  /** Costo de una verificación scrypt contra un hash señuelo (igualar tiempos de rutas sin hash scrypt real). */
  private async dummyScryptVerify(password: string): Promise<void> {
    this.dummyHash ??= scryptHash('cuypay-dummy-password-for-timing');
    await scryptVerify(password, await this.dummyHash);
  }

  /**
   * Verifica la contraseña guardada aceptando ambos formatos (scrypt nuevo o HMAC antiguo).
   * Todos los caminos fallidos cuestan ~1 scrypt para no filtrar el formato ni la existencia de la cuenta por tiempo.
   */
  private async verifyStoredPassword(user: User, password: string): Promise<boolean> {
    const stored = user.passwordHash;
    if (!stored) return false;
    if (isScryptHash(stored)) return scryptVerify(password, stored);
    const ok = this.legacyMatches(user.id, stored, password);
    if (!ok) await this.dummyScryptVerify(password);
    return ok;
  }

  private lockedError(untilMs: number): AppError {
    const retryAfterSeconds = Math.max(1, Math.ceil((untilMs - this.d.clock.now().getTime()) / 1000));
    return new AppError(
      'RATE_LIMITED',
      `Demasiados intentos fallidos. Intenta de nuevo en ${Math.ceil(retryAfterSeconds / 60)} min o recupera tu contraseña.`,
      { retryAfterSeconds },
    );
  }

  /** Lee-modifica-escribe el usuario bajo el mutex de contadores (relee para no pisar otros cambios). */
  private async mutateUser(userId: string, fn: (u: User) => void): Promise<User | null> {
    const u = await this.d.repos.users.byId(userId);
    if (!u) return null;
    fn(u);
    await this.d.repos.users.update(u);
    return u;
  }

  private withUserLock<T>(userId: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(`authctr:${userId}`, fn);
  }

  private trimMap<V>(m: Map<string, V>): void {
    while (m.size > MEMORY_MAP_CAP) {
      const first = m.keys().next();
      if (first.done) break;
      m.delete(first.value);
    }
  }

  /**
   * Throttle de envíos de OTP por celular (`key` = celular, o `forgot:<celular>` para la recuperación): mínimo 30 s entre envíos y máximo 5 por hora.
   * Sincrónico (sin awaits entre chequeo y registro) → atómico dentro del proceso.
   * Se aplica igual exista o no la cuenta (no enumera usuarios).
   */
  private consumeOtpSendSlot(key: string): void {
    const nowMs = this.d.clock.now().getTime();
    const recent = (this.otpSends.get(key) ?? []).filter((t) => nowMs - t < OTP_SEND_WINDOW_MS);
    const last = recent[recent.length - 1];
    if (last !== undefined && nowMs - last < OTP_SEND_MIN_INTERVAL_MS) {
      const retryAfterSeconds = Math.ceil((OTP_SEND_MIN_INTERVAL_MS - (nowMs - last)) / 1000);
      throw new AppError('RATE_LIMITED', 'Espera unos segundos antes de pedir un nuevo código.', { retryAfterSeconds });
    }
    if (recent.length >= OTP_SEND_MAX_PER_HOUR) {
      const retryAfterSeconds = Math.ceil((recent[0]! + OTP_SEND_WINDOW_MS - nowMs) / 1000);
      throw new AppError('RATE_LIMITED', 'Superaste el número de códigos por hora. Intenta de nuevo más tarde.', { retryAfterSeconds });
    }
    recent.push(nowMs);
    this.otpSends.delete(key); // reinserta al final: el recorte elimina primero los más antiguos
    this.otpSends.set(key, recent);
    this.trimMap(this.otpSends);
  }

  private generatePhoneOtpCode(): string {
    const isMockOtp = this.d.config.OTP_PROVIDER_MODE === 'mock';
    return isMockOtp ? DEV_OTP_CODE : String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0');
  }

  private generateEmailOtpCode(): string {
    const isLiveEmail = Boolean(this.d.config.RESEND_API_KEY);
    return !isLiveEmail && this.d.config.OTP_PROVIDER_MODE === 'mock'
      ? DEV_OTP_CODE
      : String(randomBytes(4).readUInt32BE() % 1_000_000).padStart(6, '0');
  }

  static maskPhone(phone: string): string {
    const digits = phone.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('57')) {
      const local = digits.slice(2);
      return `+57 ${local.slice(0, 3)} ••• ${local.slice(6)}`;
    }
    if (phone.length > 7) {
      return `${phone.slice(0, 4)} ••• ${phone.slice(-4)}`;
    }
    return phone;
  }

  static maskEmail(email: string): string {
    const clean = email.trim().toLowerCase();
    const at = clean.indexOf('@');
    if (at <= 1) return clean;
    const local = clean.slice(0, at);
    const domain = clean.slice(at + 1);
    const visiblePrefix = local.slice(0, Math.min(2, local.length));
    const visibleSuffix = local.length > 3 ? local.slice(-1) : '';
    return `${visiblePrefix}•••${visibleSuffix}@${domain}`;
  }

  // ───────────── OTP (WhatsApp / SMS / Correo) ─────────────

  async requestOtp(phone: string) {
    this.consumeOtpSendSlot(phone);
    const now = this.d.clock.now();
    const id = newId('otp', now);
    const code = this.generatePhoneOtpCode();
    const expiresAt = new Date(now.getTime() + this.d.config.OTP_TTL_SECONDS * 1000);
    const record: Otp = {
      id,
      phone,
      purpose: 'auth',
      channel: 'whatsapp',
      verificationMode: 'local',
      codeHash: this.hashOtp(id, code),
      attempts: 0,
      verifiedAt: null,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    };
    await this.d.repos.otps.create(record);
    const dispatch = await this.d.otp.send(phone, code);
    if (dispatch && (dispatch.verificationMode || dispatch.channel)) {
      record.verificationMode = dispatch.verificationMode ?? record.verificationMode;
      record.channel = dispatch.channel ?? record.channel;
      await this.d.repos.otps.update(record);
    }
    return {
      otpId: id,
      expiresAt,
      channel: record.channel ?? 'whatsapp',
    };
  }

  /**
   * Valida un OTP. El intento se cuenta y se guarda ANTES de comparar, y todo se serializa por id de OTP:
   * adivinar en paralelo no evade el límite (cada petición ve el contador ya incrementado por la anterior).
   * Si el código es correcto, el intento se devuelve (solo cuentan los fallos).
   */
  private validateOtpCode(otpRef: Otp, code: string): Promise<Otp> {
    return this.mutex.run(`otp:${otpRef.id}`, async () => {
      const otp = (await this.d.repos.otps.byId(otpRef.id)) ?? otpRef;
      const now = this.d.clock.now();
      if (otp.consumedAt || otp.expiresAt <= now || otp.attempts >= this.d.config.OTP_MAX_ATTEMPTS) {
        throw new AppError('OTP_INVALID', 'Código de verificación inválido o vencido');
      }
      const invalid = () =>
        new AppError('OTP_INVALID', 'Código de verificación inválido o vencido', {
          attemptsLeft: Math.max(0, this.d.config.OTP_MAX_ATTEMPTS - otp.attempts),
        });

      otp.attempts += 1;
      await this.d.repos.otps.update(otp);

      if (otp.verificationMode === 'twilio_verify' && !otp.verifiedAt) {
        const approved = this.d.otp.verifyExternal ? await this.d.otp.verifyExternal(otp.phone, code) : false;
        if (!approved) throw invalid();
        // Fijamos el hash verificado para permitir que el paso final de registro consuma este mismo OTP sin doble consulta a Twilio Verify.
        otp.attempts -= 1;
        otp.verifiedAt = now;
        otp.codeHash = this.hashOtp(otp.id, code);
        otp.verificationMode = 'local';
        await this.d.repos.otps.update(otp);
        return otp;
      }

      const a = Buffer.from(otp.codeHash, 'hex');
      const b = Buffer.from(this.hashOtp(otp.id, code), 'hex');
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw invalid();

      otp.attempts -= 1;
      if (!otp.verifiedAt) otp.verifiedAt = now;
      await this.d.repos.otps.update(otp);
      return otp;
    });
  }

  private async verifyOtp(otpId: string, phone: string, code: string): Promise<Otp> {
    const otp = await this.d.repos.otps.byId(otpId);
    if (!otp || otp.phone !== phone || (otp.purpose && otp.purpose !== 'auth')) {
      throw new AppError('OTP_INVALID', 'Código OTP inválido o vencido');
    }
    return this.validateOtpCode(otp, code);
  }

  /** Pre-verifica el código de WhatsApp inmediatamente en la pantalla de OTP del onboarding. */
  async preVerifyOtp(input: { otpId: string; phone: string; otpCode: string }) {
    const otp = await this.verifyOtp(input.otpId, input.phone, input.otpCode);
    return {
      verified: true,
      otpId: otp.id,
      phone: otp.phone,
    };
  }

  // ───────────── Registro y perfil ─────────────

  static isPlaceholderEmail(raw?: string | null): boolean {
    return isPlaceholderEmail(raw);
  }

  async register(input: {
    otpId: string;
    otpCode: string;
    phone: string;
    email: string;
    firstName: string;
    lastName: string;
    country: 'CO';
    deviceName: string;
    devicePublicKey: string;
    password?: string;
  }): Promise<AuthSessionResult> {
    // 1) Validar la clave y verificar el OTP primero (sin marcarlo consumido aún).
    p256PublicKeyFromX963(input.devicePublicKey);
    const otp = await this.verifyOtp(input.otpId, input.phone, input.otpCode);

    // 1b) Una cuenta cerrada definitivamente permanece en custodia legal (10 años) y no puede reabrirse ni resetear historial.
    const existing = await this.d.repos.users.byPhone(input.phone);
    if (existing?.deletedAt) {
      this.d.logger.warn({ security: 'register_closed_account', userId: existing.id }, 'register blocked: closed account in legal retention');
      throw new AppError(
        'FORBIDDEN',
        'Esta cuenta fue cerrada definitivamente y su historial permanece en custodia legal de cumplimiento (10 años). No es posible crear una cuenta nueva con estos datos; escribe a cumplimiento@neolatam.com si necesitas asistencia.',
        { code: 'ACCOUNT_CLOSED' },
      );
    }
    // Una cuenta protegida (con contraseña o KYC aprobado) no se re-enrola con solo un OTP de WhatsApp:
    // debe ingresar con contraseña (step-up de dispositivo nuevo) o recuperarla. Se corta antes de consumir el OTP.
    const isDemoAccount =
      this.d.config.PROVIDERS_MODE !== 'live' &&
      existing?.email === 'ana.gomez@demo.cuypay.com' &&
      !existing.passwordHash;
    if (existing && !isDemoAccount && (existing.passwordHash || existing.kycStatus === 'approved')) {
      this.d.logger.warn({ security: 'register_existing_account', userId: existing.id }, 'register blocked: account exists');
      throw new AppError('ACCOUNT_EXISTS', ACCOUNT_EXISTS_MESSAGE);
    }

    // 2) Validar que el correo exista antes de consumir el OTP (así un typo en el correo permite corregir y reintentar).
    const rawEmail = input.email.trim().toLowerCase();
    const isLive = this.d.config.PROVIDERS_MODE === 'live';
    const normalizedEmail = AuthService.isPlaceholderEmail(rawEmail)
      ? `pendiente+${input.phone.replace(/\D/g, '')}@pendiente.neolatam.com`
      : await assertDeliverableEmail(rawEmail, { isLive });

    if (!existing) {
      const existingByEmail = await this.d.repos.users.byEmail(normalizedEmail);
      if (existingByEmail?.deletedAt) {
        this.d.logger.warn({ security: 'register_closed_account_email', userId: existingByEmail.id }, 'register blocked: closed account email');
        throw new AppError(
          'FORBIDDEN',
          'Este correo pertenece a una cuenta cerrada definitivamente en custodia legal de cumplimiento (10 años). Escribe a cumplimiento@neolatam.com si necesitas asistencia.',
          { code: 'ACCOUNT_CLOSED' },
        );
      }
    }

    // 3) Marcar el OTP como consumido una vez validados los datos de entrada.
    const now = this.d.clock.now();
    otp.consumedAt = now;
    await this.d.repos.otps.update(otp);
    const cleanFirst = input.firstName.trim();
    const cleanLast = input.lastName.trim();

    let user = await this.d.repos.users.byPhone(input.phone);
    let created = false;
    if (user) {
      await assertNotFrozen(this.d, user.id);
      let userChanged = false;
      if (!user.phoneVerifiedAt) {
        user.phoneVerifiedAt = now;
        userChanged = true;
      }
      if (input.password) {
        user.passwordHash = await this.newPasswordHash(input.password);
        userChanged = true;
      }
      if (!AuthService.isPlaceholderEmail(rawEmail) && normalizedEmail !== user.email) {
        const other = await this.d.repos.users.byEmail(normalizedEmail);
        if (!other || other.id === user.id) {
          user.email = normalizedEmail;
          userChanged = true;
        }
      }
      // Tras el KYC aprobado el nombre es el del documento (Sumsub) y no se reescribe desde la app.
      const identityLocked = user.kycStatus === 'approved';
      if (!identityLocked && cleanFirst && cleanFirst.toLowerCase() !== 'usuario' && cleanFirst !== user.firstName) {
        user.firstName = cleanFirst;
        userChanged = true;
      }
      if (!identityLocked && cleanLast && cleanLast.toLowerCase() !== 'cuypay' && cleanLast !== user.lastName) {
        user.lastName = cleanLast;
        userChanged = true;
      }
      if (userChanged) {
        user.updatedAt = now;
        await this.d.repos.users.update(user);
      }
      this.d.logger.warn({ userId: user.id }, 'device re-enrollment via OTP');
    } else {
      const byEmail = await this.d.repos.users.byEmail(normalizedEmail);
      if (byEmail) throw new AppError('VALIDATION_ERROR', 'El correo ya está registrado', { field: 'email' });
      const userId = newId('usr', now);
      user = {
        id: userId,
        phone: input.phone,
        email: normalizedEmail,
        firstName: cleanFirst,
        lastName: cleanLast,
        country: 'CO',
        kycStatus: autoApproveKyc() ? 'approved' : 'not_started',
        tier: autoApproveKyc() ? 'full' : 'basic',
        passwordHash: input.password ? await this.newPasswordHash(input.password) : undefined,
        phoneVerifiedAt: now,
        emailVerifiedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.d.repos.users.create(user);
      created = true;
    }
    const device: Device = {
      id: newId('dev', now),
      userId: user.id,
      name: input.deviceName.trim(),
      publicKey: input.devicePublicKey.trim(),
      createdAt: now,
      lastUsedAt: now,
      revokedAt: null,
      // Re-enrolamiento de una cuenta existente: mismo enfriamiento que un dispositivo nuevo.
      cooldownFrom: created ? null : now,
    };
    await this.d.repos.devices.create(device);
    if (created) await this.d.events.publish({ type: 'customer.created', user });
    await this.d.events.publish({ type: 'device.created', device });
    if (!created) await this.notifyNewDevice(user, device);
    return this.issueSession(user, device, newId('sfm', now));
  }

  /**
   * Solicita un código de confirmación por WhatsApp (o por correo vía Resend cuando se elige `email`)
   * antes de actualizar el celular o el correo electrónico desde el perfil del cliente.
   */
  async requestContactChangeOtp(
    userId: string,
    input: { phone?: string; email?: string; channel?: 'whatsapp' | 'email' },
  ): Promise<ContactOtpRequestResult> {
    const user = await this.d.repos.users.byId(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Usuario no encontrado');
    await assertNotFrozen(this.d, user.id);

    const isLive = this.d.config.PROVIDERS_MODE === 'live';
    const cleanPhone = input.phone?.trim();
    const cleanEmail = input.email !== undefined ? await assertDeliverableEmail(input.email, { isLive }) : undefined;

    if (cleanPhone && cleanPhone !== user.phone) {
      const existingByPhone = await this.d.repos.users.byPhone(cleanPhone);
      if (existingByPhone && existingByPhone.id !== user.id) {
        throw new AppError('VALIDATION_ERROR', 'Este número de celular ya está asociado a otra cuenta', { field: 'phone' });
      }
    }

    if (cleanEmail && cleanEmail !== user.email) {
      const existingByEmail = await this.d.repos.users.byEmail(cleanEmail);
      if (existingByEmail && existingByEmail.id !== user.id) {
        throw new AppError('VALIDATION_ERROR', 'Este correo electrónico ya está asociado a otra cuenta', { field: 'email' });
      }
    }

    const phoneChanged = Boolean(cleanPhone && cleanPhone !== user.phone);
    const emailChanged = Boolean(cleanEmail && cleanEmail !== user.email);
    const verifyCurrentEmail = Boolean(cleanEmail && cleanEmail === user.email && !user.emailVerifiedAt && input.channel === 'email');

    if (!phoneChanged && !emailChanged && !verifyCurrentEmail) {
      throw new AppError('VALIDATION_ERROR', 'Ingresa un número de celular o correo nuevo para enviar el código de confirmación.');
    }

    const now = this.d.clock.now();
    const id = newId('otp', now);
    const expiresAt = new Date(now.getTime() + this.d.config.OTP_TTL_SECONDS * 1000);
    const emailOtpAvailable = Boolean(this.d.emailOtp?.isConfigured);

    // Si cambia el celular, SIEMPRE enviamos el código por WhatsApp al nuevo celular para confirmar que el cliente lo controla.
    if (phoneChanged) {
      const code = this.generatePhoneOtpCode();
      const record: Otp = {
        id,
        phone: cleanPhone!,
        email: cleanEmail ?? null,
        userId: user.id,
        purpose: 'contact_change',
        channel: 'whatsapp',
        verificationMode: 'local',
        codeHash: this.hashOtp(id, code),
        attempts: 0,
        verifiedAt: null,
        expiresAt,
        consumedAt: null,
        createdAt: now,
      };
      await this.d.repos.otps.create(record);
      const dispatch = await this.d.otp.send(cleanPhone!, code);
      if (dispatch && (dispatch.verificationMode || dispatch.channel)) {
        record.verificationMode = dispatch.verificationMode ?? record.verificationMode;
        record.channel = dispatch.channel ?? record.channel;
        await this.d.repos.otps.update(record);
      }
      return {
        otpId: id,
        channel: record.channel ?? 'whatsapp',
        maskedDestination: AuthService.maskPhone(cleanPhone!),
        expiresAt,
        emailOtpAvailable,
      };
    }

    // Si solo cambia (o verifica) el correo: por defecto se confirma por WhatsApp al celular del cliente,
    // o por correo (Resend) si el cliente seleccionó `channel === 'email'`.
    if (input.channel === 'email') {
      if (!this.d.emailOtp?.isConfigured) {
        throw new AppError(
          'PROVIDER_ERROR',
          'El envío de códigos al correo aún no está habilitado. Confirma el cambio usando el código por WhatsApp.',
          { provider: 'resend' },
        );
      }
      const targetEmail = cleanEmail ?? user.email;
      const code = this.generateEmailOtpCode();
      const record: Otp = {
        id,
        phone: user.phone,
        email: targetEmail,
        userId: user.id,
        purpose: verifyCurrentEmail && !emailChanged ? 'email_verify' : 'contact_change',
        channel: 'email',
        verificationMode: 'local',
        codeHash: this.hashOtp(id, code),
        attempts: 0,
        verifiedAt: null,
        expiresAt,
        consumedAt: null,
        createdAt: now,
      };
      await this.d.repos.otps.create(record);
      await this.d.emailOtp.sendEmailOtp({
        email: targetEmail,
        code,
        purpose: emailChanged ? 'change_contact' : 'verify_email',
        firstName: user.firstName,
      });
      return {
        otpId: id,
        channel: 'email',
        maskedDestination: AuthService.maskEmail(targetEmail),
        expiresAt,
        emailOtpAvailable,
      };
    }

    // Confirmación del cambio de correo mediante código enviado al WhatsApp registrado del cliente.
    const code = this.generatePhoneOtpCode();
    const record: Otp = {
      id,
      phone: user.phone,
      email: cleanEmail ?? null,
      userId: user.id,
      purpose: 'contact_change',
      channel: 'whatsapp',
      verificationMode: 'local',
      codeHash: this.hashOtp(id, code),
      attempts: 0,
      verifiedAt: null,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    };
    await this.d.repos.otps.create(record);
    const dispatch = await this.d.otp.send(user.phone, code);
    if (dispatch && (dispatch.verificationMode || dispatch.channel)) {
      record.verificationMode = dispatch.verificationMode ?? record.verificationMode;
      record.channel = dispatch.channel ?? record.channel;
      await this.d.repos.otps.update(record);
    }
    return {
      otpId: id,
      channel: record.channel ?? 'whatsapp',
      maskedDestination: AuthService.maskPhone(user.phone),
      expiresAt,
      emailOtpAvailable,
    };
  }

  async confirmContactUpdate(
    userId: string,
    input: {
      otpId: string;
      otpCode: string;
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
    },
  ): Promise<User> {
    const user = await this.d.repos.users.byId(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Usuario no encontrado');
    await assertNotFrozen(this.d, user.id);

    const otp = await this.d.repos.otps.byId(input.otpId);
    if (!otp || otp.userId !== user.id || (otp.purpose !== 'contact_change' && otp.purpose !== 'email_verify')) {
      throw new AppError('OTP_INVALID', 'Código de verificación inválido o vencido');
    }

    const requestedPhone = input.phone?.trim();
    if (requestedPhone && requestedPhone !== user.phone) {
      if (otp.phone !== requestedPhone || otp.channel === 'email') {
        throw new AppError('OTP_INVALID', 'Para cambiar tu número debes confirmar el código enviado por WhatsApp al nuevo celular.');
      }
    }

    const requestedEmail = input.email?.trim().toLowerCase();
    if (requestedEmail && requestedEmail !== user.email.toLowerCase() && (!otp.email || otp.email.toLowerCase() !== requestedEmail)) {
      throw new AppError('OTP_INVALID', 'El código ingresado no corresponde al nuevo correo electrónico.');
    }

    // Antes de consumir el código: un nombre bloqueado no debe quemar el OTP.
    AuthService.assertNameEditable(user, input);
    const verifiedOtp = await this.validateOtpCode(otp, input.otpCode);

    const now = this.d.clock.now();
    verifiedOtp.consumedAt = now;
    await this.d.repos.otps.update(verifiedOtp);

    const updated = await this.applyProfileFields(user, {
      firstName: input.firstName,
      lastName: input.lastName,
      email: input.email ?? otp.email ?? undefined,
      phone: requestedPhone ?? (otp.phone !== user.phone ? otp.phone : undefined),
      verifiedViaChannel: otp.channel ?? 'whatsapp',
    });

    return updated;
  }

  async updateProfile(
    userId: string,
    input: {
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      otpId?: string;
      otpCode?: string;
    },
  ): Promise<User> {
    if (input.otpId && input.otpCode) {
      return this.confirmContactUpdate(userId, {
        otpId: input.otpId,
        otpCode: input.otpCode,
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        phone: input.phone,
      });
    }

    const user = await this.d.repos.users.byId(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Usuario no encontrado');
    await assertNotFrozen(this.d, user.id);

    const phoneChanging = input.phone !== undefined && input.phone.trim() !== user.phone;
    const emailChanging = input.email !== undefined && input.email.trim().toLowerCase() !== user.email.toLowerCase();

    if ((phoneChanging || emailChanging) && (this.d.config.OTP_PROVIDER_MODE !== 'mock' || this.d.config.PROVIDERS_MODE === 'live')) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Confirma el código de seguridad enviado por WhatsApp para cambiar tu celular o correo electrónico.',
        { otpRequired: true },
      );
    }

    return this.applyProfileFields(user, input);
  }

  /** IDENTITY_LOCKED si se intenta cambiar el nombre de un cliente con KYC aprobado. */
  static assertNameEditable(user: User, input: { firstName?: string; lastName?: string }): void {
    if (user.kycStatus !== 'approved') return;
    const firstDiffers = input.firstName !== undefined && !sameName(input.firstName, user.firstName);
    const lastDiffers = input.lastName !== undefined && !sameName(input.lastName, user.lastName);
    if (firstDiffers || lastDiffers) {
      throw new AppError('IDENTITY_LOCKED', IDENTITY_LOCKED_MESSAGE, { field: firstDiffers ? 'firstName' : 'lastName' });
    }
  }

  private async applyProfileFields(
    user: User,
    input: {
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      verifiedViaChannel?: OtpChannel;
    },
  ): Promise<User> {
    const now = this.d.clock.now();
    const isLive = this.d.config.PROVIDERS_MODE === 'live';
    let contactChanged = false;

    // Identidad verificada: con KYC aprobado el nombre viene del documento (Sumsub) y no se edita.
    if (user.kycStatus === 'approved') {
      AuthService.assertNameEditable(user, input);
      input = { ...input, firstName: undefined, lastName: undefined };
    }

    if (input.email !== undefined) {
      const cleanEmail = await assertDeliverableEmail(input.email, { isLive });
      if (cleanEmail !== user.email) {
        const existingByEmail = await this.d.repos.users.byEmail(cleanEmail);
        if (existingByEmail && existingByEmail.id !== user.id) {
          throw new AppError('VALIDATION_ERROR', 'Este correo electrónico ya está asociado a otra cuenta', { field: 'email' });
        }
        user.email = cleanEmail;
        user.emailVerifiedAt = input.verifiedViaChannel === 'email' ? now : null;
        contactChanged = true;
      } else if (input.verifiedViaChannel === 'email' && !user.emailVerifiedAt) {
        user.emailVerifiedAt = now;
      }
    }

    if (input.phone !== undefined) {
      const cleanPhone = input.phone.trim();
      if (cleanPhone !== user.phone) {
        const existingByPhone = await this.d.repos.users.byPhone(cleanPhone);
        if (existingByPhone && existingByPhone.id !== user.id) {
          throw new AppError('VALIDATION_ERROR', 'Este número de celular ya está asociado a otra cuenta', { field: 'phone' });
        }
        user.phone = cleanPhone;
        if (input.verifiedViaChannel === 'whatsapp' || input.verifiedViaChannel === 'sms') {
          user.phoneVerifiedAt = now;
        }
        contactChanged = true;
      } else if ((input.verifiedViaChannel === 'whatsapp' || input.verifiedViaChannel === 'sms') && !user.phoneVerifiedAt) {
        user.phoneVerifiedAt = now;
      }
    }

    if (input.firstName !== undefined) {
      const cleanFirst = input.firstName.trim();
      if (cleanFirst.toLowerCase() === 'usuario') {
        throw new AppError('VALIDATION_ERROR', 'Ingresa tu nombre real', { field: 'firstName' });
      }
      if (cleanFirst !== user.firstName) {
        user.firstName = cleanFirst;
        contactChanged = true;
      }
    }

    if (input.lastName !== undefined) {
      const cleanLast = input.lastName.trim();
      if (cleanLast.toLowerCase() === 'cuypay') {
        throw new AppError('VALIDATION_ERROR', 'Ingresa tu apellido real', { field: 'lastName' });
      }
      if (cleanLast !== user.lastName) {
        user.lastName = cleanLast;
        contactChanged = true;
      }
    }

    user.updatedAt = now;
    await this.d.repos.users.update(user);

    if (contactChanged) {
      const kycRec = await this.d.repos.kyc.byUser(user.id);
      if (kycRec?.providerCardHolderId) {
        await this.d.repos.kyc.upsert({
          ...kycRec,
          providerCardHolderId: null,
          updatedAt: now,
        });
      }
    }

    return user;
  }

  // ───────────── Login con contraseña ─────────────

  /**
   * Verifica la contraseña con bloqueo por cuenta (N fallos → LOCK_MS; el contador se reinicia con un éxito).
   * Debe ejecutarse dentro de `withUserLock(userId)`. Un hash HMAC antiguo válido se migra a scrypt en el acto.
   * Devuelve el usuario fresco (con contadores/hash actualizados).
   */
  private async verifyPasswordWithLockout(userId: string, password: string, wrong: () => AppError): Promise<User> {
    const first = await this.d.repos.users.byId(userId);
    if (!first || !first.passwordHash) throw wrong();
    const lockedUntil = first.loginLockedUntil ? new Date(first.loginLockedUntil).getTime() : 0;
    if (lockedUntil > this.d.clock.now().getTime()) throw this.lockedError(lockedUntil);

    const ok = await this.verifyStoredPassword(first, password);
    const now = this.d.clock.now();

    if (!ok) {
      let lockUntilMs = 0;
      await this.mutateUser(userId, (u) => {
        const expired = u.loginLockedUntil && new Date(u.loginLockedUntil).getTime() <= now.getTime();
        const fails = (expired ? 0 : u.loginFailedAttempts ?? 0) + 1;
        if (fails >= LOGIN_MAX_FAILED_ATTEMPTS) {
          lockUntilMs = now.getTime() + LOGIN_LOCK_MS;
          u.loginFailedAttempts = 0;
          u.loginLockedUntil = new Date(lockUntilMs);
        } else {
          u.loginFailedAttempts = fails;
          u.loginLockedUntil = null;
        }
      });
      if (lockUntilMs) {
        this.d.logger.warn({ security: 'login_locked', userId }, 'password attempts exhausted: account locked');
        throw this.lockedError(lockUntilMs);
      }
      throw wrong();
    }

    // Éxito: reinicia contadores y re-hashea a scrypt si el hash guardado es del esquema antiguo.
    const needsRehash = !isScryptHash(first.passwordHash);
    const newHash = needsRehash ? await this.newPasswordHash(password) : null;
    const dirty = needsRehash || Boolean(first.loginFailedAttempts) || Boolean(first.loginLockedUntil);
    if (!dirty) return first;
    const fresh = await this.mutateUser(userId, (u) => {
      u.loginFailedAttempts = 0;
      u.loginLockedUntil = null;
      if (newHash && u.passwordHash === first.passwordHash) {
        u.passwordHash = newHash;
        u.updatedAt = now;
      }
    });
    return fresh ?? first;
  }

  /** Login con celular inexistente: mismo tiempo, mismo error y mismo bloqueo por celular que una cuenta real. */
  private async rejectUnknownLogin(phone: string, password: string): Promise<never> {
    const nowMs = this.d.clock.now().getTime();
    let entry = this.unknownLogins.get(phone);
    if (entry && entry.lockedUntil > nowMs) throw this.lockedError(entry.lockedUntil);
    if (entry && entry.lockedUntil !== 0) entry = undefined; // bloqueo vencido
    await this.dummyScryptVerify(password);
    const fails = (entry?.fails ?? 0) + 1;
    this.unknownLogins.delete(phone);
    if (fails >= LOGIN_MAX_FAILED_ATTEMPTS) {
      const lockedUntil = nowMs + LOGIN_LOCK_MS;
      this.unknownLogins.set(phone, { fails: 0, lockedUntil });
      this.trimMap(this.unknownLogins);
      throw this.lockedError(lockedUntil);
    }
    this.unknownLogins.set(phone, { fails, lockedUntil: 0 });
    this.trimMap(this.unknownLogins);
    throw new AppError('UNAUTHORIZED', 'Celular o contraseña incorrectos');
  }

  /**
   * Login con contraseña. Dispositivo conocido (llave pública activa) → sesión inmediata.
   * Dispositivo nuevo o sin llave → NO se crea dispositivo ni sesión: se abre un step-up (lst_) con
   * código al celular (WhatsApp/SMS) + código al correo y, si aplica, verificación con rostro (Sumsub).
   */
  async loginWithPassword(input: {
    phone: string;
    password: string;
    deviceName?: string;
    devicePublicKey?: string;
  }): Promise<PasswordLoginResult> {
    const found = await this.d.repos.users.byPhone(input.phone);
    // Celular inexistente o cuenta eliminada: mismo costo (scrypt señuelo), mismo error y mismo bloqueo.
    if (!found || found.deletedAt) await this.rejectUnknownLogin(input.phone, input.password);
    const knownId = found!.id;

    let user: User = found!;
    let pendingPasswordHash: string | null = null;
    if (!found!.passwordHash) {
      // Migración suave: si el usuario se registró antes del soporte de contraseña, la fijamos en este
      // primer login — pero solo cuando el dispositivo está demostrado (conocido o step-up completo).
      pendingPasswordHash = await this.newPasswordHash(input.password);
    } else {
      user = await this.withUserLock(knownId, () =>
        this.verifyPasswordWithLockout(knownId, input.password, () => new AppError('UNAUTHORIZED', 'Celular o contraseña incorrectos')),
      );
    }
    await assertNotFrozen(this.d, user.id);

    const now = this.d.clock.now();
    const trimmedPubKey = input.devicePublicKey?.trim() || null;
    if (trimmedPubKey) {
      p256PublicKeyFromX963(trimmedPubKey);
      const existingDevices = await this.d.repos.devices.listByUser(user.id);
      const device = existingDevices.find((d: Device) => !d.revokedAt && d.publicKey === trimmedPubKey);
      if (device) {
        if (pendingPasswordHash) {
          user.passwordHash = pendingPasswordHash;
          user.updatedAt = now;
          await this.d.repos.users.update(user);
        }
        device.lastUsedAt = now;
        await this.d.repos.devices.update(device);
        return { kind: 'session', session: await this.issueSession(user, device, newId('sfm', now)) };
      }
    }

    // Cuenta aislada de revisión Apple App Review: permite ingresar desde un iPhone nuevo de Apple
    // sin depender de WhatsApp colombiano ni Sumsub facial (solo activa si coincide con APPLE_REVIEW_PHONE).
    const configuredReviewPhone = this.d.config.APPLE_REVIEW_PHONE?.trim();
    if (
      user.isAppReviewAccount &&
      configuredReviewPhone &&
      this.d.config.APPLE_REVIEW_PASSWORD &&
      user.phone === configuredReviewPhone
    ) {
      const reviewDevice: Device = {
        id: newId('dev', now),
        userId: user.id,
        name: input.deviceName?.trim() || 'App Review iPhone',
        publicKey: trimmedPubKey ?? 'app-review-device',
        createdAt: now,
        lastUsedAt: now,
        revokedAt: null,
      };
      await this.d.repos.devices.create(reviewDevice);
      return { kind: 'session', session: await this.issueSession(user, reviewDevice, newId('sfm', now)) };
    }

    const stepUp = await this.createStepUp(user, {
      deviceName: input.deviceName,
      devicePublicKey: trimmedPubKey,
      pendingPasswordHash,
    });
    return { kind: 'step_up', stepUp };
  }

  /**
   * Recuperación de contraseña: abre siempre el step-up completo (códigos celular + correo y rostro
   * si aplica), aunque el dispositivo ya esté vinculado. La nueva contraseña se guarda hasheada en el
   * ticket y solo se aplica al completar el reto.
   */
  async forgotPassword(input: {
    phone: string;
    newPassword: string;
    deviceName?: string;
    devicePublicKey?: string;
  }): Promise<StepUpChallenge> {
    // Respuesta uniforme: el throttle por celular y el costo de hashear aplican igual exista o no la cuenta.
    this.consumeOtpSendSlot(`forgot:${input.phone}`);
    const user = await this.d.repos.users.byPhone(input.phone);
    const pendingPasswordHash = await this.newPasswordHash(input.newPassword);
    if (!user || user.deletedAt) return this.decoyStepUp(input.phone);
    await assertNotFrozen(this.d, user.id);
    // Cuenta con códigos de recuperación agotados: se responde igual que si no existiera (sin enviar nada).
    const stepUpLock = user.stepUpLockedUntil ? new Date(user.stepUpLockedUntil).getTime() : 0;
    if (stepUpLock > this.d.clock.now().getTime()) return this.decoyStepUp(input.phone);

    const trimmedPubKey = input.devicePublicKey?.trim() || null;
    if (trimmedPubKey) p256PublicKeyFromX963(trimmedPubKey);

    return this.createStepUp(user, {
      purpose: 'password_reset',
      deviceName: input.deviceName,
      devicePublicKey: trimmedPubKey,
      pendingPasswordHash,
    });
  }

  private maskedFakeEmail(phone: string): string {
    const digest = createHmac('sha256', this.d.config.JWT_SECRET).update(`decoy-email:${phone}`).digest();
    const letter = (b: number) => String.fromCharCode(97 + (b % 26));
    return `${letter(digest[0]!)}${letter(digest[1]!)}•••${letter(digest[2]!)}@gmail.com`;
  }

  /** Ticket señuelo (celular sin cuenta): misma estructura que un step-up real, sin OTP ni envío. */
  private decoyStepUp(phone: string): StepUpChallenge {
    const now = this.d.clock.now();
    const id = newId('lst', now);
    const expiresAt = new Date(now.getTime() + STEP_UP_TTL_MS);
    this.decoyTickets.set(id, { attempts: 0, sends: 1, lastSentAt: now.getTime(), expiresAt: expiresAt.getTime() });
    this.trimMap(this.decoyTickets);
    const requiresEmail = Boolean(this.d.emailOtp?.isConfigured);
    return {
      ticketId: id,
      phoneMasked: AuthService.maskPhone(phone),
      emailMasked: requiresEmail ? this.maskedFakeEmail(phone) : '',
      requiresFace: false,
      requiresEmail,
      expiresAt,
    };
  }

  /** Devuelve el ticket señuelo vigente, null si no es señuelo; lanza STEP_UP_EXPIRED si venció. */
  private decoyEntry(ticketId: string) {
    const e = this.decoyTickets.get(ticketId);
    if (!e) return null;
    if (e.expiresAt <= this.d.clock.now().getTime()) {
      this.decoyTickets.delete(ticketId);
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    return e;
  }

  // ───────────── Step-up de dispositivo nuevo / recuperación ─────────────

  /** El correo puede recibir códigos (no es un marcador de posición y hay proveedor de correo). */
  private canEmailUser(user: User): boolean {
    return Boolean(this.d.emailOtp?.isConfigured) && !AuthService.isPlaceholderEmail(user.email);
  }

  private async createStepUp(
    user: User,
    input: { purpose?: 'login' | 'password_reset'; deviceName?: string; devicePublicKey: string | null; pendingPasswordHash: string | null },
  ): Promise<StepUpChallenge> {
    const now = this.d.clock.now();
    const stepUpLock = user.stepUpLockedUntil ? new Date(user.stepUpLockedUntil).getTime() : 0;
    if (stepUpLock > now.getTime()) throw this.lockedError(stepUpLock);
    const purpose = input.purpose ?? 'login';
    const ticket: SecurityTicket = {
      id: newId('lst', now),
      kind: 'login_step_up',
      userId: user.id,
      status: 'pending',
      purpose,
      requiresFace: await isFaceRequired(this.d, user),
      requiresEmail: this.canEmailUser(user),
      deviceName: (input.deviceName?.trim() || 'iPhone').slice(0, 100),
      devicePublicKey: input.devicePublicKey,
      pendingPasswordHash: input.pendingPasswordHash,
      phoneOtpId: null,
      emailOtpId: null,
      attempts: 0,
      sendCount: 0,
      lastSentAt: null,
      expiresAt: new Date(now.getTime() + STEP_UP_TTL_MS),
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.securityTickets.create(ticket);
    await this.sendStepUpCodes(user, ticket);
    this.d.logger.info(
      { security: purpose === 'password_reset' ? 'password_reset_started' : 'step_up_started', userId: user.id, ticketId: ticket.id, requiresFace: ticket.requiresFace },
      purpose === 'password_reset' ? 'password reset step-up' : 'new device login step-up',
    );
    return this.presentStepUp(user, ticket);
  }

  private presentStepUp(user: User, t: SecurityTicket): StepUpChallenge {
    return {
      ticketId: t.id,
      phoneMasked: AuthService.maskPhone(user.phone),
      emailMasked: t.requiresEmail ? AuthService.maskEmail(user.email) : '',
      requiresFace: Boolean(t.requiresFace),
      requiresEmail: Boolean(t.requiresEmail),
      expiresAt: t.expiresAt,
    };
  }

  /** Envía (o reenvía) los dos códigos del step-up. Los códigos anteriores quedan invalidados. */
  private async sendStepUpCodes(user: User, t: SecurityTicket): Promise<void> {
    const now = this.d.clock.now();
    for (const oldId of [t.phoneOtpId, t.emailOtpId]) {
      if (!oldId) continue;
      const old = await this.d.repos.otps.byId(oldId);
      if (old && !old.consumedAt) {
        old.consumedAt = now;
        await this.d.repos.otps.update(old);
      }
    }

    const phoneOtpId = newId('otp', now);
    const phoneCode = this.generatePhoneOtpCode();
    const phoneOtp: Otp = {
      id: phoneOtpId,
      phone: user.phone,
      email: null,
      userId: user.id,
      purpose: 'login_step_up',
      channel: 'whatsapp',
      verificationMode: 'local',
      codeHash: this.hashOtp(phoneOtpId, phoneCode),
      attempts: 0,
      verifiedAt: null,
      expiresAt: t.expiresAt,
      consumedAt: null,
      createdAt: now,
    };
    await this.d.repos.otps.create(phoneOtp);
    const dispatch = await this.d.otp.send(user.phone, phoneCode);
    if (dispatch && (dispatch.verificationMode || dispatch.channel)) {
      phoneOtp.verificationMode = dispatch.verificationMode ?? phoneOtp.verificationMode;
      phoneOtp.channel = dispatch.channel ?? phoneOtp.channel;
      await this.d.repos.otps.update(phoneOtp);
    }
    t.phoneOtpId = phoneOtpId;

    if (t.requiresEmail && this.d.emailOtp) {
      const emailOtpId = newId('otp', now);
      const emailCode = this.generateEmailOtpCode();
      await this.d.repos.otps.create({
        id: emailOtpId,
        phone: user.phone,
        email: user.email,
        userId: user.id,
        purpose: 'login_step_up',
        channel: 'email',
        verificationMode: 'local',
        codeHash: this.hashOtp(emailOtpId, emailCode),
        attempts: 0,
        verifiedAt: null,
        expiresAt: t.expiresAt,
        consumedAt: null,
        createdAt: now,
      });
      await this.d.emailOtp.sendEmailOtp({
        email: user.email,
        code: emailCode,
        purpose: t.purpose === 'password_reset' ? 'password_reset' : 'login',
        firstName: user.firstName,
      });
      t.emailOtpId = emailOtpId;
    }

    t.sendCount += 1;
    t.lastSentAt = now;
    t.updatedAt = now;
    await this.d.repos.securityTickets.update(t);
  }

  /** Verifica un código sin lanzar (los intentos se cuentan en el ticket). */
  private async checkStepUpCode(otpId: string | null | undefined, code: string | undefined): Promise<Otp | null> {
    if (!otpId || !code) return null;
    const otp = await this.d.repos.otps.byId(otpId);
    const now = this.d.clock.now();
    if (!otp || otp.purpose !== 'login_step_up' || otp.consumedAt || otp.expiresAt <= now) return null;
    if (otp.verificationMode === 'twilio_verify' && !otp.verifiedAt) {
      const approved = this.d.otp.verifyExternal ? await this.d.otp.verifyExternal(otp.phone, code) : false;
      if (!approved) return null;
      // Twilio Verify aprueba un código una sola vez: se fija el hash para reintentos del otro código.
      otp.verifiedAt = now;
      otp.codeHash = this.hashOtp(otp.id, code);
      otp.verificationMode = 'local';
      await this.d.repos.otps.update(otp);
      return otp;
    }
    const a = Buffer.from(otp.codeHash, 'hex');
    const b = Buffer.from(this.hashOtp(otp.id, code), 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return otp;
  }

  private async loadStepUp(ticketId: string): Promise<{ ticket: SecurityTicket; user: User }> {
    const t = await this.d.repos.securityTickets.byId(ticketId);
    const now = this.d.clock.now();
    if (!t || t.kind !== 'login_step_up') {
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    if (t.status === 'burned' || t.status === 'completed' || t.expiresAt <= now) {
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    const user = await this.d.repos.users.byId(t.userId);
    if (!user) throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    await assertNotFrozen(this.d, user.id);
    return { ticket: t, user };
  }

  async verifyStepUp(input: { ticketId: string; phoneCode: string; emailCode?: string }): Promise<StepUpVerifyResult> {
    const decoy = this.decoyEntry(input.ticketId);
    if (decoy) return this.verifyDecoyStepUp(input.ticketId, decoy);
    // Serializado por ticket: los intentos paralelos no pueden evadir el límite de STEP_UP_MAX_ATTEMPTS.
    return this.mutex.run(`su:${input.ticketId}`, () => this.verifyStepUpLocked(input));
  }

  /** Mismo comportamiento observable que un ticket real con códigos incorrectos. */
  private verifyDecoyStepUp(ticketId: string, decoy: { attempts: number }): never {
    if (decoy.attempts >= STEP_UP_MAX_ATTEMPTS) {
      this.decoyTickets.delete(ticketId);
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    decoy.attempts += 1;
    if (decoy.attempts >= STEP_UP_MAX_ATTEMPTS) {
      this.decoyTickets.delete(ticketId);
      throw new AppError('STEP_UP_EXPIRED', 'Superaste los intentos permitidos. Por seguridad, inicia sesión de nuevo.');
    }
    throw new AppError('OTP_INVALID', 'Los códigos no son correctos. Revisa el código del celular y el de tu correo.', {
      attemptsLeft: STEP_UP_MAX_ATTEMPTS - decoy.attempts,
    });
  }

  private async verifyStepUpLocked(input: { ticketId: string; phoneCode: string; emailCode?: string }): Promise<StepUpVerifyResult> {
    const { ticket: t, user: loadedUser } = await this.loadStepUp(input.ticketId);
    let user = loadedUser;
    if (t.status === 'codes_ok') {
      // Reintento idempotente tras validar los códigos: se entrega un token facial nuevo.
      if (!t.requiresFace) throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
      const f = await this.face.token(user, t.id);
      return { kind: 'face', face: { ticketId: t.id, token: f.token, levelName: f.levelName } };
    }
    if (t.attempts >= STEP_UP_MAX_ATTEMPTS) {
      await this.burnStepUp(t);
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    const lockedUntil = user.stepUpLockedUntil ? new Date(user.stepUpLockedUntil).getTime() : 0;
    if (lockedUntil > this.d.clock.now().getTime()) throw this.lockedError(lockedUntil);

    // El intento se cuenta y se guarda ANTES de comparar los códigos (si el proceso muere o hay concurrencia, no se evade).
    t.attempts += 1;
    t.updatedAt = this.d.clock.now();
    await this.d.repos.securityTickets.update(t);

    const phoneOtp = await this.checkStepUpCode(t.phoneOtpId, input.phoneCode);
    const emailOtp = t.requiresEmail ? await this.checkStepUpCode(t.emailOtpId, input.emailCode) : null;
    const ok = Boolean(phoneOtp) && (!t.requiresEmail || Boolean(emailOtp));
    const now = this.d.clock.now();
    if (!ok) {
      const lockUntilMs = await this.recordStepUpFailure(user.id);
      // Si este fallo activó el bloqueo de la cuenta, el ticket también se quema (mismo error que al agotar sus 5 intentos;
      // los siguientes tickets/verificaciones reciben RATE_LIMITED hasta que venza el bloqueo).
      if (lockUntilMs || t.attempts >= STEP_UP_MAX_ATTEMPTS) {
        await this.burnStepUp(t);
        this.d.logger.warn({ security: 'step_up_locked', userId: user.id, ticketId: t.id }, 'step-up attempts exhausted');
        throw new AppError('STEP_UP_EXPIRED', 'Superaste los intentos permitidos. Por seguridad, inicia sesión de nuevo.');
      }
      throw new AppError('OTP_INVALID', 'Los códigos no son correctos. Revisa el código del celular y el de tu correo.', {
        attemptsLeft: STEP_UP_MAX_ATTEMPTS - t.attempts,
      });
    }

    // Éxito: el intento no fue un fallo; se reinicia el contador de la cuenta.
    t.attempts -= 1;
    if (user.stepUpFailedAttempts || user.stepUpLockedUntil) {
      user =
        (await this.withUserLock(user.id, () =>
          this.mutateUser(user.id, (u) => {
            u.stepUpFailedAttempts = 0;
            u.stepUpLockedUntil = null;
          }),
        )) ?? user;
    }

    for (const otp of [phoneOtp, emailOtp]) {
      if (!otp) continue;
      otp.verifiedAt = otp.verifiedAt ?? now;
      otp.consumedAt = now;
      await this.d.repos.otps.update(otp);
    }

    if (!t.requiresFace) {
      return { kind: 'session', session: await this.completeStepUpLogin(t, user) };
    }
    t.status = 'codes_ok';
    t.updatedAt = now;
    await this.d.repos.securityTickets.update(t);
    const f = await this.face.token(user, t.id);
    return { kind: 'face', face: { ticketId: t.id, token: f.token, levelName: f.levelName } };
  }

  /** Cuenta un fallo de códigos de step-up/recuperación por usuario (entre tickets). Devuelve el fin del bloqueo si se activó. */
  private recordStepUpFailure(userId: string): Promise<number> {
    return this.withUserLock(userId, async () => {
      const now = this.d.clock.now();
      let lockUntilMs = 0;
      await this.mutateUser(userId, (u) => {
        const expired = u.stepUpLockedUntil && new Date(u.stepUpLockedUntil).getTime() <= now.getTime();
        const fails = (expired ? 0 : u.stepUpFailedAttempts ?? 0) + 1;
        if (fails >= LOGIN_MAX_FAILED_ATTEMPTS) {
          lockUntilMs = now.getTime() + LOGIN_LOCK_MS;
          u.stepUpFailedAttempts = 0;
          u.stepUpLockedUntil = new Date(lockUntilMs);
        } else {
          u.stepUpFailedAttempts = fails;
          u.stepUpLockedUntil = null;
        }
      });
      if (lockUntilMs) this.d.logger.warn({ security: 'step_up_account_locked', userId }, 'step-up code attempts exhausted: account locked');
      return lockUntilMs;
    });
  }

  private async loadFaceStepUp(ticketId: string) {
    if (this.decoyEntry(ticketId)) {
      throw new AppError('VALIDATION_ERROR', 'Primero confirma los códigos enviados a tu celular y a tu correo.');
    }
    const r = await this.loadStepUp(ticketId);
    if (r.ticket.status !== 'codes_ok' || !r.ticket.requiresFace) {
      throw new AppError('VALIDATION_ERROR', 'Primero confirma los códigos enviados a tu celular y a tu correo.');
    }
    return r;
  }

  async stepUpFaceToken(ticketId: string): Promise<{ token: string; levelName: string }> {
    const { ticket, user } = await this.loadFaceStepUp(ticketId);
    return this.face.token(user, ticket.id);
  }

  async completeStepUpFace(ticketId: string): Promise<AuthSessionResult> {
    const { ticket: t, user } = await this.loadFaceStepUp(ticketId);
    const result = await this.face.result(user, t.id);
    if (result === 'pending') throw new AppError('FACE_PENDING', FACE_PENDING_MESSAGE);
    if (result === 'red') {
      await this.burnStepUp(t);
      await this.face.reportMismatch(user, t.id, t.purpose === 'password_reset' ? 'password_reset' : 'login');
      throw new AppError('FACE_MISMATCH', FACE_MISMATCH_MESSAGE);
    }
    return this.completeStepUpLogin(t, user);
  }

  async resendStepUp(ticketId: string): Promise<void> {
    const decoy = this.decoyEntry(ticketId);
    if (decoy) {
      const nowMs = this.d.clock.now().getTime();
      if (decoy.sends >= STEP_UP_MAX_SENDS) {
        throw new AppError('RATE_LIMITED', 'Superaste el número de reenvíos. Por seguridad, inicia sesión de nuevo.');
      }
      const elapsed = nowMs - decoy.lastSentAt;
      if (elapsed < STEP_UP_RESEND_COOLDOWN_MS) {
        throw new AppError('RATE_LIMITED', 'Espera unos segundos antes de pedir nuevos códigos.', {
          retryAfterSeconds: Math.ceil((STEP_UP_RESEND_COOLDOWN_MS - elapsed) / 1000),
        });
      }
      decoy.sends += 1;
      decoy.lastSentAt = nowMs;
      return;
    }
    const { ticket: t, user } = await this.loadStepUp(ticketId);
    if (t.status !== 'pending') throw new AppError('VALIDATION_ERROR', 'Los códigos ya fueron confirmados.');
    const now = this.d.clock.now();
    if (t.sendCount >= STEP_UP_MAX_SENDS) {
      throw new AppError('RATE_LIMITED', 'Superaste el número de reenvíos. Por seguridad, inicia sesión de nuevo.');
    }
    if (t.lastSentAt) {
      const elapsed = now.getTime() - new Date(t.lastSentAt).getTime();
      if (elapsed < STEP_UP_RESEND_COOLDOWN_MS) {
        throw new AppError('RATE_LIMITED', 'Espera unos segundos antes de pedir nuevos códigos.', {
          retryAfterSeconds: Math.ceil((STEP_UP_RESEND_COOLDOWN_MS - elapsed) / 1000),
        });
      }
    }
    await this.sendStepUpCodes(user, t);
  }

  private async burnStepUp(t: SecurityTicket): Promise<void> {
    t.status = 'burned';
    t.updatedAt = this.d.clock.now();
    await this.d.repos.securityTickets.update(t);
  }

  /** Completa el step-up (login de dispositivo nuevo o recuperación de contraseña) y emite la sesión. */
  private async completeStepUpLogin(t: SecurityTicket, user: User): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    // Doble verificación contra completados concurrentes del mismo ticket.
    const fresh = await this.d.repos.securityTickets.byId(t.id);
    if (!fresh || fresh.status === 'completed' || fresh.status === 'burned') {
      throw new AppError('STEP_UP_EXPIRED', STEP_UP_EXPIRED_MESSAGE);
    }
    t.status = 'completed';
    t.updatedAt = now;
    await this.d.repos.securityTickets.update(t);

    const isReset = t.purpose === 'password_reset';
    if (isReset && t.pendingPasswordHash) {
      user.passwordHash = t.pendingPasswordHash;
      // Quien recupera la contraseña demostró control del celular/correo: se levanta el bloqueo por intentos fallidos.
      user.loginFailedAttempts = 0;
      user.loginLockedUntil = null;
      user.stepUpFailedAttempts = 0;
      user.stepUpLockedUntil = null;
      user.updatedAt = now;
      await this.d.repos.users.update(user);
      // Cierra sesiones previas antes de emitir la nueva.
      await this.d.repos.refreshTokens.revokeByUser(user.id, now);
    } else if (t.pendingPasswordHash && !user.passwordHash) {
      user.passwordHash = t.pendingPasswordHash;
      user.updatedAt = now;
      await this.d.repos.users.update(user);
    }

    let device: Device | undefined;
    if (isReset && t.devicePublicKey) {
      const existing = await this.d.repos.devices.listByUser(user.id);
      device = existing.find((d) => !d.revokedAt && d.publicKey === t.devicePublicKey);
    }

    if (device) {
      device.lastUsedAt = now;
      await this.d.repos.devices.update(device);
    } else {
      device = {
        id: newId('dev', now),
        userId: user.id,
        name: t.deviceName || 'iPhone',
        publicKey: t.devicePublicKey ?? '',
        createdAt: now,
        lastUsedAt: now,
        revokedAt: null,
        cooldownFrom: now,
      };
      await this.d.repos.devices.create(device);
      await this.d.events.publish({ type: 'device.created', device });
      await this.notifyNewDevice(user, device);
    }

    if (isReset) {
      await this.notifyPasswordChanged(user, device, now);
      this.d.logger.info({ security: 'password_reset_completed', userId: user.id, deviceId: device.id, face: Boolean(t.requiresFace) }, 'password reset via step-up');
    } else {
      this.d.logger.info({ security: 'step_up_completed', userId: user.id, deviceId: device.id, face: Boolean(t.requiresFace) }, 'new device linked via step-up');
    }
    return this.issueSession(user, device, newId('sfm', now));
  }

  /** Correo "Nuevo inicio de sesión en Neo" + push a los demás dispositivos (vía evento). */
  private async notifyNewDevice(user: User, device: Device): Promise<void> {
    await this.d.events.publish({ type: 'security.new_device_login', userId: user.id, device });
    if (!this.d.emailOtp?.sendSecurityNotice || AuthService.isPlaceholderEmail(user.email)) return;
    const when = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'long', timeStyle: 'short' }).format(device.createdAt);
    try {
      await this.d.emailOtp.sendSecurityNotice({
        email: user.email,
        firstName: user.firstName,
        subject: 'Nuevo inicio de sesión en Neo',
        title: 'Iniciaste sesión en Neo desde un dispositivo nuevo.',
        lines: [`Dispositivo: ${device.name}`, `Fecha: ${when} (hora de Colombia)`],
      });
    } catch (err) {
      this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'new device login email failed');
    }
  }

  private async notifyPasswordChanged(user: User, device: Device, at: Date): Promise<void> {
    if (!this.d.emailOtp?.sendSecurityNotice || AuthService.isPlaceholderEmail(user.email)) return;
    const when = new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', dateStyle: 'long', timeStyle: 'short' }).format(at);
    try {
      await this.d.emailOtp.sendSecurityNotice({
        email: user.email,
        firstName: user.firstName,
        subject: 'Cambiaste tu contraseña de Neo',
        title: 'Tu contraseña de Neo fue actualizada.',
        lines: [`Dispositivo: ${device.name}`, `Fecha: ${when} (hora de Colombia)`],
      });
    } catch (err) {
      this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'password changed email failed');
    }
  }

  async changePassword(userId: string, input: { currentPassword?: string; newPassword: string }): Promise<void> {
    const user = await this.d.repos.users.byId(userId);
    if (!user) throw new AppError('NOT_FOUND', 'Usuario no encontrado');
    if (user.passwordHash && !input.currentPassword) {
      throw new AppError('VALIDATION_ERROR', 'Ingresa tu contraseña actual para cambiarla');
    }
    const newHash = await this.newPasswordHash(input.newPassword);
    await this.withUserLock(userId, async () => {
      // La contraseña actual cuenta para el mismo bloqueo por cuenta que el login (una sesión robada no puede adivinarla).
      if (user.passwordHash) {
        await this.verifyPasswordWithLockout(userId, input.currentPassword!, () => new AppError('UNAUTHORIZED', 'La contraseña actual no es correcta'));
      }
      await this.mutateUser(userId, (u) => {
        u.passwordHash = newHash;
        u.updatedAt = this.d.clock.now();
      });
    });
  }

  // ───────────── Login por desafío ─────────────

  async createChallenge(deviceId: string) {
    const device = await this.d.repos.devices.byId(deviceId);
    if (!device || device.revokedAt || !device.publicKey || device.publicKey === 'web-session' || device.publicKey.length < 32) {
      throw new AppError('UNAUTHORIZED', 'Dispositivo no reconocido');
    }
    const now = this.d.clock.now();
    const challenge = {
      id: newId('chl', now),
      deviceId,
      nonce: randomBytes(32).toString('base64url'),
      expiresAt: new Date(now.getTime() + this.d.config.CHALLENGE_TTL_SECONDS * 1000),
      consumedAt: null,
    };
    await this.d.repos.challenges.create(challenge);
    return { challengeId: challenge.id, nonce: challenge.nonce, expiresAt: challenge.expiresAt };
  }

  async login(input: { challengeId: string; deviceId: string; signature: string }): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    const challenge = await this.d.repos.challenges.consume(input.challengeId, now);
    if (!challenge || challenge.deviceId !== input.deviceId || challenge.expiresAt <= now) {
      throw new AppError('UNAUTHORIZED', 'Desafío inválido o vencido');
    }
    const device = await this.d.repos.devices.byId(input.deviceId);
    if (!device || device.revokedAt) throw new AppError('UNAUTHORIZED', 'Dispositivo no reconocido');
    if (!verifyP256Der(device.publicKey, Buffer.from(challenge.nonce, 'utf8'), input.signature)) {
      throw new AppError('INVALID_SIGNATURE', 'Firma del desafío inválida');
    }
    const user = await this.d.repos.users.byId(device.userId);
    if (!user || user.deletedAt) throw new AppError('UNAUTHORIZED', 'Usuario inexistente');
    await assertNotFrozen(this.d, user.id);
    device.lastUsedAt = now;
    await this.d.repos.devices.update(device);
    return this.issueSession(user, device, newId('sfm', now));
  }

  // ───────────── Refresh rotativo ─────────────

  async refresh(refreshToken: string): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    const rec = await this.d.repos.refreshTokens.byHash(sha256Hex(refreshToken));
    if (!rec || rec.revokedAt || rec.expiresAt <= now) throw new AppError('UNAUTHORIZED', 'Refresh token inválido');
    if (rec.usedAt || !(await this.d.repos.refreshTokens.markUsed(rec.id, now))) {
      // Reuso de un token ya rotado → posible robo: se revoca toda la familia.
      await this.d.repos.refreshTokens.revokeFamily(rec.familyId, now);
      this.d.logger.warn({ userId: rec.userId, deviceId: rec.deviceId }, 'refresh token reuse detected');
      throw new AppError('UNAUTHORIZED', 'Refresh token inválido');
    }
    const device = await this.d.repos.devices.byId(rec.deviceId);
    const user = await this.d.repos.users.byId(rec.userId);
    if (!device || device.revokedAt || !user || user.deletedAt) throw new AppError('UNAUTHORIZED', 'Sesión revocada');
    await assertNotFrozen(this.d, user.id);
    device.lastUsedAt = now;
    await this.d.repos.devices.update(device);
    return this.issueSession(user, device, rec.familyId);
  }

  async logout(claims: AccessClaims): Promise<void> {
    await this.d.repos.refreshTokens.revokeFamily(claims.sessionFamilyId, this.d.clock.now());
  }

  /**
   * Cierre y eliminación definitiva de acceso iniciada por el propio titular (Apple App Store Guideline 5.1.1(v)
   * y excepción de industrias financieras altamente reguladas 5.1.1(ix); Código de Comercio Art. 60, Ley 1581 de 2012
   * Art. 15 y regulación SARLAFT/UIAF en Colombia).
   *
   * - Exige contraseña, ausencia de bloqueos/alertas de cumplimiento, saldo $0 y cero obligaciones pendientes.
   * - Revoca de forma permanente e irreversible: contraseña, sesiones, refresh tokens, dispositivos y tokens push,
   *   llaves Bre-B activas, tarjetas virtuales en $0 y credenciales de API empresarial.
   * - CONSERVA ÍNTEGROS e inmutables durante 10 años (`retentionUntil`): identidad del titular (nombres, celular,
   *   correo, KYC/Sumsub, AML, datos de empresa/recaudador), libro contable, movimientos, comprobantes y auditoría.
   * - Impide re-registro con el mismo celular/correo/NIT para evitar el reinicio fraudulento de historial AML.
   */
  async deleteAccount(
    userId: string,
    input: { password?: string; reason?: string },
    meta?: { ip?: string; userAgent?: string },
  ): Promise<{ deleted: true; closed: true; deletedAt: string; retentionUntil: string }> {
    return this.withUserLock(userId, async () => {
      const user = await this.d.repos.users.byId(userId);
      if (!user || user.deletedAt) {
        throw new AppError('UNAUTHORIZED', 'Cuenta no encontrada o ya cerrada.');
      }

      if (user.passwordHash) {
        if (!input.password?.trim()) {
          throw new AppError('VALIDATION_ERROR', 'Ingresa tu contraseña actual para confirmar el cierre definitivo de tu cuenta.', {
            field: 'password',
          });
        }
        await this.verifyPasswordWithLockout(
          user.id,
          input.password,
          () => new AppError('UNAUTHORIZED', 'Contraseña incorrecta. Verifica e intenta de nuevo.'),
        );
      }

      // 0) Controles de cumplimiento (SARLAFT / UIAF): una cuenta congelada, bloqueada o con alertas abiertas
      // NO puede autocerrarse desde la app; debe pasar por revisión del equipo de Cumplimiento.
      const prevCtrl = await this.d.repos.customerControls.get(user.id);
      if (prevCtrl?.status === 'frozen') {
        throw new AppError(
          'FORBIDDEN',
          'Tu cuenta se encuentra bajo revisión de cumplimiento y no puede cerrarse automáticamente. Escribe a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_UNDER_COMPLIANCE_REVIEW' },
        );
      }
      const openAlerts = (await this.d.repos.alerts.list()).filter((a) => a.customerId === user.id && a.status === 'open');
      if (openAlerts.length > 0) {
        throw new AppError(
          'FORBIDDEN',
          'Tu cuenta tiene una verificación de cumplimiento en curso y no puede cerrarse desde la app. Escribe a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_UNDER_COMPLIANCE_REVIEW' },
        );
      }
      if (user.business && (user.business.status === 'blocked' || user.business.status === 'suspended')) {
        throw new AppError(
          'FORBIDDEN',
          'Tu cuenta de empresa presenta una restricción de cumplimiento activa. Comunícate con cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_UNDER_COMPLIANCE_REVIEW' },
        );
      }
      if (user.collector && user.collector.linkStatus === 'blocked') {
        throw new AppError(
          'FORBIDDEN',
          'Tu cuenta de recaudador presenta un bloqueo de cumplimiento activo. Comunícate con cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_UNDER_COMPLIANCE_REVIEW' },
        );
      }

      // 1) Saldo en todos los bolsillos y tarjeta ($0 obligatorio antes de cerrar la cuenta).
      const userLedgerAccounts = (await this.d.repos.ledger.accounts()).filter((a) => a.userId === user.id);
      for (const acc of userLedgerAccounts) {
        const bal = await this.d.repos.ledger.balance(acc.id);
        if (bal > 0n) {
          throw new AppError(
            'CONFLICT',
            'Tienes saldo disponible o retenido en tu cuenta. Retira o transfiere tus fondos antes de cerrar tu cuenta.',
            { code: 'ACCOUNT_HAS_BALANCE', currency: acc.currency, accountKind: acc.kind },
          );
        }
      }
      const userCards = await this.d.repos.cards.listByUser(user.id);
      if (userCards.some((c) => c.status !== 'canceled' && (c.allocatedMinor ?? 0n) > 0n)) {
        throw new AppError(
          'CONFLICT',
          'Tienes saldo asignado en una tarjeta activa. Retira los fondos de tus tarjetas antes de cerrar tu cuenta.',
          { code: 'ACCOUNT_HAS_BALANCE', accountKind: 'user_card_pocket' },
        );
      }

      // 2) Bolsillos de Ahorro activos.
      const savings = await this.d.repos.savingsBlocks.listByUser(user.id);
      if (savings.some((s) => s.status === 'active' || s.status === 'maturing_soon')) {
        throw new AppError(
          'CONFLICT',
          'Tienes un Bolsillo de Ahorro activo. Espera a su vencimiento y retira tus fondos antes de cerrar tu cuenta.',
          { code: 'ACCOUNT_HAS_ACTIVE_SAVINGS' },
        );
      }

      // 3) Créditos activos, en revisión o en mora.
      const loans = await this.d.repos.loans.listByUser(user.id);
      if (loans.some((l) => l.status === 'pending_review' || l.status === 'approved_active' || l.status === 'overdue')) {
        throw new AppError(
          'CONFLICT',
          'Tienes un crédito activo o en trámite. Debes estar a paz y salvo antes de cerrar tu cuenta.',
          { code: 'ACCOUNT_HAS_ACTIVE_LOAN' },
        );
      }

      // 4) Movimientos pendientes, pagos PIX en procesamiento o recaudos sin liquidar.
      const recentTxns = await this.d.repos.transactions.listByUser(user.id, { limit: 50 });
      if (recentTxns.some((t) => t.status === 'pending')) {
        throw new AppError(
          'CONFLICT',
          'Tienes movimientos en proceso. Espera a que finalicen antes de cerrar tu cuenta.',
          { code: 'ACCOUNT_HAS_PENDING_TRANSACTIONS' },
        );
      }
      const pixOrders = await this.d.repos.pixOrders.listByUser(user.id);
      if (pixOrders.some((p) => p.status === 'processing')) {
        throw new AppError(
          'CONFLICT',
          'Tienes un pago PIX en proceso de acreditación. Espera unos minutos antes de cerrar tu cuenta.',
          { code: 'ACCOUNT_HAS_PENDING_PIX' },
        );
      }
      if (this.d.repos.collectorState) {
        const snap = await this.d.repos.collectorState.load();
        const cols = Array.isArray(snap?.collections) ? snap.collections : [];
        const hasPendingCollection = cols.some((raw) => {
          if (!raw || typeof raw !== 'object') return false;
          const c = raw as { collectorUserId?: unknown; companyId?: unknown; status?: unknown };
          const belongs = c.collectorUserId === user.id || c.companyId === user.id;
          return belongs && (c.status === 'pending' || c.status === 'pending_settlement');
        });
        if (hasPendingCollection) {
          throw new AppError(
            'CONFLICT',
            'Tienes recaudos pendientes de liquidación. Espera a que se completen antes de cerrar tu cuenta.',
            { code: 'ACCOUNT_HAS_PENDING_COLLECTIONS' },
          );
        }
      }

      const now = this.d.clock.now();
      const retentionUntil = new Date(now.getTime());
      retentionUntil.setUTCFullYear(retentionUntil.getUTCFullYear() + 10);
      const retentionDateLabel = retentionUntil.toISOString().slice(0, 10);
      const cleanReason = input.reason?.trim() || null;

      const bestEffort = (p: Promise<unknown>) =>
        Promise.race([
          p.catch(() => undefined),
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 3_000);
            t.unref?.();
          }),
        ]);

      // 5) Revoca de inmediato acceso, sesiones, dispositivos, push tokens, API keys, llaves Bre-B y tarjetas ($0).
      await this.d.repos.refreshTokens.revokeByUser(user.id, now);
      const devices = await this.d.repos.devices.listByUser(user.id);
      for (const dev of devices) {
        if (!dev.revokedAt || dev.pushToken) {
          dev.revokedAt = dev.revokedAt ?? now;
          dev.pushToken = null;
          dev.pushEnvironment = null;
          await this.d.repos.devices.update(dev);
        }
      }
      const apiClients = await this.d.repos.businessApiClients.listByUser(user.id);
      for (const client of apiClients) {
        if (client.status !== 'revoked') {
          client.status = 'revoked';
          client.tokenVersion += 1;
          client.revokedAt = now;
          client.revokedReason = 'account_closed_by_user';
          client.updatedAt = now;
          await this.d.repos.businessApiClients.update(client);
        }
      }

      // Desactiva llaves Bre-B para impedir nuevos abonos de terceros sobre una cuenta cerrada.
      const brebKeys = await this.d.repos.brebKeys.listByUser(user.id);
      for (const key of brebKeys) {
        if (key.status !== 'replaced') {
          key.status = 'replaced';
          await this.d.repos.brebKeys.update(key);
          if (!user.isAppReviewAccount && key.providerKeyId && !key.providerKeyId.startsWith('app_review_')) {
            if (key.provider === 'mono' && this.d.mono?.disableCollection) {
              await bestEffort(this.d.mono.disableCollection(key.providerKeyId));
            } else if (key.provider !== 'mono' && this.d.coinsenda.cancelBrebKey) {
              await bestEffort(this.d.coinsenda.cancelBrebKey(key.providerKeyId));
            }
          }
        }
      }

      // Cancela tarjetas virtuales activas/congeladas (ya verificadas en saldo $0).
      for (const card of userCards) {
        if (card.status !== 'canceled') {
          card.status = 'canceled';
          card.canceledAt = now;
          card.canceledReason = 'user';
          card.updatedAt = now;
          await this.d.repos.cards.update(card);
          if (!user.isAppReviewAccount && card.providerCardId) {
            await bestEffort(this.d.coinsenda.updateCardWorkingState(card.providerCardId, 'canceled'));
          }
        }
      }

      if (user.business) {
        user.business.status = 'blocked';
      }
      if (user.collector) {
        user.collector.linkStatus = 'blocked';
        user.collector.blockedAt = now;
        user.collector.blockReason = 'Cuenta cerrada definitivamente por el titular';
      }

      // Bloquea definitivamente el control de cumplimiento con trazabilidad de retención legal.
      await this.d.repos.customerControls.upsert({
        userId: user.id,
        status: 'frozen',
        frozenAt: now,
        frozenReason: `Cuenta cerrada definitivamente por el titular (retención legal hasta ${retentionDateLabel})`,
        limitOverrides: prevCtrl?.limitOverrides ?? [],
        heldDepositTxnIds: prevCtrl?.heldDepositTxnIds ?? [],
        updatedAt: now,
      });

      // 6) CONSERVA ÍNTEGRA la identidad y el historial financiero (NO sobrescribe nombre, teléfono, correo, KYC ni ledger).
      // Únicamente invalida la contraseña y sella la cuenta como cerrada en custodia legal de 10 años.
      user.deletedAt = now;
      user.retentionUntil = retentionUntil;
      user.deletionReason = cleanReason;
      user.passwordHash = undefined;
      user.updatedAt = now;
      await this.d.repos.users.update(user);

      await this.d.repos.audit.append({
        id: newId('aud', now),
        at: now,
        actor: { id: user.id, email: user.email, role: 'support' },
        action: 'account.closed_by_user',
        targetType: 'customer',
        targetId: user.id,
        reason: cleanReason || 'Cierre definitivo solicitado por el titular desde la app',
        before: null,
        after: {
          deletedAt: now.toISOString(),
          retentionUntil: retentionUntil.toISOString(),
          legalRetentionYears: 10,
          accountType: user.accountType ?? 'person',
        },
        ip: meta?.ip ?? '0.0.0.0',
        userAgent: (meta?.userAgent ?? 'unknown').slice(0, 300),
      });

      if (user.email && !isPlaceholderEmail(user.email) && this.d.emailOtp?.sendSecurityNotice) {
        void this.d.emailOtp
          .sendSecurityNotice({
            email: user.email,
            firstName: user.business?.legalName || user.firstName,
            subject: 'Confirmación de cierre definitivo de tu cuenta Neo',
            title: 'Tu cuenta Neo ha sido cerrada definitivamente',
            lines: [
              'Confirmamos que el cierre permanente de tu cuenta Neo se completó correctamente y ya no es posible iniciar sesión.',
              'Se revocaron de inmediato tu contraseña, sesiones activas, dispositivos, notificaciones push, llaves Bre-B, tarjetas y credenciales API.',
              `Por obligación legal financiera y contable en Colombia (Código de Comercio Art. 60, Ley 1581 de 2012 Art. 15 y normativa SARLAFT/UIAF), tus datos de identidad (KYC) y tu historial de transacciones y comprobantes permanecen conservados íntegros bajo custodia legal restringida hasta el ${retentionDateLabel} (10 años).`,
              'Si no solicitaste este cierre, escribe de inmediato a seguridad@neolatam.com.',
            ],
          })
          .catch(() => undefined);
      }

      this.d.logger.info(
        { userId: user.id, retentionUntil: retentionUntil.toISOString() },
        'user account permanently closed by owner (10y legal retention)',
      );
      return {
        deleted: true as const,
        closed: true as const,
        deletedAt: now.toISOString(),
        retentionUntil: retentionUntil.toISOString(),
      };
    });
  }

  // ───────────── Tokens ─────────────

  private async issueSession(user: User, device: Device, familyId: string): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    const ttl = this.d.config.ACCESS_TOKEN_TTL_SECONDS;
    const iat = Math.floor(now.getTime() / 1000);
    const accessToken = await new SignJWT({ did: device.id, sfm: familyId })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setIssuer(this.d.config.JWT_ISSUER)
      .setAudience(this.d.config.JWT_AUDIENCE)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ttl)
      .setJti(newId('jti', now))
      .sign(this.jwtKey);
    const refreshToken = randomBytes(32).toString('base64url');
    await this.d.repos.refreshTokens.create({
      id: newId('rtk', now),
      tokenHash: sha256Hex(refreshToken),
      familyId,
      userId: user.id,
      deviceId: device.id,
      expiresAt: new Date(now.getTime() + this.d.config.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      usedAt: null,
      revokedAt: null,
      createdAt: now,
    });
    return { accessToken, refreshToken, expiresIn: ttl, deviceId: device.id, user };
  }

  // ───────────── Web Neo Empresas (sesión sin llave de dispositivo) ─────────────
  // Las sesiones web no tienen llave P-256: cualquier endpoint con firma (🔐) las rechaza.

  passwordHashFor(userId: string, password: string): string {
    return this.hashPassword(userId, password);
  }

  /** Síncrono (lo usan Neo Empresas/recaudadores): acepta el hash antiguo HMAC y el scrypt (variante síncrona). */
  checkPassword(user: User, password: string): boolean {
    if (!user.passwordHash) return false;
    if (isScryptHash(user.passwordHash)) return verifyPasswordSync(password, user.passwordHash);
    return this.legacyMatches(user.id, user.passwordHash, password);
  }

  /** Envía un código de 6 dígitos al correo del usuario (Resend). */
  async sendEmailCode(
    user: User,
    purpose: 'email_verify' | 'login_step_up',
  ): Promise<{ otpId: string; maskedEmail: string; expiresAt: Date }> {
    if (this.d.config.PROVIDERS_MODE === 'live' && !this.d.emailOtp?.isConfigured) {
      throw new AppError('PROVIDER_ERROR', 'El envío de códigos al correo no está configurado.', { provider: 'resend' });
    }
    const now = this.d.clock.now();
    const id = newId('otp', now);
    const code = this.generateEmailOtpCode();
    const expiresAt = new Date(now.getTime() + this.d.config.OTP_TTL_SECONDS * 1000);
    await this.d.repos.otps.create({
      id,
      phone: user.phone,
      email: user.email,
      userId: user.id,
      purpose,
      channel: 'email',
      verificationMode: 'local',
      codeHash: this.hashOtp(id, code),
      attempts: 0,
      verifiedAt: null,
      expiresAt,
      consumedAt: null,
      createdAt: now,
    });
    await this.d.emailOtp!.sendEmailOtp({
      email: user.email,
      code,
      purpose: purpose === 'email_verify' ? 'verify_email' : 'login',
      firstName: user.firstName,
    });
    return { otpId: id, maskedEmail: AuthService.maskEmail(user.email), expiresAt };
  }

  /** Verifica y consume un código de correo. Máximo 5 intentos. */
  async consumeEmailCode(otpId: string, code: string, purpose: 'email_verify' | 'login_step_up'): Promise<Otp> {
    return this.mutex.run(`otp:${otpId}`, async () => {
      const otp = await this.d.repos.otps.byId(otpId);
      const now = this.d.clock.now();
      if (!otp || otp.purpose !== purpose || otp.channel !== 'email' || otp.consumedAt) {
        throw new AppError('OTP_INVALID', 'Código inválido o vencido');
      }
      if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
      if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
      // Intento contado y guardado ANTES de comparar (atómico por OTP).
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      const expected = Buffer.from(otp.codeHash, 'hex');
      const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw new AppError('OTP_INVALID', 'Código incorrecto');
      }
      otp.attempts -= 1;
      otp.consumedAt = now;
      otp.verifiedAt = now;
      await this.d.repos.otps.update(otp);
      return otp;
    });
  }

  /** Envía un código OTP al correo durante el registro por invitación (aún sin userId). */
  async sendInviteEmailCode(email: string): Promise<{ otpId: string; maskedEmail: string; expiresAt: Date }> {
    const now = this.d.clock.now();
    const id = newId('otp', now);
    const code = this.generateEmailOtpCode();
    const expiresAt = new Date(now.getTime() + this.d.config.OTP_TTL_SECONDS * 1000);
    await this.d.repos.otps.create({
      id,
      phone: '',
      email,
      userId: null,
      purpose: 'email_verify',
      channel: 'email',
      verificationMode: 'local',
      codeHash: this.hashOtp(id, code),
      expiresAt,
      attempts: 0,
      verifiedAt: null,
      consumedAt: null,
      createdAt: now,
    });
    await this.d.emailOtp!.sendEmailOtp({
      email,
      code,
      purpose: 'verify_email',
      firstName: 'Neo Empresas',
    });
    return { otpId: id, maskedEmail: AuthService.maskEmail(email), expiresAt };
  }

  /** Verifica el código de correo de invitación (lo marca verificado para consumirlo al enviar el formulario). */
  async verifyInviteEmailCode(otpId: string, email: string, code: string): Promise<void> {
    await this.mutex.run(`otp:${otpId}`, async () => {
      const otp = await this.d.repos.otps.byId(otpId);
      const now = this.d.clock.now();
      if (!otp || otp.purpose !== 'email_verify' || otp.channel !== 'email' || otp.consumedAt || otp.email !== email) {
        throw new AppError('OTP_INVALID', 'Código de correo inválido o vencido');
      }
      if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
      if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      const expected = Buffer.from(otp.codeHash, 'hex');
      const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        throw new AppError('OTP_INVALID', 'Código de correo incorrecto');
      }
      otp.attempts -= 1;
      otp.verifiedAt = now;
      await this.d.repos.otps.update(otp);
    });
  }

  /** Envía un código OTP al celular (WhatsApp/SMS/Twilio Verify) durante el registro por invitación. */
  async sendInvitePhoneCode(phone: string): Promise<{ otpId: string; maskedPhone: string; expiresAt: Date }> {
    const now = this.d.clock.now();
    const id = newId('otp', now);
    const code = this.generatePhoneOtpCode();
    const expiresAt = new Date(now.getTime() + this.d.config.OTP_TTL_SECONDS * 1000);
    const record: Otp = {
      id,
      phone,
      email: null,
      userId: null,
      purpose: 'auth',
      channel: 'sms',
      verificationMode: 'local',
      codeHash: this.hashOtp(id, code),
      expiresAt,
      attempts: 0,
      verifiedAt: null,
      consumedAt: null,
      createdAt: now,
    };
    await this.d.repos.otps.create(record);
    const dispatch = await this.d.otp.send(phone, code);
    if (dispatch && (dispatch.verificationMode || dispatch.channel)) {
      record.verificationMode = dispatch.verificationMode ?? record.verificationMode;
      record.channel = dispatch.channel ?? record.channel;
      await this.d.repos.otps.update(record);
    }
    return { otpId: id, maskedPhone: AuthService.maskPhone(phone), expiresAt };
  }

  /** Verifica el código de celular de invitación (soporta Twilio Verify y código local). */
  async verifyInvitePhoneCode(otpId: string, phone: string, code: string): Promise<void> {
    await this.mutex.run(`otp:${otpId}`, async () => {
      const otp = await this.d.repos.otps.byId(otpId);
      const now = this.d.clock.now();
      if (!otp || otp.purpose !== 'auth' || otp.consumedAt || otp.phone !== phone) {
        throw new AppError('OTP_INVALID', 'Código de celular inválido o vencido');
      }
      if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
      if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      if (otp.verificationMode === 'twilio_verify' && !otp.verifiedAt) {
        const approved = this.d.otp.verifyExternal ? await this.d.otp.verifyExternal(otp.phone, code.trim()) : false;
        if (!approved) throw new AppError('OTP_INVALID', 'Código de celular incorrecto');
      } else if (!otp.verifiedAt) {
        const expected = Buffer.from(otp.codeHash, 'hex');
        const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
          throw new AppError('OTP_INVALID', 'Código de celular incorrecto');
        }
      }
      otp.attempts -= 1;
      otp.verifiedAt = now;
      await this.d.repos.otps.update(otp);
    });
  }

  /** Confirma que un OTP de invitación fue verificado para ese correo/celular y lo consume. */
  async consumeVerifiedInviteOtp(otpId: string, kind: 'email' | 'phone', target: string): Promise<void> {
    const otp = await this.d.repos.otps.byId(otpId);
    const now = this.d.clock.now();
    if (!otp || otp.consumedAt || !otp.verifiedAt) {
      throw new AppError('OTP_INVALID', kind === 'email' ? 'Debes verificar tu correo primero.' : 'Debes verificar tu celular primero.');
    }
    if (kind === 'email' && (otp.channel !== 'email' || otp.email !== target)) {
      throw new AppError('OTP_INVALID', 'El correo no coincide con el código verificado.');
    }
    if (kind === 'phone' && otp.phone !== target) {
      throw new AppError('OTP_INVALID', 'El celular no coincide con el código verificado.');
    }
    // Ventana de 30 minutos desde que verificó el código hasta que termina de llenar el formulario.
    if (now.getTime() - otp.verifiedAt.getTime() > 30 * 60_000) {
      throw new AppError('OTP_INVALID', 'La verificación venció. Verifica nuevamente antes de enviar.');
    }
    otp.consumedAt = now;
    await this.d.repos.otps.update(otp);
  }

  /** Abre una sesión web (dispositivo virtual sin llave pública). */
  async issueWebSession(user: User): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    const device: Device = {
      id: newId('dev', now),
      userId: user.id,
      name: 'Neo Empresas (web)',
      publicKey: 'web-session',
      createdAt: now,
      lastUsedAt: now,
      revokedAt: null,
    };
    await this.d.repos.devices.create(device);
    return this.issueSession(user, device, newId('sfm', now));
  }

  /** Abre una sesión móvil ligada a un dispositivo iOS/Android con llave P-256. */
  async issueDeviceSession(user: User, deviceName: string, devicePublicKey: string): Promise<AuthSessionResult> {
    const now = this.d.clock.now();
    const device: Device = {
      id: newId('dev', now),
      userId: user.id,
      name: deviceName,
      publicKey: devicePublicKey,
      createdAt: now,
      lastUsedAt: now,
      revokedAt: null,
    };
    await this.d.repos.devices.create(device);
    return this.issueSession(user, device, newId('sfm', now));
  }

  /** Verifica el Bearer token y que el dispositivo siga activo. */
  async authenticate(token: string): Promise<AccessClaims> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.jwtKey, {
        issuer: this.d.config.JWT_ISSUER,
        audience: this.d.config.JWT_AUDIENCE,
        algorithms: ['HS256'],
        currentDate: this.d.clock.now(),
      }));
    } catch {
      throw new AppError('UNAUTHORIZED', 'Token inválido o vencido');
    }
    const userId = payload.sub;
    const deviceId = payload.did;
    const sessionFamilyId = payload.sfm;
    if (typeof userId !== 'string' || typeof deviceId !== 'string' || typeof sessionFamilyId !== 'string') {
      throw new AppError('UNAUTHORIZED', 'Token inválido');
    }
    const device = await this.d.repos.devices.byId(deviceId);
    if (!device || device.revokedAt || device.userId !== userId) throw new AppError('UNAUTHORIZED', 'Sesión revocada');
    const user = await this.d.repos.users.byId(userId);
    if (!user || user.deletedAt) throw new AppError('UNAUTHORIZED', 'Sesión revocada');
    return { userId, deviceId, sessionFamilyId };
  }
}
