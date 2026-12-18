import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { MockIa2PayGateway } from '../src/adapters/ia2pay/index.js';
import { TRUSTED_PROXY_CIDRS, resolveTrustProxy } from '../src/http/trusted-proxies.js';
import { createMemoryRepositories } from '../src/repositories/memory.js';
import { approveKyc, makeEnv, registerUser } from './helpers.js';

/** App mínima que devuelve `req.ip` con la configuración real de trustProxy. */
async function ipApp(nodeEnv: string) {
  const app = Fastify({ trustProxy: resolveTrustProxy(nodeEnv) });
  app.get('/ip', async (req) => ({ ip: req.ip }));
  await app.ready();
  return app;
}
/** En producción el webhook de Sumsub exige secreto: se aprueba el KYC directamente en el repositorio. */
async function approveKycDirect(env: Awaited<ReturnType<typeof makeEnv>>, userId: string) {
  const u = (await env.container.deps.repos.users.byId(userId))!;
  u.kycStatus = 'approved';
  await env.container.deps.repos.users.update(u);
}
const ipOf = async (app: Awaited<ReturnType<typeof ipApp>>, remoteAddress: string, xff?: string) => {
  const res = await app.inject({
    method: 'GET',
    url: '/ip',
    remoteAddress,
    headers: xff ? { 'x-forwarded-for': xff } : {},
  });
  return res.json().ip as string;
};

