import { randomBytes } from 'node:crypto';
import type {
  CollectorAddress,
  CollectorCollection,
  CollectorCollectionStatus,
  PixPayer,
  CollectorLanguage,
  CollectorLinkStatus,
  CollectorProfile,
  KycStatus,
  Transaction,
  User,
} from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { assertDeliverableEmail } from '../lib/email-validator.js';
import { AppError } from '../lib/errors.js';
import { toTitleCaseName } from '../lib/names.js';
import { AMBIGUOUS_PROVIDER_REASON, isDefinitiveProviderRejection } from '../lib/provider-errors.js';
import { applySpread, convertMinor, parseRate, rateToNumber, toSafeNumber } from '../lib/money.js';
import {
  getCollectorCountryConfig,
  listSupportedCountries,
  resolveProvidersForAccount,
} from '../providers/router.js';
import type { CopDispersorPayoutResult, OperationLegTrace, SupportedCountryCode } from '../providers/types.js';
import type { AuthService, AuthSessionResult } from './auth.js';
import type { AdminContext, AuditService } from './admin/audit.js';
import type { KeyedMutex, ServiceDeps } from './deps.js';
import type { LedgerService } from './ledger.js';
import type { PushNotificationService } from './push.js';
import type { CollectorStateSnapshot } from '../repositories/types.js';
import { assertNotFrozen, computeTransferFeeMinor, getFxSettings, getPixRouting, getTransferFeesSettings, resolvePixProvider, type PixProviderId } from './runtime-config.js';
import { isIa2PayRemoteOrderPaid, normalizeIa2PayOrderStatus, type Ia2PayOrder } from '../adapters/ia2pay/index.js';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function generateCompanyCode(): string {
  const bytes = randomBytes(6);
  let suffix = '';
  for (let i = 0; i < 6; i++) {
    suffix += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return `NEO-${suffix}`;
}

function normalizeCompanyCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '');
}

export function mapFoxbitKycLevelToStatus(level: string | null | undefined): KycStatus {
  const norm = (level ?? '').trim().toUpperCase();
  if (norm === 'VERIFIED_SIMPLE_ACCOUNT' || norm === 'VERIFIED_FULL_ACCOUNT' || norm === 'APPROVED' || norm === 'VERIFIED') {
    return 'approved';
  }
  if (norm === 'REJECTED' || norm === 'DECLINED' || norm === 'BLOCKED') {
    return 'rejected';
  }
  if (norm === 'UNVERIFIED' || norm === '') {
    return 'not_started';
  }
  return 'pending';
}

export interface RegisterCollectorInput {
  phone?: string;
  email: string;
  firstName: string;
  lastName: string;
  password: string;
  country: Exclude<SupportedCountryCode, 'CO'>;
  entityType?: 'individual' | 'company';
  language?: CollectorLanguage;
  /** CPF (11 dígitos si PF) o CNPJ (14 dígitos si PJ) en Brasil, o documento fiscal local. */
  taxIdNumber: string;
  /** Fecha de nacimiento (PF) o constitución (PJ) en formato YYYY-MM-DD. */
  birthDate: string;
  nationality?: string;
  companyLegalName?: string;
  companyTradeName?: string;
  address?: CollectorAddress;
  deviceName?: string;
  devicePublicKey?: string;
}

/** CPF/CNPJ visible solo en sus últimos 3 dígitos. */
function maskTaxId(raw: string | null | undefined): string | null {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 4) return null;
  return `${'•'.repeat(digits.length - 3)}${digits.slice(-3)}`;
}

function formatCollectorAddress(a: CollectorProfile['address'] | undefined): string | null {
  if (!a) return null;
  const line1 = [a.street, a.number].filter(Boolean).join(', ');
  const line2 = [a.complement, a.neighborhood].filter(Boolean).join(' · ');
  const line3 = [a.city, a.state].filter(Boolean).join(' - ');
  const out = [line1, line2, line3, a.zipCode].filter((x) => x && String(x).trim()).join(' · ');
  return out || null;
}

export interface CollectorMeView {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  accountType: 'collector';
  entityType: 'individual' | 'company';
  companyLegalName: string | null;
  country: Exclude<SupportedCountryCode, 'CO'>;
  countryConfig: ReturnType<typeof getCollectorCountryConfig>;
  language: CollectorLanguage;
  kycStatus: KycStatus;
  sumsubStatus: KycStatus;
  questionnaireCompleted: boolean;
  foxbitSubMemberSn: string | null;
  foxbitKycLevel: string | null;
  foxbitVerificationUrl: string | null;
  foxbitSyncedAt: string | null;
  foxbitEnvironment: 'sandbox' | 'production' | 'mock';
  companyId: string | null;
  companyName: string | null;
  linkStatus: CollectorLinkStatus;
  blockReason: string | null;
  limitPerCollectionMinor: number | null;
  limitDailyMinor: number | null;
  createdAt?: string;
  linkedAt?: string | null;
  approvedAt?: string | null;
  blockedAt?: string | null;
  hasPhoto?: boolean;
  /** Correo confirmado con OTP (registro por pasos). */
  emailVerified: boolean;
  /** El recaudador ya eligió Persona/Empresa y abrió Sumsub. */
  identityStarted: boolean;
  /** Falta CPF/CNPJ para crear la cuenta en Foxbit (Sumsub no lo entregó). */
  needsTaxId: boolean;
  /** Datos de la persona/empresa para la ventana «Verificación» (CPF/CNPJ enmascarado). */
  taxIdMasked: string | null;
  birthDate: string | null;
  companyTradeName: string | null;
  addressLine: string | null;
  occupation: string | null;
  sourceOfFunds: string | null;
  monthlyIncomeRange: string | null;
  isPep: boolean | null;
  isUsPerson: boolean | null;
  beneficialOwnersCount: number;
  permissions: {
    canCollect: boolean;
    canTransfer: false;
    canWithdraw: false;
  };
  providers: ReturnType<typeof resolveProvidersForAccount>;
}

