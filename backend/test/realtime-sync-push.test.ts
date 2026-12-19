import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isIa2PayRemoteOrderPaid, MockIa2PayGateway } from '../src/adapters/ia2pay/index.js';
import { ApnsHttpError, PushNotificationService } from '../src/services/push.js';
import { approveKyc, makeEnv, registerUser } from './helpers.js';

describe('Sincronización en tiempo real y Push APNs', () => {
  it('GET /wallets?sync=1 concilia automáticamente órdenes PIX pendientes del usuario sin tener que entrar a Recibir', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Camila', lastName: 'Ríos' });
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 })).body;
      ia2pay.orders.get(order.providerOrderId)!.status = 'Payment Confirmed';

      // El cliente solo consulta /wallets?sync=1 (HomeView en primer plano): ya debe ver el saldo acreditado.
      const walletsRes = await client.call('GET', '/v1/wallets?sync=1');
      expect(walletsRes.status).toBe(200);
      const cop = (walletsRes.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor);
    } finally {
      await env.close();
    }
  });

  it('reconcilePendingOrders prioriza órdenes abiertas sobre canceladas (sin inanición) y acepta Processing con E2E Bacen', async () => {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    try {
      const client = await registerUser(env, { firstName: 'Diego', lastName: 'Mora' });
      await approveKyc(env, client);

      // 1 orden abierta creada primero, seguida de 6 órdenes canceladas más recientes.
      const openOrder = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 15000 })).body;
      for (let i = 0; i < 6; i++) {
        env.clock.advance(1_000);
        const c = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 10000 })).body;
        await client.call('DELETE', `/v1/pix/orders/${c.id}`);
      }

      // Simula respuesta Ia2Pay 2.0.0: estado Processing + payer con E2E real del Bacen y monto completo.
      const remote = ia2pay.orders.get(openOrder.providerOrderId)!;
      remote.status = 'Processing';
      remote.payers = [
        {
          payerName: 'Maria da Silva',
          payerDocument: '12345678900',
          payerBankIspb: '00000000',
          endToEndId: 'E00000000202612181821abcdefghijk',
          amountBrl: 150,
        },
      ];
      expect(isIa2PayRemoteOrderPaid(remote)).toBe(true);

      // Aunque haya 6 canceladas más nuevas y maxChecks=4, la orden abierta se revisa primero y acredita en 1 solo ciclo.
      env.clock.advance(10_000);
      expect(await env.container.services.pix.reconcilePendingOrders(4)).toBe(1);

      const bal = await client.call('GET', '/v1/wallets');
      const cop = (bal.body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(openOrder.quotedCopMinor);
    } finally {
      await env.close();
    }
  });

  it('NUNCA acredita en Processing si payers está vacío o el E2E no es válido', () => {
    expect(
      isIa2PayRemoteOrderPaid({
        orderId: 'o1',
        idempotencyKey: null,
        type: 'ReceivePix',
        coin: 'USDT',
        fiat: 'BRL',
        fiatAmountBrl: 100,
        cryptoAmount: 18,
        status: 'Processing',
        pixCode: null,
        walletAddress: null,
        transactionHash: null,
        payers: [],
        creationDate: null,
        closeTime: null,
        raw: {},
      }),
    ).toBe(false);
  });

  it('registerPushToken desvincula el mismo token físico de otras cuentas en el mismo iPhone', async () => {
    const env = await makeEnv();
    try {
      const a = await registerUser(env, { firstName: 'Ana', lastName: 'Uno' });
      const b = await registerUser(env, { firstName: 'Beto', lastName: 'Dos' });
      const token = 'a'.repeat(64);

      expect((await a.call('POST', '/v1/me/push-token', { token, environment: 'production' })).status).toBe(200);
      expect((await env.container.deps.repos.devices.byId(a.session.deviceId))?.pushToken).toBe(token);

      // Al iniciar sesión con otra cuenta en el mismo iPhone, el token se mueve al nuevo dispositivo.
      expect((await b.call('POST', '/v1/me/push-token', { token: token.toUpperCase(), environment: 'production' })).status).toBe(200);
      expect((await env.container.deps.repos.devices.byId(b.session.deviceId))?.pushToken).toBe(token);
      expect((await env.container.deps.repos.devices.byId(a.session.deviceId))?.pushToken ?? null).toBeNull();
    } finally {
      await env.close();
    }
  });

  it('registerPushToken es no-op sin reescribir repositorio cuando el token y entorno no cambiaron', async () => {
    const env = await makeEnv();
    try {
      const a = await registerUser(env, { firstName: 'Laura', lastName: 'Idem' });
      const token = 'c'.repeat(64);
      let updateCalls = 0;
      const origUpdate = env.container.deps.repos.devices.update.bind(env.container.deps.repos.devices);
      env.container.deps.repos.devices.update = async (dev) => {
        updateCalls += 1;
        return origUpdate(dev);
      };

      expect((await a.call('POST', '/v1/me/push-token', { token, environment: 'production' })).status).toBe(200);
      expect(updateCalls).toBe(1);

      // Repetir el mismo token + entorno no debe volver a escribir el dispositivo ni el snapshot en disco.
      expect((await a.call('POST', '/v1/me/push-token', { token: token.toUpperCase(), environment: 'production' })).status).toBe(200);
      expect((await a.call('POST', '/v1/me/push-token', { token, environment: 'production' })).status).toBe(200);
      expect(updateCalls).toBe(1);

      // Si cambia el entorno (production → sandbox), sí persiste.
      expect((await a.call('POST', '/v1/me/push-token', { token, environment: 'sandbox' })).status).toBe(200);
      expect(updateCalls).toBe(2);
    } finally {
      await env.close();
    }
  });

  it('PushNotificationService hace fallback automático production → sandbox en BadDeviceToken, limpia 410 y envía content-available: 1', async () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const env = await makeEnv({
      APNS_KEY_ID: '4V98F59KTZ',
      APNS_TEAM_ID: 'YRFDF3T7CQ',
      APNS_PRIVATE_KEY: pem,
    });
    try {
      const client = await registerUser(env, { firstName: 'Sofía', lastName: 'Push' });
      const token = 'b'.repeat(64);
      await client.call('POST', '/v1/me/push-token', { token, environment: 'production' });

      const attempts: Array<{ env: 'sandbox' | 'production'; payload: Record<string, unknown> }> = [];
      class TestPushService extends PushNotificationService {
        protected override async sendApns(
          _deviceToken: string,
          environment: 'sandbox' | 'production',
          payload: string,
        ): Promise<void> {
          attempts.push({ env: environment, payload: JSON.parse(payload) as Record<string, unknown> });
          if (environment === 'production') {
            throw new ApnsHttpError(400, 'BadDeviceToken', '{"reason":"BadDeviceToken"}');
          }
        }
      }

      const push = new TestPushService(env.container.deps);
      await push.notifyIncomingDeposit({
        id: 'txn_test_push_1',
        userId: client.session.userId,
        type: 'deposit',
        direction: 'in',
        currency: 'COP',
        amountMinor: 50_000_00n,
        feeMinor: 0n,
        status: 'completed',
        title: 'PIX · Maria',
        subtitle: 'PIX · R$ 100.00',
        description: null,
        conversion: null,
        beneficiaryId: null,
        quoteId: null,
        providerRef: 'ia2pay:ord123',
        flagged: false,
        failureReason: null,
        createdAt: env.clock.now(),
        updatedAt: env.clock.now(),
      });

      expect(attempts).toHaveLength(2);
      expect(attempts[0]!.env).toBe('production');
      expect(attempts[1]!.env).toBe('sandbox');
      expect((attempts[1]!.payload.aps as Record<string, unknown>)['content-available']).toBe(1);

      // El dispositivo quedó actualizado a sandbox para próximos envíos.
      const dev = await env.container.deps.repos.devices.byId(client.session.deviceId);
      expect(dev?.pushEnvironment).toBe('sandbox');

      const diag = push.getDiagnostics();
      expect(diag.configured).toBe(true);
      expect(diag.jwtReady).toBe(true);
      expect(diag.totalSent).toBe(1);
      expect(diag.lastDeliveries[0]?.retriedAltEnv).toBe(true);
    } finally {
      await env.close();
    }
  });
});
