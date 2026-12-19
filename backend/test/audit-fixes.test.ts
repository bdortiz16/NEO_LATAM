import { createHmac, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createContainer } from '../src/container.js';
import { buildApp } from '../src/http/app.js';
import { FakeClock, newId } from '../src/lib/clock.js';
import { MockIa2PayGateway } from '../src/adapters/ia2pay/index.js';
import { MockMonoGateway } from '../src/adapters/mono/mock.js';
import { runReconcileCycle } from '../src/jobs/poller.js';
import { presentTransaction } from '../src/domain/presenters.js';
import type { CopDispersorProvider } from '../src/providers/types.js';
import type { Transaction, User } from '../src/domain/types.js';
import { adminCall, adminLogin } from './admin-helpers.js';
import { addBeneficiary, approveKyc, fundedUser, makeEnv, registerUser, sumsubWebhook, type TestEnv } from './helpers.js';

function makeMockCopDispersor(): CopDispersorProvider {
  let seq = 0;
  return {
    providerId: 'unconfigured',
    configured: true,
    async disperseCop(input) {
      seq += 1;
      return {
        provider: 'unconfigured',
        providerReference: `mock_disp_${seq}_${input.idempotencyKey}`,
        status: 'completed',
      };
    },
  };
}

async function createApprovedBusiness(env: TestEnv, email = `biz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@neolatam.com`) {
  const now = env.container.deps.clock.now();
  const user: User = {
    id: newId('usr', now),
    phone: `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
    email,
    firstName: 'Empresa Test SAS',
    lastName: '',
    country: 'CO',
    accountType: 'business',
    kycStatus: 'approved',
    tier: 'full',
    phoneVerifiedAt: now,
    emailVerifiedAt: now,
    business: {
      legalName: 'Empresa Test SAS',
      nit: '9008887771',
      representativeName: 'Rep Legal',
      city: 'Bogotá',
      status: 'approved',
      features: { receiveBreb: true, sendBreb: true, issueCards: true },
    },
    createdAt: now,
    updatedAt: now,
  };
  await env.container.deps.repos.users.create(user);
  const session = await env.container.services.auth.issueWebSession(user);
  return { user, token: session.accessToken };
}

async function createApprovedCollector(
  env: TestEnv,
  biz: { user: User; token: string },
  opts: {
    email?: string;
    phone?: string;
    limitPerCollectionMinor?: number;
    limitDailyMinor?: number;
  } = {},
) {
  const { app } = env;
  const { companyCode } = (
    await app.inject({
      method: 'GET',
      url: '/v1/business/company-code',
      headers: { authorization: `Bearer ${biz.token}` },
    })
  ).json();

  const regRes = await app.inject({
    method: 'POST',
    url: '/v1/collectors/register',
    payload: {
      phone: opts.phone ?? `+55119${Math.floor(10000000 + Math.random() * 89999999)}`,
      email: opts.email ?? `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}@neolatam.com`,
      firstName: 'Carlos',
      lastName: 'Silva',
      password: 'Password123',
      country: 'BR',
      language: 'pt',
      taxIdNumber: '11122233344',
      birthDate: '1990-05-10',
    },
  });
  expect(regRes.statusCode).toBe(200);
  const reg = regRes.json();
  const token = reg.accessToken as string;

  // Aprobar KYC del recaudador (si Foxbit creó sub-miembro usamos webhook; si Ia2Pay está activo aprobamos directo)
  if (reg.collector?.foxbitSubMemberSn) {
    const body = JSON.stringify({
      event_id: `evt_kyc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      webhook_type: 'SUB_MEMBER_KYC',
      data: { sub_member_sn: reg.collector.foxbitSubMemberSn, kyc_level: 'VERIFIED_FULL_ACCOUNT' },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: {
        'content-type': 'application/json',
        'x-fb-signature': createHmac('sha256', 'foxbit-mock-webhook-secret').update(body).digest('hex'),
      },
      payload: body,
    });
  } else {
    const u = (await env.container.deps.repos.users.byId(reg.user.id))!;
    u.kycStatus = 'approved';
    u.tier = 'full';
    await env.container.deps.repos.users.update(u);
  }

  const linkRes = await app.inject({
    method: 'POST',
    url: '/v1/collectors/company/link',
    headers: { authorization: `Bearer ${token}` },
    payload: { companyCode },
  });
  expect(linkRes.statusCode).toBe(200);

  const approveRes = await app.inject({
    method: 'POST',
    url: `/v1/business/collectors/${reg.user.id}/approve`,
    headers: { authorization: `Bearer ${biz.token}` },
    payload: {
      limitPerCollectionMinor: opts.limitPerCollectionMinor ?? 500_000,
      limitDailyMinor: opts.limitDailyMinor ?? 900_000,
    },
  });
  expect(approveRes.statusCode).toBe(200);

  return { token, collectorId: reg.user.id as string, companyCode: companyCode as string, email: reg.user.email as string };
}

