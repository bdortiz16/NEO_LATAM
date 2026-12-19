import type { KycApplicant, User } from '../domain/types.js';
import { AppError } from '../lib/errors.js';
import { assertDeliverableEmail, isPlaceholderEmail } from '../lib/email-validator.js';
import { mapSumsubEvent, verifySumsubWebhook, type SumsubWebhookPayload } from '../adapters/sumsub/webhook.js';
import { sameName, toTitleCaseName } from '../lib/names.js';
import type { KycVerifiedProfile } from '../ports/index.js';
import type { ServiceDeps } from './deps.js';

export const DEV_SUMSUB_WEBHOOK_SECRET = 'dev-sumsub-webhook-secret';

/** Exige KYC aprobado: KYC_PENDING si está en revisión, KYC_REQUIRED en otro caso. */
export function requireKycApproved(user: User): void {
  if (user.kycStatus === 'approved') return;
  if (user.kycStatus === 'pending') throw new AppError('KYC_PENDING', 'Tu verificación de identidad está en revisión');
  throw new AppError('KYC_REQUIRED', 'Debes completar la verificación de identidad', { kycStatus: user.kycStatus });
}

type VerifiedDoc = Pick<KycApplicant, 'documentType' | 'documentNumber' | 'dateOfBirth' | 'nationality' | 'profileSyncedAt'>;

export class KycService {
  constructor(private readonly d: ServiceDeps) {}

  get webhookSecret(): string {
    if (this.d.config.SUMSUB_WEBHOOK_SECRET) return this.d.config.SUMSUB_WEBHOOK_SECRET;
    // Sin secreto configurado en producción NO se acepta ningún webhook (el secreto de desarrollo es público).
    if (this.d.config.NODE_ENV === 'production') {
      throw new AppError('UNAUTHORIZED', 'Webhook de KYC no configurado');
    }
    return DEV_SUMSUB_WEBHOOK_SECRET;
  }

  private async getOrCreateApplicant(user: User): Promise<KycApplicant> {
    const existing = await this.d.repos.kyc.byUser(user.id);
    if (existing?.applicantId && user.kycStatus === 'approved') return existing;
    const levelName = this.d.config.SUMSUB_LEVEL_NAME;
    const { applicantId } = await this.d.kyc.createApplicant({
      externalUserId: user.id,
      levelName,
      email: user.email,
      phone: user.phone,
      firstName: user.firstName,
      lastName: user.lastName,
      country: user.country,
    });
    const rec: KycApplicant = existing
      ? {
          ...existing,
          applicantId,
          levelName,
          updatedAt: this.d.clock.now(),
        }
      : {
          userId: user.id,
          provider: 'sumsub',
          applicantId,
          levelName,
          status: user.kycStatus,
          reviewAnswer: null,
          rejectLabels: [],
          rejectType: null,
          updatedAt: this.d.clock.now(),
        };
    await this.d.repos.kyc.upsert(rec);
    return rec;
  }

  async sdkToken(user: User) {
    const hadApplicant = Boolean((await this.d.repos.kyc.byUser(user.id))?.applicantId);
    const applicant = await this.getOrCreateApplicant(user);
    if (hadApplicant && user.kycStatus !== 'approved' && this.d.kyc.repairPlaceholderFixedInfo) {
      await this.d.kyc
        .repairPlaceholderFixedInfo({
          applicantId: applicant.applicantId,
          externalUserId: user.id,
          email: user.email,
        })
        .catch(() => false);
    }
    const levelName = this.d.config.SUMSUB_LEVEL_NAME;
    if (applicant.levelName !== levelName && user.kycStatus !== 'approved') {
      applicant.levelName = levelName;
      applicant.updatedAt = this.d.clock.now();
      await this.d.repos.kyc.upsert(applicant);
    }
    const ttl = this.d.config.SUMSUB_TOKEN_TTL_SECONDS;
    const { token } = await this.d.kyc.createSdkAccessToken({ externalUserId: user.id, levelName, ttlInSecs: ttl });
    return { token, levelName, expiresAt: new Date(this.d.clock.now().getTime() + ttl * 1000) };
  }

  private readonly lastSyncByUser = new Map<string, number>();

