import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MockMonoGateway } from '../src/adapters/mono/mock.js';
import { MONO_WEBHOOK_TOLERANCE_MS, verifyMonoWebhookSignature } from '../src/adapters/mono/webhook.js';
import type { User } from '../src/domain/types.js';
import { newId } from '../src/lib/clock.js';
import { AppError } from '../src/lib/errors.js';
import { AMBIGUOUS_PROVIDER_REASON, isDefinitiveProviderRejection } from '../src/lib/provider-errors.js';
import { fundedUser, makeEnv, type TestEnv } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;

describe('isDefinitiveProviderRejection: solo el rechazo de validación es definitivo', () => {
  it('clasifica errores del proveedor', () => {
    // Definitivos: el pago no salió.
    expect(isDefinitiveProviderRejection(new AppError('VALIDATION_ERROR', 'x', { status: 422 }))).toBe(true);
    expect(isDefinitiveProviderRejection(new AppError('VALIDATION_ERROR', 'x', { status: 400 }))).toBe(true);
    expect(isDefinitiveProviderRejection(new AppError('VALIDATION_ERROR', 'falta target'))).toBe(true);
    expect(isDefinitiveProviderRejection(new AppError('BREB_ALIAS_NOT_FOUND', 'x'))).toBe(true);
    // Ambiguos: pudo ejecutarse.
    expect(isDefinitiveProviderRejection(new AppError('PROVIDER_ERROR', 'timeout'))).toBe(false);
    expect(isDefinitiveProviderRejection(new AppError('PROVIDER_ERROR', '500', { status: 500 }))).toBe(false);
    expect(isDefinitiveProviderRejection(new AppError('PROVIDER_ERROR', '502', { status: 502 }))).toBe(false);
    expect(isDefinitiveProviderRejection(new AppError('CONFLICT', 'idem', { status: 409 }))).toBe(false);
    expect(isDefinitiveProviderRejection(new AppError('VALIDATION_ERROR', 'x', { status: 429 }))).toBe(false);
    expect(isDefinitiveProviderRejection(new Error('fetch failed'))).toBe(false);
    expect(isDefinitiveProviderRejection('boom')).toBe(false);
  });
});

describe('Mono-Signature: anti-replay con timestamp t= (±5 min) y compatibilidad sin timestamp', () => {
  const secret = 'mono_wh_secret_replay';
  const raw = Buffer.from('{"event":"outgoing_transfer.failed","data":{"id":"bbtrf_1"}}', 'utf8');
  const signedAt = (tsSeconds: number) =>
    `t=${tsSeconds},v1=${createHmac('sha256', secret).update(`${tsSeconds}.${raw.toString('utf8')}`).digest('hex')}`;

  it('acepta timestamp fresco y rechaza uno viejo o futuro', () => {
    const nowMs = Date.UTC(2026, 11, 18, 15, 0, 0);
    const nowS = Math.floor(nowMs / 1000);
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS - 60), { nowMs })).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS + 60), { nowMs })).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS - 299), { nowMs })).toBe(true);
    // Replay: firma legítima pero vieja.
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS - 301), { nowMs })).toBe(false);
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS - 86_400), { nowMs })).toBe(false);
    expect(verifyMonoWebhookSignature(secret, raw, signedAt(nowS + 3600), { nowMs })).toBe(false);
    expect(MONO_WEBHOOK_TOLERANCE_MS).toBe(300_000);
  });

  it('con t= viejo tampoco vale la firma del cuerpo sin timestamp dentro del mismo header', () => {
    const nowMs = Date.UTC(2026, 11, 18, 15, 0, 0);
    const plain = createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyMonoWebhookSignature(secret, raw, `t=1700000000,v1=${plain}`, { nowMs })).toBe(false);
  });

  it('sin timestamp mantiene compatibilidad (hex, sha256=, v1=) y rechaza t= no interpretable', () => {
    const hex = createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyMonoWebhookSignature(secret, raw, hex)).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, `sha256=${hex}`)).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, `v1=${hex}`)).toBe(true);
    expect(verifyMonoWebhookSignature(secret, raw, `t=abc,v1=${hex}`)).toBe(false);
  });

  it('el endpoint rechaza (401) un webhook firmado correctamente pero con timestamp viejo', async () => {
    const env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    try {
      const mono = env.container.deps.mono as MockMonoGateway;
      const body = JSON.stringify({ event: 'outgoing_transfer.failed', data: { id: 'x', external_id: 'txn_nope', state: 'failed' } });
      const ts = Math.floor(Date.now() / 1000) - 3600;
      const sig = `t=${ts},v1=${createHmac('sha256', (mono as unknown as { webhookSecret: string }).webhookSecret).update(`${ts}.${body}`).digest('hex')}`;
      const res = await env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/mono',
        headers: { 'content-type': 'application/json', 'mono-signature': sig },
        payload: body,
      });
      expect(res.statusCode).toBe(401);
      // El mismo cuerpo con timestamp fresco sí pasa la firma (no hay txn local → matched:false).
      const ts2 = Math.floor(Date.now() / 1000);
      const sig2 = `t=${ts2},v1=${createHmac('sha256', (mono as unknown as { webhookSecret: string }).webhookSecret).update(`${ts2}.${body}`).digest('hex')}`;
      const ok = await env.app.inject({
        method: 'POST',
        url: '/v1/webhooks/mono',
        headers: { 'content-type': 'application/json', 'mono-signature': sig2 },
        payload: body,
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await env.close();
    }
  });
});

