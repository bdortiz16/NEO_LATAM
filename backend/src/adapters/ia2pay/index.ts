import { createHmac, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';

export interface Ia2PayQuote {
  coin: 'USDT' | 'BRL1';
  operation: 'buy' | 'sell';
  priceBrl: number;
  fiat: 'BRL';
}

export interface Ia2PayPayer {
  payerName: string | null;
  payerDocument: string | null;
  payerBankIspb: string | null;
  endToEndId: string | null;
  amountBrl: number | null;
}

export interface Ia2PayOrder {
  orderId: string;
  idempotencyKey: string | null;
  type: string;
  coin: string;
  fiat: string;
  fiatAmountBrl: number;
  cryptoAmount: number;
  status: string;
  pixCode: string | null;
  walletAddress: string | null;
  transactionHash: string | null;
  payers: Ia2PayPayer[];
  creationDate: string | null;
  closeTime: string | null;
  raw: unknown;
}

export interface Ia2PayGateway {
  healthCheck(): Promise<{ status: string; version: string }>;
  getQuote(coin: 'USDT' | 'BRL1', operation: 'buy' | 'sell'): Promise<Ia2PayQuote>;
  createReceivePixOrder(input: {
    idempotencyKey: string;
    fiatAmountBrl: number;
    coin?: 'USDT';
  }): Promise<Ia2PayOrder>;
  getOrder(orderId: string): Promise<Ia2PayOrder | null>;
  listOrders?(page?: number, limit?: number): Promise<Ia2PayOrder[]>;
  cancelOrder(orderId: string): Promise<Ia2PayOrder | null>;
}

const IA2PAY_COMPLETED = ['completed', 'complete', 'paid', 'finished', 'settled', 'closed', 'success', 'successful'];
/**
 * Estados que SOLO existen cuando el PIX ya fue pagado (lista cerrada y exacta, nunca por coincidencia parcial):
 * «payment confirmed» (documentado por Ia2Pay) y «retrieving crypto» (observado en órdenes reales ya pagadas).
 */
const IA2PAY_PIX_PAID = ['payment_confirmed', 'payment_received', 'retrieving_crypto'];

function ia2payKey(raw: string | null | undefined): string {
  return (raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** ¿Ia2Pay confirma que el PIX fue pagado? Coincidencia exacta: ante un estado desconocido NO se acredita. */
export function isIa2PayOrderPaid(raw: string | null | undefined): boolean {
  const s = ia2payKey(raw);
  return IA2PAY_COMPLETED.includes(s) || IA2PAY_PIX_PAID.includes(s);
}

const BACEN_E2E_RE = /^E[0-9A-Za-z]{20,64}$/;

/**
 * En Ia2Pay 2.0.0 una orden ReceivePix pagada puede permanecer en `Processing` mientras se envía el USDT on-chain,
 * pero ya incluye en `payers[]` el `end_to_end_id` real emitido por el Banco Central de Brasil (SPI/PIX).
 * Solo acredita en `processing` si existe un E2E válido y (si reporta montos) cubre el valor esperado.
 */
export function isIa2PayRemoteOrderPaid(order: Ia2PayOrder): boolean {
  if (isIa2PayOrderPaid(order.status)) return true;
  if (normalizeIa2PayOrderStatus(order.status) !== 'processing') return false;
  const validPayers = order.payers.filter((p) => Boolean(p.endToEndId && BACEN_E2E_RE.test(p.endToEndId.trim())));
  if (validPayers.length === 0) return false;
  const reportedAmounts = validPayers.map((p) => p.amountBrl).filter((v): v is number => typeof v === 'number' && v > 0);
  if (reportedAmounts.length > 0 && Number.isFinite(order.fiatAmountBrl) && order.fiatAmountBrl > 0) {
    const paidSum = reportedAmounts.reduce((acc, v) => acc + v, 0);
    if (paidSum + 0.01 < order.fiatAmountBrl * 0.99) return false;
  }
  return true;
}

/** Normaliza el estado textual de Ia2Pay a estados internos de Neo (solo para mostrar; acreditar usa `isIa2PayOrderPaid`). */
export function normalizeIa2PayOrderStatus(
  raw: string | null | undefined,
): 'open' | 'processing' | 'completed' | 'canceled' | 'expired' | 'failed' {
  const s = ia2payKey(raw);
  if (IA2PAY_COMPLETED.includes(s)) return 'completed';
  if (IA2PAY_PIX_PAID.includes(s)) return 'processing';
  if (s === 'processing' || s === 'confirming' || s === 'in_progress' || s === 'sending' || s.includes('retrieving') || s.includes('awaiting_crypto')) {
    return 'processing';
  }
  if (s.includes('cancel')) return 'canceled';
  if (s.includes('expir')) return 'expired';
  if (s === 'failed' || s === 'rejected' || s === 'error') return 'failed';
  return 'open';
}

export function signIa2PayRequest(input: {
  method: string;
  path: string;
  timestampMs: string;
  rawBody: string;
  apiSecret: string;
}): string {
  const payload = `${input.method.toUpperCase()}${input.path}${input.timestampMs}${input.rawBody}`;
  return createHmac('sha256', input.apiSecret).update(payload, 'utf8').digest('hex');
}

export interface LiveIa2PayOptions {
  baseUrl: string;
  apiKey: string;
  apiSecret: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** TTL de caché compartido entre `listOrders` y `getOrder` para no exceder 30 req/min (default 5 s). */
  orderCacheTtlMs?: number;
  /** Intervalo mínimo entre consultas individuales `GET /orders/{id}` cuando una orden pagada aún viene sin `payers[]` (default 20 s). */
  detailCooldownMs?: number;
  now?: () => number;
}

interface CachedIa2PayOrder {
  order: Ia2PayOrder;
  cachedAt: number;
  fromDetail: boolean;
}

export class LiveIa2PayGateway implements Ia2PayGateway {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly orderCacheTtlMs: number;
  private readonly detailCooldownMs: number;
  private readonly now: () => number;
  private readonly orderCache = new Map<string, CachedIa2PayOrder>();
  private readonly lastDetailFetchAt = new Map<string, number>();
  private readonly inFlightGetOrder = new Map<string, Promise<Ia2PayOrder | null>>();
  private readonly inFlightListOrders = new Map<string, Promise<Ia2PayOrder[]>>();
  private rateLimitedUntilMs = 0;

  constructor(private readonly opts: LiveIa2PayOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.apiKey = opts.apiKey.trim();
    this.apiSecret = opts.apiSecret.trim();
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 12_000;
    this.orderCacheTtlMs = opts.orderCacheTtlMs ?? 5_000;
    this.detailCooldownMs = opts.detailCooldownMs ?? 20_000;
    this.now = opts.now ?? (() => Date.now());
  }

  private cacheOrder(order: Ia2PayOrder, fromDetail: boolean, nowMs: number): Ia2PayOrder {
    if (this.orderCache.size > 400) {
      for (const [k, entry] of this.orderCache) {
        if (nowMs - entry.cachedAt > 60_000) this.orderCache.delete(k);
      }
      if (this.orderCache.size > 400) this.orderCache.clear();
    }
    const existing = order.orderId ? this.orderCache.get(order.orderId) : undefined;
    // Un listado paginado sin `payers[]` nunca debe sobreescribir `payers[]` ya obtenidos del detalle.
    const merged: Ia2PayOrder =
      !fromDetail && existing && existing.order.payers.length > 0 && order.payers.length === 0
        ? { ...order, payers: existing.order.payers }
        : order;
    const entry: CachedIa2PayOrder = {
      order: merged,
      cachedAt: nowMs,
      fromDetail: fromDetail || Boolean(existing?.fromDetail && merged.payers.length > 0),
    };
    if (merged.orderId) this.orderCache.set(merged.orderId, entry);
    if (merged.idempotencyKey && merged.idempotencyKey !== merged.orderId) {
      this.orderCache.set(merged.idempotencyKey, entry);
    }
    return merged;
  }

  private async request(
    method: 'GET' | 'POST' | 'DELETE' | 'PATCH',
    subPath: string,
    opts: { query?: string; body?: unknown; allowNotFound?: boolean; auth?: boolean } = {},
  ): Promise<{ status: number; data: unknown }> {
    const signPath = `/v2/crypto_api${subPath}`;
    const url = `${this.baseUrl}${signPath}${opts.query ? `?${opts.query}` : ''}`;
    const rawBody = opts.body !== undefined ? JSON.stringify(opts.body) : '';
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    if (opts.auth !== false) {
      const timestampMs = String(this.now());
      headers.Authorization = `Bearer ${this.apiKey}`;
      headers['X-Timestamp'] = timestampMs;
      headers['X-Signature'] = signIa2PayRequest({
        method,
        path: signPath,
        timestampMs,
        rawBody,
        apiSecret: this.apiSecret,
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: opts.body !== undefined ? rawBody : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      throw new AppError('PROVIDER_ERROR', 'Ia2Pay no responde en este momento. Intenta de nuevo en unos segundos.', {
        provider: 'ia2pay',
        cause: (err as Error).message,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { rawText: text };
      }
    }

    if (res.ok || (opts.allowNotFound && res.status === 404)) {
      return { status: res.status, data };
    }

    if (res.status === 429) {
      const retryAfterRaw = res.headers?.get?.('retry-after');
      const retrySec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
      const waitMs = Number.isFinite(retrySec) && retrySec > 0 ? Math.min(60_000, Math.max(5_000, retrySec * 1_000)) : 15_000;
      this.rateLimitedUntilMs = Math.max(this.rateLimitedUntilMs, this.now() + waitMs);
    }

    const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const code = typeof obj.code === 'string' ? obj.code : null;
    const message =
      (typeof obj.error === 'string' && obj.error) ||
      (typeof obj.msg === 'string' && obj.msg) ||
      `Error del proveedor Ia2Pay (HTTP ${res.status})`;

    this.opts.logger.warn({ method, signPath, status: res.status, code, message }, 'ia2pay api error');

    if (res.status === 400 || res.status === 422) {
      throw new AppError('VALIDATION_ERROR', message, { provider: 'ia2pay', status: res.status, code });
    }
    if (res.status === 403) {
      throw new AppError('PROVIDER_ERROR', message, { provider: 'ia2pay', status: res.status, code });
    }
    throw new AppError('PROVIDER_ERROR', message, { provider: 'ia2pay', status: res.status, code });
  }

  private static parseSinglePayer(item: unknown, allowGenericKeys = true): Ia2PayPayer | null {
    if (!item || typeof item !== 'object') return null;
    const raw = item as Record<string, unknown>;
    const nested =
      raw.payer && typeof raw.payer === 'object'
        ? (raw.payer as Record<string, unknown>)
        : raw.pagador && typeof raw.pagador === 'object'
          ? (raw.pagador as Record<string, unknown>)
          : null;
    const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const idStr = (v: unknown) =>
      typeof v === 'string' && v.trim()
        ? v.trim()
        : typeof v === 'number' && Number.isFinite(v)
          ? String(v)
          : null;
    const pickStr = (...vals: unknown[]) => {
      for (const v of vals) {
        const s = str(v);
        if (s) return s;
      }
      return null;
    };
    const pickId = (...vals: unknown[]) => {
      for (const v of vals) {
        const s = idStr(v);
        if (s) return s;
      }
      return null;
    };
    const payerName = allowGenericKeys
      ? pickStr(
          raw.payer_name,
          raw.payerName,
          raw.nome_pagador,
          raw.name,
          raw.nome,
          raw.full_name,
          raw.fullName,
          nested?.payer_name,
          nested?.payerName,
          nested?.nome_pagador,
          nested?.name,
          nested?.nome,
          nested?.full_name,
        )
      : pickStr(
          raw.payer_name,
          raw.payerName,
          raw.nome_pagador,
          nested?.payer_name,
          nested?.payerName,
          nested?.nome_pagador,
          nested?.name,
          nested?.nome,
          nested?.full_name,
        );
    const payerDocument = allowGenericKeys
      ? pickId(
          raw.payer_document,
          raw.payerDocument,
          raw.documento_pagador,
          raw.document,
          raw.documento,
          raw.document_number,
          raw.documentNumber,
          raw.tax_id,
          raw.taxid,
          raw.cpf_cnpj,
          raw.cpf,
          raw.cnpj,
          nested?.payer_document,
          nested?.documento_pagador,
          nested?.document,
          nested?.documento,
          nested?.document_number,
          nested?.cpf_cnpj,
          nested?.cpf,
          nested?.cnpj,
        )
      : pickId(
          raw.payer_document,
          raw.payerDocument,
          raw.documento_pagador,
          nested?.payer_document,
          nested?.documento_pagador,
          nested?.document,
          nested?.documento,
          nested?.document_number,
          nested?.cpf_cnpj,
          nested?.cpf,
          nested?.cnpj,
        );
    const payerBankIspb = allowGenericKeys
      ? pickId(
          raw.payer_bank_ispb,
          raw.payerBankIspb,
          raw.bank_ispb,
          raw.bankIspb,
          raw.ispb,
          nested?.payer_bank_ispb,
          nested?.bank_ispb,
          nested?.ispb,
        )
      : pickId(raw.payer_bank_ispb, raw.payerBankIspb, nested?.payer_bank_ispb, nested?.bank_ispb, nested?.ispb);
    const endToEndId = pickStr(
      raw.end_to_end_id,
      raw.endToEndId,
      raw.e2e_id,
      raw.e2eId,
      raw.e2e,
      raw.end_to_end,
      nested?.end_to_end_id,
      nested?.endToEndId,
      nested?.e2e_id,
      nested?.e2eId,
    );
    const amtRaw = raw.amount ?? raw.amount_brl ?? raw.value ?? raw.valor;
    const amtNum = amtRaw !== undefined && amtRaw !== null ? Number(amtRaw) : NaN;
    if (!payerName && !payerDocument && !payerBankIspb && !endToEndId) return null;
    return {
      payerName,
      payerDocument,
      payerBankIspb,
      endToEndId,
      amountBrl: Number.isFinite(amtNum) && amtNum > 0 ? amtNum : null,
    };
  }

  private static parsePayers(d: Record<string, unknown>): Ia2PayPayer[] {
    const out: Ia2PayPayer[] = [];
    const listCandidates = [
      d.payers,
      d.pix_payers,
      d.payments,
      d.pix_payments,
      d.pix_payment,
      d.pix,
      d.pagadores,
      d.pagador,
      d.details,
    ];
    for (const rawCandidate of listCandidates) {
      let candidate = rawCandidate;
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
          try {
            candidate = JSON.parse(trimmed);
          } catch {
            candidate = null;
          }
        }
      }
      if (Array.isArray(candidate)) {
        for (const item of candidate) {
          const parsed = LiveIa2PayGateway.parseSinglePayer(item, true);
          if (parsed) out.push(parsed);
        }
      } else if (candidate && typeof candidate === 'object') {
        const parsed = LiveIa2PayGateway.parseSinglePayer(candidate, true);
        if (parsed) out.push(parsed);
      }
      if (out.length > 0) return out;
    }
    if (d.payer && typeof d.payer === 'object') {
      const parsed = LiveIa2PayGateway.parseSinglePayer(d.payer, true);
      if (parsed) out.push(parsed);
    }
    if (out.length === 0) {
      const topLevel = LiveIa2PayGateway.parseSinglePayer(d, false);
      if (topLevel) out.push(topLevel);
    }
    return out;
  }

  private static toOrder(raw: Record<string, unknown>): Ia2PayOrder {
    const d = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>;
    const txHash = typeof d.transaction_hash === 'string' && d.transaction_hash.trim() ? d.transaction_hash.trim() : null;
    return {
      orderId: String(d.order_id ?? d.id ?? ''),
      idempotencyKey: typeof d.idempotency_key === 'string' ? d.idempotency_key : null,
      type: typeof d.type === 'string' ? d.type : 'ReceivePix',
      coin: typeof d.coin === 'string' ? d.coin : 'USDT',
      fiat: typeof d.fiat === 'string' ? d.fiat : 'BRL',
      fiatAmountBrl: Number(d.fiat_amount ?? 0),
      cryptoAmount: Number(d.crypto_amount ?? 0),
      status: typeof d.status === 'string' ? d.status : 'Open',
      pixCode: typeof d.pix_code === 'string' ? d.pix_code : null,
      walletAddress: typeof d.wallet_address === 'string' ? d.wallet_address : null,
      transactionHash: txHash,
      payers: LiveIa2PayGateway.parsePayers(d),
      creationDate: typeof d.creation_date === 'string' ? d.creation_date : null,
      closeTime: typeof d.close_time === 'string' ? d.close_time : null,
      raw,
    };
  }

  async healthCheck(): Promise<{ status: string; version: string }> {
    const { data } = await this.request('GET', '/health', { auth: false });
    const d = (data ?? {}) as Record<string, unknown>;
    return { status: String(d.status ?? 'unknown'), version: String(d.version ?? '') };
  }

  async getQuote(coin: 'USDT' | 'BRL1', operation: 'buy' | 'sell'): Promise<Ia2PayQuote> {
    const query = new URLSearchParams({ coin, operation }).toString();
    const { data } = await this.request('GET', '/quotes', { query });
    const d = ((data as Record<string, unknown>)?.data ?? data ?? {}) as Record<string, unknown>;
    const price = Number(d.price ?? 0);
    if (!Number.isFinite(price) || price <= 0) {
      throw new AppError('PROVIDER_ERROR', 'Ia2Pay no devolvió una cotización válida.', { provider: 'ia2pay' });
    }
    return { coin, operation, priceBrl: price, fiat: 'BRL' };
  }

  async createReceivePixOrder(input: {
    idempotencyKey: string;
    fiatAmountBrl: number;
    coin?: 'USDT';
  }): Promise<Ia2PayOrder> {
    const { data } = await this.request('POST', '/orders/receivepix', {
      body: {
        idempotencyKey: input.idempotencyKey,
        fiatAmount: Number(input.fiatAmountBrl.toFixed(2)),
        coin: input.coin ?? 'USDT',
      },
    });
    const order = LiveIa2PayGateway.toOrder((data ?? {}) as Record<string, unknown>);
    if (!order.orderId || !order.pixCode) {
      throw new AppError('PROVIDER_ERROR', 'Ia2Pay no devolvió código PIX para la orden.', { provider: 'ia2pay' });
    }
    return order;
  }

  async getOrder(orderId: string): Promise<Ia2PayOrder | null> {
    const key = orderId.trim();
    if (!key) return null;
    const nowMs = this.now();
    const cached = this.orderCache.get(key);
    if (cached) {
      if (nowMs < this.rateLimitedUntilMs) return cached.order;
      const ageMs = nowMs - cached.cachedAt;
      const expectsPayers =
        isIa2PayRemoteOrderPaid(cached.order) || normalizeIa2PayOrderStatus(cached.order.status) === 'processing';
      const hasCompletePayer = cached.order.payers.some(
        (p) => Boolean(p.payerName && p.payerDocument && p.endToEndId),
      );
      const needsDetailCheck = !cached.fromDetail && expectsPayers && !hasCompletePayer;
      if (ageMs < this.orderCacheTtlMs) {
        if (!needsDetailCheck) return cached.order;
        const lastDetail = this.lastDetailFetchAt.get(key) ?? 0;
        if (nowMs - lastDetail < this.detailCooldownMs) return cached.order;
      } else if (
        cached.fromDetail &&
        expectsPayers &&
        !hasCompletePayer &&
        nowMs - (this.lastDetailFetchAt.get(key) ?? cached.cachedAt) < this.detailCooldownMs
      ) {
        return cached.order;
      }
    }

    if (nowMs < this.rateLimitedUntilMs) {
      throw new AppError('PROVIDER_ERROR', 'Rate limit exceeded. Please try again later.', {
        provider: 'ia2pay',
        status: 429,
        code: 'RATE_LIMITED_COOLDOWN',
      });
    }

    const existing = this.inFlightGetOrder.get(key);
    if (existing) return existing;

    const promise = (async (): Promise<Ia2PayOrder | null> => {
      const { status, data } = await this.request('GET', `/orders/${encodeURIComponent(key)}`, { allowNotFound: true });
      this.lastDetailFetchAt.set(key, this.now());
      if (status === 404 || !data || typeof data !== 'object') return null;
      const parsed = LiveIa2PayGateway.toOrder(data as Record<string, unknown>);
      return this.cacheOrder(parsed, true, this.now());
    })().finally(() => {
      this.inFlightGetOrder.delete(key);
    });
    this.inFlightGetOrder.set(key, promise);
    return promise;
  }

  async listOrders(page = 1, limit = 50): Promise<Ia2PayOrder[]> {
    const safePage = Math.max(1, Math.floor(page));
    const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
    const cacheKey = `${safePage}:${safeLimit}`;
    if (this.now() < this.rateLimitedUntilMs) {
      throw new AppError('PROVIDER_ERROR', 'Rate limit exceeded. Please try again later.', {
        provider: 'ia2pay',
        status: 429,
        code: 'RATE_LIMITED_COOLDOWN',
      });
    }
    const existing = this.inFlightListOrders.get(cacheKey);
    if (existing) return existing;

    const query = new URLSearchParams({
      page: String(safePage),
      limit: String(safeLimit),
    }).toString();

    const promise = (async (): Promise<Ia2PayOrder[]> => {
      const { data } = await this.request('GET', '/orders', { query });
      const root = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      const inner = (root.data && typeof root.data === 'object' ? root.data : root) as Record<string, unknown>;
      const rawList = Array.isArray(inner.orders)
        ? inner.orders
        : Array.isArray(root.orders)
          ? root.orders
          : Array.isArray(root.data)
            ? root.data
            : Array.isArray(data)
              ? data
              : [];
      const nowMs = this.now();
      return rawList
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => this.cacheOrder(LiveIa2PayGateway.toOrder(item), false, nowMs));
    })().finally(() => {
      this.inFlightListOrders.delete(cacheKey);
    });
    this.inFlightListOrders.set(cacheKey, promise);
    return promise;
  }

  async cancelOrder(orderId: string): Promise<Ia2PayOrder | null> {
    const { status, data } = await this.request('DELETE', `/orders/${encodeURIComponent(orderId)}`, { allowNotFound: true });
    this.orderCache.delete(orderId.trim());
    if (status === 404 || !data || typeof data !== 'object') return null;
    return LiveIa2PayGateway.toOrder(data as Record<string, unknown>);
  }
}

/** Implementación simulada para pruebas automatizadas y entorno local sin llaves Ia2Pay. */
export class MockIa2PayGateway implements Ia2PayGateway {
  readonly orders = new Map<string, Ia2PayOrder>();
  priceBrlPerUsdt = 5.5;

  async healthCheck(): Promise<{ status: string; version: string }> {
    return { status: 'healthy', version: '2.0-mock' };
  }

  async getQuote(coin: 'USDT' | 'BRL1', operation: 'buy' | 'sell'): Promise<Ia2PayQuote> {
    return { coin, operation, priceBrl: this.priceBrlPerUsdt, fiat: 'BRL' };
  }

  async createReceivePixOrder(input: {
    idempotencyKey: string;
    fiatAmountBrl: number;
    coin?: 'USDT';
  }): Promise<Ia2PayOrder> {
    const existing = [...this.orders.values()].find((o) => o.idempotencyKey === input.idempotencyKey);
    if (existing) return { ...existing };
    const orderId = `ia2_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const amt = Number(input.fiatAmountBrl.toFixed(2));
    const cryptoAmount = Number((amt / this.priceBrlPerUsdt).toFixed(6));
    const pixCode = `00020126580014br.gov.bcb.pix0136${orderId}5204000053039865406${amt.toFixed(2)}5802BR5910NEO LATAM6009SAO PAULO6304ABCD`;
    const order: Ia2PayOrder = {
      orderId,
      idempotencyKey: input.idempotencyKey,
      type: 'ReceivePix',
      coin: input.coin ?? 'USDT',
      fiat: 'BRL',
      fiatAmountBrl: amt,
      cryptoAmount,
      status: 'Open',
      pixCode,
      walletAddress: null,
      transactionHash: null,
      payers: [],
      creationDate: new Date().toISOString(),
      closeTime: null,
      raw: { mock: true },
    };
    this.orders.set(orderId, order);
    return { ...order, payers: [...order.payers] };
  }

  async getOrder(orderId: string): Promise<Ia2PayOrder | null> {
    const o = this.orders.get(orderId);
    return o ? { ...o, payers: [...o.payers] } : null;
  }

  async listOrders(page = 1, limit = 50): Promise<Ia2PayOrder[]> {
    const p = Math.max(1, Math.floor(page));
    const l = Math.max(1, Math.floor(limit));
    return [...this.orders.values()]
      .reverse()
      .slice((p - 1) * l, p * l)
      .map((o) => ({ ...o, payers: [...o.payers] }));
  }

  async cancelOrder(orderId: string): Promise<Ia2PayOrder | null> {
    const o = this.orders.get(orderId);
    if (!o) return null;
    o.status = 'Canceled';
    return { ...o, payers: [...o.payers] };
  }

  /** Helper para tests: simula que el cliente pagó el PIX en Brasil y Ia2Pay completó la orden. */
  markOrderPaid(
    orderId: string,
    opts?: { payers?: Ia2PayPayer[]; transactionHash?: string | null },
  ): Ia2PayOrder | null {
    const o = this.orders.get(orderId);
    if (!o) return null;
    o.status = 'Completed';
    o.closeTime = new Date().toISOString();
    if (opts?.payers) o.payers = opts.payers;
    if (opts?.transactionHash !== undefined) o.transactionHash = opts.transactionHash;
    return { ...o, payers: [...o.payers] };
  }
}