  /** Consulta Sumsub directamente cuando el usuario aún no está aprobado (respaldo si el webhook se retrasa o falla). */
  async reconcileFromProvider(user: User): Promise<void> {
    if (user.kycStatus === 'approved') return;
    if (this.d.kyc.isMock || !this.d.kyc.getApplicantProfile) return;
    const nowMs = Date.now();
    const prev = this.lastSyncByUser.get(user.id) ?? 0;
    if (nowMs - prev < 5_000) return;
    this.lastSyncByUser.set(user.id, nowMs);
    try {
      const profile = await this.d.kyc.getApplicantProfile({ externalUserId: user.id });
      if (!profile) return;
      if (profile.reviewAnswer === 'GREEN') {
        await this.applyStatus(user, 'approved', {
          applicantId: profile.applicantId,
          reviewAnswer: 'GREEN',
          rejectLabels: [],
          rejectType: null,
        });
      } else if (profile.reviewAnswer === 'RED' && user.kycStatus !== 'rejected') {
        await this.applyStatus(user, 'rejected', {
          applicantId: profile.applicantId,
          reviewAnswer: 'RED',
          rejectLabels: [],
          rejectType: null,
        });
      }
    } catch (err) {
      this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'sumsub status reconciliation failed');
    }
  }

  async status(user: User) {
    await this.reconcileFromProvider(user);
    const freshUser = (await this.d.repos.users.byId(user.id)) ?? user;
    const rec = await this.d.repos.kyc.byUser(freshUser.id);
    return {
      status: freshUser.kycStatus,
      tier: freshUser.tier,
      ...(rec?.reviewAnswer ? { reviewAnswer: rec.reviewAnswer } : {}),
      ...(rec?.rejectLabels.length ? { rejectLabels: rec.rejectLabels } : {}),
    };
  }

  /** Procesa un webhook de Sumsub ya autenticado por firma. Idempotente. */
  async handleWebhook(rawBody: Buffer | undefined, digest: string | undefined, alg: string | undefined) {
    if (!verifySumsubWebhook(this.webhookSecret, rawBody, digest, alg)) {
      throw new AppError('INVALID_SIGNATURE', 'Firma del webhook inválida');
    }
    let payload: SumsubWebhookPayload;
    try {
      payload = JSON.parse(rawBody!.toString('utf8')) as SumsubWebhookPayload;
    } catch {
      throw new AppError('VALIDATION_ERROR', 'Cuerpo del webhook inválido');
    }
    const status = mapSumsubEvent(payload);
    const user = payload.externalUserId ? await this.d.repos.users.byId(payload.externalUserId) : null;
    if (!user) {
      this.d.logger.warn({ type: payload.type }, 'sumsub webhook for unknown user');
      return { processed: false };
    }
    if (!status) return { processed: false };
    await this.applyStatus(user, status, {
      applicantId: payload.applicantId ?? null,
      reviewAnswer: payload.reviewResult?.reviewAnswer ?? null,
      rejectLabels: payload.reviewResult?.rejectLabels ?? [],
      rejectType: payload.reviewResult?.reviewRejectType ?? null,
    });
    return { processed: true };
  }

  /**
   * Aplica al usuario (en memoria) el nombre verificado por Sumsub en formato Título y devuelve los datos
   * del documento para el registro KYC. Los documentos sintéticos del Sandbox (Mock-Doe) no tocan el nombre.
   */
  static applyVerifiedIdentity(
    user: User,
    profile: KycVerifiedProfile,
  ): { changed: boolean; nameChanged: boolean; doc: VerifiedDoc | null } {
    if (profile.isSandboxMockDocument) return { changed: false, nameChanged: false, doc: null };
    let changed = false;
    // `nameChanged` = cambio material (no solo mayúsculas/tildes): obliga a re-crear el cardholder.
    let nameChanged = false;
    const isCorporate =
      user.accountType === 'business' || Boolean(user.business) || user.collector?.entityType === 'company';
    if (!isCorporate) {
      const first = toTitleCaseName(profile.firstName);
      const last = toTitleCaseName(profile.lastName);
      if (first && first !== user.firstName) {
        changed = true;
        nameChanged = nameChanged || !sameName(first, user.firstName);
        user.firstName = first;
      }
      if (last && last !== user.lastName) {
        changed = true;
        nameChanged = nameChanged || !sameName(last, user.lastName);
        user.lastName = last;
      } else if (!last && first.includes(' ') && ['cuypay', 'neo', 'usuario'].includes(user.lastName.trim().toLowerCase())) {
        changed = true;
        nameChanged = true;
        user.lastName = '';
      }
    }
    return {
      changed,
      nameChanged,
      doc: {
        documentType: profile.documentType ?? null,
        documentNumber: profile.documentNumber ?? null,
        dateOfBirth: profile.birthdate ?? null,
        nationality: profile.nationality ?? null,
      },
    };
  }

  /**
   * Re-sincroniza nombre y documento desde un perfil Sumsub ya consultado (resync admin / migración).
   * Si el nombre cambia, se limpia el cardholder para que la tarjeta se emita con el nombre verificado.
   */
  async syncVerifiedProfile(user: User, profile: KycVerifiedProfile): Promise<{ changed: boolean; nameChanged: boolean }> {
    const now = this.d.clock.now();
    const identity = KycService.applyVerifiedIdentity(user, profile);
    const existing = await this.d.repos.kyc.byUser(user.id);
    if (existing || identity.doc) {
      await this.d.repos.kyc.upsert({
        userId: user.id,
        provider: 'sumsub',
        levelName: this.d.config.SUMSUB_LEVEL_NAME,
        status: user.kycStatus,
        reviewAnswer: profile.reviewAnswer ?? null,
        rejectLabels: [],
        rejectType: null,
        ...(existing ?? {}),
        ...(identity.doc ? { ...identity.doc, profileSyncedAt: now } : {}),
        applicantId: existing?.applicantId ?? profile.applicantId,
        ...(identity.nameChanged ? { providerCardHolderId: null } : {}),
        updatedAt: now,
      });
    }
    if (identity.changed) {
      user.updatedAt = now;
      await this.d.repos.users.update(user);
      await this.d.events.publish({ type: 'customer.updated', userId: user.id });
    }
    return { changed: identity.changed, nameChanged: identity.nameChanged };
  }

  async applyStatus(
    user: User,
    status: User['kycStatus'],
    info: { applicantId: string | null; reviewAnswer: string | null; rejectLabels: string[]; rejectType: string | null },
  ) {
    const now = this.d.clock.now();
    // Un aprobado final no se degrada por eventos tardíos de "pending".
    if (user.kycStatus === 'approved' && status === 'pending') return;
    const existing = await this.d.repos.kyc.byUser(user.id);
    const resolvedApplicantId = info.applicantId ?? existing?.applicantId ?? null;
    let preservedCardHolderId = existing?.providerCardHolderId;
    let verifiedDoc: VerifiedDoc | null = null;

    if (status === 'approved' && this.d.kyc.getApplicantProfile) {
      try {
        const profile = await this.d.kyc.getApplicantProfile({
          applicantId: resolvedApplicantId,
          externalUserId: user.id,
        });
        if (profile) {
          // Sumsub es la fuente de verdad de la identidad: el nombre SIEMPRE se toma del documento verificado.
          const identity = KycService.applyVerifiedIdentity(user, profile);
          if (identity.nameChanged) preservedCardHolderId = null;
          if (identity.doc) verifiedDoc = { ...identity.doc, profileSyncedAt: now };

          const isLive = this.d.config.PROVIDERS_MODE === 'live';
          const isSumsubSandbox = Boolean(this.d.config.SUMSUB_APP_TOKEN?.startsWith('sbx:'));
          const candidateKycEmail =
            profile.verifiedEmailFromKyc ?? (isPlaceholderEmail(user.email) ? profile.email : null);

          if (candidateKycEmail) {
            try {
              const validKycEmail = await assertDeliverableEmail(candidateKycEmail, { isLive });
              const shouldReplaceEmail =
                isPlaceholderEmail(user.email) ||
                (Boolean(profile.verifiedEmailFromKyc) && !isSumsubSandbox && validKycEmail !== user.email.trim().toLowerCase());
              if (shouldReplaceEmail) {
                const owner = await this.d.repos.users.byEmail(validKycEmail);
                if (!owner || owner.id === user.id) {
                  user.email = validKycEmail;
                  preservedCardHolderId = null;
                }
              }
            } catch {
              this.d.logger.warn(
                { userId: user.id, candidateKycEmail },
                'ignoring undeliverable or generic email from sumsub profile',
              );
            }
          }

          if (profile.verifiedPhoneFromKyc && profile.verifiedPhoneFromKyc !== user.phone && !isSumsubSandbox) {
            const owner = await this.d.repos.users.byPhone(profile.verifiedPhoneFromKyc);
            if (!owner || owner.id === user.id) {
              user.phone = profile.verifiedPhoneFromKyc;
              preservedCardHolderId = null;
            }
          }
        }
      } catch (err) {
        this.d.logger.warn({ userId: user.id, err: (err as Error).message }, 'sumsub profile sync skipped on approval');
      }
    }

    await this.d.repos.kyc.upsert({
      // Se conservan los datos del documento verificado entre cambios de estado.
      ...(existing ?? {}),
      ...(verifiedDoc ?? {}),
      userId: user.id,
      provider: 'sumsub',
      applicantId: resolvedApplicantId,
      providerCardHolderId: preservedCardHolderId ?? null,
      levelName: this.d.config.SUMSUB_LEVEL_NAME,
      status,
      reviewAnswer: info.reviewAnswer ?? existing?.reviewAnswer ?? null,
      rejectLabels: info.rejectLabels,
      rejectType: info.rejectType,
      updatedAt: now,
    });

    if (user.collector) user.collector.sumsubStatus = status;
    user.kycStatus = status;
    user.tier = status === 'approved' ? 'full' : 'basic';
    user.updatedAt = now;
    await this.d.repos.users.update(user);
    this.d.logger.info({ userId: user.id, kycStatus: status }, 'kyc status updated');
    await this.d.events.publish({ type: 'kyc.updated', userId: user.id, status: user.kycStatus, tier: user.tier });
  }
}
