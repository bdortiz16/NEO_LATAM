import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { AdminRole, AdminUser } from '../../domain/admin.js';
import { newId } from '../../lib/clock.js';
import { AppError } from '../../lib/errors.js';
import { generateTempPassword, hashPassword, verifyPassword } from '../../lib/password.js';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import type { ServiceDeps } from '../deps.js';
import type { AdminContext, AuditService } from './audit.js';
import { presentAdmin } from './presenters.js';

const MFA_TTL_MS = 5 * 60_000;
const MFA_MAX_ATTEMPTS = 5;
const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60_000;

interface MfaChallenge {
  adminId: string;
  expiresAt: number;
  attempts: number;
  ip: string | null;
  userAgent: string | null;
  /** sha256(mfaToken:código) del código enviado por correo (un solo uso). */
  emailCodeHash?: string;
}

function maskEmail(email: string): string {
  const [u = '', d = ''] = email.split('@');
  return `${u.slice(0, 2)}${'*'.repeat(Math.max(1, u.length - 2))}@${d}`;
}

export interface AdminClaims {
  adminId: string;
  sessionId: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

/**
 * Autenticación del portal admin: contraseña (scrypt) + TOTP obligatorio → JWT corto
 * (aud=cuypay-admin, clave distinta de la de clientes), revocable por sesión (logout).
 */
export class AdminAuthService {
  private readonly key: Uint8Array;
  /** Desafíos MFA pendientes (por hash del mfaToken). En varias instancias: Redis con TTL. */
  private readonly mfa = new Map<string, MfaChallenge>();
  /** Hash scrypt de relleno para igualar tiempos cuando el correo no existe. */
  private dummyHash: Promise<string> | null = null;

  constructor(
    private readonly d: ServiceDeps,
    private readonly audit: AuditService,
  ) {
    this.key = new TextEncoder().encode(d.config.ADMIN_JWT_SECRET);
  }

  private ctxFor(admin: AdminUser, ip: string | null, userAgent: string | null): AdminContext {
    return { admin, ip, userAgent };
  }

  // ───────────── Login ─────────────

  async login(email: string, password: string, ip: string | null, userAgent: string | null) {
    const now = this.d.clock.now();
    const cleanEmail = email.trim().toLowerCase();
    let admin = await this.d.repos.adminUsers.byEmail(cleanEmail);
    if (!admin) {
      this.dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
      await verifyPassword(password, await this.dummyHash);
      throw new AppError('UNAUTHORIZED', 'Credenciales inválidas');
    }

    if (admin.lockedUntil && admin.lockedUntil > now) {
      throw new AppError('UNAUTHORIZED', 'Cuenta bloqueada temporalmente por intentos fallidos', { lockedUntil: admin.lockedUntil.toISOString() });
    }

    const ok = await verifyPassword(password, admin.passwordHash);
    if (!ok || admin.status !== 'active') {
      if (!ok) {
        admin.failedLoginCount += 1;
        if (admin.failedLoginCount >= MAX_FAILED_LOGINS) {
          admin.lockedUntil = new Date(now.getTime() + LOCK_MS);
          admin.failedLoginCount = 0;
          await this.audit.record(this.ctxFor(admin, ip, userAgent), { action: 'admin.locked', targetType: 'admin', targetId: admin.id, reason: 'too_many_failed_logins' });
        }
        admin.updatedAt = now;
        await this.d.repos.adminUsers.update(admin);
      }
      throw new AppError('UNAUTHORIZED', 'Credenciales inválidas');
    }

    // Login exitoso: resetear contadores
    admin.failedLoginCount = 0;
    admin.lockedUntil = null;
    await this.d.repos.adminUsers.update(admin);

    const token = randomBytes(32).toString('base64url');
    // Limpieza oportunista.
    for (const [k, v] of this.mfa) if (v.expiresAt <= now.getTime()) this.mfa.delete(k);
    const challenge: MfaChallenge = { adminId: admin.id, expiresAt: now.getTime() + MFA_TTL_MS, attempts: 0, ip, userAgent };
    // Código de un solo uso por correo (además del TOTP, que sigue valiendo como respaldo).
    let emailSent = false;
    if (this.d.emailOtp?.isConfigured) {
      const emailCode = String(randomInt(0, 1_000_000)).padStart(6, '0');
      challenge.emailCodeHash = sha(`${token}:${emailCode}`);
      try {
        await this.d.emailOtp.sendEmailOtp({ email: admin.email, code: emailCode, purpose: 'login', firstName: admin.name });
        emailSent = true;
      } catch (err) {
        challenge.emailCodeHash = undefined;
        this.d.logger.warn({ err, adminId: admin.id }, 'no se pudo enviar el código MFA por correo; solo TOTP');
      }
    }
    this.mfa.set(sha(token), challenge);
    return {
      mfaToken: token,
      mfaRequired: true as const,
      expiresIn: MFA_TTL_MS / 1000,
      emailSent,
      maskedEmail: emailSent ? maskEmail(admin.email) : null,
    };
  }

