import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  DEFAULT_BUSINESS_FEATURES,
  type BrebKey,
  type BusinessDevice,
  type BusinessDocumentRef,
  type BusinessFeatures,
  type BusinessInvite,
  type BusinessStatus,
  type Card,
  type Transaction,
  type User,
} from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { assertDeliverableEmail } from '../lib/email-validator.js';
import { AppError } from '../lib/errors.js';
import { AMBIGUOUS_PROVIDER_REASON, isDefinitiveProviderRejection } from '../lib/provider-errors.js';
import type { AuthService, AuthSessionResult } from './auth.js';
import type { AdminContext, AuditService } from './admin/audit.js';
import type { DepositService } from './deposits.js';
import { KeyedMutex, type ServiceDeps } from './deps.js';
import { assertNotFrozen, computeTransferFeeMinor, getTransferFeesSettings } from './runtime-config.js';
import type { LedgerService } from './ledger.js';

const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('business_mono_timeout')), ms);
    timer.unref?.();
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const ALLOWED_DOC_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_DOC_BYTES = 3 * 1024 * 1024; // 3 MB por cara

function parseImageDataUrl(raw: string, field: string): { mime: string; ext: string; data: Buffer } {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(raw.trim());
  if (!m) throw new AppError('VALIDATION_ERROR', 'Formato de imagen inválido (usa JPG, PNG o WebP).', { field });
  const mime = m[1]!.toLowerCase();
  const ext = ALLOWED_DOC_MIMES[mime];
  if (!ext) throw new AppError('VALIDATION_ERROR', 'Solo se permiten imágenes JPG, PNG o WebP.', { field });
  const data = Buffer.from(m[2]!.replace(/\s+/g, ''), 'base64');
  if (data.length < 100 || data.length > MAX_DOC_BYTES) {
    throw new AppError('VALIDATION_ERROR', 'La imagen debe pesar máximo 3 MB.', { field });
  }
  return { mime: mime === 'image/jpg' ? 'image/jpeg' : mime, ext, data };
}

function docStoreDir(): string | null {
  const storePath = process.env.STORE_PATH || (process.env.NODE_ENV === 'test' ? null : '/tmp/cuypay_store.json');
  return storePath ? join(dirname(storePath), 'business-docs') : null;
}

export type BusinessKeyKind = 'name' | 'document' | 'number';

/** Sufijo de la llave Bre-B: 1-12 caracteres A-Z/0-9 (Mono antepone `@XT` + 8 caracteres aleatorios). */
export function normalizeBusinessKeySuffix(kind: BusinessKeyKind, raw: string): string {
  const base = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  if (kind === 'name') {
    const letters = base.replace(/[^A-Z0-9]/g, '');
    if (letters.length < 2) throw new AppError('VALIDATION_ERROR', 'Escribe un nombre de al menos 2 letras.', { field: 'value' });
    return letters.slice(0, 12);
  }
  const digits = base.replace(/\D/g, '');
  if (kind === 'document') {
    if (digits.length < 5 || digits.length > 12) {
      throw new AppError('VALIDATION_ERROR', 'La cédula o el NIT debe tener entre 5 y 12 dígitos.', { field: 'value' });
    }
    return digits;
  }
  const local = digits.length === 12 && digits.startsWith('57') ? digits.slice(2) : digits;
  if (local.length < 7 || local.length > 12) {
    throw new AppError('VALIDATION_ERROR', 'El número debe tener entre 7 y 12 dígitos.', { field: 'value' });
  }
  return local;
}

function normalizeNit(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  // "901.799.579-1" → 9017995791 (con DV) o 901799579 (sin DV): se guarda tal cual en dígitos.
  if (digits.length < 6 || digits.length > 12) throw new AppError('VALIDATION_ERROR', 'NIT inválido', { field: 'nit' });
  return digits;
}

function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('57') ? digits.slice(2) : digits;
  if (!/^3\d{9}$/.test(local)) throw new AppError('VALIDATION_ERROR', 'Celular inválido (10 dígitos, empieza por 3)', { field: 'phone' });
  return `+57${local}`;
}

function assertPassword(pw: string) {
  if (pw.length < 8 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) {
    throw new AppError('VALIDATION_ERROR', 'La contraseña debe tener mínimo 8 caracteres, con letras y números.', { field: 'password' });
  }
}

export interface BusinessKeyView {
  id: string;
  status: BrebKey['status'];
  /** Llave completa (`@XT…`) o null mientras Mono la aprovisiona. */
  key: string | null;
  kind: BusinessKeyKind | null;
  collectionId: string;
  createdAt: string;
}

/**
 * Cuentas de empresa creadas desde la web (Neo Empresas) y su llave Bre-B de recaudo en Mono.
 * La cuenta es un `User` con perfil `business`: reutiliza ledger, límites y movimientos.
 */
export class BusinessService {
  constructor(
    private readonly d: ServiceDeps,
    private readonly auth: AuthService,
    private readonly ledger: LedgerService,
    private readonly deposits: DepositService,
    private readonly audit: AuditService,
    private readonly mutex: KeyedMutex = new KeyedMutex(),
  ) {}

  // ───────────── Registro e ingreso ─────────────

