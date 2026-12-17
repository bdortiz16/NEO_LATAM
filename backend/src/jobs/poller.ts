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
    try {
      const r = await services.deposits.poll();
      if (r.credited) deps.logger.info({ credited: r.credited }, 'deposits credited');
      const changed = await services.transfers.syncPending();
      if (changed) deps.logger.info({ changed }, 'pending transfers updated');
      const cardTxns = await services.cards.syncPurchases();
      if (cardTxns) deps.logger.info({ cardTxns }, 'card purchases synced');
      const matured = await services.savings.processMaturities();
      if (matured.completedCount) deps.logger.info({ completedCount: matured.completedCount }, 'savings blocks matured and credited');
      const overdue = await services.loans.syncOverdueLoans();
      if (overdue) deps.logger.info({ overdue }, 'overdue loans flagged');
    } catch (err) {
      deps.logger.error({ err: (err as Error).message }, 'poller tick failed');
    } finally {
      running = false;
    }
  };
  const handle = setInterval(() => void tick(), config.DEPOSIT_POLL_INTERVAL_MS);
  handle.unref();
  void tick();

  // Concilia PIX de Ia2Pay (Personas y Recaudadores) cada 15 s: acredita y notifica aunque la app esté cerrada.
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      const pix = await services.pix.reconcilePendingOrders();
      if (pix) deps.logger.info({ credited: pix }, 'ia2pay pix orders credited in background');
      const cols = await services.collectors.reconcilePendingIa2PayCollections();
      if (cols) deps.logger.info({ settled: cols }, 'ia2pay collector collections settled in background');
    } catch (err) {
      deps.logger.error({ err: (err as Error).message }, 'ia2pay reconcile tick failed');
    } finally {
      reconciling = false;
    }
  };
  const pixHandle = setInterval(() => void reconcile(), 15_000);
  pixHandle.unref();
  return () => {
    clearInterval(handle);
    clearInterval(pixHandle);
  };
}
