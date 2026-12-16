import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';
import type {
  FoxbitCreateSubMemberInput,
  FoxbitDepositRequest,
  FoxbitDepositRequestInput,
  FoxbitGateway,
  FoxbitInternalTransferResult,
  FoxbitSubMember,
  FoxbitVerificationUrlResult,
} from './types.js';

/**
 * Verifica la firma V2 de webhooks de Foxbit (`X-FB-SIGNATURE`).
 * Regla oficial Foxbit: HMAC-SHA256(rawBody, secret) en hex minúsculas comparado en tiempo constante.
 */
export function verifyFoxbitWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secret: string | undefined,
): boolean {
  if (!secret || !signatureHeader) return false;
  const provided = signatureHeader.trim().toLowerCase();
  if (!provided) return false;
  const expected = createHmac('sha256', secret).update(rawBody).digest('hex').toLowerCase();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Rate limiter liviano por ventana deslizante para respetar los límites oficiales de Foxbit:
 * - deposit_requests POST: 30 req / 2s
 * - deposit_requests GET & internal transfers: 6 req / 2s
 * - webhooks / rfq: 2 req / 2s
 */
class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  async acquire(bucket: string, maxRequests: number, windowMs: number): Promise<void> {
    const now = Date.now();
    const list = (this.buckets.get(bucket) ?? []).filter((ts) => now - ts < windowMs);
    if (list.length >= maxRequests) {
      const waitMs = Math.max(20, windowMs - (now - list[0]!) + 10);
      await new Promise((r) => setTimeout(r, waitMs));
      return this.acquire(bucket, maxRequests, windowMs);
    }
    list.push(now);
    this.buckets.set(bucket, list);
  }
}

export interface LiveFoxbitConfig {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  webhookSecret?: string;
  environment?: 'sandbox' | 'production';
  logger: Logger;
  timeoutMs?: number;
}

export class LiveFoxbitGateway implements FoxbitGateway {
  readonly isMock = false;
  readonly environment: 'sandbox' | 'production';
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly webhookSecret?: string;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly limiter = new SlidingWindowRateLimiter();

