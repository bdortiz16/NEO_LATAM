import { randomUUID } from 'node:crypto';
import { parseMonoWebhookEvent, verifyMonoWebhookSignature } from '../adapters/mono/webhook.js';
import { presentTransaction, type TransactionJson } from '../domain/presenters.js';
import type { Transaction, User } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { AppError, isAppError } from '../lib/errors.js';
import { AMBIGUOUS_PROVIDER_REASON, AMBIGUOUS_REVIEW_AFTER_MS, isDefinitiveProviderRejection } from '../lib/provider-errors.js';
import type { MonoTransferLookup, MonoTransferState, WithdrawState } from '../ports/index.js';
import type { BeneficiaryService } from './beneficiaries.js';
import type { KeyedMutex, ServiceDeps } from './deps.js';
import type { IdempotencyService } from './idempotency.js';
import { requireKycApproved } from './kyc.js';
import type { LedgerService } from './ledger.js';
import type { LimitsService } from './limits.js';
import { assertNewDeviceCooldown } from './identity.js';
import { assertNotAppReviewAccount, assertNotFrozen, computeTransferFeeMinor, getTransferFeesSettings } from './runtime-config.js';

const FINAL_OK: WithdrawState[] = ['accepted'];
const FINAL_FAIL: WithdrawState[] = ['rejected', 'canceled', 'failed'];

/** Envíos Bre-B (salida COP): Mono directo (Bre-B Participant) o Coinsenda fallback. */
export class TransferService {
  /** Recaudo (collections Mono): lo engancha el container hacia BusinessService. */
  onCollectionEvent?: (evt: { eventName: string; collectionId: string | null }) => Promise<void>;

  private readonly consumedTargetIds = new Set<string>();

  constructor(
    private readonly d: ServiceDeps,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly beneficiaries: BeneficiaryService,
    private readonly idem: IdempotencyService,
    private readonly mutex: KeyedMutex,
  ) {}

  private async feeFor(amountMinor: bigint): Promise<bigint> {
    const fees = await getTransferFeesSettings(this.d);
    return computeTransferFeeMinor(amountMinor, fees.value.personas);
  }

  private async activeBeneficiary(userId: string, beneficiaryId: string) {
    const b = await this.beneficiaries.getOwned(userId, beneficiaryId);
    if (b.status !== 'active') {
      throw new AppError('BENEFICIARY_NOT_ACTIVE', 'El beneficiario no está activo', { status: b.status });
    }
    return b;
  }

  async preview(
    user: User,
    target: string | { beneficiaryId?: string; resolutionId?: string },
    amountMinor: number,
    ctx: { deviceId?: string } = {},
  ) {
    requireKycApproved(user);
    await assertNotFrozen(this.d, user.id);
    await assertNewDeviceCooldown(this.d, ctx.deviceId, BigInt(amountMinor));
    const beneficiaryId = typeof target === 'string' ? target : target.beneficiaryId;
    const resolutionId = typeof target === 'string' ? undefined : target.resolutionId;
    if (beneficiaryId) {
      await this.activeBeneficiary(user.id, beneficiaryId);
    } else if (resolutionId) {
      const res = await this.d.repos.resolutions.byId(resolutionId);
      if (!res || res.userId !== user.id) {
        throw new AppError('NOT_FOUND', 'Resolución no encontrada');
      }
      if (res.expiresAt <= this.d.clock.now()) {
        throw new AppError('VALIDATION_ERROR', 'La consulta del destinatario venció, vuelve a escanear o consultar la llave', {
          field: 'resolutionId',
        });
      }
    } else {
      throw new AppError('VALIDATION_ERROR', 'Destinatario requerido', { field: 'beneficiaryId' });
    }
    const amount = BigInt(amountMinor);
    const fee = await this.feeFor(amount);
    await this.limits.assertWithin(user, 'transfer_out', amount);
    const wallet = await this.ledger.wallet(user.id, 'COP');
    if (wallet.availableMinor < amount + fee) {
      throw new AppError('INSUFFICIENT_FUNDS', 'Saldo insuficiente', { availableMinor: Number(wallet.availableMinor) });
    }
    return { amount, fee, total: amount + fee, limits: await this.limits.snapshot(user) };
  }

