import type { Ia2PayOrder } from '../adapters/ia2pay/index.js';
import type { Container } from '../container.js';

/**
 * Ejecuta un ciclo de conciliación Ia2Pay (Personas + Recaudadores compartiendo 1 sola llamada `listOrders(1, 50)`)
 * y Culqi (Perú). Exportada para permitir pruebas determinísticas sin esperar el intervalo de 6 s.
 */
export async function runReconcileCycle(
  container: Container,
): Promise<{ pix: number; collectors: number; culqi: number }> {
  const { deps, services } = container;
  let prefetched: Map<string, Ia2PayOrder> | undefined;
  let ia2payRateLimited = false;
  if (deps.ia2pay?.listOrders) {
    try {
      const orders = await deps.ia2pay.listOrders(1, 50);
      prefetched = new Map<string, Ia2PayOrder>();
      for (const ord of orders) {
        if (ord.orderId) prefetched.set(ord.orderId, ord);
        if (ord.idempotencyKey) prefetched.set(ord.idempotencyKey, ord);
      }
    } catch (err) {
      const status = (err as { details?: { status?: number } })?.details?.status;
      if (status === 429) {
        ia2payRateLimited = true;
        deps.logger.warn(
          { err: (err as Error).message },
          'ia2pay batch listOrders rate-limited (429); skipping per-order reconcile this cycle',
        );
      } else {
        deps.logger.warn(
          { err: (err as Error).message },
          'ia2pay batch listOrders failed; falling back to per-order reconcile',
        );
      }
    }
  }

  let pix = 0;
  let collectors = 0;
  let culqi = 0;

  if (!ia2payRateLimited) {
    try {
      pix = await services.pix.reconcilePendingOrders(6, prefetched);
      if (pix) deps.logger.info({ credited: pix }, 'ia2pay pix orders credited in background');
    } catch (err) {
      deps.logger.error({ err: (err as Error).message }, 'ia2pay pix reconcile failed');
    }
    try {
      collectors = await services.collectors.reconcilePendingIa2PayCollections(5, prefetched);
      if (collectors) deps.logger.info({ settled: collectors }, 'ia2pay collector collections settled in background');
    } catch (err) {
      deps.logger.error({ err: (err as Error).message }, 'ia2pay collector reconcile failed');
    }
  }
  try {
    culqi = await services.culqi.reconcilePendingOrders();
    if (culqi) deps.logger.info({ credited: culqi }, 'culqi orders credited in background');
  } catch (err) {
    deps.logger.error({ err: (err as Error).message }, 'culqi reconcile failed');
  }

  return { pix, collectors, culqi };
}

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

  // Concilia PIX de Ia2Pay (Personas y Recaudadores) y cobros Perú (Culqi) cada 8 s
  // (7.5 req/min en batch, dejando amplio margen bajo el límite de 30 req/min de Ia2Pay).
  let reconciling = false;
  const reconcile = async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      await runReconcileCycle(container);
    } finally {
      reconciling = false;
    }
  };
  const pixHandle = setInterval(() => void reconcile(), 8_000);
  pixHandle.unref();
  return () => {
    clearInterval(handle);
    clearInterval(pixHandle);
  };
}