describe('trustProxy: lista de CIDR (Cloudflare + loopback + privadas) en vez de booleano', () => {
  it('la lista incluye Cloudflare v4/v6, loopback y redes privadas', () => {
    for (const c of ['173.245.48.0/20', '104.16.0.0/13', '172.64.0.0/13', '2606:4700::/32', '127.0.0.0/8', '::1/128', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']) {
      expect(TRUSTED_PROXY_CIDRS).toContain(c);
    }
    expect(resolveTrustProxy('production')).toEqual([...TRUSTED_PROXY_CIDRS]);
    expect(resolveTrustProxy('test')).toBe(false);
    expect(resolveTrustProxy('development')).toBe(false);
  });

  it('producción vía Cloudflare: ignora el X-Forwarded-For falso del cliente y usa la IP que Cloudflare vio', async () => {
    const app = await ipApp('production');
    try {
      // Cliente 203.0.113.7 envió XFF falso "1.2.3.4"; Cloudflare (172.67.x) lo anexó al final.
      expect(await ipOf(app, '172.67.10.20', '1.2.3.4, 203.0.113.7')).toBe('203.0.113.7');
      // Varios intentos de falsificar a la izquierda no cambian la IP efectiva.
      expect(await ipOf(app, '172.67.10.20', '8.8.8.8, 9.9.9.9, 203.0.113.7')).toBe('203.0.113.7');
      // IPv6 de Cloudflare como último salto.
      expect(await ipOf(app, '2606:4700::1111', '1.2.3.4, 203.0.113.7')).toBe('203.0.113.7');
    } finally {
      await app.close();
    }
  });

  it('producción vía nginx local/Docker + Cloudflare: salta saltos privados y de Cloudflare', async () => {
    const app = await ipApp('production');
    try {
      // cliente → Cloudflare (104.20.x) → nginx (conexión desde 172.18.0.1, bridge de Docker)
      expect(await ipOf(app, '172.18.0.1', '1.2.3.4, 198.51.100.77, 104.20.5.5')).toBe('198.51.100.77');
      expect(await ipOf(app, '127.0.0.1', '6.6.6.6, 198.51.100.77, 104.20.5.5')).toBe('198.51.100.77');
      expect(await ipOf(app, '::1', '6.6.6.6, 198.51.100.77, 104.20.5.5')).toBe('198.51.100.77');
      expect(await ipOf(app, '10.0.5.9', '198.51.100.77')).toBe('198.51.100.77');
    } finally {
      await app.close();
    }
  });

  it('producción conexión directa desde IP NO confiable: el X-Forwarded-For se ignora por completo', async () => {
    const app = await ipApp('production');
    try {
      expect(await ipOf(app, '198.51.100.9', '1.2.3.4')).toBe('198.51.100.9');
      expect(await ipOf(app, '198.51.100.9', '10.0.0.1, 127.0.0.1')).toBe('198.51.100.9');
      // 173.245.48.0/20 es Cloudflare; 173.245.64.1 queda fuera del rango.
      expect(await ipOf(app, '173.245.64.1', '1.2.3.4')).toBe('173.245.64.1');
    } finally {
      await app.close();
    }
  });

  it('no producción: se conserva el comportamiento seguro (no se confía en X-Forwarded-For)', async () => {
    const app = await ipApp('test');
    try {
      expect(await ipOf(app, '127.0.0.1', '1.2.3.4')).toBe('127.0.0.1');
      expect(await ipOf(app, '172.67.10.20', '1.2.3.4, 203.0.113.7')).toBe('172.67.10.20');
    } finally {
      await app.close();
    }
  });

  it('el rate limit por IP no se evade rotando X-Forwarded-For (app real en producción)', async () => {
    const env = await makeEnv({ NODE_ENV: 'production' });
    try {
      const hit = (remoteAddress: string, xff: string) =>
        env.app.inject({ method: 'GET', url: '/v1/public/culqi/orders/ord_inexistente', remoteAddress, headers: { 'x-forwarded-for': xff } });
      // Atacante directo: 60 req/min permitidas; rotar XFF no abre cupo nuevo.
      for (let i = 0; i < 60; i++) {
        expect((await hit('198.51.100.9', `10.9.${i}.1`)).statusCode).toBe(404);
      }
      expect((await hit('198.51.100.9', '10.9.200.1')).statusCode).toBe(429);
      // Detrás de Cloudflare: el atacante antepone IPs falsas, pero el cupo es por la IP real (203.0.113.7).
      for (let i = 0; i < 60; i++) {
        expect((await hit('172.67.1.1', `7.7.${i}.1, 203.0.113.7`)).statusCode).toBe(404);
      }
      expect((await hit('172.67.1.1', '5.5.5.5, 203.0.113.7')).statusCode).toBe(429);
      // Otro cliente real distinto tras el mismo Cloudflare conserva su propio cupo.
      expect((await hit('172.67.1.1', '203.0.113.8')).statusCode).toBe(404);
    } finally {
      await env.close();
    }
  }, 60_000);
});

describe('Culqi público: mutex por orden, rate limit y llaves de prueba en producción', () => {
  it('dos cargos en paralelo con tokens distintos sobre la misma orden cobran UNA sola vez', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env);
      await approveKyc(env, client);
      const order = (await client.call('POST', '/v1/peru/orders', { amountPenMinor: 10000 })).body;
      const culqi = env.container.deps.culqi as unknown as {
        createCharge: (i: { sourceId: string; amountPenMinor: number; email: string }) => Promise<unknown>;
      };
      const original = culqi.createCharge.bind(culqi);
      const sources: string[] = [];
      culqi.createCharge = async (i) => {
        sources.push(i.sourceId);
        await new Promise((r) => setTimeout(r, 50));
        return original(i as never);
      };

      const charge = (tokenId: string) =>
        env.app.inject({
          method: 'POST',
          url: `/v1/public/culqi/orders/${order.id}/charge`,
          payload: { tokenId, email: 'pagador@peru.pe' },
        });
      const [a, b] = await Promise.all([charge('tkn_test_aaaaaaaa'), charge('tkn_test_bbbbbbbb')]);

      expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
      expect(sources).toHaveLength(1); // solo UN cargo contra Culqi
      expect(a.json().status).toBe('completed');
      expect(b.json().status).toBe('completed');
      const cop = ((await client.call('GET', '/v1/wallets')).body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor).toBe(order.quotedCopMinor); // acreditado exactamente una vez
    } finally {
      await env.close();
    }
  });

  it('rate limit estricto por IP en /public/culqi/orders/:id/charge', async () => {
    const env = await makeEnv();
    try {
      const hit = (ip: string) =>
        env.app.inject({
          method: 'POST',
          url: '/v1/public/culqi/orders/ord_inexistente/charge',
          remoteAddress: ip,
          payload: { tokenId: 'tkn_test_123456', email: 'x@y.pe' },
        });
      for (let i = 0; i < 6; i++) expect((await hit('198.51.100.20')).statusCode).toBe(404);
      const limited = await hit('198.51.100.20');
      expect(limited.statusCode).toBe(429);
      expect(limited.json().error.code).toBe('RATE_LIMITED');
      // Otra IP no se ve afectada.
      expect((await hit('198.51.100.21')).statusCode).toBe(404);
    } finally {
      await env.close();
    }
  });

  it('producción + cargo hecho con llave de prueba (livemode:false / chr_test_): NO acredita COP', async () => {
    const env = await makeEnv({ NODE_ENV: 'production' });
    try {
      const client = await registerUser(env);
      await approveKycDirect(env, client.session.userId);
      const order = (await client.call('POST', '/v1/peru/orders', { amountPenMinor: 10000 })).body;
      const res = await env.app.inject({
        method: 'POST',
        url: `/v1/public/culqi/orders/${order.id}/charge`,
        payload: { tokenId: 'ype_test_1234567890', email: 'pagador@peru.pe' },
      });
      expect(res.statusCode).toBe(424);
      expect(res.json().error.details.code).toBe('culqi_test_charge_in_production');
      const cop = ((await client.call('GET', '/v1/wallets')).body.items as Array<{ currency: string; availableMinor: number }>).find((w) => w.currency === 'COP');
      expect(cop?.availableMinor ?? 0).toBe(0);
      expect((await client.call('GET', `/v1/peru/orders/${order.id}`)).body.status).toBe('open');
    } finally {
      await env.close();
    }
  });

  it('producción + cargo LIVE (livemode:true / chr_live_) sí se acredita', async () => {
    const env = await makeEnv({ NODE_ENV: 'production' });
    try {
      const client = await registerUser(env);
      await approveKycDirect(env, client.session.userId);
      const order = (await client.call('POST', '/v1/peru/orders', { amountPenMinor: 10000 })).body;
      // Orden creada con llave live (ord_live_) y cargo live.
      const culqi = env.container.deps.culqi as unknown as { createCharge: (i: unknown) => Promise<Record<string, unknown>> };
      const original = culqi.createCharge.bind(culqi);
      culqi.createCharge = async (i) => ({ ...(await original(i)), chargeId: 'chr_live_abc123', livemode: true });
      const stored = (await env.container.deps.repos.culqiOrders.byId(order.id))!;
      stored.providerOrderId = 'ord_live_abc123';
      await env.container.deps.repos.culqiOrders.update(stored);

      const res = await env.app.inject({
        method: 'POST',
        url: `/v1/public/culqi/orders/${order.id}/charge`,
        payload: { tokenId: 'ype_live_1234567890', email: 'pagador@peru.pe' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('completed');
    } finally {
      await env.close();
    }
  });

  it('producción con CULQI_SECRET_KEY sk_test_: log de error al arrancar (no bloquea)', async () => {
    const { CulqiService } = await import('../src/services/culqi.js');
    const errors: unknown[][] = [];
    const logger = { error: (...a: unknown[]) => errors.push(a), info: () => undefined, warn: () => undefined };
    const mk = (nodeEnv: string, key: string) =>
      new CulqiService({ config: { NODE_ENV: nodeEnv, CULQI_SECRET_KEY: key }, logger } as never, {} as never, {} as never, {} as never);
    mk('production', 'sk_live_abc');
    mk('development', 'sk_test_abc');
    expect(errors).toHaveLength(0);
    expect(() => mk('production', 'sk_test_abc')).not.toThrow();
    expect(errors).toHaveLength(1);
    expect(String(errors[0]![1])).toContain('sk_test_');
  });
});

describe('Webhook Ia2Pay: firma obligatoria solo si hay secreto; rate limit por IP', () => {
  const prev = process.env.IA2PAY_WEBHOOK_SECRET;
  afterEach(() => {
    if (prev === undefined) delete process.env.IA2PAY_WEBHOOK_SECRET;
    else process.env.IA2PAY_WEBHOOK_SECRET = prev;
  });

  async function paidOrderEnv() {
    const env = await makeEnv();
    const ia2pay = env.container.deps.ia2pay as MockIa2PayGateway;
    const client = await registerUser(env);
    await approveKyc(env, client);
    const order = (await client.call('POST', '/v1/pix/orders', { amountBrlMinor: 25000 })).body;
    ia2pay.markOrderPaid(order.providerOrderId);
    const payload = JSON.stringify({ event: 'order.completed', order_id: order.providerOrderId, status: 'Completed' });
    return { env, client, order, payload };
  }
  const post = (env: Awaited<ReturnType<typeof makeEnv>>, payload: string, headers: Record<string, string> = {}) =>
    env.app.inject({ method: 'POST', url: '/v1/webhooks/ia2pay', headers: { 'content-type': 'application/json', ...headers }, payload });

  it('con secreto configurado: sin firma → 401; firma inválida → 401; firma válida → 200 y acredita', async () => {
    process.env.IA2PAY_WEBHOOK_SECRET = 'ia2pay_whsec_test';
    const { env, order, payload } = await paidOrderEnv();
    try {
      expect((await post(env, payload)).statusCode).toBe(401);
      expect((await post(env, payload, { 'x-signature': 'deadbeef' })).statusCode).toBe(401);
      expect((await post(env, payload, { 'x-signature': 'sha256=' + 'a'.repeat(64) })).statusCode).toBe(401);
      // Nada se acreditó con los intentos inválidos.
      expect((await env.container.deps.repos.pixOrders.byId(order.id))!.status).toBe('open');

      const sig = createHmac('sha256', 'ia2pay_whsec_test').update(payload).digest('hex');
      const ok = await post(env, payload, { 'x-signature': `sha256=${sig}` });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({ matched: true, status: 'completed' });
    } finally {
      await env.close();
    }
  });

  it('sin secreto (aún no configurado en producción): NO es fail-closed, procesa una sola orden consultando a Ia2Pay', async () => {
    delete process.env.IA2PAY_WEBHOOK_SECRET;
    const { env, order, payload } = await paidOrderEnv();
    try {
      const res = await post(env, payload);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ matched: true, orderId: order.id, status: 'completed' });
      // Payload que afirma "Completed" para una orden que Ia2Pay NO reporta pagada: no acredita.
      const client2 = await registerUser(env);
      await approveKyc(env, client2);
      const o2 = (await client2.call('POST', '/v1/pix/orders', { amountBrlMinor: 10000 })).body;
      const forged = JSON.stringify({ event: 'order.completed', order_id: o2.providerOrderId, status: 'Completed' });
      expect((await post(env, forged)).statusCode).toBe(200);
      expect((await env.container.deps.repos.pixOrders.byId(o2.id))!.status).toBe('open');
    } finally {
      await env.close();
    }
  });

  it('rate limit por IP (60/min)', async () => {
    delete process.env.IA2PAY_WEBHOOK_SECRET;
    const env = await makeEnv();
    try {
      const hit = (ip: string) =>
        env.app.inject({ method: 'POST', url: '/v1/webhooks/ia2pay', remoteAddress: ip, headers: { 'content-type': 'application/json' }, payload: '{"order_id":"nope"}' });
      for (let i = 0; i < 60; i++) expect((await hit('198.51.100.30')).statusCode).toBe(200);
      expect((await hit('198.51.100.30')).statusCode).toBe(429);
      expect((await hit('198.51.100.31')).statusCode).toBe(200);
    } finally {
      await env.close();
    }
  }, 60_000);
});

