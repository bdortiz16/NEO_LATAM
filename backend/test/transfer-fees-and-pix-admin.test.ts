import { describe, expect, it } from 'vitest';
import type { MockIa2PayGateway } from '../src/adapters/ia2pay/index.js';
import { computeTransferFeeMinor } from '../src/services/runtime-config.js';
import { adminCall, adminLogin } from './admin-helpers.js';
import { approveKyc, makeEnv, registerUser } from './helpers.js';

describe('Tarifas por transferencia (Personas/Empresas), BRL/COP Empresas y Auditoría PIX Admin', () => {
  it('computeTransferFeeMinor calcula $0, valor fijo COP y porcentaje con topes', () => {
    expect(computeTransferFeeMinor(10_000_000n, { mode: 'none', fixedMinor: 150_000, percentBps: 100, minFeeMinor: 0, maxFeeMinor: null })).toBe(0n);
    expect(computeTransferFeeMinor(10_000_000n, { mode: 'fixed', fixedMinor: 150_000, percentBps: 0, minFeeMinor: 0, maxFeeMinor: null })).toBe(150_000n);
    // 0.50% (50 bps) sobre $100.000 COP (10_000_000 centavos) = $500 COP (50_000 centavos)
    expect(computeTransferFeeMinor(10_000_000n, { mode: 'percent', fixedMinor: 0, percentBps: 50, minFeeMinor: 0, maxFeeMinor: null })).toBe(50_000n);
    // Tope mínimo $1.000 COP (100_000 centavos)
    expect(computeTransferFeeMinor(10_000_000n, { mode: 'percent', fixedMinor: 0, percentBps: 50, minFeeMinor: 100_000, maxFeeMinor: null })).toBe(100_000n);
    // Tope máximo $2.000 COP (200_000 centavos) sobre $1.000.000 COP
    expect(computeTransferFeeMinor(100_000_000n, { mode: 'percent', fixedMinor: 0, percentBps: 50, minFeeMinor: 0, maxFeeMinor: 200_000 })).toBe(200_000n);
  });

  it('Admin configura tarifas de transferencia para Personas (por defecto $0 → fijo/porcentaje) y aplica en preview/envío', async () => {
    const env = await makeEnv();
    try {
      const owner = await adminLogin(env, 'owner');
      const def = await adminCall(env, owner.token, 'GET', '/v1/admin/treasury/transfer-fees');
      expect(def.status).toBe(200);
      expect(def.body.personas.mode).toBe('none');
      expect(def.body.empresas.mode).toBe('none');

      // Configurar 1% (100 bps) en Personas y $1.500 COP fijo en Empresas
      const upd = await adminCall(env, owner.token, 'PUT', '/v1/admin/treasury/transfer-fees', {
        personas: { mode: 'percent', fixedMinor: 0, percentBps: 100, minFeeMinor: 0, maxFeeMinor: null },
        empresas: { mode: 'fixed', fixedMinor: 150_000, percentBps: 0, minFeeMinor: 0, maxFeeMinor: null },
        reason: 'Prueba de tarifas diferenciadas Personas y Empresas',
      });
      expect(upd.status).toBe(200);
      expect(upd.body.personas.percentBps).toBe(100);
      expect(upd.body.empresas.fixedMinor).toBe(150_000);

      // En Personas: preview de envío $100.000 COP cobra $1.000 COP (1%)
      const client = await registerUser(env, { firstName: 'Ana', lastName: 'Paz' });
      await approveKyc(env, client);
      await env.container.services.ledger.credit(client.session.userId, 'COP', 20_000_000n, 'seed-fee', 'fx_clearing');
      const res = await client.call('POST', '/v1/beneficiaries/resolve', { alias: '3109876543' });
      const prev = await client.call('POST', '/v1/transfers/preview', {
        resolutionId: res.body.resolutionId,
        amountMinor: 10_000_000,
      });
      expect(prev.status).toBe(200);
      expect(prev.body.feeMinor).toBe(100_000);
      expect(prev.body.totalMinor).toBe(10_100_000);
    } finally {
      await env.close();
    }
  });

  it('Admin configura tasa BRL/COP exclusiva de Empresas sin alterar la de Personas', async () => {
    const env = await makeEnv();
    try {
      const owner = await adminLogin(env, 'owner');
      const upd = await adminCall(env, owner.token, 'PUT', '/v1/admin/treasury/fx', {
        manualBrlToCopRate: 600,
        businessManualBrlToCopRate: 625,
        reason: 'Tasa preferencial BRL/COP para Empresas',
      });
      expect(upd.status).toBe(200);
      expect(upd.body.brlToCopCustomerRate).toBe(600);
      expect(upd.body.businessBrlToCopCustomerRate).toBe(625);
      expect(upd.body.businessManualBrlToCopRate).toBe(625);
    } finally {
      await env.close();
    }
  });

  it('GET /v1/admin/pix-orders lista QR PIX temporales, quién los generó, pagador y auditoría', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const owner = await adminLogin(env, 'owner');
      const client = await registerUser(env, { firstName: 'Lucía', lastName: 'Vera', email: 'lucia.vera@gmail.com' });
      await approveKyc(env, client);

      const ord = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 5000 })).body;
      ia2pay.markOrderPaid(ord.providerOrderId, {
        transactionHash: '0xfeed1234',
        payers: [
          {
            payerName: 'Joao Pereira',
            payerDocument: '98765432100',
            payerBankIspb: '00000000',
            endToEndId: 'E00000000202612181400xyz987654',
            amountBrl: 50,
          },
        ],
      });
      await client.call('GET', `/v1/pix/orders/${ord.id}`);

      const list = await adminCall(env, owner.token, 'GET', '/v1/admin/pix-orders?q=Joao');
      expect(list.status).toBe(200);
      expect(list.body.summary.totalCount).toBe(1);
      expect(list.body.summary.completedCount).toBe(1);
      expect(list.body.summary.totalBrlMinor).toBe(5000);
      expect(list.body.items).toHaveLength(1);
      expect(list.body.items[0]).toMatchObject({
        id: ord.id,
        customerName: 'Lucía Vera',
        customerEmail: 'lucia.vera@gmail.com',
        payerName: 'Joao Pereira',
        payerDocument: '98765432100',
        endToEndId: 'E00000000202612181400xyz987654',
        transactionHash: '0xfeed1234',
        status: 'completed',
      });
      const actions = (list.body.audit as Array<{ action: string }>).map((a) => a.action);
      expect(actions).toContain('pix_order.created');
      expect(actions).toContain('pix_order.credited');
    } finally {
      await env.close();
    }
  });
});