  async signupStart(input: {
    legalName: string;
    nit: string;
    representativeName: string;
    representativeDocType?: 'CC' | 'CE' | 'PA' | 'NIT';
    representativeDocNumber?: string;
    address?: string;
    city?: string;
    email: string;
    phone: string;
    password: string;
  }): Promise<{ otpId: string; maskedEmail: string; expiresAt: Date }> {
    const legalName = input.legalName.trim().replace(/\s+/g, ' ');
    const representativeName = input.representativeName.trim().replace(/\s+/g, ' ');
    if (legalName.length < 3) throw new AppError('VALIDATION_ERROR', 'Razón social inválida', { field: 'legalName' });
    if (representativeName.split(' ').length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Escribe nombre y apellido del representante', { field: 'representativeName' });
    }
    const nit = normalizeNit(input.nit);
    const phone = normalizePhone(input.phone);
    assertPassword(input.password);
    const email = await assertDeliverableEmail(input.email.trim().toLowerCase(), {
      isLive: this.d.config.PROVIDERS_MODE === 'live',
    });

    const now = this.d.clock.now();
    const byEmail = await this.d.repos.users.byEmail(email);
    let user: User;
    if (byEmail) {
      if (byEmail.deletedAt) {
        throw new AppError(
          'FORBIDDEN',
          'Esta cuenta fue cerrada definitivamente y sus registros permanecen en custodia legal de cumplimiento (10 años). Si requieres asistencia, escribe a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_CLOSED' },
        );
      }
      // Se permite reintentar el registro solo si nunca confirmó el correo.
      if (byEmail.business?.status !== 'email_pending') {
        throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este correo. Ingresa con tu contraseña.');
      }
      user = byEmail;
    } else {
      const byPhone = await this.d.repos.users.byPhone(phone);
      if (byPhone?.deletedAt) {
        throw new AppError(
          'FORBIDDEN',
          'Esta cuenta fue cerrada definitivamente y sus registros permanecen en custodia legal de cumplimiento (10 años). Si requieres asistencia, escribe a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_CLOSED' },
        );
      }
      if (byPhone) throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este celular.');
      const duplicateNit = (await this.d.repos.users.listAll()).find(
        (u) => u.business && u.business.nit === nit && u.business.status !== 'rejected',
      );
      if (duplicateNit?.deletedAt) {
        throw new AppError(
          'FORBIDDEN',
          'La empresa con este NIT tiene una cuenta cerrada en custodia legal de cumplimiento. Contacta a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_CLOSED' },
        );
      }
      if (duplicateNit) throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta de empresa con este NIT.');
      const [first, ...rest] = representativeName.split(' ');
      user = {
        id: newId('usr', now),
        phone,
        email,
        firstName: first!,
        lastName: rest.join(' '),
        country: 'CO',
        kycStatus: 'pending',
        tier: 'basic',
        createdAt: now,
        updatedAt: now,
      } as User;
    }
    user.accountType = 'business';
    user.phone = phone;
    user.passwordHash = this.auth.passwordHashFor(user.id, input.password);
    user.business = {
      legalName,
      nit,
      representativeName,
      representativeDocType: input.representativeDocType,
      representativeDocNumber: input.representativeDocNumber?.trim(),
      address: input.address?.trim(),
      city: input.city?.trim(),
      status: 'email_pending',
    };
    user.updatedAt = now;
    if (byEmail) await this.d.repos.users.update(user);
    else await this.d.repos.users.create(user);
    return this.auth.sendEmailCode(user, 'email_verify');
  }

  async signupVerify(input: { otpId: string; code: string; deviceName?: string; devicePublicKey?: string }): Promise<AuthSessionResult> {
    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'email_verify');
    const user = otp.userId ? await this.d.repos.users.byId(otp.userId) : null;
    if (!user?.business || user.deletedAt) throw new AppError('NOT_FOUND', 'Cuenta no encontrada');
    const now = this.d.clock.now();
    user.emailVerifiedAt = now;
    if (user.business.status === 'email_pending') user.business.status = 'pending_review';
    user.updatedAt = now;
    await this.d.repos.users.update(user);
    this.d.logger.info({ userId: user.id, nit: user.business.nit }, 'business signup verified (pending review)');
    return input.deviceName && input.devicePublicKey
      ? this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
      : this.auth.issueWebSession(user);
  }

  /** Contraseña correcta → código al correo (segundo factor). */
  async loginStart(input: { email: string; password: string }) {
    const user = await this.d.repos.users.byEmail(input.email.trim().toLowerCase());
    if (!user?.business || user.deletedAt || !this.auth.checkPassword(user, input.password)) {
      throw new AppError('UNAUTHORIZED', 'Correo o contraseña incorrectos');
    }
    if (user.business.status === 'blocked' || user.business.status === 'suspended') {
      throw new AppError('FORBIDDEN', 'Tu cuenta de empresa está suspendida o bloqueada. Escríbenos a empresas@neolatam.com.');
    }
    if (user.business.status === 'email_pending') return this.auth.sendEmailCode(user, 'email_verify');
    return this.auth.sendEmailCode(user, 'login_step_up');
  }

  async loginVerify(input: { otpId: string; code: string; deviceName?: string; devicePublicKey?: string }): Promise<AuthSessionResult> {
    const otp = await this.d.repos.otps.byId(input.otpId);
    if (otp?.purpose === 'email_verify') return this.signupVerify(input);
    const consumed = await this.auth.consumeEmailCode(input.otpId, input.code, 'login_step_up');
    const user = consumed.userId ? await this.d.repos.users.byId(consumed.userId) : null;
    if (!user?.business || user.deletedAt) throw new AppError('UNAUTHORIZED', 'Cuenta no encontrada');
    if (user.business.status === 'blocked' || user.business.status === 'suspended') {
      throw new AppError('FORBIDDEN', 'Tu cuenta de empresa está suspendida o bloqueada.');
    }
    return input.deviceName && input.devicePublicKey
      ? this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
      : this.auth.issueWebSession(user);
  }

  // ───────────── Panel ─────────────

  private requireBusiness(user: User): asserts user is User & { business: NonNullable<User['business']> } {
    if (!user.business) throw new AppError('FORBIDDEN', 'Esta sesión no corresponde a una cuenta de empresa');
  }

  effectiveFeatures(user: User): BusinessFeatures {
    return { ...DEFAULT_BUSINESS_FEATURES, ...(user.business?.features ?? {}) };
  }

  async overview(user: User) {
    this.requireBusiness(user);
    // Conciliación oportunista acotada (máx. 1,5 s, con throttle por empresa) para que el saldo Bre-B refleje abonos recientes al abrir/refrescar.
    await Promise.race([
      this.syncUserKey(user).catch(() => undefined),
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1_500);
        t.unref?.();
      }),
    ]);
    const [wallet, recaudoWallet, key, fees] = await Promise.all([
      this.ledger.wallet(user.id, 'COP'),
      this.ledger.wallet(`${user.id}:recaudo`, 'COP'),
      this.currentKey(user),
      getTransferFeesSettings(this.d),
    ]);
    return {
      business: this.presentProfile(user),
      balance: { currency: 'COP' as const, availableMinor: wallet.availableMinor.toString(), heldMinor: wallet.heldMinor.toString() },
      recaudoBalance: {
        currency: 'COP' as const,
        availableMinor: recaudoWallet.availableMinor.toString(),
        heldMinor: recaudoWallet.heldMinor.toString(),
      },
      key,
      transferFeeRule: fees.value.empresas,
    };
  }

  async payments(user: User, limit = 50) {
    this.requireBusiness(user);
    const txns = await this.d.repos.transactions.listByUser(user.id, { currency: 'COP', limit: Math.min(limit, 200) });
    return txns.filter((t) => t.type === 'deposit' || t.type === 'transfer' || t.type === 'card_pocket').map((t) => this.presentPayment(t));
  }

  presentProfile(user: User) {
    const b = user.business!;
    return {
      id: user.id,
      legalName: b.legalName,
      nit: b.nit,
      representativeName: b.representativeName,
      representativeDocType: b.representativeDocType ?? null,
      representativeDocNumber: b.representativeDocNumber ?? null,
      address: b.address ?? null,
      city: b.city ?? null,
      email: user.email,
      phone: user.phone,
      status: b.status,
      companyCode: b.companyCode ?? null,
      features: this.effectiveFeatures(user),
      documents: {
        hasFront: Boolean(b.documents?.idFront),
        hasBack: Boolean(b.documents?.idBack),
      },
      reviewNote: b.reviewNote ?? null,
      questionnaireCompleted: Boolean(b.questionnaire),
      kybStarted: Boolean(b.sumsubApplicantId),
      createdAt: user.createdAt.toISOString(),
    };
  }

  private presentPayment(t: Transaction) {
    return {
      id: t.id,
      type: t.type,
      direction: t.direction,
      payerName: t.payerName ?? t.title,
      payerDocument: t.payerDocument ?? null,
      payerBankIspb: t.payerBankIspb ?? null,
      endToEndId: t.endToEndId ?? null,
      subtitle: t.subtitle,
      amountMinor: t.amountMinor.toString(),
      currency: t.currency,
      status: t.status,
      flagged: t.flagged,
      providerRef: t.providerRef,
      createdAt: t.createdAt.toISOString(),
    };
  }

  // ───────────── Llave Bre-B (collection Mono) ─────────────

  private async monoKeyRecord(userId: string): Promise<BrebKey | null> {
    const keys = await this.d.repos.brebKeys.listByUser(userId);
    return keys.find((k) => k.provider === 'mono' && k.status !== 'replaced' && (k.purpose ?? 'primary') === 'primary') ?? null;
  }

  private async monoAllActiveKeys(userId: string): Promise<BrebKey[]> {
    const keys = await this.d.repos.brebKeys.listByUser(userId);
    return keys.filter((k) => k.provider === 'mono' && k.status !== 'replaced');
  }

  private presentKey(k: BrebKey): BusinessKeyView {
    return {
      id: k.id,
      status: k.status,
      key: k.alias || null,
      kind: k.customKeyKind ?? null,
      collectionId: k.providerKeyId,
      createdAt: k.createdAt.toISOString(),
    };
  }

  /** Devuelve la llave; si sigue aprovisionándose, consulta a Mono si ya quedó lista. */
  async currentKey(user: User): Promise<BusinessKeyView | null> {
    const k = await this.monoKeyRecord(user.id);
    if (!k) return null;
    if (k.status === 'pending') await this.refreshKey(k).catch(() => undefined);
    return this.presentKey(k);
  }

  private async ensurePrimaryMonoQr(k: BrebKey): Promise<void> {
    if ((k.purpose ?? 'primary') !== 'primary' || k.provider !== 'mono' || k.status !== 'active' || !k.providerKeyId) return;
    if (!this.d.mono?.listCollectionQrs || !this.d.mono?.createCollectionQr) return;
    try {
      const existing = await withTimeout(this.d.mono.listCollectionQrs(k.providerKeyId), 3_000);
      if (existing.length > 0) {
        const firstImg = existing.find((q) => Boolean(q.imageDataUrl))?.imageDataUrl ?? null;
        if (firstImg && !k.qrPayload) {
          k.qrPayload = firstImg;
          await this.d.repos.brebKeys.update(k).catch(() => undefined);
        }
        return;
      }
      const created = await withTimeout(
        this.d.mono.createCollectionQr(k.providerKeyId, { usageMode: 'multiple_use' }),
        3_000,
      );
      if (created.imageDataUrl && !k.qrPayload) {
        k.qrPayload = created.imageDataUrl;
        await this.d.repos.brebKeys.update(k).catch(() => undefined);
      }
    } catch {
      // Mejor esfuerzo: si Mono tarda, se reintenta en listQrs o el siguiente refresh.
    }
  }

  private async refreshKey(k: BrebKey): Promise<void> {
    if (!this.d.mono?.getCollection) return;
    const col = await this.d.mono.getCollection(k.providerKeyId);
    if (!col) return;
    let dirty = false;
    if (col.keyValue && (k.alias !== col.keyValue || k.status !== 'active') && col.enabled && (col.state === 'ready' || col.state === 'paid')) {
      k.alias = col.keyValue;
      k.status = 'active';
      dirty = true;
      this.d.logger.info({ userId: k.userId, collectionId: k.providerKeyId, key: k.alias }, 'business breb key ready');
    }
    if (col.state === 'paid' && !k.paidAt) {
      k.paidAt = this.d.clock.now();
      dirty = true;
    }
    if (k.status === 'pending' && ['failed', 'rejected', 'error', 'cancelled', 'canceled'].includes(col.state.toLowerCase())) {
      // Mono no pudo activarla (p. ej. nombre ya tomado): se libera para que el usuario cree otra.
      k.status = 'replaced';
      dirty = true;
      this.d.logger.warn({ userId: k.userId, collectionId: k.providerKeyId, state: col.state }, 'business breb key failed in Mono');
    } else if (k.status === 'pending') {
      this.d.logger.info({ userId: k.userId, collectionId: k.providerKeyId, state: col.state, enabled: col.enabled, hasKey: Boolean(col.keyValue) }, 'business breb key still pending');
    }
    if (!col.enabled && k.status !== 'replaced') {
      k.status = 'replaced';
      dirty = true;
    }
    if (dirty) await this.d.repos.brebKeys.update(k);
    if (k.status === 'active' && (k.purpose ?? 'primary') === 'primary' && !k.qrPayload) {
      await this.ensurePrimaryMonoQr(k);
    }
  }

  async createKey(user: User, input: { kind: BusinessKeyKind; value: string }): Promise<BusinessKeyView> {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('KYC_PENDING', 'Tu empresa no está habilitada para crear llaves en este momento.');
    }
    if (!this.effectiveFeatures(user).receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo Bre-B está desactivado para tu empresa.');
    }
    if (!this.d.mono?.createCollection) {
      throw new AppError('PROVIDER_ERROR', 'El recaudo Bre-B no está disponible en este momento.', { provider: 'mono' });
    }
    if (await this.monoKeyRecord(user.id)) throw new AppError('BREB_KEY_EXISTS', 'Tu empresa ya tiene una llave Bre-B.');
    const suffix = normalizeBusinessKeySuffix(input.kind, input.value);
    const now = this.d.clock.now();
    const keyId = newId('brk', now);
    const col = await this.d.mono.createCollection({
      externalId: `neo_biz_${keyId}`,
      customKeyValue: suffix,
      merchantName: user.business.legalName,
      nickname: `Neo Empresas · ${user.business.nit}`,
      idempotencyKey: randomUUID(),
    });
    const isReady = Boolean(col.keyValue && col.enabled && col.state === 'ready');
    const key: BrebKey = {
      id: keyId,
      userId: user.id,
      type: 'alias',
      alias: isReady ? col.keyValue! : '',
      status: isReady ? 'active' : 'pending',
      holderName: user.business.legalName,
      providerKeyId: col.collectionId,
      provider: 'mono',
      customKeyKind: input.kind,
      purpose: 'primary',
      usageMode: 'multiple_use',
      createdAt: now,
    };
    await this.d.repos.brebKeys.create(key);
    if (key.status === 'active') {
      await this.ensurePrimaryMonoQr(key);
    }
    this.d.logger.info({ userId: user.id, collectionId: col.collectionId, suffix, state: col.state }, 'business breb key created');
    return this.presentKey(key);
  }

  /** Elimina (desactiva en Mono) la llave principal fija de la empresa. */
  async deleteKey(user: User): Promise<void> {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa.');
    }
    const existing = await this.monoKeyRecord(user.id);
    if (!existing) throw new AppError('NOT_FOUND', 'Tu empresa no tiene una llave Bre-B activa.');
    if (this.d.mono?.disableCollection) {
      await this.d.mono.disableCollection(existing.providerKeyId).catch((err) => {
        this.d.logger.warn({ err, collectionId: existing.providerKeyId }, 'mono disableCollection failed; marking replaced locally');
      });
    }
    existing.status = 'replaced';
    await this.d.repos.brebKeys.update(existing);
    this.d.logger.info({ userId: user.id, collectionId: existing.providerKeyId }, 'business breb key deleted');
  }

  /** Cambia la llave principal fija: desactiva la anterior en Mono y crea una nueva. */
  async replaceKey(user: User, input: { kind: BusinessKeyKind; value: string }): Promise<BusinessKeyView> {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa.');
    }
    if (!this.effectiveFeatures(user).receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo Bre-B está desactivado para tu empresa.');
    }
    const existing = await this.monoKeyRecord(user.id);
    if (existing) {
      if (this.d.mono?.disableCollection) {
        await this.d.mono.disableCollection(existing.providerKeyId).catch((err) => {
          this.d.logger.warn({ err, collectionId: existing.providerKeyId }, 'mono disableCollection failed during replace');
        });
      }
      existing.status = 'replaced';
      await this.d.repos.brebKeys.update(existing);
    }
    return this.createKey(user, input);
  }

  /** Webhook de collection: Mono es la fuente de verdad (se consulta la API antes de acreditar). */
  async handleCollectionWebhook(evt: { eventName: string; collectionId: string | null }): Promise<void> {
    if (!evt.collectionId) return;
    const key = await this.d.repos.brebKeys.byProviderKeyId(evt.collectionId);
    if (!key || key.provider !== 'mono') {
      this.d.logger.warn({ collectionId: evt.collectionId, eventName: evt.eventName }, 'collection webhook for unknown key');
      return;
    }
    const eventLower = evt.eventName.toLowerCase();
    if (key.status === 'pending' || eventLower.endsWith('.paid') || eventLower.endsWith('.ready')) {
      await this.refreshKey(key).catch(() => undefined);
    }
    const isIgnoredLifecycle =
      !eventLower.includes('attempt') && (eventLower.endsWith('.created') || eventLower.endsWith('.deleted'));
    if (!isIgnoredLifecycle) {
      const r = await this.deposits.syncMonoCollection(evt.collectionId);
      if (r.credited > 0) this.d.logger.info({ collectionId: evt.collectionId, ...r }, 'collection payments credited');
    }
  }

  /** Concilia todas las llaves/cuentas Mono del usuario (como máximo cada 15 s por empresa). */
  private readonly lastSyncAt = new Map<string, number>();
  async syncUserKey(user: User): Promise<void> {
    const keys = await this.monoAllActiveKeys(user.id);
    if (keys.length === 0) return;
    const last = this.lastSyncAt.get(user.id) ?? 0;
    if (Date.now() - last < 15_000) return;
    this.lastSyncAt.set(user.id, Date.now());
    for (const k of keys) {
      if (k.status === 'pending' || (k.usageMode === 'single_use' && !k.paidAt)) {
        await this.refreshKey(k).catch(() => undefined);
      }
      await this.deposits.syncMonoCollection(k.providerKeyId).catch(() => undefined);
    }
  }

  /** Conciliación manual/periódica: revisa todas las llaves y cuentas Mono. */
  async reconcileAll(): Promise<{ keys: number; credited: number }> {
    const users = (await this.d.repos.users.listAll()).filter((u) => u.business);
    let keys = 0;
    let credited = 0;
    for (const u of users) {
      const allKeys = await this.monoAllActiveKeys(u.id);
      for (const k of allKeys) {
        keys++;
        if (k.status === 'pending') await this.refreshKey(k).catch(() => undefined);
        const r = await this.deposits.syncMonoCollection(k.providerKeyId).catch(() => ({ credited: 0 }));
        credited += r.credited;
      }
    }
    return { keys, credited };
  }

  // ───────────── Portal admin ─────────────

  async adminList(status?: BusinessStatus) {
    const users = (await this.d.repos.users.listAll()).filter((u) => u.business && (!status || u.business.status === status));
    users.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return Promise.all(
      users.map(async (u) => {
        const k = await this.monoKeyRecord(u.id);
        const wallet = await this.ledger.wallet(u.id, 'COP');
        return {
          ...this.presentProfile(u),
          key: k ? this.presentKey(k) : null,
          balanceMinor: wallet.availableMinor.toString(),
        };
      }),
    );
  }

  async adminReview(ctx: AdminContext, userId: string, decision: 'approved' | 'rejected', note?: string) {
    const user = await this.d.repos.users.byId(userId);
    if (!user?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada');
    if (user.business.status === 'email_pending') {
      throw new AppError('CONFLICT', 'La empresa todavía no confirmó su correo.');
    }
    const now = this.d.clock.now();
    user.business.status = decision;
    user.business.reviewedAt = now;
    user.business.reviewedBy = ctx.admin.email;
    user.business.reviewNote = note?.trim() || null;
    if (decision === 'approved') {
      user.kycStatus = 'approved';
      user.tier = 'full';
    } else {
      user.kycStatus = 'rejected';
    }
    user.updatedAt = now;
    await this.d.repos.users.update(user);
    await this.audit.record(ctx, {
      action: decision === 'approved' ? 'business.approve' : 'business.reject',
      targetType: 'customer',
      targetId: userId,
      reason: note?.trim() || decision,
    });
    return this.presentProfile(user);
  }

  /** Crea una cuenta de empresa ya aprobada desde el portal admin (sin autoregistro). */
  async adminCreate(
    ctx: AdminContext,
    input: {
      legalName: string;
      nit: string;
      representativeName: string;
      email: string;
      phone: string;
      password: string;
      note?: string;
    },
  ) {
    const legalName = input.legalName.trim().replace(/\s+/g, ' ');
    const representativeName = input.representativeName.trim().replace(/\s+/g, ' ');
    if (legalName.length < 3) throw new AppError('VALIDATION_ERROR', 'Razón social inválida', { field: 'legalName' });
    if (representativeName.split(' ').length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Escribe nombre y apellido del representante', { field: 'representativeName' });
    }
    const nit = normalizeNit(input.nit);
    const phone = normalizePhone(input.phone);
    assertPassword(input.password);
    const email = await assertDeliverableEmail(input.email.trim().toLowerCase(), {
      isLive: this.d.config.PROVIDERS_MODE === 'live',
    });

    if (await this.d.repos.users.byEmail(email)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este correo.');
    }
    if (await this.d.repos.users.byPhone(phone)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este celular.');
    }
    const duplicateNit = (await this.d.repos.users.listAll()).find(
      (u) => u.business && u.business.nit === nit && u.business.status !== 'rejected',
    );
    if (duplicateNit) throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta de empresa con este NIT.');

    const now = this.d.clock.now();
    const [first, ...rest] = representativeName.split(' ');
    const userId = newId('usr', now);
    const user: User = {
      id: userId,
      phone,
      email,
      emailVerifiedAt: now,
      firstName: first!,
      lastName: rest.join(' '),
      country: 'CO',
      kycStatus: 'approved',
      tier: 'full',
      passwordHash: this.auth.passwordHashFor(userId, input.password),
      business: {
        legalName,
        nit,
        representativeName,
        status: 'approved',
        reviewedAt: now,
        reviewedBy: ctx.admin.email,
        reviewNote: input.note?.trim() || 'Creada desde portal admin',
      },
      createdAt: now,
      updatedAt: now,
    } as User;

    await this.d.repos.users.create(user);
    await this.audit.record(ctx, {
      action: 'business.create',
      targetType: 'customer',
      targetId: user.id,
      reason: input.note?.trim() || `Alta empresa ${legalName} (NIT ${nit})`,
    });
    this.d.logger.info({ userId: user.id, nit, admin: ctx.admin.email }, 'business created by admin');
    return { ...this.presentProfile(user), key: null, balanceMinor: '0' };
  }

  // ───────────── Documentos (almacenamiento privado) ─────────────

  private readonly memDocs = new Map<string, Buffer>();

  private saveDoc(storageKey: string, data: Buffer): void {
    const dir = docStoreDir();
    if (!dir) {
      this.memDocs.set(storageKey, data);
      return;
    }
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, storageKey), data);
  }

  private readDoc(storageKey: string): Buffer | null {
    const dir = docStoreDir();
    if (!dir) return this.memDocs.get(storageKey) ?? null;
    const full = join(dir, storageKey);
    return existsSync(full) ? readFileSync(full) : null;
  }

  // ───────────── Links de invitación (onboarding B2B) ─────────────

  private presentInvite(inv: BusinessInvite) {
    const now = this.d.clock.now();
    const status = inv.revokedAt
      ? 'revoked'
      : inv.usedAt
        ? 'used'
        : inv.expiresAt.getTime() < now.getTime()
          ? 'expired'
          : 'active';
    return {
      id: inv.id,
      hintEmail: inv.hintEmail ?? null,
      hintCompanyName: inv.hintCompanyName ?? null,
      note: inv.note ?? null,
      status,
      createdBy: inv.createdBy,
      createdAt: inv.createdAt.toISOString(),
      expiresAt: inv.expiresAt.toISOString(),
      usedAt: inv.usedAt?.toISOString() ?? null,
      usedByUserId: inv.usedByUserId ?? null,
      revokedAt: inv.revokedAt?.toISOString() ?? null,
    };
  }

  async adminCreateInvite(
    ctx: AdminContext,
    input: { hintEmail?: string; hintCompanyName?: string; note?: string; expiresInDays?: number },
  ) {
    const now = this.d.clock.now();
    const days = Math.min(Math.max(input.expiresInDays ?? 7, 1), 30);
    const token = randomBytes(24).toString('base64url');
    const invite: BusinessInvite = {
      id: newId('binv', now),
      tokenHash: sha256Hex(token),
      hintEmail: input.hintEmail?.trim().toLowerCase() || null,
      hintCompanyName: input.hintCompanyName?.trim() || null,
      note: input.note?.trim() || null,
      createdBy: ctx.admin.email,
      createdAt: now,
      expiresAt: new Date(now.getTime() + days * 86_400_000),
      usedAt: null,
      usedByUserId: null,
      revokedAt: null,
    };
    await this.d.repos.businessInvites.create(invite);
    await this.audit.record(ctx, {
      action: 'business.invite_create',
      targetType: 'customer',
      targetId: invite.id,
      reason: invite.note || invite.hintCompanyName || invite.hintEmail || 'Invitación Neo Empresas',
    });
    return {
      invite: this.presentInvite(invite),
      token,
      url: `https://empresas.neolatam.com/registro/?token=${encodeURIComponent(token)}`,
    };
  }

  async adminListInvites() {
    const all = await this.d.repos.businessInvites.listAll();
    return all.map((i) => this.presentInvite(i));
  }

  async adminRevokeInvite(ctx: AdminContext, inviteId: string, reason: string) {
    const inv = await this.d.repos.businessInvites.byId(inviteId);
    if (!inv) throw new AppError('NOT_FOUND', 'Invitación no encontrada');
    if (inv.usedAt) throw new AppError('CONFLICT', 'La invitación ya fue utilizada');
    inv.revokedAt = this.d.clock.now();
    await this.d.repos.businessInvites.update(inv);
    await this.audit.record(ctx, {
      action: 'business.invite_revoke',
      targetType: 'customer',
      targetId: inv.id,
      reason,
    });
    return this.presentInvite(inv);
  }

  private async requireValidInvite(token: string): Promise<BusinessInvite> {
    const inv = await this.d.repos.businessInvites.byTokenHash(sha256Hex(token.trim()));
    const now = this.d.clock.now();
    if (!inv || inv.revokedAt || inv.usedAt || inv.expiresAt.getTime() < now.getTime()) {
      throw new AppError('NOT_FOUND', 'Este enlace de registro no es válido, ya fue usado o expiró.');
    }
    return inv;
  }

  async getInviteInfo(token: string) {
    const inv = await this.requireValidInvite(token);
    return {
      valid: true as const,
      hintEmail: inv.hintEmail ?? null,
      hintCompanyName: inv.hintCompanyName ?? null,
      expiresAt: inv.expiresAt.toISOString(),
    };
  }

  async inviteSendEmailOtp(token: string, rawEmail: string) {
    await this.requireValidInvite(token);
    const email = await assertDeliverableEmail(rawEmail.trim().toLowerCase(), {
      isLive: this.d.config.PROVIDERS_MODE === 'live',
    });
    if (await this.d.repos.users.byEmail(email)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta registrada con este correo.');
    }
    return this.auth.sendInviteEmailCode(email);
  }

  async inviteVerifyEmailOtp(token: string, otpId: string, rawEmail: string, code: string) {
    await this.requireValidInvite(token);
    await this.auth.verifyInviteEmailCode(otpId, rawEmail.trim().toLowerCase(), code);
    return { verified: true as const };
  }

  async inviteSendPhoneOtp(token: string, rawPhone: string) {
    await this.requireValidInvite(token);
    const phone = normalizePhone(rawPhone);
    if (await this.d.repos.users.byPhone(phone)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta registrada con este celular.');
    }
    return this.auth.sendInvitePhoneCode(phone);
  }

  async inviteVerifyPhoneOtp(token: string, otpId: string, rawPhone: string, code: string) {
    await this.requireValidInvite(token);
    const phone = normalizePhone(rawPhone);
    await this.auth.verifyInvitePhoneCode(otpId, phone, code);
    return { verified: true as const };
  }

  async completeInviteRegistration(
    token: string,
    input: {
      legalName: string;
      nit: string;
      address: string;
      city: string;
      representativeName: string;
      representativeDocType: 'CC' | 'CE' | 'PA' | 'NIT';
      representativeDocNumber: string;
      email: string;
      emailOtpId: string;
      phone: string;
      phoneOtpId: string;
      password: string;
      idFrontDataUrl: string;
      idBackDataUrl: string;
    },
  ) {
    const inv = await this.requireValidInvite(token);
    const legalName = input.legalName.trim().replace(/\s+/g, ' ');
    const representativeName = input.representativeName.trim().replace(/\s+/g, ' ');
    const address = input.address.trim();
    const city = input.city.trim();
    const repDocNumber = input.representativeDocNumber.trim().replace(/\s+/g, '');
    if (legalName.length < 3) throw new AppError('VALIDATION_ERROR', 'Razón social inválida', { field: 'legalName' });
    if (representativeName.split(' ').length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Escribe nombre y apellido del representante', { field: 'representativeName' });
    }
    if (address.length < 5) throw new AppError('VALIDATION_ERROR', 'Dirección inválida', { field: 'address' });
    if (city.length < 2) throw new AppError('VALIDATION_ERROR', 'Ciudad inválida', { field: 'city' });
    if (repDocNumber.length < 5) throw new AppError('VALIDATION_ERROR', 'Número de documento inválido', { field: 'representativeDocNumber' });

    const nit = normalizeNit(input.nit);
    const phone = normalizePhone(input.phone);
    assertPassword(input.password);
    const email = await assertDeliverableEmail(input.email.trim().toLowerCase(), {
      isLive: this.d.config.PROVIDERS_MODE === 'live',
    });

    const front = parseImageDataUrl(input.idFrontDataUrl, 'idFrontDataUrl');
    const back = parseImageDataUrl(input.idBackDataUrl, 'idBackDataUrl');

    if (await this.d.repos.users.byEmail(email)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este correo.');
    }
    if (await this.d.repos.users.byPhone(phone)) {
      throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta con este celular.');
    }
    const duplicateNit = (await this.d.repos.users.listAll()).find(
      (u) => u.business && u.business.nit === nit && u.business.status !== 'rejected',
    );
    if (duplicateNit) throw new AppError('ACCOUNT_EXISTS', 'Ya existe una cuenta de empresa con este NIT.');

    await this.auth.consumeVerifiedInviteOtp(input.emailOtpId, 'email', email);
    await this.auth.consumeVerifiedInviteOtp(input.phoneOtpId, 'phone', phone);

    const now = this.d.clock.now();
    const userId = newId('usr', now);
    const [first, ...rest] = representativeName.split(' ');
    const frontKey = `${userId}-front.${front.ext}`;
    const backKey = `${userId}-back.${back.ext}`;
    this.saveDoc(frontKey, front.data);
    this.saveDoc(backKey, back.data);

    const idFront: BusinessDocumentRef = { mime: front.mime, storageKey: frontKey, uploadedAt: now };
    const idBack: BusinessDocumentRef = { mime: back.mime, storageKey: backKey, uploadedAt: now };

    const user: User = {
      id: userId,
      phone,
      email,
      emailVerifiedAt: now,
      phoneVerifiedAt: now,
      firstName: first!,
      lastName: rest.join(' '),
      country: 'CO',
      kycStatus: 'pending',
      tier: 'basic',
      passwordHash: this.auth.passwordHashFor(userId, input.password),
      business: {
        legalName,
        nit,
        address,
        city,
        representativeName,
        representativeDocType: input.representativeDocType,
        representativeDocNumber: repDocNumber,
        status: 'pending_review',
        features: { ...DEFAULT_BUSINESS_FEATURES },
        documents: { idFront, idBack },
        inviteId: inv.id,
      },
      createdAt: now,
      updatedAt: now,
    } as User;

    await this.d.repos.users.create(user);
    inv.usedAt = now;
    inv.usedByUserId = user.id;
    await this.d.repos.businessInvites.update(inv);
    this.d.logger.info({ userId: user.id, nit, inviteId: inv.id }, 'business onboarding submitted via invite');
    return this.presentProfile(user);
  }

  // ───────────── Detalle y control granular en Admin ─────────────

  async adminGet(userId: string) {
    const user = await this.d.repos.users.byId(userId);
    if (!user?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada');
    const wallet = await this.ledger.wallet(user.id, 'COP');
    const keys = (await this.d.repos.brebKeys.listByUser(user.id))
      .filter((k) => k.provider === 'mono' && k.status !== 'replaced')
      .map((k) => this.presentKey(k));
    const txns = await this.d.repos.transactions.listByUser(user.id, { currency: 'COP', limit: 30 });
    return {
      ...this.presentProfile(user),
      balanceMinor: wallet.availableMinor.toString(),
      heldMinor: wallet.heldMinor.toString(),
      key: keys[0] ?? null,
      keys,
      recentTransactions: txns.map((t) => this.presentPayment(t)),
    };
  }

  async adminGetDocument(userId: string, side: 'front' | 'back'): Promise<{ mime: string; data: Buffer }> {
    const user = await this.d.repos.users.byId(userId);
    if (!user?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada');
    const ref = side === 'front' ? user.business.documents?.idFront : user.business.documents?.idBack;
    if (!ref) throw new AppError('NOT_FOUND', 'Documento no cargado');
    const data = this.readDoc(ref.storageKey);
    if (!data) throw new AppError('NOT_FOUND', 'Archivo de documento no encontrado');
    return { mime: ref.mime, data };
  }

  async adminSetStatus(
    ctx: AdminContext,
    userId: string,
    status: 'approved' | 'suspended' | 'blocked',
    reason: string,
  ) {
    const user = await this.d.repos.users.byId(userId);
    if (!user?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada');
    const now = this.d.clock.now();
    user.business.status = status;
    user.business.reviewedAt = now;
    user.business.reviewedBy = ctx.admin.email;
    user.business.reviewNote = reason.trim();
    if (status === 'approved') {
      user.kycStatus = 'approved';
      user.tier = 'full';
    }
    user.updatedAt = now;
    await this.d.repos.users.update(user);
    if (status === 'suspended' || status === 'blocked') {
      const devices = await this.d.repos.devices.listByUser(user.id);
      for (const dev of devices) {
        if (!dev.revokedAt) {
          dev.revokedAt = now;
          await this.d.repos.devices.update(dev);
        }
      }
    }
    await this.audit.record(ctx, {
      action: `business.status_${status}`,
      targetType: 'customer',
      targetId: userId,
      reason: reason.trim(),
    });
    return this.presentProfile(user);
  }

  async adminSetFeatures(
    ctx: AdminContext,
    userId: string,
    patch: Partial<BusinessFeatures>,
    reason: string,
  ) {
    const user = await this.d.repos.users.byId(userId);
    if (!user?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada');
    const next: BusinessFeatures = { ...this.effectiveFeatures(user), ...patch };
    user.business.features = next;
    user.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(user);
    await this.audit.record(ctx, {
      action: 'business.features_update',
      targetType: 'customer',
      targetId: userId,
      reason: reason.trim(),
      after: { features: next },
    });
    return this.presentProfile(user);
  }

  // ───────────── Fase 2: Múltiples QRs Bre-B (Mono) ─────────────

  private readonly qrLabels = new Map<string, string>();

  async listQrs(user: User) {
    this.requireBusiness(user);
    const k = await this.monoKeyRecord(user.id);
    if (!k || !this.d.mono?.listCollectionQrs) return [];
    if (k.status === 'pending') await this.refreshKey(k).catch(() => undefined);
    let list = await this.d.mono.listCollectionQrs(k.providerKeyId);
    if (list.length === 0 && k.status === 'active' && this.d.mono.createCollectionQr) {
      try {
        const created = await withTimeout(
          this.d.mono.createCollectionQr(k.providerKeyId, { usageMode: 'multiple_use' }),
          3_000,
        );
        if (created.imageDataUrl && !k.qrPayload) {
          k.qrPayload = created.imageDataUrl;
          await this.d.repos.brebKeys.update(k).catch(() => undefined);
        }
        list = [created];
      } catch (err) {
        this.d.logger.warn({ err, collectionId: k.providerKeyId }, 'auto createCollectionQr failed in listQrs');
      }
    }
    return list.map((q) => ({
      id: q.id,
      state: q.state,
      usageMode: q.usageMode,
      amountMinor: q.amountMinor ? q.amountMinor.toString() : null,
      imageDataUrl: q.imageDataUrl,
      expiresAt: q.expiresAt,
      label: this.qrLabels.get(q.id) ?? null,
    }));
  }

  async createQr(
    user: User,
    input: { usageMode: 'multiple_use' | 'single_use'; amountMinor?: bigint; expirationSeconds?: number; label?: string },
  ) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa para generar QRs.');
    }
    if (!this.effectiveFeatures(user).receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo y generación de QRs Bre-B está desactivado para tu empresa.');
    }
    const k = await this.monoKeyRecord(user.id);
    if (!k) throw new AppError('CONFLICT', 'Primero crea la llave Bre-B de tu empresa.');
    if (!this.d.mono?.createCollectionQr) {
      throw new AppError('PROVIDER_ERROR', 'La generación de QRs Bre-B no está disponible.', { provider: 'mono' });
    }
    if (input.usageMode === 'single_use' && (!input.amountMinor || input.amountMinor < 100_00n)) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo para un QR de cobro único es $100 COP.');
    }
    const q = await this.d.mono.createCollectionQr(k.providerKeyId, {
      usageMode: input.usageMode,
      amountMinor: input.amountMinor,
      expirationSeconds: input.expirationSeconds,
    });
    const cleanLabel = input.label?.trim() || null;
    if (cleanLabel) this.qrLabels.set(q.id, cleanLabel);
    return {
      id: q.id,
      state: q.state,
      usageMode: q.usageMode,
      amountMinor: q.amountMinor ? q.amountMinor.toString() : null,
      imageDataUrl: q.imageDataUrl,
      expiresAt: q.expiresAt,
      label: cleanLabel,
    };
  }

  // ───────────── Cuentas / Cobros Bre-B independientes (Mono collections) ─────────────

  private presentBrebAccount(k: BrebKey) {
    const nowMs = this.d.clock.now().getTime();
    const expired = Boolean(k.expiresAt && k.expiresAt.getTime() <= nowMs && !k.paidAt && k.status !== 'replaced');
    const state: 'pending' | 'active' | 'paid' | 'expired' | 'disabled' =
      k.status === 'replaced'
        ? 'disabled'
        : k.paidAt
          ? 'paid'
          : expired
            ? 'expired'
            : k.alias && k.status === 'active'
              ? 'active'
              : 'pending';
    const collected = k.collectedMinor ?? 0n;
    const spent = k.spentMinor ?? 0n;
    const balance = collected > spent ? collected - spent : 0n;
    return {
      id: k.id,
      collectionId: k.providerKeyId,
      label: k.label || 'Cuenta Bre-B',
      usageMode: k.usageMode ?? 'multiple_use',
      key: k.alias || null,
      state,
      amountMinor: k.amountMinor ? k.amountMinor.toString() : null,
      collectedMinor: collected.toString(),
      spentMinor: spent.toString(),
      balanceMinor: balance.toString(),
      expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
      paidAt: k.paidAt ? k.paidAt.toISOString() : null,
      createdAt: k.createdAt.toISOString(),
    };
  }

  private normalizeAccountSuffix(raw: string | undefined, label: string): string {
    const clean = (s: string) =>
      s
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 12);
    if (raw && raw.trim()) {
      const s = clean(raw);
      if (s.length < 2) throw new AppError('VALIDATION_ERROR', 'El identificador de la llave debe tener entre 2 y 12 letras o números.');
      return s;
    }
    const fromLabel = clean(label);
    if (fromLabel.length >= 2) return fromLabel;
    return `CTA${randomBytes(3).toString('hex').toUpperCase()}`.slice(0, 12);
  }

  async listBrebAccounts(user: User) {
    this.requireBusiness(user);
    const all = await this.d.repos.brebKeys.listByUser(user.id);
    const subAccounts = all
      .filter((k) => k.provider === 'mono' && k.purpose === 'sub_account')
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    for (const k of subAccounts) {
      if (k.status === 'pending' || (k.status === 'active' && k.usageMode === 'single_use' && !k.paidAt)) {
        await this.refreshKey(k).catch(() => undefined);
      }
    }
    return subAccounts.map((k) => this.presentBrebAccount(k));
  }

  async createBrebAccount(
    user: User,
    input: {
      usageMode: 'single_use' | 'multiple_use';
      label: string;
      suffix?: string;
      amountMinor?: bigint;
      expirationSeconds?: number;
    },
  ) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa para crear cuentas Bre-B.');
    }
    if (!this.effectiveFeatures(user).receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo Bre-B está desactivado para tu empresa.');
    }
    if (!this.d.mono?.createCollection) {
      throw new AppError('PROVIDER_ERROR', 'El recaudo Bre-B no está disponible en este momento.', { provider: 'mono' });
    }
    const label = input.label.trim().replace(/\s+/g, ' ');
    if (label.length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Escribe un nombre o referencia para la cuenta Bre-B.', { field: 'label' });
    }
    if (input.usageMode === 'single_use' && (!input.amountMinor || input.amountMinor < 10_000n)) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo para un cobro temporal es $100 COP.', { field: 'amountMinor' });
    }
    const suffix = this.normalizeAccountSuffix(input.suffix, label);
    const now = this.d.clock.now();
    const keyId = newId('brk', now);
    const expiresAt =
      input.usageMode === 'single_use'
        ? new Date(now.getTime() + Math.min(Math.max(input.expirationSeconds ?? 86_400, 300), 30 * 86_400) * 1000)
        : null;

    const col = await this.d.mono.createCollection({
      externalId: `neo_acc_${keyId}`,
      customKeyValue: suffix,
      merchantName: user.business.legalName,
      nickname: label.slice(0, 60),
      usageMode: input.usageMode,
      amountMinor: input.usageMode === 'single_use' ? input.amountMinor : undefined,
      expiresAt: expiresAt ? expiresAt.toISOString() : undefined,
      idempotencyKey: randomUUID(),
    });
    const isReady = Boolean(col.keyValue && col.enabled && col.state === 'ready');
    const key: BrebKey = {
      id: keyId,
      userId: user.id,
      type: 'alias',
      alias: isReady ? col.keyValue! : '',
      status: isReady ? 'active' : 'pending',
      holderName: user.business.legalName,
      providerKeyId: col.collectionId,
      provider: 'mono',
      customKeyKind: 'name',
      purpose: 'sub_account',
      usageMode: input.usageMode,
      label,
      amountMinor: input.usageMode === 'single_use' ? (input.amountMinor ?? null) : null,
      expiresAt,
      paidAt: null,
      createdAt: now,
    };
    await this.d.repos.brebKeys.create(key);
    this.d.logger.info({ userId: user.id, collectionId: col.collectionId, usageMode: input.usageMode, suffix }, 'business breb sub-account created');
    return this.presentBrebAccount(key);
  }

  async disableBrebAccount(user: User, accountId: string): Promise<void> {
    this.requireBusiness(user);
    const all = await this.d.repos.brebKeys.listByUser(user.id);
    const k = all.find((x) => x.id === accountId && x.provider === 'mono' && x.purpose === 'sub_account');
    if (!k) throw new AppError('NOT_FOUND', 'Cuenta Bre-B no encontrada.');
    if (k.status === 'replaced') return;
    if (this.d.mono?.disableCollection) {
      await this.d.mono.disableCollection(k.providerKeyId).catch((err) => {
        this.d.logger.warn({ err, collectionId: k.providerKeyId }, 'mono disableCollection failed for sub-account');
      });
    }
    k.status = 'replaced';
    await this.d.repos.brebKeys.update(k);
    this.d.logger.info({ userId: user.id, accountId: k.id, collectionId: k.providerKeyId }, 'business breb sub-account disabled');
  }

  async getBrebAccountQr(user: User, accountId: string) {
    this.requireBusiness(user);
    const all = await this.d.repos.brebKeys.listByUser(user.id);
    const k = all.find((x) => x.id === accountId && x.provider === 'mono' && x.purpose === 'sub_account');
    if (!k) throw new AppError('NOT_FOUND', 'Cuenta Bre-B no encontrada.');
    if (k.status === 'pending') await this.refreshKey(k).catch(() => undefined);
    if (!k.alias) throw new AppError('CONFLICT', 'La llave todavía se está creando en Bre-B. Intenta en unos segundos.');
    if (!this.d.mono?.listCollectionQrs || !this.d.mono?.createCollectionQr) {
      throw new AppError('PROVIDER_ERROR', 'El código QR no está disponible en este momento.', { provider: 'mono' });
    }
    const existing = await this.d.mono.listCollectionQrs(k.providerKeyId).catch(() => []);
    const activeQr = existing.find((q) => q.imageDataUrl);
    if (activeQr) {
      return {
        id: activeQr.id,
        imageDataUrl: activeQr.imageDataUrl,
        usageMode: activeQr.usageMode,
        amountMinor: activeQr.amountMinor ? activeQr.amountMinor.toString() : null,
        expiresAt: activeQr.expiresAt,
      };
    }
    const remainingSec = k.expiresAt ? Math.max(60, Math.floor((k.expiresAt.getTime() - this.d.clock.now().getTime()) / 1000)) : undefined;
    const created = await this.d.mono.createCollectionQr(k.providerKeyId, {
      usageMode: k.usageMode ?? 'multiple_use',
      amountMinor: k.amountMinor ?? undefined,
      expirationSeconds: k.usageMode === 'single_use' ? remainingSec : undefined,
    });
    return {
      id: created.id,
      imageDataUrl: created.imageDataUrl,
      usageMode: created.usageMode,
      amountMinor: created.amountMinor ? created.amountMinor.toString() : null,
      expiresAt: created.expiresAt,
    };
  }

  /**
   * Movimiento interno instantáneo ($0) entre Cuenta Principal y subcuentas Bre-B
   * (subcuenta → principal, principal → subcuenta, o subcuenta → subcuenta).
   */
  async moveBrebAccountBalance(
    user: User,
    input: { fromAccountId: string; toAccountId: string; amountMinor: bigint; note?: string },
  ) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa.');
    }
    if (input.amountMinor < 100n) {
      throw new AppError('VALIDATION_ERROR', 'Ingresa un monto mayor a $1 COP.');
    }
    const fromId = input.fromAccountId.trim();
    const toId = input.toAccountId.trim();
    if (!fromId || !toId || fromId === toId) {
      throw new AppError('VALIDATION_ERROR', 'El origen y el destino deben ser cuentas distintas.');
    }
    await assertNotFrozen(this.d, user.id);

    return this.mutex.run(user.id, async () => {
      const allKeys = await this.d.repos.brebKeys.listByUser(user.id);
    const subAccounts = allKeys.filter((k) => k.provider === 'mono' && k.purpose === 'sub_account');
    const balOf = (k: BrebKey) => {
      const c = k.collectedMinor ?? 0n;
      const sp = k.spentMinor ?? 0n;
      return c > sp ? c - sp : 0n;
    };

    const wallet = await this.ledger.wallet(user.id, 'COP');
    const totalSubBalance = subAccounts.reduce((acc, k) => acc + balOf(k), 0n);
    const principalAvailable = wallet.availableMinor > totalSubBalance ? wallet.availableMinor - totalSubBalance : 0n;

    const fromSub = fromId === 'principal' ? null : subAccounts.find((k) => k.id === fromId) ?? null;
    const toSub = toId === 'principal' ? null : subAccounts.find((k) => k.id === toId) ?? null;
    if (fromId !== 'principal' && !fromSub) throw new AppError('NOT_FOUND', 'Cuenta de origen no encontrada.');
    if (toId !== 'principal' && !toSub) throw new AppError('NOT_FOUND', 'Cuenta de destino no encontrada.');
    if (toSub && toSub.status === 'replaced') {
      throw new AppError('CONFLICT', 'No puedes mover saldo hacia una cuenta Bre-B desactivada.');
    }

    const availableSource = fromSub ? balOf(fromSub) : principalAvailable;
    if (availableSource < input.amountMinor) {
      throw new AppError(
        'INSUFFICIENT_FUNDS',
        fromSub ? `Saldo insuficiente en ${fromSub.label || 'la subcuenta'}.` : 'Saldo insuficiente en la Cuenta Principal.',
      );
    }

    if (fromSub) {
      fromSub.spentMinor = (fromSub.spentMinor ?? 0n) + input.amountMinor;
      await this.d.repos.brebKeys.update(fromSub);
    }
    if (toSub) {
      toSub.collectedMinor = (toSub.collectedMinor ?? 0n) + input.amountMinor;
      await this.d.repos.brebKeys.update(toSub);
    }

    const fromName = fromSub ? fromSub.label || 'Subcuenta Bre-B' : 'Cuenta Principal';
    const toName = toSub ? toSub.label || 'Subcuenta Bre-B' : 'Cuenta Principal';
    const now = this.d.clock.now();
    const txn: Transaction = {
      id: newId('txn', now),
      userId: user.id,
      type: 'transfer',
      direction: 'in',
      currency: 'COP',
      amountMinor: input.amountMinor,
      feeMinor: 0n,
      status: 'completed',
      title: `Movimiento interno · ${toName}`,
      subtitle: `De ${fromName} → ${toName}${input.note?.trim() ? ` · ${input.note.trim()}` : ''}`,
      description: input.note?.trim() || null,
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: null,
      flagged: false,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.transactions.create(txn);
    this.d.logger.info({ userId: user.id, fromId, toId, amountMinor: input.amountMinor.toString() }, 'business internal balance moved');
      return {
        moved: true,
        transaction: this.presentPayment(txn),
        from: fromSub ? this.presentBrebAccount(fromSub) : null,
        to: toSub ? this.presentBrebAccount(toSub) : null,
      };
    });
  }

  // ───────────── Fase 2: Envíos de dinero por Bre-B (Mono) ─────────────

  async resolveBrebTarget(user: User, input: { value: string; format?: 'plain_key' | 'emvco_qr' }) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa.');
    }
    if (!this.effectiveFeatures(user).sendBreb) {
      throw new AppError('FORBIDDEN', 'Los envíos por Bre-B no están habilitados para tu empresa.');
    }
    if (!this.d.mono) throw new AppError('PROVIDER_ERROR', 'Envíos Bre-B no disponibles.', { provider: 'mono' });
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let holder: Awaited<ReturnType<NonNullable<ServiceDeps['mono']>['resolveTarget']>>;
    try {
      holder = await Promise.race([
        this.d.mono.resolveTarget({ value: input.value.trim(), format: input.format }),
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => {
            reject(
              new AppError(
                'PROVIDER_ERROR',
                'El directorio Bre-B tardó demasiado en responder. Intenta de nuevo en unos segundos.',
                { provider: 'mono', code: 'resolve_timeout' },
              ),
            );
          }, 13_000);
          timeoutHandle.unref?.();
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
    if (!holder) throw new AppError('NOT_FOUND', 'No encontramos esa llave Bre-B. Verifica e intenta de nuevo.');
    return {
      key: holder.alias,
      holderName: `${holder.firstName} ${holder.lastName}`.trim() || holder.alias,
      bankName: holder.bankName,
      targetId: holder.targetId ?? null,
      documentType: holder.documentType || null,
      documentNumber: holder.documentNumber || null,
    };
  }

  async startBrebSendOtp(user: User) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved' || !this.effectiveFeatures(user).sendBreb) {
      throw new AppError('FORBIDDEN', 'Los envíos por Bre-B no están habilitados para tu empresa.');
    }
    return this.auth.sendEmailCode(user, 'login_step_up');
  }

  async sendBreb(
    user: User,
    input: {
      targetKey: string;
      targetId?: string | null;
      holderName: string;
      amountMinor: bigint;
      description?: string;
      sourceAccountId?: string | null;
      otpId: string;
      code: string;
      idempotencyKey?: string;
    },
  ) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa.');
    }
    if (!this.effectiveFeatures(user).sendBreb) {
      throw new AppError('FORBIDDEN', 'Los envíos por Bre-B no están habilitados para tu empresa.');
    }
    await assertNotFrozen(this.d, user.id);
    // Serializa por empresa: saldo + OTP + retención son check-then-act (sin esto, N requests simultáneas sobregiran).
    return this.mutex.run(user.id, () => this.sendBrebLocked(user, input));
  }

  private async sendBrebLocked(
    user: User & { business: NonNullable<User['business']> },
    input: {
      targetKey: string;
      targetId?: string | null;
      holderName: string;
      amountMinor: bigint;
      description?: string;
      sourceAccountId?: string | null;
      otpId: string;
      code: string;
      idempotencyKey?: string;
    },
  ) {
    if (!this.d.mono) throw new AppError('PROVIDER_ERROR', 'Envíos Bre-B no disponibles.', { provider: 'mono' });
    if (input.amountMinor < 100_00n) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo de envío es $100 COP.');
    }

    const fees = await getTransferFeesSettings(this.d);
    const feeMinor = computeTransferFeeMinor(input.amountMinor, fees.value.empresas);
    const totalDebit = input.amountMinor + feeMinor;

    let sourceAccount: BrebKey | null = null;
    if (input.sourceAccountId) {
      const allKeys = await this.d.repos.brebKeys.listByUser(user.id);
      sourceAccount = allKeys.find((k) => k.id === input.sourceAccountId && k.provider === 'mono' && k.purpose === 'sub_account') ?? null;
      if (!sourceAccount) throw new AppError('NOT_FOUND', 'Cuenta Bre-B de origen no encontrada.');
      const collected = sourceAccount.collectedMinor ?? 0n;
      const spent = sourceAccount.spentMinor ?? 0n;
      const available = collected > spent ? collected - spent : 0n;
      if (available < totalDebit) {
        throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en esta cuenta Bre-B.');
      }
    }

    const wallet = await this.ledger.wallet(user.id, 'COP');
    if (wallet.availableMinor < totalDebit) {
      throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en COP.');
    }

    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'login_step_up');
    if (otp.userId !== user.id) throw new AppError('OTP_INVALID', 'Código de autorización inválido.');

    const now = this.d.clock.now();
    const txn: Transaction = {
      id: newId('txn', now),
      userId: user.id,
      type: 'transfer',
      direction: 'out',
      currency: 'COP',
      amountMinor: input.amountMinor,
      feeMinor,
      status: 'pending',
      title: input.holderName.trim() || input.targetKey.trim(),
      subtitle: sourceAccount
        ? `Desde ${sourceAccount.label || 'Cuenta Bre-B'} · ${input.targetKey.trim()}`
        : `Bre-B · ${input.targetKey.trim()}`,
      description: input.description?.trim() || null,
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: null,
      sourceAccountId: sourceAccount?.id ?? null,
      flagged: false,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.transactions.create(txn);
    await this.ledger.hold(user.id, 'COP', totalDebit, txn.id);

    try {
      const res = await this.d.mono.createOutgoingTransfer({
        targetId: input.targetId ?? null,
        queryValue: input.targetId ? null : input.targetKey.trim(),
        amountMinor: input.amountMinor,
        externalId: txn.id,
        idempotencyKey: input.idempotencyKey || randomUUID(),
        description: txn.description ?? `Pago Neo Empresas · ${input.targetKey.trim()}`,
      });
      if (res.transferId) {
        txn.providerRef = res.transferId;
      }
      if (res.batchStatus === 'rejected') {
        await this.ledger.releaseHold(user.id, 'COP', totalDebit, txn.id);
        txn.status = 'failed';
        txn.failureReason = res.rejectionReason ?? res.rejectionCode ?? 'mono_rejected';
        txn.updatedAt = this.d.clock.now();
        await this.d.repos.transactions.update(txn);
        throw new AppError('PROVIDER_ERROR', 'No se pudo completar el envío por Bre-B con Mono.', {
          provider: 'mono',
          code: res.rejectionCode ?? null,
        });
      }
      if (res.state === 'failed' || res.state === 'canceled') {
        await this.ledger.releaseHold(user.id, 'COP', totalDebit, txn.id);
        txn.status = 'failed';
        txn.failureReason = res.rejectionReason ?? `mono_${res.state}`;
        txn.updatedAt = this.d.clock.now();
        await this.d.repos.transactions.update(txn);
        return this.presentPayment(txn);
      }
      if (res.state === 'successful') {
        await this.ledger.settleHold(user.id, 'COP', input.amountMinor, feeMinor, txn.id);
        txn.status = 'completed';
      }
      if (sourceAccount) {
        sourceAccount.spentMinor = (sourceAccount.spentMinor ?? 0n) + totalDebit;
        await this.d.repos.brebKeys.update(sourceAccount);
      }
      txn.updatedAt = this.d.clock.now();
      await this.d.repos.transactions.update(txn);
      return this.presentPayment(txn);
    } catch (err) {
      if (txn.status !== 'pending') throw err;
      if (!txn.providerRef && isDefinitiveProviderRejection(err)) {
        // Rechazo DEFINITIVO (validación 4xx del proveedor): el pago no se ejecutó → se libera la retención.
        await this.ledger.releaseHold(user.id, 'COP', totalDebit, txn.id).catch(() => undefined);
        txn.status = 'failed';
        txn.failureReason = err instanceof Error ? err.message : 'provider_error';
        txn.updatedAt = this.d.clock.now();
        await this.d.repos.transactions.update(txn);
        throw err;
      }
      // Resultado AMBIGUO (timeout / red / 5xx / error no tipado, o fallo posterior a que Mono aceptara el pago):
      // el pago pudo ejecutarse → NO se libera la retención ni se marca failed. Queda `pending` con el hold intacto y
      // `TransferService.syncPending` concilia con Mono por external_id (= txn.id): successful → liquida; failed → libera;
      // sin rastro tras 24 h → `flagged` para revisión manual.
      txn.failureReason = AMBIGUOUS_PROVIDER_REASON;
      txn.updatedAt = this.d.clock.now();
      await this.d.repos.transactions.update(txn).catch(() => undefined);
      this.d.logger.error(
        { txnId: txn.id, userId: user.id, providerRef: txn.providerRef, err: err instanceof Error ? err.message : String(err) },
        'business Bre-B send outcome AMBIGUOUS: hold kept, transaction left pending for reconciliation',
      );
      if (sourceAccount) {
        // Conservador: el monto se considera gastado mientras no se concilie (evita reutilizar el saldo si el pago salió).
        sourceAccount.spentMinor = (sourceAccount.spentMinor ?? 0n) + totalDebit;
        await this.d.repos.brebKeys.update(sourceAccount).catch(() => undefined);
      }
      return this.presentPayment(txn);
    }
  }

  // ───────────── Fase 3: Tarjetas virtuales para clientes con saldo asignado ─────────────

  private presentCard(c: Card) {
    return {
      id: c.id,
      status: c.status,
      label: c.label,
      recipientName: c.recipientName ?? c.label,
      holderName: c.holderName ?? null,
      lastFour: c.lastFour,
      brand: c.brand,
      allocatedMinor: (c.allocatedMinor ?? 0n).toString(),
      providerSaleId: c.providerSaleId ?? null,
      createdAt: c.createdAt.toISOString(),
    };
  }

  async listCards(user: User) {
    this.requireBusiness(user);
    const list = await this.d.repos.cards.listByUser(user.id);
    return list.map((c) => this.presentCard(c));
  }

  async issueClientCard(user: User, input: { recipientName: string; label?: string; amountMinor: bigint }) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está activa para emitir tarjetas.');
    }
    if (!this.effectiveFeatures(user).issueCards) {
      throw new AppError('FORBIDDEN', 'La emisión de tarjetas no está habilitada para tu empresa.');
    }
    if (input.amountMinor < 1_000_00n) {
      throw new AppError('VALIDATION_ERROR', 'El saldo inicial mínimo para una tarjeta es $1.000 COP.');
    }
    await assertNotFrozen(this.d, user.id);
    return this.mutex.run(user.id, async () => {
      const wallet = await this.ledger.wallet(user.id, 'COP');
    if (wallet.availableMinor < input.amountMinor) {
      throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en COP para asignar a la tarjeta.');
    }

    const recipientName = input.recipientName.trim().replace(/\s+/g, ' ');
    const cardLabel = (input.label?.trim() || recipientName).slice(0, 30);
    const holderName = `${user.firstName} ${user.lastName}`.trim() || user.business.representativeName;
    const docTypeMap = {
      CC: 'cedula_ciudadania',
      CE: 'cedula_extranjeria',
      PA: 'pasaporte',
      NIT: 'cedula_ciudadania',
    } as const;
    const issued = await this.d.coinsenda.issueCard({
      userId: user.id,
      holderName,
      email: user.email,
      currency: 'COP',
      label: cardLabel,
      holder: {
        firstName: user.firstName || user.business.representativeName.split(' ')[0] || 'Neo',
        lastName: user.lastName || user.business.representativeName.split(' ').slice(1).join(' ') || 'Empresa',
        email: user.email,
        phone: user.phone,
        birthdate: '1990-01-01',
        nationality: 'CO',
        documentCountry: 'CO',
        documentType: docTypeMap[user.business.representativeDocType ?? 'CC'],
        documentNumber: user.business.representativeDocNumber ?? user.business.nit,
        address: {
          country: 'CO',
          city: user.business.city ?? 'Bogotá',
          streetName: user.business.address ?? 'Bogotá, Colombia',
        },
      },
    });

    const now = this.d.clock.now();
    const txn: Transaction = {
      id: newId('txn', now),
      userId: user.id,
      type: 'card_pocket',
      direction: 'out',
      currency: 'COP',
      amountMinor: input.amountMinor,
      feeMinor: 0n,
      status: 'completed',
      title: `Tarjeta · ${recipientName}`,
      subtitle: `Saldo inicial · •••• ${issued.lastFour}`,
      description: `Asignación inicial de tarjeta para ${recipientName}`,
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: issued.providerCardId,
      flagged: false,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.transactions.create(txn);
    await this.ledger.fundCardPocket(user.id, 'COP', input.amountMinor, txn.id);

    const card: Card = {
      id: newId('crd', now),
      userId: user.id,
      cardType: 'virtual',
      status: issued.status,
      label: cardLabel,
      recipientName,
      holderName: issued.holderName || holderName,
      lastFour: issued.lastFour,
      brand: issued.brand,
      currency: 'COP',
      providerCardId: issued.providerCardId,
      ...(issued.providerCardHolderId ? { providerCardHolderId: issued.providerCardHolderId } : {}),
      ...(issued.providerSaleId ? { providerSaleId: issued.providerSaleId } : {}),
      ledgerAccountId: issued.ledgerAccountId,
      kind: 'fixed',
      purpose: 'other',
      allocatedMinor: input.amountMinor,
      canceledAt: null,
      canceledReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.cards.create(card);

    if (this.d.coinsenda.syncCardSpendingLimit) {
      await this.d.coinsenda
        .syncCardSpendingLimit({ providerCardId: card.providerCardId, allowedAmountMinor: input.amountMinor })
        .catch(() => undefined);
    }
      this.d.logger.info(
        { userId: user.id, cardId: card.id, recipientName, amountMinor: input.amountMinor.toString(), providerSaleId: card.providerSaleId ?? null },
        'business client card issued with allocated balance',
      );
      return this.presentCard(card);
    });
  }

  async fundClientCard(user: User, cardId: string, amountMinor: bigint) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved' || !this.effectiveFeatures(user).issueCards) {
      throw new AppError('FORBIDDEN', 'La gestión de tarjetas no está habilitada para tu empresa.');
    }
    if (amountMinor < 1_000_00n) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo de recarga es $1.000 COP.');
    }
    await assertNotFrozen(this.d, user.id);
    return this.mutex.run(user.id, async () => {
      const card = await this.d.repos.cards.byId(cardId);
    if (!card || card.userId !== user.id) throw new AppError('NOT_FOUND', 'Tarjeta no encontrada.');
    if (card.status === 'canceled') {
      throw new AppError('CONFLICT', 'No puedes recargar una tarjeta cancelada.');
    }
    const wallet = await this.ledger.wallet(user.id, 'COP');
    if (wallet.availableMinor < amountMinor) {
      throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en COP.');
    }

    const now = this.d.clock.now();
    const txn: Transaction = {
      id: newId('txn', now),
      userId: user.id,
      type: 'card_pocket',
      direction: 'out',
      currency: 'COP',
      amountMinor,
      feeMinor: 0n,
      status: 'completed',
      title: `Recarga · ${card.recipientName ?? card.label}`,
      subtitle: `Tarjeta •••• ${card.lastFour}`,
      description: null,
      conversion: null,
      beneficiaryId: null,
      quoteId: null,
      providerRef: card.providerCardId,
      flagged: false,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.transactions.create(txn);
    await this.ledger.fundCardPocket(user.id, 'COP', amountMinor, txn.id);

    card.allocatedMinor = (card.allocatedMinor ?? 0n) + amountMinor;
    card.updatedAt = now;
    await this.d.repos.cards.update(card);
      if (this.d.coinsenda.syncCardSpendingLimit) {
        await this.d.coinsenda
          .syncCardSpendingLimit({ providerCardId: card.providerCardId, allowedAmountMinor: card.allocatedMinor })
          .catch(() => undefined);
      }
      return this.presentCard(card);
    });
  }

  async setClientCardState(user: User, cardId: string, nextState: 'active' | 'frozen' | 'canceled') {
    this.requireBusiness(user);
    if (user.business.status !== 'approved' || !this.effectiveFeatures(user).issueCards) {
      throw new AppError('FORBIDDEN', 'La gestión de tarjetas no está habilitada para tu empresa.');
    }
    await assertNotFrozen(this.d, user.id);
    // Serializa por empresa: dos cancelaciones simultáneas NO pueden devolver dos veces el saldo asignado.
    return this.mutex.run(user.id, async () => {
      const card = await this.d.repos.cards.byId(cardId);
    if (!card || card.userId !== user.id) throw new AppError('NOT_FOUND', 'Tarjeta no encontrada.');
    if (card.status === 'canceled') throw new AppError('CONFLICT', 'La tarjeta ya está cancelada.');

    await this.d.coinsenda.updateCardWorkingState(card.providerCardId, nextState);
    const now = this.d.clock.now();
    card.status = nextState;
    if (nextState === 'canceled') {
      card.canceledAt = now;
      card.canceledReason = 'user';
      const refund = card.allocatedMinor ?? 0n;
      if (refund > 0n) {
        const txn: Transaction = {
          id: newId('txn', now),
          userId: user.id,
          type: 'card_pocket',
          direction: 'in',
          currency: 'COP',
          amountMinor: refund,
          feeMinor: 0n,
          status: 'completed',
          title: `Devolución · ${card.recipientName ?? card.label}`,
          subtitle: `Cancelación tarjeta •••• ${card.lastFour}`,
          description: null,
          conversion: null,
          beneficiaryId: null,
          quoteId: null,
          providerRef: card.providerCardId,
          flagged: false,
          failureReason: null,
          createdAt: now,
          updatedAt: now,
        };
        await this.d.repos.transactions.create(txn);
        await this.ledger.withdrawCardPocket(user.id, 'COP', refund, txn.id);
        card.allocatedMinor = 0n;
      }
    }
      card.updatedAt = now;
      await this.d.repos.cards.update(card);
      return this.presentCard(card);
    });
  }

  async getClientCardLookUrl(user: User, cardId: string) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved' || !this.effectiveFeatures(user).issueCards) {
      throw new AppError('FORBIDDEN', 'La gestión de tarjetas no está habilitada para tu empresa.');
    }
    const card = await this.d.repos.cards.byId(cardId);
    if (!card || card.userId !== user.id) throw new AppError('NOT_FOUND', 'Tarjeta no encontrada.');
    return this.d.coinsenda.getCardLookUrl(card.providerCardId, card.providerCardHolderId);
  }

  // ───────────── Dispositivos físicos (Neo Box / Soundbox Bre-B) ─────────────

  private normalizeSerial(raw: string): string {
    const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (clean.length < 4 || clean.length > 40) {
      throw new AppError('VALIDATION_ERROR', 'Número de serie inválido (entre 4 y 40 caracteres alfanuméricos).', { field: 'serialNumber' });
    }
    return clean;
  }

  private async presentDevice(dev: BusinessDevice, opts: { includeToken?: boolean; companyName?: string | null } = {}) {
    let linkedAccountLabel: string | null = null;
    let linkedAccountKey: string | null = null;
    if (dev.userId) {
      if (dev.linkedAccountId === 'principal') {
        linkedAccountLabel = 'Cuenta Principal';
        const pk = await this.monoKeyRecord(dev.userId);
        linkedAccountKey = pk?.alias || null;
      } else if (dev.linkedAccountId) {
        const all = await this.d.repos.brebKeys.listByUser(dev.userId);
        const sub = all.find((k) => k.id === dev.linkedAccountId);
        if (sub) {
          linkedAccountLabel = sub.label || 'Cuenta Bre-B';
          linkedAccountKey = sub.alias || null;
        }
      }
    }
    // Si el último heartbeat fue hace más de 3 minutos y no está bloqueado, mostrar offline.
    const nowMs = this.d.clock.now().getTime();
    const isFreshOnline = dev.lastSeenAt && nowMs - dev.lastSeenAt.getTime() <= 3 * 60_000;
    const effectiveStatus =
      dev.status === 'blocked'
        ? 'blocked'
        : isFreshOnline
          ? 'online'
          : dev.lastSeenAt
            ? 'offline'
            : 'pending_link';

    return {
      id: dev.id,
      serialNumber: dev.serialNumber,
      model: dev.model,
      userId: dev.userId,
      companyName: opts.companyName ?? null,
      label: dev.label,
      linkedAccountId: dev.linkedAccountId,
      linkedAccountLabel,
      linkedAccountKey,
      status: effectiveStatus,
      volume: dev.volume,
      voiceEnabled: dev.voiceEnabled,
      displayMode: dev.displayMode,
      lastSeenAt: dev.lastSeenAt ? dev.lastSeenAt.toISOString() : null,
      lastCommand: dev.lastCommand
        ? {
            id: dev.lastCommand.id,
            type: dev.lastCommand.type,
            amountMinor: dev.lastCommand.amountMinor ? dev.lastCommand.amountMinor.toString() : null,
            message: dev.lastCommand.message,
            qrImageUrl: dev.lastCommand.qrImageUrl ?? null,
            createdAt: dev.lastCommand.createdAt.toISOString(),
            ackAt: dev.lastCommand.ackAt ? dev.lastCommand.ackAt.toISOString() : null,
          }
        : null,
      blockReason: dev.blockReason ?? null,
      ...(opts.includeToken ? { deviceToken: dev.deviceToken } : {}),
      createdAt: dev.createdAt.toISOString(),
    };
  }

  private async resolveDeviceCollectionId(userId: string, linkedAccountId: string | null): Promise<string | null> {
    if (!linkedAccountId || linkedAccountId === 'principal') {
      const pk = await this.monoKeyRecord(userId);
      return pk?.providerKeyId ?? null;
    }
    const all = await this.d.repos.brebKeys.listByUser(userId);
    const sub = all.find((k) => k.id === linkedAccountId && k.provider === 'mono' && k.status !== 'replaced');
    return sub?.providerKeyId ?? null;
  }

  async listDevices(user: User) {
    this.requireBusiness(user);
    const list = await this.d.repos.businessDevices.listByUser(user.id);
    return Promise.all(list.map((d) => this.presentDevice(d)));
  }

  async linkDevice(
    user: User,
    input: {
      serialNumber: string;
      label: string;
      model?: string;
      linkedAccountId?: string | null;
      displayMode?: 'static_qr' | 'dynamic_qr';
    },
  ) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa debe estar activa para vincular dispositivos.');
    }
    const serial = this.normalizeSerial(input.serialNumber);
    const label = input.label.trim().replace(/\s+/g, ' ');
    if (label.length < 2) throw new AppError('VALIDATION_ERROR', 'Escribe un nombre para identificar el dispositivo (ej. Caja 1).', { field: 'label' });

    const linkedId = input.linkedAccountId?.trim() || 'principal';
    if (linkedId !== 'principal') {
      const keys = await this.d.repos.brebKeys.listByUser(user.id);
      const valid = keys.some((k) => k.id === linkedId && k.provider === 'mono' && k.purpose === 'sub_account' && k.status !== 'replaced');
      if (!valid) throw new AppError('NOT_FOUND', 'La cuenta Bre-B seleccionada no existe o está desactivada.');
    }

    const now = this.d.clock.now();
    const existing = await this.d.repos.businessDevices.bySerial(serial);
    if (existing) {
      if (existing.status === 'blocked') {
        throw new AppError('FORBIDDEN', 'Este dispositivo está bloqueado por administración. Contáctanos en empresas@neolatam.com.');
      }
      if (existing.userId && existing.userId !== user.id) {
        throw new AppError('CONFLICT', 'Este número de serie ya está vinculado a otra empresa.');
      }
      existing.userId = user.id;
      existing.label = label;
      if (input.model?.trim()) existing.model = input.model.trim();
      existing.linkedAccountId = linkedId;
      existing.displayMode = input.displayMode ?? existing.displayMode;
      existing.updatedAt = now;
      await this.d.repos.businessDevices.update(existing);
      return this.presentDevice(existing, { includeToken: true });
    }

    const dev: BusinessDevice = {
      id: newId('bdev', now),
      serialNumber: serial,
      model: input.model?.trim() || 'Neo Box V26 (4G/WiFi)',
      userId: user.id,
      label,
      linkedAccountId: linkedId,
      status: 'pending_link',
      volume: 85,
      voiceEnabled: true,
      displayMode: input.displayMode ?? 'dynamic_qr',
      deviceToken: `ndev_${randomBytes(18).toString('hex')}`,
      lastSeenAt: null,
      lastCommand: null,
      blockReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.businessDevices.create(dev);
    this.d.logger.info({ userId: user.id, deviceId: dev.id, serial }, 'business device linked');
    return this.presentDevice(dev, { includeToken: true });
  }

  async updateDevice(
    user: User,
    deviceId: string,
    patch: { label?: string; linkedAccountId?: string; volume?: number; voiceEnabled?: boolean; displayMode?: 'static_qr' | 'dynamic_qr' },
  ) {
    this.requireBusiness(user);
    const dev = await this.d.repos.businessDevices.byId(deviceId);
    if (!dev || dev.userId !== user.id) throw new AppError('NOT_FOUND', 'Dispositivo no encontrado.');
    if (dev.status === 'blocked') throw new AppError('FORBIDDEN', 'Este dispositivo está bloqueado.');

    if (patch.label !== undefined) {
      const clean = patch.label.trim().replace(/\s+/g, ' ');
      if (clean.length < 2) throw new AppError('VALIDATION_ERROR', 'El nombre del dispositivo es muy corto.');
      dev.label = clean;
    }
    if (patch.linkedAccountId !== undefined) {
      const linkedId = patch.linkedAccountId.trim() || 'principal';
      if (linkedId !== 'principal') {
        const keys = await this.d.repos.brebKeys.listByUser(user.id);
        const valid = keys.some((k) => k.id === linkedId && k.provider === 'mono' && k.purpose === 'sub_account' && k.status !== 'replaced');
        if (!valid) throw new AppError('NOT_FOUND', 'La cuenta Bre-B seleccionada no existe o está desactivada.');
      }
      dev.linkedAccountId = linkedId;
    }
    if (patch.volume !== undefined) dev.volume = Math.min(100, Math.max(0, Math.round(patch.volume)));
    if (patch.voiceEnabled !== undefined) dev.voiceEnabled = patch.voiceEnabled;
    if (patch.displayMode !== undefined) dev.displayMode = patch.displayMode;
    dev.updatedAt = this.d.clock.now();
    await this.d.repos.businessDevices.update(dev);
    return this.presentDevice(dev);
  }

  async unlinkDevice(user: User, deviceId: string): Promise<void> {
    this.requireBusiness(user);
    const dev = await this.d.repos.businessDevices.byId(deviceId);
    if (!dev || dev.userId !== user.id) throw new AppError('NOT_FOUND', 'Dispositivo no encontrado.');
    // Libera el dispositivo para volver a inventario (conserva el serial si fue entregado por Neo).
    dev.userId = null;
    dev.linkedAccountId = null;
    dev.status = 'pending_link';
    dev.lastCommand = null;
    dev.updatedAt = this.d.clock.now();
    await this.d.repos.businessDevices.update(dev);
  }

  async testDeviceVoice(user: User, deviceId: string) {
    this.requireBusiness(user);
    const dev = await this.d.repos.businessDevices.byId(deviceId);
    if (!dev || dev.userId !== user.id) throw new AppError('NOT_FOUND', 'Dispositivo no encontrado.');
    if (dev.status === 'blocked') throw new AppError('FORBIDDEN', 'Este dispositivo está bloqueado.');
    const now = this.d.clock.now();
    dev.lastCommand = {
      id: newId('cmd', now),
      type: 'test_voice',
      amountMinor: null,
      message: `Neo Box conectado correctamente en ${dev.label}`,
      qrImageUrl: null,
      createdAt: now,
      ackAt: null,
    };
    dev.updatedAt = now;
    await this.d.repos.businessDevices.update(dev);
    return this.presentDevice(dev);
  }

  async chargeDevice(user: User, deviceId: string, input: { amountMinor: bigint; expirationSeconds?: number; note?: string }) {
    this.requireBusiness(user);
    if (user.business.status !== 'approved' || !this.effectiveFeatures(user).receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo Bre-B no está habilitado para tu empresa.');
    }
    const dev = await this.d.repos.businessDevices.byId(deviceId);
    if (!dev || dev.userId !== user.id) throw new AppError('NOT_FOUND', 'Dispositivo no encontrado.');
    if (dev.status === 'blocked') throw new AppError('FORBIDDEN', 'Este dispositivo está bloqueado.');
    if (input.amountMinor < 10_000n) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo de cobro en pantalla es $100 COP.');
    }
    const collectionId = await this.resolveDeviceCollectionId(user.id, dev.linkedAccountId);
    if (!collectionId) {
      throw new AppError('CONFLICT', 'La cuenta Bre-B vinculada a este dispositivo aún no tiene llave activa.');
    }
    let qrImageUrl: string | null = null;
    if (this.d.mono?.createCollectionQr) {
      const qr = await this.d.mono.createCollectionQr(collectionId, {
        usageMode: 'single_use',
        amountMinor: input.amountMinor,
        expirationSeconds: input.expirationSeconds ?? 900,
      });
      qrImageUrl = qr.imageDataUrl;
    }
    const pesos = Math.round(Number(input.amountMinor) / 100).toLocaleString('es-CO');
    const now = this.d.clock.now();
    dev.lastCommand = {
      id: newId('cmd', now),
      type: 'show_qr',
      amountMinor: input.amountMinor,
      message: `Cobro en pantalla: $${pesos} COP${input.note?.trim() ? ` · ${input.note.trim()}` : ''}`,
      qrImageUrl,
      createdAt: now,
      ackAt: null,
    };
    dev.updatedAt = now;
    await this.d.repos.businessDevices.update(dev);
    return this.presentDevice(dev);
  }

  /** Endpoint del hardware / puente MQTT: reporta señal y recoge comandos pendientes (voz o QR en pantalla). */
  async hardwarePoll(serialNumber: string, token: string, ackCommandId?: string) {
    const dev = await this.d.repos.businessDevices.bySerial(serialNumber);
    const tokenOk =
      Boolean(dev) &&
      (() => {
        const a = Buffer.from(dev!.deviceToken, 'utf8');
        const b = Buffer.from(token, 'utf8');
        return a.length === b.length && timingSafeEqual(a, b);
      })();
    if (!dev || !tokenOk) throw new AppError('UNAUTHORIZED', 'Dispositivo no autorizado.');
    if (dev.status === 'blocked') throw new AppError('FORBIDDEN', 'Dispositivo bloqueado.');
    const now = this.d.clock.now();
    dev.lastSeenAt = now;
    dev.status = 'online';
    if (ackCommandId && dev.lastCommand?.id === ackCommandId && !dev.lastCommand.ackAt) {
      dev.lastCommand.ackAt = now;
    }
    dev.updatedAt = now;
    await this.d.repos.businessDevices.update(dev);
    const pending = dev.lastCommand && !dev.lastCommand.ackAt ? dev.lastCommand : null;
    return {
      ok: true,
      serialNumber: dev.serialNumber,
      volume: dev.volume,
      voiceEnabled: dev.voiceEnabled,
      displayMode: dev.displayMode,
      command: pending
        ? {
            id: pending.id,
            type: pending.type,
            amountMinor: pending.amountMinor ? pending.amountMinor.toString() : null,
            message: pending.message,
            qrImageUrl: pending.qrImageUrl ?? null,
            createdAt: pending.createdAt.toISOString(),
          }
        : null,
    };
  }

  // ── Admin: inventario y control remoto de dispositivos ──

  async adminListDevices() {
    const list = await this.d.repos.businessDevices.listAll();
    const users = await this.d.repos.users.listAll();
    const byId = new Map(users.map((u) => [u.id, u]));
    return Promise.all(
      list.map((d) => {
        const owner = d.userId ? byId.get(d.userId) : null;
        return this.presentDevice(d, { companyName: owner?.business?.legalName ?? null });
      }),
    );
  }

  async adminRegisterDevice(
    ctx: AdminContext,
    input: { serialNumber: string; model?: string; userId?: string | null; label?: string },
  ) {
    const serial = this.normalizeSerial(input.serialNumber);
    const dup = await this.d.repos.businessDevices.bySerial(serial);
    if (dup) throw new AppError('CONFLICT', 'Ya existe un dispositivo registrado con ese número de serie.');
    let ownerName: string | null = null;
    const ownerId = input.userId?.trim() || null;
    if (ownerId) {
      const owner = await this.d.repos.users.byId(ownerId);
      if (!owner?.business) throw new AppError('NOT_FOUND', 'Empresa no encontrada.');
      ownerName = owner.business.legalName;
    }
    const now = this.d.clock.now();
    const dev: BusinessDevice = {
      id: newId('bdev', now),
      serialNumber: serial,
      model: input.model?.trim() || 'Neo Box V26 (4G/WiFi)',
      userId: ownerId,
      label: input.label?.trim() || (ownerId ? 'Caja principal' : 'En inventario'),
      linkedAccountId: ownerId ? 'principal' : null,
      status: 'pending_link',
      volume: 85,
      voiceEnabled: true,
      displayMode: 'dynamic_qr',
      deviceToken: `ndev_${randomBytes(18).toString('hex')}`,
      lastSeenAt: null,
      lastCommand: null,
      blockReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.businessDevices.create(dev);
    await this.audit.record(ctx, {
      action: 'business.device_register',
      targetType: 'customer',
      targetId: ownerId ?? dev.id,
      reason: `Registro dispositivo ${serial}`,
    });
    return this.presentDevice(dev, { includeToken: true, companyName: ownerName });
  }

  async adminSetDeviceBlocked(ctx: AdminContext, deviceId: string, blocked: boolean, reason: string) {
    const dev = await this.d.repos.businessDevices.byId(deviceId);
    if (!dev) throw new AppError('NOT_FOUND', 'Dispositivo no encontrado.');
    const now = this.d.clock.now();
    dev.status = blocked ? 'blocked' : dev.lastSeenAt ? 'offline' : 'pending_link';
    dev.blockReason = blocked ? reason.trim() : null;
    dev.updatedAt = now;
    await this.d.repos.businessDevices.update(dev);
    await this.audit.record(ctx, {
      action: blocked ? 'business.device_block' : 'business.device_unblock',
      targetType: 'customer',
      targetId: dev.userId ?? dev.id,
      reason: reason.trim(),
    });
    const owner = dev.userId ? await this.d.repos.users.byId(dev.userId) : null;
    return this.presentDevice(dev, { companyName: owner?.business?.legalName ?? null });
  }
}
