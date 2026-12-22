import { randomUUID } from 'node:crypto';
import { isIa2PayRemoteOrderPaid, normalizeIa2PayOrderStatus, type Ia2PayOrder } from '../adapters/ia2pay/index.js';
import { presentTransaction } from '../domain/presenters.js';
import type { PixKey, PixKeyType, PixOrder, Transaction, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { AppError } from '../lib/errors.js';
import { applySpread, convertMinor, parseRate, rateToNumber, toSafeNumber } from '../lib/money.js';
import type { AdminContext, AuditService } from './admin/audit.js';
import type { AdminPresenter } from './admin/presenters.js';
import type { KeyedMutex, ServiceDeps } from './deps.js';
import { requireKycApproved } from './kyc.js';
import type { LedgerService } from './ledger.js';
import type { LimitsService } from './limits.js';
import { assertNotAppReviewAccount, assertNotFrozen, getCustomerControl, getFxSettings, resolvePixProvider } from './runtime-config.js';

/**
 * Recepción de BRL por Pix.
 *
 * Fase 1 (sin API de socio Pix — ver TODO(brl-partner) en adapters/brl/provider.ts):
 *  1. El cliente solicita una llave Pix desde la app (`requested`).
 *  2. Un admin asigna manualmente una llave de la cuenta del negocio en Brasil (`active`).
 *  3. Cuando llega un pago Pix, el admin lo registra en el portal; el backend convierte
 *     BRL→COP con la tasa media y el spread configurado (en contra del cliente) y acredita COP.
 *
 * TODO(pix-partner): reemplazar el registro manual por webhook/sondeo del socio Pix, con
 * asignación automática de llaves (EVP) por cliente.
 */

export type PixKeyStatusJson = 'none' | 'requested' | 'active' | 'rejected';

/** Contrato `GET /v1/pix/key` y `POST /v1/pix/key/request` (la app iOS depende de esta forma). */
export function presentPixKey(k: PixKey | null) {
  const visible = k && k.status !== 'revoked' ? k : null;
  const active = visible?.status === 'active';
  return {
    status: (visible ? visible.status : 'none') as PixKeyStatusJson,
    id: visible?.id ?? null,
    key: active ? visible!.keyValue : null,
    keyType: active ? visible!.keyType : null,
    holderName: active ? visible!.holderName : null,
    bankName: active ? visible!.bankName : null,
    requestedAt: visible ? visible.requestedAt.toISOString() : null,
    assignedAt: active && visible!.assignedAt ? visible!.assignedAt.toISOString() : null,
    rejectionReason: visible?.status === 'rejected' ? visible.rejectionReason : null,
  };
}
export type PixKeyJson = ReturnType<typeof presentPixKey>;

export interface PixAssignInput {
  key: string;
  keyType: PixKeyType;
  holderName: string;
  bankName?: string | null;
}

export interface PixDepositInput {
  amountBrlMinor: number;
  payerName?: string | null;
  reference: string;
}

export class PixService {
  constructor(
    private readonly d: ServiceDeps,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly audit: AuditService,
    private readonly mutex: KeyedMutex,
  ) {}

  // ───────────── Cliente ─────────────

  async get(userId: string): Promise<PixKeyJson> {
    return presentPixKey(await this.d.repos.pixKeys.latestByUser(userId));
  }

  /** Idempotente: si ya hay una solicitud o llave activa la devuelve; si no, crea una nueva solicitud. */
  async request(user: User): Promise<PixKeyJson> {
    requireKycApproved(user);
    await assertNotFrozen(this.d, user.id);
    return this.mutex.run(user.id, async () => {
      const latest = await this.d.repos.pixKeys.latestByUser(user.id);
      if (latest && (latest.status === 'requested' || latest.status === 'active')) return presentPixKey(latest);
      const now = this.d.clock.now();
      const k: PixKey = {
        id: newId('pix', now),
        userId: user.id,
        status: 'requested',
        keyValue: null,
        keyType: null,
        holderName: null,
        bankName: null,
        rejectionReason: null,
        requestedAt: now,
        assignedAt: null,
        assignedBy: null,
        updatedAt: now,
      };
      await this.d.repos.pixKeys.create(k);
      this.d.logger.info({ userId: user.id, pixKeyId: k.id }, 'pix key requested');
      return presentPixKey(k);
    });
  }

  // ───────────── Portal admin ─────────────

  private async mustGet(id: string): Promise<PixKey> {
    const k = await this.d.repos.pixKeys.byId(id);
    if (!k) throw new AppError('NOT_FOUND', 'Llave Pix no encontrada');
    return k;
  }

  async presentAdmin(k: PixKey, p: AdminPresenter) {
    const u = await p.user(k.userId);
    return {
      id: k.id,
      customerId: k.userId,
      customerName: await p.customerName(k.userId),
      customerEmail: u ? p.email(u.email) : null,
      customerPhone: u ? p.phone(u.phone) : null,
      kycStatus: u?.kycStatus ?? null,
      status: k.status,
      key: k.keyValue,
      keyType: k.keyType,
      holderName: k.holderName,
      bankName: k.bankName,
      rejectionReason: k.rejectionReason,
      requestedAt: k.requestedAt.toISOString(),
      assignedAt: k.assignedAt?.toISOString() ?? null,
      assignedBy: k.assignedBy,
      updatedAt: k.updatedAt.toISOString(),
    };
  }

  async adminList(status: PixKey['status'] | undefined, p: AdminPresenter) {
    const all = await this.d.repos.pixKeys.listAll();
    const rows = status ? all.filter((k) => k.status === status) : all;
    const items = [];
    for (const k of rows.slice(0, 500)) items.push(await this.presentAdmin(k, p));
    const counts = { requested: 0, active: 0, rejected: 0, revoked: 0 };
    for (const k of all) counts[k.status]++;
    return { items, counts };
  }

  async assign(ctx: AdminContext, id: string, input: PixAssignInput, p: AdminPresenter) {
    const k = await this.mustGet(id);
    if (k.status !== 'requested' && k.status !== 'active') {
      throw new AppError('CONFLICT', 'Solo se puede asignar una llave a solicitudes pendientes o llaves activas', { status: k.status });
    }
    const keyValue = input.key.trim();
    // Una misma llave Pix no puede quedar activa para dos clientes: los depósitos se atribuyen por llave.
    const clash = (await this.d.repos.pixKeys.listAll()).find(
      (x) => x.id !== k.id && x.status === 'active' && x.keyValue?.toLowerCase() === keyValue.toLowerCase(),
    );
    if (clash) throw new AppError('CONFLICT', 'Esa llave Pix ya está asignada a otro cliente', { pixKeyId: clash.id });
    const before = { ...k };
    const now = this.d.clock.now();
    k.status = 'active';
    k.keyValue = keyValue;
    k.keyType = input.keyType;
    k.holderName = input.holderName.trim();
    k.bankName = input.bankName?.trim() || null;
    k.rejectionReason = null;
    k.assignedAt = now;
    k.assignedBy = ctx.admin.email;
    k.updatedAt = now;
    await this.d.repos.pixKeys.update(k);
    await this.audit.record(ctx, {
      action: before.status === 'active' ? 'pix_key.update' : 'pix_key.assign',
      targetType: 'pix_key',
      targetId: k.id,
      reason: null,
      before,
      after: k,
    });
    return this.presentAdmin(k, p);
  }

  async reject(ctx: AdminContext, id: string, reason: string, p: AdminPresenter) {
    const k = await this.mustGet(id);
    if (k.status !== 'requested') throw new AppError('CONFLICT', 'Solo se pueden rechazar solicitudes pendientes', { status: k.status });
    const before = { ...k };
    k.status = 'rejected';
    k.rejectionReason = reason;
    k.updatedAt = this.d.clock.now();
    await this.d.repos.pixKeys.update(k);
    await this.audit.record(ctx, { action: 'pix_key.reject', targetType: 'pix_key', targetId: k.id, reason, before, after: k });
    return this.presentAdmin(k, p);
  }

  async revoke(ctx: AdminContext, id: string, reason: string | null, p: AdminPresenter) {
    const k = await this.mustGet(id);
    if (k.status !== 'active' && k.status !== 'requested') {
      throw new AppError('CONFLICT', 'Solo se pueden revocar llaves activas o solicitudes pendientes', { status: k.status });
    }
    const before = { ...k };
    k.status = 'revoked';
    k.updatedAt = this.d.clock.now();
    await this.d.repos.pixKeys.update(k);
    await this.audit.record(ctx, { action: 'pix_key.revoke', targetType: 'pix_key', targetId: k.id, reason, before, after: k });
    return this.presentAdmin(k, p);
  }

  /**
   * Cotización BRL→COP: usa la tasa fija manual configurada en Admin → Tesorería si existe,
   * o la tasa real de mercado BRL→COP por API menos el spread configurado.
   */
  async quoteBrlToCop(amountBrlMinor: bigint) {
    const fx = (await getFxSettings(this.d)).value;
    const mid = await this.d.brl.getMidRate('BRL', 'COP');
    const midCopPerBrl = mid.rateScaled;
    const rate =
      fx.manualBrlToCopRate && fx.manualBrlToCopRate > 0
        ? parseRate(fx.manualBrlToCopRate.toFixed(6))
        : applySpread(midCopPerBrl, fx.spreadBps);
    const copMinor = convertMinor(amountBrlMinor, 0n, rate);
    return { copMinor, rateScaled: rate, midRateScaled: midCopPerBrl, spreadBps: fx.spreadBps, rateUpdatedAt: mid.updatedAt };
  }

  private presentQuote(amountBrlMinor: bigint, q: Awaited<ReturnType<PixService['quoteBrlToCop']>>) {
    return {
      amountBrlMinor: toSafeNumber(amountBrlMinor),
      amountCopMinor: toSafeNumber(q.copMinor),
      /** COP por 1 BRL aplicado al cliente (después del spread). */
      rate: rateToNumber(q.rateScaled),
      midRate: rateToNumber(q.midRateScaled),
      spreadBps: q.spreadBps,
      rateUpdatedAt: q.rateUpdatedAt.toISOString(),
    };
  }

  async previewDeposit(id: string, amountBrlMinor: number) {
    const k = await this.mustGet(id);
    if (k.status !== 'active') throw new AppError('CONFLICT', 'La llave Pix no está activa', { status: k.status });
    const amount = BigInt(amountBrlMinor);
    return this.presentQuote(amount, await this.quoteBrlToCop(amount));
  }

  /**
   * Registra un pago Pix recibido y lo acredita en COP. Como un depósito Bre-B: no se puede
   * rechazar por límites (el dinero ya llegó) — se marca `flagged`; si la cuenta está congelada
   * queda retenido. Dedupe por `pix:<reference>` en processedDeposits.
   */
  async registerDeposit(ctx: AdminContext, id: string, input: PixDepositInput) {
    const k = await this.mustGet(id);
    if (k.status !== 'active' || !k.keyValue) throw new AppError('CONFLICT', 'La llave Pix no está activa', { status: k.status });
    const amountBrl = BigInt(input.amountBrlMinor);
    const reference = input.reference.trim();
    const providerRef = `pix:${reference}`;
    const keyValue = k.keyValue;
    return this.mutex.run(k.userId, async () => {
      const user = await this.d.repos.users.byId(k.userId);
      if (!user) throw new AppError('NOT_FOUND', 'Cliente no encontrado');
      const q = await this.quoteBrlToCop(amountBrl);
      if (q.copMinor <= 0n) throw new AppError('VALIDATION_ERROR', 'Monto demasiado pequeño para convertir', { field: 'amountBrlMinor' });
      const now = this.d.clock.now();
      const txnId = newId('txn', now);
      const fresh = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: providerRef,
        userId: user.id,
        transactionId: txnId,
        processedAt: now,
        note: 'pix_manual',
      });
      if (!fresh) throw new AppError('CONFLICT', 'Ya se registró un depósito Pix con esa referencia', { reference });
      const exceeded = await this.limits.firstExceeded(user, 'deposit_in', q.copMinor);
      const txn: Transaction = {
        id: txnId,
        userId: user.id,
        type: 'deposit',
        direction: 'in',
        currency: 'COP',
        amountMinor: q.copMinor,
        feeMinor: 0n,
        status: 'completed',
        title: input.payerName?.trim() || 'Depósito Pix',
        subtitle: `Pix · ${keyValue}`,
        description: null,
        conversion: {
          fromCurrency: 'BRL',
          fromAmountMinor: amountBrl,
          toCurrency: 'COP',
          toAmountMinor: q.copMinor,
          rateScaled: q.rateScaled,
        },
        beneficiaryId: null,
        quoteId: null,
        providerRef,
        flagged: Boolean(exceeded),
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.d.repos.transactions.create(txn);
      // Contrapartida: liquidez BRL/Pix (cuenta del negocio en Brasil), no la cuenta Bre-B en Coinsenda.
      await this.ledger.credit(user.id, 'COP', q.copMinor, txn.id, 'fx_clearing');
      await this.limits.record(user.id, 'deposit_in', q.copMinor, txn.id);
      const control = await getCustomerControl(this.d, user.id);
      if (control.status === 'frozen') {
        await this.ledger.hold(user.id, 'COP', q.copMinor, txn.id);
        control.heldDepositTxnIds.push(txn.id);
        control.updatedAt = now;
        await this.d.repos.customerControls.upsert(control);
        this.d.logger.warn({ userId: user.id, txnId }, 'pix deposit to frozen account held');
      }
      await this.d.events.publish({ type: 'transaction.created', txn });
      if (exceeded) {
        this.d.logger.warn({ userId: user.id, txnId, period: exceeded.period }, 'deposit_in limit exceeded (flagged, pix)');
      }
      await this.audit.record(ctx, {
        action: 'pix_deposit.register',
        targetType: 'transaction',
        targetId: txn.id,
        reason: `Depósito Pix ref. ${reference}`,
        after: { pixKeyId: k.id, customerId: user.id, amountBrlMinor: amountBrl, amountCopMinor: q.copMinor, rateScaled: q.rateScaled, reference },
      });
      return {
        transaction: { ...presentTransaction(txn), flagged: txn.flagged, providerRef },
        quote: this.presentQuote(amountBrl, q),
      };
    });
  }

  // ───────────── Recibir PIX automático vía Ia2Pay (Neo Personas) ─────────────

  private presentOrder(o: PixOrder) {
    return {
      id: o.id,
      providerOrderId: o.providerOrderId,
      provider: o.provider,
      amountBrlMinor: toSafeNumber(o.amountBrlMinor),
      quotedCopMinor: toSafeNumber(o.quotedCopMinor),
      cryptoAmountUsdt: o.cryptoAmountUsdt,
      pixCode: o.pixCode,
      status: o.status,
      transactionId: o.transactionId,
      payerName: o.payerName ?? null,
      payerDocument: o.payerDocument ?? null,
      payerBankIspb: o.payerBankIspb ?? null,
      endToEndId: o.endToEndId ?? null,
      transactionHash: o.transactionHash ?? null,
      payers: o.payers ?? [],
      createdAt: o.createdAt.toISOString(),
      updatedAt: o.updatedAt.toISOString(),
      paidAt: o.paidAt ? o.paidAt.toISOString() : null,
    };
  }

  private static applyIa2PayMetadata(order: PixOrder, remote: Ia2PayOrder): boolean {
    let changed = false;
    const primary = remote.payers[0] ?? null;
    if (primary) {
      if (primary.payerName && order.payerName !== primary.payerName) { order.payerName = primary.payerName; changed = true; }
      if (primary.payerDocument && order.payerDocument !== primary.payerDocument) { order.payerDocument = primary.payerDocument; changed = true; }
      if (primary.payerBankIspb && order.payerBankIspb !== primary.payerBankIspb) { order.payerBankIspb = primary.payerBankIspb; changed = true; }
      if (primary.endToEndId && order.endToEndId !== primary.endToEndId) { order.endToEndId = primary.endToEndId; changed = true; }
    }
    if (remote.payers.length > 0 && (!order.payers || order.payers.length !== remote.payers.length)) {
      order.payers = remote.payers.map((x) => ({ ...x }));
      changed = true;
    }
    if (remote.transactionHash && order.transactionHash !== remote.transactionHash) {
      order.transactionHash = remote.transactionHash;
      changed = true;
    }
    return changed;
  }

  private static buildPayerDescription(o: PixOrder): string | null {
    const parts: string[] = [];
    if (o.payerName) parts.push(`Pagador: ${o.payerName}`);
    if (o.payerDocument) parts.push(`Doc: ${o.payerDocument}`);
    if (o.payerBankIspb) parts.push(`ISPB: ${o.payerBankIspb}`);
    if (o.endToEndId) parts.push(`E2E: ${o.endToEndId}`);
    return parts.length ? parts.join(' · ') : null;
  }

  async quoteReceivePix(amountBrlMinor: number) {
    if (!Number.isInteger(amountBrlMinor) || amountBrlMinor < 500) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo para recibir por PIX es R$ 5,00.', { field: 'amountBrlMinor' });
    }
    const amountBrl = BigInt(amountBrlMinor);
    const q = await this.quoteBrlToCop(amountBrl);
    let ia2payBrlPerUsdt: number | null = null;
    if (this.d.ia2pay) {
      const iq = await this.d.ia2pay.getQuote('USDT', 'buy').catch(() => null);
      ia2payBrlPerUsdt = iq?.priceBrl ?? null;
    }
    return {
      ...this.presentQuote(amountBrl, q),
      ia2payBrlPerUsdt,
      providerReady: Boolean(this.d.ia2pay),
    };
  }

  async createReceivePixOrder(user: User, input: { amountBrlMinor: number; idempotencyKey?: string }) {
    requireKycApproved(user);
    await assertNotFrozen(this.d, user.id);
    assertNotAppReviewAccount(user, 'generación de cobros PIX reales');
    await resolvePixProvider(this.d, 'person');
    if (!this.d.ia2pay) {
      throw new AppError('PROVIDER_ERROR', 'El servicio automático de recepción PIX (Ia2Pay) no está configurado.', { provider: 'ia2pay' });
    }
    if (!Number.isInteger(input.amountBrlMinor) || input.amountBrlMinor < 500) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo para recibir por PIX es R$ 5,00.', { field: 'amountBrlMinor' });
    }
    let idem = input.idempotencyKey?.trim() || `neo_pix_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const existing = await this.d.repos.pixOrders.byIdempotencyKey(idem);
    if (existing && existing.userId === user.id) {
      return this.presentOrder(existing);
    }
    // Clave ya usada por OTRO usuario: no se reenvía al proveedor (devolvería su orden); se genera una nueva.
    if (existing) idem = `neo_pix_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

    const amountBrl = BigInt(input.amountBrlMinor);
    const quote = await this.quoteBrlToCop(amountBrl);
    const created = await this.d.ia2pay.createReceivePixOrder({
      idempotencyKey: idem,
      fiatAmountBrl: input.amountBrlMinor / 100,
      coin: 'USDT',
    });

    const now = this.d.clock.now();
    const order: PixOrder = {
      id: newId('pxo', now),
      userId: user.id,
      provider: 'ia2pay',
      providerOrderId: created.orderId,
      idempotencyKey: idem,
      amountBrlMinor: amountBrl,
      quotedCopMinor: quote.copMinor,
      cryptoAmountUsdt: Number.isFinite(created.cryptoAmount) ? created.cryptoAmount : null,
      pixCode: created.pixCode ?? '',
      status: normalizeIa2PayOrderStatus(created.status),
      transactionId: null,
      createdAt: now,
      updatedAt: now,
      paidAt: null,
    };
    await this.d.repos.pixOrders.create(order);
    await this.recordPixOrderAudit(user, 'pix_order.created', order, `QR PIX generado por R$ ${(input.amountBrlMinor / 100).toFixed(2)}`);
    this.d.logger.info({ userId: user.id, pixOrderId: order.id, providerOrderId: order.providerOrderId, amountBrlMinor: input.amountBrlMinor }, 'ia2pay receivepix order created');
    return this.presentOrder(order);
  }

  private shouldSyncOrder(o: PixOrder): boolean {
    if (!this.d.ia2pay) return false;
    if (o.status === 'open' || o.status === 'processing') return true;
    // Si el usuario canceló localmente pero el pagador igual pagó el QR en Brasil,
    // seguimos conciliando durante 24 h para nunca perder un pago real recibido.
    if (o.status === 'canceled' && !o.transactionId) {
      const ageMs = this.d.clock.now().getTime() - o.createdAt.getTime();
      return ageMs < 24 * 60 * 60 * 1000;
    }
    return false;
  }

  /** Última vez que el job de fondo consultó cada orden (limita las consultas a Ia2Pay: 30/min). */
  private readonly lastBackgroundCheck = new Map<string, number>();
  private readonly lastUserSync = new Map<string, number>();

  /**
   * Conciliación en segundo plano: consulta a Ia2Pay las órdenes pendientes aunque el cliente haya cerrado la app
   * (y aunque el webhook no llegue). Al acreditar se publica `transaction.created` → push al dispositivo.
   * Si recibe `prefetched` (lote de `listOrders`), concilia TODAS las órdenes presentes sin llamadas extra y
   * solo hace fallback individual (`getOrder`) para hasta 2 órdenes/ciclo fuera de la ventana de las últimas 50.
   */
  async reconcilePendingOrders(maxChecks = 6, prefetched?: Map<string, Ia2PayOrder>): Promise<number> {
    if (!this.d.ia2pay) return 0;
    const nowMs = this.d.clock.now().getTime();
    const all = await this.d.repos.pixOrders.listAll();
    const pending = all
      .filter((o) => this.shouldSyncOrder(o) && nowMs - o.createdAt.getTime() < 24 * 60 * 60 * 1000)
      .sort((a, b) => {
        const pa = a.status === 'open' || a.status === 'processing' ? 0 : 1;
        const pb = b.status === 'open' || b.status === 'processing' ? 0 : 1;
        if (pa !== pb) return pa - pb;
        return (this.lastBackgroundCheck.get(a.id) ?? 0) - (this.lastBackgroundCheck.get(b.id) ?? 0);
      });
    const lookupPrefetched = (o: PixOrder): Ia2PayOrder | undefined =>
      prefetched?.get(o.providerOrderId) ?? (o.idempotencyKey ? prefetched?.get(o.idempotencyKey) : undefined);

    const networkLimit = prefetched ? Math.min(maxChecks, 2) : maxChecks;
    let credited = 0;
    let checks = 0;
    for (const o of pending) {
      const remote = lookupPrefetched(o);
      if (remote) {
        this.lastBackgroundCheck.set(o.id, nowMs);
        try {
          const prevStatus = o.status;
          const synced = await this.syncIa2PayOrder(o, remote);
          if (synced.status === 'completed' && prevStatus !== 'completed') credited += 1;
        } catch (err) {
          this.d.logger.warn({ pixOrderId: o.id, err: (err as Error).message }, 'ia2pay background reconcile (batch) failed');
        }
        continue;
      }

      if (checks >= networkLimit) continue;
      const ageMs = nowMs - o.createdAt.getTime();
      const minGap =
        o.status === 'canceled'
          ? 120_000
          : ageMs < 20 * 60_000
            ? 5_000
            : ageMs < 60 * 60_000
              ? 15_000
              : 120_000;
      if (nowMs - (this.lastBackgroundCheck.get(o.id) ?? 0) < minGap) continue;
      this.lastBackgroundCheck.set(o.id, nowMs);
      checks += 1;
      try {
        const prevStatus = o.status;
        const synced = await this.syncIa2PayOrder(o);
        if (synced.status === 'completed' && prevStatus !== 'completed') credited += 1;
      } catch (err) {
        this.d.logger.warn({ pixOrderId: o.id, err: (err as Error).message }, 'ia2pay background reconcile failed');
      }
    }

    // Backfill en segundo plano de payers[] (nombre, documento, E2E) para órdenes completadas
    // aunque ya tengan transaction_hash (máx. 2 llamadas de red por ciclo, nunca reacredita).
    let backfillChecks = 0;
    const needsMeta = all
      .filter(
        (o) =>
          o.status === 'completed' &&
          (!o.payerName || !o.payerDocument || !o.endToEndId) &&
          nowMs - o.createdAt.getTime() < 14 * 24 * 60 * 60_000,
      )
      .sort((a, b) => (this.lastBackgroundCheck.get(a.id) ?? 0) - (this.lastBackgroundCheck.get(b.id) ?? 0));
    for (const o of needsMeta) {
      const remote = lookupPrefetched(o);
      if (remote && remote.payers.some((p) => Boolean(p.payerName && p.payerDocument && p.endToEndId))) {
        this.lastBackgroundCheck.set(o.id, nowMs);
        await this.syncIa2PayOrder(o, remote).catch(() => undefined);
        continue;
      }
      // Si el listado paginado aún no trajo payers[], consultamos el detalle GET /orders/{id} con backoff.
      if (backfillChecks >= 2 || checks >= networkLimit + 2) continue;
      const ageMs = nowMs - o.createdAt.getTime();
      const gap = ageMs < 15 * 60_000 ? 20_000 : ageMs < 2 * 60 * 60_000 ? 120_000 : 300_000;
      if (nowMs - (this.lastBackgroundCheck.get(o.id) ?? 0) < gap) continue;
      this.lastBackgroundCheck.set(o.id, nowMs);
      backfillChecks += 1;
      checks += 1;
      await this.syncIa2PayOrder(o).catch(() => undefined);
    }

    return credited;
  }

  /** Conciliación oportunista acotada en tiempo para el usuario actual (al consultar /wallets o /transactions). */
  async reconcileUserPendingOrders(userId: string, minIntervalMs = 3_000, maxWaitMs = 1_800): Promise<void> {
    if (!this.d.ia2pay) return;
    const nowMs = this.d.clock.now().getTime();
    if (nowMs - (this.lastUserSync.get(userId) ?? 0) < minIntervalMs) return;
    const userOrders = await this.d.repos.pixOrders.listByUser(userId);
    const pending = userOrders
      .filter((o) => (o.status === 'open' || o.status === 'processing') && nowMs - o.createdAt.getTime() < 24 * 60 * 60 * 1000)
      .slice(0, 3);
    const needsPayerMeta = userOrders
      .filter(
        (o) =>
          o.status === 'completed' &&
          (!o.payerName || !o.payerDocument || !o.endToEndId) &&
          nowMs - o.createdAt.getTime() < 14 * 24 * 60 * 60 * 1000 &&
          nowMs - (this.lastBackgroundCheck.get(o.id) ?? 0) >= 20_000,
      )
      .slice(0, 2);
    const toSync = [...pending, ...needsPayerMeta];
    if (toSync.length === 0) return;
    this.lastUserSync.set(userId, nowMs);
    for (const o of needsPayerMeta) this.lastBackgroundCheck.set(o.id, nowMs);
    const task = Promise.allSettled(toSync.map((o) => this.syncIa2PayOrder(o))).then(() => undefined);
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, maxWaitMs);
        t.unref?.();
      }),
    ]);
  }

  async listOrders(userId: string) {
    const orders = await this.d.repos.pixOrders.listByUser(userId);
    const out = [];
    let syncedActive = 0;
    for (const o of orders.slice(0, 50)) {
      if ((o.status === 'open' || o.status === 'processing') && syncedActive < 3) {
        syncedActive += 1;
        const synced = await this.syncIa2PayOrder(o).catch(() => o);
        out.push(this.presentOrder(synced));
      } else {
        out.push(this.presentOrder(o));
      }
    }
    return out;
  }

  async getOrder(userId: string, id: string) {
    const o = await this.d.repos.pixOrders.byId(id);
    if (!o || o.userId !== userId) throw new AppError('NOT_FOUND', 'Orden PIX no encontrada.');
    const needsMetadataBackfill =
      o.status === 'completed' &&
      (!o.payerName || !o.payerDocument || !o.endToEndId) &&
      this.d.clock.now().getTime() - o.createdAt.getTime() < 14 * 24 * 60 * 60 * 1000;
    if (this.shouldSyncOrder(o) || needsMetadataBackfill) {
      return this.presentOrder(await this.syncIa2PayOrder(o).catch(() => o));
    }
    return this.presentOrder(o);
  }

  async cancelOrder(userId: string, id: string) {
    let o = await this.d.repos.pixOrders.byId(id);
    if (!o || o.userId !== userId) throw new AppError('NOT_FOUND', 'Orden PIX no encontrada.');
    if (o.status !== 'open') {
      throw new AppError('CONFLICT', 'Solo se pueden cancelar órdenes PIX abiertas.', { status: o.status });
    }
    // Primero verificamos contra Ia2Pay: si el cliente ya pagó el PIX, no permitimos cancelar y acreditamos/mostramos el estado real.
    if (this.d.ia2pay) {
      o = await this.syncIa2PayOrder(o).catch(() => o!);
      if (o.status === 'completed' || o.status === 'processing') {
        return this.presentOrder(o);
      }
      await this.d.ia2pay.cancelOrder(o.providerOrderId).catch((err) => {
        this.d.logger.warn(
          { userId, pixOrderId: o!.id, providerOrderId: o!.providerOrderId, err: (err as Error).message },
          'ia2pay cancelOrder refused; marking canceled locally so user can create a new QR',
        );
      });
    }
    o.status = 'canceled';
    o.updatedAt = this.d.clock.now();
    await this.d.repos.pixOrders.update(o);
    const owner = await this.d.repos.users.byId(userId);
    if (owner) await this.recordPixOrderAudit(owner, 'pix_order.canceled', o, 'Orden PIX cancelada por el cliente');
    return this.presentOrder(o);
  }

  /** Consulta Ia2Pay como fuente de verdad y acredita COP al usuario si la orden ya fue pagada. */
  async syncIa2PayOrder(order: PixOrder, prefetchedRemote?: Ia2PayOrder | null): Promise<PixOrder> {
    if (!this.d.ia2pay && !prefetchedRemote) return order;
    let remote = prefetchedRemote ?? (await this.d.ia2pay!.getOrder(order.providerOrderId));
    if (!remote) return order;
    // El listado general GET /orders de Ia2Pay aún no incluye payers[]; cuando una orden pasa a Processing
    // o ya está pagada sin payers[], consultamos GET /orders/{id} (con enfriamiento en LiveIa2PayGateway)
    // para acreditar apenas haya E2E y registrar nombre + CPF/CNPJ desde el primer instante.
    const prefetchedNormalized = normalizeIa2PayOrderStatus(remote.status);
    if (
      prefetchedRemote &&
      this.d.ia2pay &&
      remote.payers.length === 0 &&
      !order.transactionId &&
      (isIa2PayRemoteOrderPaid(remote) || prefetchedNormalized === 'processing')
    ) {
      const detailed = await this.d.ia2pay.getOrder(order.providerOrderId).catch(() => null);
      if (detailed && (detailed.payers.length > 0 || isIa2PayRemoteOrderPaid(detailed))) {
        remote = detailed;
      }
    }
    const nextStatus = normalizeIa2PayOrderStatus(remote.status);
    if (nextStatus !== order.status) {
      this.d.logger.info(
        {
          pixOrderId: order.id,
          providerOrderId: order.providerOrderId,
          remoteStatus: remote.status,
          normalized: nextStatus,
          payersCount: remote.payers.length,
          hasTxHash: Boolean(remote.transactionHash),
        },
        'ia2pay order status observed',
      );
    }
    // Acredita solo cuando el pago está confirmado: estado de lista cerrada («payment confirmed», «retrieving crypto»,
    // «completed») o estado «processing» acompañado de un end_to_end_id real del Banco Central de Brasil en payers[].
    if (!isIa2PayRemoteOrderPaid(remote)) {
      const metaChanged = PixService.applyIa2PayMetadata(order, remote);
      // Si el usuario canceló localmente, mantenemos 'canceled' (un pago real llega por la rama de acreditación).
      const shouldUpdateStatus = order.status === 'canceled' ? false : nextStatus !== order.status && nextStatus !== 'completed';
      if (shouldUpdateStatus || metaChanged) {
        if (shouldUpdateStatus) order.status = nextStatus;
        order.updatedAt = this.d.clock.now();
        await this.d.repos.pixOrders.update(order);
      }
      return order;
    }

    return this.mutex.run(order.userId, async () => {
      const freshOrder = (await this.d.repos.pixOrders.byId(order.id)) ?? order;
      const metaChanged = PixService.applyIa2PayMetadata(freshOrder, remote);
      if (freshOrder.status === 'completed' && freshOrder.transactionId) {
        const existingTxn = await this.d.repos.transactions.byId(freshOrder.transactionId);
        let txnUpdated = false;
        if (existingTxn) {
          if (freshOrder.payerName && existingTxn.title === 'Depósito PIX (Brasil)') {
            existingTxn.title = `PIX · ${freshOrder.payerName}`;
            txnUpdated = true;
          }
          if (freshOrder.payerName && existingTxn.payerName !== freshOrder.payerName) {
            existingTxn.payerName = freshOrder.payerName;
            txnUpdated = true;
          }
          if (freshOrder.payerDocument && existingTxn.payerDocument !== freshOrder.payerDocument) {
            existingTxn.payerDocument = freshOrder.payerDocument;
            txnUpdated = true;
          }
          if (freshOrder.payerBankIspb && existingTxn.payerBankIspb !== freshOrder.payerBankIspb) {
            existingTxn.payerBankIspb = freshOrder.payerBankIspb;
            txnUpdated = true;
          }
          if (freshOrder.endToEndId && existingTxn.endToEndId !== freshOrder.endToEndId) {
            existingTxn.endToEndId = freshOrder.endToEndId;
            txnUpdated = true;
          }
          const desc = PixService.buildPayerDescription(freshOrder);
          if (desc !== existingTxn.description) {
            existingTxn.description = desc;
            txnUpdated = true;
          }
          if (txnUpdated) {
            existingTxn.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(existingTxn);
          }
        }
        if (metaChanged) {
          freshOrder.updatedAt = this.d.clock.now();
          await this.d.repos.pixOrders.update(freshOrder);
        }
        return freshOrder;
      }

      const user = await this.d.repos.users.byId(freshOrder.userId);
      if (!user) return freshOrder;

      const now = this.d.clock.now();
      const providerRef = `ia2pay:${freshOrder.providerOrderId}`;
      const txnId = newId('txn', now);
      const inserted = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: providerRef,
        userId: user.id,
        transactionId: txnId,
        processedAt: now,
        note: 'pix_ia2pay',
      });

      if (inserted) {
        const amountBrl =
          Number.isFinite(remote.fiatAmountBrl) && remote.fiatAmountBrl > 0
            ? BigInt(Math.round(remote.fiatAmountBrl * 100))
            : freshOrder.amountBrlMinor;
        const q = await this.quoteBrlToCop(amountBrl);
        const copMinor = q.copMinor > 0n ? q.copMinor : freshOrder.quotedCopMinor;
        const exceeded = await this.limits.firstExceeded(user, 'deposit_in', copMinor);

        const txn: Transaction = {
          id: txnId,
          userId: user.id,
          type: 'deposit',
          direction: 'in',
          currency: 'COP',
          amountMinor: copMinor,
          feeMinor: 0n,
          status: 'completed',
          title: freshOrder.payerName ? `PIX · ${freshOrder.payerName}` : 'Depósito PIX (Brasil)',
          subtitle: `PIX · R$ ${(Number(amountBrl) / 100).toFixed(2)}`,
          description: PixService.buildPayerDescription(freshOrder),
          conversion: {
            fromCurrency: 'BRL',
            fromAmountMinor: amountBrl,
            toCurrency: 'COP',
            toAmountMinor: copMinor,
            rateScaled: q.rateScaled,
          },
          beneficiaryId: null,
          quoteId: null,
          providerRef,
          payerName: freshOrder.payerName ?? null,
          payerDocument: freshOrder.payerDocument ?? null,
          payerBankIspb: freshOrder.payerBankIspb ?? null,
          endToEndId: freshOrder.endToEndId ?? null,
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
        }
        await this.d.events.publish({ type: 'transaction.created', txn });
        freshOrder.transactionId = txn.id;
        freshOrder.quotedCopMinor = copMinor;
      }

      freshOrder.status = 'completed';
      freshOrder.paidAt = freshOrder.paidAt ?? now;
      freshOrder.updatedAt = now;
      await this.d.repos.pixOrders.update(freshOrder);
      await this.recordPixOrderAudit(
        user,
        'pix_order.credited',
        freshOrder,
        freshOrder.payerName
          ? `PIX acreditado · pagador ${freshOrder.payerName}${freshOrder.endToEndId ? ` · E2E ${freshOrder.endToEndId}` : ''}`
          : 'PIX acreditado automáticamente en COP',
      );
      this.d.logger.info({ userId: user.id, pixOrderId: freshOrder.id, providerOrderId: freshOrder.providerOrderId, transactionId: freshOrder.transactionId }, 'ia2pay receivepix order credited');
      return freshOrder;
    });
  }

  private async recordPixOrderAudit(user: User, action: string, order: PixOrder, reason: string) {
    try {
      const now = this.d.clock.now();
      await this.d.repos.audit.append({
        id: newId('aud', now),
        at: now,
        actor: { id: user.id, email: user.email || user.phone, role: 'support' },
        action,
        targetType: 'pix_order',
        targetId: order.id,
        reason,
        before: null,
        after: {
          orderId: order.id,
          providerOrderId: order.providerOrderId,
          userId: user.id,
          customerName: `${user.firstName} ${user.lastName}`.trim() || user.email,
          amountBrlMinor: toSafeNumber(order.amountBrlMinor),
          quotedCopMinor: toSafeNumber(order.quotedCopMinor),
          status: order.status,
          payerName: order.payerName ?? null,
          payerDocument: order.payerDocument ?? null,
          payerBankIspb: order.payerBankIspb ?? null,
          endToEndId: order.endToEndId ?? null,
          transactionHash: order.transactionHash ?? null,
          transactionId: order.transactionId ?? null,
        },
        ip: null,
        userAgent: null,
      });
    } catch {
      // auditoría best-effort: nunca bloquea el pago
    }
  }

  /** Vista Admin: órdenes PIX temporales (QR Ia2Pay) con quién las generó, pagador, montos y auditoría. */
  async adminListOrders(opts: { status?: string; q?: string; limit?: number } = {}) {
    const [allOrders, allUsers, allAudit] = await Promise.all([
      this.d.repos.pixOrders.listAll(),
      this.d.repos.users.listAll(),
      this.d.repos.audit.list(),
    ]);
    const userById = new Map(allUsers.map((u) => [u.id, u]));
    const sorted = [...allOrders].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

    let totalBrlMinor = 0n;
    let totalCopMinor = 0n;
    let completedCount = 0;
    let openCount = 0;
    let processingCount = 0;
    let expiredOrCanceledCount = 0;

    for (const o of sorted) {
      if (o.status === 'completed') {
        completedCount++;
        totalBrlMinor += o.amountBrlMinor;
        totalCopMinor += o.quotedCopMinor;
      } else if (o.status === 'open') {
        openCount++;
      } else if (o.status === 'processing') {
        processingCount++;
      } else {
        expiredOrCanceledCount++;
      }
    }

    const qLower = opts.q?.trim().toLowerCase() || '';
    const filtered = sorted
      .map((o) => {
        const u = userById.get(o.userId);
        const customerName = u ? `${u.firstName} ${u.lastName}`.trim() || u.email : o.userId;
        const brl = Number(o.amountBrlMinor);
        const cop = Number(o.quotedCopMinor);
        const effectiveRate = brl > 0 ? Number((cop / brl).toFixed(4)) : null;
        return {
          ...this.presentOrder(o),
          userId: o.userId,
          customerName,
          customerEmail: u?.email ?? '',
          customerPhone: u?.phone ?? '',
          idempotencyKey: o.idempotencyKey,
          effectiveRate,
        };
      })
      .filter((o) => {
        if (opts.status && o.status !== opts.status) return false;
        if (!qLower) return true;
        return [
          o.id,
          o.providerOrderId,
          o.customerName,
          o.customerEmail,
          o.customerPhone,
          o.payerName ?? '',
          o.payerDocument ?? '',
          o.endToEndId ?? '',
          o.transactionHash ?? '',
          o.transactionId ?? '',
        ].some((field) => field.toLowerCase().includes(qLower));
      })
      .slice(0, Math.min(Math.max(opts.limit ?? 200, 1), 500));

    const pixAudit = allAudit
      .filter(
        (e) =>
          e.action.startsWith('pix') ||
          e.targetType === 'pix_order' ||
          e.targetType === 'pix_key' ||
          e.action === 'treasury.fx_update' ||
          e.action === 'provider.pix_routing_update',
      )
      .slice(0, 200)
      .map((e) => ({
        id: e.id,
        at: e.at.toISOString(),
        action: e.action,
        actor: e.actor.email,
        targetType: e.targetType,
        targetId: e.targetId,
        reason: e.reason,
        after: e.after ?? null,
      }));

    return {
      summary: {
        totalCount: sorted.length,
        completedCount,
        openCount,
        processingCount,
        expiredOrCanceledCount,
        totalBrlMinor: toSafeNumber(totalBrlMinor),
        totalCopMinor: toSafeNumber(totalCopMinor),
      },
      items: filtered,
      audit: pixAudit,
    };
  }

  /** Procesa webhook de Ia2Pay: busca la orden y verifica su estado real en la API antes de acreditar. */
  async handleIa2PayWebhook(payload: unknown): Promise<{ matched: boolean; orderId: string | null; status?: string }> {
    const obj = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
    const nested = (obj.data && typeof obj.data === 'object' ? obj.data : {}) as Record<string, unknown>;
    const providerOrderId = String(obj.order_id ?? nested.order_id ?? obj.id ?? nested.id ?? '').trim();
    const idempotencyKey = String(obj.idempotency_key ?? nested.idempotency_key ?? '').trim();

    let order: PixOrder | null = null;
    if (providerOrderId) order = await this.d.repos.pixOrders.byProviderOrderId(providerOrderId);
    if (!order && idempotencyKey) order = await this.d.repos.pixOrders.byIdempotencyKey(idempotencyKey);
    if (!order) return { matched: false, orderId: providerOrderId || null };

    const synced = await this.syncIa2PayOrder(order);
    return { matched: true, orderId: synced.id, status: synced.status };
  }
}
