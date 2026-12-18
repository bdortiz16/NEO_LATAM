import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';

export interface CulqiCreateOrderInput {
  amountPenMinor: number;
  description: string;
  orderNumber: string;
  expirationEpochSec: number;
  clientDetails: {
    firstName: string;
    lastName: string;
    email: string;
    phoneNumber: string;
  };
  metadata?: Record<string, string>;
}

export interface CulqiOrderResult {
  orderId: string;
  orderNumber: string;
  amountPenMinor: number;
  currencyCode: string;
  state: string;
  paymentCode: string | null;
  expirationDate: number | null;
  paidAt: number | null;
  raw?: unknown;
}

export interface CulqiCreateChargeInput {
  amountPenMinor: number;
  email: string;
  sourceId: string;
  description: string;
  metadata?: Record<string, string>;
}

export interface CulqiChargeResult {
  chargeId: string;
  amountPenMinor: number;
  currencyCode: string;
  email: string;
  paid: boolean;
  outcomeType: string;
  userMessage: string | null;
  paymentMethod: 'yape' | 'card';
  payerLabel: string;
  /**
   * `true` = cargo real (llave live), `false` = cargo de prueba (llave sk_test_), `null` = no distinguible.
   * Se deduce de `livemode` (si Culqi lo envía) o del prefijo del id (`chr_live_` / `chr_test_`).
   */
  livemode?: boolean | null;
  raw?: unknown;
}

/** ¿El objeto de Culqi (cargo/orden) es de prueba o real? `null` si no es distinguible. */
export function detectCulqiLivemode(id: string | null | undefined, raw?: unknown): boolean | null {
  const lm = (raw as { livemode?: unknown } | null | undefined)?.livemode;
  if (typeof lm === 'boolean') return lm;
  const s = String(id ?? '');
  if (/^[a-z]{3}_live_/.test(s)) return true;
  if (/^[a-z]{3}_test_/.test(s)) return false;
  return null;
}

export interface CulqiGateway {
  readonly publicKey: string;
  readonly mode: 'live' | 'test';
  createOrder(input: CulqiCreateOrderInput): Promise<CulqiOrderResult>;
  getOrder(orderId: string): Promise<CulqiOrderResult | null>;
  createCharge(input: CulqiCreateChargeInput): Promise<CulqiChargeResult>;
}

export function normalizeCulqiOrderState(
  raw: string | undefined,
): 'open' | 'completed' | 'canceled' | 'expired' | 'failed' {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'paid' || s === 'completed' || s === 'settled') return 'completed';
  if (s === 'expired') return 'expired';
  if (s === 'deleted' || s === 'canceled' || s === 'cancelled') return 'canceled';
  if (s === 'failed' || s === 'rejected') return 'failed';
  return 'open';
}

export interface LiveCulqiConfig {
  baseUrl: string;
  publicKey: string;
  secretKey: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

export class LiveCulqiGateway implements CulqiGateway {
  private readonly baseUrl: string;
  readonly publicKey: string;
  private readonly secretKey: string;
  readonly mode: 'live' | 'test';
  private readonly logger: Logger;
  private readonly fetchImpl: typeof fetch;

  constructor(cfg: LiveCulqiConfig) {
    this.baseUrl = cfg.baseUrl.trim().replace(/\/+$/, '');
    this.publicKey = cfg.publicKey.trim();
    this.secretKey = cfg.secretKey.trim();
    this.mode = this.publicKey.startsWith('pk_live_') || this.secretKey.startsWith('sk_live_') ? 'live' : 'test';
    this.logger = cfg.logger;
    this.fetchImpl = cfg.fetchImpl ?? fetch;
  }