describe('Pagos Mono ambiguos: nunca liberar fondos sin saber si el pago salió', () => {
  let env: TestEnv;
  let mono: MockMonoGateway;

  beforeEach(async () => {
    env = await makeEnv({ BREB_PAYOUT_PROVIDER: 'mono' });
    mono = env.container.deps.mono as MockMonoGateway;
    mono.defaultCreateState = 'sent_to_breb_provider';
  });
  afterEach(() => env.close());

  const wallet = async (userId: string) => env.container.services.ledger.wallet(userId, 'COP');
  const txnOf = async (id: string) => (await env.container.deps.repos.transactions.byId(id))!;

  /** Hace que createOutgoingTransfer lance `err` (ej. timeout) y devuelve el original para «simular» que Mono sí procesó. */
  function breakCreateTransfer(err: Error) {
    const original = mono.createOutgoingTransfer.bind(mono);
    mono.createOutgoingTransfer = async () => {
      throw err;
    };
    return original;
  }

  async function sendTransfer(c: Awaited<ReturnType<typeof fundedUser>>, key: string, amountMinor = 5_000_000) {
    const r = await c.call('POST', '/v1/beneficiaries/resolve', { alias: '3001234567' });
    return c.signed('POST', '/v1/transfers', { resolutionId: r.body.resolutionId, amountMinor, idempotencyKey: key });
  }

  const webhook = (payloadObj: Record<string, unknown>) => {
    const raw = JSON.stringify(payloadObj);
    return env.app.inject({
      method: 'POST',
      url: '/v1/webhooks/mono',
      headers: { 'content-type': 'application/json', 'mono-signature': mono.signWebhookPayload(raw) },
      payload: raw,
    });
  };

  it('timeout/red de Mono: la txn queda pending, hold intacto y NO failed', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('PROVIDER_ERROR', 'Mono no está respondiendo en este momento', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-timeout-1');
    expect(tr.status).toBe(201);
    expect(tr.body.status).toBe('pending');

    const txn = await txnOf(tr.body.id);
    expect(txn.status).toBe('pending');
    expect(txn.failureReason).toBe(AMBIGUOUS_PROVIDER_REASON);
    const w = await wallet(c.session.userId);
    expect(w.heldMinor).toBe(5_000_000n + BigInt(env.container.config.TRANSFER_FEE_MINOR));
    expect(w.balanceMinor).toBe(20_000_000n);
  });

  it('error 5xx de Mono y error de red no tipado también son ambiguos', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('PROVIDER_ERROR', 'Error del proveedor Mono (HTTP 500)', { provider: 'mono', status: 500 }));
    const a = await sendTransfer(c, 'amb-5xx-1', 1_000_000);
    expect((await txnOf(a.body.id)).status).toBe('pending');
    breakCreateTransfer(new TypeError('fetch failed'));
    const b = await sendTransfer(c, 'amb-net-1', 1_000_000);
    expect((await txnOf(b.body.id)).status).toBe('pending');
    const fee = BigInt(env.container.config.TRANSFER_FEE_MINOR);
    expect((await wallet(c.session.userId)).heldMinor).toBe(2n * (1_000_000n + fee));
  });

  it('rechazo DEFINITIVO (422 de validación): libera el hold y marca failed', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('VALIDATION_ERROR', 'Datos rechazados por Mono (HTTP 422)', { provider: 'mono', status: 422 }));
    const tr = await sendTransfer(c, 'def-422-1');
    expect(tr.status).toBe(424);
    expect(tr.body.error.code).toBe('PROVIDER_ERROR');
    const txn = await txnOf(tr.body.error.details.transactionId);
    expect(txn.status).toBe('failed');
    const w = await wallet(c.session.userId);
    expect(w).toMatchObject({ balanceMinor: 20_000_000n, availableMinor: 20_000_000n, heldMinor: 0n });
  });

  it('conciliación: Mono SÍ ejecutó (successful) → settleHold + completed (una sola vez)', async () => {
    const c = await fundedUser(env, 20_000_000n);
    const original = breakCreateTransfer(new AppError('PROVIDER_ERROR', 'timeout', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-ok-1');
    const txnId = tr.body.id as string;
    // Mono sí procesó el pago aunque la respuesta nunca llegó.
    mono.createOutgoingTransfer = original;
    const created = await mono.createOutgoingTransfer({
      targetId: [...mono.targetsById.keys()][0]!,
      amountMinor: 5_000_000n,
      externalId: txnId,
      idempotencyKey: 'x-amb-ok-1',
    });
    mono.setTransferState(created.transferId, 'successful');

    expect(await env.container.services.transfers.syncPending()).toBe(1);
    const txn = await txnOf(txnId);
    expect(txn.status).toBe('completed');
    expect(txn.failureReason).toBeNull();
    expect(txn.providerRef).toBe(created.transferId);
    const fee = BigInt(env.container.config.TRANSFER_FEE_MINOR);
    expect(await wallet(c.session.userId)).toMatchObject({ balanceMinor: 20_000_000n - 5_000_000n - fee, heldMinor: 0n });

    // Idempotente: otra pasada no vuelve a debitar.
    expect(await env.container.services.transfers.syncPending()).toBe(0);
    expect((await wallet(c.session.userId)).balanceMinor).toBe(20_000_000n - 5_000_000n - fee);
  });

  it('conciliación: Mono confirma failed definitivo → releaseHold + failed', async () => {
    const c = await fundedUser(env, 20_000_000n);
    const original = breakCreateTransfer(new AppError('PROVIDER_ERROR', 'timeout', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-fail-1');
    const txnId = tr.body.id as string;
    mono.createOutgoingTransfer = original;
    const created = await mono.createOutgoingTransfer({
      targetId: [...mono.targetsById.keys()][0]!,
      amountMinor: 5_000_000n,
      externalId: txnId,
      idempotencyKey: 'x-amb-fail-1',
    });
    mono.setTransferState(created.transferId, 'failed', 'tx_breb_rejected');

    expect(await env.container.services.transfers.syncPending()).toBe(1);
    expect((await txnOf(txnId)).status).toBe('failed');
    expect(await wallet(c.session.userId)).toMatchObject({ balanceMinor: 20_000_000n, availableMinor: 20_000_000n, heldMinor: 0n });
  });

  it('conciliación: Mono aún no reconoce la txn → sigue pending; tras 24 h se marca flagged SIN liberar', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('PROVIDER_ERROR', 'timeout', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-stale-1');
    const txnId = tr.body.id as string;
    const fee = BigInt(env.container.config.TRANSFER_FEE_MINOR);

    env.clock.advance(23 * 60 * 60 * 1000);
    expect(await env.container.services.transfers.syncPending()).toBe(0);
    expect(await txnOf(txnId)).toMatchObject({ status: 'pending', flagged: false });

    env.clock.advance(2 * 60 * 60 * 1000); // 25 h en total
    expect(await env.container.services.transfers.syncPending()).toBe(1);
    expect(await txnOf(txnId)).toMatchObject({ status: 'pending', flagged: true, failureReason: AMBIGUOUS_PROVIDER_REASON });
    expect((await wallet(c.session.userId)).heldMinor).toBe(5_000_000n + fee);

    // No se vuelve a marcar ni se libera en pasadas posteriores.
    env.clock.advance(DAY);
    expect(await env.container.services.transfers.syncPending()).toBe(0);
    expect((await wallet(c.session.userId)).heldMinor).toBe(5_000_000n + fee);
  });

  it('Mono caído > 24 h: también se escala a revisión manual sin liberar', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('PROVIDER_ERROR', 'timeout', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-down-1');
    mono.down = true;
    env.clock.advance(25 * 60 * 60 * 1000);
    await env.container.services.transfers.syncPending();
    expect(await txnOf(tr.body.id)).toMatchObject({ status: 'pending', flagged: true });
    expect((await wallet(c.session.userId)).heldMinor).toBeGreaterThan(0n);
  });

  it('webhook `successful` completa una txn pending marcada ambigua', async () => {
    const c = await fundedUser(env, 20_000_000n);
    breakCreateTransfer(new AppError('PROVIDER_ERROR', 'timeout', { provider: 'mono' }));
    const tr = await sendTransfer(c, 'amb-wh-ok-1');
    const txnId = tr.body.id as string;
    expect((await txnOf(txnId)).failureReason).toBe(AMBIGUOUS_PROVIDER_REASON);

    const res = await webhook({ event: 'outgoing_transfer.successful', data: { id: 'bbtrf_late_1', external_id: txnId, state: 'successful' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ matched: true });
    const txn = await txnOf(txnId);
    expect(txn).toMatchObject({ status: 'completed', failureReason: null, providerRef: 'bbtrf_late_1' });
    expect((await wallet(c.session.userId)).heldMinor).toBe(0n);
  });

  it('webhook `failed` NO libera fondos si Mono (GET) dice que sigue en curso', async () => {
    const c = await fundedUser(env, 20_000_000n);
    const tr = await sendTransfer(c, 'wh-fail-forged-1');
    const txnId = tr.body.id as string;
    const ref = (await txnOf(txnId)).providerRef!;
    const fee = BigInt(env.container.config.TRANSFER_FEE_MINOR);

    // Estado real en Mono: sent_to_breb_provider (no failed). El payload afirma failed (replay/forjado/fuera de orden).
    const res = await webhook({ event: 'outgoing_transfer.failed', data: { id: ref, external_id: txnId, state: 'failed', state_reason: 'tx_breb_timeout' } });
    expect(res.statusCode).toBe(200);
    expect((await txnOf(txnId)).status).toBe('pending');
    expect((await wallet(c.session.userId)).heldMinor).toBe(5_000_000n + fee);

    // Cuando Mono confirma el fallo real, el mismo webhook sí libera.
    mono.setTransferState(ref, 'failed', 'tx_breb_timeout');
    await webhook({ event: 'outgoing_transfer.failed', data: { id: ref, external_id: txnId, state: 'failed', state_reason: 'tx_breb_timeout' } });
    expect((await txnOf(txnId)).status).toBe('failed');
    expect(await wallet(c.session.userId)).toMatchObject({ availableMinor: 20_000_000n, heldMinor: 0n });
  });

  it('webhook `failed` con Mono inalcanzable: no libera (syncPending reconcilia luego)', async () => {
    const c = await fundedUser(env, 20_000_000n);
    const tr = await sendTransfer(c, 'wh-fail-down-1');
    const txnId = tr.body.id as string;
    const ref = (await txnOf(txnId)).providerRef!;
    mono.setTransferState(ref, 'failed', 'tx_breb_timeout');
    mono.down = true;
    mono.getOutgoingTransfer = async () => {
      throw new AppError('PROVIDER_ERROR', 'Mono (mock) caído', { provider: 'mono' });
    };
    await webhook({ event: 'outgoing_transfer.failed', data: { id: ref, external_id: txnId, state: 'failed' } });
    expect((await txnOf(txnId)).status).toBe('pending');
    expect((await wallet(c.session.userId)).heldMinor).toBeGreaterThan(0n);
  });

  describe('Neo Empresas · sendBreb', () => {
    async function approvedBusiness() {
      const now = env.container.deps.clock.now();
      const user: User = {
        id: newId('usr', now),
        phone: `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
        email: 'tesoreria@ambiguos.co',
        firstName: 'Ambiguos SAS',
        lastName: '',
        country: 'CO',
        accountType: 'business',
        kycStatus: 'approved',
        tier: 'full',
        phoneVerifiedAt: now,
        emailVerifiedAt: now,
        business: {
          legalName: 'Ambiguos SAS',
          nit: '901999888',
          representativeName: 'Rep Legal',
          city: 'Bogotá',
          status: 'approved',
          features: { receiveBreb: true, sendBreb: true, issueCards: true },
        },
        createdAt: now,
        updatedAt: now,
      };
      await env.container.deps.repos.users.create(user);
      await env.container.services.ledger.credit(user.id, 'COP', 10_000_000n, `seed-${user.id}`, 'fx_clearing');
      const session = await env.container.services.auth.issueWebSession(user);
      return { user, token: session.accessToken };
    }

    async function send(token: string, key: string) {
      const auth = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
      const otp = await env.app.inject({ method: 'POST', url: '/v1/business/transfers/otp', headers: auth, payload: '{}' });
      expect(otp.statusCode).toBe(200);
      const targetId = [...mono.targetsById.keys()][0]!;
      return env.app.inject({
        method: 'POST',
        url: '/v1/business/transfers/send',
        headers: auth,
        payload: JSON.stringify({
          targetKey: '@panaderialapaz',
          targetId,
          holderName: 'Panadería La Paz SAS',
          amountMinor: 3_000_000,
          otpId: otp.json().otpId,
          code: '123456',
          idempotencyKey: key,
        }),
      });
    }

    it('error ambiguo: hold intacto, txn pending (no failed) y se concilia por external_id', async () => {
      const biz = await approvedBusiness();
      const original = breakCreateTransfer(new AppError('PROVIDER_ERROR', 'Mono no está respondiendo', { provider: 'mono' }));
      const res = await send(biz.token, 'biz-amb-key-1');
      expect(res.statusCode).toBe(200);
      expect(res.json().status).toBe('pending');
      const txnId = res.json().id as string;
      expect((await txnOf(txnId)).failureReason).toBe(AMBIGUOUS_PROVIDER_REASON);
      expect(await wallet(biz.user.id)).toMatchObject({ balanceMinor: 10_000_000n, availableMinor: 7_000_000n, heldMinor: 3_000_000n });

      // Mono sí lo ejecutó → el reconciliador liquida.
      mono.createOutgoingTransfer = original;
      const created = await mono.createOutgoingTransfer({
        targetId: [...mono.targetsById.keys()][0]!,
        amountMinor: 3_000_000n,
        externalId: txnId,
        idempotencyKey: 'x-biz-amb-1',
      });
      mono.setTransferState(created.transferId, 'successful');
      await env.container.services.transfers.syncPending();
      expect((await txnOf(txnId)).status).toBe('completed');
      expect(await wallet(biz.user.id)).toMatchObject({ balanceMinor: 7_000_000n, heldMinor: 0n });
    });

    it('rechazo definitivo (422): libera el hold y la txn queda failed', async () => {
      const biz = await approvedBusiness();
      breakCreateTransfer(new AppError('VALIDATION_ERROR', 'Datos rechazados por Mono (HTTP 422)', { provider: 'mono', status: 422 }));
      const res = await send(biz.token, 'biz-def-key-1');
      expect(res.statusCode).toBe(400);
      expect(await wallet(biz.user.id)).toMatchObject({ balanceMinor: 10_000_000n, availableMinor: 10_000_000n, heldMinor: 0n });
      const list = await env.container.deps.repos.transactions.listByUser(biz.user.id, { limit: 10 });
      expect(list.filter((t) => t.type === 'transfer').map((t) => t.status)).toEqual(['failed']);
    });
  });
});

describe('Dispersión COP de Empresas (createBusinessDispersion): excepción del dispersor tras el hold', () => {
  async function setup(disperseCop: (input: { idempotencyKey: string }) => Promise<unknown>) {
    const env = await makeEnv();
    (env.container.deps as { copDispersor: unknown }).copDispersor = { providerId: 'foxbit', configured: true, disperseCop };
    const now = env.container.deps.clock.now();
    const user: User = {
      id: newId('usr', now),
      phone: `+57300${Math.floor(1000000 + Math.random() * 8999999)}`,
      email: 'disp@empresa.co',
      firstName: 'Disp SAS',
      lastName: '',
      country: 'CO',
      accountType: 'business',
      kycStatus: 'approved',
      tier: 'full',
      phoneVerifiedAt: now,
      emailVerifiedAt: now,
      business: { legalName: 'Disp SAS', nit: '901111222', representativeName: 'Rep', city: 'Bogotá', status: 'approved' },
      createdAt: now,
      updatedAt: now,
    };
    await env.container.deps.repos.users.create(user);
    await env.container.services.ledger.credit(`${user.id}:recaudo`, 'COP', 1_000_000n, 'seed-disp', 'fx_clearing');
    const session = await env.container.services.auth.issueWebSession(user);
    const post = (idempotencyKey: string) =>
      env.app.inject({
        method: 'POST',
        url: '/v1/business/dispersions',
        headers: { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' },
        payload: JSON.stringify({
          destinationAccount: '00123456789',
          destinationHolderName: 'Proveedor SAS',
          amountCopMinor: 250_000,
          idempotencyKey,
        }),
      });
    return { env, user, post, wallet: () => env.container.services.ledger.wallet(`${user.id}:recaudo`, 'COP') };
  }

  it('error AMBIGUO: hold intacto, dispersión pending + flagged, con auditoría y sin re-dispersar al reintentar', async () => {
    let calls = 0;
    const { env, user, post, wallet } = await setup(async () => {
      calls++;
      throw new AppError('PROVIDER_ERROR', 'timeout dispersor', { provider: 'foxbit' });
    });
    try {
      const res = await post('disp-amb-key-0001');
      expect(res.statusCode).toBe(200);
      const view = res.json();
      expect(view).toMatchObject({ status: 'pending', failureReason: AMBIGUOUS_PROVIDER_REASON });

      const w = await wallet();
      expect(w).toMatchObject({ balanceMinor: 1_000_000n, availableMinor: 750_000n, heldMinor: 250_000n });
      const txn = (await env.container.deps.repos.transactions.byId(view.transactionId))!;
      expect(txn).toMatchObject({ status: 'pending', flagged: true, failureReason: AMBIGUOUS_PROVIDER_REASON });

      const audits = await env.container.deps.repos.audit.list();
      expect(audits.some((a) => a.action === 'business.cop_dispersion_ambiguous' && a.actor.id === user.id)).toBe(true);

      // Reintento con la misma clave: no se vuelve a llamar al dispersor ni se duplica la retención.
      const again = await post('disp-amb-key-0001');
      expect(again.json().id).toBe(view.id);
      expect(calls).toBe(1);
      expect((await wallet()).heldMinor).toBe(250_000n);

      // El reconciliador de transferencias Mono ignora estas txn (conciliación manual).
      await env.container.services.transfers.syncPending();
      expect((await env.container.deps.repos.transactions.byId(view.transactionId))!.status).toBe('pending');
      expect((await wallet()).heldMinor).toBe(250_000n);
    } finally {
      await env.close();
    }
  });

  it('error DEFINITIVO de validación: libera el hold y registra la dispersión como failed', async () => {
    const { env, post, wallet } = await setup(async () => {
      throw new AppError('VALIDATION_ERROR', 'Cuenta destino inválida', { status: 422 });
    });
    try {
      const res = await post('disp-def-key-0001');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'failed', failureReason: 'Cuenta destino inválida' });
      expect(await wallet()).toMatchObject({ balanceMinor: 1_000_000n, availableMinor: 1_000_000n, heldMinor: 0n });
    } finally {
      await env.close();
    }
  });
});
