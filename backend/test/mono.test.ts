import { createHmac } from 'node:crypto';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LiveMonoGateway, formatMonoPlainKey } from '../src/adapters/mono/live.js';
import type { MockMonoGateway } from '../src/adapters/mono/mock.js';
import { verifyMonoWebhookSignature } from '../src/adapters/mono/webhook.js';
import { fundedUser, makeEnv, type TestEnv } from './helpers.js';

describe('Mono directo · LiveMonoGateway (OAuth2, Targets, Outgoing Transfers, Conciliación)', () => {
  const logger = pino({ level: 'silent' });

  it('formatea llaves móviles CO al estándar de 10 dígitos (3XXXXXXXXX) exigido por Mono', () => {
    expect(formatMonoPlainKey('3001234567')).toBe('3001234567');
    expect(formatMonoPlainKey('573001234567')).toBe('3001234567');
    expect(formatMonoPlainKey('+573001234567')).toBe('3001234567');
    expect(formatMonoPlainKey('@PanaderiaLaPaz')).toBe('@PanaderiaLaPaz');
    expect(formatMonoPlainKey('user@ejemplo.com')).toBe('user@ejemplo.com');
  });

  it('autentica con OAuth2, autodescubre tenant_account_id, resuelve llave, dispersa en centavos y concilia', async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string>; body: unknown }> = [];
    let oauthCount = 0;

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ url, method, headers, body: parsedBody });

      if (url.endsWith('/api/v1/oauth/token')) {
        oauthCount++;
        return new Response(JSON.stringify({ access_token: `tok_${oauthCount}`, expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/api/v1/tenant/accounts')) {
        return new Response(
          JSON.stringify([{ id: 'bbtacc_xatech_01', balance: { amount: 950000000, currency: 'COP' } }]),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/targets/resolve')) {
        if (parsedBody?.value === 'sandbox@key_not_found.err') {
          return new Response(JSON.stringify({ code: 'key_not_found', message: 'Not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            payment_id: 'pay_mono_1',
            target: {
              id: 'bbtgt_mono_1',
              key_value: parsedBody?.value,
              creditor: {
                first_name: 'Ana',
                last_name: 'Pérez',
                document_type: 'CC',
                document_number: '10203040',
              },
              financial_institution: { name: 'Bancolombia' },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/v1/outgoing_transfers')) {
        if (parsedBody?.transfers?.[0]?.external_id === 'txn_dup') {
          return new Response(
            JSON.stringify({
              accepted_transfers: [],
              duplicated_transfers: [{ id: 'bbtrf_existing', external_id: 'txn_dup', state: 'successful' }],
              rejected_transfers: [],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            accepted_transfers: [{ id: 'bbtrf_live_1', external_id: 'txn_live_1', state: 'created' }],
            duplicated_transfers: [],
            rejected_transfers: [],
          }),
          { status: 201 },
        );
      }
      if (url.includes('/api/v1/outgoing_transfers/find_successful_by?external_id=txn_live_1')) {
        return new Response(JSON.stringify({ code: 'outgoing_transfer_bad_state', message: 'Not successful yet' }), { status: 400 });
      }
      if (url.includes('/api/v1/outgoing_transfers/find_successful_by?external_id=txn_ok')) {
        return new Response(JSON.stringify({ id: 'bbtrf_ok', state: 'successful' }), { status: 200 });
      }
      if (url.includes('/api/v1/outgoing_transfers?external_id=txn_live_1')) {
        return new Response(
          JSON.stringify({
            data: [{ id: 'bbtrf_live_1', external_id: 'txn_live_1', state: 'sent_to_breb_provider', amount: { amount: 5000000 } }],
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    };

    const mono = new LiveMonoGateway({
      baseUrl: 'https://breb-participant.sandbox.mono.la',
      clientId: 'cli_test',
      clientSecret: 'sec_test',
      webhookSecret: 'whsec_test',
      logger,
      fetchImpl: fetchMock,
    });

    const missing = await mono.resolveTarget({ value: 'sandbox@key_not_found.err' });
    expect(missing).toBeNull();

    const holder = await mono.resolveTarget({ value: '3001234567' });
    expect(holder).toMatchObject({
      alias: '3001234567',
      firstName: 'Ana',
      lastName: 'Pérez',
      documentType: 'CC',
      documentNumber: '10203040',
      bankName: 'Bancolombia',
      targetId: 'bbtgt_mono_1',
      paymentId: 'pay_mono_1',
    });

    const resolveCall = calls.find((c) => c.url.endsWith('/targets/resolve') && (c.body as { value: string }).value === '3001234567');
    expect(resolveCall?.headers['X-Idempotency-Key']).toBeTruthy();

    const transfer = await mono.createOutgoingTransfer({
      targetId: holder!.targetId,
      amountMinor: 5_000_000n,
      externalId: 'txn_live_1',
      idempotencyKey: 'idem-uuid-1',
      description: 'Pago prueba',
    });
    expect(transfer).toMatchObject({
      transferId: 'bbtrf_live_1',
      externalId: 'txn_live_1',
      state: 'created',
      batchStatus: 'accepted',
    });

    const transferCall = calls.find((c) => c.url.endsWith('/outgoing_transfers') && (c.body as { transfers: Array<{ external_id: string }> }).transfers[0]?.external_id === 'txn_live_1');
    expect(transferCall?.headers['X-Idempotency-Key']).toBe('idem-uuid-1');
    expect((transferCall?.body as { tenant_account_id: string; transfers: Array<{ amount: { amount: number; currency: string } }> })).toMatchObject({
      tenant_account_id: 'bbtacc_xatech_01',
      transfers: [{ target_id: 'bbtgt_mono_1', amount: { amount: 5_000_000, currency: 'COP' } }],
    });

    const dup = await mono.createOutgoingTransfer({
      queryValue: '3001234567',
      amountMinor: 5_000_000n,
      externalId: 'txn_dup',
      idempotencyKey: 'idem-uuid-2',
    });
    expect(dup.batchStatus).toBe('duplicated');
    expect(dup.transferId).toBe('bbtrf_existing');

    const badState = await mono.findSuccessfulTransferByExternalId('txn_live_1');
    expect(badState).toEqual({ found: false, badState: 'outgoing_transfer_bad_state', raw: expect.any(Object) });

    const okState = await mono.findSuccessfulTransferByExternalId('txn_ok');
    expect(okState).toMatchObject({ found: true, transferId: 'bbtrf_ok', state: 'successful' });

    const list = await mono.listOutgoingTransfersByExternalId('txn_live_1');
    expect(list[0]).toMatchObject({ transferId: 'bbtrf_live_1', state: 'sent_to_breb_provider', amountMinor: 5_000_000n });

    // Token reutilizado desde caché sin re-autenticar
    expect(oauthCount).toBe(1);
  });

  it('reautentica en 401 y no reintenta errores 400/403/422 (solo reintenta 502/503/504)', async () => {
    let oauthCount = 0;
    let nextStatus = 403;
    let resolveCalls = 0;

    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/oauth/token')) {
        oauthCount++;
        return new Response(JSON.stringify({ access_token: `tok_${oauthCount}`, expires_in: 3600 }), { status: 200 });
      }
      if (url.endsWith('/api/v1/tenant/accounts')) {
        resolveCalls++;
        if (nextStatus === 401 && resolveCalls === 1) {
          return new Response(JSON.stringify({ message: 'expired' }), { status: 401 });
        }
        if (nextStatus === 503 && resolveCalls === 1) {
          return new Response(JSON.stringify({ message: 'bad gateway' }), { status: 503 });
        }
        if ((nextStatus === 503 || nextStatus === 401) && resolveCalls >= 2) {
          return new Response(JSON.stringify([{ id: 'bbtacc_1' }]), { status: 200 });
        }
        return new Response(JSON.stringify({ code: 'forbidden', message: 'Sin permiso' }), { status: nextStatus });
      }
      return new Response('{}', { status: 404 });
    };

    const mono = new LiveMonoGateway({
      baseUrl: 'https://breb-participant.sandbox.mono.la',
      clientId: 'cli_test',
      clientSecret: 'sec_test',
      logger,
      fetchImpl: fetchMock,
    });

    // 403 no reintenta
    await expect(mono.getTenantAccounts()).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
    expect(resolveCalls).toBe(1);

    // 422 mapea a VALIDATION_ERROR y no reintenta
    nextStatus = 422;
    resolveCalls = 0;
    await expect(mono.getTenantAccounts()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(resolveCalls).toBe(1);

    // 503 transitorio reintenta 1 vez y recupera
    nextStatus = 503;
    resolveCalls = 0;
    const okAccounts = await mono.getTenantAccounts();
    expect(okAccounts[0]?.id).toBe('bbtacc_1');
    expect(resolveCalls).toBe(2);

    // 401 refresca token OAuth una vez y recupera
    nextStatus = 401;
    resolveCalls = 0;
    const retriedAccounts = await mono.getTenantAccounts();
    expect(retriedAccounts[0]?.id).toBe('bbtacc_1');
    expect(oauthCount).toBe(2);
  });

  it('valida firma Mono-Signature HMAC-SHA256 en formatos hex y t=...,v1=...', () => {
    const secret = 'mono_wh_secret_123';
    const raw = Buffer.from('{"event":"outgoing_transfer.successful","data":{"id":"bbtrf_1"}}', 'utf8');
    const hex = createHmac('sha256', secret).update(raw).digest('hex');
    const b64 = createHmac('sha256', secret).update(raw).digest('base64');
    expect(verifyMonoWebhookSignature(secret, raw, hex)).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, `sha256=${hex}`)).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, b64)).toBe(true);

    const ts = '1733750000';
    const v1 = createHmac('sha256', secret).update(`${ts}.${raw.toString('utf8')}`).digest('hex');
    // El timestamp t= debe estar dentro de ±5 min (anti-replay): se fija el reloj en el instante firmado.
    expect(verifyMonoWebhookSignature(secret, raw, `t=${ts},v1=${v1}`, { nowMs: Number(ts) * 1000 })).toBe(true);

    expect(verifyMonoWebhookSignature(secret, raw, 'deadbeef')).toBe(false);
    expect(verifyMonoWebhookSignature(secret, raw, undefined)).toBe(false);
  });
});

describe('Mono directo · Flujo E2E de envíos Bre-B, webhooks y reconciliación', () => {
  let env: TestEnv;

  beforeEach(async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
  });

  afterEach(() => env.close());

  it('resuelve llave, crea envío con target_id, procesa successful → reversed (final) y mantiene libro cuadrado', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    expect(mono).toBeTruthy();
    mono.defaultCreateState = 'sent_to_breb_provider';

    const c = await fundedUser(env, 30_000_000n);

    // 1) Resolver llave existente (no inscribe withdrawAccount en Coinsenda)
    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    expect(r.status).toBe(200);
    expect(r.body.holderName).toBe('JUAN P***Z');

    // 2) Enviar dinero firmado: queda pending esperando webhook de Mono
    const tr = await c.signed('POST', '/v1/transfers', {
      resolutionId: r.body.resolutionId,
      amountMinor: 10_000_000,
      description: 'Almuerzo',
      idempotencyKey: 'mono-e2e-1',
    });
    expect(tr.status).toBe(201);
    expect(tr.body.status).toBe('pending');

    const txnId = tr.body.id as string;
    const storedTxn = await env.container.deps.repos.transactions.byId(txnId);
    const providerRef = storedTxn?.providerRef as string;
    expect(providerRef).toMatch(/^bbot_mock_/);

    // Saldo disponible bajó a 20M (10M retenidos)
    let wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 30_000_000, availableMinor: 20_000_000, heldMinor: 10_000_000 });

    // 3) Webhook con firma inválida -> 401
    const badWh = await env.app.inject({
      method: 'POST',
      url: '/v1/webhooks/mono',
      headers: { 'content-type': 'application/json', 'mono-signature': '0000' },
      payload: JSON.stringify({ event: 'outgoing_transfer.successful', data: { id: providerRef, external_id: txnId, state: 'successful' } }),
    });
    expect(badWh.statusCode).toBe(401);

    const sendWebhook = async (payloadObj: Record<string, unknown>) => {
      const raw = JSON.stringify(payloadObj);
      const sig = mono.signWebhookPayload(raw);
      return env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/mono',
        headers: { 'content-type': 'application/json', 'mono-signature': sig },
        payload: raw,
      });
    };

    // 4) Webhook successful válido -> liquida retención y marca completed
    const whOk = await sendWebhook({
      event: 'outgoing_transfer.successful',
      data: { id: providerRef, external_id: txnId, state: 'successful' },
    });
    expect(whOk.statusCode).toBe(200);
    mono.setTransferState(providerRef, 'successful');

    const getTxnStatus = async (id: string) => {
      const list = (await c.call('GET', '/v1/transactions')).body.items as Array<{ id: string; status: string }>;
      return list.find((x) => x.id === id)?.status;
    };

    wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 20_000_000, availableMinor: 20_000_000, heldMinor: 0 });
    expect(await getTxnStatus(txnId)).toBe('completed');

    // 5) Webhook de reconciliación tardía: outgoing_transfer.reversed -> devuelve dinero al cliente y es FINAL
    const whRev = await sendWebhook({
      event: 'outgoing_transfer.reversed',
      data: { id: providerRef, external_id: txnId, state: 'reversed', state_reason: 'banrep_settlement_reversed' },
    });
    expect(whRev.statusCode).toBe(200);
    mono.setTransferState(providerRef, 'reversed');

    wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 30_000_000, availableMinor: 30_000_000, heldMinor: 0 });
    expect(await getTxnStatus(txnId)).toBe('reversed');

    // Conciliación de tesorería no marca quiebre falso sobre envíos Mono
    const recon = await env.container.services.admin.treasury.reconcile(null, 'mono recon check');
    const transferBreaks = recon.breaks.filter((b: { reference: string }) => b.reference === providerRef);
    expect(transferBreaks).toHaveLength(0);
  });

  it('procesa failed → outgoing_transfer.reapplied cuando hay saldo y también cuando el usuario ya lo gastó (congelamiento + alerta)', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    mono.defaultCreateState = 'sent_to_breb_provider';

    const sendWebhook = async (payloadObj: Record<string, unknown>) => {
      const raw = JSON.stringify(payloadObj);
      return env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/mono',
        headers: { 'content-type': 'application/json', 'mono-signature': mono.signWebhookPayload(raw) },
        payload: raw,
      });
    };

    // Caso A: failed -> reapplied con saldo suficiente (vuelve a debitar y queda completed sin congelar)
    const c1 = await fundedUser(env, 30_000_000n, { phone: '+573001112201', email: 'cliente1@neolatam.com' });
    const r1 = await c1.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    const tr1 = await c1.signed('POST', '/v1/transfers', {
      resolutionId: r1.body.resolutionId,
      amountMinor: 10_000_000,
      idempotencyKey: 'mono-reapp-ok-1',
    });
    const txn1 = tr1.body.id as string;
    const ref1 = (await env.container.deps.repos.transactions.byId(txn1))!.providerRef!;

    // Un `failed` solo libera fondos si Mono (GET) confirma el estado real.
    mono.setTransferState(ref1, 'failed', 'tx_breb_timeout');
    expect((await sendWebhook({ event: 'outgoing_transfer.failed', data: { id: ref1, external_id: txn1, state: 'failed', state_reason: 'tx_breb_timeout' } })).statusCode).toBe(200);
    let w1 = (await c1.call('GET', '/v1/wallets')).body.items;
    expect(w1[0]).toMatchObject({ balanceMinor: 30_000_000, availableMinor: 30_000_000, heldMinor: 0 });

    expect((await sendWebhook({ event: 'outgoing_transfer.reapplied', data: { id: ref1, external_id: txn1, state: 'reapplied' } })).statusCode).toBe(200);
    mono.setTransferState(ref1, 'reapplied');
    w1 = (await c1.call('GET', '/v1/wallets')).body.items;
    expect(w1[0]).toMatchObject({ balanceMinor: 20_000_000, availableMinor: 20_000_000, heldMinor: 0 });
    const list1 = (await c1.call('GET', '/v1/transactions')).body.items as Array<{ id: string; status: string }>;
    expect(list1.find((x) => x.id === txn1)?.status).toBe('completed');
    const recon = await env.container.services.admin.treasury.reconcile(null, 'mono reapplied check');
    expect(recon.breaks.filter((b: { reference: string }) => b.reference === ref1)).toHaveLength(0);

    // Caso B: failed -> usuario gasta 8M de 10M -> reapplied debita igual, deja saldo negativo, congela cuenta y levanta alerta
    const c2 = await fundedUser(env, 10_000_000n, { phone: '+573001112202', email: 'cliente2@neolatam.com' });
    const r2 = await c2.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    const tr2 = await c2.signed('POST', '/v1/transfers', {
      resolutionId: r2.body.resolutionId,
      amountMinor: 10_000_000,
      idempotencyKey: 'mono-reapp-over-1',
    });
    const txn2 = tr2.body.id as string;
    const ref2 = (await env.container.deps.repos.transactions.byId(txn2))!.providerRef!;

    // Llega failed (confirmado por GET a Mono) -> recupera sus 10M
    mono.setTransferState(ref2, 'failed', 'tx_breb_timeout');
    expect((await sendWebhook({ event: 'outgoing_transfer.failed', data: { id: ref2, external_id: txn2, state: 'failed', state_reason: 'tx_breb_timeout' } })).statusCode).toBe(200);
    // Usuario gasta 8M antes del webhook reapplied -> solo le quedan 2M
    const rSpend = await c2.call('POST', '/v1/beneficiaries/resolve', { alias: '3109876543' });
    const trSpend = await c2.signed('POST', '/v1/transfers', {
      resolutionId: rSpend.body.resolutionId,
      amountMinor: 8_000_000,
      idempotencyKey: 'mono-reapp-spend-1',
    });
    const spendRef = (await env.container.deps.repos.transactions.byId(trSpend.body.id))!.providerRef!;
    await sendWebhook({ event: 'outgoing_transfer.successful', data: { id: spendRef, external_id: trSpend.body.id, state: 'successful' } });

    // Ahora llega reapplied por los 10M -> debita 10M sobre 2M disponibles = -8M, marca completed/flagged, congela y alerta
    expect((await sendWebhook({ event: 'outgoing_transfer.reapplied', data: { id: ref2, external_id: txn2, state: 'reapplied' } })).statusCode).toBe(200);
    const w2 = (await c2.call('GET', '/v1/wallets')).body.items;
    expect(w2[0]).toMatchObject({ balanceMinor: -8_000_000, availableMinor: -8_000_000, heldMinor: 0 });
    const stored2 = await env.container.deps.repos.transactions.byId(txn2);
    expect(stored2).toMatchObject({ status: 'completed', flagged: true });

    const control = await env.container.deps.repos.customerControls.get(stored2!.userId);
    expect(control?.status).toBe('frozen');
    const alerts = (await env.container.deps.repos.alerts.list()).filter((a) => a.transactionId === txn2);
    expect(alerts[0]).toMatchObject({ type: 'reapplied_overdraft', severity: 'high', status: 'open' });
  });

  it('protege envíos a beneficiarios guardados con expected_creditor si la llave cambió de titular y libera retención', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    const c = await fundedUser(env, 20_000_000n);

    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    const ben = await c.signed('POST', '/v1/beneficiaries', { resolutionId: r.body.resolutionId, nickname: 'Juan' });
    expect(ben.status).toBe(201);

    // Simular cambio de dueño de la llave 3001234567 en el directorio Bre-B
    mono.directory.set('3001234567', {
      alias: '3001234567',
      firstName: 'Persona',
      lastName: 'Diferente',
      documentType: 'CC',
      documentNumber: '88888888',
      bankName: 'Nequi',
      targetId: 'bbtgt_new_owner',
      raw: { mock: true },
    });

    const failTx = await c.signed('POST', '/v1/transfers', {
      beneficiaryId: ben.body.id,
      amountMinor: 5_000_000,
      idempotencyKey: 'mono-mismatch-1',
    });
    expect(failTx.status).toBe(424);
    expect(failTx.body.error.code).toBe('PROVIDER_ERROR');
    expect(failTx.body.error.details.code).toBe('target_creditor_mismatch');

    // Retención liberada al 100%
    const wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 20_000_000, availableMinor: 20_000_000, heldMinor: 0 });
  });

  it('sincroniza envíos pendientes en syncPending y reporta proveedor mono en /admin/providers', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    mono.defaultCreateState = 'processing';
    const c = await fundedUser(env, 15_000_000n);

    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3109876543' });
    const tr = await c.signed('POST', '/v1/transfers', {
      resolutionId: r.body.resolutionId,
      amountMinor: 4_000_000,
      idempotencyKey: 'mono-sync-1',
    });
    expect(tr.body.status).toBe('pending');

    const stored = await env.container.deps.repos.transactions.byId(tr.body.id);
    mono.setTransferState(stored!.providerRef!, 'successful');
    const changed = await env.container.services.transfers.syncPending();
    expect(changed).toBe(1);
    const items = (await c.call('GET', '/v1/transactions')).body.items as Array<{ id: string; status: string }>;
    expect(items.find((x) => x.id === tr.body.id)?.status).toBe('completed');

    const providers = await env.container.services.admin.providers.check('mono');
    expect(providers).toMatchObject({ id: 'mono', status: 'operational' });
  });

  it('procesa webhooks target_resolution y estados intermedios antes de outgoing_transfer.failed liberando fondos', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    mono.defaultCreateState = 'created';
    const c = await fundedUser(env, 25_000_000n);

    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    const tr = await c.signed('POST', '/v1/transfers', {
      resolutionId: r.body.resolutionId,
      amountMinor: 7_500_000,
      idempotencyKey: 'mono-states-1',
    });
    expect(tr.status).toBe(201);
    const txnId = tr.body.id as string;
    const providerRef = (await env.container.deps.repos.transactions.byId(txnId))!.providerRef!;

    const postWh = async (payloadObj: Record<string, unknown>) => {
      const raw = JSON.stringify(payloadObj);
      return env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/mono',
        headers: { 'content-type': 'application/json', 'mono-signature': mono.signWebhookPayload(raw) },
        payload: raw,
      });
    };

    // Target resolution webhooks (Created, Resolved, Failed)
    for (const ev of ['target_resolution.created', 'target_resolution.resolved', 'target_resolution.failed']) {
      const res = await postWh({ event: ev, data: { target_id: 'bbtgt_test_1', state: ev.split('.')[1] } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ ok: true, kind: 'target_resolution' });
    }

    // Estados intermedios no liberan ni liquidan todavía (permanece pending con retención activa)
    for (const st of ['created', 'processing', 'target_resolved', 'held', 'sent_to_breb_provider']) {
      const res = await postWh({ event: `outgoing_transfer.${st}`, data: { id: providerRef, external_id: txnId, state: st } });
      expect(res.statusCode).toBe(200);
      const list = (await c.call('GET', '/v1/transactions')).body.items as Array<{ id: string; status: string }>;
      expect(list.find((x) => x.id === txnId)?.status).toBe('pending');
    }

    // Webhook final failed con state_reason -> libera retención completa y guarda motivo exacto
    // (solo tras confirmar con Mono por GET que el estado real es failed).
    mono.setTransferState(providerRef, 'failed', 'tx_risk_control');
    const failWh = await postWh({
      event: 'outgoing_transfer.failed',
      data: { id: providerRef, external_id: txnId, state: 'failed', state_reason: 'tx_risk_control' },
    });
    expect(failWh.statusCode).toBe(200);

    const list = (await c.call('GET', '/v1/transactions')).body.items as Array<{ id: string; status: string }>;
    expect(list.find((x) => x.id === txnId)?.status).toBe('failed');
    const updatedStored = await env.container.deps.repos.transactions.byId(txnId);
    expect(updatedStored?.failureReason).toBe('tx_risk_control');
    const wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 25_000_000, availableMinor: 25_000_000, heldMinor: 0 });
  });

  it('revierte retención y límites cuando Mono rechaza el batch síncronamente', async () => {
    const mono = env.container.deps.mono as MockMonoGateway;
    const c = await fundedUser(env, 12_000_000n);

    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    // Simular que el target_id expiró antes de crear la transferencia -> batchStatus: 'rejected'
    mono.targetsById.clear();

    const tr = await c.signed('POST', '/v1/transfers', {
      resolutionId: r.body.resolutionId,
      amountMinor: 5_000_000,
      idempotencyKey: 'mono-sync-rej-1',
    });
    expect(tr.status).toBe(424);
    expect(tr.body.error.code).toBe('PROVIDER_ERROR');
    expect(tr.body.error.details.code).toBe('target_not_found');

    const wallets = (await c.call('GET', '/v1/wallets')).body.items;
    expect(wallets[0]).toMatchObject({ balanceMinor: 12_000_000, availableMinor: 12_000_000, heldMinor: 0 });
  });

  it('mapea key_suspended y key_provider_unavailable sin reintentar a ciegas', async () => {
    let resolveCalls = 0;
    const mono = new LiveMonoGateway({
      baseUrl: 'https://breb-participant.sandbox.mono.la',
      clientId: 'cli_test',
      clientSecret: 'sec_test',
      logger: pino({ level: 'silent' }),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/v1/oauth/token')) {
          return new Response(JSON.stringify({ access_token: 'tok_err', expires_in: 3600 }), { status: 200 });
        }
        if (url.endsWith('/api/v1/tenant/accounts')) {
          return new Response(JSON.stringify([{ id: 'bbtacc_1' }]), { status: 200 });
        }
        if (url.endsWith('/api/v1/targets/resolve')) {
          resolveCalls++;
          const body = JSON.parse(String(init?.body ?? '{}')) as { value?: string };
          if (body.value === 'sandbox@key_suspended.err') {
            return new Response(JSON.stringify({ code: 'key_suspended', message: 'Key suspended' }), { status: 422 });
          }
          if (body.value === 'sandbox@key_provider_unavailable.err') {
            return new Response(JSON.stringify({ code: 'key_provider_unavailable', message: 'Provider unavailable' }), {
              status: 422,
            });
          }
        }
        return new Response('{}', { status: 404 });
      },
    });

    await expect(mono.resolveTarget({ value: 'sandbox@key_suspended.err' })).rejects.toMatchObject({
      code: 'BREB_ALIAS_NOT_FOUND',
      details: { code: 'key_suspended' },
    });
    expect(resolveCalls).toBe(1);

    await expect(mono.resolveTarget({ value: 'sandbox@key_provider_unavailable.err' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      details: { code: 'key_provider_unavailable' },
    });
    expect(resolveCalls).toBe(2);
  });

  it('traduce service_is_unavailable/invalid_key_format, detecta estados failed/pending y soporta respaldo celular ↔ @celular', async () => {
    const requestedValues: string[] = [];
    const mono = new LiveMonoGateway({
      baseUrl: 'https://breb-participant.sandbox.mono.la',
      clientId: 'cli_test',
      clientSecret: 'sec_test',
      logger: pino({ level: 'silent' }),
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/v1/oauth/token')) {
          return new Response(JSON.stringify({ access_token: 'tok_r2', expires_in: 3600 }), { status: 200 });
        }
        if (url.endsWith('/api/v1/tenant/accounts')) {
          return new Response(JSON.stringify([{ id: 'bbtacc_1' }]), { status: 200 });
        }
        if (url.endsWith('/api/v1/targets/resolve')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { value?: string };
          requestedValues.push(String(body.value ?? ''));
          if (body.value === 'sandbox@svc_unavail.err') {
            return new Response(
              JSON.stringify({ errors: [{ error_code: 'service_is_unavailable', message: 'The service is unavailable' }] }),
              { status: 503 },
            );
          }
          if (body.value === 'bad_fmt') {
            return new Response(
              JSON.stringify({ errors: [{ error_code: 'invalid_key_format', message: 'Invalid key format' }] }),
              { status: 400 },
            );
          }
          if (body.value === 'failed_state_key') {
            return new Response(
              JSON.stringify({ id: 'bbtgr_1', state: 'failed', state_reason: 'key_not_found', target: null }),
              { status: 200 },
            );
          }
          if (body.value === 'pending_state_key') {
            return new Response(JSON.stringify({ id: 'bbtgr_2', state: 'pending', target: null }), { status: 200 });
          }
          if (body.value === '3112639360') {
            return new Response(
              JSON.stringify({ errors: [{ error_code: 'key_not_found', message: 'Key not found' }] }),
              { status: 400 },
            );
          }
          if (body.value === '@3112639360') {
            return new Response(
              JSON.stringify({
                id: 'bbtgr_3',
                state: 'resolved',
                target: {
                  id: 'bbtgt_at_cell',
                  key_value: '@3112639360',
                  creditor: { full_name: 'Carlos Ruiz', document_type: 'CC', document_number: '99887766' },
                  participant_name: 'Bancolombia',
                },
              }),
              { status: 200 },
            );
          }
        }
        return new Response('{}', { status: 404 });
      },
    });

    await expect(mono.resolveTarget({ value: 'sandbox@svc_unavail.err' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      message: expect.stringContaining('no está disponible temporalmente'),
    });

    await expect(mono.resolveTarget({ value: 'bad_fmt' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('formato de la llave Bre-B'),
    });

    await expect(mono.resolveTarget({ value: 'failed_state_key' })).resolves.toBeNull();

    await expect(mono.resolveTarget({ value: 'pending_state_key' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      message: expect.stringContaining('sigue en proceso'),
    });

    const fallbackHolder = await mono.resolveTarget({ value: '3112639360' });
    expect(fallbackHolder).toMatchObject({
      alias: '@3112639360',
      firstName: 'Carlos',
      lastName: 'Ruiz',
      bankName: 'Bancolombia',
      targetId: 'bbtgt_at_cell',
    });
    expect(requestedValues.slice(-2)).toEqual(['3112639360', '@3112639360']);
  });
});