  async execute(
    user: User,
    input: { beneficiaryId?: string; resolutionId?: string; amountMinor: number; description?: string; idempotencyKey: string },
    ctx: { deviceId?: string } = {},
  ): Promise<{ status: number; body: TransactionJson }> {
    requireKycApproved(user);
    // Enfriamiento de dispositivo nuevo (step-up): tope por operación durante las primeras horas.
    await assertNewDeviceCooldown(this.d, ctx.deviceId, BigInt(input.amountMinor));
    return this.mutex.run(user.id, () =>
      this.idem.run(user.id, 'transfer', input.idempotencyKey, input, async () => {
        let beneficiaryId = input.beneficiaryId;
        let resolvedTargetId: string | null = null;
        if (!beneficiaryId && input.resolutionId) {
          const res = await this.d.repos.resolutions.byId(input.resolutionId);
          if (res?.providerTargetId && !this.consumedTargetIds.has(res.providerTargetId)) {
            resolvedTargetId = res.providerTargetId;
            this.consumedTargetIds.add(res.providerTargetId);
          }
          const { beneficiary, aml } = await this.beneficiaries.create(user, { resolutionId: input.resolutionId });
          const { presentBeneficiary } = await import('../domain/presenters.js');
          const json = presentBeneficiary(beneficiary, aml);
          if (beneficiary.status === 'rejected') {
            throw new AppError('AML_REJECTED', 'No es posible enviar dinero a este destinatario', { beneficiary: json });
          }
          if (beneficiary.status === 'pending_review') {
            throw new AppError(
              'AML_REVIEW',
              'El destinatario requiere revisión de cumplimiento antes del primer envío. Te avisaremos cuando esté activo.',
              { beneficiary: json },
            );
          }
          beneficiaryId = beneficiary.id;
        }
        if (!beneficiaryId) {
          throw new AppError('VALIDATION_ERROR', 'Destinatario requerido', { field: 'beneficiaryId' });
        }
        const txn = await this.doExecute(user, {
          beneficiaryId,
          targetId: resolvedTargetId,
          amountMinor: input.amountMinor,
          description: input.description,
          idempotencyKey: input.idempotencyKey,
        });
        return { status: 201, body: presentTransaction(txn) };
      }),
    );
  }