  async verifyMfa(mfaToken: string, code: string, ip: string | null, userAgent: string | null) {
    const now = this.d.clock.now();
    const h = sha(mfaToken);
    const ch = this.mfa.get(h);
    if (!ch || ch.expiresAt <= now.getTime()) {
      this.mfa.delete(h);
      throw new AppError('UNAUTHORIZED', 'Sesión de verificación inválida o vencida; inicia sesión de nuevo');
    }
    const admin = await this.d.repos.adminUsers.byId(ch.adminId);
    if (!admin || admin.status !== 'active') {
      this.mfa.delete(h);
      throw new AppError('UNAUTHORIZED', 'Credenciales inválidas');
    }

    const cleanCode = code.trim();
    const emailOk =
      !!ch.emailCodeHash &&
      (() => {
        const a = Buffer.from(ch.emailCodeHash!, 'hex');
        const b = Buffer.from(sha(`${mfaToken}:${cleanCode}`), 'hex');
        return a.length === b.length && timingSafeEqual(a, b);
      })();
    const step = emailOk ? null : verifyTotp(admin.totpSecret, cleanCode, now);

    if (!emailOk && (step === null || (admin.lastTotpStep !== null && step <= admin.lastTotpStep))) {
      ch.attempts += 1;
      if (ch.attempts >= MFA_MAX_ATTEMPTS) this.mfa.delete(h);
      throw new AppError('UNAUTHORIZED', 'Código de verificación inválido', { attemptsLeft: Math.max(0, MFA_MAX_ATTEMPTS - ch.attempts) });
    }
    this.mfa.delete(h);
    if (step !== null) admin.lastTotpStep = step;
    admin.failedLoginCount = 0;
    admin.lockedUntil = null;
    admin.lastLoginAt = now;
    admin.updatedAt = now;
    await this.d.repos.adminUsers.update(admin);

    const ttl = this.d.config.ADMIN_TOKEN_TTL_SECONDS;
    const sessionId = newId('ads', now);
    await this.d.repos.adminSessions.create({
      id: sessionId,
      adminId: admin.id,
      createdAt: now,
      expiresAt: new Date(now.getTime() + ttl * 1000),
      revokedAt: null,
      ip,
      userAgent,
    });
    const iat = Math.floor(now.getTime() / 1000);
    const accessToken = await new SignJWT({ sid: sessionId, role: admin.role, typ: 'admin' })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(admin.id)
      .setIssuer(this.d.config.JWT_ISSUER)
      .setAudience(this.d.config.ADMIN_JWT_AUDIENCE)
      .setIssuedAt(iat)
      .setExpirationTime(iat + ttl)
      .setJti(sessionId)
      .sign(this.key);
    await this.audit.record(this.ctxFor(admin, ip, userAgent), { action: 'admin.login', targetType: 'admin', targetId: admin.id, reason: null });
    return { accessToken, expiresIn: ttl, admin: presentAdmin(admin) };
  }

