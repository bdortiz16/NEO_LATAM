import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pino } from 'pino';
import { LiveIa2PayGateway, MockIa2PayGateway, isIa2PayOrderPaid, normalizeIa2PayOrderStatus, signIa2PayRequest } from '../src/adapters/ia2pay/index.js';
import { approveKyc, makeEnv, registerUser } from './helpers.js';

describe('Ia2Pay Crypto API v2 · Recepción PIX (Neo Personas)', () => {
  it('firma HMAC-SHA256 exactamente según la especificación de Ia2Pay v2', () => {
    const sig = signIa2PayRequest({
      method: 'POST',
      path: '/v2/crypto_api/orders/receivepix',
      timestampMs: '1700000000000',
      rawBody: '{"idempotencyKey":"k1","fiatAmount":250,"coin":"USDT"}',
      apiSecret: 'test-secret',
    });
    const expected = createHmac('sha256', 'test-secret')
      .update('POST/v2/crypto_api/orders/receivepix1700000000000{"idempotencyKey":"k1","fiatAmount":250,"coin":"USDT"}', 'utf8')
      .digest('hex');
    expect(sig).toBe(expected);
  });

  it('LiveIa2PayGateway envía Authorization, X-Timestamp y X-Signature en getQuote y createReceivePixOrder', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: string }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === 'string' ? init.body : '';
      calls.push({ url, method: init?.method ?? 'GET', headers, body });

      if (url.includes('/quotes')) {
        return new Response(JSON.stringify({ success: true, data: { coin: 'USDT', operation: 'buy', price: 5.85, fiat: 'BRL' } }), { status: 200 });
      }
      if (url.endsWith('/orders/receivepix')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              order_id: 'ord_live_1',
              idempotency_key: 'idem_1',
              type: 'ReceivePix',
              coin: 'USDT',
              fiat: 'BRL',
              crypto_amount: 42.735,
              fiat_amount: 250,
              status: 'Open',
              pix_code: '00020126580014br.gov.bcb.pix...',
            },
          }),
          { status: 200 },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const gw = new LiveIa2PayGateway({
      baseUrl: 'https://api.ia2pay.net',
      apiKey: 'my_api_key',
      apiSecret: 'my_api_secret',
      logger: pino({ level: 'silent' }),
      fetchImpl: fetchMock,
    });

    const q = await gw.getQuote('USDT', 'buy');
    expect(q.priceBrl).toBe(5.85);

    const ord = await gw.createReceivePixOrder({ idempotencyKey: 'idem_1', fiatAmountBrl: 250 });
    expect(ord.orderId).toBe('ord_live_1');
    expect(ord.pixCode).toContain('br.gov.bcb.pix');

    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.headers.authorization).toBe('Bearer my_api_key');
      expect(c.headers['x-timestamp']).toMatch(/^\d{13}$/);
      expect(c.headers['x-signature']).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it('flujo E2E Neo Personas: cotiza BRL→COP, crea QR ReceivePix, recibe webhook y acredita COP una sola vez', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Laura', lastName: 'Gómez' });
      await approveKyc(env, client);

      // 1) Cotización BRL -> COP para R$ 250,00 (25000 centavos)
      const qRes = await client.call('GET', '/v1/pix/quote?amountBrlMinor=25000');
      expect(qRes.status).toBe(200);
      expect(qRes.body.amountBrlMinor).toBe(25000);
      expect(qRes.body.amountCopMinor).toBeGreaterThan(0);
      expect(qRes.body.ia2payBrlPerUsdt).toBe(5.5);

      // 2) Crear orden ReceivePix
      const createRes = await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 });
      expect(createRes.status).toBe(200);
      const order = createRes.body;
      expect(order.status).toBe('open');
      expect(order.pixCode).toContain('br.gov.bcb.pix');

      // 3) Simula pago en Brasil + llegada de webhook duplicado (idempotencia)
      ia2pay.markOrderPaid(order.providerOrderId);
      const wh1 = await env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/ia2pay',
        payload: { event: 'order.completed', order_id: order.providerOrderId, status: 'Completed' },
      });
      expect(wh1.statusCode).toBe(200);
      expect(wh1.json()).toMatchObject({ ok: true, matched: true, status: 'completed' });

      const wh2 = await env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/ia2pay',
        payload: { event: 'order.completed', order_id: order.providerOrderId, status: 'Completed' },
      });
      expect(wh2.statusCode).toBe(200);

      // 4) Verifica saldo COP acreditado exactamente una vez
      const bal = await client.call('GET', '/v1/wallets');
      expect(bal.status).toBe(200);
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);

      // 5) Crear otra orden y cancelarla
      const ord2 = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 10000 })).body;
      const cancelRes = await client.call('DELETE', `/v1/pix/orders/${ord2.id}`);
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.status).toBe('canceled');
    } finally {
      await env.close();
    }
  });

  it('normaliza los estados de Ia2Pay: «payment confirmed» ya cuenta como PIX pagado', () => {
    for (const raw of ['Payment Confirmed', 'payment_confirmed', 'Retrieving Crypto', 'Processing', 'Confirming']) {
      expect(normalizeIa2PayOrderStatus(raw)).toBe('processing');
    }
    for (const raw of ['Completed', 'completed', 'Paid']) expect(normalizeIa2PayOrderStatus(raw)).toBe('completed');
    expect(normalizeIa2PayOrderStatus('Open')).toBe('open');
    expect(normalizeIa2PayOrderStatus('Canceled')).toBe('canceled');
    expect(normalizeIa2PayOrderStatus('Expired')).toBe('expired');
    expect(normalizeIa2PayOrderStatus('Failed')).toBe('failed');
  });

  it('acredita COP en cuanto Ia2Pay marca «Payment Confirmed» (sin esperar «Completed») y solo una vez', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Paula', lastName: 'Rey' });
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 })).body;
      ia2pay.orders.get(order.providerOrderId)!.status = 'Payment Confirmed';
      const polled = await client.call('GET', `/v1/pix/orders/${order.id}`);
      expect(polled.body.status).toBe('completed');
      await client.call('GET', `/v1/pix/orders/${order.id}`);
      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
    } finally {
      await env.close();
    }
  });

  it('concilia en segundo plano (app cerrada): acredita sin que el cliente consulte la orden', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Nora', lastName: 'Paz' });
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 })).body;
      ia2pay.orders.get(order.providerOrderId)!.status = 'Payment Confirmed';
      // Sin GET del cliente: solo corre el job de fondo.
      expect(await env.container.services.pix.reconcilePendingOrders()).toBe(1);
      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
      // Ya acreditada: el job no vuelve a acreditar
      env.clock.advance(20_000);
      expect(await env.container.services.pix.reconcilePendingOrders()).toBe(0);
    } finally {
      await env.close();
    }
  });

  it('NUNCA acredita con estados de orden no pagada o desconocidos (solo lista cerrada de pago confirmado)', async () => {
    for (const raw of ['Open', 'Awaiting Payment', 'Pending', 'Pending Confirmation', 'Waiting Payment Confirmation', 'Unpaid', 'Not Paid', 'Processing', 'Confirming', 'In Progress', 'Sending', 'Created', 'Unknown', '']) {
      expect(isIa2PayOrderPaid(raw), raw).toBe(false);
    }
    for (const raw of ['Payment Confirmed', 'Retrieving Crypto', 'Completed']) expect(isIa2PayOrderPaid(raw), raw).toBe(true);

    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Mario', lastName: 'Gil' });
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 })).body;
      for (const st of ['Awaiting Payment', 'Pending Confirmation', 'Unpaid', 'Processing']) {
        ia2pay.orders.get(order.providerOrderId)!.status = st;
        const got = await client.call('GET', `/v1/pix/orders/${order.id}`);
        expect(got.body.status, st).not.toBe('completed');
        expect(await env.container.services.pix.reconcilePendingOrders()).toBe(0);
        env.clock.advance(20_000);
      }
      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor ?? 0).toBe(0);
    } finally {
      await env.close();
    }
  });

  it('LiveIa2PayGateway.getOrder parsea payers (nombre, documento, ISPB, E2E, monto) y transaction_hash de Ia2Pay 2.0.0', async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            order_id: 'a1b2c3d4e5',
            creation_date: '2026-12-18 10:30:00',
            close_time: '2026-12-18 10:31:00',
            idempotency_key: 'idem_123',
            type: 'ReceivePix',
            coin: 'USDT',
            fiat: 'BRL',
            crypto_amount: 18.5,
            fiat_amount: 100,
            status: 'Completed',
            pix_code: '00020126580014br.gov.bcb.pix...',
            transaction_hash: '0x4f1c0b7a9e2d83c65a1f0b3d7e9c2a48b6d5f10e3a7c9b2d4e6f8a0c1b3d5e7f',
            payers: [
              {
                payer_name: 'Maria da Silva',
                payer_document: '12345678900',
                payer_bank_ispb: '60701190',
                end_to_end_id: 'E60701190202612181200abcdefghijk',
                amount: 100,
              },
            ],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    const gw = new LiveIa2PayGateway({
      baseUrl: 'https://api.ia2pay.net',
      apiKey: 'k_test',
      apiSecret: 's_test',
      logger: pino({ level: 'silent' }),
      fetchImpl: fetchMock,
    });

    const ord = await gw.getOrder('a1b2c3d4e5');
    expect(ord).not.toBeNull();
    expect(ord!.transactionHash).toBe('0x4f1c0b7a9e2d83c65a1f0b3d7e9c2a48b6d5f10e3a7c9b2d4e6f8a0c1b3d5e7f');
    expect(ord!.payers).toEqual([
      {
        payerName: 'Maria da Silva',
        payerDocument: '12345678900',
        payerBankIspb: '60701190',
        endToEndId: 'E60701190202612181200abcdefghijk',
        amountBrl: 100,
      },
    ]);
  });

  it('PixService guarda pagador y transactionHash en la orden/transacción y hace backfill si llegan después (sin reacreditar)', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Laura', lastName: 'Rios' });
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 10000 })).body;

      // 1) Se confirma pago primero sin payers todavía
      ia2pay.orders.get(order.providerOrderId)!.status = 'Payment Confirmed';
      const first = await client.call('GET', `/v1/pix/orders/${order.id}`);
      expect(first.body.status).toBe('completed');
      expect(first.body.payerName).toBeNull();

      // 2) Luego Ia2Pay completa con payers y transaction_hash → se enriquece sin duplicar saldo
      ia2pay.markOrderPaid(order.providerOrderId, {
        transactionHash: '0xabc123def456',
        payers: [
          {
            payerName: 'Maria da Silva',
            payerDocument: '12345678900',
            payerBankIspb: '60701190',
            endToEndId: 'E60701190202612181200abcdefghijk',
            amountBrl: 100,
          },
        ],
      });
      const enriched = await client.call('GET', `/v1/pix/orders/${order.id}`);
      expect(enriched.body.payerName).toBe('Maria da Silva');
      expect(enriched.body.payerDocument).toBe('12345678900');
      expect(enriched.body.payerBankIspb).toBe('60701190');
      expect(enriched.body.endToEndId).toBe('E60701190202612181200abcdefghijk');
      expect(enriched.body.transactionHash).toBe('0xabc123def456');

      const txn = await env.container.deps.repos.transactions.byId(enriched.body.transactionId);
      expect(txn?.title).toBe('PIX · Maria da Silva');
      expect(txn?.description).toContain('E2E: E60701190202612181200abcdefghijk');
      expect(txn?.description).toContain('Doc: 12345678900');

      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
    } finally {
      await env.close();
    }
  });
});

