import type { Container } from '../container.js';

/**
 * Job de sondeo: depósitos Bre-B entrantes + estado de envíos pendientes en Coinsenda.
 * No es un webhook: Coinsenda avisa por su canal de tiempo real, así que se relee
 * la ventana de los 200 depósitos más recientes cada N segundos.
 * En producción: un solo worker (lock distribuido) o cola dedicada.
 */
export function startPoller(container: Container): () => void {
  const { deps, services, config } = container;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    // Vencimiento de tarjetas temporales: aislado para que un fallo de otro proveedor no lo bloquee.
    try {
      const expiredCards = await services.cards.expireTemporaryCards();
      if (expiredCards) deps.logger.info({ expiredCards }, 'temporary virtual cards expired');
    } catch (err) {
      deps.logger.error({ err: (err as Error).message }, 'temporary card expiry sweep failed');
    }
    const safeRun = async (label: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        deps.logger.error({ err: (err as Error).message }, `${label} failed`);
      }
    };
    try {
      await safeRun('deposits.poll', async () => {
        const r = await services.deposits.poll();
        if (r.credited) deps.logger.info({ credited: r.credited }, 'deposits credited');
      });
      await safeRun('transfers.syncPending', async () => {
        const changed = await services.transfers.syncPending();
        if (changed) deps.logger.info({ changed }, 'pending transfers updated');
      });
      await safeRun('cards.syncPurchases', async () => {
        const cardTxns = await services.cards.syncPurchases();
        if (cardTxns) deps.logger.info({ cardTxns }, 'card purchases synced');
      });
      await safeRun('savings.processMaturities', async () => {
        const matured = await services.savings.processMaturities();
        if (matured.completedCount) deps.logger.info({ completedCount: matured.completedCount }, 'savings blocks matured and credited');
      });
      await safeRun('loans.syncOverdueLoans', async () => {
        const overdue = await services.loans.syncOverdueLoans();
        if (overdue) deps.logger.info({ overdue }, 'overdue loans flagged');
      });
    } finally {
      running = false;
    }
  };
  const handle = setInterval(() => void tick(), config.DEPOSIT_POLL_INTERVAL_MS);
  handle.unref();
  void tick();

  // Concilia PIX de Ia2Pay (Personas y Recaudadores) y cobros Perú (Culqi) cada 6 s:
  // acredita y envía Push APNs en segundos aunque la app esté cerrada o bloqueada.
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      try {
        const pix = await services.pix.reconcilePendingOrders();
        if (pix) deps.logger.info({ credited: pix }, 'ia2pay pix orders credited in background');
      } catch (err) {
        deps.logger.error({ err: (err as Error).message }, 'ia2pay pix reconcile failed');
      }
      try {
        const cols = await services.collectors.reconcilePendingIa2PayCollections();
        if (cols) deps.logger.info({ settled: cols }, 'ia2pay collector collections settled in background');
      } catch (err) {
        deps.logger.error({ err: (err as Error).message }, 'ia2pay collector reconcile failed');
      }
      try {
        const culqi = await services.culqi.reconcilePendingOrders();
        if (culqi) deps.logger.info({ credited: culqi }, 'culqi orders credited in background');
      } catch (err) {
        deps.logger.error({ err: (err as Error).message }, 'culqi reconcile failed');
      }
    } finally {
      reconciling = false;
    }
  };
  const pixHandle = setInterval(() => void reconcile(), 6_000);
  pixHandle.unref();
  return () => {
    clearInterval(handle);
    clearInterval(pixHandle);
  };
}