  constructor(cfg: LiveFoxbitConfig) {
    this.baseUrl = cfg.baseUrl.replace(/\/+$/, '');
    this.apiKey = cfg.apiKey;
    this.apiSecret = cfg.apiSecret;
    this.webhookSecret = cfg.webhookSecret;
    this.environment = cfg.environment ?? (this.baseUrl.includes('sandbox') || this.baseUrl.includes('hml') ? 'sandbox' : 'production');
    this.logger = cfg.logger;
    this.timeoutMs = cfg.timeoutMs ?? 15_000;
  }

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    return verifyFoxbitWebhookSignature(rawBody, signatureHeader, this.webhookSecret);
  }

  private sign(timestamp: string, method: string, path: string, bodyString: string): string {
    const prehash = `${timestamp}${method.toUpperCase()}${path}${bodyString}`;
    return createHmac('sha256', this.apiSecret).update(prehash).digest('hex');
  }

  private async request<T>(opts: {
    method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    path: string;
    body?: unknown;
    extraHeaders?: Record<string, string>;
    rateBucket?: { name: string; max: number; windowMs: number };
    allow404?: boolean;
  }): Promise<T | null> {
    if (opts.rateBucket) {
      await this.limiter.acquire(opts.rateBucket.name, opts.rateBucket.max, opts.rateBucket.windowMs);
    }

    const url = `${this.baseUrl}${opts.path}`;
    const parsed = new URL(url);
    const fullPath = `${parsed.pathname}${parsed.search}`;
    const bodyString = opts.body === undefined ? '' : JSON.stringify(opts.body);
    const timestamp = String(Date.now());
    const signature = this.sign(timestamp, opts.method, fullPath, bodyString);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-FB-ACCESS-KEY': this.apiKey,
      'X-FB-ACCESS-TIMESTAMP': timestamp,
      'X-FB-ACCESS-SIGNATURE': signature,
      ...(opts.extraHeaders ?? {}),
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await fetch(url, {
        method: opts.method,
        headers,
        body: opts.body === undefined ? undefined : bodyString,
        signal: controller.signal,
      });

      if (res.status === 404 && opts.allow404) return null;

      const text = await res.text();
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { rawText: text };
        }
      }

      if (!res.ok) {
        this.logger.warn(
          { provider: 'foxbit', env: this.environment, method: opts.method, path: opts.path, status: res.status },
          'foxbit api error',
        );
        const errObj = data as { error?: { message?: string; code?: string | number }; message?: string } | null;
        const msg = errObj?.error?.message ?? errObj?.message ?? `Error Foxbit HTTP ${res.status}`;
        throw new AppError('PROVIDER_ERROR', msg, {
          provider: 'foxbit',
          status: res.status,
          code: errObj?.error?.code ?? null,
        });
      }

      return data as T;
    } catch (err) {
      if (err instanceof AppError) throw err;
      this.logger.error({ provider: 'foxbit', path: opts.path, err }, 'foxbit network error');
      throw new AppError('PROVIDER_ERROR', 'No se pudo comunicar con Foxbit en este momento');
    } finally {
      clearTimeout(timer);
    }
  }

  private normalizeSubMember(raw: Record<string, unknown>): FoxbitSubMember {
    const data = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>;
    return {
      sn: String(data.sn ?? data.sub_member_sn ?? ''),
      externalId: String(data.external_id ?? ''),
      email: String(data.email ?? ''),
      status: String(data.status ?? 'ACTIVE'),
      kycLevel: String(data.kyc_level ?? data.level ?? 'UNVERIFIED'),
      raw,
    };
  }

  async createSubMember(input: FoxbitCreateSubMemberInput): Promise<FoxbitSubMember> {
    const cleanTaxId = input.taxIdNumber.replace(/\D/g, '');
    const cleanPhone = input.phoneNumber?.replace(/\D/g, '');
    const payload = {
      email: input.email,
      external_id: input.externalId,
      id_document: {
        tax_id_number: cleanTaxId,
        name: input.name,
        birth_date: input.birthDate,
        ...(cleanPhone ? { phone_number: cleanPhone } : {}),
        is_pep: Boolean(input.isPep),
        is_us_person: Boolean(input.isUsPerson),
        address: {
          zip_code: input.address.zipCode.replace(/\D/g, ''),
          street: input.address.street,
          number: input.address.number,
          ...(input.address.complement ? { complement: input.address.complement } : {}),
          neighborhood: input.address.neighborhood,
          city: input.address.city,
          state: input.address.state.toUpperCase(),
          country: (input.address.country ?? 'BR').toUpperCase(),
        },
      },
    };

    const res = await this.request<Record<string, unknown>>({
      method: 'POST',
      path: '/sub_member',
      body: payload,
      rateBucket: { name: 'sub_member_write', max: 6, windowMs: 2_000 },
    });
    return this.normalizeSubMember(res ?? {});
  }

  async updateSubMember(
    subMemberSn: string,
    patch: { isPep?: boolean; isUsPerson?: boolean; usPersonNumber?: string | null },
  ): Promise<FoxbitSubMember> {
    const res = await this.request<Record<string, unknown>>({
      method: 'PUT',
      path: `/sub_member/${encodeURIComponent(subMemberSn)}`,
      body: {
        id_document: {
          ...(patch.isPep !== undefined ? { is_pep: patch.isPep } : {}),
          ...(patch.isUsPerson !== undefined ? { is_us_person: patch.isUsPerson } : {}),
          ...(patch.isUsPerson && patch.usPersonNumber ? { us_person_number: patch.usPersonNumber } : {}),
        },
      },
      rateBucket: { name: 'sub_member_write', max: 6, windowMs: 2_000 },
    });
    return this.normalizeSubMember(res ?? {});
  }

  async submitKycMetadata(subMemberSn: string, metadata: Record<string, unknown>): Promise<{ synced: boolean }> {
    try {
      await this.request<Record<string, unknown>>({
        method: 'POST',
        path: `/sub_member/${encodeURIComponent(subMemberSn)}/documents/docless`,
        body: metadata,
        rateBucket: { name: 'sub_member_kyc', max: 6, windowMs: 2_000 },
      });
      return { synced: true };
    } catch (err) {
      // Si Docless aún no está habilitado en la cuenta Foxbit, dejamos el registro guardado para revisión manual.
      this.logger.warn({ subMemberSn, err }, 'foxbit docless kyc sync skipped (not enabled or pending)');
      return { synced: false };
    }
  }

  async getSubMember(subMemberSn: string): Promise<FoxbitSubMember | null> {
    const res = await this.request<Record<string, unknown>>({
      method: 'GET',
      path: `/sub_member/${encodeURIComponent(subMemberSn)}`,
      rateBucket: { name: 'sub_member_read', max: 6, windowMs: 2_000 },
      allow404: true,
    });
    return res ? this.normalizeSubMember(res) : null;
  }

  async getSubMemberByExternalId(externalId: string): Promise<FoxbitSubMember | null> {
    const res = await this.request<Record<string, unknown>>({
      method: 'GET',
      path: `/sub_member/by_external_id/${encodeURIComponent(externalId)}`,
      rateBucket: { name: 'sub_member_read', max: 6, windowMs: 2_000 },
      allow404: true,
    });
    return res ? this.normalizeSubMember(res) : null;
  }

  async getVerificationUrl(subMemberSn: string): Promise<FoxbitVerificationUrlResult> {
    const res = await this.request<Record<string, unknown>>({
      method: 'GET',
      path: `/sub_member/${encodeURIComponent(subMemberSn)}/verification_url`,
      rateBucket: { name: 'sub_member_kyc', max: 6, windowMs: 2_000 },
    });
    const data = ((res?.data && typeof res.data === 'object' ? res.data : res) ?? {}) as Record<string, unknown>;
    const url = String(data.url ?? data.verification_url ?? '');
    if (!url) {
      throw new AppError('PROVIDER_ERROR', 'Foxbit no devolvió un enlace de verificación KYC');
    }
    return {
      url,
      expiresAt: data.expires_at ? String(data.expires_at) : null,
      raw: res,
    };
  }

  async createPixDepositRequest(input: FoxbitDepositRequestInput): Promise<FoxbitDepositRequest> {
    const res = await this.request<Record<string, unknown>>({
      method: 'POST',
      path: `/sub_member/${encodeURIComponent(input.subMemberSn)}/deposit_requests`,
      body: {
        amount: input.amountBrl,
        payment_rail: 'PIX',
      },
      extraHeaders: {
        'X-Idempotent': input.idempotencyKey,
      },
      rateBucket: { name: 'deposit_requests_post', max: 30, windowMs: 2_000 },
    });
    return this.normalizeDepositRequest(res ?? {});
  }

  async getPixDepositRequest(subMemberSn: string, requestId: string): Promise<FoxbitDepositRequest | null> {
    const res = await this.request<Record<string, unknown>>({
      method: 'GET',
      path: `/sub_member/${encodeURIComponent(subMemberSn)}/deposit_requests/${encodeURIComponent(requestId)}`,
      rateBucket: { name: 'deposit_requests_get', max: 6, windowMs: 2_000 },
      allow404: true,
    });
    return res ? this.normalizeDepositRequest(res) : null;
  }

  private normalizeDepositRequest(raw: Record<string, unknown>): FoxbitDepositRequest {
    const data = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>;
    return {
      id: String(data.id ?? ''),
      status: String(data.status ?? 'ACTIVE'),
      amount: String(data.amount ?? '0'),
      qrCode: data.qr_code ? String(data.qr_code) : null,
      copyPaste: data.copy_paste ? String(data.copy_paste) : null,
      expiresAt: data.expires_at ? String(data.expires_at) : null,
      depositSn: data.deposit_sn ? String(data.deposit_sn) : null,
      endToEndId: data.end_to_end_id ? String(data.end_to_end_id) : null,
      rejectionReason: data.rejection_reason ? String(data.rejection_reason) : null,
      raw,
    };
  }

  async internalCashOutToRoot(input: {
    subMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult> {
    const res = await this.request<Record<string, unknown>>({
      method: 'POST',
      path: `/sub_member/${encodeURIComponent(input.subMemberSn)}/internal_cash_out`,
      body: {
        currency_symbol: input.currencySymbol,
        amount: input.amount,
      },
      rateBucket: { name: 'internal_transfer', max: 6, windowMs: 2_000 },
    });
    const data = ((res?.data && typeof res.data === 'object' ? res.data : res) ?? {}) as Record<string, unknown>;
    return {
      transferId: String(data.id ?? data.sn ?? data.transfer_id ?? ''),
      status: String(data.status ?? 'COMPLETED'),
      raw: res,
    };
  }

  async internalTransferBetweenSubMembers(input: {
    originSubMemberSn: string;
    targetSubMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult> {
    const res = await this.request<Record<string, unknown>>({
      method: 'POST',
      path: `/sub_member/${encodeURIComponent(input.originSubMemberSn)}/internal_transfers`,
      body: {
        target_sn: input.targetSubMemberSn,
        currency_symbol: input.currencySymbol,
        amount: input.amount,
      },
      rateBucket: { name: 'internal_transfer', max: 6, windowMs: 2_000 },
    });
    const data = ((res?.data && typeof res.data === 'object' ? res.data : res) ?? {}) as Record<string, unknown>;
    return {
      transferId: String(data.id ?? data.sn ?? data.transfer_id ?? ''),
      status: String(data.status ?? 'COMPLETED'),
      raw: res,
    };
  }

  async healthCheck(): Promise<void> {
    await this.request({
      method: 'GET',
      path: '/sub_members?page_size=1',
      rateBucket: { name: 'sub_member_read', max: 6, windowMs: 2_000 },
    });
  }
}