export interface CollectorCollectionView {
  id: string;
  collectorUserId: string;
  collectorName: string;
  companyId: string;
  companyName: string;
  country: Exclude<SupportedCountryCode, 'CO'>;
  originalCurrency: string;
  originalAmountMinor: number;
  appliedRate: number;
  copAmountMinor: number;
  feeMinor: number;
  status: CollectorCollectionStatus;
  provider: string;
  providerRequestId: string;
  qrCode: string | null;
  copyPaste: string | null;
  expiresAt: string;
  remainingSeconds: number;
  paidAt: string | null;
  depositSn: string | null;
  endToEndId: string | null;
  payerName: string | null;
  payerDocument: string | null;
  payerBankIspb: string | null;
  transactionHash: string | null;
  payers: PixPayer[];
  sweepTransferId: string | null;
  companyTransactionId: string | null;
  rejectionReason: string | null;
  failedLeg: string | null;
  failureReason: string | null;
  legs: Array<{
    leg: string;
    provider: string;
    providerReference: string | null;
    status: string;
    failureReason: string | null;
    updatedAt: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export interface BusinessDispersionView {
  id: string;
  companyUserId: string;
  amountMinor: number;
  currency: 'COP';
  destinationAccount: string;
  destinationHolderName: string;
  reference: string;
  rail?: 'breb' | 'ach';
  destinationBank?: string;
  provider: string;
  providerReference: string | null;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  failureReason: string | null;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export class CollectorService {
  /** Deduplicación de webhooks de Foxbit por `event_id` (evita doble procesamiento ante reintentos). */
  private readonly processedWebhookEvents = new Set<string>();
  /** Almacén de cobros de recaudadores (indexado por id). */
  private readonly collections = new Map<string, CollectorCollection>();
  /** Índice de idempotencia por `collectorUserId:idempotencyKey`. */
  private readonly collectionByIdempotency = new Map<string, string>();
  /** Índice por `providerRequestId` (Foxbit deposit_request id). */
  private readonly collectionByProviderReq = new Map<string, string>();
  /** Almacén de dispersiones COP de Empresas (vía CopDispersorProvider, nunca Mono). */
  private readonly dispersions = new Map<string, BusinessDispersionView>();
  private readonly dispersionByIdempotency = new Map<string, string>();
  private readonly dispersionIdemKeyById = new Map<string, string>();
  /** Caché en memoria (15 min) de fotos selfie de Sumsub por collectorUserId. */
  private readonly photoCache = new Map<
    string,
    { photo: { buffer: Buffer; contentType: string } | null; expiresAt: number }
  >();

  /** Proveedor PIX activo para Recaudadores (caché corta del ajuste del portal admin). */
  private collectorProviderCache: { provider: PixProviderId; at: number } = { provider: 'foxbit', at: 0 };

  constructor(
    private readonly d: ServiceDeps,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly push: PushNotificationService,
    private readonly mutex: KeyedMutex,
  ) {}

  /** Hidrata el estado de cobros, dispersiones y webhooks de forma síncrona al arrancar cuando el repo soporta `loadSync`. */
  hydrateFromStoreSync(): void {
    const repo = this.d.repos.collectorState;
    if (!repo) return;
    if (repo.loadSync) {
      this.hydrateFromSnapshot(repo.loadSync());
    } else {
      void this.hydrateFromStore().catch((err) => {
        this.d.logger.warn({ err: (err as Error).message }, 'async collector state hydration failed');
      });
    }
  }

  /** Hidrata cobros, dispersiones, índices de idempotencia y webhooks procesados desde el store persistente. */
  async hydrateFromStore(): Promise<void> {
    const repo = this.d.repos.collectorState;
    if (!repo) return;
    const snap = await repo.load();
    this.hydrateFromSnapshot(snap);
  }

  private hydrateFromSnapshot(snap: CollectorStateSnapshot | null): void {
    this.collections.clear();
    this.collectionByIdempotency.clear();
    this.collectionByProviderReq.clear();
    this.dispersions.clear();
    this.dispersionByIdempotency.clear();
    this.dispersionIdemKeyById.clear();
    this.processedWebhookEvents.clear();
    if (!snap) return;

    const toDate = (v: unknown, fallback: Date): Date => {
      if (v instanceof Date && !Number.isNaN(v.getTime())) return v;
      if (typeof v === 'string' || typeof v === 'number') {
        const d = new Date(v);
        if (!Number.isNaN(d.getTime())) return d;
      }
      return fallback;
    };
    const toBigInt = (v: unknown, fallback = 0n): bigint => {
      if (typeof v === 'bigint') return v;
      if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v));
      if (typeof v === 'string') {
        const clean = v.endsWith('n') ? v.slice(0, -1) : v;
        if (/^-?\d+$/.test(clean)) return BigInt(clean);
      }
      return fallback;
    };
    const toIso = (v: unknown): string => {
      if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
      if (typeof v === 'string') return v;
      return this.d.clock.now().toISOString();
    };

    if (Array.isArray(snap.collections)) {
      for (const raw of snap.collections) {
        if (!raw || typeof raw !== 'object') continue;
        const c = raw as Record<string, unknown>;
        const id = typeof c.id === 'string' ? c.id : '';
        if (!id) continue;
        const nowFallback = this.d.clock.now();
        const createdAt = toDate(c.createdAt, nowFallback);
        const col: CollectorCollection = {
          ...(c as unknown as CollectorCollection),
          id,
          originalAmountMinor: toBigInt(c.originalAmountMinor),
          appliedRateScaled: toBigInt(c.appliedRateScaled),
          copAmountMinor: toBigInt(c.copAmountMinor),
          feeMinor: toBigInt(c.feeMinor),
          expiresAt: toDate(c.expiresAt, new Date(createdAt.getTime() + 60 * 60_000)),
          paidAt: c.paidAt != null ? toDate(c.paidAt, createdAt) : null,
          createdAt,
          updatedAt: toDate(c.updatedAt, createdAt),
          legs: Array.isArray(c.legs)
            ? c.legs.map((l) => {
                const leg = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>;
                return {
                  ...(leg as unknown as OperationLegTrace),
                  updatedAt: toDate(leg.updatedAt, createdAt),
                };
              })
            : [],
        };
        this.collections.set(col.id, col);
        if (col.collectorUserId && col.idempotencyKey) {
          this.collectionByIdempotency.set(`${col.collectorUserId}:${col.idempotencyKey}`, col.id);
        }
        if (col.providerRequestId) {
          this.collectionByProviderReq.set(col.providerRequestId, col.id);
        }
      }
    }

    if (Array.isArray(snap.dispersions)) {
      for (const raw of snap.dispersions) {
        if (!raw || typeof raw !== 'object') continue;
        const d = { ...(raw as Record<string, unknown>) };
        const id = typeof d.id === 'string' ? d.id : '';
        if (!id) continue;
        const idemComposite =
          typeof d._idemComposite === 'string'
            ? d._idemComposite
            : typeof d.idempotencyKey === 'string' && typeof d.companyUserId === 'string'
              ? `${d.companyUserId}:${d.idempotencyKey}`
              : null;
        delete d._idemComposite;
        delete d.idempotencyKey;
        const view: BusinessDispersionView = {
          ...(d as unknown as BusinessDispersionView),
          id,
          createdAt: toIso(d.createdAt),
          updatedAt: toIso(d.updatedAt),
        };
        this.dispersions.set(view.id, view);
        if (idemComposite) {
          this.dispersionByIdempotency.set(idemComposite, view.id);
          this.dispersionIdemKeyById.set(view.id, idemComposite);
        }
      }
    }

    if (Array.isArray(snap.processedWebhookEvents)) {
      for (const evtId of snap.processedWebhookEvents) {
        if (typeof evtId === 'string' && evtId) this.processedWebhookEvents.add(evtId);
      }
    }
  }

  private async persistState(): Promise<void> {
    const repo = this.d.repos.collectorState;
    if (!repo) return;
    try {
      await repo.save({
        collections: Array.from(this.collections.values()),
        dispersions: Array.from(this.dispersions.values()).map((d) => {
          const idem = this.dispersionIdemKeyById.get(d.id);
          return idem ? { ...d, _idemComposite: idem } : { ...d };
        }),
        processedWebhookEvents: Array.from(this.processedWebhookEvents),
      });
    } catch (err) {
      this.d.logger.error({ err: (err as Error).message }, 'failed to persist collector state');
    }
  }

  /** Invalida o actualiza al instante la caché del proveedor PIX (invocado al cambiar ruteo en admin). */
  invalidateProviderCache(provider?: PixProviderId): void {
    if (provider) {
      this.collectorProviderCache = { provider, at: Date.now() };
    } else {
      this.collectorProviderCache = { provider: this.collectorProviderCache.provider, at: 0 };
    }
  }

  /** Lee (con caché de 5 s) qué proveedor atiende hoy los cobros PIX de Recaudadores. */
  private async activeCollectorProvider(force = false): Promise<PixProviderId> {
    const nowMs = Date.now();
    if (!force && nowMs - this.collectorProviderCache.at < 5_000) return this.collectorProviderCache.provider;
    const routing = await getPixRouting(this.d);
    this.collectorProviderCache = { provider: routing.value.collectorProvider, at: nowMs };
    return routing.value.collectorProvider;
  }

  /** Recaudador BR con Ia2Pay activo: el KYC lo da Sumsub (no hace falta sub-cuenta Foxbit). */
  private usesIa2PayCollection(c: CollectorProfile): boolean {
    return c.country === 'BR' && this.collectorProviderCache.provider === 'ia2pay';
  }

  private async recordUserAudit(
    actor: User,
    action: string,
    targetType: string,
    targetId: string | null,
    reason: string | null,
    before?: unknown,
    after?: unknown,
  ): Promise<void> {
    const now = this.d.clock.now();
    await this.d.repos.audit.append({
      id: newId('aud', now),
      at: now,
      actor: {
        id: actor.id,
        email: actor.email,
        role: 'support',
      },
      action,
      targetType,
      targetId,
      reason,
      before: before ? JSON.parse(JSON.stringify(before, (_k, x) => (typeof x === 'bigint' ? Number(x) : x))) : null,
      after: after ? JSON.parse(JSON.stringify(after, (_k, x) => (typeof x === 'bigint' ? Number(x) : x))) : null,
      ip: null,
      userAgent: `account:${actor.accountType ?? 'person'}`,
    });
    this.d.logger.info({ action, actorId: actor.id, targetType, targetId }, 'collector audit');
  }

  requireCollector(user: User): asserts user is User & { collector: CollectorProfile } {
    if (user.accountType !== 'collector' || !user.collector) {
      throw new AppError('FORBIDDEN', 'Esta función es exclusiva para cuentas de Recaudador');
    }
  }

  requireBusiness(user: User): asserts user is User & { business: NonNullable<User['business']> } {
    if (!user.business) {
      throw new AppError('FORBIDDEN', 'Esta función es exclusiva para cuentas de Empresa');
    }
  }

  listCountries() {
    return {
      countries: listSupportedCountries(),
      foxbitEnvironment: this.d.foxbit.environment,
    };
  }

  /**
   * Registra un nuevo Recaudador, lo crea como sub-member en Foxbit (cuando aplica),
   * obtiene el enlace de KYC de Foxbit y abre su sesión en la app.
   */
  async registerCollector(input: RegisterCollectorInput): Promise<{
    session: AuthSessionResult;
    collector: CollectorMeView;
  }> {
    const countryCfg = getCollectorCountryConfig(input.country);
    if (!countryCfg) {
      throw new AppError('VALIDATION_ERROR', 'País no soportado para recaudadores');
    }
    if (!countryCfg.enabled) {
      throw new AppError('VALIDATION_ERROR', `El recaudo en ${countryCfg.nameEs} aún no está habilitado`);
    }

    const entityType = input.entityType ?? 'individual';
    const cleanTaxId = input.taxIdNumber.replace(/\D/g, '');
    if (input.country === 'BR') {
      if (entityType === 'company' && cleanTaxId.length !== 14) {
        throw new AppError('VALIDATION_ERROR', 'Para empresa recaudadora en Brasil (PJ) debes ingresar un CNPJ válido de 14 dígitos');
      }
      if (entityType === 'individual' && cleanTaxId.length !== 11) {
        throw new AppError('VALIDATION_ERROR', 'Para persona natural recaudadora en Brasil (PF) debes ingresar un CPF válido de 11 dígitos');
      }
    }
    if (cleanTaxId.length < 6 || cleanTaxId.length > 14) {
      throw new AppError('VALIDATION_ERROR', 'Número de documento inválido');
    }

    const emailNorm = input.email.trim().toLowerCase();
    const phoneNorm = input.phone?.trim() || `+5500${randomBytes(4).readUInt32BE(0).toString().slice(0, 8)}`;
    if (input.phone?.trim()) {
      const existingPhone = await this.d.repos.users.byPhone(phoneNorm);
      if (existingPhone) {
        throw new AppError('CONFLICT', 'Ya existe una cuenta registrada con este número de teléfono');
      }
    }
    const allUsers = await this.d.repos.users.listAll();
    if (allUsers.some((u) => u.email.toLowerCase() === emailNorm)) {
      throw new AppError('CONFLICT', 'Ya existe una cuenta registrada con este correo electrónico');
    }

    const now = this.d.clock.now();
    const userId = newId('usr', now);
    const fullName =
      entityType === 'company' && input.companyLegalName?.trim()
        ? input.companyLegalName.trim()
        : `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
    const language: CollectorLanguage = input.language ?? (input.country === 'BR' ? 'pt' : 'es');

    let foxbitSubMemberSn: string | null = null;
    let foxbitKycLevel: string | null = null;
    let foxbitVerificationUrl: string | null = null;
    let kycStatus: KycStatus = 'pending';

    if (countryCfg.collectionProvider === 'foxbit') {
      const addr = input.address ?? {
        zipCode: '01310100',
        street: 'Av. Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'Sao Paulo',
        state: 'SP',
        country: 'BR',
      };
      const subMember = await this.d.foxbit.createSubMember({
        externalId: userId,
        email: emailNorm,
        name: fullName,
        taxIdNumber: cleanTaxId,
        birthDate: input.birthDate,
        phoneNumber: phoneNorm,
        address: addr,
      });
      foxbitSubMemberSn = subMember.sn;
      foxbitKycLevel = subMember.kycLevel;
      kycStatus = mapFoxbitKycLevelToStatus(subMember.kycLevel);
      if (kycStatus !== 'approved') {
        const ver = await this.d.foxbit.getVerificationUrl(subMember.sn);
        foxbitVerificationUrl = ver.url;
      }
    }

    // Crear applicant en Sumsub (KYC para PF / KYB para PJ) para verificar identidad dentro de Neo
    let sumsubApplicantId: string | null = null;
    try {
      const appRes = await this.d.kyc.createApplicant({
        externalUserId: userId,
        levelName: this.d.config.SUMSUB_LEVEL_NAME,
        email: emailNorm,
        phone: phoneNorm,
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        country: input.country,
      });
      sumsubApplicantId = appRes.applicantId;
    } catch (err) {
      this.d.logger.warn({ userId, err }, 'sumsub applicant creation deferred for collector');
    }

    const collector: CollectorProfile = {
      country: input.country,
      entityType,
      language,
      taxIdNumber: cleanTaxId,
      birthDate: input.birthDate,
      nationality: input.nationality?.trim() ?? input.country,
      companyLegalName: entityType === 'company' ? (input.companyLegalName?.trim() || fullName) : null,
      companyTradeName: entityType === 'company' ? (input.companyTradeName?.trim() || null) : null,
      address: input.address ?? null,
      sumsubApplicantId,
      sumsubStatus: 'not_started',
      questionnaire: null,
      foxbitSubMemberSn,
      foxbitKycLevel,
      foxbitVerificationUrl,
      foxbitSyncedAt: null,
      companyId: null,
      companyName: null,
      linkStatus: 'unlinked',
      linkedAt: null,
      approvedAt: null,
      approvedBy: null,
      blockedAt: null,
      blockedBy: null,
      blockReason: null,
      limitPerCollectionMinor: null,
      limitDailyMinor: null,
    };

    const user: User = {
      id: userId,
      phone: phoneNorm,
      email: emailNorm,
      firstName: input.firstName.trim(),
      lastName: input.lastName.trim(),
      country: input.country,
      accountType: 'collector',
      kycStatus,
      tier: 'basic',
      passwordHash: this.auth.passwordHashFor(userId, input.password),
      phoneVerifiedAt: now,
      emailVerifiedAt: null,
      collector,
      createdAt: now,
      updatedAt: now,
    };

    await this.d.repos.users.create(user);
    await this.recordUserAudit(
      user,
      'collector.registered',
      'user',
      user.id,
      `Registro recaudador ${entityType} ${input.country} (${countryCfg.collectionProvider})`,
      null,
      { country: input.country, entityType, foxbitSubMemberSn, sumsubApplicantId, kycStatus },
    );

    const session =
      input.deviceName && input.devicePublicKey
        ? await this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
        : await this.auth.issueWebSession(user);

    await this.activeCollectorProvider().catch(() => undefined);
    return {
      session,
      collector: this.presentCollectorMe(user),
    };
  }

  /**
   * Paso 2 del registro por pasos: país + correo + contraseña. Crea la cuenta mínima
   * (sin datos de identidad) y envía el código OTP al correo. La identidad se verifica
   * después, dentro de la app, con Sumsub («Verificar identidad»).
   */
  async signupStart(input: {
    email: string;
    password: string;
    country: Exclude<SupportedCountryCode, 'CO'>;
    language?: CollectorLanguage;
  }): Promise<{ otpId: string; maskedEmail: string; expiresAt: Date }> {
    const countryCfg = getCollectorCountryConfig(input.country);
    if (!countryCfg) throw new AppError('VALIDATION_ERROR', 'País no soportado para recaudadores');
    if (!countryCfg.enabled) {
      throw new AppError('VALIDATION_ERROR', `El recaudo en ${countryCfg.nameEs} aún no está habilitado`);
    }
    if (input.password.length < 8 || !/[A-Za-z]/.test(input.password) || !/\d/.test(input.password)) {
      throw new AppError('VALIDATION_ERROR', 'La contraseña debe tener mínimo 8 caracteres, con letras y números.', {
        field: 'password',
      });
    }
    const email = await assertDeliverableEmail(input.email.trim().toLowerCase(), {
      isLive: this.d.config.PROVIDERS_MODE === 'live',
    });
    const language: CollectorLanguage = input.language ?? (input.country === 'BR' ? 'pt' : 'es');
    const now = this.d.clock.now();
    const existing = await this.d.repos.users.byEmail(email);
    let user: User;
    if (existing) {
      if (existing.deletedAt) {
        throw new AppError(
          'FORBIDDEN',
          'Esta cuenta fue cerrada definitivamente y sus registros permanecen en custodia legal de cumplimiento (10 años). Para asistencia escribe a cumplimiento@neolatam.com.',
          { code: 'ACCOUNT_CLOSED' },
        );
      }
      if (existing.accountType !== 'collector' || !existing.collector || !existing.collector.emailPending) {
        throw new AppError('CONFLICT', 'Ya existe una cuenta registrada con este correo electrónico');
      }
      user = existing;
      user.collector!.country = input.country;
      user.collector!.language = language;
      user.country = input.country;
    } else {
      const userId = newId('usr', now);
      const collector: CollectorProfile = {
        country: input.country,
        entityType: 'individual',
        language,
        emailPending: true,
        taxIdNumber: '',
        birthDate: '',
        nationality: input.country,
        companyLegalName: null,
        companyTradeName: null,
        address: null,
        sumsubApplicantId: null,
        sumsubStatus: 'not_started',
        questionnaire: null,
        foxbitSubMemberSn: null,
        foxbitKycLevel: null,
        foxbitVerificationUrl: null,
        foxbitSyncedAt: null,
        companyId: null,
        companyName: null,
        linkStatus: 'unlinked',
        linkedAt: null,
        approvedAt: null,
        approvedBy: null,
        blockedAt: null,
        blockedBy: null,
        blockReason: null,
        limitPerCollectionMinor: null,
        limitDailyMinor: null,
      };
      user = {
        id: userId,
        phone: `+5500${randomBytes(4).readUInt32BE(0).toString().padStart(10, '0').slice(0, 10)}`,
        email,
        firstName: email.split('@')[0]!.slice(0, 40),
        lastName: '',
        country: input.country,
        accountType: 'collector',
        kycStatus: 'not_started',
        tier: 'basic',
        phoneVerifiedAt: now,
        emailVerifiedAt: null,
        collector,
        createdAt: now,
        updatedAt: now,
      };
    }
    user.passwordHash = this.auth.passwordHashFor(user.id, input.password);
    user.updatedAt = now;
    if (existing) await this.d.repos.users.update(user);
    else await this.d.repos.users.create(user);
    return this.auth.sendEmailCode(user, 'email_verify');
  }

  /** Confirma el código del correo y abre la sesión: el recaudador entra a la app sin identidad verificada. */
  async signupVerify(input: {
    otpId: string;
    code: string;
    deviceName?: string;
    devicePublicKey?: string;
  }): Promise<{ session: AuthSessionResult; collector: CollectorMeView }> {
    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'email_verify');
    const user = otp.userId ? await this.d.repos.users.byId(otp.userId) : null;
    if (!user || user.deletedAt || user.accountType !== 'collector' || !user.collector) {
      throw new AppError('NOT_FOUND', 'Cuenta no encontrada');
    }
    const now = this.d.clock.now();
    user.collector.emailPending = false;
    user.emailVerifiedAt = now;
    user.updatedAt = now;
    await this.d.repos.users.update(user);
    await this.recordUserAudit(user, 'collector.registered', 'user', user.id, `Registro recaudador ${user.collector.country} (correo verificado)`, null, {
      country: user.collector.country,
    });
    const session =
      input.deviceName && input.devicePublicKey
        ? await this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
        : await this.auth.issueWebSession(user);
    await this.activeCollectorProvider().catch(() => undefined);
    return { session, collector: this.presentCollectorMe(user) };
  }

  /** Inicia sesión de una cuenta de Recaudador por correo o celular + contraseña. */
  async loginCollector(input: {
    identifier: string;
    password: string;
    deviceName?: string;
    devicePublicKey?: string;
  }): Promise<{
    session: AuthSessionResult;
    collector: CollectorMeView;
  }> {
    const raw = input.identifier.trim();
    const isEmail = raw.includes('@');
    const user = isEmail
      ? await this.d.repos.users.byEmail(raw.toLowerCase())
      : await this.d.repos.users.byPhone(raw);
    if (!user || user.deletedAt || user.accountType !== 'collector' || !user.collector || !this.auth.checkPassword(user, input.password)) {
      throw new AppError('UNAUTHORIZED', 'Correo/teléfono o contraseña incorrectos');
    }
    if (user.collector.emailPending) {
      throw new AppError(
        'FORBIDDEN',
        'Tu correo aún no está verificado. Toca «Crear cuenta» con el mismo correo para recibir un nuevo código.',
      );
    }
    await assertNotFrozen(this.d, user.id);
    const session =
      input.deviceName && input.devicePublicKey
        ? await this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
        : await this.auth.issueWebSession(user);

    return {
      session,
      collector: await this.getCollectorMe(user),
    };
  }

  presentCollectorMe(user: User): CollectorMeView {
    this.requireCollector(user);
    const c = user.collector;
    const needsFoxbit = getCollectorCountryConfig(c.country)?.collectionProvider === 'foxbit' && !this.usesIa2PayCollection(c);
    const canCollect =
      user.kycStatus === 'approved' &&
      c.linkStatus === 'approved' &&
      Boolean(c.companyId) &&
      (!needsFoxbit || Boolean(c.foxbitSubMemberSn));
    return {
      userId: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      accountType: 'collector',
      entityType: c.entityType ?? 'individual',
      companyLegalName: c.companyLegalName ?? null,
      country: c.country,
      countryConfig: getCollectorCountryConfig(c.country),
      language: c.language,
      kycStatus: user.kycStatus,
      sumsubStatus: c.sumsubStatus ?? 'not_started',
      questionnaireCompleted: Boolean(c.questionnaire),
      foxbitSubMemberSn: c.foxbitSubMemberSn ?? null,
      foxbitKycLevel: c.foxbitKycLevel ?? null,
      foxbitVerificationUrl:
        !needsFoxbit || (this.d.foxbit.isMock && this.d.config.NODE_ENV === 'production')
          ? null
          : (c.foxbitVerificationUrl ?? null),
      foxbitSyncedAt: c.foxbitSyncedAt ? c.foxbitSyncedAt.toISOString() : null,
      foxbitEnvironment: this.d.foxbit.environment,
      companyId: c.companyId ?? null,
      companyName: c.companyName ?? null,
      linkStatus: c.linkStatus,
      blockReason: c.blockReason ?? null,
      limitPerCollectionMinor: c.limitPerCollectionMinor != null ? Number(c.limitPerCollectionMinor) : null,
      limitDailyMinor: c.limitDailyMinor != null ? Number(c.limitDailyMinor) : null,
      createdAt: user.createdAt.toISOString(),
      linkedAt: c.linkedAt ? c.linkedAt.toISOString() : null,
      approvedAt: c.approvedAt ? c.approvedAt.toISOString() : null,
      blockedAt: c.blockedAt ? c.blockedAt.toISOString() : null,
      hasPhoto: Boolean(c.sumsubApplicantId || c.sumsubStatus === 'approved' || user.kycStatus === 'approved'),
      emailVerified: !c.emailPending,
      identityStarted: Boolean(c.sumsubApplicantId),
      needsTaxId: this.needsTaxId(c),
      taxIdMasked: maskTaxId(c.taxIdNumber),
      birthDate: c.birthDate?.trim() ? c.birthDate : null,
      companyTradeName: c.companyTradeName ?? null,
      addressLine: formatCollectorAddress(c.address),
      occupation: c.questionnaire?.occupationOrActivity ?? null,
      sourceOfFunds: c.questionnaire?.sourceOfFunds ?? null,
      monthlyIncomeRange: c.questionnaire?.monthlyIncomeOrRevenueRange ?? null,
      isPep: c.questionnaire ? c.questionnaire.isPep : null,
      isUsPerson: c.questionnaire ? c.questionnaire.isUsPerson : null,
      beneficialOwnersCount: c.questionnaire?.beneficialOwners?.length ?? 0,
      permissions: {
        canCollect,
        canTransfer: false,
        canWithdraw: false,
      },
      providers: {
        ...resolveProvidersForAccount('collector', this.d.copDispersor.providerId),
        ...(c.country === 'BR' ? { brlCollectionProvider: this.collectorProviderCache.provider } : {}),
      },
    };
  }

  /** Nivel de Sumsub según el tipo de cuenta (KYC PF / KYB PJ). */
  private collectorLevelName(entityType: 'individual' | 'company'): string {
    const cfg = this.d.config;
    if (entityType === 'company') return cfg.SUMSUB_KYB_LEVEL_NAME || cfg.SUMSUB_LEVEL_NAME;
    return cfg.SUMSUB_COLLECTOR_LEVEL_NAME || cfg.SUMSUB_LEVEL_NAME;
  }

  /** Genera token del SDK de Sumsub para verificación KYC (PF) o KYB (PJ) del Recaudador. */
  async getCollectorSumsubToken(user: User): Promise<{ token: string; levelName: string; applicantId: string | null }> {
    this.requireCollector(user);
    const entityType = user.collector.entityType ?? 'individual';
    const levelName = this.collectorLevelName(entityType);
    if (!user.collector.sumsubApplicantId) {
      const appRes = await this.d.kyc.createApplicant({
        externalUserId: user.id,
        levelName,
        email: user.email,
        phone: user.phone,
        firstName: user.firstName,
        lastName: user.lastName,
        country: user.collector.country,
        applicantType: entityType,
      });
      user.collector.sumsubApplicantId = appRes.applicantId;
      user.updatedAt = this.d.clock.now();
      await this.d.repos.users.update(user);
    } else if (user.collector.sumsubStatus !== 'approved' && entityType !== 'company' && this.d.kyc.repairPlaceholderFixedInfo) {
      const repaired = await this.d.kyc
        .repairPlaceholderFixedInfo({
          applicantId: user.collector.sumsubApplicantId,
          externalUserId: user.id,
          email: user.email,
        })
        .catch(() => false);
      if (repaired && user.collector.sumsubStatus === 'rejected') {
        user.collector.sumsubStatus = 'pending';
        if (user.kycStatus === 'rejected') user.kycStatus = 'pending';
        user.updatedAt = this.d.clock.now();
        await this.d.repos.users.update(user);
      }
    }
    const { token } = await this.d.kyc.createSdkAccessToken({
      externalUserId: user.id,
      levelName,
      ttlInSecs: this.d.config.SUMSUB_TOKEN_TTL_SECONDS,
    });
    return { token, levelName, applicantId: user.collector.sumsubApplicantId ?? null };
  }

  /**
   * «Verificar identidad»: el recaudador elige Persona (KYC) o Empresa (KYB) y pasa a Sumsub.
   * Una vez creado el applicant, el tipo ya no se puede cambiar (Sumsub separa KYC y KYB).
   */
  async startIdentityVerification(
    user: User,
    entityType: 'individual' | 'company',
  ): Promise<{ token: string; levelName: string; applicantId: string | null; entityType: 'individual' | 'company' }> {
    this.requireCollector(user);
    if (user.collector.emailPending) {
      throw new AppError('FORBIDDEN', 'Primero verifica tu correo electrónico.');
    }
    if (user.collector.sumsubApplicantId && user.collector.entityType !== entityType) {
      throw new AppError(
        'VALIDATION_ERROR',
        `Ya iniciaste la verificación como ${user.collector.entityType === 'company' ? 'Empresa' : 'Persona'}. Escríbenos a soporte si necesitas cambiarlo.`,
      );
    }
    if (user.collector.entityType !== entityType) {
      user.collector.entityType = entityType;
      user.updatedAt = this.d.clock.now();
      await this.d.repos.users.update(user);
    }
    const res = await this.getCollectorSumsubToken(user);
    return { ...res, entityType };
  }

  private needsTaxId(c: CollectorProfile): boolean {
    return (
      getCollectorCountryConfig(c.country)?.collectionProvider === 'foxbit' &&
      !this.usesIa2PayCollection(c) &&
      !c.foxbitSubMemberSn &&
      c.sumsubStatus === 'approved' &&
      !c.taxIdNumber
    );
  }

  private readonly lastSumsubSync = new Map<string, number>();
  private readonly lastFixedInfoRepair = new Map<string, number>();

  /**
   * Consulta Sumsub (respaldo del webhook), actualiza `sumsubStatus` y, cuando la identidad queda
   * aprobada en Brasil, crea el sub-member de Foxbit con los datos verificados por Sumsub.
   */
  async syncIdentityFromSumsub(user: User, force = false): Promise<void> {
    this.requireCollector(user);
    const c = user.collector;
    if (!c.sumsubApplicantId || c.emailPending) return;
    const nowMs = Date.now();
    if (!force && nowMs - (this.lastSumsubSync.get(user.id) ?? 0) < 5_000) return;
    this.lastSumsubSync.set(user.id, nowMs);
    if ((c.sumsubStatus !== 'approved' || !c.taxIdNumber || !c.birthDate) && this.d.kyc.getApplicantProfile) {
      try {
        const profile = await this.d.kyc.getApplicantProfile({ applicantId: c.sumsubApplicantId, externalUserId: user.id });
        if (profile) {
          const answer = String(profile.reviewAnswer ?? '').toUpperCase();
          let next: KycStatus =
            answer === 'GREEN' ? 'approved' : answer === 'RED' ? 'rejected' : c.sumsubStatus === 'approved' ? 'approved' : 'pending';
          if (
            next === 'rejected' &&
            c.entityType !== 'company' &&
            this.d.kyc.repairPlaceholderFixedInfo &&
            nowMs - (this.lastFixedInfoRepair.get(user.id) ?? 0) >= 60_000
          ) {
            this.lastFixedInfoRepair.set(user.id, nowMs);
            const repaired = await this.d.kyc
              .repairPlaceholderFixedInfo({
                applicantId: c.sumsubApplicantId,
                externalUserId: user.id,
                email: user.email,
              })
              .catch(() => false);
            if (repaired) next = 'pending';
          }
          if (next !== c.sumsubStatus) c.sumsubStatus = next;
          if (next === 'approved') {
            if (!profile.isSandboxMockDocument && c.entityType !== 'company') {
              const first = toTitleCaseName(profile.firstName);
              const last = toTitleCaseName(profile.lastName);
              if (first) user.firstName = first;
              if (last) user.lastName = last;
              else if (first.includes(' ') && ['cuypay', 'neo', 'usuario', ''].includes(user.lastName.trim().toLowerCase())) {
                user.lastName = '';
              }
            }
            const taxFromSumsub = (profile.taxId ?? '').replace(/\D/g, '');
            const docDigits = (profile.documentNumber ?? '').replace(/\D/g, '');
            const expected = c.entityType === 'company' ? 14 : 11;
            if (!c.taxIdNumber) {
              if (taxFromSumsub.length >= 6) c.taxIdNumber = taxFromSumsub;
              else if (c.country === 'BR' && docDigits.length === expected) c.taxIdNumber = docDigits;
              else if (c.country !== 'BR' && docDigits.length >= 6) c.taxIdNumber = docDigits;
            }
            if (!c.birthDate && profile.birthdate) c.birthDate = profile.birthdate;
            if (!c.nationality && profile.nationality) c.nationality = profile.nationality;
            if (!c.address && profile.address?.streetName) {
              c.address = {
                zipCode: (profile.address.zipCode ?? '').replace(/\D/g, ''),
                street: profile.address.streetName ?? '',
                number: profile.address.streetNumber ?? 'S/N',
                neighborhood: profile.address.district ?? '',
                city: profile.address.city ?? '',
                state: profile.address.province ?? '',
                country: c.country,
              } as CollectorAddress;
            }
            if (profile.phone && /^\+\d{8,15}$/.test(profile.phone) && user.phone.startsWith('+5500')) {
              const owner = await this.d.repos.users.byPhone(profile.phone);
              if (!owner || owner.id === user.id) user.phone = profile.phone;
            }
            if (
              user.kycStatus !== 'approved' &&
              (getCollectorCountryConfig(c.country)?.collectionProvider !== 'foxbit' || this.usesIa2PayCollection(c))
            ) {
              user.kycStatus = 'approved';
              user.tier = 'full';
            }
          } else if (next === 'rejected') {
            user.kycStatus = 'rejected';
          } else if (next === 'pending' && (user.kycStatus === 'not_started' || user.kycStatus === 'rejected')) {
            user.kycStatus = 'pending';
          }
          user.updatedAt = this.d.clock.now();
          await this.d.repos.users.update(user);
        }
      } catch (err) {
        this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'collector sumsub sync failed');
      }
    }
    await this.ensureFoxbitSubMember(user);
  }

  /** Crea el sub-member de Foxbit una vez Sumsub aprobó la identidad y se conoce el CPF/CNPJ. */
  async ensureFoxbitSubMember(user: User): Promise<void> {
    this.requireCollector(user);
    await this.activeCollectorProvider().catch(() => undefined);
    const c = user.collector;
    if (this.usesIa2PayCollection(c)) return;
    if (this.d.foxbit.isMock && this.d.config.NODE_ENV === 'production') return;
    const cfg = getCollectorCountryConfig(c.country);
    if (cfg?.collectionProvider !== 'foxbit' || c.foxbitSubMemberSn) return;
    if (c.sumsubStatus !== 'approved' || !c.taxIdNumber || !c.birthDate) return;
    const clean = c.taxIdNumber.replace(/\D/g, '');
    const expected = c.entityType === 'company' ? 14 : 11;
    if (clean.length !== expected) return;
    try {
      const addr = c.address ?? {
        zipCode: '01310100',
        street: 'Av. Paulista',
        number: '1000',
        neighborhood: 'Bela Vista',
        city: 'Sao Paulo',
        state: 'SP',
        country: 'BR',
      };
      const name =
        c.entityType === 'company' && c.companyLegalName ? c.companyLegalName : `${user.firstName} ${user.lastName}`.trim();
      const sub = await this.d.foxbit.createSubMember({
        externalId: user.id,
        email: user.email,
        name,
        taxIdNumber: clean,
        birthDate: c.birthDate,
        phoneNumber: user.phone,
        address: addr,
      });
      c.foxbitSubMemberSn = sub.sn;
      c.foxbitKycLevel = sub.kycLevel;
      if (!(this.usesIa2PayCollection(c) && user.kycStatus === 'approved')) {
        user.kycStatus = mapFoxbitKycLevelToStatus(sub.kycLevel);
      }
      if (user.kycStatus !== 'approved') {
        const ver = await this.d.foxbit.getVerificationUrl(sub.sn);
        c.foxbitVerificationUrl = ver.url;
      } else {
        user.tier = 'full';
      }
      user.updatedAt = this.d.clock.now();
      await this.d.repos.users.update(user);
      await this.recordUserAudit(user, 'collector.foxbit_member_created', 'user', user.id, 'Sub-member Foxbit creado tras aprobar Sumsub', null, {
        foxbitSubMemberSn: sub.sn,
        kycStatus: user.kycStatus,
      });
    } catch (err) {
      this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'foxbit sub-member creation after sumsub failed');
    }
  }

  /**
   * Guarda el cuestionario de Origen de Fondos + PEP + US Person + Beneficiarios Finales
   * (Foxbit_Requisitos_KYC.pdf) y reenvía los datos por API a Foxbit.
   */
  async submitCollectorQuestionnaire(
    user: User,
    input: {
      occupationOrActivity: string;
      monthlyIncomeOrRevenueRange: string;
      sourceOfFunds: string;
      operationsDescription?: string;
      isPep: boolean;
      isUsPerson: boolean;
      usPersonNumber?: string;
      sameTitularConfirmed: boolean;
      /** CPF/CNPJ y fecha (YYYY-MM-DD) cuando Sumsub no los entregó (necesarios para Foxbit). */
      taxIdNumber?: string;
      birthDate?: string;
      beneficialOwners?: Array<{
        fullName: string;
        taxIdNumber: string;
        birthDate: string;
        ownershipPercent: number;
        role: string;
        isPep: boolean;
        isUsPerson: boolean;
      }>;
    },
  ): Promise<CollectorMeView> {
    this.requireCollector(user);
    await this.activeCollectorProvider().catch(() => undefined);
    const requiresFoxbitSameTitular =
      getCollectorCountryConfig(user.collector.country)?.collectionProvider === 'foxbit' &&
      !this.usesIa2PayCollection(user.collector);
    if (input.taxIdNumber) {
      const clean = input.taxIdNumber.replace(/\D/g, '');
      const expected = user.collector.entityType === 'company' ? 14 : 11;
      if (user.collector.country === 'BR' && clean.length !== expected) {
        throw new AppError(
          'VALIDATION_ERROR',
          expected === 14 ? 'Ingresa un CNPJ válido de 14 dígitos' : 'Ingresa un CPF válido de 11 dígitos',
        );
      }
      user.collector.taxIdNumber = clean;
    }
    if (input.birthDate) user.collector.birthDate = input.birthDate;
    if (requiresFoxbitSameTitular && !input.sameTitularConfirmed) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Debes confirmar que los pagos PIX provienen de una cuenta bancaria de la misma titularidad (requisito obligatorio de Foxbit)',
      );
    }
    const now = this.d.clock.now();
    user.collector.questionnaire = {
      occupationOrActivity: input.occupationOrActivity.trim(),
      monthlyIncomeOrRevenueRange: input.monthlyIncomeOrRevenueRange.trim(),
      sourceOfFunds: input.sourceOfFunds.trim(),
      operationsDescription: input.operationsDescription?.trim() ?? null,
      isPep: input.isPep,
      isUsPerson: input.isUsPerson,
      usPersonNumber: input.usPersonNumber?.trim() ?? null,
      sameTitularConfirmed: input.sameTitularConfirmed,
      beneficialOwners: input.beneficialOwners,
      submittedAt: now,
    };

    // Reenviar por API a Foxbit (PEP, US Person + reporte KYC/cuestionario)
    const sn = user.collector.foxbitSubMemberSn;
    if (sn) {
      try {
        await this.d.foxbit.updateSubMember(sn, {
          isPep: input.isPep,
          isUsPerson: input.isUsPerson,
          usPersonNumber: input.usPersonNumber ?? null,
        });
        await this.d.foxbit.submitKycMetadata?.(sn, {
          external_user_id: user.id,
          sumsub_applicant_id: user.collector.sumsubApplicantId ?? null,
          entity_type: user.collector.entityType,
          occupation_or_activity: user.collector.questionnaire.occupationOrActivity,
          monthly_income_or_revenue: user.collector.questionnaire.monthlyIncomeOrRevenueRange,
          source_of_funds: user.collector.questionnaire.sourceOfFunds,
          operations_description: user.collector.questionnaire.operationsDescription,
          beneficial_owners: user.collector.questionnaire.beneficialOwners ?? [],
          same_titular_confirmed: true,
        });
        user.collector.foxbitSyncedAt = now;
      } catch (err) {
        this.d.logger.warn({ userId: user.id, sn, err }, 'foxbit api sync on questionnaire failed (saved locally)');
      }
    }

    user.updatedAt = now;
    await this.d.repos.users.update(user);
    await this.ensureFoxbitSubMember(user);
    await this.recordUserAudit(
      user,
      'collector.questionnaire_submitted',
      'user',
      user.id,
      'Cuestionario de origen de fondos guardado y enviado por API a Foxbit',
      null,
      {
        entityType: user.collector.entityType,
        isPep: input.isPep,
        isUsPerson: input.isUsPerson,
        foxbitSyncedAt: user.collector.foxbitSyncedAt?.toISOString() ?? null,
      },
    );
    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(user);
  }

  /** Genera token del SDK de Sumsub para verificación KYB de Empresas Colombianas. */
  async getBusinessSumsubToken(businessUser: User): Promise<{ token: string; levelName: string; applicantId: string | null }> {
    this.requireBusiness(businessUser);
    const levelName = this.d.config.SUMSUB_KYB_LEVEL_NAME || this.d.config.SUMSUB_LEVEL_NAME;
    const applicantType = this.d.config.SUMSUB_KYB_LEVEL_NAME ? 'company' : 'individual';
    if (!businessUser.business.sumsubApplicantId) {
      const appRes = await this.d.kyc.createApplicant({
        externalUserId: businessUser.id,
        levelName,
        email: businessUser.email,
        phone: businessUser.phone,
        firstName: businessUser.business.legalName,
        lastName: businessUser.business.nit,
        country: 'CO',
        applicantType,
      });
      businessUser.business.sumsubApplicantId = appRes.applicantId;
      businessUser.updatedAt = this.d.clock.now();
      await this.d.repos.users.update(businessUser);
    } else if (applicantType === 'individual' && businessUser.kycStatus !== 'approved' && this.d.kyc.repairPlaceholderFixedInfo) {
      await this.d.kyc
        .repairPlaceholderFixedInfo({
          applicantId: businessUser.business.sumsubApplicantId,
          externalUserId: businessUser.id,
          email: businessUser.email,
          extraPlaceholders: [businessUser.business.legalName, businessUser.business.nit],
        })
        .catch(() => false);
    }
    const { token } = await this.d.kyc.createSdkAccessToken({
      externalUserId: businessUser.id,
      levelName,
      ttlInSecs: this.d.config.SUMSUB_TOKEN_TTL_SECONDS,
    });
    return { token, levelName, applicantId: businessUser.business.sumsubApplicantId ?? null };
  }

  /** Guarda el cuestionario de Origen de Fondos para Empresas Colombianas. */
  async submitBusinessQuestionnaire(
    businessUser: User,
    input: {
      occupationOrActivity: string;
      monthlyIncomeOrRevenueRange: string;
      sourceOfFunds: string;
      operationsDescription?: string;
      isPep: boolean;
      isUsPerson: boolean;
      usPersonNumber?: string;
      sameTitularConfirmed: boolean;
      beneficialOwners?: Array<{
        fullName: string;
        taxIdNumber: string;
        birthDate: string;
        ownershipPercent: number;
        role: string;
        isPep: boolean;
        isUsPerson: boolean;
      }>;
    },
  ): Promise<{ ok: true; submittedAt: string }> {
    this.requireBusiness(businessUser);
    const now = this.d.clock.now();
    businessUser.business.questionnaire = {
      occupationOrActivity: input.occupationOrActivity.trim(),
      monthlyIncomeOrRevenueRange: input.monthlyIncomeOrRevenueRange.trim(),
      sourceOfFunds: input.sourceOfFunds.trim(),
      operationsDescription: input.operationsDescription?.trim() ?? null,
      isPep: input.isPep,
      isUsPerson: input.isUsPerson,
      usPersonNumber: input.usPersonNumber?.trim() ?? null,
      sameTitularConfirmed: input.sameTitularConfirmed,
      beneficialOwners: input.beneficialOwners,
      submittedAt: now,
    };
    businessUser.updatedAt = now;
    await this.d.repos.users.update(businessUser);
    await this.recordUserAudit(
      businessUser,
      'business.questionnaire_submitted',
      'user',
      businessUser.id,
      'Cuestionario de origen de fondos de empresa colombiana guardado',
      null,
      { isPep: input.isPep, isUsPerson: input.isUsPerson },
    );
    return { ok: true, submittedAt: now.toISOString() };
  }

  async getCollectorMe(user: User): Promise<CollectorMeView> {
    this.requireCollector(user);
    await this.activeCollectorProvider().catch(() => undefined);
    await this.syncIdentityFromSumsub(user);
    // Con Ia2Pay activo el KYC lo aprueba Sumsub (sin depender de la sub-cuenta Foxbit).
    if (this.usesIa2PayCollection(user.collector) && user.collector.sumsubStatus === 'approved') {
      let changed = false;
      if (user.kycStatus !== 'approved') {
        user.kycStatus = 'approved';
        user.tier = 'full';
        changed = true;
      }
      if (user.collector.foxbitVerificationUrl) {
        user.collector.foxbitVerificationUrl = null;
        changed = true;
      }
      if (changed) {
        user.updatedAt = this.d.clock.now();
        await this.d.repos.users.update(user);
      }
    }
    // Sincronizar estado KYC desde Foxbit solo cuando Foxbit está activo y el usuario aún no está aprobado.
    if (
      !this.usesIa2PayCollection(user.collector) &&
      !(this.d.foxbit.isMock && this.d.config.NODE_ENV === 'production') &&
      user.kycStatus !== 'approved' &&
      user.collector.foxbitSubMemberSn
    ) {
      try {
        const remote = await this.d.foxbit.getSubMember(user.collector.foxbitSubMemberSn);
        if (remote) {
          const mapped = mapFoxbitKycLevelToStatus(remote.kycLevel);
          if (mapped !== user.kycStatus || remote.kycLevel !== user.collector.foxbitKycLevel) {
            user.kycStatus = mapped;
            user.collector.foxbitKycLevel = remote.kycLevel;
            if (mapped === 'approved') user.tier = 'full';
            user.updatedAt = this.d.clock.now();
            await this.d.repos.users.update(user);
          }
        }
      } catch (err) {
        this.d.logger.warn({ userId: user.id, err }, 'foxbit kyc sync failed on getCollectorMe');
      }
    }
    return this.presentCollectorMe(user);
  }

  async refreshKycUrl(user: User): Promise<CollectorMeView> {
    this.requireCollector(user);
    await this.activeCollectorProvider().catch(() => undefined);
    if (this.usesIa2PayCollection(user.collector) || (this.d.foxbit.isMock && this.d.config.NODE_ENV === 'production')) {
      return this.getCollectorMe(user);
    }
    const sn = user.collector.foxbitSubMemberSn;
    if (!sn) {
      throw new AppError('VALIDATION_ERROR', 'Este recaudador no tiene un sub-member de Foxbit asociado');
    }
    const remote = await this.d.foxbit.getSubMember(sn);
    if (remote) {
      user.collector.foxbitKycLevel = remote.kycLevel;
      user.kycStatus = mapFoxbitKycLevelToStatus(remote.kycLevel);
      if (user.kycStatus === 'approved') user.tier = 'full';
    }
    if (user.kycStatus !== 'approved') {
      const ver = await this.d.foxbit.getVerificationUrl(sn);
      user.collector.foxbitVerificationUrl = ver.url;
    }
    user.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(user);
    return this.presentCollectorMe(user);
  }

  async updateLanguage(user: User, language: CollectorLanguage): Promise<CollectorMeView> {
    this.requireCollector(user);
    user.collector.language = language;
    user.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(user);
    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(user);
  }

  /** Valida el Código de Empresa y devuelve el nombre para confirmación del recaudador. */
  async lookupCompanyByCode(rawCode: string): Promise<{ companyId: string; legalName: string; city: string | null; companyCode: string }> {
    const code = normalizeCompanyCode(rawCode);
    if (code.length < 4) {
      throw new AppError('VALIDATION_ERROR', 'Código de empresa inválido');
    }
    const users = await this.d.repos.users.listAll();
    const company = users.find(
      (u) => u.business && u.business.companyCode && normalizeCompanyCode(u.business.companyCode) === code,
    );
    if (!company?.business) {
      throw new AppError('NOT_FOUND', 'No encontramos ninguna empresa con ese código');
    }
    if (company.business.status === 'blocked' || company.business.status === 'suspended' || company.business.status === 'rejected') {
      throw new AppError('FORBIDDEN', 'Esta empresa no se encuentra activa para vincular recaudadores');
    }
    return {
      companyId: company.id,
      legalName: company.business.legalName,
      city: company.business.city ?? null,
      companyCode: company.business.companyCode!,
    };
  }

  /**
   * Vincula al recaudador a UNA SOLA empresa (regla estricta 1:1).
   * Queda en estado `pending_approval` hasta que la empresa lo apruebe.
   */
  async linkToCompany(user: User, rawCode: string): Promise<CollectorMeView> {
    this.requireCollector(user);
    const c = user.collector;
    if (c.linkStatus === 'blocked') {
      throw new AppError('FORBIDDEN', 'Tu cuenta de recaudador está bloqueada. Contacta a tu empresa o soporte.');
    }
    if (c.companyId && (c.linkStatus === 'approved' || c.linkStatus === 'pending_approval')) {
      throw new AppError(
        'CONFLICT',
        `Ya estás vinculado a ${c.companyName ?? 'una empresa'}. Un recaudador solo puede operar con una empresa a la vez.`,
      );
    }

    const company = await this.lookupCompanyByCode(rawCode);
    const now = this.d.clock.now();
    c.companyId = company.companyId;
    c.companyName = company.legalName;
    c.linkStatus = 'pending_approval';
    c.linkedAt = now;
    c.blockedAt = null;
    c.blockedBy = null;
    c.blockReason = null;
    user.updatedAt = now;
    await this.d.repos.users.update(user);

    await this.recordUserAudit(
      user,
      'collector.company_link_requested',
      'user',
      company.companyId,
      `Solicitud de vinculación con código ${company.companyCode}`,
      null,
      { collectorId: user.id, companyId: company.companyId, companyName: company.legalName },
    );

    // Aviso push a la Empresa: hay un recaudador esperando aprobación (best-effort).
    void this.push
      .notifyUser(
        company.companyId,
        'Nueva solicitud de recaudador',
        `${user.firstName} ${user.lastName} quiere vincularse a tu empresa. Revisa su identidad y apruébalo.`,
        'collector.link_requested',
        `collector-link-${user.id}`,
        { collectorId: user.id },
      )
      .catch((err) => this.d.logger.warn({ err, collectorId: user.id }, 'push link request failed'));

    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(user);
  }

  // ───────────────────────── Gestión desde Empresa ─────────────────────────

  async getOrCreateCompanyCode(businessUser: User): Promise<{ companyCode: string; updatedAt: string }> {
    this.requireBusiness(businessUser);
    if (!businessUser.business.companyCode) {
      return this.regenerateCompanyCode(businessUser);
    }
    return {
      companyCode: businessUser.business.companyCode,
      updatedAt: (businessUser.business.companyCodeUpdatedAt ?? businessUser.updatedAt).toISOString(),
    };
  }

  async regenerateCompanyCode(businessUser: User): Promise<{ companyCode: string; updatedAt: string }> {
    this.requireBusiness(businessUser);
    const users = await this.d.repos.users.listAll();
    const used = new Set(
      users
        .map((u) => u.business?.companyCode)
        .filter((c): c is string => Boolean(c))
        .map(normalizeCompanyCode),
    );
    let code = generateCompanyCode();
    while (used.has(code)) {
      code = generateCompanyCode();
    }
    const prev = businessUser.business.companyCode ?? null;
    const now = this.d.clock.now();
    businessUser.business.companyCode = code;
    businessUser.business.companyCodeUpdatedAt = now;
    businessUser.updatedAt = now;
    await this.d.repos.users.update(businessUser);

    await this.recordUserAudit(
      businessUser,
      'business.company_code_regenerated',
      'user',
      businessUser.id,
      'Regeneración de código de empresa',
      { companyCode: prev },
      { companyCode: code },
    );

    return { companyCode: code, updatedAt: now.toISOString() };
  }

  async listCompanyCollectors(businessUser: User): Promise<CollectorMeView[]> {
    this.requireBusiness(businessUser);
    await this.activeCollectorProvider().catch(() => undefined);
    const users = await this.d.repos.users.listAll();
    return users
      .filter((u) => u.accountType === 'collector' && u.collector?.companyId === businessUser.id)
      .map((u) => this.presentCollectorMe(u));
  }

  /**
   * Descarga (con caché de 15 min) la foto de prueba de vida / selfie de Sumsub
   * de un recaudador vinculado a la empresa.
   */
  async getCollectorSelfiePhoto(
    businessUser: User,
    collectorUserId: string,
  ): Promise<{ buffer: Buffer; contentType: string } | null> {
    this.requireBusiness(businessUser);
    const collectorUser = await this.d.repos.users.byId(collectorUserId);
    if (!collectorUser || collectorUser.accountType !== 'collector' || !collectorUser.collector) {
      throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    }
    if (collectorUser.collector.companyId !== businessUser.id) {
      throw new AppError('FORBIDDEN', 'Este recaudador no pertenece a tu empresa');
    }

    const nowMs = Date.now();
    const cached = this.photoCache.get(collectorUser.id);
    if (cached && cached.expiresAt > nowMs) {
      return cached.photo;
    }

    if (!this.d.kyc.getApplicantSelfiePhoto) {
      return null;
    }

    const photo = await this.d.kyc
      .getApplicantSelfiePhoto({
        applicantId: collectorUser.collector.sumsubApplicantId ?? null,
        externalUserId: collectorUser.id,
      })
      .catch(() => null);

    this.photoCache.set(collectorUser.id, {
      photo,
      expiresAt: nowMs + (photo ? 15 * 60_000 : 2 * 60_000),
    });
    return photo;
  }

  async approveCollector(
    businessUser: User,
    collectorUserId: string,
    limits?: { limitPerCollectionMinor?: number | null; limitDailyMinor?: number | null },
  ): Promise<CollectorMeView> {
    this.requireBusiness(businessUser);
    const collectorUser = await this.d.repos.users.byId(collectorUserId);
    if (!collectorUser || collectorUser.accountType !== 'collector' || !collectorUser.collector) {
      throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    }
    if (collectorUser.collector.companyId !== businessUser.id) {
      throw new AppError('FORBIDDEN', 'Este recaudador no pertenece a tu empresa');
    }

    const now = this.d.clock.now();
    const before = {
      linkStatus: collectorUser.collector.linkStatus,
      limitPerCollectionMinor: collectorUser.collector.limitPerCollectionMinor,
      limitDailyMinor: collectorUser.collector.limitDailyMinor,
    };
    collectorUser.collector.linkStatus = 'approved';
    collectorUser.collector.approvedAt = now;
    collectorUser.collector.approvedBy = businessUser.id;
    collectorUser.collector.blockedAt = null;
    collectorUser.collector.blockedBy = null;
    collectorUser.collector.blockReason = null;
    if (limits?.limitPerCollectionMinor !== undefined) {
      collectorUser.collector.limitPerCollectionMinor =
        limits.limitPerCollectionMinor == null ? null : BigInt(limits.limitPerCollectionMinor);
    }
    if (limits?.limitDailyMinor !== undefined) {
      collectorUser.collector.limitDailyMinor = limits.limitDailyMinor == null ? null : BigInt(limits.limitDailyMinor);
    }
    collectorUser.updatedAt = now;
    await this.d.repos.users.update(collectorUser);

    await this.recordUserAudit(
      businessUser,
      'collector.approved',
      'user',
      collectorUser.id,
      'Empresa aprobó recaudador',
      before,
      {
        linkStatus: 'approved',
        limitPerCollectionMinor: collectorUser.collector.limitPerCollectionMinor,
        limitDailyMinor: collectorUser.collector.limitDailyMinor,
      },
    );

    const ptApproved = collectorUser.collector.language === 'pt';
    void this.push
      .notifyUser(
        collectorUser.id,
        ptApproved ? 'Você foi aprovado!' : '¡Fuiste aprobado!',
        ptApproved
          ? `${businessUser.business?.legalName ?? 'A empresa'} aprovou você. Já pode gerar cobranças.`
          : `${businessUser.business?.legalName ?? 'La empresa'} te aprobó. Ya puedes generar cobros.`,
        'collector.approved',
        `collector-approved-${collectorUser.id}`,
      )
      .catch((err) => this.d.logger.warn({ err, collectorId: collectorUser.id }, 'push approve failed'));

    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(collectorUser);
  }

  async blockCollector(businessUser: User, collectorUserId: string, reason?: string): Promise<CollectorMeView> {
    this.requireBusiness(businessUser);
    const collectorUser = await this.d.repos.users.byId(collectorUserId);
    if (!collectorUser || collectorUser.accountType !== 'collector' || !collectorUser.collector) {
      throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    }
    if (collectorUser.collector.companyId !== businessUser.id) {
      throw new AppError('FORBIDDEN', 'Este recaudador no pertenece a tu empresa');
    }

    const now = this.d.clock.now();
    const prevStatus = collectorUser.collector.linkStatus;
    collectorUser.collector.linkStatus = 'blocked';
    collectorUser.collector.blockedAt = now;
    collectorUser.collector.blockedBy = businessUser.id;
    collectorUser.collector.blockReason = reason?.trim() || 'Bloqueado por la empresa';
    collectorUser.updatedAt = now;
    await this.d.repos.users.update(collectorUser);

    await this.recordUserAudit(
      businessUser,
      'collector.blocked',
      'user',
      collectorUser.id,
      collectorUser.collector.blockReason,
      { linkStatus: prevStatus },
      { linkStatus: 'blocked', blockReason: collectorUser.collector.blockReason },
    );

    const ptBlocked = collectorUser.collector.language === 'pt';
    void this.push
      .notifyUser(
        collectorUser.id,
        ptBlocked ? 'Acesso bloqueado' : 'Acceso bloqueado',
        collectorUser.collector.blockReason ??
          (ptBlocked ? 'A empresa bloqueou seu acesso.' : 'La empresa bloqueó tu acceso.'),
        'collector.blocked',
        `collector-blocked-${collectorUser.id}`,
      )
      .catch((err) => this.d.logger.warn({ err, collectorId: collectorUser.id }, 'push block failed'));

    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(collectorUser);
  }

  // ───────────── Back-office (portal admin · Recaudadores) ─────────────

  /** Lista todos los recaudadores de la plataforma con su empresa, estado y totales cobrados. */
  async adminListCollectors() {
    await this.activeCollectorProvider().catch(() => undefined);
    const users = (await this.d.repos.users.listAll()).filter((u) => u.accountType === 'collector' && u.collector);
    const totals = new Map<string, { paidCount: number; paidCopMinor: bigint; pendingCount: number; lastAt: Date | null }>();
    for (const col of this.collections.values()) {
      const t = totals.get(col.collectorUserId) ?? { paidCount: 0, paidCopMinor: 0n, pendingCount: 0, lastAt: null };
      if (col.status === 'paid') {
        t.paidCount += 1;
        t.paidCopMinor += col.copAmountMinor;
      }
      if (col.status === 'pending' || col.status === 'pending_settlement') t.pendingCount += 1;
      if (!t.lastAt || col.createdAt > t.lastAt) t.lastAt = col.createdAt;
      totals.set(col.collectorUserId, t);
    }
    users.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return users.map((u) => {
      const me = this.presentCollectorMe(u);
      const t = totals.get(u.id);
      return {
        userId: u.id,
        name: `${u.firstName} ${u.lastName}`.trim(),
        email: u.email,
        phone: u.phone,
        entityType: me.entityType,
        country: me.country,
        kycStatus: me.kycStatus,
        linkStatus: me.linkStatus,
        blockReason: me.blockReason,
        companyId: me.companyId,
        companyName: me.companyName,
        canCollect: me.permissions.canCollect,
        limitPerCollectionMinor: me.limitPerCollectionMinor,
        limitDailyMinor: me.limitDailyMinor,
        createdAt: me.createdAt,
        approvedAt: me.approvedAt,
        blockedAt: me.blockedAt,
        paidCount: t?.paidCount ?? 0,
        paidCopMinor: Number(t?.paidCopMinor ?? 0n),
        pendingCount: t?.pendingCount ?? 0,
        lastCollectionAt: t?.lastAt ? t.lastAt.toISOString() : null,
      };
    });
  }

  /** Ficha completa de un recaudador para el back-office: perfil, KYC, empresa, límites, cobros, dispositivos y auditoría. */
  async adminGetCollector(collectorUserId: string) {
    await this.activeCollectorProvider().catch(() => undefined);
    const u = await this.d.repos.users.byId(collectorUserId);
    if (!u || u.accountType !== 'collector' || !u.collector) throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    const me = this.presentCollectorMe(u);
    const summary = (await this.adminListCollectors()).find((c) => c.userId === u.id)!;

    const mine = [...this.collections.values()].filter((c) => c.collectorUserId === u.id);
    const byStatus: Record<string, { count: number; copMinor: number }> = {};
    for (const c of mine) {
      const k = (byStatus[c.status] ??= { count: 0, copMinor: 0 });
      k.count += 1;
      k.copMinor += Number(c.copAmountMinor);
    }
    mine.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    const devices = (await this.d.repos.devices.listByUser(u.id)).map((dev) => ({
      id: dev.id,
      name: dev.name,
      createdAt: dev.createdAt.toISOString(),
      lastUsedAt: dev.lastUsedAt ? dev.lastUsedAt.toISOString() : null,
      revokedAt: dev.revokedAt ? dev.revokedAt.toISOString() : null,
      pushRegistered: Boolean(dev.pushToken),
      pushEnvironment: dev.pushEnvironment ?? null,
    }));

    const audit = (await this.d.repos.audit.list())
      .filter((e) => e.targetId === u.id)
      .slice(0, 40)
      .map((e) => ({
        at: e.at.toISOString(),
        action: e.action,
        actor: e.actor.email,
        reason: e.reason,
      }));

    return {
      ...summary,
      profile: {
        firstName: u.firstName,
        lastName: u.lastName,
        language: me.language,
        emailVerified: me.emailVerified,
        birthDate: me.birthDate,
        taxIdMasked: me.taxIdMasked,
        needsTaxId: me.needsTaxId,
        addressLine: me.addressLine,
        companyLegalName: me.companyLegalName,
        companyTradeName: me.companyTradeName,
        occupation: me.occupation,
        sourceOfFunds: me.sourceOfFunds,
        monthlyIncomeRange: me.monthlyIncomeRange,
        isPep: me.isPep,
        isUsPerson: me.isUsPerson,
        beneficialOwnersCount: me.beneficialOwnersCount,
        questionnaireCompleted: me.questionnaireCompleted,
      },
      kyc: {
        status: me.kycStatus,
        sumsubStatus: me.sumsubStatus,
        identityStarted: me.identityStarted,
        foxbitSubMemberSn: me.foxbitSubMemberSn,
        foxbitKycLevel: me.foxbitKycLevel,
        foxbitSyncedAt: me.foxbitSyncedAt,
        foxbitEnvironment: me.foxbitEnvironment,
      },
      linkedAt: me.linkedAt,
      collectionProvider: me.providers,
      totals: byStatus,
      collections: mine.slice(0, 50).map((c) => this.presentCollection(c)),
      devices,
      audit,
    };
  }

  /** Últimos cobros de todos los recaudadores (más recientes primero). */
  adminListCollections(limit = 200, status?: string) {
    const rows = [...this.collections.values()]
      .filter((c) => !status || c.status === status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, Math.min(Math.max(limit, 1), 500));
    return rows.map((c) => this.presentCollection(c));
  }

  /** Bloquea / desbloquea (re-aprueba) un recaudador desde el portal admin, con motivo y auditoría. */
  async adminSetCollectorBlocked(ctx: AdminContext, collectorUserId: string, blocked: boolean, reason: string) {
    const u = await this.d.repos.users.byId(collectorUserId);
    if (!u || u.accountType !== 'collector' || !u.collector) throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    const now = this.d.clock.now();
    const prev = u.collector.linkStatus;
    if (blocked) {
      u.collector.linkStatus = 'blocked';
      u.collector.blockedAt = now;
      u.collector.blockedBy = ctx.admin.id;
      u.collector.blockReason = reason;
    } else {
      if (prev !== 'blocked') throw new AppError('CONFLICT', 'El recaudador no está bloqueado.');
      u.collector.linkStatus = u.collector.companyId ? 'approved' : 'unlinked';
      u.collector.blockedAt = null;
      u.collector.blockedBy = null;
      u.collector.blockReason = null;
    }
    u.updatedAt = now;
    await this.d.repos.users.update(u);
    await this.audit.record(ctx, {
      action: blocked ? 'collector.admin_block' : 'collector.admin_unblock',
      targetType: 'customer',
      targetId: u.id,
      reason,
      before: { linkStatus: prev },
      after: { linkStatus: u.collector.linkStatus },
    });
    const pt = u.collector.language === 'pt';
    void this.push
      .notifyUser(
        u.id,
        blocked ? (pt ? 'Acesso bloqueado' : 'Acceso bloqueado') : pt ? 'Acesso restabelecido' : 'Acceso restablecido',
        blocked
          ? reason
          : pt
            ? 'Seu acesso foi restabelecido. Já pode gerar cobranças.'
            : 'Tu acceso fue restablecido. Ya puedes generar cobros.',
        blocked ? 'collector.blocked' : 'collector.approved',
        `collector-admin-${u.id}`,
      )
      .catch((err) => this.d.logger.warn({ err, collectorId: u.id }, 'push admin collector status failed'));
    return (await this.adminListCollectors()).find((c) => c.userId === u.id)!;
  }

  async updateCollectorLimits(
    businessUser: User,
    collectorUserId: string,
    limits: { limitPerCollectionMinor?: number | null; limitDailyMinor?: number | null },
  ): Promise<CollectorMeView> {
    this.requireBusiness(businessUser);
    const collectorUser = await this.d.repos.users.byId(collectorUserId);
    if (!collectorUser || collectorUser.accountType !== 'collector' || !collectorUser.collector) {
      throw new AppError('NOT_FOUND', 'Recaudador no encontrado');
    }
    if (collectorUser.collector.companyId !== businessUser.id) {
      throw new AppError('FORBIDDEN', 'Este recaudador no pertenece a tu empresa');
    }

    const before = {
      limitPerCollectionMinor: collectorUser.collector.limitPerCollectionMinor,
      limitDailyMinor: collectorUser.collector.limitDailyMinor,
    };
    if (limits.limitPerCollectionMinor !== undefined) {
      collectorUser.collector.limitPerCollectionMinor =
        limits.limitPerCollectionMinor == null ? null : BigInt(limits.limitPerCollectionMinor);
    }
    if (limits.limitDailyMinor !== undefined) {
      collectorUser.collector.limitDailyMinor = limits.limitDailyMinor == null ? null : BigInt(limits.limitDailyMinor);
    }
    collectorUser.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(collectorUser);

    await this.recordUserAudit(
      businessUser,
      'collector.limits_updated',
      'user',
      collectorUser.id,
      'Actualización de límites de recaudador',
      before,
      {
        limitPerCollectionMinor: collectorUser.collector.limitPerCollectionMinor,
        limitDailyMinor: collectorUser.collector.limitDailyMinor,
      },
    );

    await this.activeCollectorProvider().catch(() => undefined);
    return this.presentCollectorMe(collectorUser);
  }

  // ───────────────────────── Webhook de Foxbit (X-FB-SIGNATURE) ─────────────────────────

  // ───────────────────────── Fase 2: Cobros PIX + Barrido Automático + Swap COP ─────────────────────────

  private async quoteBrlToCop(amountBrlMinor: bigint) {
    const fx = (await getFxSettings(this.d)).value;
    const mid = await this.d.brl.getMidRate('BRL', 'COP');
    const manualRate =
      fx.businessManualBrlToCopRate && fx.businessManualBrlToCopRate > 0
        ? fx.businessManualBrlToCopRate
        : fx.manualBrlToCopRate && fx.manualBrlToCopRate > 0
          ? fx.manualBrlToCopRate
          : null;
    const spreadBps = fx.businessSpreadBps ?? fx.spreadBps;
    const rateScaled = manualRate ? parseRate(manualRate.toFixed(6)) : applySpread(mid.rateScaled, spreadBps);
    const copMinor = convertMinor(amountBrlMinor, 0n, rateScaled);
    return {
      copMinor,
      rateScaled,
      appliedRate: rateToNumber(rateScaled),
    };
  }

  private isSameUtcDay(a: Date, b: Date): boolean {
    return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();
  }

  private presentCollection(
    c: CollectorCollection,
    opts: { hideCompanyFx?: boolean } = {},
  ): CollectorCollectionView {
    const now = this.d.clock.now();
    const remainingSeconds =
      c.status === 'pending' ? Math.max(0, Math.floor((c.expiresAt.getTime() - now.getTime()) / 1000)) : 0;
    const hideFx = opts.hideCompanyFx === true;
    return {
      id: c.id,
      collectorUserId: c.collectorUserId,
      collectorName: c.collectorName,
      companyId: c.companyId,
      companyName: c.companyName,
      country: c.country,
      originalCurrency: c.originalCurrency,
      originalAmountMinor: toSafeNumber(c.originalAmountMinor),
      appliedRate: hideFx ? 0 : c.appliedRate,
      copAmountMinor: hideFx ? 0 : toSafeNumber(c.copAmountMinor),
      feeMinor: hideFx ? 0 : toSafeNumber(c.feeMinor),
      status: c.status,
      provider: c.provider,
      providerRequestId: c.providerRequestId,
      qrCode: c.status === 'pending' ? c.qrCode : null,
      copyPaste: c.status === 'pending' ? c.copyPaste : null,
      expiresAt: c.expiresAt.toISOString(),
      remainingSeconds,
      paidAt: c.paidAt ? c.paidAt.toISOString() : null,
      depositSn: c.depositSn,
      endToEndId: c.endToEndId,
      payerName: c.payerName ?? null,
      payerDocument: c.payerDocument ?? null,
      payerBankIspb: c.payerBankIspb ?? null,
      transactionHash: c.transactionHash ?? null,
      payers: c.payers ?? [],
      sweepTransferId: c.sweepTransferId,
      companyTransactionId: c.companyTransactionId,
      rejectionReason: c.rejectionReason,
      failedLeg: c.failedLeg,
      failureReason: c.failureReason,
      legs: c.legs.map((l) => ({
        leg: l.leg,
        provider: l.provider,
        providerReference: l.providerReference,
        status: l.status,
        failureReason: l.failureReason ?? null,
        updatedAt: l.updatedAt.toISOString(),
      })),
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
    };
  }

  private upsertLeg(col: CollectorCollection, leg: OperationLegTrace): void {
    const idx = col.legs.findIndex((l) => l.leg === leg.leg);
    if (idx >= 0) col.legs[idx] = leg;
    else col.legs.push(leg);
  }

  /**
   * Genera un cobro PIX por monto fijo (1 hora) vía Foxbit `deposit_requests` o Ia2Pay para un Recaudador.
   * Exige KYC aprobado + cuenta no congelada + empresa vinculada activa y no congelada + límites configurados.
   */
  async createPixCollection(
    user: User,
    input: { amountBrlMinor: number; idempotencyKey?: string },
  ): Promise<CollectorCollectionView> {
    this.requireCollector(user);
    await assertNotFrozen(this.d, user.id);
    const c = user.collector;

    if (c.country !== 'BR') {
      throw new AppError('VALIDATION_ERROR', 'PIX solo está disponible para recaudadores en Brasil');
    }
    // Proveedor PIX activo (cambiable en caliente desde el portal admin). Lanza error de mantenimiento si está pausado.
    const provider = await resolvePixProvider(this.d, 'collector');
    this.collectorProviderCache = { provider, at: Date.now() };
    if (provider === 'ia2pay') {
      if (user.kycStatus !== 'approved' && c.sumsubStatus !== 'approved') {
        throw new AppError('FORBIDDEN', 'Debes completar y aprobar tu verificación de identidad antes de generar cobros');
      }
    } else if (user.kycStatus !== 'approved') {
      throw new AppError('FORBIDDEN', 'Debes completar y aprobar tu verificación KYC en Foxbit antes de generar cobros');
    }
    if (!c.companyId || c.linkStatus !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa debe aprobar tu vinculación antes de generar cobros PIX');
    }
    const companyUser = await this.d.repos.users.byId(c.companyId);
    if (!companyUser?.business || companyUser.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'La empresa vinculada no se encuentra activa para recibir cobros');
    }
    await assertNotFrozen(this.d, companyUser.id);
    if (provider === 'foxbit' && !c.foxbitSubMemberSn) {
      throw new AppError('VALIDATION_ERROR', 'No encontramos tu sub-cuenta de Foxbit');
    }
    if (provider === 'ia2pay' && !this.d.ia2pay) {
      throw new AppError('PROVIDER_ERROR', 'El servicio PIX (Ia2Pay) no está configurado.', { provider: 'ia2pay' });
    }

    const amountBrlMinor = BigInt(input.amountBrlMinor);
    const minBrlMinor = provider === 'ia2pay' ? 500n : 100n;
    if (amountBrlMinor < minBrlMinor) {
      throw new AppError('VALIDATION_ERROR', provider === 'ia2pay' ? 'El monto mínimo de cobro PIX es R$ 5,00' : 'El monto mínimo de cobro PIX es R$ 1,00');
    }

    return this.mutex.run(user.id, async () => {
      const now = this.d.clock.now();
      const idemKey = input.idempotencyKey?.trim() || `pix_${user.id}_${now.getTime()}_${randomBytes(4).toString('hex')}`;
      const compositeIdem = `${user.id}:${idemKey}`;
      const existingId = this.collectionByIdempotency.get(compositeIdem);
      if (existingId) {
        const existing = this.collections.get(existingId);
        if (existing) return this.presentCollection(existing, { hideCompanyFx: true });
      }

      // Validar límites configurados por la empresa (por cobro y diario).
      if (c.limitPerCollectionMinor != null && amountBrlMinor > c.limitPerCollectionMinor) {
        throw new AppError('LIMIT_EXCEEDED', 'El monto supera el límite máximo por cobro configurado por tu empresa', {
          limitPerCollectionMinor: Number(c.limitPerCollectionMinor),
        });
      }
      if (c.limitDailyMinor != null) {
        let todayUsed = 0n;
        let expiredAny = false;
        for (const col of this.collections.values()) {
          if (col.collectorUserId !== user.id) continue;
          if (!this.isSameUtcDay(col.createdAt, now)) continue;
          if (
            col.status === 'pending' &&
            (col.provider === 'ia2pay'
              ? now.getTime() > col.expiresAt.getTime() + 10 * 60_000
              : now >= col.expiresAt)
          ) {
            col.status = 'expired';
            col.updatedAt = now;
            expiredAny = true;
            continue;
          }
          if (col.status === 'paid' || col.status === 'pending_settlement' || col.status === 'pending') {
            todayUsed += col.originalAmountMinor;
          }
        }
        if (expiredAny) await this.persistState();
        if (todayUsed + amountBrlMinor > c.limitDailyMinor) {
          throw new AppError('LIMIT_EXCEEDED', 'Superaste el límite diario de cobros configurado por tu empresa', {
            limitDailyMinor: Number(c.limitDailyMinor),
            todayUsedMinor: Number(todayUsed),
          });
        }
      }

      const amountBrlStr = (Number(amountBrlMinor) / 100).toFixed(2);
      // Solicitud PIX en el proveedor activo, normalizada a la misma forma para ambos.
      let foxbitReq: { id: string; qrCode: string | null; copyPaste: string | null; expiresAt: string | Date | null };
      if (provider === 'ia2pay') {
        const order = await this.d.ia2pay!.createReceivePixOrder({
          idempotencyKey: `col_${user.id}_${idemKey}`.slice(0, 120),
          fiatAmountBrl: Number(amountBrlMinor) / 100,
          coin: 'USDT',
        });
        foxbitReq = { id: order.orderId, qrCode: order.pixCode, copyPaste: order.pixCode, expiresAt: null };
      } else {
        const fb = await this.d.foxbit.createPixDepositRequest({
          subMemberSn: c.foxbitSubMemberSn!,
          amountBrl: amountBrlStr,
          idempotencyKey: idemKey,
        });
        foxbitReq = { id: fb.id, qrCode: fb.qrCode ?? null, copyPaste: fb.copyPaste ?? null, expiresAt: fb.expiresAt ?? null };
      }

      const quote = await this.quoteBrlToCop(amountBrlMinor);
      const parsedExpiresAt = foxbitReq.expiresAt ? new Date(foxbitReq.expiresAt) : null;
      const expiresAt =
        parsedExpiresAt && !Number.isNaN(parsedExpiresAt.getTime())
          ? parsedExpiresAt
          : new Date(now.getTime() + 60 * 60 * 1000);
      const id = newId('col', now);
      const collectorName = `${user.firstName} ${user.lastName}`.trim() || user.email;

      const collection: CollectorCollection = {
        id,
        idempotencyKey: idemKey,
        collectorUserId: user.id,
        collectorName,
        companyId: c.companyId!,
        companyName: c.companyName ?? 'Empresa',
        country: 'BR',
        originalCurrency: 'BRL',
        originalAmountMinor: amountBrlMinor,
        appliedRate: quote.appliedRate,
        appliedRateScaled: quote.rateScaled,
        copAmountMinor: quote.copMinor,
        feeMinor: 0n,
        status: 'pending',
        provider,
        providerRequestId: foxbitReq.id,
        qrCode: foxbitReq.qrCode ?? foxbitReq.copyPaste ?? '',
        copyPaste: foxbitReq.copyPaste ?? foxbitReq.qrCode ?? '',
        expiresAt,
        paidAt: null,
        depositSn: null,
        endToEndId: null,
        sweepTransferId: null,
        companyTransactionId: null,
        rejectionReason: null,
        failedLeg: null,
        failureReason: null,
        legs: [
          { leg: 'collection', provider, providerReference: foxbitReq.id, status: 'pending', updatedAt: now },
          { leg: 'internal_sweep', provider, providerReference: null, status: 'pending', updatedAt: now },
          { leg: 'swap', provider, providerReference: null, status: 'pending', updatedAt: now },
          {
            leg: 'cop_dispersion',
            provider: this.d.copDispersor.providerId,
            providerReference: null,
            status: 'pending',
            updatedAt: now,
          },
        ],
        createdAt: now,
        updatedAt: now,
      };

      this.collections.set(id, collection);
      this.collectionByIdempotency.set(compositeIdem, id);
      this.collectionByProviderReq.set(foxbitReq.id, id);
      await this.persistState();

      await this.recordUserAudit(
        user,
        'collector.collection_created',
        'collector_collection',
        id,
        `Cobro PIX BRL ${amountBrlStr} para ${collection.companyName}`,
        null,
        {
          providerRequestId: foxbitReq.id,
          provider,
          originalAmountMinor: Number(amountBrlMinor),
          estimatedCopMinor: Number(quote.copMinor),
          appliedRate: quote.appliedRate,
        },
      );

      return this.presentCollection(collection, { hideCompanyFx: true });
    });
  }

  /**
   * Liquida automáticamente un cobro PIX confirmado:
   * 1) Barre el BRL desde la sub-cuenta del recaudador a la cuenta de la empresa/root (nunca queda saldo al recaudador).
   * 2) Calcula el swap BRL → COP con la tasa configurada.
   * 3) Acredita COP de forma idempotente en la billetera de la Empresa y publica `transaction.created` (Push + Cumplimiento + SSE).
   * Si algún tramo falla, marca `pending_settlement` con motivo sin perder ni duplicar dinero.
   */
  private static buildCollectionDescription(col: CollectorCollection, prov: string): string {
    const parts: string[] = [];
    if (col.payerName) parts.push(`Pagador: ${col.payerName}`);
    if (col.payerDocument) parts.push(`Doc: ${col.payerDocument}`);
    if (col.payerBankIspb) parts.push(`ISPB: ${col.payerBankIspb}`);
    if (col.endToEndId) parts.push(`E2E: ${col.endToEndId}`);
    if (parts.length > 0) return parts.join(' · ');
    return col.endToEndId ? `Ref ${prov === 'ia2pay' ? 'Ia2Pay' : 'Foxbit'}: ${col.endToEndId}` : `Cobro ${col.id}`;
  }

  private async settlePaidCollection(
    col: CollectorCollection,
    paymentInfo: {
      depositSn?: string | null;
      endToEndId?: string | null;
      payerName?: string | null;
      payerDocument?: string | null;
      payerBankIspb?: string | null;
      transactionHash?: string | null;
      payers?: PixPayer[];
    },
  ): Promise<CollectorCollection> {
    return this.mutex.run(`col:${col.id}`, async () => {
      const now = this.d.clock.now();
      let metaChanged = false;
      if (paymentInfo.depositSn && col.depositSn !== paymentInfo.depositSn) { col.depositSn = paymentInfo.depositSn; metaChanged = true; }
      if (paymentInfo.endToEndId && col.endToEndId !== paymentInfo.endToEndId) { col.endToEndId = paymentInfo.endToEndId; metaChanged = true; }
      if (paymentInfo.payerName && col.payerName !== paymentInfo.payerName) { col.payerName = paymentInfo.payerName; metaChanged = true; }
      if (paymentInfo.payerDocument && col.payerDocument !== paymentInfo.payerDocument) { col.payerDocument = paymentInfo.payerDocument; metaChanged = true; }
      if (paymentInfo.payerBankIspb && col.payerBankIspb !== paymentInfo.payerBankIspb) { col.payerBankIspb = paymentInfo.payerBankIspb; metaChanged = true; }
      if (paymentInfo.transactionHash && col.transactionHash !== paymentInfo.transactionHash) { col.transactionHash = paymentInfo.transactionHash; metaChanged = true; }
      if (paymentInfo.payers && paymentInfo.payers.length > 0 && (!col.payers || col.payers.length !== paymentInfo.payers.length)) {
        col.payers = paymentInfo.payers.map((x) => ({ ...x }));
        metaChanged = true;
      }

      if (col.status === 'paid') {
        // Si los datos del pagador / txHash llegaron después de liquidar, solo enriquecemos metadatos (NUNCA reacreditamos).
        let txnUpdated = false;
        if (col.companyTransactionId) {
          const txn = await this.d.repos.transactions.byId(col.companyTransactionId);
          if (txn) {
            const provLabel = col.provider === 'ia2pay' ? 'ia2pay' : 'foxbit';
            const brlText = `R$ ${(Number(col.originalAmountMinor) / 100).toFixed(2)}`;
            const nextSubtitle = col.payerName
              ? `Brasil · PIX ${brlText} · ${col.payerName} · Tasa ${col.appliedRate.toFixed(2)}`
              : `Brasil · PIX ${brlText} · Tasa ${col.appliedRate.toFixed(2)}`;
            const nextDesc = CollectorService.buildCollectionDescription(col, provLabel);
            if (txn.subtitle !== nextSubtitle) { txn.subtitle = nextSubtitle; txnUpdated = true; }
            if (txn.description !== nextDesc) { txn.description = nextDesc; txnUpdated = true; }
            if (col.payerName && txn.payerName !== col.payerName) { txn.payerName = col.payerName; txnUpdated = true; }
            if (col.payerDocument && txn.payerDocument !== col.payerDocument) { txn.payerDocument = col.payerDocument; txnUpdated = true; }
            if (col.payerBankIspb && txn.payerBankIspb !== col.payerBankIspb) { txn.payerBankIspb = col.payerBankIspb; txnUpdated = true; }
            if (col.endToEndId && txn.endToEndId !== col.endToEndId) { txn.endToEndId = col.endToEndId; txnUpdated = true; }
            if (txnUpdated) {
              txn.updatedAt = now;
              await this.d.repos.transactions.update(txn);
            }
          }
        }
        if (metaChanged) {
          col.updatedAt = now;
          await this.persistState();
        }
        return col;
      }
      const prov = col.provider === 'ia2pay' ? 'ia2pay' : 'foxbit';
      this.upsertLeg(col, {
        leg: 'collection',
        provider: prov,
        providerReference: col.depositSn ?? col.endToEndId ?? col.providerRequestId,
        status: 'completed',
        updatedAt: now,
      });

      const collectorUser = await this.d.repos.users.byId(col.collectorUserId);
      const companyUser = await this.d.repos.users.byId(col.companyId);
      const originSn = collectorUser?.collector?.foxbitSubMemberSn;

      // Tramo 2: Barrido interno automático (sub-cuenta recaudador → empresa/root).
      // Con Ia2Pay no hay sub-cuenta: el USDT llega directo a la billetera de Neo, así que el tramo no aplica.
      const sweepLeg = col.legs.find((l) => l.leg === 'internal_sweep');
      if (prov === 'ia2pay') {
        this.upsertLeg(col, {
          leg: 'internal_sweep',
          provider: 'ia2pay',
          providerReference: col.providerRequestId,
          status: 'completed',
          updatedAt: now,
        });
      } else if (sweepLeg?.status !== 'completed') {
        if (!originSn) {
          col.status = 'pending_settlement';
          col.failedLeg = 'internal_sweep';
          col.failureReason = 'Recaudador sin sub_member_sn en Foxbit';
          col.updatedAt = now;
          this.upsertLeg(col, {
            leg: 'internal_sweep',
            provider: 'foxbit',
            providerReference: null,
            status: 'failed',
            failureReason: col.failureReason,
            updatedAt: now,
          });
          await this.persistState();
          return col;
        }

        const amountBrlStr = (Number(col.originalAmountMinor) / 100).toFixed(2);
        try {
          const targetCompanySn = companyUser?.business?.foxbitSubMemberSn;
          const sweep = targetCompanySn
            ? await this.d.foxbit.internalTransferBetweenSubMembers({
                originSubMemberSn: originSn,
                targetSubMemberSn: targetCompanySn,
                currencySymbol: 'BRL',
                amount: amountBrlStr,
              })
            : await this.d.foxbit.internalCashOutToRoot({
                subMemberSn: originSn,
                currencySymbol: 'BRL',
                amount: amountBrlStr,
              });
          col.sweepTransferId = sweep.transferId;
          this.upsertLeg(col, {
            leg: 'internal_sweep',
            provider: 'foxbit',
            providerReference: sweep.transferId,
            status: 'completed',
            updatedAt: now,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Fallo en barrido interno Foxbit';
          col.status = 'pending_settlement';
          col.failedLeg = 'internal_sweep';
          col.failureReason = reason;
          col.updatedAt = now;
          this.upsertLeg(col, {
            leg: 'internal_sweep',
            provider: 'foxbit',
            providerReference: null,
            status: 'failed',
            failureReason: reason,
            updatedAt: now,
          });
          await this.persistState();
          if (collectorUser) {
            await this.recordUserAudit(
              collectorUser,
              'collector.collection_leg_failed',
              'collector_collection',
              col.id,
              reason,
              null,
              { failedLeg: 'internal_sweep', reason },
            );
          }
          return col;
        }
      }

      // Tramo 3: Swap automático BRL → COP
      const quote = await this.quoteBrlToCop(col.originalAmountMinor);
      col.appliedRate = quote.appliedRate;
      col.appliedRateScaled = quote.rateScaled;
      col.copAmountMinor = quote.copMinor;
      this.upsertLeg(col, {
        leg: 'swap',
        provider: prov,
        providerReference: col.sweepTransferId ?? col.depositSn ?? col.id,
        status: 'completed',
        updatedAt: now,
      });

      // Tramo 4: Acreditación automática e idempotente en COP a la cuenta de la Empresa
      const providerRef = `${prov}_col:${col.id}`;
      const txnId = newId('txn', now);
      const fresh = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: providerRef,
        userId: col.companyId,
        transactionId: txnId,
        processedAt: now,
        note: `collector_pix:${col.collectorUserId}`,
      });

      if (fresh) {
        const brlText = `R$ ${(Number(col.originalAmountMinor) / 100).toFixed(2)}`;
        const txn: Transaction = {
          id: txnId,
          userId: col.companyId,
          type: 'deposit',
          direction: 'in',
          currency: 'COP',
          amountMinor: col.copAmountMinor,
          feeMinor: col.feeMinor,
          status: 'completed',
          title: `Recaudo · ${col.collectorName}`,
          subtitle: col.payerName
            ? `Brasil · PIX ${brlText} · ${col.payerName} · Tasa ${col.appliedRate.toFixed(2)}`
            : `Brasil · PIX ${brlText} · Tasa ${col.appliedRate.toFixed(2)}`,
          description: CollectorService.buildCollectionDescription(col, prov),
          conversion: {
            fromCurrency: 'BRL',
            fromAmountMinor: col.originalAmountMinor,
            toCurrency: 'COP',
            toAmountMinor: col.copAmountMinor,
            rateScaled: col.appliedRateScaled,
          },
          beneficiaryId: null,
          quoteId: null,
          providerRef,
          payerName: col.payerName ?? null,
          payerDocument: col.payerDocument ?? null,
          payerBankIspb: col.payerBankIspb ?? null,
          endToEndId: col.endToEndId ?? null,
          flagged: false,
          failureReason: null,
          createdAt: now,
          updatedAt: now,
        };
        await this.d.repos.transactions.create(txn);
        await this.ledger.credit(`${col.companyId}:recaudo`, 'COP', col.copAmountMinor, txn.id, 'fx_clearing');
        col.companyTransactionId = txn.id;

        // Publica evento de dominio: PushNotificationService envía 1 push a la Empresa, ComplianceService evalúa reglas y Admin SSE recibe el evento.
        await this.d.events.publish({ type: 'transaction.created', txn });

        // Notificación Push APNs al Recaudador (best-effort) para que vea el cobro confirmado al instante incluso con la app cerrada.
        const isPt = collectorUser?.collector?.language === 'pt';
        const payerSuffix = col.payerName ? ` de ${col.payerName}` : '';
        void this.push
          .notifyUser(
            col.collectorUserId,
            isPt ? `Pix recebido: ${brlText}!` : `¡PIX recibido: ${brlText}!`,
            isPt
              ? `Sua cobrança Pix de ${brlText}${payerSuffix} foi confirmada e creditada à ${col.companyName}.`
              : `Tu cobro PIX de ${brlText}${payerSuffix} fue confirmado y acreditado a ${col.companyName}.`,
            'collector.collection_paid',
            `col-paid-${col.id}`,
            { collectionId: col.id },
          )
          .catch((err) => {
            this.d.logger.warn({ collectorUserId: col.collectorUserId, colId: col.id, err }, 'push notify collector failed');
          });
      }

      this.upsertLeg(col, {
        leg: 'cop_dispersion',
        provider: this.d.copDispersor.providerId,
        providerReference: col.companyTransactionId ?? txnId,
        status: 'completed',
        updatedAt: now,
      });

      col.status = 'paid';
      col.paidAt = now;
      col.failedLeg = null;
      col.failureReason = null;
      col.updatedAt = now;
      await this.persistState();

      if (collectorUser) {
        await this.recordUserAudit(
          collectorUser,
          'collector.collection_settled',
          'collector_collection',
          col.id,
          `Acreditado automáticamente a ${col.companyName} en COP`,
          null,
          {
            originalAmountMinor: Number(col.originalAmountMinor),
            appliedRate: col.appliedRate,
            copAmountMinor: Number(col.copAmountMinor),
            sweepTransferId: col.sweepTransferId,
            companyTransactionId: col.companyTransactionId,
            payerName: col.payerName ?? null,
            payerDocument: col.payerDocument ?? null,
            payerBankIspb: col.payerBankIspb ?? null,
            endToEndId: col.endToEndId ?? null,
            transactionHash: col.transactionHash ?? null,
          },
        );
      }

      return col;
    });
  }

  /** Consulta Ia2Pay (fuente de verdad) y liquida el cobro si el PIX ya fue pagado. */
  private async pollIa2PayCollection(
    col: CollectorCollection,
    prefetchedRemote?: Ia2PayOrder | null,
  ): Promise<CollectorCollection> {
    if ((!this.d.ia2pay && !prefetchedRemote) || col.provider !== 'ia2pay') return col;
    const now = this.d.clock.now();
    try {
      let remote = prefetchedRemote ?? (await this.d.ia2pay!.getOrder(col.providerRequestId));
      if (remote) {
        let st = normalizeIa2PayOrderStatus(remote.status);
        // El listado general GET /orders de Ia2Pay aún no incluye payers[]; si la orden está en Processing
        // o pagada sin payers[], consultamos GET /orders/{id} (con cooldown) para acreditar al instante con CPF/CNPJ.
        if (
          prefetchedRemote &&
          this.d.ia2pay &&
          remote.payers.length === 0 &&
          col.status !== 'paid' &&
          (isIa2PayRemoteOrderPaid(remote) || st === 'processing')
        ) {
          const detailed = await this.d.ia2pay.getOrder(col.providerRequestId).catch(() => null);
          if (detailed && (detailed.payers.length > 0 || isIa2PayRemoteOrderPaid(detailed))) {
            remote = detailed;
            st = normalizeIa2PayOrderStatus(remote.status);
          }
        }
        if (isIa2PayRemoteOrderPaid(remote)) {
          const primary = remote.payers[0] ?? null;
          // «payment confirmed» / E2E Bacen ya implica PIX pagado: se acredita sin esperar la entrega final del USDT.
          await this.settlePaidCollection(col, {
            depositSn: remote.orderId,
            endToEndId: primary?.endToEndId ?? null,
            payerName: primary?.payerName ?? null,
            payerDocument: primary?.payerDocument ?? null,
            payerBankIspb: primary?.payerBankIspb ?? null,
            transactionHash: remote.transactionHash ?? null,
            payers: remote.payers,
          });
        } else if (col.status === 'pending') {
          if (st === 'failed') {
            col.status = 'returned';
            col.rejectionReason = 'Pago rechazado por el proveedor';
            col.updatedAt = now;
            await this.persistState();
          } else if (
            st === 'expired' ||
            st === 'canceled' ||
            (st !== 'processing' && now.getTime() > col.expiresAt.getTime() + 10 * 60_000)
          ) {
            col.status = 'expired';
            col.updatedAt = now;
            await this.persistState();
          }
        }
      }
    } catch (err) {
      this.d.logger.warn({ collectionId: col.id, err }, 'ia2pay poll collection failed');
    }
    return col;
  }

  private readonly lastBackgroundCheck = new Map<string, number>();
  private readonly lastListSync = new Map<string, number>();

  private shouldSyncIa2PayCollection(col: CollectorCollection, nowMs: number): boolean {
    if (col.provider !== 'ia2pay') return false;
    if (nowMs - col.createdAt.getTime() > 24 * 60 * 60_000) return false;
    if (col.status === 'pending') return true;
    // Aunque haya expirado o se haya cancelado localmente, conciliamos durante 24 h por si el pagador igual pagó el QR en Brasil.
    if ((col.status === 'expired' || col.status === 'canceled') && !col.companyTransactionId) return true;
    return false;
  }

  private lookupPrefetchedIa2Pay(
    col: CollectorCollection,
    prefetched?: Map<string, Ia2PayOrder>,
  ): Ia2PayOrder | undefined {
    if (!prefetched) return undefined;
    const providerIdem = `col_${col.collectorUserId}_${col.idempotencyKey}`.slice(0, 120);
    return (
      prefetched.get(col.providerRequestId) ??
      prefetched.get(providerIdem) ??
      prefetched.get(col.idempotencyKey)
    );
  }

  /** Conciliación en segundo plano de cobros PIX (Ia2Pay) pendientes y cancelados/expirados (<24h), compartiendo lote `prefetched`. */
  async reconcilePendingIa2PayCollections(
    maxChecks = 5,
    prefetched?: Map<string, Ia2PayOrder>,
  ): Promise<number> {
    if (!this.d.ia2pay) return 0;
    const now = this.d.clock.now();
    const nowMs = now.getTime();
    let settled = 0;
    let checks = 0;
    const candidates = [...this.collections.values()]
      .filter((col) => this.shouldSyncIa2PayCollection(col, nowMs))
      .sort((a, b) => {
        const pa = a.status === 'pending' ? 0 : 1;
        const pb = b.status === 'pending' ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return (this.lastBackgroundCheck.get(a.id) ?? 0) - (this.lastBackgroundCheck.get(b.id) ?? 0);
      });

    const networkLimit = prefetched ? Math.min(maxChecks, 2) : maxChecks;

    for (const col of candidates) {
      const remote = this.lookupPrefetchedIa2Pay(col, prefetched);
      if (remote) {
        this.lastBackgroundCheck.set(col.id, nowMs);
        const wasPaid = col.status === 'paid';
        await this.pollIa2PayCollection(col, remote);
        if (!wasPaid && (col.status as string) === 'paid') settled += 1;
        continue;
      }

      if (checks >= networkLimit) continue;
      const ageMs = nowMs - col.createdAt.getTime();
      const minGap =
        col.status !== 'pending'
          ? 120_000
          : ageMs < 20 * 60_000
            ? 5_000
            : ageMs < 60 * 60_000
              ? 15_000
              : 60_000;
      if (nowMs - (this.lastBackgroundCheck.get(col.id) ?? 0) < minGap) continue;
      this.lastBackgroundCheck.set(col.id, nowMs);
      checks += 1;
      const wasPaid = col.status === 'paid';
      await this.pollIa2PayCollection(col);
      if (!wasPaid && (col.status as string) === 'paid') settled += 1;
    }

    // Backfill en segundo plano de payers[] (nombre, documento, E2E) para cobros pagados
    // aunque ya tengan transaction_hash (máx. 2 llamadas de red por ciclo, nunca reacredita).
    let backfillChecks = 0;
    const needsMeta = [...this.collections.values()]
      .filter(
        (col) =>
          col.provider === 'ia2pay' &&
          col.status === 'paid' &&
          (!col.payerName || !col.payerDocument || !col.endToEndId) &&
          nowMs - col.createdAt.getTime() < 14 * 24 * 60 * 60_000,
      )
      .sort((a, b) => (this.lastBackgroundCheck.get(a.id) ?? 0) - (this.lastBackgroundCheck.get(b.id) ?? 0));
    for (const col of needsMeta) {
      const remote = this.lookupPrefetchedIa2Pay(col, prefetched);
      if (remote && remote.payers.some((p) => Boolean(p.payerName && p.payerDocument && p.endToEndId))) {
        this.lastBackgroundCheck.set(col.id, nowMs);
        await this.pollIa2PayCollection(col, remote);
        continue;
      }
      // Si el listado paginado aún no trajo payers[], consultamos el detalle GET /orders/{id} con backoff.
      if (backfillChecks >= 2) continue;
      const ageMs = nowMs - col.createdAt.getTime();
      const gap = ageMs < 15 * 60_000 ? 20_000 : ageMs < 2 * 60 * 60_000 ? 120_000 : 300_000;
      if (nowMs - (this.lastBackgroundCheck.get(col.id) ?? 0) < gap) continue;
      this.lastBackgroundCheck.set(col.id, nowMs);
      backfillChecks += 1;
      await this.pollIa2PayCollection(col);
    }

    return settled;
  }

  /** Sincronización oportunista acotada en tiempo para listados de cobros pendientes del recaudador o la empresa. */
  private async syncPendingIa2PayForScope(scopeKey: string, predicate: (col: CollectorCollection) => boolean): Promise<void> {
    if (!this.d.ia2pay) return;
    const nowMs = this.d.clock.now().getTime();
    if (nowMs - (this.lastListSync.get(scopeKey) ?? 0) < 3_500) return;
    const scoped = [...this.collections.values()].filter((col) => col.provider === 'ia2pay' && predicate(col));
    const pending = scoped
      .filter((col) => col.status === 'pending' && nowMs - col.createdAt.getTime() < 24 * 60 * 60_000)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 3);
    const needsPayerMeta = scoped
      .filter(
        (col) =>
          col.status === 'paid' &&
          (!col.payerName || !col.payerDocument || !col.endToEndId) &&
          nowMs - col.createdAt.getTime() < 14 * 24 * 60 * 60_000 &&
          nowMs - (this.lastBackgroundCheck.get(col.id) ?? 0) >= 20_000,
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 2);
    const toSync = [...pending, ...needsPayerMeta];
    if (toSync.length === 0) return;
    this.lastListSync.set(scopeKey, nowMs);
    for (const col of needsPayerMeta) this.lastBackgroundCheck.set(col.id, nowMs);
    const task = Promise.allSettled(toSync.map((col) => this.pollIa2PayCollection(col))).then(() => undefined);
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1_800);
        t.unref?.();
      }),
    ]);
  }

  /** Webhook de Ia2Pay para cobros de Recaudadores: verifica contra la API antes de acreditar o enriquecer metadatos. */
  async handleIa2PayCollectionWebhook(payload: unknown): Promise<{ matched: boolean; collectionId: string | null }> {
    const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const nested = (obj.data && typeof obj.data === 'object' ? obj.data : {}) as Record<string, unknown>;
    const orderId = String(obj.order_id ?? nested.order_id ?? obj.id ?? nested.id ?? '').trim();
    const idemKey = String(obj.idempotency_key ?? nested.idempotency_key ?? '').trim();

    let col: CollectorCollection | undefined;
    if (orderId) {
      const colId = this.collectionByProviderReq.get(orderId);
      if (colId) col = this.collections.get(colId);
    }
    if (!col && idemKey) {
      for (const candidate of this.collections.values()) {
        if (candidate.provider !== 'ia2pay') continue;
        const providerIdem = `col_${candidate.collectorUserId}_${candidate.idempotencyKey}`.slice(0, 120);
        if (candidate.idempotencyKey === idemKey || providerIdem === idemKey) {
          col = candidate;
          break;
        }
      }
    }
    if (!col || col.provider !== 'ia2pay') return { matched: false, collectionId: null };

    const nowMs = this.d.clock.now().getTime();
    const needsMetaBackfill =
      col.status === 'paid' &&
      (!col.payerName || !col.payerDocument || !col.endToEndId || !col.transactionHash || !col.payers?.length);
    if (this.shouldSyncIa2PayCollection(col, nowMs) || needsMetaBackfill) {
      await this.pollIa2PayCollection(col);
    }
    return { matched: true, collectionId: col.id };
  }

  /**
   * Cancela un cobro PIX pendiente del Recaudador (`DELETE /collectors/collections/:id`).
   * Primero consulta al proveedor: si ya está pagado, liquida y devuelve `'paid'`;
   * si sigue pendiente, cancela en el proveedor (best-effort), marca `'canceled'` (libera el límite diario) y persiste.
   */
  async cancelCollectorCollection(collectorUser: User, collectionId: string): Promise<CollectorCollectionView> {
    this.requireCollector(collectorUser);
    const col = this.collections.get(collectionId);
    if (!col || col.collectorUserId !== collectorUser.id) {
      throw new AppError('NOT_FOUND', 'Cobro no encontrado');
    }
    if (col.status === 'paid') {
      return this.presentCollection(col, { hideCompanyFx: true });
    }
    if (col.status !== 'pending') {
      throw new AppError('CONFLICT', 'Solo se pueden cancelar cobros pendientes', { status: col.status });
    }

    if (col.provider === 'ia2pay' && this.d.ia2pay) {
      await this.pollIa2PayCollection(col);
      if ((col.status as CollectorCollectionStatus) === 'paid') {
        return this.presentCollection(col, { hideCompanyFx: true });
      }
      if ((col.status as CollectorCollectionStatus) === 'pending') {
        await this.d.ia2pay.cancelOrder(col.providerRequestId).catch((err) => {
          this.d.logger.warn(
            { collectionId: col.id, providerRequestId: col.providerRequestId, err: (err as Error).message },
            'ia2pay cancelOrder refused; marking collector collection canceled locally',
          );
        });
      }
    } else if (col.provider === 'foxbit' && collectorUser.collector.foxbitSubMemberSn) {
      try {
        const remote = await this.d.foxbit.getPixDepositRequest(
          collectorUser.collector.foxbitSubMemberSn,
          col.providerRequestId,
        );
        if (remote) {
          const st = remote.status.toUpperCase();
          if (st === 'COMPLETED' || st === 'ACCEPTED' || st === 'PAID') {
            await this.settlePaidCollection(col, {
              depositSn: remote.depositSn,
              endToEndId: remote.endToEndId,
            });
            return this.presentCollection(col, { hideCompanyFx: true });
          }
        }
      } catch (err) {
        this.d.logger.warn({ collectionId: col.id, err }, 'foxbit check before cancel failed');
      }
    }

    await this.mutex.run(`col:${col.id}`, async () => {
      if ((col.status as CollectorCollectionStatus) === 'paid') return;
      if ((col.status as CollectorCollectionStatus) === 'pending') {
        col.status = 'canceled';
        col.updatedAt = this.d.clock.now();
        await this.persistState();
      }
    });

    if ((col.status as CollectorCollectionStatus) === 'canceled') {
      await this.recordUserAudit(
        collectorUser,
        'collector.collection_canceled',
        'collector_collection',
        col.id,
        'Cobro PIX cancelado por el recaudador',
        null,
        { provider: col.provider, providerRequestId: col.providerRequestId, status: col.status },
      );
    }

    return this.presentCollection(col, { hideCompanyFx: true });
  }

  async getCollectorCollection(user: User, collectionId: string): Promise<CollectorCollectionView> {
    this.requireCollector(user);
    const col = this.collections.get(collectionId);
    if (!col || col.collectorUserId !== user.id) {
      throw new AppError('NOT_FOUND', 'Cobro no encontrado');
    }
    const now = this.d.clock.now();
    const nowMs = now.getTime();
    const needsIa2PayMetadata =
      col.status === 'paid' &&
      col.provider === 'ia2pay' &&
      (!col.payerName || !col.payerDocument || !col.endToEndId) &&
      nowMs - col.createdAt.getTime() < 14 * 24 * 60 * 60 * 1000;
    if ((this.shouldSyncIa2PayCollection(col, nowMs) || needsIa2PayMetadata) && col.provider === 'ia2pay') {
      await this.pollIa2PayCollection(col);
    } else if (col.status === 'pending') {
      const sn = user.collector.foxbitSubMemberSn;
      if (sn) {
        try {
          const remote = await this.d.foxbit.getPixDepositRequest(sn, col.providerRequestId);
          if (remote) {
            const st = remote.status.toUpperCase();
            if (st === 'COMPLETED' || st === 'ACCEPTED' || st === 'PAID') {
              await this.settlePaidCollection(col, {
                depositSn: remote.depositSn,
                endToEndId: remote.endToEndId,
              });
            } else if (st === 'RETURNED' || st === 'REJECTED') {
              col.status = 'returned';
              col.rejectionReason = remote.rejectionReason ?? 'Pago devuelto por Foxbit (titular o monto distinto)';
              col.updatedAt = now;
              await this.persistState();
            } else if (st === 'EXPIRED' || now >= col.expiresAt) {
              col.status = 'expired';
              col.updatedAt = now;
              await this.persistState();
            }
          }
        } catch (err) {
          this.d.logger.warn({ collectionId, err }, 'foxbit poll deposit_request failed');
        }
      } else if (now >= col.expiresAt) {
        col.status = 'expired';
        col.updatedAt = now;
        await this.persistState();
      }
    }
    return this.presentCollection(col, { hideCompanyFx: true });
  }

  async listCollectorCollections(user: User): Promise<{
    summary: {
      currency: string;
      todayPaidCount: number;
      todayPaidMinor: number;
      totalPaidCount: number;
      totalPaidMinor: number;
    };
    collections: CollectorCollectionView[];
  }> {
    this.requireCollector(user);
    await this.syncPendingIa2PayForScope(`col:${user.id}`, (col) => col.collectorUserId === user.id);
    const now = this.d.clock.now();
    const list: CollectorCollection[] = [];
    let todayPaidCount = 0;
    let todayPaidMinor = 0n;
    let totalPaidCount = 0;
    let totalPaidMinor = 0n;
    let expiredAny = false;

    for (const col of this.collections.values()) {
      if (col.collectorUserId !== user.id) continue;
      if (
        col.status === 'pending' &&
        (col.provider === 'ia2pay'
          ? now.getTime() > col.expiresAt.getTime() + 10 * 60_000
          : now >= col.expiresAt)
      ) {
        col.status = 'expired';
        col.updatedAt = now;
        expiredAny = true;
      }
      if (col.status === 'paid') {
        totalPaidCount += 1;
        totalPaidMinor += col.originalAmountMinor;
        if (this.isSameUtcDay(col.paidAt ?? col.createdAt, now)) {
          todayPaidCount += 1;
          todayPaidMinor += col.originalAmountMinor;
        }
      }
      list.push(col);
    }
    if (expiredAny) await this.persistState();

    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const countryCfg = getCollectorCountryConfig(user.collector.country);
    return {
      summary: {
        currency: countryCfg?.currency ?? 'BRL',
        todayPaidCount,
        todayPaidMinor: toSafeNumber(todayPaidMinor),
        totalPaidCount,
        totalPaidMinor: toSafeNumber(totalPaidMinor),
      },
      collections: list.map((c) => this.presentCollection(c, { hideCompanyFx: true })),
    };
  }

  async listBusinessCollections(
    businessUser: User,
    filters: { collectorId?: string; country?: string; status?: string; from?: string; to?: string },
  ): Promise<{
    totalCopMinor: number;
    pendingSettlementCount: number;
    collections: CollectorCollectionView[];
  }> {
    this.requireBusiness(businessUser);
    await this.syncPendingIa2PayForScope(`biz:${businessUser.id}`, (col) => col.companyId === businessUser.id);
    const fromDate = filters.from ? new Date(filters.from) : null;
    const toDate = filters.to ? new Date(filters.to) : null;

    const matched: CollectorCollection[] = [];
    let totalCopMinor = 0n;
    let pendingSettlementCount = 0;

    for (const col of this.collections.values()) {
      if (col.companyId !== businessUser.id) continue;
      if (filters.collectorId && col.collectorUserId !== filters.collectorId) continue;
      if (filters.country && col.country !== filters.country) continue;
      if (filters.status && col.status !== filters.status) continue;
      if (fromDate && !Number.isNaN(fromDate.getTime()) && col.createdAt < fromDate) continue;
      if (toDate && !Number.isNaN(toDate.getTime()) && col.createdAt > toDate) continue;

      if (col.status === 'paid') totalCopMinor += col.copAmountMinor;
      if (col.status === 'pending_settlement') pendingSettlementCount += 1;
      matched.push(col);
    }

    matched.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return {
      totalCopMinor: toSafeNumber(totalCopMinor),
      pendingSettlementCount,
      collections: matched.map((c) => this.presentCollection(c)),
    };
  }

  async retryFailedCollection(businessUser: User, collectionId: string): Promise<CollectorCollectionView> {
    this.requireBusiness(businessUser);
    const col = this.collections.get(collectionId);
    if (!col || col.companyId !== businessUser.id) {
      throw new AppError('NOT_FOUND', 'Cobro no encontrado');
    }
    if (col.status !== 'pending_settlement') {
      throw new AppError('CONFLICT', 'Este cobro no tiene un tramo pendiente por reintentar');
    }
    await this.settlePaidCollection(col, { depositSn: col.depositSn, endToEndId: col.endToEndId });
    return this.presentCollection(col);
  }

  // ───────────────────────── Fase 4: Exportación CSV + Dispersiones COP (CopDispersorProvider) ─────────────────────────

  private csvCell(v: unknown): string {
    const s = v == null ? '' : String(v);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  async exportBusinessCollectionsCsv(
    businessUser: User,
    filters: { collectorId?: string; country?: string; status?: string; from?: string; to?: string },
  ): Promise<string> {
    const { collections } = await this.listBusinessCollections(businessUser, filters);
    const header = [
      'id',
      'fecha',
      'recaudador',
      'pais',
      'moneda_origen',
      'monto_origen',
      'tasa_aplicada',
      'monto_cop',
      'estado',
      'proveedor',
      'pagador',
      'documento_pagador',
      'banco_ispb',
      'end_to_end_id',
      'transaction_hash',
      'referencia_pago',
      'referencia_barrido',
      'tramo_fallido',
      'motivo_fallo',
    ].join(',');
    const rows = collections.map((c) =>
      [
        c.id,
        c.createdAt,
        c.collectorName,
        c.country,
        c.originalCurrency,
        (c.originalAmountMinor / 100).toFixed(2),
        c.appliedRate.toFixed(4),
        (c.copAmountMinor / 100).toFixed(2),
        c.status,
        c.provider,
        c.payerName ?? '',
        c.payerDocument ?? '',
        c.payerBankIspb ?? '',
        c.endToEndId ?? '',
        c.transactionHash ?? '',
        c.endToEndId ?? c.depositSn ?? c.providerRequestId,
        c.sweepTransferId ?? '',
        c.failedLeg ?? '',
        c.failureReason ?? '',
      ]
        .map((v) => this.csvCell(v))
        .join(','),
    );
    return [header, ...rows].join('\r\n');
  }

  async listBusinessDispersions(businessUser: User): Promise<{
    dispersorProvider: string;
    dispersorConfigured: boolean;
    items: BusinessDispersionView[];
  }> {
    this.requireBusiness(businessUser);
    const items = Array.from(this.dispersions.values())
      .filter((d) => d.companyUserId === businessUser.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      dispersorProvider: this.d.copDispersor.providerId,
      dispersorConfigured: this.d.copDispersor.configured,
      items,
    };
  }

  /**
   * Ejecuta una transferencia / dispersión COP para una Empresa exclusivamente por `CopDispersorProvider`
   * (NUNCA por Mono). Protegida con idempotencia, doble partida y auditoría.
   */
  async createBusinessDispersion(
    businessUser: User,
    input: {
      destinationAccount: string;
      destinationHolderName: string;
      amountCopMinor: number;
      reference?: string;
      idempotencyKey?: string;
      rail?: 'breb' | 'ach';
      destinationBank?: string;
      destinationAccountType?: 'savings' | 'checking';
      destinationDocumentType?: string;
      destinationDocumentNumber?: string;
    },
  ): Promise<BusinessDispersionView> {
    this.requireBusiness(businessUser);
    if (!this.d.copDispersor.configured) {
      throw new AppError(
        'PROVIDER_ERROR',
        'El dispersor COP para empresas aún no está configurado. Define el proveedor para activar dispersiones.',
        { provider: this.d.copDispersor.providerId },
      );
    }

    const amountMinor = BigInt(input.amountCopMinor);
    if (amountMinor <= 0n) {
      throw new AppError('VALIDATION_ERROR', 'El monto de la transferencia debe ser mayor a cero');
    }

    const now = this.d.clock.now();
    const idemKey = input.idempotencyKey?.trim() || `disp_${businessUser.id}_${now.getTime()}_${randomBytes(4).toString('hex')}`;
    const composite = `${businessUser.id}:${idemKey}`;
    if (businessUser.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa no está habilitada para dispersar.');
    }
    await assertNotFrozen(this.d, businessUser.id);

    const recaudoOwnerId = `${businessUser.id}:recaudo`;
    return this.mutex.run(`biz_disp:${businessUser.id}`, async () => {
      // La idempotencia se consulta DENTRO del mutex: dos requests simultáneas con la misma clave no dispersan dos veces.
      const existingId = this.dispersionByIdempotency.get(composite);
      if (existingId) {
        const existing = this.dispersions.get(existingId);
        if (existing) return existing;
      }
      const fees = await getTransferFeesSettings(this.d);
      const feeMinor = computeTransferFeeMinor(amountMinor, fees.value.empresas);
      const totalDebit = amountMinor + feeMinor;

      const wallet = await this.ledger.wallet(recaudoOwnerId, 'COP');
      if (wallet.availableMinor < totalDebit) {
        throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en el bolsillo Recaudo LATAM para realizar esta dispersión');
      }

      const id = newId('dsp', now);
      const txnId = newId('txn', now);
      const ref = input.reference?.trim() || `Dispersión ${id}`;

      await this.ledger.hold(recaudoOwnerId, 'COP', totalDebit, txnId);

      let res: CopDispersorPayoutResult;
      try {
        res = await this.d.copDispersor.disperseCop({
          idempotencyKey: idemKey,
          companyUserId: businessUser.id,
          amountMinor,
          destinationAccount: input.destinationAccount.trim(),
          destinationHolderName: input.destinationHolderName.trim(),
          reference: ref,
          rail: input.rail,
          destinationBank: input.destinationBank?.trim() || undefined,
          destinationAccountType: input.destinationAccountType,
          destinationDocumentType: input.destinationDocumentType,
          destinationDocumentNumber: input.destinationDocumentNumber?.trim() || undefined,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : 'provider_error';
        if (isDefinitiveProviderRejection(err)) {
          // Rechazo DEFINITIVO de validación del proveedor: nada se ejecutó → sigue el flujo `failed` (libera el hold).
          res = { provider: this.d.copDispersor.providerId, providerReference: '', status: 'failed', failureReason: errMsg };
        } else {
          // Resultado AMBIGUO (timeout / red / 5xx / error no tipado): el proveedor pudo haber ejecutado la dispersión.
          // NO se libera el hold (dinero gratis) ni se asume éxito: queda `pending` marcada para conciliación manual.
          const ambiguousTxn: Transaction = {
            id: txnId,
            userId: businessUser.id,
            type: 'transfer',
            direction: 'out',
            currency: 'COP',
            amountMinor,
            feeMinor,
            status: 'pending',
            title: input.destinationHolderName.trim(),
            subtitle: `Dispersión COP · ${this.d.copDispersor.providerId}`,
            description: ref,
            conversion: null,
            beneficiaryId: null,
            quoteId: null,
            providerRef: id,
            flagged: true,
            failureReason: AMBIGUOUS_PROVIDER_REASON,
            createdAt: now,
            updatedAt: now,
          };
          await this.d.repos.transactions.create(ambiguousTxn);
          const ambiguousView: BusinessDispersionView = {
            id,
            companyUserId: businessUser.id,
            amountMinor: toSafeNumber(amountMinor),
            currency: 'COP',
            destinationAccount: input.destinationAccount.trim(),
            destinationHolderName: input.destinationHolderName.trim(),
            reference: ref,
            rail: input.rail,
            destinationBank: input.destinationBank?.trim() || undefined,
            provider: this.d.copDispersor.providerId,
            providerReference: null,
            status: 'pending',
            failureReason: AMBIGUOUS_PROVIDER_REASON,
            transactionId: ambiguousTxn.id,
            createdAt: now.toISOString(),
            updatedAt: now.toISOString(),
          };
          this.dispersions.set(id, ambiguousView);
          this.dispersionByIdempotency.set(composite, id);
          this.dispersionIdemKeyById.set(id, composite);
          await this.persistState();
          this.d.logger.error(
            { dispersionId: id, txnId, companyUserId: businessUser.id, provider: this.d.copDispersor.providerId, err: errMsg },
            'cop dispersion outcome AMBIGUOUS: hold kept, registered as pending + flagged for manual reconciliation',
          );
          await this.recordUserAudit(
            businessUser,
            'business.cop_dispersion_ambiguous',
            'business_dispersion',
            id,
            `Resultado ambiguo del dispersor (${errMsg}); retención conservada, requiere conciliación manual`,
            null,
            ambiguousView,
          );
          return ambiguousView;
        }
      }

      if (res.status === 'failed') {
        await this.ledger.releaseHold(recaudoOwnerId, 'COP', totalDebit, txnId);
        const failedView: BusinessDispersionView = {
          id,
          companyUserId: businessUser.id,
          amountMinor: toSafeNumber(amountMinor),
          currency: 'COP',
          destinationAccount: input.destinationAccount.trim(),
          destinationHolderName: input.destinationHolderName.trim(),
          reference: ref,
          rail: input.rail,
          destinationBank: input.destinationBank?.trim() || undefined,
          provider: res.provider,
          providerReference: res.providerReference || null,
          status: 'failed',
          failureReason: res.failureReason ?? 'Error al dispersar en COP',
          transactionId: null,
          createdAt: now.toISOString(),
          updatedAt: now.toISOString(),
        };
        this.dispersions.set(id, failedView);
        this.dispersionByIdempotency.set(composite, id);
        this.dispersionIdemKeyById.set(id, composite);
        await this.persistState();
        await this.recordUserAudit(
          businessUser,
          'business.cop_dispersion_failed',
          'business_dispersion',
          id,
          failedView.failureReason,
          null,
          failedView,
        );
        return failedView;
      }

      await this.ledger.settleHold(recaudoOwnerId, 'COP', amountMinor, feeMinor, txnId);
      const txn: Transaction = {
        id: txnId,
        userId: businessUser.id,
        type: 'transfer',
        direction: 'out',
        currency: 'COP',
        amountMinor,
        feeMinor,
        status: res.status === 'completed' ? 'completed' : 'pending',
        title: input.destinationHolderName.trim(),
        subtitle: `Dispersión COP · ${res.provider}`,
        description: ref,
        conversion: null,
        beneficiaryId: null,
        quoteId: null,
        providerRef: res.providerReference || id,
        flagged: false,
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.d.repos.transactions.create(txn);

      const view: BusinessDispersionView = {
        id,
        companyUserId: businessUser.id,
        amountMinor: toSafeNumber(amountMinor),
        currency: 'COP',
        destinationAccount: input.destinationAccount.trim(),
        destinationHolderName: input.destinationHolderName.trim(),
        reference: ref,
        rail: input.rail,
        destinationBank: input.destinationBank?.trim() || undefined,
        provider: res.provider,
        providerReference: res.providerReference || null,
        status: res.status,
        failureReason: null,
        transactionId: txn.id,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      this.dispersions.set(id, view);
      this.dispersionByIdempotency.set(composite, id);
      this.dispersionIdemKeyById.set(id, composite);
      await this.persistState();

      await this.recordUserAudit(
        businessUser,
        'business.cop_dispersion_executed',
        'business_dispersion',
        id,
        `Dispersión COP a ${view.destinationHolderName}`,
        null,
        view,
      );

      return view;
    });
  }

  // ───────────────────────── Webhook de Foxbit (X-FB-SIGNATURE) ─────────────────────────

  async handleFoxbitWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    body: unknown,
  ): Promise<{ ok: true; duplicate?: boolean; processed?: string; collectionId?: string | null }> {
    const raw = rawBody ?? Buffer.from(JSON.stringify(body ?? {}), 'utf8');
    if (!this.d.foxbit.verifyWebhookSignature(raw, signatureHeader)) {
      this.d.logger.warn({ hasSig: Boolean(signatureHeader) }, 'foxbit webhook invalid X-FB-SIGNATURE');
      throw new AppError('UNAUTHORIZED', 'Firma X-FB-SIGNATURE inválida');
    }

    const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const eventId = String(payload.event_id ?? payload.id ?? '');
    if (eventId && this.processedWebhookEvents.has(eventId)) {
      return { ok: true, duplicate: true };
    }

    const webhookType = String(payload.webhook_type ?? payload.type ?? '').toUpperCase();
    const data = (payload.data && typeof payload.data === 'object' ? payload.data : payload) as Record<string, unknown>;

    if (webhookType === 'SUB_MEMBER_KYC' || webhookType.includes('KYC')) {
      const sn = String(data.sub_member_sn ?? data.sn ?? '');
      const kycLevel = String(data.kyc_level ?? data.level ?? data.status ?? '');
      const users = await this.d.repos.users.listAll();
      const target = users.find((u) => u.collector?.foxbitSubMemberSn === sn);
      if (target && target.collector) {
        const mapped = mapFoxbitKycLevelToStatus(kycLevel);
        target.collector.foxbitKycLevel = kycLevel;
        target.kycStatus = mapped;
        if (mapped === 'approved') target.tier = 'full';
        target.updatedAt = this.d.clock.now();
        await this.d.repos.users.update(target);
        this.d.logger.info({ userId: target.id, sn, kycLevel, mapped }, 'foxbit sub_member kyc updated');
      }
      if (eventId) {
        this.processedWebhookEvents.add(eventId);
        await this.persistState();
      }
      return { ok: true, processed: 'SUB_MEMBER_KYC' };
    }

    if (webhookType === 'SUB_MEMBER_DEPOSIT' || webhookType.includes('DEPOSIT')) {
      const state = String(data.state ?? data.status ?? '').toUpperCase();
      const sn = String(data.sub_member_sn ?? data.sn ?? '');
      const reqId = String(data.deposit_request_id ?? data.request_id ?? '');
      const depositSn = data.deposit_sn ? String(data.deposit_sn) : null;
      const endToEndId = data.end_to_end_id ? String(data.end_to_end_id) : null;
      const amountNum = data.amount !== undefined ? Number(data.amount) : NaN;
      const amountMinor = Number.isFinite(amountNum) ? BigInt(Math.round(amountNum * 100)) : null;

      let matched: CollectorCollection | null = null;
      if (reqId) {
        const colId = this.collectionByProviderReq.get(reqId);
        const candidate = colId ? (this.collections.get(colId) ?? null) : null;
        if (candidate && candidate.provider === 'foxbit') matched = candidate;
      }
      if (!matched && sn) {
        const users = await this.d.repos.users.listAll();
        const collector = users.find((u) => u.collector?.foxbitSubMemberSn === sn);
        if (collector) {
          for (const col of this.collections.values()) {
            if (col.provider !== 'foxbit') continue;
            if (col.collectorUserId !== collector.id) continue;
            if (col.status !== 'pending' && col.status !== 'pending_settlement') continue;
            if (amountMinor !== null && col.originalAmountMinor !== amountMinor) continue;
            matched = col;
            break;
          }
        }
      }

      if (matched && (state === 'ACCEPTED' || state === 'COMPLETED' || state === 'CONFIRMED')) {
        await this.settlePaidCollection(matched, { depositSn, endToEndId });
      }

      if (eventId) {
        this.processedWebhookEvents.add(eventId);
        await this.persistState();
      }
      return { ok: true, processed: 'SUB_MEMBER_DEPOSIT', collectionId: matched?.id ?? null };
    }

    if (eventId) {
      this.processedWebhookEvents.add(eventId);
      await this.persistState();
    }
    return { ok: true, processed: webhookType || 'IGNORED' };
  }

  // ── Beneficiarios inscritos de Empresa (Web + iOS) ──

  async listBusinessBeneficiaries(businessUser: User) {
    this.requireBusiness(businessUser);
    const items = businessUser.business.beneficiaries ?? [];
    return { items };
  }

  async createBusinessBeneficiary(
    businessUser: User,
    input: {
      holderName: string;
      documentType: 'CC' | 'CE' | 'NIT' | 'PA';
      documentNumber: string;
      destinationType: 'breb' | 'bank_account';
      bankName: string;
      accountType: 'breb_key' | 'savings' | 'checking';
      accountNumberOrKey: string;
      alias?: string;
    },
  ) {
    this.requireBusiness(businessUser);
    const now = this.d.clock.now();
    const list = businessUser.business.beneficiaries ?? [];
    const normalizedDest = input.accountNumberOrKey.trim().toLowerCase();
    const dup = list.find(
      (b) => b.destinationType === input.destinationType && b.accountNumberOrKey.trim().toLowerCase() === normalizedDest,
    );
    if (dup) {
      throw new AppError('CONFLICT', 'Este beneficiario ya está inscrito en tu empresa');
    }
    const item = {
      id: newId('bben', now),
      holderName: input.holderName.trim(),
      documentType: input.documentType,
      documentNumber: input.documentNumber.trim(),
      destinationType: input.destinationType,
      bankName: input.bankName.trim(),
      accountType: input.accountType,
      accountNumberOrKey: input.accountNumberOrKey.trim(),
      alias: input.alias?.trim() || null,
      createdAt: now.toISOString(),
    };
    businessUser.business.beneficiaries = [item, ...list];
    businessUser.updatedAt = now;
    await this.d.repos.users.update(businessUser);
    await this.recordUserAudit(
      businessUser,
      'business.beneficiary_created',
      'business_beneficiary',
      item.id,
      `Inscripción de beneficiario ${item.holderName} (${item.destinationType})`,
      null,
      item,
    );
    return item;
  }

  async deleteBusinessBeneficiary(businessUser: User, id: string) {
    this.requireBusiness(businessUser);
    const list = businessUser.business.beneficiaries ?? [];
    const target = list.find((b) => b.id === id);
    if (!target) {
      throw new AppError('NOT_FOUND', 'Beneficiario no encontrado');
    }
    businessUser.business.beneficiaries = list.filter((b) => b.id !== id);
    businessUser.updatedAt = this.d.clock.now();
    await this.d.repos.users.update(businessUser);
    await this.recordUserAudit(
      businessUser,
      'business.beneficiary_deleted',
      'business_beneficiary',
      id,
      `Eliminación de beneficiario ${target.holderName}`,
      target,
      null,
    );
    return { ok: true, id };
  }
}