  /** Verifica el Bearer admin; la sesión debe seguir vigente y el usuario activo (rol leído de la BD). */
  async authenticate(token: string): Promise<{ claims: AdminClaims; admin: AdminUser }> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.key, {
        issuer: this.d.config.JWT_ISSUER,
        audience: this.d.config.ADMIN_JWT_AUDIENCE,
        algorithms: ['HS256'],
        currentDate: this.d.clock.now(),
      }));
    } catch {
      throw new AppError('UNAUTHORIZED', 'Token admin inválido o vencido');
    }
    const adminId = payload.sub;
    const sessionId = payload.sid;
    if (typeof adminId !== 'string' || typeof sessionId !== 'string' || payload.typ !== 'admin') throw new AppError('UNAUTHORIZED', 'Token admin inválido');
    const session = await this.d.repos.adminSessions.byId(sessionId);
    if (!session || session.revokedAt || session.adminId !== adminId) throw new AppError('UNAUTHORIZED', 'Sesión admin revocada');
    const admin = await this.d.repos.adminUsers.byId(adminId);
    if (!admin || admin.status !== 'active') throw new AppError('UNAUTHORIZED', 'Usuario admin deshabilitado');
    return { claims: { adminId, sessionId }, admin };
  }

  async logout(ctx: AdminContext, sessionId: string): Promise<void> {
    await this.d.repos.adminSessions.revoke(sessionId, this.d.clock.now());
    await this.audit.record(ctx, { action: 'admin.logout', targetType: 'admin', targetId: ctx.admin.id, reason: null });
  }

  async changePassword(ctx: AdminContext, currentPassword: string, newPassword: string): Promise<void> {
    const admin = await this.d.repos.adminUsers.byId(ctx.admin.id);
    if (!admin || !(await verifyPassword(currentPassword, admin.passwordHash))) throw new AppError('UNAUTHORIZED', 'Contraseña actual incorrecta');
    admin.passwordHash = await hashPassword(newPassword);
    admin.updatedAt = this.d.clock.now();
    await this.d.repos.adminUsers.update(admin);
    await this.audit.record(ctx, { action: 'admin.password_changed', targetType: 'admin', targetId: admin.id, reason: 'self-service' });
  }

  // ───────────── Gestión de usuarios admin (solo owner) ─────────────

  private enrollment(admin: AdminUser, tempPassword: string) {
    return {
      admin: presentAdmin(admin),
      temporaryPassword: tempPassword,
      totpSecret: admin.totpSecret,
      otpauthUrl: otpauthUrl(this.d.config.ADMIN_TOTP_ISSUER, admin.email, admin.totpSecret),
    };
  }

  /**
   * Recuperación del owner desde variables de entorno (ADMIN_OWNER_RESET=1 + ADMIN_SEED_*):
   * fija contraseña y TOTP del owner indicado (lo crea si no existe) y deshabilita cualquier otro
   * admin que todavía use una contraseña/TOTP de desarrollo conocida (públicas en el repositorio).
   */
  async resetOwnerFromEnv(input: { email: string; name: string; password: string; totpSecret: string; retireEmails?: string[] }): Promise<{ created: boolean; disabled: string[] }> {
    const now = this.d.clock.now();
    const email = input.email.trim().toLowerCase();
    let admin = await this.d.repos.adminUsers.byEmail(email);
    let created = false;
    if (!admin) {
      admin = await this.createRaw({ email, name: input.name, role: 'owner', password: input.password, totpSecret: input.totpSecret });
      created = true;
    } else {
      admin.role = 'owner';
      admin.status = 'active';
      admin.passwordHash = await hashPassword(input.password);
      admin.totpSecret = input.totpSecret;
      admin.lastTotpStep = null;
      admin.failedLoginCount = 0;
      admin.lockedUntil = null;
      admin.updatedAt = now;
      await this.d.repos.adminUsers.update(admin);
    }
    const KNOWN_DEFAULT_PASSWORDS = ['CuyPay-Admin-Dev-2026!', 'Admin2026*', 'CuyPay2026*', 'admin123456'];
    const KNOWN_DEFAULT_TOTP = 'CUYPAYDEVADMINTOTPSECRET234567AB';
    const disabled: string[] = [];
    const retire = new Set((input.retireEmails ?? []).map((e) => e.trim().toLowerCase()));
    for (const other of await this.d.repos.adminUsers.list()) {
      if (other.id === admin.id || other.status === 'disabled') continue;
      let weak = other.totpSecret === KNOWN_DEFAULT_TOTP || retire.has(other.email.toLowerCase());
      for (const pw of KNOWN_DEFAULT_PASSWORDS) {
        if (!weak && (await verifyPassword(pw, other.passwordHash))) weak = true;
      }
      if (weak) {
        other.status = 'disabled';
        other.updatedAt = now;
        await this.d.repos.adminUsers.update(other);
        disabled.push(other.email);
      }
    }
    return { created, disabled };
  }

  /** Crea un admin sin auditar (seed / bootstrap). */
  async createRaw(input: { email: string; name: string; role: AdminRole; password: string; totpSecret?: string }): Promise<AdminUser> {
    const now = this.d.clock.now();
    const admin: AdminUser = {
      id: newId('adm', now),
      email: input.email.trim().toLowerCase(),
      name: input.name.trim(),
      role: input.role,
      status: 'active',
      passwordHash: await hashPassword(input.password),
      totpSecret: input.totpSecret ?? generateTotpSecret(),
      lastTotpStep: null,
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.adminUsers.create(admin);
    return admin;
  }

  async list() {
    return { items: (await this.d.repos.adminUsers.list()).map(presentAdmin) };
  }

  async create(ctx: AdminContext, input: { email: string; name: string; role: AdminRole; reason: string }) {
    if (await this.d.repos.adminUsers.byEmail(input.email)) throw new AppError('CONFLICT', 'Ya existe un usuario admin con ese correo', { field: 'email' });
    const temp = generateTempPassword();
    const admin = await this.createRaw({ email: input.email, name: input.name, role: input.role, password: temp });
    await this.audit.record(ctx, { action: 'admin_user.create', targetType: 'admin', targetId: admin.id, reason: input.reason, before: null, after: presentAdmin(admin) });
    return this.enrollment(admin, temp);
  }

  private async assertNotLastOwner(target: AdminUser, next: { role?: AdminRole; status?: string }) {
    const losesOwner = target.role === 'owner' && target.status === 'active' && ((next.role && next.role !== 'owner') || next.status === 'disabled');
    if (!losesOwner) return;
    const owners = (await this.d.repos.adminUsers.list()).filter((a) => a.role === 'owner' && a.status === 'active');
    if (owners.length <= 1) throw new AppError('CONFLICT', 'Debe quedar al menos un owner activo');
  }

  async update(ctx: AdminContext, id: string, input: { role?: AdminRole; status?: 'active' | 'disabled'; name?: string; reason: string }) {
    const admin = await this.d.repos.adminUsers.byId(id);
    if (!admin) throw new AppError('NOT_FOUND', 'Usuario admin no encontrado');
    await this.assertNotLastOwner(admin, input);
    const before = presentAdmin(admin);
    if (input.role) admin.role = input.role;
    if (input.status) admin.status = input.status;
    if (input.name) admin.name = input.name.trim();
    admin.updatedAt = this.d.clock.now();
    await this.d.repos.adminUsers.update(admin);
    if (input.status === 'disabled') await this.d.repos.adminSessions.revokeByAdmin(admin.id, this.d.clock.now());
    await this.audit.record(ctx, { action: 'admin_user.update', targetType: 'admin', targetId: admin.id, reason: input.reason, before, after: presentAdmin(admin) });
    return presentAdmin(admin);
  }

  /** Nueva contraseña temporal + nuevo secreto TOTP (p. ej. teléfono perdido). Revoca sesiones. */
  async resetCredentials(ctx: AdminContext, id: string, reason: string) {
    const admin = await this.d.repos.adminUsers.byId(id);
    if (!admin) throw new AppError('NOT_FOUND', 'Usuario admin no encontrado');
    const temp = generateTempPassword();
    admin.passwordHash = await hashPassword(temp);
    admin.totpSecret = generateTotpSecret();
    admin.lastTotpStep = null;
    admin.failedLoginCount = 0;
    admin.lockedUntil = null;
    admin.updatedAt = this.d.clock.now();
    await this.d.repos.adminUsers.update(admin);
    await this.d.repos.adminSessions.revokeByAdmin(admin.id, this.d.clock.now());
    await this.audit.record(ctx, { action: 'admin_user.reset_credentials', targetType: 'admin', targetId: admin.id, reason });
    return this.enrollment(admin, temp);
  }
}
