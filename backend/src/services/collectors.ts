import { randomBytes } from 'node:crypto';
import type {
  CollectorAddress,
  CollectorLanguage,
  CollectorLinkStatus,
  CollectorProfile,
  KycStatus,
  User,
} from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { AppError } from '../lib/errors.js';
import {
  getCollectorCountryConfig,
  listSupportedCountries,
  resolveProvidersForAccount,
} from '../providers/router.js';
import type { SupportedCountryCode } from '../providers/types.js';
import type { AuthService, AuthSessionResult } from './auth.js';
import type { AuditService } from './admin/audit.js';
import type { ServiceDeps } from './deps.js';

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
  phone: string;
  email: string;
  firstName: string;
  lastName: string;
  password: string;
  country: Exclude<SupportedCountryCode, 'CO'>;
  language?: CollectorLanguage;
  /** CPF (Brasil, 11 dígitos) o documento local. */
  taxIdNumber: string;
  /** YYYY-MM-DD */
  birthDate: string;
  address?: CollectorAddress;
  deviceName?: string;
  devicePublicKey?: string;
}

export interface CollectorMeView {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  accountType: 'collector';
  country: Exclude<SupportedCountryCode, 'CO'>;
  countryConfig: ReturnType<typeof getCollectorCountryConfig>;
  language: CollectorLanguage;
  kycStatus: KycStatus;
  foxbitSubMemberSn: string | null;
  foxbitKycLevel: string | null;
  foxbitVerificationUrl: string | null;
  foxbitEnvironment: 'sandbox' | 'production' | 'mock';
  companyId: string | null;
  companyName: string | null;
  linkStatus: CollectorLinkStatus;
  blockReason: string | null;
  limitPerCollectionMinor: number | null;
  limitDailyMinor: number | null;
  permissions: {
    canCollect: boolean;
    canTransfer: false;
    canWithdraw: false;
  };
  providers: ReturnType<typeof resolveProvidersForAccount>;
}

export class CollectorService {
  /** Deduplicación de webhooks de Foxbit por `event_id` (evita doble procesamiento ante reintentos). */
  private readonly processedWebhookEvents = new Set<string>();

  constructor(
    private readonly d: ServiceDeps,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
  ) {}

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

    const cleanTaxId = input.taxIdNumber.replace(/\D/g, '');
    if (input.country === 'BR' && cleanTaxId.length !== 11) {
      throw new AppError('VALIDATION_ERROR', 'Para Brasil debes ingresar un CPF válido de 11 dígitos');
    }
    if (cleanTaxId.length < 6 || cleanTaxId.length > 14) {
      throw new AppError('VALIDATION_ERROR', 'Número de documento inválido');
    }

    const emailNorm = input.email.trim().toLowerCase();
    const phoneNorm = input.phone.trim();
    const existingPhone = await this.d.repos.users.byPhone(phoneNorm);
    if (existingPhone) {
      throw new AppError('CONFLICT', 'Ya existe una cuenta registrada con este número de teléfono');
    }
    const allUsers = await this.d.repos.users.listAll();
    if (allUsers.some((u) => u.email.toLowerCase() === emailNorm)) {
      throw new AppError('CONFLICT', 'Ya existe una cuenta registrada con este correo electrónico');
    }

    const now = this.d.clock.now();
    const userId = newId('usr', now);
    const fullName = `${input.firstName.trim()} ${input.lastName.trim()}`.trim();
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

    const collector: CollectorProfile = {
      country: input.country,
      language,
      taxIdNumber: cleanTaxId,
      birthDate: input.birthDate,
      address: input.address ?? null,
      foxbitSubMemberSn,
      foxbitKycLevel,
      foxbitVerificationUrl,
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
      `Registro recaudador ${input.country} (${countryCfg.collectionProvider})`,
      null,
      { country: input.country, foxbitSubMemberSn, kycStatus },
    );

    const session =
      input.deviceName && input.devicePublicKey
        ? await this.auth.issueDeviceSession(user, input.deviceName, input.devicePublicKey)
        : await this.auth.issueWebSession(user);

    return {
      session,
      collector: this.presentCollectorMe(user),
    };
  }

  presentCollectorMe(user: User): CollectorMeView {
    this.requireCollector(user);
    const c = user.collector;
    const canCollect = user.kycStatus === 'approved' && c.linkStatus === 'approved' && Boolean(c.companyId);
    return {
      userId: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      accountType: 'collector',
      country: c.country,
      countryConfig: getCollectorCountryConfig(c.country),
      language: c.language,
      kycStatus: user.kycStatus,
      foxbitSubMemberSn: c.foxbitSubMemberSn ?? null,
      foxbitKycLevel: c.foxbitKycLevel ?? null,
      foxbitVerificationUrl: c.foxbitVerificationUrl ?? null,
      foxbitEnvironment: this.d.foxbit.environment,
      companyId: c.companyId ?? null,
      companyName: c.companyName ?? null,
      linkStatus: c.linkStatus,
      blockReason: c.blockReason ?? null,
      limitPerCollectionMinor: c.limitPerCollectionMinor != null ? Number(c.limitPerCollectionMinor) : null,
      limitDailyMinor: c.limitDailyMinor != null ? Number(c.limitDailyMinor) : null,
      permissions: {
        canCollect,
        canTransfer: false,
        canWithdraw: false,
      },
      providers: resolveProvidersForAccount('collector', this.d.copDispersor.providerId),
    };
  }

  async getCollectorMe(user: User): Promise<CollectorMeView> {
    this.requireCollector(user);
    // Sincronizar estado KYC desde Foxbit si todavía no está aprobado.
    if (user.kycStatus !== 'approved' && user.collector.foxbitSubMemberSn) {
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
    const users = await this.d.repos.users.listAll();
    return users
      .filter((u) => u.accountType === 'collector' && u.collector?.companyId === businessUser.id)
      .map((u) => this.presentCollectorMe(u));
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

    return this.presentCollectorMe(collectorUser);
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

    return this.presentCollectorMe(collectorUser);
  }

  // ───────────────────────── Webhook de Foxbit (X-FB-SIGNATURE) ─────────────────────────

  async handleFoxbitWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    body: unknown,
  ): Promise<{ ok: true; duplicate?: boolean; processed?: string }> {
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
      if (eventId) this.processedWebhookEvents.add(eventId);
      return { ok: true, processed: 'SUB_MEMBER_KYC' };
    }

    if (webhookType === 'SUB_MEMBER_DEPOSIT' || webhookType.includes('DEPOSIT')) {
      this.d.logger.info(
        {
          eventId: eventId || null,
          sn: data.sub_member_sn ?? data.sn ?? null,
          state: data.state ?? data.status ?? null,
          amount: data.amount ?? null,
        },
        'foxbit sub_member deposit webhook received (ready for Phase 2 sweep)',
      );
      if (eventId) this.processedWebhookEvents.add(eventId);
      return { ok: true, processed: 'SUB_MEMBER_DEPOSIT' };
    }

    if (eventId) this.processedWebhookEvents.add(eventId);
    return { ok: true, processed: webhookType || 'IGNORED' };
  }
}
