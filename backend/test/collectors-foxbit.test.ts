import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeEnv, registerUser } from './helpers.js';
import { resolveProvidersForAccount } from '../src/providers/router.js';
import { newId } from '../src/lib/clock.js';
import type { User } from '../src/domain/types.js';

async function createApprovedBusiness(
  env: Awaited<ReturnType<typeof makeEnv>>,
  opts: { legalName: string; nit: string; email?: string; phone?: string },
) {
  const now = env.container.deps.clock.now();
  const id = newId('usr', now);
  const user: User = {
    id,
    phone: opts.phone ?? `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
    email: opts.email ?? `empresa-${opts.nit}@neolatam.com`,
    firstName: opts.legalName,
    lastName: '',
    country: 'CO',
    accountType: 'business',
    kycStatus: 'approved',
    tier: 'full',
    phoneVerifiedAt: now,
    emailVerifiedAt: now,
    business: {
      legalName: opts.legalName,
      nit: opts.nit,
      representativeName: 'Representante Legal',
      city: 'Bogotá',
      status: 'approved',
    },
    createdAt: now,
    updatedAt: now,
  };
  await env.container.deps.repos.users.create(user);
  const session = await env.container.services.auth.issueWebSession(user);
  return { user, accessToken: session.accessToken };
}

describe('Fase 1: Capa de proveedores, Recaudadores, KYC Foxbit y Código de Empresa (1:1)', () => {
  it('mantiene aislamiento estricto de proveedores entre Personas y Empresas/Recaudadores', () => {
    const person = resolveProvidersForAccount('person');
    expect(person.kycProvider).toBe('sumsub');
    expect(person.brlCollectionProvider).toBe('ia2pay');
    expect(person.copPayoutProvider).toBe('mono');

    const collector = resolveProvidersForAccount('collector');
    expect(collector.kycProvider).toBe('foxbit');
    expect(collector.brlCollectionProvider).toBe('foxbit');
    expect(collector.penCollectionProvider).toBe('culqi');
    expect(collector.copPayoutProvider).not.toBe('mono');

    const business = resolveProvidersForAccount('business');
    expect(business.copPayoutProvider).toBe('unconfigured');
  });

  it('expone el registro de países (BR Foxbit PIX, PE Culqi, CL y MX preparados)', async () => {
    const env = await makeEnv();
    const res = await env.app.inject({ method: 'GET', url: '/v1/providers/countries' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const byCode = Object.fromEntries(body.countries.map((c: { countryCode: string }) => [c.countryCode, c]));
    expect(byCode.BR.enabled).toBe(true);
    expect(byCode.BR.collectionProvider).toBe('foxbit');
    expect(byCode.BR.collectionMethod).toBe('pix');
    expect(byCode.BR.requiresSameTitularPayer).toBe(true);
    expect(byCode.PE.enabled).toBe(true);
    expect(byCode.PE.collectionProvider).toBe('culqi');
    expect(byCode.CL.enabled).toBe(false);
    expect(byCode.MX.enabled).toBe(false);
  });

  it('flujo completo Fase 1: registro Recaudador Foxbit, KYC webhook X-FB-SIGNATURE idempotente, código de empresa 1:1, aprobación, bloqueo y permisos', async () => {
    const env = await makeEnv();
    const { app } = env;

    // 1) Crear una empresa aprobada y generar su código de empresa
    const biz = await createApprovedBusiness(env, { legalName: 'Comercializadora Andina SAS', nit: '901234567' });
    const codeRes = await app.inject({
      method: 'GET',
      url: '/v1/business/company-code',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(codeRes.statusCode).toBe(200);
    const { companyCode } = codeRes.json();
    expect(companyCode).toMatch(/^NEO-[A-Z0-9]{6}$/);

    // 2) Registrar un recaudador en Brasil (crea sub-member en Foxbit + enlace KYC)
    const regRes = await app.inject({
      method: 'POST',
      url: '/v1/collectors/register',
      payload: {
        phone: '+5511999990001',
        email: 'joao.recaudador@neolatam.com',
        firstName: 'Joao',
        lastName: 'Silva',
        password: 'Password123',
        country: 'BR',
        language: 'pt',
        taxIdNumber: '12345678901',
        birthDate: '1992-05-14',
      },
    });
    expect(regRes.statusCode).toBe(200);
    const reg = regRes.json();
    expect(reg.user.accountType).toBe('collector');
    expect(reg.collector.foxbitSubMemberSn).toMatch(/^FBM/);
    expect(reg.collector.foxbitVerificationUrl).toContain('foxbit');
    expect(reg.collector.kycStatus).toBe('pending');
    expect(reg.collector.permissions).toEqual({ canCollect: false, canTransfer: false, canWithdraw: false });

    const collectorToken = reg.accessToken as string;
    const collectorId = reg.user.id as string;
    const subMemberSn = reg.collector.foxbitSubMemberSn as string;

    // 3) Permisos en backend: Recaudador NO puede acceder a rutas de Persona (Bre-B / transferencias)
    const forbiddenRes = await app.inject({
      method: 'GET',
      url: '/v1/breb/key',
      headers: { authorization: `Bearer ${collectorToken}` },
    });
    expect(forbiddenRes.statusCode).toBe(403);

    // 4) Webhook de Foxbit: rechaza firma inválida y acepta X-FB-SIGNATURE válida + idempotencia
    const kycPayload = JSON.stringify({
      event_id: 'evt-foxbit-kyc-001',
      webhook_type: 'SUB_MEMBER_KYC',
      data: {
        sub_member_sn: subMemberSn,
        kyc_level: 'VERIFIED_FULL_ACCOUNT',
      },
    });
    const badSigRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': '0000bad' },
      payload: kycPayload,
    });
    expect(badSigRes.statusCode).toBe(401);

    const validSig = createHmac('sha256', 'foxbit-mock-webhook-secret').update(kycPayload).digest('hex');
    const goodSigRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': validSig },
      payload: kycPayload,
    });
    expect(goodSigRes.statusCode).toBe(200);
    expect(goodSigRes.json()).toEqual({ ok: true, processed: 'SUB_MEMBER_KYC' });

    // Reintento duplicado del mismo event_id no vuelve a procesar
    const dupRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': validSig },
      payload: kycPayload,
    });
    expect(dupRes.statusCode).toBe(200);
    expect(dupRes.json()).toEqual({ ok: true, duplicate: true });

    // 5) Recaudador consulta Código de Empresa y confirma vinculación 1:1
    const lookupRes = await app.inject({
      method: 'POST',
      url: '/v1/collectors/company/lookup',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { companyCode },
    });
    expect(lookupRes.statusCode).toBe(200);
    expect(lookupRes.json().legalName).toBe('Comercializadora Andina SAS');

    const linkRes = await app.inject({
      method: 'POST',
      url: '/v1/collectors/company/link',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { companyCode },
    });
    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.json().linkStatus).toBe('pending_approval');
    expect(linkRes.json().permissions.canCollect).toBe(false);

    // Regla 1:1: no puede vincularse a una segunda empresa
    const biz2 = await createApprovedBusiness(env, { legalName: 'Otra Empresa SAS', nit: '909876543', email: 'otra@empresa.co' });
    const code2Res = await app.inject({
      method: 'GET',
      url: '/v1/business/company-code',
      headers: { authorization: `Bearer ${biz2.accessToken}` },
    });
    const link2Res = await app.inject({
      method: 'POST',
      url: '/v1/collectors/company/link',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { companyCode: code2Res.json().companyCode },
    });
    expect(link2Res.statusCode).toBe(409);

    // 6) Empresa aprueba al recaudador con límites configurados → ahora canCollect = true
    const approveRes = await app.inject({
      method: 'POST',
      url: `/v1/business/collectors/${collectorId}/approve`,
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: { limitPerCollectionMinor: 500_000, limitDailyMinor: 2_000_000 },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(approveRes.json().linkStatus).toBe('approved');
    expect(approveRes.json().permissions.canCollect).toBe(true);
    expect(approveRes.json().limitPerCollectionMinor).toBe(500_000);

    // 7) Empresa bloquea al recaudador → canCollect vuelve a false
    const blockRes = await app.inject({
      method: 'POST',
      url: `/v1/business/collectors/${collectorId}/block`,
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: { reason: 'Revisión interna' },
    });
    expect(blockRes.statusCode).toBe(200);
    expect(blockRes.json().linkStatus).toBe('blocked');
    expect(blockRes.json().permissions.canCollect).toBe(false);

    // 8) Verificar que un usuario Persona sigue funcionando intacto
    const person = await registerUser(env);
    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: `Bearer ${person.session.accessToken}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().accountType).toBe('person');
  });

  it('Fase 2: genera PIX 1h con límites, liquida por webhook SUB_MEMBER_DEPOSIT directo a COP de la Empresa sin duplicar, y recupera fallo de tramo', async () => {
    const env = await makeEnv();
    const { app, container } = env;

    // 1) Empresa + código + recaudador aprobado (KYC + vínculo con límites R$ 500/cobro, R$ 700/día)
    const biz = await createApprovedBusiness(env, { legalName: 'Importadora Pacífico SAS', nit: '900888777' });
    const { companyCode } = (
      await app.inject({
        method: 'GET',
        url: '/v1/business/company-code',
        headers: { authorization: `Bearer ${biz.accessToken}` },
      })
    ).json();

    const reg = (
      await app.inject({
        method: 'POST',
        url: '/v1/collectors/register',
        payload: {
          phone: '+5511988880002',
          email: 'maria.recaudadora@neolatam.com',
          firstName: 'Maria',
          lastName: 'Souza',
          password: 'Password123',
          country: 'BR',
          language: 'pt',
          taxIdNumber: '98765432100',
          birthDate: '1990-08-20',
        },
      })
    ).json();
    const collectorToken = reg.accessToken as string;
    const collectorId = reg.user.id as string;
    const subMemberSn = reg.collector.foxbitSubMemberSn as string;

    // Antes de aprobar KYC/Empresa → prohibido generar PIX
    const deniedPix = await app.inject({
      method: 'POST',
      url: '/v1/collectors/collections/pix',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { amountBrlMinor: 10_000 },
    });
    expect(deniedPix.statusCode).toBe(403);

    // Aprobar KYC vía webhook Foxbit
    const kycBody = JSON.stringify({
      event_id: 'evt-f2-kyc-1',
      webhook_type: 'SUB_MEMBER_KYC',
      data: { sub_member_sn: subMemberSn, kyc_level: 'VERIFIED_FULL_ACCOUNT' },
    });
    const kycSig = createHmac('sha256', 'foxbit-mock-webhook-secret').update(kycBody).digest('hex');
    await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': kycSig },
      payload: kycBody,
    });

    // Vincular y aprobar con límite R$ 500 por cobro y R$ 700 diario
    await app.inject({
      method: 'POST',
      url: '/v1/collectors/company/link',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { companyCode },
    });
    await app.inject({
      method: 'POST',
      url: `/v1/business/collectors/${collectorId}/approve`,
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: { limitPerCollectionMinor: 50_000, limitDailyMinor: 70_000 },
    });

    // Límite por cobro: R$ 600 (> R$ 500) rechazado
    const overLimit = await app.inject({
      method: 'POST',
      url: '/v1/collectors/collections/pix',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { amountBrlMinor: 60_000 },
    });
    expect(overLimit.statusCode).toBe(422);

    // 2) Generar cobro PIX válido por R$ 200,00 (20_000 centavos)
    const pixRes = await app.inject({
      method: 'POST',
      url: '/v1/collectors/collections/pix',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { amountBrlMinor: 20_000, idempotencyKey: 'idem-pix-200-brl' },
    });
    expect(pixRes.statusCode).toBe(200);
    const col = pixRes.json();
    expect(col.status).toBe('pending');
    expect(col.copyPaste).toContain('BR.GOV.BCB.PIX');
    expect(col.remainingSeconds).toBeGreaterThan(3500);
    // Privacidad: el recaudador nunca debe ver la tasa ni el monto en COP de la empresa
    expect(col.appliedRate).toBe(0);
    expect(col.copAmountMinor).toBe(0);

    // La empresa sí ve la tasa y el equivalente en COP del cobro
    const bizCol1Res = await app.inject({
      method: 'GET',
      url: '/v1/business/collections',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    const bizCol1 = (bizCol1Res.json().collections as Array<{ id: string; copAmountMinor: number; appliedRate: number }>).find((c) => c.id === col.id)!;
    expect(bizCol1.copAmountMinor).toBeGreaterThan(0);
    expect(bizCol1.appliedRate).toBeGreaterThan(0);

    // Idempotencia: misma clave devuelve exactamente el mismo cobro
    const pixDup = await app.inject({
      method: 'POST',
      url: '/v1/collectors/collections/pix',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: { amountBrlMinor: 20_000, idempotencyKey: 'idem-pix-200-brl' },
    });
    expect(pixDup.json().id).toBe(col.id);
    expect(pixDup.json().copAmountMinor).toBe(0);

    // 3) Confirmación de pago por webhook SUB_MEMBER_DEPOSIT → barre a empresa y acredita COP
    const depBody = JSON.stringify({
      event_id: 'evt-f2-dep-1',
      webhook_type: 'SUB_MEMBER_DEPOSIT',
      data: {
        sub_member_sn: subMemberSn,
        deposit_request_id: col.providerRequestId,
        deposit_sn: 'FBD_999111',
        end_to_end_id: 'E9999999920261216',
        amount: '200.00',
        state: 'ACCEPTED',
      },
    });
    const depSig = createHmac('sha256', 'foxbit-mock-webhook-secret').update(depBody).digest('hex');
    const depRes = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': depSig },
      payload: depBody,
    });
    expect(depRes.statusCode).toBe(200);
    expect(depRes.json()).toEqual({ ok: true, processed: 'SUB_MEMBER_DEPOSIT', collectionId: col.id });

    // Reintento del webhook NO duplica acreditación
    const depRetry = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/foxbit',
      headers: { 'content-type': 'application/json', 'x-fb-signature': depSig },
      payload: depBody,
    });
    expect(depRetry.json().duplicate).toBe(true);

    // Verificar saldo COP del bolsillo Recaudo LATAM acreditado exactamente 1 vez, bolsillo Mono = 0 y saldo del recaudador = 0
    const recaudoWallet = await container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
    expect(recaudoWallet.balanceMinor).toBe(BigInt(bizCol1.copAmountMinor));
    const monoWallet = await container.services.ledger.wallet(biz.user.id, 'COP');
    expect(monoWallet.balanceMinor).toBe(0n);
    const collectorWallet = await container.services.ledger.wallet(collectorId, 'COP');
    expect(collectorWallet.balanceMinor).toBe(0n);

    // Historial del recaudador muestra totales pagados en moneda local y nunca expone COP ni tasa
    const histRes = await app.inject({
      method: 'GET',
      url: '/v1/collectors/collections',
      headers: { authorization: `Bearer ${collectorToken}` },
    });
    expect(histRes.statusCode).toBe(200);
    expect(histRes.json().summary.todayPaidMinor).toBe(20_000);
    expect(histRes.json().collections[0].status).toBe('paid');
    expect(histRes.json().collections[0].copAmountMinor).toBe(0);
    expect(histRes.json().collections[0].appliedRate).toBe(0);

    // 4) Prueba de fallo en tramo (internal_sweep) → queda `pending_settlement` y se recupera con retry sin duplicar
    const pix2 = (
      await app.inject({
        method: 'POST',
        url: '/v1/collectors/collections/pix',
        headers: { authorization: `Bearer ${collectorToken}` },
        payload: { amountBrlMinor: 15_000, idempotencyKey: 'idem-pix-150-brl' },
      })
    ).json();

    const mockFoxbit = container.deps.foxbit as import('../src/adapters/foxbit/mock.js').MockFoxbitGateway;
    mockFoxbit.failNextInternalTransfer = true;
    mockFoxbit.simulateDepositPaid(pix2.providerRequestId, 'FBD_FAIL_1', 'E_FAIL_1');

    // Poll detecta pago pero falla barrido → pending_settlement con motivo visible
    const pollFail = await app.inject({
      method: 'GET',
      url: `/v1/collectors/collections/${pix2.id}`,
      headers: { authorization: `Bearer ${collectorToken}` },
    });
    expect(pollFail.statusCode).toBe(200);
    expect(pollFail.json().status).toBe('pending_settlement');
    expect(pollFail.json().failedLeg).toBe('internal_sweep');
    expect(pollFail.json().failureReason).toContain('temporary failure');

    // Empresa ve el cobro en pending_settlement y ejecuta retry → ahora queda paid y acredita COP
    const bizCols = await app.inject({
      method: 'GET',
      url: '/v1/business/collections?status=pending_settlement',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(bizCols.json().pendingSettlementCount).toBe(1);

    const retryRes = await app.inject({
      method: 'POST',
      url: `/v1/business/collections/${pix2.id}/retry`,
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json().status).toBe('paid');
    expect(retryRes.json().failedLeg).toBeNull();
    const bizCol2Cop = retryRes.json().copAmountMinor;
    expect(bizCol2Cop).toBeGreaterThan(0);

    const companyWalletAfter = await container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
    expect(companyWalletAfter.balanceMinor).toBe(BigInt(bizCol1.copAmountMinor) + BigInt(bizCol2Cop));
  });

  it('Fase 3: registro Empresa con campos completos devuelve AuthSession iOS (accountType=business) y companyCode en /business/me', async () => {
    const env = await makeEnv();
    const { app } = env;

    const signupRes = await app.inject({
      method: 'POST',
      url: '/v1/business/signup',
      payload: {
        legalName: 'Logística Suramericana SAS',
        nit: '901555666',
        representativeName: 'Carlos Mendoza',
        representativeDocType: 'CC',
        representativeDocNumber: '1020304050',
        address: 'Calle 100 # 15-20',
        city: 'Bogotá',
        email: 'carlos@logisticasur.co',
        phone: '+573151112233',
        password: 'EmpresaPassword123',
      },
    });
    expect(signupRes.statusCode).toBe(200);
    const { otpId } = signupRes.json();

    const verifyRes = await app.inject({
      method: 'POST',
      url: '/v1/business/signup/verify',
      payload: { otpId, code: '123456' },
    });
    expect(verifyRes.statusCode).toBe(200);
    const session = verifyRes.json();
    expect(session.accessToken).toBeTruthy();
    expect(session.deviceId).toBeTruthy();
    expect(session.user.accountType).toBe('business');

    const codeRes = await app.inject({
      method: 'GET',
      url: '/v1/business/company-code',
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    expect(codeRes.statusCode).toBe(200);
    const { companyCode } = codeRes.json();

    const meRes = await app.inject({
      method: 'GET',
      url: '/v1/business/me',
      headers: { authorization: `Bearer ${session.accessToken}` },
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().business.companyCode).toBe(companyCode);
    expect(meRes.json().business.city).toBe('Bogotá');
    expect(meRes.json().business.address).toBe('Calle 100 # 15-20');
  });

  it('Fase 4: exporta CSV de cobros y enruta dispersiones COP exclusivamente por CopDispersorProvider (nunca Mono)', async () => {
    // 1) Sin dispersor configurado → bloquea dispersión y nunca cae en Mono
    const envUnconfigured = await makeEnv();
    const biz1 = await createApprovedBusiness(envUnconfigured, { legalName: 'Sin Dispersor SAS', nit: '901000111' });
    const blockedDisp = await envUnconfigured.app.inject({
      method: 'POST',
      url: '/v1/business/dispersions',
      headers: { authorization: `Bearer ${biz1.accessToken}` },
      payload: {
        destinationAccount: '3001234567',
        destinationHolderName: 'Proveedor Colombia',
        amountCopMinor: 50_000,
      },
    });
    expect(blockedDisp.statusCode).toBe(424);

    const csvRes = await envUnconfigured.app.inject({
      method: 'GET',
      url: '/v1/business/collections/export.csv',
      headers: { authorization: `Bearer ${biz1.accessToken}` },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('id,fecha,recaudador,pais,moneda_origen,monto_origen,tasa_aplicada,monto_cop');

    // 2) Con un CopDispersorProvider configurado → debita COP idempotentemente sin tocar Mono
    const env = await makeEnv();
    const customDispersor = {
      providerId: 'foxbit' as const,
      configured: true,
      async disperseCop(input: { idempotencyKey: string; amountMinor: bigint }) {
        return {
          provider: 'foxbit' as const,
          providerReference: `DISP_${input.idempotencyKey}`,
          status: 'completed' as const,
        };
      },
    };
    (env.container.deps as { copDispersor: typeof customDispersor }).copDispersor = customDispersor;

    const biz = await createApprovedBusiness(env, { legalName: 'Exportadora Andina SAS', nit: '901222333' });
    await env.container.services.ledger.credit(`${biz.user.id}:recaudo`, 'COP', 1_000_000n, 'seed-cop-biz', 'fx_clearing');

    const dispRes = await env.app.inject({
      method: 'POST',
      url: '/v1/business/dispersions',
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: {
        destinationAccount: '00123456789',
        destinationHolderName: 'Proveedor Nacional SAS',
        amountCopMinor: 250_000,
        reference: 'Pago factura 991',
        idempotencyKey: 'idem-biz-disp-001',
      },
    });
    expect(dispRes.statusCode).toBe(200);
    expect(dispRes.json().status).toBe('completed');

    // Reintento con la misma idempotencyKey NO debita dos veces
    const dispDup = await env.app.inject({
      method: 'POST',
      url: '/v1/business/dispersions',
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: {
        destinationAccount: '00123456789',
        destinationHolderName: 'Proveedor Nacional SAS',
        amountCopMinor: 250_000,
        reference: 'Pago factura 991',
        idempotencyKey: 'idem-biz-disp-001',
      },
    });
    expect(dispDup.json().id).toBe(dispRes.json().id);

    const wallet = await env.container.services.ledger.wallet(`${biz.user.id}:recaudo`, 'COP');
    expect(wallet.availableMinor).toBe(750_000n);
    const monoWallet = await env.container.services.ledger.wallet(biz.user.id, 'COP');
    expect(monoWallet.availableMinor).toBe(0n);

    const listRes = await env.app.inject({
      method: 'GET',
      url: '/v1/business/dispersions',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().dispersorConfigured).toBe(true);
    expect(listRes.json().items.length).toBe(1);
  });

  it('Onboarding PF/PJ por correo + Sumsub KYB/KYC + Cuestionario de Origen de Fondos enviado a Foxbit por API', async () => {
    const env = await makeEnv();
    const { app } = env;

    // 1) Recaudador PJ (Empresa en Brasil con CNPJ 14 dígitos) registrado solo con correo Gmail + contraseña (sin celular obligatorio)
    const regPj = await app.inject({
      method: 'POST',
      url: '/v1/collectors/register',
      payload: {
        email: 'recuado.pj@gmail.com',
        firstName: 'Lucas',
        lastName: 'Ferreira',
        password: 'Password123',
        country: 'BR',
        language: 'pt',
        entityType: 'company',
        companyLegalName: 'Ferreira Pagamentos LTDA',
        companyTradeName: 'Ferreira Pay',
        taxIdNumber: '12345678000195',
        birthDate: '2021-03-10',
        address: {
          zipCode: '01310-100',
          street: 'Av. Paulista',
          number: '1000',
          neighborhood: 'Bela Vista',
          city: 'São Paulo',
          state: 'SP',
          country: 'BR',
        },
      },
    });
    expect(regPj.statusCode).toBe(200);
    const pjSession = regPj.json();
    expect(pjSession.collector.entityType).toBe('company');
    expect(pjSession.collector.companyLegalName).toBe('Ferreira Pagamentos LTDA');
    expect(pjSession.collector.foxbitSubMemberSn).toBeTruthy();

    // 2) Login por correo Gmail + contraseña
    const loginPj = await app.inject({
      method: 'POST',
      url: '/v1/collectors/login',
      payload: { identifier: 'recuado.pj@gmail.com', password: 'Password123' },
    });
    expect(loginPj.statusCode).toBe(200);
    const collectorToken = loginPj.json().accessToken as string;

    // 3) Token Sumsub para recaudador (KYB para PJ)
    const sumsubRes = await app.inject({
      method: 'GET',
      url: '/v1/collectors/kyc/sumsub-token',
      headers: { authorization: `Bearer ${collectorToken}` },
    });
    expect(sumsubRes.statusCode).toBe(200);
    expect(sumsubRes.json().token).toBeTruthy();
    expect(sumsubRes.json().applicantId).toBeTruthy();

    // 4) Cuestionario de Origen de Fondos PJ (con beneficiario final >= 25% y confirmación de misma titularidad) → reenviado por API a Foxbit
    const qRes = await app.inject({
      method: 'POST',
      url: '/v1/collectors/questionnaire',
      headers: { authorization: `Bearer ${collectorToken}` },
      payload: {
        occupationOrActivity: 'Serviços de arrecadação comercial',
        monthlyIncomeOrRevenueRange: 'R$ 80.000',
        sourceOfFunds: 'Faturamento empresarial de vendas locais',
        operationsDescription: 'Arrecadação de pagamentos comerciais via PIX',
        isPep: false,
        isUsPerson: false,
        sameTitularConfirmed: true,
        beneficialOwners: [
          {
            fullName: 'Lucas Ferreira',
            taxIdNumber: '12345678901',
            birthDate: '1988-05-12',
            ownershipPercent: 100,
            role: 'Sócio Administrador',
            isPep: false,
            isUsPerson: false,
          },
        ],
      },
    });
    expect(qRes.statusCode).toBe(200);
    expect(qRes.json().questionnaireCompleted).toBe(true);
    expect(qRes.json().foxbitSyncedAt).toBeTruthy();

    // 5) Empresa Colombiana: token Sumsub KYB + cuestionario de origen de fondos
    const biz = await createApprovedBusiness(env, { legalName: 'Comercializadora Bogotá SAS', nit: '901777888' });
    const bizSumsub = await app.inject({
      method: 'GET',
      url: '/v1/business/kyc/sumsub-token',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(bizSumsub.statusCode).toBe(200);
    expect(bizSumsub.json().token).toBeTruthy();

    const bizQ = await app.inject({
      method: 'POST',
      url: '/v1/business/questionnaire',
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: {
        occupationOrActivity: 'Comercio exterior y recaudo LATAM',
        monthlyIncomeOrRevenueRange: 'COP 150.000.000',
        sourceOfFunds: 'Ventas de servicios digitales en LATAM',
        operationsDescription: 'Recepción de recaudos convertidos a COP',
        isPep: false,
        isUsPerson: false,
        sameTitularConfirmed: true,
      },
    });
    expect(bizQ.statusCode).toBe(200);
    expect(bizQ.json().ok).toBe(true);
    expect(bizQ.json().submittedAt).toBeTruthy();

    // 6) Beneficiarios inscritos de Empresa (inscribir, listar y eliminar)
    const createBen = await app.inject({
      method: 'POST',
      url: '/v1/business/beneficiaries',
      headers: { authorization: `Bearer ${biz.accessToken}` },
      payload: {
        holderName: 'Proveedor Colombia SAS',
        documentType: 'NIT',
        documentNumber: '900111222',
        destinationType: 'breb',
        bankName: 'Bre-B Colombia',
        accountType: 'breb_key',
        accountNumberOrKey: '@proveedorcol',
        alias: 'Proveedor principal',
      },
    });
    expect(createBen.statusCode).toBe(200);
    const benId = createBen.json().id as string;

    const listBen = await app.inject({
      method: 'GET',
      url: '/v1/business/beneficiaries',
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(listBen.statusCode).toBe(200);
    expect(listBen.json().items.length).toBe(1);

    const delBen = await app.inject({
      method: 'DELETE',
      url: `/v1/business/beneficiaries/${benId}`,
      headers: { authorization: `Bearer ${biz.accessToken}` },
    });
    expect(delBen.statusCode).toBe(200);
    expect(delBen.json().ok).toBe(true);
  });
});
