import type { Transaction } from '../domain/types.js';
import { newId } from '../lib/clock.js';
import type { CoinsendaDeposit, MonoCollectionAttempt } from '../ports/index.js';
import type { KeyedMutex, ServiceDeps } from './deps.js';
import type { LedgerService } from './ledger.js';
import type { LimitsService } from './limits.js';
import { getCustomerControl } from './runtime-config.js';

/**
 * Ingesta de depósitos Bre-B: sondea Coinsenda (`__get__deposits`, 200 más recientes),
 * atribuye cada depósito al usuario por su llave (deposit_provider_id), deduplica por
 * id de depósito del proveedor y acredita el bolsillo COP.
 *
 * Los depósitos no se pueden rechazar (el dinero ya llegó): si superan el límite
 * deposit_in se acreditan igual pero se marcan (`flagged`) para cumplimiento.
 */
const BREB_WATCH_TTL_MS = 50_000;

export class DepositService {
  private lastPollAtMs = 0;
  private inflightPoll: Promise<{ credited: number; skipped: number }> | null = null;
  private readonly keyWatchedAt = new Map<string, number>();

  constructor(
    private readonly d: ServiceDeps,
    private readonly ledger: LedgerService,
    private readonly limits: LimitsService,
    private readonly mutex: KeyedMutex,
  ) {}

  private async renewActiveBrebWatches(): Promise<void> {
    if (!this.d.coinsenda.subscribeBrebDeposits) return;
    try {
      const activeKeys = await this.d.repos.brebKeys.listActive();
      const nowMs = Date.now();
      const due = activeKeys.filter(
        (k) => k.provider !== 'mono' && k.providerKeyId && nowMs - (this.keyWatchedAt.get(k.providerKeyId) ?? 0) >= BREB_WATCH_TTL_MS,
      );
      if (due.length === 0) return;
      await Promise.all(
        due.map(async (k) => {
          this.keyWatchedAt.set(k.providerKeyId, nowMs);
          try {
            await this.d.coinsenda.subscribeBrebDeposits!(k.providerKeyId);
          } catch {
            this.keyWatchedAt.delete(k.providerKeyId);
          }
        }),
      );
    } catch {
      // Mejor esfuerzo
    }
  }

  async poll(): Promise<{ credited: number; skipped: number }> {
    if (this.inflightPoll) return this.inflightPoll;
    const run = (async () => {
      let credited = 0;
      let skipped = 0;

      // Activa en segundo plano llaves Mono que siguen en estado 'pending' para empezar a recibir abonos sin esperar a que abran la app.
      if (this.d.mono?.getCollection && this.d.repos.brebKeys.listPending) {
        const pendingMono = (await this.d.repos.brebKeys.listPending()).filter(
          (k) => k.provider === 'mono' && Boolean(k.providerKeyId),
        );
        const terminalStates = new Set(['canceled', 'expired', 'rejected', 'disabled', 'failed']);
        for (const k of pendingMono) {
          try {
            const col = await this.d.mono.getCollection(k.providerKeyId);
            if (col && col.keyValue && col.enabled && (col.state === 'ready' || col.state === 'paid')) {
              k.alias = col.keyValue;
              k.status = 'active';
              await this.d.repos.brebKeys.update(k);
              this.d.logger.info({ userId: k.userId, collectionId: k.providerKeyId, alias: k.alias }, 'mono breb key activated in background');
            } else if (col && terminalStates.has(col.state.toLowerCase())) {
              k.status = 'replaced';
              await this.d.repos.brebKeys.update(k);
              this.d.logger.warn(
                { userId: k.userId, collectionId: k.providerKeyId, state: col.state },
                'mono breb key reached terminal state; retired from polling',
              );
            }
          } catch {
            // Mejor esfuerzo
          }
        }
      }

      const activeKeys = await this.d.repos.brebKeys.listActive();
      const monoKeys = activeKeys.filter((k) => k.provider === 'mono' && Boolean(k.providerKeyId));
      const legacyCoinsendaKeys = activeKeys.filter((k) => k.provider !== 'mono' && Boolean(k.providerKeyId));

      if (this.d.mono?.listCollectionAttempts && monoKeys.length > 0) {
        const BATCH_SIZE = 4;
        for (let i = 0; i < monoKeys.length; i += BATCH_SIZE) {
          const batch = monoKeys.slice(i, i + BATCH_SIZE);
          const results = await Promise.allSettled(
            batch.map(async (k) => {
              const res = await this.syncMonoCollection(k.providerKeyId);
              return res.credited;
            }),
          );
          for (let j = 0; j < results.length; j++) {
            const r = results[j]!;
            if (r.status === 'fulfilled') {
              credited += r.value;
            } else {
              const err = r.reason;
              this.d.logger.warn(
                { err: err instanceof Error ? err.message : String(err), collectionId: batch[j]!.providerKeyId },
                'mono collection poll failed',
              );
            }
          }
        }
      }

      if (!this.d.mono || legacyCoinsendaKeys.length > 0) {
        await this.renewActiveBrebWatches();
        const deposits = await this.d.coinsenda.listDeposits();
        // Del más viejo al más nuevo para que el feed quede en orden.
        for (const dep of [...deposits].reverse()) {
          const r = await this.ingest(dep);
          if (r) credited++;
          else skipped++;
        }
      }

      this.lastPollAtMs = Date.now();
      return { credited, skipped };
    })();
    this.inflightPoll = run;
    try {
      return await run;
    } finally {
      if (this.inflightPoll === run) this.inflightPoll = null;
    }
  }

