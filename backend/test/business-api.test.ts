import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { User } from '../src/domain/types.js';
import { newId } from '../src/lib/clock.js';
import {
  assertSafeWebhookUrl,
  CURRENT_API_TERMS_VERSION,
  ipMatchesAllowedList,
  validateAllowedIps,
} from '../src/services/business-api.js';
import { makeEnv, type TestEnv } from './helpers.js';

describe('API Bre-B de Neo Empresas (legal, OAuth2, seguridad y operaciones Bre-B)', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
  });

  afterEach(async () => {
    await env.close();
  });

  async function createApprovedBusiness(opts: { balanceMinor?: bigint; apiAccess?: boolean; status?: 'approved' | 'pending_review' } = {}) {
    const now = env.container.deps.clock.now();
    const user: User = {
      id: newId('usr', now),
      phone: `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
      email: `api-biz-${Math.floor(Math.random() * 100000)}@empresa.co`,
      firstName: 'Carlos',
      lastName: 'Mendoza',
      country: 'CO',
      accountType: 'business',
      kycStatus: 'approved',
      tier: 'full',
      phoneVerifiedAt: now,
      emailVerifiedAt: now,
      business: {
        legalName: 'Comercializadora Andina SAS',
        nit: '901555444',
        representativeName: 'Carlos Mendoza',
        representativeDocType: 'CC',
        representativeDocNumber: '1020304050',
        city: 'Bogotá',
        status: opts.status ?? 'approved',
        features: {
          receiveBreb: true,
          sendBreb: true,
          issueCards: true,
          apiAccess: opts.apiAccess ?? true,
        },
      },
      createdAt: now,
      updatedAt: now,
    };
    await env.container.deps.repos.users.create(user);
    if ((opts.balanceMinor ?? 50_000_000n) > 0n) {
      await env.container.services.ledger.credit(user.id, 'COP', opts.balanceMinor ?? 50_000_000n, `seed-${user.id}`, 'fx_clearing');
    }
    const session = await env.container.services.auth.issueWebSession(user);
    return {
      user,
      token: session.accessToken,
      authHeaders: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' },
    };
  }

  const validQuestionnaire = {
    signerName: 'Carlos Mendoza',
    signerRole: 'Representante Legal',
    signerDocType: 'CC' as const,
    signerDocNumber: '1020304050',
    hasLegalAuthority: true,
    useCases: ['collections_qr', 'dispersions_payouts', 'erp_reconciliation'] as const,
    secretStorageConfirmed: true,
    estimatedMonthlyVolumeCop: '50m_250m' as const,
    securityEmail: 'seguridad@andina.co',
  };

  const allDeclarations = {
    acceptedTerms: true,
    acceptedCredentialCustody: true,
    acceptedBrebRules: true,
    acceptedComplianceSagrilaft: true,
    acceptedDataProcessing: true,
  };

  async function signLegalAgreement(authHeaders: Record<string, string>) {
    const prev = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/preview',
      headers: authHeaders,
      payload: JSON.stringify(validQuestionnaire),
    });
    expect(prev.statusCode).toBe(200);
    const { documentSha256 } = prev.json();

    const otp = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/otp',
      headers: authHeaders,
      payload: '{}',
    });
    expect(otp.statusCode).toBe(200);

    const acc = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/accept',
      headers: authHeaders,
      payload: JSON.stringify({
        questionnaire: validQuestionnaire,
        declarations: allDeclarations,
        documentSha256,
        otpId: otp.json().otpId,
        code: '123456',
      }),
    });
    expect(acc.statusCode).toBe(200);
    return acc.json();
  }

  async function createApiCredential(
    authHeaders: Record<string, string>,
    input: {
      name?: string;
      scopes?: ('breb:read' | 'breb:generate' | 'breb:disperse')[];
      allowedIps?: string[];
      maxDisbursementMinor?: number;
      dailyDisbursementLimitMinor?: number;
      webhookUrl?: string | null;
    } = {},
  ) {
    const otp = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/clients/otp',
      headers: authHeaders,
      payload: '{}',
    });
    expect(otp.statusCode).toBe(200);

    const res = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/clients',
      headers: authHeaders,
      payload: JSON.stringify({
        name: input.name ?? 'Backend Producción',
        scopes: input.scopes ?? ['breb:read', 'breb:generate', 'breb:disperse'],
        allowedIps: input.allowedIps ?? [],
        maxDisbursementMinor: input.maxDisbursementMinor,
        dailyDisbursementLimitMinor: input.dailyDisbursementLimitMinor,
        webhookUrl: input.webhookUrl ?? null,
        otpId: otp.json().otpId,
        code: '123456',
      }),
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      client: { id: string; clientId: string; secretPrefix: string; status: string; scopes: string[] };
      clientSecret: string;
      webhookSecret: string | null;
    };
  }

  async function issueOAuthToken(clientId: string, clientSecret: string, scope?: string, viaBasic = false) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    let payload: Record<string, unknown> = { grant_type: 'client_credentials' };
    if (viaBasic) {
      headers.authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
      if (scope) payload.scope = scope;
    } else {
      payload = { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, ...(scope ? { scope } : {}) };
    }
    return env.app.inject({
      method: 'POST',
      url: '/v1/external/oauth/token',
      headers,
      payload: JSON.stringify(payload),
    });
  }

  it('valida lista blanca de IPs (exactas y CIDR IPv4) y bloquea webhooks inseguros (SSRF / HTTP)', () => {
    const ips = validateAllowedIps(['200.10.20.30', '198.51.100.0/24', '2001:db8::1']);
    expect(ips).toEqual(['200.10.20.30', '198.51.100.0/24', '2001:db8::1']);
    expect(ipMatchesAllowedList('200.10.20.30', ips)).toBe(true);
    expect(ipMatchesAllowedList('::ffff:198.51.100.42', ips)).toBe(true);
    expect(ipMatchesAllowedList('198.51.101.1', ips)).toBe(false);
    expect(() => validateAllowedIps(['not-an-ip'])).toThrow();
    expect(() => validateAllowedIps(['10.0.0.0/4'])).toThrow();

    expect(assertSafeWebhookUrl('https://webhooks.andina.co/neo/breb')).toBe('https://webhooks.andina.co/neo/breb');
    expect(() => assertSafeWebhookUrl('http://webhooks.andina.co/neo')).toThrow();
    expect(() => assertSafeWebhookUrl('https://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => assertSafeWebhookUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://10.0.0.5/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://localhost/hook')).toThrow();
    expect(() => assertSafeWebhookUrl('https://user:pass@webhooks.andina.co/hook')).toThrow();
  });

  it('exige aceptar cuestionario, contrato íntegro SHA-256 y OTP antes de poder crear credenciales API', async () => {
    const biz = await createApprovedBusiness();

    // Sin firmar contrato, no puede solicitar OTP de credenciales ni crearlas.
    const blockedOtp = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/clients/otp',
      headers: biz.authHeaders,
      payload: '{}',
    });
    expect(blockedOtp.statusCode).toBe(403);

    // Rechaza si el firmante declara que NO tiene facultades legales.
    const badQ = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/preview',
      headers: biz.authHeaders,
      payload: JSON.stringify({ ...validQuestionnaire, hasLegalAuthority: false }),
    });
    expect(badQ.statusCode).toBe(400);

    // Rechaza si el hash SHA-256 no coincide con el contrato generado por el servidor.
    const otp1 = await env.app.inject({ method: 'POST', url: '/v1/business/api/agreement/otp', headers: biz.authHeaders, payload: '{}' });
    const badHash = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/accept',
      headers: biz.authHeaders,
      payload: JSON.stringify({
        questionnaire: validQuestionnaire,
        declarations: allDeclarations,
        documentSha256: '0'.repeat(64),
        otpId: otp1.json().otpId,
        code: '123456',
      }),
    });
    expect(badHash.statusCode).toBe(409);

    // Rechaza si falta alguna casilla legal obligatoria.
    const prev = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/preview',
      headers: biz.authHeaders,
      payload: JSON.stringify(validQuestionnaire),
    });
    const missingCheckbox = await env.app.inject({
      method: 'POST',
      url: '/v1/business/api/agreement/accept',
      headers: biz.authHeaders,
      payload: JSON.stringify({
        questionnaire: validQuestionnaire,
        declarations: { ...allDeclarations, acceptedCredentialCustody: false },
        documentSha256: prev.json().documentSha256,
        otpId: otp1.json().otpId,
        code: '123456',
      }),
    });
    expect(missingCheckbox.statusCode).toBe(400);

    // Firma válida: guarda certificado verificable con integridad SHA-256 y texto legal colombiano.
    const signed = await signLegalAgreement(biz.authHeaders);
    expect(signed.certificateNumber).toMatch(/^API-LEGAL-\d{4}-\d{6}$/);
    expect(signed.termsVersion).toBe(CURRENT_API_TERMS_VERSION);
    expect(signed.integrityVerified).toBe(true);
    expect(signed.documentMarkdown).toContain('DSP-465');
    expect(signed.documentMarkdown).toContain('Ley 527 de 1999');
    expect(signed.documentMarkdown).toContain('Ley Estatutaria 1581 de 2012');
    expect(signed.printableHtml).toContain('CERTIFICADO PROBATORIO DE FIRMA ELECTRÓNICA');

    // Puede consultar el certificado guardado después.
    const cert = await env.app.inject({ method: 'GET', url: '/v1/business/api/agreement/certificate', headers: biz.authHeaders });
    expect(cert.statusCode).toBe(200);
    expect(cert.json().integrityVerified).toBe(true);
    expect(cert.json().certificateNumber).toBe(signed.certificateNumber);
  });

  it('flujo completo OAuth2 + generar QR/cobros + consultar + dispersar con idempotencia, límites y aislamiento JWT', async () => {
    const biz = await createApprovedBusiness({ balanceMinor: 25_000_000n }); // $250.000 COP
    await signLegalAgreement(biz.authHeaders);

    const created = await createApiCredential(biz.authHeaders, {
      name: 'ERP Bre-B',
      scopes: ['breb:read', 'breb:generate', 'breb:disperse'],
      maxDisbursementMinor: 10_000_000, // $100.000 COP por operación
      dailyDisbursementLimitMinor: 15_000_000, // $150.000 COP diarios
      webhookUrl: 'https://api.andina.co/webhooks/neo',
    });

    expect(created.client.clientId).toMatch(/^neo_(live|test)_[0-9a-f]{24}$/);
    expect(created.clientSecret).toMatch(/^neo_sec_[0-9a-f]{64}$/);
    expect(created.webhookSecret).toMatch(/^whsec_[0-9a-f]{48}$/);

    // El clientSecret NUNCA se guarda en texto plano en el repositorio ni se devuelve en /status.
    const stored = await env.container.deps.repos.businessApiClients.byClientId(created.client.clientId);
    expect(stored?.secretHash.startsWith('scrypt$')).toBe(true);
    expect(stored?.secretHash).not.toContain(created.clientSecret);
    const statusRes = await env.app.inject({ method: 'GET', url: '/v1/business/api/status', headers: biz.authHeaders });
    expect(statusRes.statusCode).toBe(200);
    expect(JSON.stringify(statusRes.json())).not.toContain(created.clientSecret);

    // 1) Obtener access token vía HTTP Basic Auth.
    const tokRes = await issueOAuthToken(created.client.clientId, created.clientSecret, undefined, true);
    expect(tokRes.statusCode).toBe(200);
    const apiToken = tokRes.json().access_token as string;
    expect(tokRes.json().token_type).toBe('Bearer');
    expect(tokRes.json().expires_in).toBe(900);

    // Aislamiento criptográfico: el JWT de API NO puede entrar a /v1/business/me, ni el JWT web a /v1/external/*.
    const cross1 = await env.app.inject({
      method: 'GET',
      url: '/v1/business/me',
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect(cross1.statusCode).toBe(401);
    const cross2 = await env.app.inject({
      method: 'GET',
      url: '/v1/external/breb/balance',
      headers: { authorization: `Bearer ${biz.token}` },
    });
    expect(cross2.statusCode).toBe(401);

    const apiHeaders = { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' };

    // 2) Consultar saldo.
    const bal = await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: apiHeaders });
    expect(bal.statusCode).toBe(200);
    expect(bal.json().balance.availableMinor).toBe('25000000');

    // 3) Generar llave principal + QR Bre-B + Cobro/cuenta independiente Bre-B.
    const pk = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/primary-key',
      headers: apiHeaders,
      payload: JSON.stringify({ kind: 'name', value: 'ANDINA' }),
    });
    expect(pk.statusCode).toBe(201);
    expect(pk.json().key).toBeTruthy();

    const qr = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/qrs',
      headers: { ...apiHeaders, 'idempotency-key': 'qr-order-2026-0001' },
      payload: JSON.stringify({ usageMode: 'single_use', amountMinor: 5_000_000, expirationSeconds: 1800, label: 'Factura 1001' }),
    });
    expect(qr.statusCode).toBe(201);
    expect(qr.json().imageDataUrl).toBeTruthy();

    const col = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/collections',
      headers: { ...apiHeaders, 'idempotency-key': 'col-order-2026-0001' },
      payload: JSON.stringify({
        usageMode: 'single_use',
        label: 'Pedido #450',
        amountMinor: 8_000_000,
        expirationSeconds: 3600,
        includeQr: true,
      }),
    });
    expect(col.statusCode).toBe(201);
    const colId = col.json().id as string;
    expect(col.json().key).toBeTruthy();
    expect(col.json().qr?.imageDataUrl).toBeTruthy();

    // Consultar cobro individual y lista.
    const colGet = await env.app.inject({ method: 'GET', url: `/v1/external/breb/collections/${colId}`, headers: apiHeaders });
    expect(colGet.statusCode).toBe(200);
    expect(colGet.json().id).toBe(colId);

    // 4) Consultar directorio Bre-B (resolve).
    const resolved = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/resolve',
      headers: apiHeaders,
      payload: JSON.stringify({ value: '3001234567' }),
    });
    expect(resolved.statusCode).toBe(200);
    expect(resolved.json().holderName).toBeTruthy();

    // 5) Dispersar por Bre-B: exige Idempotency-Key obligatorio.
    const noIdem = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: apiHeaders,
      payload: JSON.stringify({ targetKey: '3001234567', amountMinor: 5_000_000 }),
    });
    expect(noIdem.statusCode).toBe(400);

    // Excede tope por operación ($100.000 COP).
    const overMaxOp = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: { ...apiHeaders, 'idempotency-key': 'disp-over-max-op-1' },
      payload: JSON.stringify({ targetKey: '3001234567', amountMinor: 12_000_000 }),
    });
    expect(overMaxOp.statusCode).toBe(422);

    // Dispersión exitosa de $80.000 COP (auto-resuelve holderName y targetId).
    const disp1 = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: { ...apiHeaders, 'idempotency-key': 'disp-2026-0001' },
      payload: JSON.stringify({
        targetKey: '3001234567',
        amountMinor: 8_000_000,
        description: 'Pago proveedor #1',
        externalReference: 'ERP-PAY-001',
      }),
    });
    expect(disp1.statusCode).toBe(201);
    expect(disp1.json().status).toBe('completed');
    expect(disp1.json().externalReference).toBe('ERP-PAY-001');
    expect(disp1.json().idempotentReplay).toBe(false);
    const txnId = disp1.json().id as string;

    // Replay con la misma Idempotency-Key devuelve el mismo pago sin debitar dos veces.
    const disp1Replay = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: { ...apiHeaders, 'idempotency-key': 'disp-2026-0001' },
      payload: JSON.stringify({
        targetKey: '3001234567',
        amountMinor: 8_000_000,
        description: 'Pago proveedor #1',
        externalReference: 'ERP-PAY-001',
      }),
    });
    expect(disp1Replay.statusCode).toBe(200);
    expect(disp1Replay.json().id).toBe(txnId);
    expect(disp1Replay.json().idempotentReplay).toBe(true);

    // Misma Idempotency-Key con monto diferente → 409 IDEMPOTENCY_CONFLICT.
    const disp1Conflict = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: { ...apiHeaders, 'idempotency-key': 'disp-2026-0001' },
      payload: JSON.stringify({
        targetKey: '3001234567',
        amountMinor: 9_000_000,
        externalReference: 'ERP-PAY-001',
      }),
    });
    expect(disp1Conflict.statusCode).toBe(409);

    // Segunda dispersión de $80.000 COP supera el límite diario ($150.000 COP → $80k + $80k = $160k).
    const overDaily = await env.app.inject({
      method: 'POST',
      url: '/v1/external/breb/dispersions',
      headers: { ...apiHeaders, 'idempotency-key': 'disp-2026-0002' },
      payload: JSON.stringify({ targetKey: '3001234567', amountMinor: 8_000_000 }),
    });
    expect(overDaily.statusCode).toBe(422);

    // Consultar dispersión por externalReference y consultar movimientos.
    const lookupByExt = await env.app.inject({
      method: 'GET',
      url: '/v1/external/breb/dispersions/ERP-PAY-001',
      headers: apiHeaders,
    });
    expect(lookupByExt.statusCode).toBe(200);
    expect(lookupByExt.json().id).toBe(txnId);

    const movs = await env.app.inject({ method: 'GET', url: '/v1/external/breb/movements', headers: apiHeaders });
    expect(movs.statusCode).toBe(200);
    expect(movs.json().items.some((m: { id: string }) => m.id === txnId)).toBe(true);

    // Desactivar cobro Bre-B.
    const delCol = await env.app.inject({ method: 'DELETE', url: `/v1/external/breb/collections/${colId}`, headers: apiHeaders });
    expect(delCol.statusCode).toBe(200);
    expect(delCol.json().disabled).toBe(true);
  });

  it('aplica scopes estrictos, rotación/revocación instantánea, bloqueo por fuerza bruta y kill-switch', async () => {
    const biz = await createApprovedBusiness();
    await signLegalAgreement(biz.authHeaders);

    // Credencial solo lectura (`breb:read`).
    const readOnly = await createApiCredential(biz.authHeaders, {
      name: 'Solo Consulta',
      scopes: ['breb:read'],
    });
    const tokRes = await issueOAuthToken(readOnly.client.clientId, readOnly.clientSecret);
    expect(tokRes.statusCode).toBe(200);
    const roHeaders = { authorization: `Bearer ${tokRes.json().access_token}`, 'content-type': 'application/json' };

    // Puede consultar saldo, pero NO generar ni dispersar.
    expect((await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: roHeaders })).statusCode).toBe(200);
    expect(
      (
        await env.app.inject({
          method: 'POST',
          url: '/v1/external/breb/collections',
          headers: roHeaders,
          payload: JSON.stringify({ usageMode: 'single_use', label: 'No autorizado', amountMinor: 5_000_000 }),
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await env.app.inject({
          method: 'POST',
          url: '/v1/external/breb/dispersions',
          headers: { ...roHeaders, 'idempotency-key': 'ro-deny-123456' },
          payload: JSON.stringify({ targetKey: '3001234567', amountMinor: 1_000_000 }),
        })
      ).statusCode,
    ).toBe(403);

    // Escalar a breb:disperse en PATCH exige OTP.
    const escNoOtp = await env.app.inject({
      method: 'PATCH',
      url: `/v1/business/api/clients/${readOnly.client.id}`,
      headers: biz.authHeaders,
      payload: JSON.stringify({ scopes: ['breb:read', 'breb:disperse'] }),
    });
    expect(escNoOtp.statusCode).toBe(401);

    // Rotar secret invalida el JWT anterior de inmediato.
    const rotOtp = await env.app.inject({ method: 'POST', url: '/v1/business/api/clients/otp', headers: biz.authHeaders, payload: '{}' });
    const rot = await env.app.inject({
      method: 'POST',
      url: `/v1/business/api/clients/${readOnly.client.id}/rotate`,
      headers: biz.authHeaders,
      payload: JSON.stringify({ otpId: rotOtp.json().otpId, code: '123456' }),
    });
    expect(rot.statusCode).toBe(200);
    const newSecret = rot.json().clientSecret as string;
    expect(newSecret).not.toBe(readOnly.clientSecret);

    // Token antiguo falla inmediatamente (tokenVersion cambió).
    expect((await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: roHeaders })).statusCode).toBe(401);
    // Secret antiguo falla; nuevo secret funciona.
    expect((await issueOAuthToken(readOnly.client.clientId, readOnly.clientSecret)).statusCode).toBe(401);
    const tok2 = await issueOAuthToken(readOnly.client.clientId, newSecret);
    expect(tok2.statusCode).toBe(200);
    const freshHeaders = { authorization: `Bearer ${tok2.json().access_token}` };
    expect((await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: freshHeaders })).statusCode).toBe(200);

    // Si Admin apaga `apiAccess`, el token activo se bloquea en vivo al instante.
    const u = (await env.container.deps.repos.users.byId(biz.user.id))!;
    u.business!.features = { ...u.business!.features!, apiAccess: false };
    await env.container.deps.repos.users.update(u);
    expect((await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: freshHeaders })).statusCode).toBe(403);

    // Restaurar apiAccess y probar revocación inmediata.
    u.business!.features = { ...u.business!.features!, apiAccess: true };
    await env.container.deps.repos.users.update(u);
    const rev = await env.app.inject({
      method: 'DELETE',
      url: `/v1/business/api/clients/${readOnly.client.id}`,
      headers: biz.authHeaders,
      payload: JSON.stringify({ reason: 'Rotación anual' }),
    });
    expect(rev.statusCode).toBe(200);
    expect((await env.app.inject({ method: 'GET', url: '/v1/external/breb/balance', headers: freshHeaders })).statusCode).toBe(401);
    expect((await issueOAuthToken(readOnly.client.clientId, newSecret)).statusCode).toBe(401);

    // Protección anti fuerza bruta: 5 intentos fallidos bloquean la credencial temporalmente (429).
    const brute = await createApiCredential(biz.authHeaders, { name: 'Brute Test', scopes: ['breb:read'] });
    for (let i = 0; i < 5; i++) {
      const fail = await issueOAuthToken(brute.client.clientId, 'neo_sec_wrong_secret_1234567890');
      expect(fail.statusCode).toBe(401);
    }
    const locked = await issueOAuthToken(brute.client.clientId, brute.clientSecret);
    expect(locked.statusCode).toBe(429);
  });

  it('expone /v1/external/health y especificación OpenAPI 3.0.3 pública en /v1/external/openapi.json', async () => {
    const health = await env.app.inject({ method: 'GET', url: '/v1/external/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({
      ok: true,
      service: 'neo-breb-business-api',
      version: '1.0.0',
    });

    const specRes = await env.app.inject({ method: 'GET', url: '/v1/external/openapi.json' });
    expect(specRes.statusCode).toBe(200);
    expect(specRes.headers['cache-control']).toContain('max-age=300');
    const spec = specRes.json() as {
      openapi: string;
      info: { title: string; version: string };
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<string, Record<string, unknown>>;
    };
    expect(spec.openapi).toBe('3.0.3');
    expect(spec.info.title).toContain('Neo Empresas');
    expect(spec.components.securitySchemes).toHaveProperty('BasicAuth');
    expect(spec.components.securitySchemes).toHaveProperty('BearerAuth');

    const expectedPaths = [
      '/health',
      '/oauth/token',
      '/breb/balance',
      '/breb/resolve',
      '/breb/primary-key',
      '/breb/qrs',
      '/breb/collections',
      '/breb/collections/{id}',
      '/breb/collections/{id}/qr',
      '/breb/dispersions',
      '/breb/dispersions/{id}',
      '/breb/movements',
    ];
    for (const p of expectedPaths) {
      expect(spec.paths).toHaveProperty(p);
    }
  });
});
