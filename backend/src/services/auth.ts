import { autoApproveKyc } from '../lib/flags.js';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { Device, Otp, OtpChannel, SecurityTicket, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { p256PublicKeyFromX963, sha256Hex, verifyP256Der } from '../lib/crypto.js';
import { assertDeliverableEmail, isPlaceholderEmail } from '../lib/email-validator.js';
import { AppError } from '../lib/errors.js';
import { sameName } from '../lib/names.js';
import type { ServiceDeps } from './deps.js';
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
const STEP_UP_EXPIRED_MESSAGE = 'Tu verificación venció. Por seguridad, inicia sesión de nuevo.';
const ACCOUNT_EXISTS_MESSAGE = 'Ya tienes una cuenta con este celular. Ingresa con tu contraseña o recupérala.';

export class AuthService {
  private readonly jwtKey: Uint8Array;
  private readonly face: FaceVerifier;

  constructor(private readonly d: ServiceDeps) {
    this.jwtKey = new TextEncoder().encode(d.config.JWT_SECRET);
    this.face = new FaceVerifier(d);
  }

  private hashOtp(otpId: string, code: string): string {
    return createHmac('sha256', this.d.config.JWT_SECRET).update(`${otpId}:${code}`).digest('hex');
  }

  private hashPassword(userId: string, password: string): string {
    return createHmac('sha256', this.d.config.JWT_SECRET).update(`${userId}:${password}`).digest('hex');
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

  private async validateOtpCode(otp: Otp, code: string): Promise<Otp> {
    const now = this.d.clock.now();
    if (otp.consumedAt || otp.expiresAt <= now || otp.attempts >= this.d.config.OTP_MAX_ATTEMPTS) {
      throw new AppError('OTP_INVALID', 'Código de verificación inválido o vencido');
    }

    if (otp.verificationMode === 'twilio_verify' && !otp.verifiedAt) {
      const approved = this.d.otp.verifyExternal ? await this.d.otp.verifyExternal(otp.phone, code) : false;
      if (!approved) {
        otp.attempts += 1;
        await this.d.repos.otps.update(otp);
        throw new AppError('OTP_INVALID', 'Código de verificación inválido o vencido', {
          attemptsLeft: Math.max(0, this.d.config.OTP_MAX_ATTEMPTS - otp.attempts),
        });
      }
      // Fijamos el hash verificado para permitir que el paso final de registro consuma este mismo OTP sin doble consulta a Twilio Verify.
      otp.verifiedAt = now;
      otp.codeHash = this.hashOtp(otp.id, code);
      otp.verificationMode = 'local';
      await this.d.repos.otps.update(otp);
      return otp;
    }

    const a = Buffer.from(otp.codeHash, 'hex');
    const b = Buffer.from(this.hashOtp(otp.id, code), 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      throw new AppError('OTP_INVALID', 'Código de verificación inválido o vencido', {
        attemptsLeft: Math.max(0, this.d.config.OTP_MAX_ATTEMPTS - otp.attempts),
      });
    }

    if (!otp.verifiedAt) {
      otp.verifiedAt = now;
      await this.d.repos.otps.update(otp);
    }
    return otp;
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

    // 1b) Una cuenta protegida (con contraseña o KYC aprobado) no se re-enrola con solo un OTP de WhatsApp:
    // debe ingresar con contraseña (step-up de dispositivo nuevo) o recuperarla. Se corta antes de consumir el OTP.
    const existing = await this.d.repos.users.byPhone(input.phone);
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
      ? `pendiente+${input.phone.replace(/\D/g, '')}@pendiente.cuypay.com`
      : await assertDeliverableEmail(rawEmail, { isLive });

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
        user.passwordHash = this.hashPassword(user.id, input.password);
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
        passwordHash: input.password ? this.hashPassword(userId, input.password) : undefined,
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
    if (requestedEmail && requestedEmail !== user.email.toLowerCase() && otp.email && otp.email.toLowerCase() !== requestedEmail) {
      throw new AppError('OTP_INVALID', 'El código ingresado no corresponde al nuevo correo electrónico.');
    }

    // Antes de consumir el código: un nombre bloqueado no debe quemar el OTP.
    AuthService.assertNameEditable(user, input);
    await this.validateOtpCode(otp, input.otpCode);

    const now = this.d.clock.now();
    otp.consumedAt = now;
    await this.d.repos.otps.update(otp);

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
    const user = await this.d.repos.users.byPhone(input.phone);
    if (!user) {
      throw new AppError('UNAUTHORIZED', 'Celular o contraseña incorrectos');
    }
    let pendingPasswordHash: string | null = null;
    if (!user.passwordHash) {
      // Migración suave: si el usuario se registró antes del soporte de contraseña, la fijamos en este
      // primer login — pero solo cuando el dispositivo está demostrado (conocido o step-up completo).
      pendingPasswordHash = this.hashPassword(user.id, input.password);
    } else {
      const expectedHash = Buffer.from(user.passwordHash, 'hex');
      const actualHash = Buffer.from(this.hashPassword(user.id, input.password), 'hex');
      if (expectedHash.length !== actualHash.length || !timingSafeEqual(expectedHash, actualHash)) {
        throw new AppError('UNAUTHORIZED', 'Celular o contraseña incorrectos');
      }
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
    const user = await this.d.repos.users.byPhone(input.phone);
    if (!user) {
      throw new AppError('NOT_FOUND', 'No encontramos una cuenta con ese celular.');
    }
    await assertNotFrozen(this.d, user.id);

    const trimmedPubKey = input.devicePublicKey?.trim() || null;
    if (trimmedPubKey) p256PublicKeyFromX963(trimmedPubKey);

    return this.createStepUp(user, {
      purpose: 'password_reset',
      deviceName: input.deviceName,
      devicePublicKey: trimmedPubKey,
      pendingPasswordHash: this.hashPassword(user.id, input.newPassword),
    });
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
    const { ticket: t, user } = await this.loadStepUp(input.ticketId);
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

    const phoneOtp = await this.checkStepUpCode(t.phoneOtpId, input.phoneCode);
    const emailOtp = t.requiresEmail ? await this.checkStepUpCode(t.emailOtpId, input.emailCode) : null;
    const ok = Boolean(phoneOtp) && (!t.requiresEmail || Boolean(emailOtp));
    const now = this.d.clock.now();
    if (!ok) {
      t.attempts += 1;
      t.updatedAt = now;
      if (t.attempts >= STEP_UP_MAX_ATTEMPTS) {
        await this.burnStepUp(t);
        this.d.logger.warn({ security: 'step_up_locked', userId: user.id, ticketId: t.id }, 'step-up attempts exhausted');
        throw new AppError('STEP_UP_EXPIRED', 'Superaste los intentos permitidos. Por seguridad, inicia sesión de nuevo.');
      }
      await this.d.repos.securityTickets.update(t);
      throw new AppError('OTP_INVALID', 'Los códigos no son correctos. Revisa el código del celular y el de tu correo.', {
        attemptsLeft: STEP_UP_MAX_ATTEMPTS - t.attempts,
      });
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

  private async loadFaceStepUp(ticketId: string) {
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
    if (user.passwordHash) {
      if (!input.currentPassword) {
        throw new AppError('VALIDATION_ERROR', 'Ingresa tu contraseña actual para cambiarla');
      }
      const expectedHash = Buffer.from(user.passwordHash, 'hex');
      const actualHash = Buffer.from(this.hashPassword(user.id, input.currentPassword), 'hex');
      if (expectedHash.length !== actualHash.length || !timingSafeEqual(expectedHash, actualHash)) {
        throw new AppError('UNAUTHORIZED', 'La contraseña actual no es correcta');
      }
    }
    user.passwordHash = this.hashPassword(user.id, input.newPassword);
    user.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(user);
  }

  // ───────────── Login por desafío ─────────────

  async createChallenge(deviceId: string) {
    const device = await this.d.repos.devices.byId(deviceId);
    if (!device || device.revokedAt) throw new AppError('UNAUTHORIZED', 'Dispositivo no reconocido');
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
    if (!user) throw new AppError('UNAUTHORIZED', 'Usuario inexistente');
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
    if (!device || device.revokedAt || !user) throw new AppError('UNAUTHORIZED', 'Sesión revocada');
    await assertNotFrozen(this.d, user.id);
    device.lastUsedAt = now;
    await this.d.repos.devices.update(device);
    return this.issueSession(user, device, rec.familyId);
  }

  async logout(claims: AccessClaims): Promise<void> {
    await this.d.repos.refreshTokens.revokeFamily(claims.sessionFamilyId, this.d.clock.now());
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

  checkPassword(user: User, password: string): boolean {
    if (!user.passwordHash) return false;
    const expected = Buffer.from(user.passwordHash, 'hex');
    const actual = Buffer.from(this.hashPassword(user.id, password), 'hex');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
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
    const otp = await this.d.repos.otps.byId(otpId);
    const now = this.d.clock.now();
    if (!otp || otp.purpose !== purpose || otp.channel !== 'email' || otp.consumedAt) {
      throw new AppError('OTP_INVALID', 'Código inválido o vencido');
    }
    if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
    if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
    const expected = Buffer.from(otp.codeHash, 'hex');
    const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      throw new AppError('OTP_INVALID', 'Código incorrecto');
    }
    otp.consumedAt = now;
    otp.verifiedAt = now;
    await this.d.repos.otps.update(otp);
    return otp;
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
    const otp = await this.d.repos.otps.byId(otpId);
    const now = this.d.clock.now();
    if (!otp || otp.purpose !== 'email_verify' || otp.channel !== 'email' || otp.consumedAt || otp.email !== email) {
      throw new AppError('OTP_INVALID', 'Código de correo inválido o vencido');
    }
    if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
    if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
    const expected = Buffer.from(otp.codeHash, 'hex');
    const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      otp.attempts += 1;
      await this.d.repos.otps.update(otp);
      throw new AppError('OTP_INVALID', 'Código de correo incorrecto');
    }
    otp.verifiedAt = now;
    await this.d.repos.otps.update(otp);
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
    const otp = await this.d.repos.otps.byId(otpId);
    const now = this.d.clock.now();
    if (!otp || otp.purpose !== 'auth' || otp.consumedAt || otp.phone !== phone) {
      throw new AppError('OTP_INVALID', 'Código de celular inválido o vencido');
    }
    if (otp.expiresAt.getTime() < now.getTime()) throw new AppError('OTP_INVALID', 'El código venció. Pide uno nuevo.');
    if (otp.attempts >= 5) throw new AppError('OTP_INVALID', 'Demasiados intentos. Pide un código nuevo.');
    if (otp.verificationMode === 'twilio_verify' && !otp.verifiedAt) {
      const approved = this.d.otp.verifyExternal ? await this.d.otp.verifyExternal(otp.phone, code.trim()) : false;
      if (!approved) {
        otp.attempts += 1;
        await this.d.repos.otps.update(otp);
        throw new AppError('OTP_INVALID', 'Código de celular incorrecto');
      }
    } else if (!otp.verifiedAt) {
      const expected = Buffer.from(otp.codeHash, 'hex');
      const actual = Buffer.from(this.hashOtp(otp.id, code.trim()), 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        otp.attempts += 1;
        await this.d.repos.otps.update(otp);
        throw new AppError('OTP_INVALID', 'Código de celular incorrecto');
      }
    }
    otp.verifiedAt = now;
    await this.d.repos.otps.update(otp);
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
    return { userId, deviceId, sessionFamilyId };
  }
}
