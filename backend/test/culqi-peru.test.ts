import { describe, expect, it } from 'vitest';
import { MockCulqiGateway } from '../src/adapters/culqi/index.js';
import { approveKyc, makeEnv, registerUser } from './helpers.js';

describe('Culqi API v2 · Cobros en Perú (Yape, Plin/Billeteras QR y Tarjeta → COP)', () => {
  it('flujo E2E: cotiza PEN→COP, genera link de pago, cobra con Yape y acredita COP una sola vez', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env, { firstName: 'Bryan', lastName: 'Ortiz' });
      await approveKyc(env, client);

      // 1) Cotización S/ 100,00 (10000 céntimos)
      const qRes = await client.call('GET', '/v1/peru/quote?amountPenMinor=10000');
      expect(qRes.status).toBe(200);
      expect(qRes.body.amountPenMinor).toBe(10000);
      expect(qRes.body.amountCopMinor).toBeGreaterThan(0);
      expect(qRes.body.provider).toBe('culqi');

      // 2) Crear link de pago
      const createRes = await client.call('POST', '/v1/peru/orders', {
        amountPenMinor: 10000,
        description: 'Cobro prueba Perú',
      });
      expect(createRes.status).toBe(200);
      const order = createRes.body;
      expect(order.status).toBe('open');
      expect(order.paymentUrl).toContain(`/pagar/?id=${order.id}`);

      // 3) Página pública lee los datos del link sin autenticación
      const pubRes = await env.app.inject({ method: 'GET', url: `/v1/public/culqi/orders/${order.id}` });
      expect(pubRes.statusCode).toBe(200);
      expect(pubRes.json()).toMatchObject({
        id: order.id,
        recipientName: 'Bryan Ortiz',
        amountPenMinor: 10000,
        status: 'open',
      });

      // 4) Pagador paga con Yape (token ype_...)
      const chargeRes = await env.app.inject({
        method: 'POST',
        url: `/v1/public/culqi/orders/${order.id}/charge`,
        payload: { tokenId: 'ype_test_1234567890', email: 'pagador@peru.pe' },
      });
      expect(chargeRes.statusCode).toBe(200);
      expect(chargeRes.json()).toMatchObject({
        id: order.id,
        status: 'completed',
        paymentMethod: 'yape',
      });

      // 5) Reintento idempotente no duplica saldo
      const chargeRes2 = await env.app.inject({
        method: 'POST',
        url: `/v1/public/culqi/orders/${order.id}/charge`,
        payload: { tokenId: 'ype_test_1234567890', email: 'pagador@peru.pe' },
      });
      expect(chargeRes2.statusCode).toBe(200);

      // 6) Saldo COP acreditado exactamente una vez
      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
    } finally {
      await env.close();
    }
  });

  it('flujo E2E Plin / Billetera QR: webhook order.status.changed verifica contra Culqi y acredita COP', async () => {
    const env = await makeEnv();
    const culqi = env.container.deps.culqi as MockCulqiGateway;
    try {
      const client = await registerUser(env, { firstName: 'Camila', lastName: 'Ríos' });
      await approveKyc(env, client);

      const createRes = await client.call('POST', '/v1/peru/orders', { amountPenMinor: 5000 });
      expect(createRes.status).toBe(200);
      const order = createRes.body;

      // Simula que el cliente pagó el QR con Plin en Culqi
      culqi.markOrderPaid(order.providerOrderId);

      const wh = await env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/culqi',
        payload: {
          type: 'order.status.changed',
          data: JSON.stringify({ id: order.providerOrderId, state: 'paid' }),
        },
      });
      expect(wh.statusCode).toBe(200);
      expect(wh.json()).toMatchObject({ ok: true, matched: true, status: 'completed' });

      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
    } finally {
      await env.close();
    }
  });
});