describe('Auditoría Backend · Persistencia, Batch Ia2Pay, Recaudadores, Culqi y Empresas', () => {
  it('1) persiste settings, customerControls, beneficiaries, limitUsage, alerts, notes, collectorCollections, businessDispersions y processedWebhookEvents en STORE_PATH tras recargar un nuevo contenedor', async () => {
    const storePath = join(tmpdir(), `neo-persist-${Date.now()}-${randomBytes(4).toString('hex')}.json`);
    const prevStorePath = process.env.STORE_PATH;
    process.env.STORE_PATH = storePath;

    const makePersistentApp = async () => {
      const config = loadConfig({
        NODE_ENV: 'test',
        PROVIDERS_MODE: 'mock',
        AUTH_RATE_LIMIT_MAX: '10000',
        JWT_SECRET: 'test-secret-test-secret-test-secret-123',
      });
      const clock = new FakeClock('2026-11-07T15:00:00.000Z');
      const container = createContainer(config, { clock, copDispersor: makeMockCopDispersor() });
      const app = await buildApp(container);
      await app.ready();
      return { app, container, clock, close: () => app.close() };
    };

    try {
      // ── Contenedor #1: crear y mutar todos los tipos de estado ──
      const c1 = await makePersistentApp();
      let savedUserId = '';
      let savedBenId = '';
      let savedColId = '';
      let savedDispId = '';
      let savedBizId = '';
      let savedAlertId = '';
      let savedAdminId = '';
      const foxbitEventId = 'evt_foxbit_persist_001';

      try {
        const fakeEnv1: TestEnv = {
          app: c1.app,
          container: c1.container,
          clock: c1.clock,
          coinsenda: c1.container.deps.coinsenda as never,
          brl: c1.container.deps.brl as never,
          close: c1.close,
        };

        // 1a. Settings: cambiar pix_routing a ia2pay
        const admin1 = await adminLogin(fakeEnv1, 'owner');
        const sw = await adminCall(fakeEnv1, admin1.token, 'PUT', '/v1/admin/providers/pix-routing', {
          collectorProvider: 'ia2pay',
          reason: 'Prueba persistencia',
        });
        expect(sw.status).toBe(200);

        // 1b. Usuario persona + beneficiario + customerControl + limitUsage + alert + note + adminUser
        const client = await registerUser(fakeEnv1);
        savedUserId = client.session.userId;
        await approveKyc(fakeEnv1, client);
        const benRes = await addBeneficiary(client, '3001234567');
        expect(benRes.status).toBe(201);
        savedBenId = benRes.body.id;

        const now = c1.clock.now();
        await c1.container.deps.repos.customerControls.upsert({
          userId: savedUserId,
          status: 'frozen',
          frozenAt: now,
          frozenReason: 'Revisión SARLAFT',
          heldDepositTxnIds: ['txn_held_1'],
          limitOverrides: [{ operation: 'transfer_out', period: 'daily', limitMinor: 10_000_00 }],
          updatedAt: now,
        });
        await c1.container.deps.repos.limitUsage.add({
          id: newId('lim', now),
          userId: savedUserId,
          operation: 'transfer_out',
          amountMinor: 50_000_00n,
          transactionId: 'txn_lim_1',
          occurredAt: now,
          voidedAt: null,
        });
        savedAlertId = newId('alr', now);
        await c1.container.deps.repos.alerts.create({
          id: savedAlertId,
          type: 'large_transaction',
          severity: 'medium',
          customerId: savedUserId,
          transactionId: 'txn_lim_1',
          description: 'Alerta de persistencia',
          uiafSuggested: false,
          status: 'open',
          resolution: null,
          resolutionNote: null,
          reportToUiaf: false,
          createdAt: now,
          resolvedAt: null,
          resolvedBy: null,
        });
        await c1.container.deps.repos.notes.create({
          id: newId('not', now),
          userId: savedUserId,
          authorId: 'adm_owner',
          authorEmail: 'owner@cuypay.co',
          text: 'Nota persistida',
          createdAt: now,
        });
        savedAdminId = newId('adm', now);
        await c1.container.deps.repos.adminUsers.create({
          id: savedAdminId,
          email: 'ops.persist@cuypay.co',
          name: 'Ops Persist',
          role: 'support',
          status: 'active',
          passwordHash: 'hash_test',
          totpSecret: 'JBSWY3DPEHPK3PXP',
          lastTotpStep: null,
          failedLoginCount: 0,
          lockedUntil: null,
          createdAt: now,
          updatedAt: now,
          lastLoginAt: null,
        });

        // 1c. Recaudador + colección Ia2Pay liquidada + dispersión de Empresa + webhook Foxbit procesado
        const biz = await createApprovedBusiness(fakeEnv1);
        savedBizId = biz.user.id;
        const collector = await createApprovedCollector(fakeEnv1, biz);

        const colRes = await c1.app.inject({
          method: 'POST',
          url: '/v1/collectors/collections/pix',
          headers: { authorization: `Bearer ${collector.token}` },
          payload: { amountBrlMinor: 50_000, idempotencyKey: 'persist-col-1' },
        });
        expect(colRes.statusCode).toBe(200);
        const createdCol = colRes.json();
        savedColId = createdCol.id;

        const ia2 = c1.container.deps.ia2pay as MockIa2PayGateway;
        ia2.orders.get(createdCol.providerRequestId)!.status = 'Completed';
        const settledRes = await c1.app.inject({
          method: 'GET',
          url: `/v1/collectors/collections/${savedColId}`,
          headers: { authorization: `Bearer ${collector.token}` },
        });
        expect(settledRes.statusCode).toBe(200);
        expect(settledRes.json().status).toBe('paid');

        // Dispersión COP de empresa desde bolsillo recaudo
        const dispRes = await c1.app.inject({
          method: 'POST',
          url: '/v1/business/dispersions',
          headers: { authorization: `Bearer ${biz.token}` },
          payload: {
            destinationAccount: '3001234567',
            destinationHolderName: 'Proveedor Persistente',
            amountCopMinor: 100_000,
            reference: 'Factura 101',
            idempotencyKey: 'persist-disp-1',
          },
        });
        expect(dispRes.statusCode).toBe(200);
        savedDispId = dispRes.json().id;

        // Webhook Foxbit procesado (guarda processedWebhookEvents)
        const fbBody = JSON.stringify({ event_id: foxbitEventId, webhook_type: 'PING', data: {} });
        const fbRes = await c1.app.inject({
          method: 'POST',
          url: '/v1/webhooks/foxbit',
          headers: {
            'content-type': 'application/json',
            'x-fb-signature': createHmac('sha256', 'foxbit-mock-webhook-secret').update(fbBody).digest('hex'),
          },
          payload: fbBody,
        });
        expect(fbRes.statusCode).toBe(200);
        expect(fbRes.json().duplicate).toBeUndefined();
      } finally {
        await c1.close();
      }

      // ── Contenedor #2: recarga desde STORE_PATH ──
      const c2 = await makePersistentApp();
      try {
        const routingSetting = await c2.container.deps.repos.settings.get<{ collectorProvider: string }>('providers.brl_pix');
        expect(routingSetting?.value.collectorProvider).toBe('ia2pay');

        const ctrl = await c2.container.deps.repos.customerControls.get(savedUserId);
        expect(ctrl?.status).toBe('frozen');
        expect(ctrl?.heldDepositTxnIds).toContain('txn_held_1');
        expect(ctrl?.limitOverrides[0]?.limitMinor).toBe(10_000_00);

        const ben = await c2.container.deps.repos.beneficiaries.byId(savedBenId);
        expect(ben?.id).toBe(savedBenId);

        const limSum = await c2.container.deps.repos.limitUsage.sum(
          savedUserId,
          'transfer_out',
          new Date('2026-11-07T00:00:00.000Z'),
          new Date('2026-11-08T00:00:00.000Z'),
        );
        expect(limSum).toBe(50_000_00n);

        const alert = await c2.container.deps.repos.alerts.byId(savedAlertId);
        expect(alert?.description).toBe('Alerta de persistencia');

        const notes = await c2.container.deps.repos.notes.listByUser(savedUserId);
        expect(notes).toHaveLength(1);
        expect(notes[0]?.text).toBe('Nota persistida');

        const persistedAdmin = await c2.container.deps.repos.adminUsers.byId(savedAdminId);
        expect(persistedAdmin?.email).toBe('ops.persist@cuypay.co');

        // Colección y dispersión hidratadas con sus índices de idempotencia intactos
        const bizUser2 = (await c2.container.deps.repos.users.byId(savedBizId))!;
        const bizToken2 = (await c2.container.services.auth.issueWebSession(bizUser2)).accessToken;

        const bizCols = await c2.app.inject({
          method: 'GET',
          url: '/v1/business/collections',
          headers: { authorization: `Bearer ${bizToken2}` },
        });
        expect(bizCols.statusCode).toBe(200);
        expect(bizCols.json().collections.some((c: { id: string; status: string }) => c.id === savedColId && c.status === 'paid')).toBe(true);

        const bizDisps = await c2.app.inject({
          method: 'GET',
          url: '/v1/business/dispersions',
          headers: { authorization: `Bearer ${bizToken2}` },
        });
        expect(bizDisps.statusCode).toBe(200);
        expect(bizDisps.json().items.some((d: { id: string }) => d.id === savedDispId)).toBe(true);

        // Reintentar la misma idempotencyKey de dispersión tras reinicio devuelve la existente (NO duplica)
        const dispReplay = await c2.app.inject({
          method: 'POST',
          url: '/v1/business/dispersions',
          headers: { authorization: `Bearer ${bizToken2}` },
          payload: {
            destinationAccount: '3001234567',
            destinationHolderName: 'Proveedor Persistente',
            amountCopMinor: 100_000,
            reference: 'Factura 101',
            idempotencyKey: 'persist-disp-1',
          },
        });
        expect(dispReplay.statusCode).toBe(200);
        expect(dispReplay.json().id).toBe(savedDispId);

        // Reenviar el mismo webhook Foxbit tras reinicio se detecta como duplicado
        const fbBody = JSON.stringify({ event_id: foxbitEventId, webhook_type: 'PING', data: {} });
        const fbDup = await c2.app.inject({
          method: 'POST',
          url: '/v1/webhooks/foxbit',
          headers: {
            'content-type': 'application/json',
            'x-fb-signature': createHmac('sha256', 'foxbit-mock-webhook-secret').update(fbBody).digest('hex'),
          },
          payload: fbBody,
        });
        expect(fbDup.statusCode).toBe(200);
        expect(fbDup.json().duplicate).toBe(true);
      } finally {
        await c2.close();
      }
    } finally {
      if (prevStorePath === undefined) delete process.env.STORE_PATH;
      else process.env.STORE_PATH = prevStorePath;
      rmSync(storePath, { force: true });
    }
  });

  it('2) conciliación batch Ia2Pay (listOrders) compartida entre Persona y Recaudador sin llamadas getOrder redundantes', async () => {
    const env = await makeEnv();
    try {
      const admin = await adminLogin(env, 'owner');
      await adminCall(env, admin.token, 'PUT', '/v1/admin/providers/pix-routing', {
        collectorProvider: 'ia2pay',
        reason: 'Prueba batch poller',
      });

      // Orden PIX Persona
      const person = await registerUser(env);
      await approveKyc(env, person);
      const pOrderRes = await person.call('POST', '/v1/pix/orders', { amountBrlMinor: 15_000 });
      expect(pOrderRes.status).toBe(200);
      const pOrder = pOrderRes.body;

      // Cobro PIX Recaudador
      const biz = await createApprovedBusiness(env);
      const collector = await createApprovedCollector(env, biz);
      const cOrderRes = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { amountBrlMinor: 25_000, idempotencyKey: 'batch-col-1' },
      });
      expect(cOrderRes.statusCode).toBe(200);
      const cOrder = cOrderRes.json();

      // Marcar ambas órdenes como pagadas directamente en Ia2Pay (con payers[] como devuelve GET /orders)
      const ia2 = env.container.deps.ia2pay as MockIa2PayGateway;
      ia2.markOrderPaid(pOrder.providerOrderId, {
        payers: [
          {
            payerName: 'Maria da Silva',
            payerDocument: '12345678909',
            payerBankIspb: '60701190',
            endToEndId: 'E607011902026121812000000000001',
            amountBrl: 150,
          },
        ],
      });
      ia2.markOrderPaid(cOrder.providerRequestId, {
        payers: [
          {
            payerName: 'João Pereira',
            payerDocument: '98765432100',
            payerBankIspb: '00000000',
            endToEndId: 'E000000002026121812000000000002',
            amountBrl: 250,
          },
        ],
      });

      const listSpy = vi.spyOn(ia2, 'listOrders');
      const getSpy = vi.spyOn(ia2, 'getOrder');

      await runReconcileCycle(env.container);

      // 1 sola llamada listOrders(1, 50) compartida y 0 llamadas individuales getOrder
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledTimes(0);

      // Persona acreditada
      const updatedPersonOrder = await env.container.deps.repos.pixOrders.byId(pOrder.id);
      expect(updatedPersonOrder?.status).toBe('completed');
      const personWallet = await env.container.services.ledger.wallet(person.session.userId, 'COP');
      expect(personWallet.availableMinor).toBe(BigInt(pOrder.quotedCopMinor));

      // Empresa acreditada en bolsillo Recaudo LATAM (y el recaudador nunca vio COP ni tasa)
      expect(cOrder.copAmountMinor).toBe(0);
      expect(cOrder.appliedRate).toBe(0);
      const bizColsRes = await env.app.inject({
        method: 'GET',
        url: '/v1/business/collections',
        headers: { authorization: `Bearer ${biz.token}` },
      });
      const bizCol = (bizColsRes.json().collections as Array<{ id: string; copAmountMinor: number }>).find((c) => c.id === cOrder.id)!;
      expect(bizCol.copAmountMinor).toBeGreaterThan(0);
      const bizWallet = await env.container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
      expect(bizWallet.availableMinor).toBe(BigInt(bizCol.copAmountMinor));
    } finally {
      await env.close();
    }
  });

  it('3) DELETE /collectors/collections/:id cancela, libera límite diario y liquida si Ia2Pay ya estaba pagado; expiración C3 con gracia 10 min y recuperación 24h', async () => {
    const env = await makeEnv();
    try {
      const admin = await adminLogin(env, 'owner');
      await adminCall(env, admin.token, 'PUT', '/v1/admin/providers/pix-routing', {
        collectorProvider: 'ia2pay',
        reason: 'Prueba cancelación y expiración C3',
      });

      const biz = await createApprovedBusiness(env);
      const collector = await createApprovedCollector(env, biz, {
        limitPerCollectionMinor: 500_000,
        limitDailyMinor: 500_000,
      });

      // (a) Crear cobro por R$4.000 (400_000) -> segundo por R$2.000 supera el límite diario de R$5.000
      const firstRes = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { amountBrlMinor: 400_000, idempotencyKey: 'cancel-lim-1' },
      });
      expect(firstRes.statusCode).toBe(200);
      const first = firstRes.json();

      const blockedRes = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { amountBrlMinor: 200_000, idempotencyKey: 'cancel-lim-2' },
      });
      expect(blockedRes.statusCode).toBe(422);

      // Cancelar el primer cobro -> libera límite diario
      const delRes = await env.app.inject({
        method: 'DELETE',
        url: `/v1/collectors/collections/${first.id}`,
        headers: { authorization: `Bearer ${collector.token}` },
      });
      expect(delRes.statusCode).toBe(200);
      expect(delRes.json().status).toBe('canceled');

      // Ahora sí entra un cobro por R$5.000 completos
      const secondRes = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { amountBrlMinor: 500_000, idempotencyKey: 'cancel-lim-3' },
      });
      expect(secondRes.statusCode).toBe(200);
      const second = secondRes.json();

      // (b) Si ya estaba pagado en Ia2Pay al intentar cancelar, liquida y devuelve 'paid'
      const ia2 = env.container.deps.ia2pay as MockIa2PayGateway;
      ia2.orders.get(second.providerRequestId)!.status = 'Completed';

      const delPaidRes = await env.app.inject({
        method: 'DELETE',
        url: `/v1/collectors/collections/${second.id}`,
        headers: { authorization: `Bearer ${collector.token}` },
      });
      expect(delPaidRes.statusCode).toBe(200);
      expect(delPaidRes.json().status).toBe('paid');
      expect(delPaidRes.json().companyTransactionId).toBeTruthy();

      // (c) C3: un cobro pendiente 5 min después de expiresAt sigue 'pending' si Ia2Pay sigue 'Open';
      // tras >10 min expira, pero si Ia2Pay paga dentro de 24h aún se concilia y acredita.
      const biz2 = await createApprovedBusiness(env);
      const col2 = await createApprovedCollector(env, biz2, { limitPerCollectionMinor: 500_000, limitDailyMinor: 1_000_000 });
      const c3Res = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${col2.token}` },
        payload: { amountBrlMinor: 10_000, idempotencyKey: 'c3-grace-1' },
      });
      expect(c3Res.statusCode).toBe(200);
      const c3 = c3Res.json();

      // Avanzar hasta expiresAt + 5 min (Ia2Pay sigue 'Open')
      const expMs = new Date(c3.expiresAt).getTime();
      env.clock.advance(expMs - env.clock.now().getTime() + 5 * 60_000);
      const col2User = (await env.container.deps.repos.users.byId(col2.collectorId))!;
      const col2Token = (await env.container.services.auth.issueWebSession(col2User)).accessToken;

      const midRes = await env.app.inject({
        method: 'GET',
        url: `/v1/collectors/collections/${c3.id}`,
        headers: { authorization: `Bearer ${col2Token}` },
      });
      expect(midRes.statusCode).toBe(200);
      expect(midRes.json().status).toBe('pending');

      // Avanzar 10 min más -> ahora pasa a 'expired'
      env.clock.advance(10 * 60_000);
      const col2Token2 = (await env.container.services.auth.issueWebSession(col2User)).accessToken;
      const expRes = await env.app.inject({
        method: 'GET',
        url: `/v1/collectors/collections/${c3.id}`,
        headers: { authorization: `Bearer ${col2Token2}` },
      });
      expect(expRes.statusCode).toBe(200);
      expect(expRes.json().status).toBe('expired');

      // Llega pago tardío en Ia2Pay dentro de 24h -> se concilia y pasa a 'paid'
      ia2.orders.get(c3.providerRequestId)!.status = 'Completed';
      const lateRes = await env.app.inject({
        method: 'GET',
        url: `/v1/collectors/collections/${c3.id}`,
        headers: { authorization: `Bearer ${col2Token2}` },
      });
      expect(lateRes.statusCode).toBe(200);
      expect(lateRes.json().status).toBe('paid');
      expect(lateRes.json().companyTransactionId).toBeTruthy();
    } finally {
      await env.close();
    }
  });

  it('4) recaudador bloqueado NO puede auto-desbloquearse con /collectors/company/link; congelado no puede loguearse; cache proveedor se actualiza al instante y dispersiones aceptan cuenta >=3 chars y doc lowercase', async () => {
    const env = await makeEnv({ COP_DISPERSOR_PROVIDER: 'mock' });
    try {
      const biz = await createApprovedBusiness(env);
      const collector = await createApprovedCollector(env, biz);

      // A4: cambiar proveedor en admin refresca inmediatamente GET /collectors/me
      const meBefore = await env.app.inject({
        method: 'GET',
        url: '/v1/collectors/me',
        headers: { authorization: `Bearer ${collector.token}` },
      });
      expect(meBefore.json().providers.brlCollectionProvider).toBe('foxbit');

      const admin = await adminLogin(env, 'owner');
      await adminCall(env, admin.token, 'PUT', '/v1/admin/providers/pix-routing', {
        collectorProvider: 'ia2pay',
        reason: 'Refresco inmediato cache',
      });
      const meAfter = await env.app.inject({
        method: 'GET',
        url: '/v1/collectors/me',
        headers: { authorization: `Bearer ${collector.token}` },
      });
      expect(meAfter.json().providers.brlCollectionProvider).toBe('ia2pay');

      // C6: empresa bloquea al recaudador -> no puede auto-desbloquearse llamando /collectors/company/link
      const blk = await env.app.inject({
        method: 'POST',
        url: `/v1/business/collectors/${collector.collectorId}/block`,
        headers: { authorization: `Bearer ${biz.token}` },
        payload: { reason: 'Sospecha de fraude' },
      });
      expect(blk.statusCode).toBe(200);

      const selfUnblock = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/company/link',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { companyCode: collector.companyCode },
      });
      expect(selfUnblock.statusCode).toBe(403);
      expect(selfUnblock.json().error.code).toBe('FORBIDDEN');

      // A9: congelar recaudador impide login
      const now = env.clock.now();
      await env.container.deps.repos.customerControls.upsert({
        userId: collector.collectorId,
        status: 'frozen',
        frozenAt: now,
        frozenReason: 'Compliance hold',
        heldDepositTxnIds: [],
        limitOverrides: [],
        updatedAt: now,
      });
      const loginFrozen = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/login',
        payload: { identifier: collector.email, password: 'Password123' },
      });
      expect(loginFrozen.statusCode).toBe(403);
      expect(loginFrozen.json().error.code).toBe('ACCOUNT_FROZEN');

      // Dispersiones: fondear bolsillo recaudo y aceptar cuenta de 3 caracteres + docType lowercase ('ppt', 'ti')
      (env.container.deps as { copDispersor: CopDispersorProvider }).copDispersor = makeMockCopDispersor();
      await env.container.services.ledger.credit(`${biz.user.id}:recaudo`, 'COP', 5_000_000n, newId('txn', now));
      const dispShort = await env.app.inject({
        method: 'POST',
        url: '/v1/business/dispersions',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: {
          destinationAccount: '@ab',
          destinationHolderName: 'Cliente PPT',
          amountCopMinor: 50_000,
          destinationDocumentType: 'ppt',
          destinationDocumentNumber: '1234567',
          idempotencyKey: 'disp-ppt-1',
        },
      });
      expect(dispShort.statusCode).toBe(200);
      expect(dispShort.json().status).toBe('completed');
    } finally {
      await env.close();
    }
  });

  it('5) Culqi retiene los fondos acreditados (heldMinor + heldDepositTxnIds) si el cliente está congelado', async () => {
    const env = await makeEnv();
    try {
      const client = await registerUser(env, { firstName: 'Lucía', lastName: 'Pérez' });
      await approveKyc(env, client);

      const createRes = await client.call('POST', '/v1/peru/orders', { amountPenMinor: 8000 });
      expect(createRes.status).toBe(200);
      const order = createRes.body;

      // Congelar cliente antes de que pague el pagador
      const now = env.clock.now();
      await env.container.deps.repos.customerControls.upsert({
        userId: client.session.userId,
        status: 'frozen',
        frozenAt: now,
        frozenReason: 'Alerta compliance',
        heldDepositTxnIds: [],
        limitOverrides: [],
        updatedAt: now,
      });

      const chargeRes = await env.app.inject({
        method: 'POST',
        url: `/v1/public/culqi/orders/${order.id}/charge`,
        payload: { tokenId: 'ype_frozen_test_1234', email: 'pagador@peru.pe' },
      });
      expect(chargeRes.statusCode).toBe(200);
      expect(chargeRes.json().status).toBe('completed');

      // Saldo disponible 0, fondos retenidos en heldMinor y txn registrada en heldDepositTxnIds
      const wallet = await env.container.services.ledger.wallet(client.session.userId, 'COP');
      expect(wallet.availableMinor).toBe(0n);
      expect(wallet.heldMinor).toBe(BigInt(order.quotedCopMinor));

      const control = await env.container.deps.repos.customerControls.get(client.session.userId);
      expect(control?.heldDepositTxnIds.length).toBe(1);
    } finally {
      await env.close();
    }
  });

  it('6) sendBreb NO consume OTP si el saldo es insuficiente y revierte spentMinor de subcuenta si Mono falla o reversa después', async () => {
    const env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const mono = env.container.deps.mono as MockMonoGateway;
    try {
      const biz = await createApprovedBusiness(env);

      // Crear llave primaria y subcuenta Bre-B
      const primaryRes = await env.app.inject({
        method: 'POST',
        url: '/v1/business/key',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: { kind: 'name', value: 'EmpresaOTP' },
      });
      expect(primaryRes.statusCode).toBe(200);

      // Crear subcuenta Bre-B
      const subRes = await env.app.inject({
        method: 'POST',
        url: '/v1/business/accounts',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: { usageMode: 'multiple_use', label: 'Sucursal Norte', suffix: 'NORTE' },
      });
      expect(subRes.statusCode).toBe(200);
      const subAccount = subRes.json();

      // Fondear la subcuenta con $200.000 COP (20_000_000 minor) pero dejar solo $50.000 COP disponibles en wallet
      const subKey = (await env.container.deps.repos.brebKeys.byId(subAccount.id))!;
      subKey.collectedMinor = 20_000_000n;
      await env.container.deps.repos.brebKeys.update(subKey);
      await env.container.services.ledger.credit(biz.user.id, 'COP', 5_000_000n, newId('txn', env.clock.now()));

      // Pedir OTP para envío Bre-B
      const otpRes = await env.app.inject({
        method: 'POST',
        url: '/v1/business/transfers/otp',
        headers: { authorization: `Bearer ${biz.token}` },
      });
      expect(otpRes.statusCode).toBe(200);
      const { otpId } = otpRes.json();

      // Intento #1: wallet disponible $50.000 < envío $100.000 -> INSUFFICIENT_FUNDS (NO debe consumir el OTP)
      const failSend = await env.app.inject({
        method: 'POST',
        url: '/v1/business/transfers/send',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: {
          targetKey: '3001234567',
          holderName: 'Juan Pérez',
          amountMinor: 10_000_000,
          sourceAccountId: subAccount.id,
          otpId,
          code: '123456',
          idempotencyKey: 'otp-preserve-1',
        },
      });
      expect(failSend.statusCode).toBe(422);
      expect(failSend.json().error.code).toBe('INSUFFICIENT_FUNDS');

      // Fondear el wallet principal con $200.000 COP adicionales y dejar Mono en estado 'sent_to_breb_provider' (pending)
      await env.container.services.ledger.credit(biz.user.id, 'COP', 20_000_000n, newId('txn', env.clock.now()));
      mono.defaultCreateState = 'sent_to_breb_provider';

      // Intento #2: REUTILIZAR el MISMO otpId y código '123456' -> DEBE FUNCIONAR
      const okSend = await env.app.inject({
        method: 'POST',
        url: '/v1/business/transfers/send',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: {
          targetKey: '3001234567',
          holderName: 'Juan Pérez',
          amountMinor: 10_000_000,
          sourceAccountId: subAccount.id,
          otpId,
          code: '123456',
          idempotencyKey: 'otp-preserve-2',
        },
      });
      expect(okSend.statusCode).toBe(200);
      const payment = okSend.json();
      expect(payment.status).toBe('pending');

      const txn = (await env.container.deps.repos.transactions.byId(payment.id))!;
      expect(txn.sourceAccountId).toBe(subAccount.id);
      const expectedDebit = txn.amountMinor + txn.feeMinor;

      const subAfterSend = (await env.container.deps.repos.brebKeys.byId(subAccount.id))!;
      expect(subAfterSend.spentMinor).toBe(expectedDebit);

      // Mono falla posteriormente -> syncPending libera el hold Y revierte spentMinor de la subcuenta a 0n
      mono.setTransferState(txn.providerRef!, 'failed', 'bank_rejected');
      await env.container.services.transfers.syncPending();

      const txnAfterFail = (await env.container.deps.repos.transactions.byId(payment.id))!;
      expect(txnAfterFail.status).toBe('failed');
      const subAfterFail = (await env.container.deps.repos.brebKeys.byId(subAccount.id))!;
      expect(subAfterFail.spentMinor).toBe(0n);

      // También probar reverso desde estado 'completed'
      mono.defaultCreateState = 'successful';
      const otp2 = (
        await env.app.inject({
          method: 'POST',
          url: '/v1/business/transfers/otp',
          headers: { authorization: `Bearer ${biz.token}` },
        })
      ).json().otpId as string;

      const okSend2 = await env.app.inject({
        method: 'POST',
        url: '/v1/business/transfers/send',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: {
          targetKey: '3001234567',
          holderName: 'Juan Pérez',
          amountMinor: 5_000_000,
          sourceAccountId: subAccount.id,
          otpId: otp2,
          code: '123456',
          idempotencyKey: 'otp-preserve-3',
        },
      });
      expect(okSend2.statusCode).toBe(200);
      const txn2 = (await env.container.deps.repos.transactions.byId(okSend2.json().id))!;
      expect(txn2.status).toBe('completed');
      expect((await env.container.deps.repos.brebKeys.byId(subAccount.id))!.spentMinor).toBe(txn2.amountMinor + txn2.feeMinor);

      await env.container.services.transfers.applyMonoTransferState(txn2, 'reversed', 'late_reversal');
      expect((await env.container.deps.repos.brebKeys.byId(subAccount.id))!.spentMinor).toBe(0n);
    } finally {
      await env.close();
    }
  });

  it('7) extras: Bre-B alias propio rechazado, poller retira llaves pending terminales, limits.ts en español, presenter incluye description/failureReason y Sumsub no sobreescribe razón social de empresas', async () => {
    const env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const mono = env.container.deps.mono as MockMonoGateway;
    try {
      // (a) Bre-B alias propio activo rechazado antes de ir a Mono
      const client = await fundedUser(env, 0n);
      const userObj = (await env.container.deps.repos.users.byId(client.session.userId))!;
      const currentKey = (await env.container.deps.repos.brebKeys.byUser(client.session.userId))!;
      currentKey.alias = '@XTMIALIAS';
      await env.container.deps.repos.brebKeys.update(currentKey);
      await expect(
        env.container.services.breb.change(userObj, 'MIALIAS'),
      ).rejects.toThrow(/Ya tienes esa llave Bre-B activa/);

      // (b) Poller retira llaves pendingMono cuya colección en Mono esté canceled/expired
      const now = env.clock.now();
      const canceledCol = await mono.createCollection({
        externalId: 'ext_canceled_key',
        customKeyValue: 'CANCEL123',
        merchantName: 'Llave cancelada',
        usageMode: 'multiple_use',
        idempotencyKey: 'idem_cancel_key_1',
      });
      mono.collections.get(canceledCol.collectionId)!.state = 'canceled';
      const pendingKeyId = newId('brk', now);
      await env.container.deps.repos.brebKeys.create({
        id: pendingKeyId,
        userId: client.session.userId,
        type: 'alias',
        alias: '@XTCANCEL123',
        holderName: 'Ana Gómez',
        provider: 'mono',
        providerKeyId: canceledCol.collectionId,
        status: 'pending',
        createdAt: now,
      });
      await env.container.services.deposits.poll();
      const retiredKey = await env.container.deps.repos.brebKeys.byId(pendingKeyId);
      expect(retiredKey?.status).toBe('replaced');

      // (c) limits.ts devuelve mensaje en español manteniendo details
      await expect(
        env.container.services.limits.assertWithin(userObj, 'transfer_out', 999_999_999_00n),
      ).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
        message: 'Supera el límite diario de envíos',
        details: expect.objectContaining({ period: 'daily' }),
      });

      // (d) presentTransaction incluye description y failureReason
      const sampleTxn: Transaction = {
        id: 'txn_sample_1',
        userId: client.session.userId,
        type: 'transfer',
        direction: 'out',
        currency: 'COP',
        amountMinor: 100_00n,
        feeMinor: 0n,
        status: 'failed',
        title: 'Prueba',
        subtitle: 'Bre-B',
        description: 'Pago factura #42',
        conversion: null,
        beneficiaryId: null,
        quoteId: null,
        providerRef: null,
        flagged: false,
        failureReason: 'insufficient_funds',
        createdAt: now,
        updatedAt: now,
      };
      const presented = presentTransaction(sampleTxn);
      expect(presented.description).toBe('Pago factura #42');
      expect(presented.failureReason).toBe('insufficient_funds');

      // (e) Sumsub no sobrescribe firstName/lastName de empresa
      const biz = await createApprovedBusiness(env);
      const wh = await sumsubWebhook(env, {
        type: 'applicantReviewed',
        applicantId: 'app_biz_kyb',
        externalUserId: biz.user.id,
        reviewResult: { reviewAnswer: 'GREEN' },
      });
      expect(wh.statusCode).toBe(200);
      const bizAfter = (await env.container.deps.repos.users.byId(biz.user.id))!;
      expect(bizAfter.firstName).toBe('Empresa Test SAS');
      expect(bizAfter.lastName).toBe('');
    } finally {
      await env.close();
    }
  });

  it('8) depósitos PIX (Persona/Recaudador) y Bre-B (Mono) exponen nombre, documento y E2E del depositante y hacen backfill aun con transactionHash', async () => {
    const env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    try {
      const admin = await adminLogin(env, 'owner');
      await adminCall(env, admin.token, 'PUT', '/v1/admin/providers/pix-routing', {
        collectorProvider: 'ia2pay',
        reason: 'Prueba backfill pagador',
      });

      const ia2 = env.container.deps.ia2pay as MockIa2PayGateway;

      // (a) PIX Persona: primero completa SOLO con transactionHash (sin payers[]), luego llegan payers[]
      const person = await registerUser(env);
      await approveKyc(env, person);
      const pOrderRes = await person.call('POST', '/v1/pix/orders', { amountBrlMinor: 15_00 });
      expect(pOrderRes.status).toBe(200);
      const pOrder = pOrderRes.body;

      ia2.markOrderPaid(pOrder.providerOrderId, {
        payers: [],
        transactionHash: '0x569728e1ab0b2f1f7bc14bfd1926bce2fea005c00fc34e3893c19bae16cb05ca',
      });
      await runReconcileCycle(env.container);

      const walletAfterFirstCredit = await env.container.services.ledger.wallet(person.session.userId, 'COP');
      expect(walletAfterFirstCredit.availableMinor).toBe(BigInt(pOrder.quotedCopMinor));

      // Antes del backfill, description NO debe exponer el hash blockchain crudo "Tx: 0x..."
      const txnsBefore = await person.call('GET', '/v1/transactions');
      expect(txnsBefore.status).toBe(200);
      const pixTxnBefore = txnsBefore.body.items.find((t: { type: string }) => t.type === 'deposit');
      expect(pixTxnBefore).toBeTruthy();
      expect(pixTxnBefore.description ?? '').not.toContain('Tx:');

      // Ahora Ia2Pay devuelve payers[] en GET /orders y GET /orders/{id} (con transactionHash ya guardado)
      ia2.markOrderPaid(pOrder.providerOrderId, {
        payers: [
          {
            payerName: 'Carlos Eduardo Souza',
            payerDocument: '52998224725',
            payerBankIspb: '60701190',
            endToEndId: 'E607011902026121813570000000001',
            amountBrl: 15,
          },
        ],
        transactionHash: '0x569728e1ab0b2f1f7bc14bfd1926bce2fea005c00fc34e3893c19bae16cb05ca',
      });
      await runReconcileCycle(env.container);

      // Nunca reacredita el saldo, pero sí rellena payerName, payerDocument, payerBankIspb y endToEndId
      const walletAfterBackfill = await env.container.services.ledger.wallet(person.session.userId, 'COP');
      expect(walletAfterBackfill.availableMinor).toBe(BigInt(pOrder.quotedCopMinor));

      const txnsAfter = await person.call('GET', '/v1/transactions');
      const pixTxnAfter = txnsAfter.body.items.find((t: { id: string }) => t.id === pixTxnBefore.id);
      expect(pixTxnAfter.payerName).toBe('Carlos Eduardo Souza');
      expect(pixTxnAfter.payerDocument).toBe('52998224725');
      expect(pixTxnAfter.payerBankIspb).toBe('60701190');
      expect(pixTxnAfter.endToEndId).toBe('E607011902026121813570000000001');
      expect(pixTxnAfter.description ?? '').not.toContain('Tx:');

      // (b) Recaudador Ia2Pay -> Empresa: mismo backfill tras transactionHash sin reacreditar
      const biz = await createApprovedBusiness(env);
      const collector = await createApprovedCollector(env, biz);
      const colRes = await env.app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collector.token}` },
        payload: { amountBrlMinor: 20_00, idempotencyKey: 'backfill-col-1' },
      });
      expect(colRes.statusCode).toBe(200);
      const col = colRes.json();

      expect(col.copAmountMinor).toBe(0);
      expect(col.appliedRate).toBe(0);

      ia2.markOrderPaid(col.providerRequestId, {
        payers: [],
        transactionHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });
      await runReconcileCycle(env.container);
      const bizCols1 = await env.app.inject({
        method: 'GET',
        url: '/v1/business/collections',
        headers: { authorization: `Bearer ${biz.token}` },
      });
      const bizCol = (bizCols1.json().collections as Array<{ id: string; copAmountMinor: number }>).find((c) => c.id === col.id)!;
      expect(bizCol.copAmountMinor).toBeGreaterThan(0);
      const bizBal1 = await env.container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
      expect(bizBal1.availableMinor).toBe(BigInt(bizCol.copAmountMinor));

      ia2.markOrderPaid(col.providerRequestId, {
        payers: [
          {
            payerName: 'Ana Paula Mendes',
            payerDocument: '11144477735',
            payerBankIspb: '00000000',
            endToEndId: 'E000000002026121814000000000099',
            amountBrl: 20,
          },
        ],
        transactionHash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      });
      await runReconcileCycle(env.container);
      const bizBal2 = await env.container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
      expect(bizBal2.availableMinor).toBe(BigInt(bizCol.copAmountMinor));

      const bizTxns = await env.container.deps.repos.transactions.listByUser(biz.user.id, { limit: 50 });
      const colTxn = bizTxns.find((t) => t.providerRef === `ia2pay_col:${col.id}`);
      expect(colTxn?.payerName).toBe('Ana Paula Mendes');
      expect(colTxn?.payerDocument).toBe('11144477735');
      expect(colTxn?.endToEndId).toBe('E000000002026121814000000000099');
      expect(colTxn?.description ?? '').not.toContain('Tx:');

      // (c) Bre-B Mono Empresa: expone payerName, payerDocument y endToEndId + backfill sin reacreditar
      const keyRes = await env.app.inject({
        method: 'POST',
        url: '/v1/business/key',
        headers: { authorization: `Bearer ${biz.token}` },
        payload: { kind: 'name', value: 'EmpresaPayer' },
      });
      expect(keyRes.statusCode).toBe(200);
      const bizKeys = await env.container.deps.repos.brebKeys.listByUser(biz.user.id);
      const primaryKey = bizKeys.find((k) => k.providerKeyId)!;

      // Primer ingreso sin documento/E2E (simula depósito previo al upgrade)
      const firstMono = await env.container.services.deposits.ingestMonoAttempt({
        attemptId: 'att_backfill_001',
        collectionId: primaryKey.providerKeyId!,
        state: 'successful',
        amountMinor: 50_000_00n,
        payerName: 'Laura Jiménez',
        payerDocument: null,
        keyValue: primaryKey.alias,
        endToEndId: null,
        raw: {},
      });
      expect(firstMono).toBeTruthy();

      // Re-procesar el mismo attemptId ahora con documento y E2E rellena metadatos sin volver a acreditar
      const secondMono = await env.container.services.deposits.ingestMonoAttempt({
        attemptId: 'att_backfill_001',
        collectionId: primaryKey.providerKeyId!,
        state: 'successful',
        amountMinor: 50_000_00n,
        payerName: 'Laura Jiménez',
        payerDocument: '1098765432',
        keyValue: primaryKey.alias,
        endToEndId: 'BREB20261218E2E000001',
        raw: {},
      });
      expect(secondMono).toBeNull();
      const bizCopWallet = await env.container.services.ledger.wallet(biz.user.id, 'COP');
      expect(bizCopWallet.availableMinor).toBe(50_000_00n);

      const bizPaymentsRes = await env.app.inject({
        method: 'GET',
        url: '/v1/business/payments',
        headers: { authorization: `Bearer ${biz.token}` },
      });
      expect(bizPaymentsRes.statusCode).toBe(200);
      const brebPay = bizPaymentsRes.json().items.find((p: { id: string }) => p.id === firstMono!.id);
      expect(brebPay.payerName).toBe('Laura Jiménez');
      expect(brebPay.payerDocument).toBe('1098765432');
      expect(brebPay.endToEndId).toBe('BREB20261218E2E000001');
    } finally {
      await env.close();
    }
  });
});
