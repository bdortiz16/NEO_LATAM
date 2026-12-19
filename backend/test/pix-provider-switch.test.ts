import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeEnv } from './helpers.js';
import { adminCall, adminLogin } from './admin-helpers.js';
import { newId } from '../src/lib/clock.js';
import type { User } from '../src/domain/types.js';
import { MockIa2PayGateway } from '../src/adapters/ia2pay/index.js';

type Env = Awaited<ReturnType<typeof makeEnv>>;

async function approvedBusiness(env: Env) {
  const now = env.container.deps.clock.now();
  const user: User = {
    id: newId('usr', now),
    phone: `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
    email: 'empresa-switch@neolatam.com',
    firstName: 'Switch SAS',
    lastName: '',
    country: 'CO',
    accountType: 'business',
    kycStatus: 'approved',
    tier: 'full',
    phoneVerifiedAt: now,
    emailVerifiedAt: now,
    business: { legalName: 'Switch SAS', nit: '900111222', representativeName: 'Rep', city: 'Bogotá', status: 'approved' },
    createdAt: now,
    updatedAt: now,
  };
  await env.container.deps.repos.users.create(user);
  const session = await env.container.services.auth.issueWebSession(user);
  return { user, token: session.accessToken };
}

async function approvedCollector(env: Env) {
  const { app } = env;
  const biz = await approvedBusiness(env);
  const { companyCode } = (
    await app.inject({ method: 'GET', url: '/v1/business/company-code', headers: { authorization: `Bearer ${biz.token}` } })
  ).json();
  const reg = (
    await app.inject({
      method: 'POST',
      url: '/v1/collectors/register',
      payload: {
        phone: '+5511977770003',
        email: 'switch.recaudador@neolatam.com',
        firstName: 'Ana',
        lastName: 'Lima',
        password: 'Password123',
        country: 'BR',
        language: 'pt',
        taxIdNumber: '11122233344',
        birthDate: '1991-03-02',
      },
    })
  ).json();
  const token = reg.accessToken as string;
  const body = JSON.stringify({
    event_id: 'evt-switch-kyc',
    webhook_type: 'SUB_MEMBER_KYC',
    data: { sub_member_sn: reg.collector.foxbitSubMemberSn, kyc_level: 'VERIFIED_FULL_ACCOUNT' },
  });
  await app.inject({
    method: 'POST',
    url: '/v1/webhooks/foxbit',
    headers: { 'content-type': 'application/json', 'x-fb-signature': createHmac('sha256', 'foxbit-mock-webhook-secret').update(body).digest('hex') },
    payload: body,
  });
  await app.inject({ method: 'POST', url: '/v1/collectors/company/link', headers: { authorization: `Bearer ${token}` }, payload: { companyCode } });
  await app.inject({
    method: 'POST',
    url: `/v1/business/collectors/${reg.user.id}/approve`,
    headers: { authorization: `Bearer ${biz.token}` },
    payload: { limitPerCollectionMinor: 500_000, limitDailyMinor: 900_000 },
  });
  return { token, collectorId: reg.user.id as string };
}

const pix = (env: Env, token: string, amountBrlMinor: number, idempotencyKey: string) =>
  env.app.inject({
    method: 'POST',
    url: '/v1/collectors/collections/pix',
    headers: { authorization: `Bearer ${token}` },
    payload: { amountBrlMinor, idempotencyKey },
  });

describe('Cambio de proveedor PIX en caliente (Foxbit ↔ Ia2Pay) + mantenimiento', () => {
  it('Recaudadores: por defecto Foxbit; con un botón pasa a Ia2Pay, liquida en COP y el mantenimiento bloquea y expira', async () => {
    const env = await makeEnv();
    const collector = await approvedCollector(env);
    let token = collector.token;
    const collectorId = collector.collectorId;
    const admin = await adminLogin(env, 'owner');

    // Por defecto: Foxbit
    const cfg0 = await adminCall(env, admin.token, 'GET', '/v1/admin/providers/pix-routing');
    expect(cfg0.status).toBe(200);
    expect(cfg0.body.collectorProvider).toBe('foxbit');
    expect(cfg0.body.personProvider).toBe('ia2pay');
    const fox = await pix(env, token, 20_000, 'sw-fox-1');
    expect(fox.statusCode).toBe(200);
    expect(fox.json().provider).toBe('foxbit');

    // Un solo botón: Recaudadores → Ia2Pay, Foxbit pausado y mantenimiento de 30 min
    const sw = await adminCall(env, admin.token, 'PUT', '/v1/admin/providers/pix-routing', {
      collectorProvider: 'ia2pay',
      paused: { foxbit: true, ia2pay: false },
      maintenanceMinutes: 30,
      reason: 'Foxbit en mantenimiento',
    });
    expect(sw.status).toBe(200);
    expect(sw.body.collectorProvider).toBe('ia2pay');
    expect(sw.body.maintenance.active).toBe(true);

    // Durante el mantenimiento no se crean cobros PIX nuevos (mensaje visible en la app)
    const blocked = await pix(env, token, 20_000, 'sw-blocked');
    expect(blocked.statusCode).toBe(424);
    expect(blocked.json().error.details.maintenance).toBe(true);

    // Pasados los 30 min vuelve solo, ya con Ia2Pay
    env.clock.advance(31 * 60_000);
    const collectorUser = (await env.container.deps.repos.users.byId(collectorId))!;
    token = (await env.container.services.auth.issueWebSession(collectorUser)).accessToken;
    const col = await pix(env, token, 20_000, 'sw-ia2-1');
    expect(col.statusCode).toBe(200);
    const created = col.json();
    expect(created.provider).toBe('ia2pay');
    expect(created.status).toBe('pending');
    expect(created.copyPaste).toContain('br.gov.bcb.pix');

    // El cliente paga: Ia2Pay marca la orden completada → se acredita COP a la empresa
    const ia2 = env.container.deps.ia2pay as MockIa2PayGateway;
    const order = ia2.orders.get(created.providerRequestId)!;
    order.status = 'Completed';
    const paid = await env.app.inject({
      method: 'GET',
      url: `/v1/collectors/collections/${created.id}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().status).toBe('paid');
    expect(paid.json().companyTransactionId).toBeTruthy();
    expect(paid.json().legs.find((l: { leg: string }) => l.leg === 'internal_sweep').provider).toBe('ia2pay');

    // Volver a Foxbit con un botón (el token admin venció con el salto de reloj)
    const admin2 = await adminLogin(env, 'owner');
    const back = await adminCall(env, admin2.token, 'PUT', '/v1/admin/providers/pix-routing', {
      collectorProvider: 'foxbit',
      paused: { foxbit: false },
      reason: 'Foxbit restablecido',
    });
    expect(back.body.collectorProvider).toBe('foxbit');
    const fox2 = await pix(env, token, 20_000, 'sw-fox-2');
    expect(fox2.json().provider).toBe('foxbit');
  });

  it('exige motivo y permiso de tesorería para cambiar el proveedor', async () => {
    const env = await makeEnv();
    const owner = await adminLogin(env, 'owner');
    const noReason = await adminCall(env, owner.token, 'PUT', '/v1/admin/providers/pix-routing', { collectorProvider: 'ia2pay' });
    expect(noReason.status).toBe(400);
    const viewer = await adminLogin(env, 'viewer');
    const denied = await adminCall(env, viewer.token, 'PUT', '/v1/admin/providers/pix-routing', {
      collectorProvider: 'ia2pay',
      reason: 'prueba',
    });
    expect(denied.status).toBe(403);
  });

  it('en producción con Foxbit en mock e Ia2Pay live, enruta automáticamente a Ia2Pay y nunca expone kyc.sandbox.foxbit.com.br', async () => {
    const env = await makeEnv();
    const { token, collectorId } = await approvedCollector(env);
    // Simular entorno producción donde Foxbit está en mock e Ia2Pay está configurado (no null).
    (env.container.deps.config as { NODE_ENV: string }).NODE_ENV = 'production';

    const user = (await env.container.deps.repos.users.byId(collectorId))!;
    user.collector!.sumsubStatus = 'approved';
    user.collector!.foxbitVerificationUrl = 'https://kyc.sandbox.foxbit.com.br/verify/FBMFAKE123';
    user.kycStatus = 'pending';
    await env.container.deps.repos.users.update(user);
    env.container.services.collectors.invalidateProviderCache();

    const meRes = await env.app.inject({
      method: 'GET',
      url: '/v1/collectors/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meRes.statusCode).toBe(200);
    const me = meRes.json();
    expect(me.providers.brlCollectionProvider).toBe('ia2pay');
    expect(me.kycStatus).toBe('approved');
    expect(me.foxbitVerificationUrl).toBeNull();
  });
});

