import { randomUUID } from 'node:crypto';
import { detectCulqiLivemode, normalizeCulqiOrderState } from '../adapters/culqi/index.js';
import type { CulqiOrder, CulqiPaymentMethod, Transaction, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { AppError } from '../lib/errors.js';
import { applySpread, convertMinor, parseRate, rateToNumber } from '../lib/money.js';
import type { KeyedMutex, ServiceDeps } from './deps.js';
import type { LedgerService } from './ledger.js';
import type { LimitsService } from './limits.js';
import { assertNotAppReviewAccount, assertNotFrozen, getCustomerControl, getFxSettings } from './runtime-config.js';

const MIN_PEN_MINOR = 600; // S/ 6.00 (mínimo de billeteras móviles Yape/Plin en Culqi)
const MAX_PEN_MINOR = 500_000; // S/ 5.000,00
const YAPE_MAX_PEN_MINOR = 200_000; // S/ 2.000,00 (límite Culqi Yape)
const PLIN_MAX_PEN_MINOR = 50_000; // S/ 500,00 (límite Culqi Billeteras QR)
const ORDER_TTL_SECONDS = 24 * 60 * 60; // 24 horas
const PEN_RATE_CACHE_TTL_MS = 10 * 60 * 1000;
const FALLBACK_PEN_TO_COP = 1050.0;

/**
 * Servicio de cobros en Perú vía Culqi (Yape, Plin/Billeteras QR y Tarjetas).
 * Solo recepción (PEN → COP): genera links de pago de Neo con Culqi Checkout
 * y acredita automáticamente en COP cuando el cliente paga.
 */
export class CulqiService {
  private cachedPenToCop: { rateScaled: bigint; updatedAt: Date; fetchedAtMs: number } | null = null;
  private inflightRate: Promise<{ rateScaled: bigint; updatedAt: Date } | null> | null = null;

  constructor(
    private readonly d: ServiceDeps,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly mutex: KeyedMutex,
  ) {
    if (this.isProduction() && this.secretKeyIsTest()) {
      d.logger.error(
        { provider: 'culqi' },
        'CULQI_SECRET_KEY es una llave de PRUEBA (sk_test_) con NODE_ENV=production: los cobros de Culqi NO son reales y NO se acreditarán COP. Configura sk_live_ y pk_live_.',
      );
    }
  }

  private isProduction(): boolean {
    return this.d.config.NODE_ENV === 'production';
  }

  private secretKeyIsTest(): boolean {
    return Boolean(this.d.config.CULQI_SECRET_KEY?.trim().startsWith('sk_test_'));
  }

  /**
   * En producción nunca se acredita COP desde cargos/órdenes de Culqi hechos con llave de PRUEBA (no hay dinero real).
   * Se distingue por: llave secreta `sk_test_`, `livemode:false` del cargo, o prefijo `chr_test_` / `ord_test_` de los ids.
   */
  private isTestMoneyInProduction(order: CulqiOrder, charge: { chargeId?: string | null; livemode?: boolean | null }): boolean {
    if (!this.isProduction()) return false;
    return (
      this.secretKeyIsTest() ||
      charge.livemode === false ||
      detectCulqiLivemode(charge.chargeId) === false ||
      detectCulqiLivemode(order.providerOrderId) === false
    );
  }

  /** Consulta tasa de mercado real PEN → COP (open.er-api.com) con caché de 10 min. */
  async getPenMarketRate(): Promise<{ rateScaled: bigint; updatedAt: Date; live: boolean }> {
    if (this.d.config.PROVIDERS_MODE !== 'live' && process.env.NODE_ENV === 'test') {
      return { rateScaled: parseRate(FALLBACK_PEN_TO_COP.toFixed(6)), updatedAt: this.d.clock.now(), live: false };
    }
    if (this.cachedPenToCop && Date.now() - this.cachedPenToCop.fetchedAtMs < PEN_RATE_CACHE_TTL_MS) {
      return { rateScaled: this.cachedPenToCop.rateScaled, updatedAt: this.cachedPenToCop.updatedAt, live: true };
    }
    if (!this.inflightRate) {
      const task = (async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4_000);
        timer.unref?.();
        try {
          const res = await fetch('https://open.er-api.com/v6/latest/PEN', {
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          if (!res.ok) return null;
          const body = (await res.json()) as { time_last_update_unix?: number; rates?: Record<string, number> };
          const cop = body?.rates?.COP;
          if (typeof cop !== 'number' || !Number.isFinite(cop) || cop <= 100 || cop >= 50_000) return null;
          const rateScaled = parseRate(cop.toFixed(6));
          const updatedAt = body.time_last_update_unix ? new Date(body.time_last_update_unix * 1000) : new Date();
          this.cachedPenToCop = { rateScaled, updatedAt, fetchedAtMs: Date.now() };
          return { rateScaled, updatedAt };
        } catch {
          return null;
        } finally {
          clearTimeout(timer);
        }
      })();
      this.inflightRate = task;
      task.finally(() => {
        if (this.inflightRate === task) this.inflightRate = null;
      });
    }
    const fresh = await this.inflightRate;
    if (fresh) return { ...fresh, live: true };
    if (this.cachedPenToCop) {
      return { rateScaled: this.cachedPenToCop.rateScaled, updatedAt: this.cachedPenToCop.updatedAt, live: true };
    }
    return { rateScaled: parseRate(FALLBACK_PEN_TO_COP.toFixed(6)), updatedAt: this.d.clock.now(), live: false };
  }

  private async quotePenToCop(amountPenMinor: bigint) {
    const fx = (await getFxSettings(this.d)).value;
    const market = await this.getPenMarketRate();
    const rateScaled =
      typeof fx.manualPenToCopRate === 'number' && fx.manualPenToCopRate > 0
        ? parseRate(fx.manualPenToCopRate.toFixed(6))
        : applySpread(market.rateScaled, fx.spreadBps);
    const copMinor = convertMinor(amountPenMinor, 0n, rateScaled);
    return {
      copMinor,
      rateScaled,
      marketRateScaled: market.rateScaled,
      spreadBps: fx.spreadBps,
      manualOverride: typeof fx.manualPenToCopRate === 'number' && fx.manualPenToCopRate > 0,
    };
  }

  async quoteReceivePeru(amountPenMinor: number) {
    if (!Number.isInteger(amountPenMinor) || amountPenMinor < MIN_PEN_MINOR || amountPenMinor > MAX_PEN_MINOR) {
      throw new AppError('VALIDATION_ERROR', 'Ingresa un monto entre S/ 6,00 y S/ 5.000,00 PEN.');
    }
    const q = await this.quotePenToCop(BigInt(amountPenMinor));
    return {
      amountPenMinor,
      amountCopMinor: Number(q.copMinor),
      ratePenToCop: rateToNumber(q.rateScaled),
      marketRatePenToCop: rateToNumber(q.marketRateScaled),
      spreadBps: q.spreadBps,
      minPenMinor: MIN_PEN_MINOR,
      maxPenMinor: MAX_PEN_MINOR,
      yapeMaxPenMinor: YAPE_MAX_PEN_MINOR,
      plinMaxPenMinor: PLIN_MAX_PEN_MINOR,
      provider: 'culqi' as const,
      mode: this.d.culqi?.mode ?? 'test',
    };
  }

  private presentOrder(o: CulqiOrder) {
    return {
      id: o.id,
      providerOrderId: o.providerOrderId,
      orderNumber: o.orderNumber,
      amountPenMinor: Number(o.amountPenMinor),
      quotedCopMinor: Number(o.quotedCopMinor),
      ratePenToCop: rateToNumber(o.rateScaled),
      paymentUrl: o.paymentUrl,
      paymentCode: o.paymentCode,
      paymentMethod: o.paymentMethod,
      payerLabel: o.payerLabel,
      description: o.description,
      status: o.status,
      transactionId: o.transactionId,
      expiresAt: o.expiresAt.toISOString(),
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      paidAt: o.paidAt?.toISOString() ?? null,
    };
  }

  private presentPublicOrder(o: CulqiOrder) {
    return {
      id: o.id,
      recipientName: o.recipientName,
      description: o.description,
      amountPenMinor: Number(o.amountPenMinor),
      currency: 'PEN' as const,
      status: o.status,
      expiresAt: o.expiresAt.toISOString(),
      providerOrderId: o.providerOrderId,
      publicKey: this.d.culqi?.publicKey ?? '',
      mode: this.d.culqi?.mode ?? 'test',
      paymentMethod: o.paymentMethod,
      payerLabel: o.payerLabel,
      paidAt: o.paidAt?.toISOString() ?? null,
      yapeMaxPenMinor: YAPE_MAX_PEN_MINOR,
      plinMaxPenMinor: PLIN_MAX_PEN_MINOR,
    };
  }

  private shouldSyncOrder(o: CulqiOrder): boolean {
    if (!this.d.culqi) return false;
    if (o.status === 'open') return true;
    // Si el usuario canceló localmente pero el pagador igual pagó el QR/link, conciliamos durante 24h.
    if (o.status === 'canceled' && !o.transactionId) {
      const ageMs = this.d.clock.now().getTime() - o.createdAt.getTime();
      return ageMs < 24 * 60 * 60 * 1000;
    }
    return false;
  }

  async createPaymentLink(
    user: User,
    input: { amountPenMinor: number; description?: string; idempotencyKey?: string },
  ) {
    await assertNotFrozen(this.d, user.id);
    assertNotAppReviewAccount(user, 'cobros Culqi reales');
    if (user.kycStatus !== 'approved') {
      throw new AppError('KYC_REQUIRED', 'Completa y aprueba tu verificación de identidad (KYC) para recibir pagos de Perú.');
    }
    if (!this.d.culqi) {
      throw new AppError('PROVIDER_ERROR', 'La pasarela de Perú (Culqi) no está configurada todavía.', { provider: 'culqi' });
    }
    if (!Number.isInteger(input.amountPenMinor) || input.amountPenMinor < MIN_PEN_MINOR || input.amountPenMinor > MAX_PEN_MINOR) {
      throw new AppError('VALIDATION_ERROR', 'El monto debe estar entre S/ 6,00 y S/ 5.000,00 PEN.');
    }

    let idem = (input.idempotencyKey?.trim() || `neo_pe_${randomUUID().replace(/-/g, '').slice(0, 16)}`).slice(0, 64);
    const existing = await this.d.repos.culqiOrders.byIdempotencyKey(idem);
    if (existing && existing.userId === user.id) {
      return this.presentOrder(existing);
    }
    // Clave ya usada por OTRO usuario: se genera una nueva (no mezclar órdenes entre usuarios).
    if (existing) idem = `neo_pe_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const now = this.d.clock.now();
    const id = newId('cul', now);
    const orderNumber = `neo-pe-${id.slice(-10)}-${Math.floor(now.getTime() / 1000)}`;
    const recipientName = `${user.firstName} ${user.lastName}`.trim() || 'Cliente Neo';
    const description = (input.description?.trim() || `Pago a ${recipientName} vía Neo`).slice(0, 80);
    const expiresAt = new Date(now.getTime() + ORDER_TTL_SECONDS * 1000);
    const expirationEpochSec = Math.floor(expiresAt.getTime() / 1000);
    const quote = await this.quotePenToCop(BigInt(input.amountPenMinor));

    const phone = (user.phone || '+51999999999').replace(/\s+/g, '');
    const created = await this.d.culqi.createOrder({
      amountPenMinor: input.amountPenMinor,
      description,
      orderNumber,
      expirationEpochSec,
      clientDetails: {
        firstName: user.firstName || 'Cliente',
        lastName: user.lastName || 'Neo',
        email: user.email || 'pagos@neolatam.com',
        phoneNumber: phone.startsWith('+') ? phone : `+${phone}`,
      },
      metadata: {
        neo_order_id: id,
        neo_user_id: user.id,
      },
    });

    const baseUrl = this.d.config.CULQI_PAYMENT_PAGE_BASE_URL.replace(/\/+$/, '');
    const order: CulqiOrder = {
      id,
      userId: user.id,
      recipientName,
      provider: 'culqi',
      providerOrderId: created.orderId,
      orderNumber: created.orderNumber || orderNumber,
      idempotencyKey: idem,
      amountPenMinor: BigInt(input.amountPenMinor),
      quotedCopMinor: quote.copMinor,
      rateScaled: quote.rateScaled,
      paymentUrl: `${baseUrl}/pagar/?id=${encodeURIComponent(id)}`,
      paymentCode: created.paymentCode,
      paymentMethod: null,
      chargeId: null,
      payerEmail: null,
      payerLabel: null,
      description,
      status: normalizeCulqiOrderState(created.state),
      transactionId: null,
      expiresAt,
      createdAt: now,
      updatedAt: now,
      paidAt: null,
    };
    await this.d.repos.culqiOrders.create(order);
    return this.presentOrder(order);
  }

  private readonly lastBackgroundCheck = new Map<string, number>();
  private readonly lastUserSync = new Map<string, number>();

  /** Conciliación en segundo plano de links/QR de Perú (Culqi) pendientes, incluso con la app cerrada. */
  async reconcilePendingOrders(maxChecks = 4): Promise<number> {
    if (!this.d.culqi) return 0;
    const nowMs = this.d.clock.now().getTime();
    const candidates = (await this.d.repos.culqiOrders.listAll())
      .filter((o) => this.shouldSyncOrder(o) && nowMs - o.createdAt.getTime() < 24 * 60 * 60 * 1000);
    // Prioridad: abiertas antes que canceladas; dentro de cada grupo, round-robin por menos recientemente revisada.
    candidates.sort((a, b) => {
      const pa = a.status === 'open' ? 0 : 1;
      const pb = b.status === 'open' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (this.lastBackgroundCheck.get(a.id) ?? 0) - (this.lastBackgroundCheck.get(b.id) ?? 0);
    });
    let credited = 0;
    let checks = 0;
    for (const o of candidates) {
      if (checks >= maxChecks) break;
      const ageMs = nowMs - o.createdAt.getTime();
      const minGap = o.status === 'canceled' ? 120_000 : ageMs < 20 * 60_000 ? 8_000 : ageMs < 60 * 60_000 ? 20_000 : 120_000;
      if (nowMs - (this.lastBackgroundCheck.get(o.id) ?? 0) < minGap) continue;
      this.lastBackgroundCheck.set(o.id, nowMs);
      checks += 1;
      try {
        const synced = await this.syncCulqiOrder(o);
        if (synced.status === 'completed' && o.status !== 'completed') credited += 1;
      } catch (err) {
        this.d.logger.warn({ culqiOrderId: o.id, err: (err as Error).message }, 'culqi background reconcile failed');
      }
    }
    return credited;
  }

  /** Conciliación oportunista acotada en tiempo para el usuario actual (al consultar /wallets o /transactions). */
  async reconcileUserPendingOrders(userId: string, minIntervalMs = 3_000, maxWaitMs = 1_500): Promise<void> {
    if (!this.d.culqi) return;
    const nowMs = this.d.clock.now().getTime();
    if (nowMs - (this.lastUserSync.get(userId) ?? 0) < minIntervalMs) return;
    const pending = (await this.d.repos.culqiOrders.listByUser(userId))
      .filter((o) => o.status === 'open' && nowMs - o.createdAt.getTime() < 24 * 60 * 60 * 1000)
      .slice(0, 3);
    if (pending.length === 0) return;
    this.lastUserSync.set(userId, nowMs);
    const task = Promise.allSettled(pending.map((o) => this.syncCulqiOrder(o))).then(() => undefined);
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, maxWaitMs);
        t.unref?.();
      }),
    ]);
  }

  async listOrders(userId: string) {
    const orders = await this.d.repos.culqiOrders.listByUser(userId);
    const out = [];
    for (const o of orders.slice(0, 50)) {
      if (this.shouldSyncOrder(o)) {
        const synced = await this.syncCulqiOrder(o).catch(() => o);
        out.push(this.presentOrder(synced));
      } else {
        out.push(this.presentOrder(o));
      }
    }
    return out;
  }

  async getOrder(userId: string, id: string) {
    const o = await this.d.repos.culqiOrders.byId(id);
    if (!o || o.userId !== userId) throw new AppError('NOT_FOUND', 'Link de pago de Perú no encontrado.');
    if (this.shouldSyncOrder(o)) {
      return this.presentOrder(await this.syncCulqiOrder(o).catch(() => o));
    }
    return this.presentOrder(o);
  }

  async cancelOrder(userId: string, id: string) {
    let o = await this.d.repos.culqiOrders.byId(id);
    if (!o || o.userId !== userId) throw new AppError('NOT_FOUND', 'Link de pago de Perú no encontrado.');
    if (o.status !== 'open') {
      throw new AppError('CONFLICT', 'Solo se pueden cancelar links abiertos.', { status: o.status });
    }
    if (this.d.culqi) {
      o = await this.syncCulqiOrder(o).catch(() => o!);
      if (o.status === 'completed') return this.presentOrder(o);
    }
    o.status = 'canceled';
    o.updatedAt = this.d.clock.now();
    await this.d.repos.culqiOrders.update(o);
    return this.presentOrder(o);
  }

  /** Endpoint público para la página https://www.neolatam.com/pagar/?id=... */
  async getPublicOrder(id: string) {
    let o = await this.d.repos.culqiOrders.byId(id);
    if (!o) throw new AppError('NOT_FOUND', 'Link de pago no encontrado o expirado.');
    if (this.shouldSyncOrder(o)) {
      o = await this.syncCulqiOrder(o).catch(() => o!);
    }
    if (o.status === 'open' && o.expiresAt.getTime() < this.d.clock.now().getTime()) {
      o.status = 'expired';
      o.updatedAt = this.d.clock.now();
      await this.d.repos.culqiOrders.update(o);
    }
    return this.presentPublicOrder(o);
  }

  /**
   * Procesa un token generado en Culqi Checkout (Yape o Tarjeta) y acredita COP inmediatamente.
   * Serializado por orden (mutex por orderId): dos requests paralelas con tokens distintos NO pueden cobrar dos veces
   * (la segunda espera, relee la orden ya `completed` y responde sin cobrar).
   */
  async chargePublicOrder(id: string, input: { tokenId: string; email: string }) {
    if (!this.d.culqi) {
      throw new AppError('PROVIDER_ERROR', 'La pasarela de Perú (Culqi) no está configurada.', { provider: 'culqi' });
    }
    return this.mutex.run(`culqi_order:${id}`, () => this.chargePublicOrderLocked(id, input));
  }

  private async chargePublicOrderLocked(id: string, input: { tokenId: string; email: string }) {
    const culqi = this.d.culqi!;
    let o = await this.d.repos.culqiOrders.byId(id);
    if (!o) throw new AppError('NOT_FOUND', 'Link de pago no encontrado.');
    if (this.shouldSyncOrder(o)) {
      o = await this.syncCulqiOrder(o).catch(() => o!);
    }
    if (o.status === 'completed') return this.presentPublicOrder(o);
    if (o.status !== 'open') {
      throw new AppError('CONFLICT', 'Este link de pago ya no está disponible.', { status: o.status });
    }
    if (o.expiresAt.getTime() < this.d.clock.now().getTime()) {
      o.status = 'expired';
      o.updatedAt = this.d.clock.now();
      await this.d.repos.culqiOrders.update(o);
      throw new AppError('CONFLICT', 'Este link de pago ha expirado.', { status: 'expired' });
    }

    const charge = await culqi.createCharge({
      amountPenMinor: Number(o.amountPenMinor),
      email: input.email.trim(),
      sourceId: input.tokenId.trim(),
      description: o.description,
      metadata: {
        neo_order_id: o.id,
        neo_user_id: o.userId,
        culqi_order_id: o.providerOrderId,
      },
    });

    if (!charge.paid) {
      throw new AppError('PROVIDER_ERROR', charge.userMessage || 'El pago no fue aprobado por Culqi.', {
        provider: 'culqi',
        outcomeType: charge.outcomeType,
      });
    }

    if (this.isTestMoneyInProduction(o, charge)) {
      this.d.logger.error(
        { orderId: o.id, chargeId: charge.chargeId, livemode: charge.livemode ?? null },
        'culqi TEST charge received in production: NOT crediting COP',
      );
      throw new AppError('PROVIDER_ERROR', 'Este cobro se hizo con una llave de prueba y no puede acreditarse en producción.', {
        provider: 'culqi',
        code: 'culqi_test_charge_in_production',
      });
    }

    const settled = await this.creditOrder(o, {
      paymentMethod: charge.paymentMethod,
      chargeId: charge.chargeId,
      payerEmail: charge.email,
      payerLabel: charge.payerLabel,
    });
    return this.presentPublicOrder(settled);
  }

  /** Consulta Culqi GET /v2/orders/:id y acredita COP si la orden fue pagada (Billetera QR / Plin / Yape / PagoEfectivo). */
  async syncCulqiOrder(order: CulqiOrder): Promise<CulqiOrder> {
    if (!this.d.culqi) return order;
    const remote = await this.d.culqi.getOrder(order.providerOrderId);
    if (!remote) return order;
    const nextStatus = normalizeCulqiOrderState(remote.state);
    if (nextStatus !== 'completed') {
      const shouldUpdate = order.status === 'canceled' ? false : nextStatus !== order.status;
      if (shouldUpdate) {
        order.status = nextStatus;
        if (remote.paymentCode && !order.paymentCode) order.paymentCode = remote.paymentCode;
        order.updatedAt = this.d.clock.now();
        await this.d.repos.culqiOrders.update(order);
      }
      return order;
    }

    return this.creditOrder(order, {
      paymentMethod: 'billetera',
      chargeId: null,
      payerEmail: null,
      payerLabel: 'Billetera QR (Plin / Yape)',
    });
  }

  private async creditOrder(
    order: CulqiOrder,
    meta: {
      paymentMethod: CulqiPaymentMethod;
      chargeId: string | null;
      payerEmail: string | null;
      payerLabel: string | null;
    },
  ): Promise<CulqiOrder> {
    return this.mutex.run(order.userId, async () => {
      const freshOrder = (await this.d.repos.culqiOrders.byId(order.id)) ?? order;
      if (freshOrder.status === 'completed' && freshOrder.transactionId) return freshOrder;

      if (this.isTestMoneyInProduction(freshOrder, { chargeId: meta.chargeId })) {
        // Orden pagada con llave de prueba (p. ej. ord_test_…): no es dinero real → no se acredita COP en producción.
        this.d.logger.error({ orderId: freshOrder.id, providerOrderId: freshOrder.providerOrderId }, 'culqi TEST order paid in production: NOT crediting COP');
        return freshOrder;
      }

      const user = await this.d.repos.users.byId(freshOrder.userId);
      if (!user) return freshOrder;

      const now = this.d.clock.now();
      const providerRef = `culqi:${freshOrder.id}`;
      const txnId = newId('txn', now);
      const inserted = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: providerRef,
        userId: user.id,
        transactionId: txnId,
        processedAt: now,
        note: `culqi_${meta.paymentMethod}`,
      });

      if (inserted) {
        const copMinor = freshOrder.quotedCopMinor;
        const exceeded = await this.limits.firstExceeded(user, 'deposit_in', copMinor);
        const penDisplay = (Number(freshOrder.amountPenMinor) / 100).toFixed(2);
        const methodText = meta.payerLabel || (meta.paymentMethod === 'yape' ? 'Yape' : meta.paymentMethod === 'card' ? 'Tarjeta' : 'Plin / Yape QR');

        const txn: Transaction = {
          id: txnId,
          userId: user.id,
          type: 'deposit',
          direction: 'in',
          currency: 'COP',
          amountMinor: copMinor,
          feeMinor: 0n,
          status: 'completed',
          title: 'Cobro Perú (Culqi)',
          subtitle: `S/ ${penDisplay} · ${methodText}`,
          description: freshOrder.description,
          conversion: null,
          beneficiaryId: null,
          quoteId: null,
          providerRef,
          payerName: meta.payerLabel ?? meta.payerEmail ?? null,
          endToEndId: meta.chargeId ?? freshOrder.providerOrderId ?? null,
          flagged: Boolean(exceeded),
          failureReason: null,
          createdAt: now,
          updatedAt: now,
        };
        await this.d.repos.transactions.create(txn);
        await this.ledger.credit(user.id, 'COP', copMinor, txn.id, 'fx_clearing');
        await this.limits.record(user.id, 'deposit_in', copMinor, txn.id);
        const control = await getCustomerControl(this.d, user.id);
        if (control.status === 'frozen') {
          await this.ledger.hold(user.id, 'COP', copMinor, txn.id);
          control.heldDepositTxnIds.push(txn.id);
          control.updatedAt = now;
          await this.d.repos.customerControls.upsert(control);
          this.d.logger.warn({ userId: user.id, txnId: txn.id }, 'culqi deposit to frozen account held');
        }
        await this.d.events.publish({ type: 'transaction.created', txn });
        freshOrder.transactionId = txnId;
      }

      freshOrder.status = 'completed';
      freshOrder.paymentMethod = meta.paymentMethod;
      if (meta.chargeId) freshOrder.chargeId = meta.chargeId;
      if (meta.payerEmail) freshOrder.payerEmail = meta.payerEmail;
      if (meta.payerLabel) freshOrder.payerLabel = meta.payerLabel;
      freshOrder.paidAt = freshOrder.paidAt ?? now;
      freshOrder.updatedAt = now;
      await this.d.repos.culqiOrders.update(freshOrder);
      return freshOrder;
    });
  }

  /** Webhook de Culqi (order.status.changed, charge.creation.succeeded). Siempre verifica contra la API de Culqi. */
  async handleWebhook(payload: unknown): Promise<{ matched: boolean; status?: string }> {
    const body = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    let data: Record<string, unknown> = {};
    if (typeof body.data === 'string') {
      try {
        data = JSON.parse(body.data) as Record<string, unknown>;
      } catch {
        data = {};
      }
    } else if (body.data && typeof body.data === 'object') {
      data = body.data as Record<string, unknown>;
    }

    const metadata = (data.metadata && typeof data.metadata === 'object' ? data.metadata : {}) as Record<string, unknown>;
    const neoOrderId = typeof metadata.neo_order_id === 'string' ? metadata.neo_order_id : null;
    const providerOrderId =
      (typeof data.id === 'string' && data.id.startsWith('ord_') ? data.id : null) ||
      (typeof metadata.culqi_order_id === 'string' ? metadata.culqi_order_id : null) ||
      (typeof body.order_id === 'string' ? body.order_id : null);

    let order: CulqiOrder | null = null;
    if (neoOrderId) order = await this.d.repos.culqiOrders.byId(neoOrderId);
    if (!order && providerOrderId) order = await this.d.repos.culqiOrders.byProviderOrderId(providerOrderId);
    if (!order) return { matched: false };

    const synced = await this.syncCulqiOrder(order);
    return { matched: true, status: synced.status };
  }
}