describe('Concurrencia en ahorros/tarjetas empresa, OTP de contacto, validación BigInt y persistencia', () => {
  it('dos creaciones concurrentes de bolsillo de ahorro no pueden sobregirar la billetera', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env);
      await approveKyc(env, client);
      const user = (await env.container.deps.repos.users.byId(client.session.userId))!;
      await env.container.services.ledger.credit(user.id, 'COP', 100_000_00n, 'seed-sav', 'fx_clearing');

      const results = await Promise.allSettled([
        env.container.services.savings.createBlock(user, 30, 100_000_00n),
        env.container.services.savings.createBlock(user, 30, 100_000_00n),
      ]);
      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const w = await env.container.services.ledger.wallet(user.id, 'COP');
      expect(w.availableMinor).toBe(0n);
    } finally {
      await env.close();
    }
  });

  it('dos ejecuciones concurrentes de processMaturities no pagan dos veces un bolsillo vencido', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env);
      await approveKyc(env, client);
      const user = (await env.container.deps.repos.users.byId(client.session.userId))!;
      await env.container.services.ledger.credit(user.id, 'COP', 100_000_00n, 'seed-mat', 'fx_clearing');
      const block = await env.container.services.savings.createBlock(user, 30, 100_000_00n);
      env.clock.advanceSeconds(31 * 86_400);

      const [r1, r2] = await Promise.all([
        env.container.services.savings.processMaturities(),
        env.container.services.savings.processMaturities(),
      ]);
      expect(r1.completedCount + r2.completedCount).toBe(1);
      const w = await env.container.services.ledger.wallet(user.id, 'COP');
      expect(w.availableMinor).toBe(block.totalPayoutMinor);
    } finally {
      await env.close();
    }
  });

  it('dos cancelaciones concurrentes de tarjeta de empresa no devuelven el saldo dos veces', async () => {
    const env = await makeEnv();
    try {
      const bizClient = await registerUser(env);
      const bizUser = (await env.container.deps.repos.users.byId(bizClient.session.userId))!;
      bizUser.accountType = 'business';
      bizUser.business = {
        legalName: 'Test SAS',
        nit: '900123456-1',
        representativeName: 'Ana Test',
        status: 'approved',
        features: { receiveBreb: true, sendBreb: true, issueCards: true },
      };
      await env.container.deps.repos.users.update(bizUser);
      await env.container.services.ledger.credit(bizUser.id, 'COP', 500_000_00n, 'seed-card', 'fx_clearing');

      const card = await env.container.services.business.issueClientCard(bizUser, {
        recipientName: 'Carlos Cliente',
        amountMinor: 200_000_00n,
      });
      expect((await env.container.services.ledger.wallet(bizUser.id, 'COP')).availableMinor).toBe(300_000_00n);

      const results = await Promise.allSettled([
        env.container.services.business.setClientCardState(bizUser, card.id, 'canceled'),
        env.container.services.business.setClientCardState(bizUser, card.id, 'canceled'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      // El saldo vuelve exactamente a 500_000 COP, nunca a 700_000 COP.
      expect((await env.container.services.ledger.wallet(bizUser.id, 'COP')).availableMinor).toBe(500_000_00n);
    } finally {
      await env.close();
    }
  });

  it('confirmContactUpdate rechaza cambiar el correo usando un OTP solo de cambio de celular (M5)', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env);
      const otpRes = await client.call('POST', '/v1/me/contact/otp/request', { phone: '+573009998877' });
      expect(otpRes.status).toBe(200);
      const confirm = await client.call('POST', '/v1/me/contact/confirm', {
        otpId: otpRes.body.otpId,
        otpCode: '123456',
        phone: '+573009998877',
        email: 'atacante@evil.com',
      });
      expect(confirm.status).toBe(401);
      expect(confirm.body.error?.code).toBe('OTP_INVALID');
      const fresh = (await env.container.deps.repos.users.byId(client.session.userId))!;
      expect(fresh.email).not.toBe('atacante@evil.com');
    } finally {
      await env.close();
    }
  });

  it('montos BigInt no enteros en /savings devuelven 400 (nunca 500)', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env);
      await approveKyc(env, client);
      const bad1 = await client.call('POST', '/v1/savings', { termDays: 30, amountMinor: '12.34' });
      expect(bad1.status).toBe(400);
      const bad2 = await client.call('POST', '/v1/savings', { termDays: 30, amountMinor: 'abc' });
      expect(bad2.status).toBe(400);
    } finally {
      await env.close();
    }
  });

  it('memory store escribe atómicamente con permisos 0600 y respalda snapshots corruptos', async () => {
    const dir = join(tmpdir(), `neo-store-test-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const storePath = join(dir, 'store.json');
    const prev = process.env.STORE_PATH;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(dir, { recursive: true });
    process.env.STORE_PATH = storePath;
    try {
      // 1) Snapshot corrupto → se respalda en .corrupt-* y no lanza
      writeFileSync(storePath, '{corrupt json', { mode: 0o644 });
      const repos = createMemoryRepositories();
      const backups = readdirSync(dir).filter((f) => f.startsWith('store.json.corrupt-'));
      expect(backups.length).toBe(1);
      // 2) Guardado posterior: atómico, sin .tmp huérfano, permisos 0600
      await repos.users.create({
        id: 'usr_mem_test',
        phone: '+573001112233',
        email: 'mem@test.com',
        firstName: 'Mem',
        lastName: 'Test',
        country: 'CO',
        kycStatus: 'not_started',
        tier: 'basic',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      expect(existsSync(storePath)).toBe(true);
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
      expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toHaveLength(0);
    } finally {
      if (prev === undefined) delete process.env.STORE_PATH;
      else process.env.STORE_PATH = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

