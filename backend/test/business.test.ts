import { afterEach, describe, expect, it } from 'vitest';
import { MockMonoGateway } from '../src/adapters/mono/mock.js';
import { normalizeBusinessKeySuffix } from '../src/services/business.js';
import { adminCall, adminLogin } from './admin-helpers.js';
import { makeEnv, type TestEnv } from './helpers.js';

let env: TestEnv;
afterEach(async () => env?.close());

async function json(method: 'GET' | 'POST', url: string, body?: unknown, token?: string) {
  const res = await env.app.inject({
    method,
    url,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

const signup = {
  legalName: 'Panadería La Esquina SAS',
  nit: '901.234.567-1',
  representativeName: 'María Gómez',
  email: 'maria@laesquina.co',
  phone: '3001234567',
  password: 'Clave12345',
};

async function signupAndVerify() {
  const s = await json('POST', '/v1/business/signup', signup);
  expect(s.status).toBe(200);
  const v = await json('POST', '/v1/business/signup/verify', { otpId: s.body.otpId, code: '123456' });
  expect(v.status).toBe(200);
  return v.body.accessToken as string;
}

describe('normalizeBusinessKeySuffix', () => {
  it('normaliza nombre, documento y número', () => {
    expect(normalizeBusinessKeySuffix('name', 'Panadería Ñoña')).toBe('PANADERIANON');
    expect(normalizeBusinessKeySuffix('document', '901.234.567-1')).toBe('9012345671');
    expect(normalizeBusinessKeySuffix('number', '+57 300 123 4567')).toBe('3001234567');
    expect(() => normalizeBusinessKeySuffix('document', '12')).toThrow();
    expect(() => normalizeBusinessKeySuffix('name', '!')).toThrow();
  });
});

describe('Neo Empresas', () => {
  it('registro → revisión admin → llave Mono → pago acreditado una sola vez', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const mono = env.container.deps.mono as MockMonoGateway;
    expect(mono).toBeInstanceOf(MockMonoGateway);

    const token = await signupAndVerify();
    const me = await json('GET', '/v1/business/me', undefined, token);
    expect(me.status).toBe(200);
    expect(me.body.business.status).toBe('pending_review');
    expect(me.body.business.nit).toBe('9012345671');
    expect(me.body.key).toBeNull();

    // Sin aprobación no puede crear llave.
    const early = await json('POST', '/v1/business/key', { kind: 'name', value: 'La Esquina' }, token);
    expect(early.status).toBeGreaterThanOrEqual(400);
    expect(early.body.error?.code ?? early.body.code).toBe('KYC_PENDING');

    // Login con contraseña + código.
    const l = await json('POST', '/v1/business/login', { email: signup.email, password: signup.password });
    expect(l.status).toBe(200);
    const lv = await json('POST', '/v1/business/login/verify', { otpId: l.body.otpId, code: '123456' });
    expect(lv.status).toBe(200);
    const bad = await json('POST', '/v1/business/login', { email: signup.email, password: 'otra-clave1' });
    expect(bad.status).toBe(401);

    // Admin aprueba.
    const admin = await adminLogin(env, 'owner');
    const list = await adminCall(env, admin.token, 'GET', '/v1/admin/businesses?status=pending_review');
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBe(1);
    const id = list.body.items[0].id as string;
    const rev = await adminCall(env, admin.token, 'POST', `/v1/admin/businesses/${id}/review`, { decision: 'approved', reason: 'RUT y cámara OK' });
    expect(rev.status).toBe(200);
    expect(rev.body.status).toBe('approved');

    // Crea llave.
    const key = await json('POST', '/v1/business/key', { kind: 'name', value: 'La Esquina' }, token);
    expect(key.status).toBe(200);
    expect(key.body.status).toBe('active');
    expect(key.body.key).toMatch(/^@XT[A-Z0-9]{8}LAESQUINA$/);
    const dup = await json('POST', '/v1/business/key', { kind: 'number', value: '3001234567' }, token);
    expect(dup.status).toBeGreaterThanOrEqual(400);

    // Pago entrante → webhook → acreditado.
    mono.simulateCollectionPayment(key.body.collectionId, 2_500_000n, 'Juan Pérez');
    await env.container.services.business.handleCollectionWebhook({ eventName: 'collection.attempt_successful', collectionId: key.body.collectionId });
    // Repetir webhook y conciliación no duplica.
    await env.container.services.business.handleCollectionWebhook({ eventName: 'collection.paid', collectionId: key.body.collectionId });
    await env.container.services.business.reconcileAll();

    const after = await json('GET', '/v1/business/me', undefined, token);
    expect(after.body.balance.availableMinor).toBe('2500000');
    const pays = await json('GET', '/v1/business/payments', undefined, token);
    expect(pays.status).toBe(200);
    expect(pays.body.items).toHaveLength(1);
    expect(pays.body.items[0].amountMinor).toBe('2500000');
  });

  it('la sesión web no puede usar endpoints firmados ni registrarse dos veces', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const token = await signupAndVerify();
    const signed = await json('POST', '/v1/breb/key', { type: 'phone' }, token);
    expect([401, 403]).toContain(signed.status);
    const again = await json('POST', '/v1/business/signup', signup);
    expect(again.status).toBe(409);
  });

  it('el admin puede crear una empresa ya aprobada y el cliente entra directo a crear su llave', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const admin = await adminLogin(env, 'owner');
    const created = await adminCall(env, admin.token, 'POST', '/v1/admin/businesses', {
      legalName: 'Importadora Norte SAS',
      nit: '901.555.666-2',
      representativeName: 'Carlos Pérez',
      email: 'carlos@norte.co',
      phone: '3112223344',
      password: 'ClaveSegura2026',
    });
    expect(created.status).toBe(200);
    expect(created.body.status).toBe('approved');

    const l = await json('POST', '/v1/business/login', { email: 'carlos@norte.co', password: 'ClaveSegura2026' });
    expect(l.status).toBe(200);
    const lv = await json('POST', '/v1/business/login/verify', { otpId: l.body.otpId, code: '123456' });
    expect(lv.status).toBe(200);

    const key = await json('POST', '/v1/business/key', { kind: 'name', value: 'Norte' }, lv.body.accessToken);
    expect(key.status).toBe(200);
    expect(key.body.key).toMatch(/^@XT[A-Z0-9]{8}NORTE$/);
  });

  it('invitación única → OTP correo/cel + doc frente/reverso → aprobación, switches y suspensión', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const admin = await adminLogin(env, 'owner');

    const invRes = await adminCall(env, admin.token, 'POST', '/v1/admin/business-invites', {
      hintCompanyName: 'Comercializadora Andina SAS',
      hintEmail: 'gerencia@andina.co',
      note: 'Solicitud por correo',
    });
    expect(invRes.status).toBe(200);
    const token = invRes.body.token as string;
    expect(invRes.body.url).toContain('/registro/?token=');

    const info = await json('GET', `/v1/business/invites/${token}`);
    expect(info.status).toBe(200);
    expect(info.body.hintCompanyName).toBe('Comercializadora Andina SAS');

    // Verificar correo y celular
    const eOtp = await json('POST', `/v1/business/invites/${token}/email-otp`, { email: 'gerencia@andina.co' });
    expect(eOtp.status).toBe(200);
    const eVer = await json('POST', `/v1/business/invites/${token}/email-otp/verify`, {
      otpId: eOtp.body.otpId,
      email: 'gerencia@andina.co',
      code: '123456',
    });
    expect(eVer.status).toBe(200);

    const pOtp = await json('POST', `/v1/business/invites/${token}/phone-otp`, { phone: '3123456789' });
    expect(pOtp.status).toBe(200);
    const pVer = await json('POST', `/v1/business/invites/${token}/phone-otp/verify`, {
      otpId: pOtp.body.otpId,
      phone: '3123456789',
      code: '123456',
    });
    expect(pVer.status).toBe(200);

    const fakeJpg = `data:image/jpeg;base64,${Buffer.alloc(256, 0xff).toString('base64')}`;
    const done = await json('POST', `/v1/business/invites/${token}/complete`, {
      legalName: 'Comercializadora Andina SAS',
      nit: '901.888.777-3',
      address: 'Calle 93 # 14-20 Of 401',
      city: 'Bogotá',
      representativeName: 'Laura Martínez',
      representativeDocType: 'CC',
      representativeDocNumber: '1020304050',
      email: 'gerencia@andina.co',
      emailOtpId: eOtp.body.otpId,
      phone: '3123456789',
      phoneOtpId: pOtp.body.otpId,
      password: 'Andina2026!',
      idFrontDataUrl: fakeJpg,
      idBackDataUrl: fakeJpg,
    });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('pending_review');
    expect(done.body.documents).toEqual({ hasFront: true, hasBack: true });
    const bizId = done.body.id as string;

    // El link ya no se puede volver a usar
    const reused = await json('GET', `/v1/business/invites/${token}`);
    expect(reused.status).toBe(404);

    // No aparece en Clientes de Personas
    const personas = await adminCall(env, admin.token, 'GET', '/v1/admin/customers');
    expect(personas.status).toBe(200);
    expect(personas.body.items.find((c: { id: string }) => c.id === bizId)).toBeUndefined();

    // Admin puede ver detalle y descargar ambos lados del documento
    const det = await adminCall(env, admin.token, 'GET', `/v1/admin/businesses/${bizId}`);
    expect(det.status).toBe(200);
    expect(det.body.address).toBe('Calle 93 # 14-20 Of 401');
    const docFront = await env.app.inject({
      method: 'GET',
      url: `/v1/admin/businesses/${bizId}/documents/front`,
      headers: { authorization: `Bearer ${admin.token}` },
    });
    expect(docFront.statusCode).toBe(200);
    expect(docFront.headers['content-type']).toContain('image/jpeg');

    // Aprobar, apagar receiveBreb → bloquea llave; encender → permite; suspender → bloquea login
    const appRes = await adminCall(env, admin.token, 'POST', `/v1/admin/businesses/${bizId}/review`, {
      decision: 'approved',
      reason: 'Documentos conformes',
    });
    expect(appRes.status).toBe(200);

    const featOff = await adminCall(env, admin.token, 'PATCH', `/v1/admin/businesses/${bizId}/features`, {
      receiveBreb: false,
      sendBreb: true,
      reason: 'Ajuste permisos',
    });
    expect(featOff.status).toBe(200);
    expect(featOff.body.features).toEqual({ receiveBreb: false, sendBreb: true, issueCards: true, apiAccess: true });

    const l1 = await json('POST', '/v1/business/login', { email: 'gerencia@andina.co', password: 'Andina2026!' });
    const lv1 = await json('POST', '/v1/business/login/verify', { otpId: l1.body.otpId, code: '123456' });
    const blockedKey = await json('POST', '/v1/business/key', { kind: 'name', value: 'Andina' }, lv1.body.accessToken);
    expect(blockedKey.status).toBe(403);

    await adminCall(env, admin.token, 'PATCH', `/v1/admin/businesses/${bizId}/status`, {
      status: 'suspended',
      reason: 'Revisión preventiva',
    });
    const l2 = await json('POST', '/v1/business/login', { email: 'gerencia@andina.co', password: 'Andina2026!' });
    expect(l2.status).toBe(403);
  });

  it('Fase 2: múltiples QRs Bre-B y envíos de dinero por Bre-B con OTP', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const mono = env.container.deps.mono as MockMonoGateway;
    const admin = await adminLogin(env, 'owner');

    const created = await adminCall(env, admin.token, 'POST', '/v1/admin/businesses', {
      legalName: 'Logística Sur SAS',
      nit: '901.777.888-9',
      representativeName: 'Ana Torres',
      email: 'ana@logsur.co',
      phone: '3159998877',
      password: 'Logistica2026!',
    });
    expect(created.status).toBe(200);
    const bizId = created.body.id as string;

    // Habilitar sendBreb
    await adminCall(env, admin.token, 'PATCH', `/v1/admin/businesses/${bizId}/features`, {
      sendBreb: true,
      reason: 'Habilitar dispersiones Bre-B',
    });

    const l = await json('POST', '/v1/business/login', { email: 'ana@logsur.co', password: 'Logistica2026!' });
    const lv = await json('POST', '/v1/business/login/verify', { otpId: l.body.otpId, code: '123456' });
    const token = lv.body.accessToken as string;

    // Crear llave y luego 2 QRs (uno reutilizable y uno de cobro único)
    const key = await json('POST', '/v1/business/key', { kind: 'name', value: 'LogSur' }, token);
    expect(key.status).toBe(200);

    const qr1 = await json('POST', '/v1/business/qrs', { usageMode: 'multiple_use', label: 'Caja Principal' }, token);
    expect(qr1.status).toBe(200);
    expect(qr1.body.imageDataUrl).toContain('data:image/png;base64,');

    const qr2 = await json(
      'POST',
      '/v1/business/qrs',
      { usageMode: 'single_use', amountMinor: 5_000_000, label: 'Factura 104' },
      token,
    );
    expect(qr2.status).toBe(200);
    expect(qr2.body.amountMinor).toBe('5000000');

    const qrs = await json('GET', '/v1/business/qrs', undefined, token);
    expect(qrs.status).toBe(200);
    // 1 QR multiple_use auto-creado al activar la llave primaria + 2 QRs creados manualmente
    expect(qrs.body.items).toHaveLength(3);

    // Recibir pago de $100.000 COP y enviar $30.000 COP por Bre-B
    mono.simulateCollectionPayment(key.body.collectionId, 10_000_000n, 'Cliente Mayorista');
    await env.container.services.business.handleCollectionWebhook({
      eventName: 'collection.attempt_successful',
      collectionId: key.body.collectionId,
    });

    const resolved = await json('POST', '/v1/business/transfers/resolve', { value: '@panaderialapaz' }, token);
    expect(resolved.status).toBe(200);
    expect(resolved.body.holderName).toBe('Panadería La Paz SAS');

    const otp = await json('POST', '/v1/business/transfers/otp', {}, token);
    expect(otp.status).toBe(200);

    const sent = await json(
      'POST',
      '/v1/business/transfers/send',
      {
        targetKey: resolved.body.key,
        targetId: resolved.body.targetId,
        holderName: resolved.body.holderName,
        amountMinor: 3_000_000,
        description: 'Pago proveedor',
        otpId: otp.body.otpId,
        code: '123456',
      },
      token,
    );
    expect(sent.status).toBe(200);
    expect(sent.body.direction).toBe('out');

    const me = await json('GET', '/v1/business/me', undefined, token);
    expect(me.body.balance.availableMinor).toBe('7000000');
  });

  it('Fase 3: emitir tarjeta para cliente con saldo asignado, recargar y cancelar devolviendo saldo', async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    const mono = env.container.deps.mono as MockMonoGateway;
    const admin = await adminLogin(env, 'owner');

    const created = await adminCall(env, admin.token, 'POST', '/v1/admin/businesses', {
      legalName: 'Agencia Viajes Sol SAS',
      nit: '901.333.444-5',
      representativeName: 'Pedro Gómez',
      email: 'pedro@viajessol.co',
      phone: '3181112233',
      password: 'Viajes2026!',
    });
    const bizId = created.body.id as string;
    await adminCall(env, admin.token, 'PATCH', `/v1/admin/businesses/${bizId}/features`, {
      issueCards: true,
      reason: 'Habilitar tarjetas para clientes',
    });

    const l = await json('POST', '/v1/business/login', { email: 'pedro@viajessol.co', password: 'Viajes2026!' });
    const lv = await json('POST', '/v1/business/login/verify', { otpId: l.body.otpId, code: '123456' });
    const token = lv.body.accessToken as string;

    const key = await json('POST', '/v1/business/key', { kind: 'name', value: 'ViajesSol' }, token);
    mono.simulateCollectionPayment(key.body.collectionId, 20_000_000n, 'Fondeo');
    await env.container.services.business.handleCollectionWebhook({
      eventName: 'collection.attempt_successful',
      collectionId: key.body.collectionId,
    });

    // Emitir tarjeta para cliente con $50.000 COP (5_000_000 minor)
    const card = await json('POST', '/v1/business/cards', { recipientName: 'Sofía Cliente', amountMinor: 5_000_000 }, token);
    expect(card.status).toBe(200);
    expect(card.body.allocatedMinor).toBe('5000000');
    expect(card.body.recipientName).toBe('Sofía Cliente');

    const afterIssue = await json('GET', '/v1/business/me', undefined, token);
    expect(afterIssue.body.balance.availableMinor).toBe('15000000');

    // Recargar $20.000 COP más
    const funded = await json('POST', `/v1/business/cards/${card.body.id}/fund`, { amountMinor: 2_000_000 }, token);
    expect(funded.status).toBe(200);
    expect(funded.body.allocatedMinor).toBe('7000000');

    // Cancelar tarjeta → devuelve los $70.000 COP a la cuenta empresa
    const canceled = await json('POST', `/v1/business/cards/${card.body.id}/state`, { state: 'canceled' }, token);
    expect(canceled.status).toBe(200);
    expect(canceled.body.allocatedMinor).toBe('0');

    const afterCancel = await json('GET', '/v1/business/me', undefined, token);
    expect(afterCancel.body.balance.availableMinor).toBe('20000000');
  });
});