  private async request<T>(method: 'GET' | 'POST' | 'DELETE', path: string, bodyObj?: Record<string, unknown>): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const rawBody = bodyObj ? JSON.stringify(bodyObj) : undefined;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        Accept: 'application/json',
        ...(rawBody ? { 'Content-Type': 'application/json' } : {}),
      },
      body: rawBody,
    });

    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text };
    }

    if (!res.ok) {
      const userMsg =
        (typeof json.user_message === 'string' && json.user_message) ||
        (typeof json.merchant_message === 'string' && json.merchant_message) ||
        (typeof json.message === 'string' && json.message) ||
        `Culqi respondió HTTP ${res.status}`;
      this.logger.warn(
        { method, path, status: res.status, merchantMessage: json.merchant_message, userMessage: json.user_message },
        'culqi api error',
      );
      throw new AppError('PROVIDER_ERROR', userMsg, { provider: 'culqi', status: res.status });
    }

    return json as T;
  }

  private mapOrder(d: Record<string, unknown>): CulqiOrderResult {
    return {
      orderId: String(d.id ?? ''),
      orderNumber: String(d.order_number ?? ''),
      amountPenMinor: Number(d.amount ?? 0),
      currencyCode: String(d.currency_code ?? 'PEN'),
      state: String(d.state ?? 'created'),
      paymentCode: typeof d.payment_code === 'string' && d.payment_code ? d.payment_code : null,
      expirationDate: typeof d.expiration_date === 'number' ? d.expiration_date : null,
      paidAt: typeof d.paid_at === 'number' ? d.paid_at : null,
      raw: d,
    };
  }

  async createOrder(input: CulqiCreateOrderInput): Promise<CulqiOrderResult> {
    const data = await this.request<Record<string, unknown>>('POST', '/v2/orders', {
      amount: input.amountPenMinor,
      currency_code: 'PEN',
      description: input.description.slice(0, 80),
      order_number: input.orderNumber,
      client_details: {
        first_name: input.clientDetails.firstName.slice(0, 50) || 'Cliente',
        last_name: input.clientDetails.lastName.slice(0, 50) || 'Neo',
        email: input.clientDetails.email,
        phone_number: input.clientDetails.phoneNumber,
      },
      expiration_date: input.expirationEpochSec,
      confirm: false,
      metadata: input.metadata ?? {},
    });
    return this.mapOrder(data);
  }

  async getOrder(orderId: string): Promise<CulqiOrderResult | null> {
    try {
      const data = await this.request<Record<string, unknown>>('GET', `/v2/orders/${encodeURIComponent(orderId)}`);
      return this.mapOrder(data);
    } catch (err) {
      if (err instanceof AppError && (err.details as { status?: number } | undefined)?.status === 404) {
        return null;
      }
      throw err;
    }
  }

  async createCharge(input: CulqiCreateChargeInput): Promise<CulqiChargeResult> {
    const data = await this.request<Record<string, unknown>>('POST', '/v2/charges', {
      amount: input.amountPenMinor,
      currency_code: 'PEN',
      email: input.email,
      source_id: input.sourceId,
      capture: true,
      description: input.description.slice(0, 80),
      metadata: input.metadata ?? {},
    });

    const outcome = (data.outcome ?? {}) as Record<string, unknown>;
    const outcomeType = String(outcome.type ?? '');
    const source = (data.source ?? {}) as Record<string, unknown>;
    const iin = (source.iin ?? {}) as Record<string, unknown>;
    const isYape =
      input.sourceId.startsWith('ype_') ||
      String(source.type ?? '').toLowerCase() === 'yape' ||
      String(source.object ?? '').toLowerCase() === 'yape';

    let payerLabel = isYape ? 'Yape' : 'Tarjeta';
    if (isYape) {
      const phone = typeof source.phone_number === 'string' ? source.phone_number : null;
      if (phone) payerLabel = `Yape · ${phone}`;
    } else {
      const brand = typeof iin.card_brand === 'string' && iin.card_brand ? iin.card_brand : 'Tarjeta';
      const last4 = typeof source.last_four === 'string' && source.last_four ? source.last_four : null;
      payerLabel = last4 ? `${brand} •••• ${last4}` : brand;
    }

    return {
      chargeId: String(data.id ?? ''),
      amountPenMinor: Number(data.amount ?? input.amountPenMinor),
      currencyCode: String(data.currency_code ?? 'PEN'),
      email: String(data.email ?? input.email),
      paid: outcomeType === 'venta_exitosa' || Boolean(data.paid),
      outcomeType,
      userMessage: typeof outcome.user_message === 'string' ? outcome.user_message : null,
      paymentMethod: isYape ? 'yape' : 'card',
      payerLabel,
      livemode: detectCulqiLivemode(String(data.id ?? ''), data),
      raw: data,
    };
  }
}

/** Gateway Culqi determinístico para desarrollo local y tests automatizados. */
export class MockCulqiGateway implements CulqiGateway {
  readonly publicKey = 'pk_test_mock_neolatam';
  readonly mode = 'test' as const;
  private readonly orders = new Map<string, CulqiOrderResult>();

  async createOrder(input: CulqiCreateOrderInput): Promise<CulqiOrderResult> {
    const orderId = `ord_test_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
    const ord: CulqiOrderResult = {
      orderId,
      orderNumber: input.orderNumber,
      amountPenMinor: input.amountPenMinor,
      currencyCode: 'PEN',
      state: 'created',
      paymentCode: String(10000000 + Math.floor(Math.random() * 89999999)),
      expirationDate: input.expirationEpochSec,
      paidAt: null,
    };
    this.orders.set(orderId, ord);
    return ord;
  }

  async getOrder(orderId: string): Promise<CulqiOrderResult | null> {
    return this.orders.get(orderId) ?? null;
  }

  async createCharge(input: CulqiCreateChargeInput): Promise<CulqiChargeResult> {
    const isYape = input.sourceId.startsWith('ype_');
    return {
      chargeId: `chr_test_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      amountPenMinor: input.amountPenMinor,
      currencyCode: 'PEN',
      email: input.email,
      paid: true,
      outcomeType: 'venta_exitosa',
      userMessage: 'Su compra ha sido exitosa.',
      paymentMethod: isYape ? 'yape' : 'card',
      payerLabel: isYape ? 'Yape · 999***999' : 'Visa •••• 4242',
      livemode: false,
    };
  }

  /** Helper para tests: simula pago de billetera (Plin/Yape QR) sobre una orden. */
  markOrderPaid(orderId: string): void {
    const o = this.orders.get(orderId);
    if (o) {
      o.state = 'paid';
      o.paidAt = Date.now();
    }
  }
}