  private async doExecute(
    user: User,
    input: { beneficiaryId: string; targetId?: string | null; amountMinor: number; description?: string; idempotencyKey: string },
  ): Promise<Transaction> {
    await assertNotFrozen(this.d, user.id);
    assertNotAppReviewAccount(user, 'envíos Bre-B');
    const b = await this.activeBeneficiary(user.id, input.beneficiaryId);
    const amount = BigInt(input.amountMinor);
    const fee = await this.feeFor(amount);
    const total = amount + fee;
    await this.limits.assertWithin(user, 'transfer_out', amount);
    const wallet = await this.ledger.wallet(user.id, 'COP');
    if (wallet.availableMinor < total) {
      throw new AppError('INSUFFICIENT_FUNDS', 'Saldo insuficiente', { availableMinor: Number(wallet.availableMinor) });
    }

    const now = this.d.clock.now();
    const txn: Transaction = {
      id: newId('txn', now),
      userId: user.id,
      type: 'transfer',
      direction: 'out',
      currency: 'COP',
      amountMinor: amount,
      feeMinor: fee,
      status: 'pending',
      title: b.nickname ?? b.holderName,
      subtitle: `Bre-B · ${b.alias}`,
      description: input.description?.trim() || null,
      conversion: null,
      beneficiaryId: b.id,
      quoteId: null,
      providerRef: null,
      flagged: false,
      failureReason: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.d.repos.transactions.create(txn);
    await this.ledger.hold(user.id, 'COP', total, txn.id);
    await this.limits.record(user.id, 'transfer_out', amount, txn.id);
    await this.d.events.publish({ type: 'transaction.created', txn: { ...txn } });

    if (this.d.mono) {
      try {
        const result = await this.d.mono.createOutgoingTransfer({
          targetId: input.targetId ?? null,
          queryValue: input.targetId ? null : b.alias,
          amountMinor: amount,
          externalId: txn.id,
          idempotencyKey: input.idempotencyKey || randomUUID(),
          description: txn.description ?? `Envío Bre-B · ${b.alias}`,
          expectedCreditor: input.targetId
            ? null
            : {
                documentType: b.documentType,
                documentNumber: b.documentNumber,
              },
        });
        if (result.transferId) {
          txn.providerRef = result.transferId;
          await this.d.repos.transactions.update(txn);
        }
        if (result.batchStatus === 'rejected') {
          await this.fail(txn, result.rejectionReason ?? result.rejectionCode ?? 'mono_rejected');
          const rejText = `${result.rejectionCode ?? ''} ${result.rejectionReason ?? ''}`.toLowerCase();
          const msg =
            result.rejectionCode === 'target_creditor_mismatch'
              ? 'El titular de la llave Bre-B cambió; vuelve a consultar la llave antes de enviar.'
              : rejText.includes('insufficient')
                ? 'La cuenta de liquidación en Mono no tiene saldo suficiente para este envío.'
                : result.rejectionReason && result.rejectionReason !== 'transfer_rejected_by_mono'
                  ? `Mono rechazó el envío: ${result.rejectionReason}`
                  : 'No se pudo completar el envío por Bre-B con Mono';
          throw new AppError('PROVIDER_ERROR', msg, {
            transactionId: txn.id,
            provider: 'mono',
            code: result.rejectionCode ?? null,
          });
        }
        await this.applyMonoTransferState(txn, result.state, result.rejectionReason ?? null);
        return txn;
      } catch (err) {
        if (isAppError(err) && err.code === 'PROVIDER_ERROR' && err.details?.transactionId === txn.id) {
          throw err;
        }
        const rawMsg = isAppError(err) ? err.message : (err as Error)?.message || 'mono_provider_error';
        // Si la transacción ya salió de `pending` (p. ej. se liquidó y falló algo posterior) no se toca el hold.
        if (txn.status !== 'pending') throw err;

        if (!isDefinitiveProviderRejection(err)) {
          // Resultado AMBIGUO (timeout / red / 5xx / 409 / error no tipado): Mono pudo haber ejecutado el pago.
          // NO se libera la retención ni se marca failed: queda `pending` con el hold intacto y `syncPending`
          // concilia consultando a Mono por external_id (= txn.id).
          txn.failureReason = AMBIGUOUS_PROVIDER_REASON;
          txn.updatedAt = this.d.clock.now();
          await this.d.repos.transactions.update(txn);
          await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
          this.d.logger.error(
            { txnId: txn.id, err: rawMsg },
            'mono transfer outcome AMBIGUOUS: hold kept, transaction left pending for reconciliation',
          );
          return txn;
        }

        // Rechazo DEFINITIVO del proveedor (validación 4xx): el pago no se ejecutó → se revierte la retención.
        await this.fail(txn, rawMsg);
        this.d.logger.error({ txnId: txn.id, err: rawMsg }, 'mono transfer failed');
        const lower = rawMsg.toLowerCase();
        const userMsg = lower.includes('insufficient')
          ? 'La cuenta de liquidación en Mono no tiene saldo suficiente para este envío.'
          : isAppError(err) && err.message
            ? err.message
            : 'No se pudo completar el envío con el proveedor';
        throw new AppError('PROVIDER_ERROR', userMsg, {
          transactionId: txn.id,
          provider: 'mono',
          reason: rawMsg,
        });
      }
    }

    try {
      const readyBen = b.providerWithdrawAccountId ? b : await this.beneficiaries.ensureWithdrawAccount(b);
      const w = await this.d.coinsenda.createWithdraw({
        withdrawAccountId: readyBen.providerWithdrawAccountId!,
        amountMinor: amount,
        reference: txn.id,
      });
      txn.providerRef = w.withdrawId;
      await this.d.repos.transactions.update(txn);
      const confirmed = await this.d.coinsenda.confirmWithdraw(w.withdrawId);
      await this.applyWithdrawState(txn, confirmed.state);
    } catch (err) {
      // Si Coinsenda no confirmó el retiro: se revierte la retención y se anula el uso de límites.
      await this.fail(txn, isAppError(err) ? err.message : 'provider_error');
      this.d.logger.error({ txnId: txn.id, err: (err as Error).message }, 'transfer failed at provider');
      throw new AppError('PROVIDER_ERROR', 'No se pudo completar el envío con el proveedor', {
        transactionId: txn.id,
        provider: 'coinsenda',
      });
    }
    return txn;
  }

  /** Aplica el estado del retiro en Coinsenda a la transacción. */
  async applyWithdrawState(txn: Transaction, state: WithdrawState): Promise<void> {
    if (txn.status !== 'pending') return;
    if (FINAL_OK.includes(state)) {
      await this.ledger.settleHold(txn.userId, txn.currency, txn.amountMinor, txn.feeMinor, txn.id);
      txn.status = 'completed';
      txn.updatedAt = this.d.clock.now();
      await this.d.repos.transactions.update(txn);
      await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
    } else if (FINAL_FAIL.includes(state)) {
      await this.fail(txn, `withdraw_${state}`);
    }
  }

  /**
   * Aplica el ciclo de vida completo de Mono Outgoing Transfers:
   * `created -> processing -> target_resolved -> held -> sent_to_breb_provider -> successful | failed`
   * más los eventos de reconciliación tardía (`reversed`, `reapplied`).
   */
  async applyMonoTransferState(txn: Transaction, state: MonoTransferState, reason: string | null = null): Promise<void> {
    const now = this.d.clock.now();

    if (state === 'successful') {
      if (txn.status === 'pending') {
        await this.ledger.settleHold(txn.userId, txn.currency, txn.amountMinor, txn.feeMinor, txn.id);
        txn.status = 'completed';
        txn.failureReason = null;
        txn.updatedAt = now;
        await this.d.repos.transactions.update(txn);
        await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
      }
      return;
    }

    if (state === 'failed' || state === 'canceled') {
      if (txn.status === 'pending') {
        await this.fail(txn, reason ?? `mono_${state}`);
      }
      return;
    }

    if (state === 'reversed') {
      // Estado FINAL en Mono: llega sobre una dispersión `successful` o `reapplied` (nunca hay `reapplied` después).
      if (txn.status === 'completed') {
        await this.ledger.reverseTransaction(txn.id);
        await this.limits.voidFor(txn.id);
        await this.refundSourceAccountSpent(txn);
        txn.status = 'reversed';
        txn.failureReason = reason ?? 'mono_reversed';
        txn.updatedAt = now;
        await this.d.repos.transactions.update(txn);
        await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
        this.d.logger.warn({ txnId: txn.id, providerRef: txn.providerRef }, 'mono transfer reversed by reconciliation webhook (final)');
      } else if (txn.status === 'pending') {
        await this.fail(txn, reason ?? 'mono_reversed');
      }
      return;
    }

    if (state === 'reapplied') {
      // Llega sobre una dispersión que había quedado en `failed` cuando Bre-B confirma tardíamente que sí liquidó.
      if (txn.status === 'failed') {
        const total = txn.amountMinor + txn.feeMinor;
        const wallet = await this.ledger.wallet(txn.userId, txn.currency);
        const covered = wallet.availableMinor >= total;
        const shortfallMinor = covered ? 0n : total - wallet.availableMinor;

        // Se vuelve a debitar contablemente (hold + settleHold) para mantener el libro cuadrado contra breb_settlement.
        await this.ledger.hold(txn.userId, txn.currency, total, txn.id);
        await this.ledger.settleHold(txn.userId, txn.currency, txn.amountMinor, txn.feeMinor, txn.id);
        await this.limits.record(txn.userId, 'transfer_out', txn.amountMinor, txn.id);
        await this.chargeSourceAccountSpent(txn);

        txn.status = 'completed';
        txn.failureReason = reason ? `reapplied:${reason}` : null;
        if (!covered) txn.flagged = true;
        txn.updatedAt = now;
        await this.d.repos.transactions.update(txn);
        await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });

        if (!covered) {
          // El usuario ya usó parcial o totalmente el saldo devuelto: congelar retiros/operaciones y escalar a Riesgo/Cobranza.
          const { getCustomerControl } = await import('./runtime-config.js');
          const control = await getCustomerControl(this.d, txn.userId);
          if (control.status !== 'frozen') {
            control.status = 'frozen';
            control.frozenAt = now;
            control.frozenReason = `Saldo en descubierto (${Number(shortfallMinor)} minor COP) por reaplicación Bre-B (${txn.id})`;
            control.updatedAt = now;
            await this.d.repos.customerControls.upsert(control);
          }

          const alert = {
            id: newId('alr', now),
            type: 'reapplied_overdraft' as const,
            severity: 'high' as const,
            customerId: txn.userId,
            transactionId: txn.id,
            description: `Dispersión ${txn.id} reaplicada por Bre-B tras failed previo sin saldo suficiente (descubierto ${Number(shortfallMinor)} minor COP). Cuenta congelada para cobro/compensación.`,
            uiafSuggested: false,
            status: 'open' as const,
            resolution: null,
            resolutionNote: null,
            reportToUiaf: false,
            createdAt: now,
            resolvedAt: null,
            resolvedBy: null,
          };
          await this.d.repos.alerts.create(alert);
          await this.d.events.publish({ type: 'compliance.alert', alert });
          this.d.logger.error(
            { txnId: txn.id, userId: txn.userId, providerRef: txn.providerRef, shortfallMinor: Number(shortfallMinor) },
            'mono transfer reapplied with insufficient balance: ledger debited, account frozen, alert created',
          );
        } else {
          this.d.logger.info({ txnId: txn.id, providerRef: txn.providerRef }, 'mono transfer reapplied from failed: balance debited and completed');
        }
      } else if (txn.status === 'pending') {
        await this.ledger.settleHold(txn.userId, txn.currency, txn.amountMinor, txn.feeMinor, txn.id);
        txn.status = 'completed';
        txn.failureReason = null;
        txn.updatedAt = now;
        await this.d.repos.transactions.update(txn);
        await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
      }
      // Si ya estaba `reversed` (final) o `completed`, no se vuelve a debitar.
    }
  }

  /** Procesa webhooks entrantes de Mono validando firma HMAC-SHA256 `Mono-Signature`. */
  async handleMonoWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    payload: unknown,
  ): Promise<{ ok: true; kind: string; matched?: boolean }> {
    const valid = this.d.mono
      ? this.d.mono.verifyWebhookSignature(rawBody, signatureHeader)
      : verifyMonoWebhookSignature([this.d.config.MONO_WEBHOOK_SECRET, this.d.config.MONO_SANDBOX_WEBHOOK_SECRET], rawBody, signatureHeader);
    if (!valid) {
      this.d.logger.warn(
        {
          hasSecret: Boolean(this.d.config.MONO_WEBHOOK_SECRET),
          secretLen: this.d.config.MONO_WEBHOOK_SECRET?.trim().length ?? 0,
          hasSandboxSecret: Boolean(this.d.config.MONO_SANDBOX_WEBHOOK_SECRET),
          hasRawBody: Boolean(rawBody),
          rawBodyLen: rawBody?.length ?? 0,
          hasSigHeader: Boolean(signatureHeader),
          sigHeaderLen: signatureHeader?.length ?? 0,
          hasTimestampFormat: Boolean(signatureHeader?.includes('t=') && signatureHeader?.includes('v1=')),
        },
        'mono webhook signature rejected',
      );
      throw new AppError('UNAUTHORIZED', 'Firma Mono-Signature inválida');
    }

    const parsed = parseMonoWebhookEvent(payload);
    if (parsed.kind === 'target_resolution') {
      this.d.logger.info(
        { eventName: parsed.eventName, targetId: parsed.targetId, state: parsed.resolutionState },
        'mono target_resolution webhook processed',
      );
      return { ok: true, kind: 'target_resolution' };
    }

    if (parsed.kind === 'collection') {
      // Recaudo Bre-B (collections): por ahora se registra para conciliación y validación con Mono.
      this.d.logger.info(
        {
          eventName: parsed.eventName,
          collectionId: parsed.collectionId,
          attemptId: parsed.attemptId,
          externalId: parsed.externalId,
          state: parsed.state,
          amountMinor: parsed.amountMinor,
        },
        'mono collection webhook received',
      );
      if (this.onCollectionEvent) {
        try {
          await this.onCollectionEvent({ eventName: parsed.eventName, collectionId: parsed.collectionId });
        } catch (err) {
          // Se responde 200 igual: la conciliación (panel / reconcile) recupera el abono.
          this.d.logger.error({ err: (err as Error).message, collectionId: parsed.collectionId }, 'collection webhook handling failed');
        }
      }
      return { ok: true, kind: 'collection' };
    }

    if (parsed.kind !== 'outgoing_transfer') {
      return { ok: true, kind: parsed.kind };
    }

    let txn: Transaction | null = parsed.externalId ? await this.d.repos.transactions.byId(parsed.externalId) : null;
    if (!txn && parsed.transferId) {
      txn = (await this.d.repos.transactions.listAll()).find((t) => t.providerRef === parsed.transferId) ?? null;
    }
    if (!txn || txn.type !== 'transfer') {
      this.d.logger.warn(
        { externalId: parsed.externalId, transferId: parsed.transferId, eventName: parsed.eventName },
        'mono webhook transfer not found locally',
      );
      return { ok: true, kind: 'outgoing_transfer', matched: false };
    }

    await this.mutex.run(txn.userId, async () => {
      const fresh = await this.d.repos.transactions.byId(txn!.id);
      if (!fresh) return;
      if (parsed.transferId && !fresh.providerRef) {
        fresh.providerRef = parsed.transferId;
        await this.d.repos.transactions.update(fresh);
      }
      let state = parsed.state;
      let reason = parsed.failureReason;
      if (fresh.status === 'pending' && (state === 'failed' || state === 'canceled' || state === 'reversed') && this.d.mono) {
        // Un `failed` del payload libera fondos: nunca se confía solo en el webhook (replay / payload manipulado /
        // evento fuera de orden). Se confirma el estado REAL con un GET a Mono; si no se puede confirmar, no se libera
        // (el job `syncPending` reintenta la conciliación).
        const confirmed = await this.lookupMonoTransfer(fresh);
        if (!confirmed) {
          this.d.logger.warn(
            { txnId: fresh.id, claimedState: state },
            'mono webhook claims failure but real state could not be confirmed; hold kept, syncPending will reconcile',
          );
          return;
        }
        if (confirmed.state !== state) {
          this.d.logger.warn(
            { txnId: fresh.id, claimedState: state, realState: confirmed.state },
            'mono webhook state differs from real Mono state; using the real one',
          );
        }
        state = confirmed.state;
        reason = confirmed.failureReason ?? reason;
      }
      await this.applyMonoTransferState(fresh, state, reason);
    });

    return { ok: true, kind: 'outgoing_transfer', matched: true };
  }

  private async refundSourceAccountSpent(txn: Transaction): Promise<void> {
    if (!txn.sourceAccountId) return;
    const sourceAccount = await this.d.repos.brebKeys.byId(txn.sourceAccountId);
    if (!sourceAccount) return;
    const total = txn.amountMinor + txn.feeMinor;
    const prev = sourceAccount.spentMinor ?? 0n;
    sourceAccount.spentMinor = prev > total ? prev - total : 0n;
    await this.d.repos.brebKeys.update(sourceAccount);
  }

  private async chargeSourceAccountSpent(txn: Transaction): Promise<void> {
    if (!txn.sourceAccountId) return;
    const sourceAccount = await this.d.repos.brebKeys.byId(txn.sourceAccountId);
    if (!sourceAccount) return;
    const total = txn.amountMinor + txn.feeMinor;
    sourceAccount.spentMinor = (sourceAccount.spentMinor ?? 0n) + total;
    await this.d.repos.brebKeys.update(sourceAccount);
  }

  private async fail(txn: Transaction, reason: string): Promise<void> {
    await this.ledger.releaseHold(txn.userId, txn.currency, txn.amountMinor + txn.feeMinor, txn.id);
    await this.limits.voidFor(txn.id);
    await this.refundSourceAccountSpent(txn);
    txn.status = 'failed';
    txn.failureReason = reason;
    txn.updatedAt = this.d.clock.now();
    await this.d.repos.transactions.update(txn);
    await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
  }

  /** Elige el resultado de Mono por external_id: si hay uno `successful` prevalece (nunca se debe perder un pago ejecutado). */
  private pickMonoLookup(list: MonoTransferLookup[]): MonoTransferLookup | null {
    return list.find((l) => l.state === 'successful') ?? list[0] ?? null;
  }

  /** Consulta el estado REAL en Mono (por transferId y, si no aparece, por external_id = txn.id). `null` si no se pudo confirmar. */
  private async lookupMonoTransfer(txn: Transaction): Promise<MonoTransferLookup | null> {
    if (!this.d.mono) return null;
    try {
      if (txn.providerRef) {
        const byId = await this.d.mono.getOutgoingTransfer(txn.providerRef);
        if (byId) return byId;
      }
      return this.pickMonoLookup(await this.d.mono.listOutgoingTransfersByExternalId(txn.id));
    } catch (err) {
      this.d.logger.warn({ txnId: txn.id, err: (err as Error).message }, 'mono transfer lookup failed');
      return null;
    }
  }

  /**
   * Transferencia en resultado ambiguo que Mono no reconoce tras 24 h: se marca para revisión manual (`flagged`)
   * SIN liberar la retención (Mono podría haberla ejecutado tarde). Devuelve true si se marcó ahora.
   */
  private async flagStaleAmbiguous(txn: Transaction): Promise<boolean> {
    if (txn.failureReason !== AMBIGUOUS_PROVIDER_REASON) return false;
    if (this.d.clock.now().getTime() - txn.createdAt.getTime() < AMBIGUOUS_REVIEW_AFTER_MS) return false;
    return this.mutex.run(txn.userId, async () => {
      const fresh = await this.d.repos.transactions.byId(txn.id);
      if (!fresh || fresh.status !== 'pending' || fresh.flagged) return false;
      fresh.flagged = true;
      fresh.updatedAt = this.d.clock.now();
      await this.d.repos.transactions.update(fresh);
      await this.d.events.publish({ type: 'transaction.updated', txn: { ...fresh } });
      this.d.logger.error(
        { txnId: fresh.id, userId: fresh.userId, providerRef: fresh.providerRef },
        'ambiguous mono transfer not found at provider after 24h: flagged for MANUAL REVIEW (hold NOT released)',
      );
      return true;
    });
  }

  /** Job: consulta en Mono o Coinsenda los envíos que siguen pendientes. */
  async syncPending(): Promise<number> {
    let changed = 0;
    for (const txn of await this.d.repos.transactions.listPendingTransfers()) {
      // Dispersión COP de Empresas con resultado ambiguo (`dsp_…`): NO es de Mono ni de Coinsenda → conciliación manual.
      if (txn.failureReason === AMBIGUOUS_PROVIDER_REASON && txn.providerRef?.startsWith('dsp_')) continue;
      try {
        if (this.d.mono && !txn.providerRef?.startsWith('wd_')) {
          const lookup = txn.providerRef
            ? ((await this.d.mono.getOutgoingTransfer(txn.providerRef)) ?? this.pickMonoLookup(await this.d.mono.listOutgoingTransfersByExternalId(txn.id)))
            : this.pickMonoLookup(await this.d.mono.listOutgoingTransfersByExternalId(txn.id));
          if (!lookup) {
            if (await this.flagStaleAmbiguous(txn)) changed++;
            continue;
          }
          await this.mutex.run(txn.userId, async () => {
            const fresh = await this.d.repos.transactions.byId(txn.id);
            if (!fresh || fresh.status !== 'pending') return;
            if (lookup.transferId && !fresh.providerRef) {
              fresh.providerRef = lookup.transferId;
              await this.d.repos.transactions.update(fresh);
            }
            await this.applyMonoTransferState(fresh, lookup.state, lookup.failureReason ?? null);
            if (fresh.status !== 'pending') changed++;
          });
          continue;
        }

        if (!txn.providerRef) continue;
        const w = await this.d.coinsenda.getWithdraw(txn.providerRef);
        if (!w) continue;
        await this.mutex.run(txn.userId, async () => {
          const fresh = await this.d.repos.transactions.byId(txn.id);
          if (fresh && fresh.status === 'pending') {
            await this.applyWithdrawState(fresh, w.state);
            if (fresh.status !== 'pending') changed++;
          }
        });
      } catch (err) {
        this.d.logger.warn({ txnId: txn.id, err: (err as Error).message }, 'transfer sync failed');
        // Mono caído más de 24 h con un envío ambiguo: igualmente se escala a revisión manual (sin liberar).
        await this.flagStaleAmbiguous(txn).catch(() => undefined);
      }
    }
    return changed;
  }
}