  /** Sondeo oportunista acotado en tiempo cuando la app consulta saldos/movimientos en vivo. */
  async pollIfStale(minIntervalMs = 4_000, maxWaitMs = 1_500): Promise<void> {
    if (Date.now() - this.lastPollAtMs < minIntervalMs) return;
    const task = this.poll().catch((err) => {
      this.d.logger.warn({ err: (err as Error).message }, 'opportunistic deposit poll failed');
    });
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, maxWaitMs);
        t.unref?.();
      }),
    ]);
  }

  private async backfillPayerMetadata(transactionId: string, dep: CoinsendaDeposit): Promise<void> {
    if (!dep.payerName && !dep.payerDocument && !dep.endToEndId) return;
    const existingTxn = await this.d.repos.transactions.byId(transactionId);
    if (!existingTxn) return;
    let changed = false;
    const pName = dep.payerName?.trim() || null;
    const pDoc = dep.payerDocument?.trim() || null;
    const pE2e = dep.endToEndId?.trim() || null;
    if (pName && !existingTxn.payerName) {
      existingTxn.payerName = pName;
      if (existingTxn.title === 'Depósito Bre-B') existingTxn.title = pName;
      changed = true;
    }
    if (pDoc && !existingTxn.payerDocument) {
      existingTxn.payerDocument = pDoc;
      changed = true;
    }
    if (pE2e && !existingTxn.endToEndId) {
      existingTxn.endToEndId = pE2e;
      changed = true;
    }
    if (changed) {
      existingTxn.updatedAt = this.d.clock.now();
      await this.d.repos.transactions.update(existingTxn);
    }
  }

  /** Procesa un depósito; devuelve la transacción creada o null si se omitió. */
  async ingest(dep: CoinsendaDeposit, opts: { allowSingleUserRecovery?: boolean } = {}): Promise<Transaction | null> {
    if (dep.state !== 'accepted') return null;
    const prev = await this.d.repos.processedDeposits.get(dep.id);
    if (prev && prev.transactionId) {
      await this.backfillPayerMetadata(prev.transactionId, dep);
      return null;
    }
    let key = dep.providerKeyId ? await this.d.repos.brebKeys.byProviderKeyId(dep.providerKeyId) : null;
    const now = this.d.clock.now();
    if (!key && dep.providerKeyId && opts.allowSingleUserRecovery !== false) {
      const allUsers = await this.d.repos.users.listAll();
      const singleUser = allUsers.length === 1 ? allUsers[0] : null;
      if (singleUser) {
        const recoveredKey = {
          id: newId('brk', now),
          userId: singleUser.id,
          alias: `@breb_${dep.providerKeyId.slice(-8)}`,
          status: 'replaced' as const,
          holderName: `${singleUser.firstName} ${singleUser.lastName}`.trim(),
          providerKeyId: dep.providerKeyId,
          createdAt: now,
        };
        await this.d.repos.brebKeys.create(recoveredKey);
        key = recoveredKey;
        this.d.logger.info({ providerKeyId: dep.providerKeyId, userId: singleUser.id }, 'recovered deposit provider mapping to user');
      }
    }
    if (!key) {
      // Depósito sin llave de usuario conocida: se registra para conciliación manual.
      const inserted = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: dep.id,
        userId: null,
        transactionId: null,
        processedAt: now,
        note: 'unmatched_breb_key',
      });
      if (inserted) this.d.logger.warn({ depositId: dep.id }, 'unmatched deposit (needs reconciliation)');
      return null;
    }
    return this.mutex.run(key.userId, async () => {
      const user = await this.d.repos.users.byId(key.userId);
      if (!user) return null;
      const txnId = newId('txn', now);
      // Dedupe atómico: si otro proceso ya lo tomó, no se acredita dos veces.
      const fresh = await this.d.repos.processedDeposits.tryInsert({
        providerDepositId: dep.id,
        userId: user.id,
        transactionId: txnId,
        processedAt: now,
        note: null,
      });
      if (!fresh) {
        const existing = await this.d.repos.processedDeposits.get(dep.id);
        if (existing?.transactionId) {
          await this.backfillPayerMetadata(existing.transactionId, dep);
        }
        return null;
      }
      const exceeded = await this.limits.firstExceeded(user, 'deposit_in', dep.amountMinor);
      const txn: Transaction = {
        id: txnId,
        userId: user.id,
        type: 'deposit',
        direction: 'in',
        currency: 'COP',
        amountMinor: dep.amountMinor,
        feeMinor: 0n,
        status: 'completed',
        title: dep.payerName?.trim() || 'Depósito Bre-B',
        subtitle: `Bre-B · ${key.alias || 'llave en aprovisionamiento'}`,
        description: null,
        conversion: null,
        beneficiaryId: null,
        quoteId: null,
        providerRef: dep.id,
        payerName: dep.payerName?.trim() || null,
        payerDocument: dep.payerDocument?.trim() || null,
        endToEndId: dep.endToEndId?.trim() || null,
        flagged: Boolean(exceeded),
        failureReason: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.d.repos.transactions.create(txn);
      await this.ledger.credit(user.id, 'COP', dep.amountMinor, txn.id);
      key.collectedMinor = (key.collectedMinor ?? 0n) + dep.amountMinor;
      await this.d.repos.brebKeys.update(key);
      // Notifica automáticamente a cualquier dispositivo físico (Neo Box / Soundbox) vinculado a esta cuenta Bre-B.
      const linkedDevices = await this.d.repos.businessDevices.listByUser(user.id).catch(() => []);
      const isPrimaryKey = (key.purpose ?? 'primary') === 'primary';
      const pesos = Math.round(Number(dep.amountMinor) / 100);
      const formattedPesos = pesos.toLocaleString('es-CO');
      for (const dev of linkedDevices) {
        if (dev.status === 'blocked' || !dev.voiceEnabled) continue;
        const matches = dev.linkedAccountId === key.id || (isPrimaryKey && dev.linkedAccountId === 'principal');
        if (!matches) continue;
        dev.lastCommand = {
          id: newId('cmd', now),
          type: 'announce_payment',
          amountMinor: dep.amountMinor,
          message: `Pago recibido por ${formattedPesos} pesos`,
          qrImageUrl: null,
          createdAt: now,
          ackAt: null,
        };
        dev.updatedAt = now;
        await this.d.repos.businessDevices.update(dev).catch(() => undefined);
      }
      await this.limits.record(user.id, 'deposit_in', dep.amountMinor, txn.id);
      const control = await getCustomerControl(this.d, user.id);
      if (control.status === 'frozen') {
        // Cuenta congelada por cumplimiento: el dinero entra pero queda retenido hasta descongelar.
        await this.ledger.hold(user.id, 'COP', dep.amountMinor, txn.id);
        control.heldDepositTxnIds.push(txn.id);
        control.updatedAt = now;
        await this.d.repos.customerControls.upsert(control);
        this.d.logger.warn({ userId: user.id, txnId }, 'deposit to frozen account held');
      }
      await this.d.events.publish({ type: 'transaction.created', txn });
      if (exceeded) {
        // TODO(compliance): alerta al oficial de cumplimiento / posible ROS UIAF; evaluar bloqueo de la llave.
        this.d.logger.warn({ userId: user.id, txnId, period: exceeded.period }, 'deposit_in limit exceeded (flagged)');
      }
      return txn;
    });
  }

  // ───────────── Recaudo Mono (collections) ─────────────

  /**
   * Acredita un intento de pago exitoso de una collection Mono. Dedupe por `attemptId`
   * (los reintentos del webhook y las conciliaciones no abonan dos veces).
   */
  async ingestMonoAttempt(attempt: MonoCollectionAttempt): Promise<Transaction | null> {
    if (attempt.state !== 'successful' || attempt.amountMinor <= 0n || !attempt.attemptId) return null;
    return this.ingest(
      {
        id: attempt.attemptId,
        providerKeyId: attempt.collectionId,
        amountMinor: attempt.amountMinor,
        currency: 'COP',
        state: 'accepted',
        payerName: attempt.payerName ?? null,
        payerDocument: attempt.payerDocument ?? null,
        endToEndId: attempt.endToEndId ?? null,
        createdAt: this.d.clock.now(),
        raw: attempt.raw,
      } as CoinsendaDeposit,
      { allowSingleUserRecovery: false },
    );
  }

  /**
   * Consulta a Mono los intentos de la collection (fuente de verdad, no el cuerpo del webhook)
   * y acredita los exitosos que falten.
   */
  async syncMonoCollection(collectionId: string): Promise<{ credited: number; seen: number }> {
    if (!this.d.mono?.listCollectionAttempts) return { credited: 0, seen: 0 };
    const attempts = await this.d.mono.listCollectionAttempts(collectionId);
    let credited = 0;
    // Del más viejo al más nuevo para que el feed quede en orden.
    for (const a of [...attempts].reverse()) {
      if (await this.ingestMonoAttempt(a)) credited++;
    }
    return { credited, seen: attempts.length };
  }
}
