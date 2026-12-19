import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeEnv, registerUser, type TestEnv } from './helpers.js';

describe('Card & Bre-B lifecycle endpoints', () => {
  let env: TestEnv;
  beforeEach(async () => {
    env = await makeEnv();
  });
  afterEach(() => env.close());

  it('keeps the previous Bre-B key when regenerating fails at the provider', async () => {
    const c = await registerUser(env, { firstName: 'Lina', lastName: 'Gómez' });
    const user = (await env.container.deps.repos.users.byId(c.session.userId))!;
    user.kycStatus = 'approved';
    await env.container.deps.repos.users.update(user);

    const created = await c.signed('POST', '/v1/breb/key', {});
    expect(created.status).toBe(200);

    const coinsenda = env.container.deps.coinsenda as { createBrebKey: (...a: unknown[]) => Promise<unknown> };
    const original = coinsenda.createBrebKey;
    coinsenda.createBrebKey = async () => {
      throw new Error('provider down');
    };
    const failed = await c.signed('PUT', '/v1/breb/key', {});
    expect(failed.status).toBeGreaterThanOrEqual(400);
    coinsenda.createBrebKey = original;

    const after = await c.call('GET', '/v1/breb/key');
    expect(after.status).toBe(200);
    expect(after.body.alias).toBe(created.body.alias);

    const changed = await c.signed('PUT', '/v1/breb/key', {});
    expect(changed.status).toBe(200);
    expect(changed.body.alias).not.toBe(created.body.alias);
    const current = await c.call('GET', '/v1/breb/key');
    expect(current.body.alias).toBe(changed.body.alias);
  });

  it('allows user to manage Bre-B keys and cards with proper authorization', async () => {
    // 1. Registro con KYC aprobado
    const c = await registerUser(env, { firstName: 'Carlos', lastName: 'Pérez' });
    const user = (await env.container.deps.repos.users.byId(c.session.userId))!;
    user.kycStatus = 'approved';
    await env.container.deps.repos.users.update(user);

    // 2. Bre-B Key: crear llave genérica del sistema (ignora preferredAlias si viniera)
    const createKeyRes = await c.signed('POST', '/v1/breb/key', {});
    expect(createKeyRes.status).toBe(200);
    expect(createKeyRes.body.alias).toMatch(/^@cuypay\d{6}$/);

    // Regenerar llave genérica del sistema
    const changeKeyRes = await c.signed('PUT', '/v1/breb/key', {});
    expect(changeKeyRes.status).toBe(200);
    expect(changeKeyRes.body.alias).toMatch(/^@cuypay\d{6}$/);
    expect(changeKeyRes.body.alias).not.toBe(createKeyRes.body.alias);

    // 3. Tarjetas: listar (inicialmente vacío)
    const listCardsRes = await c.call('GET', '/v1/cards');
    expect(listCardsRes.status).toBe(200);
    expect(listCardsRes.body.items).toEqual([]);

    // 4. Emitir tarjeta virtual
    const issueRes = await c.signed('POST', '/v1/cards/virtual', { label: 'Mi Tarjeta Neo' });
    expect(issueRes.status).toBe(201);
    const card = issueRes.body;
    expect(card.id).toBeDefined();
    expect(card.status).toBe('active');
    expect(card.label).toBe('Mi Tarjeta Neo');
    expect(card.lastFour).toBe('4242');

    // 5. Look-URL
    const lookRes = await c.call('GET', `/v1/cards/${card.id}/look-url`);
    expect(lookRes.status).toBe(200);
    expect(lookRes.body.url).toContain('look');

    // 6. Congelar tarjeta
    const freezeRes = await c.signed('PUT', `/v1/cards/${card.id}/status`, { state: 'frozen' });
    expect(freezeRes.status).toBe(200);
    expect(freezeRes.body.status).toBe('frozen');

    // 7. Renombrar
    const renameRes = await c.call('PUT', `/v1/cards/${card.id}/label`, { label: 'Tarjeta Viajes' });
    expect(renameRes.status).toBe(200);
    expect(renameRes.body.label).toBe('Tarjeta Viajes');

    // 8. Apple Pay tokenize
    // Reactivar primero
    await c.signed('PUT', `/v1/cards/${card.id}/status`, { state: 'active' });

    const applePayRes = await c.signed('POST', `/v1/cards/${card.id}/apple-pay/tokenize`, {
      certificates: ['cert1', 'cert2'],
      nonce: 'nonce123',
      nonceSignature: 'sig123',
    });
    expect(applePayRes.status).toBe(200);
    expect(applePayRes.body.activationData).toBeDefined();

    // 9. /me/security endpoint
    const secRes = await c.call('GET', '/v1/me/security');
    expect(secRes.status).toBe(200);
    expect(secRes.body.autoLockSeconds).toBe(60);

    // 10. Eliminar llave Bre-B
    const delKeyRes = await c.signed('DELETE', '/v1/breb/key', {});
    expect(delKeyRes.status).toBe(204);
  });

  it('syncs card lastFour and brand automatically when initially stored as 0000', async () => {
    const c = await registerUser(env, { firstName: 'Bryan', lastName: 'Ortiz' });
    const user = (await env.container.deps.repos.users.byId(c.session.userId))!;
    user.kycStatus = 'approved';
    await env.container.deps.repos.users.update(user);

    const issueRes = await c.signed('POST', '/v1/cards/virtual', { label: 'CuyPay Virtual' });
    expect(issueRes.status).toBe(201);
    const created = (await env.container.deps.repos.cards.byId(issueRes.body.id))!;
    created.lastFour = '0000';
    created.brand = 'Mastercard';
    await env.container.deps.repos.cards.update(created);

    env.container.deps.coinsenda.getProviderCards = async () => [
      {
        providerCardId: created.providerCardId,
        lastFour: '6187',
        brand: 'Visa',
        status: 'active',
        label: 'CuyPay Virtual',
      },
    ];

    const listRes = await c.call('GET', '/v1/cards');
    expect(listRes.status).toBe(200);
    expect(listRes.body.items[0].lastFour).toBe('6187');
    expect(listRes.body.items[0].brand).toBe('Visa');
  });

  it('permite cancelar una tarjeta y crear una nueva, asignando titulares individuales por usuario desde Sumsub', async () => {
    const userAClient = await registerUser(env, { firstName: 'Bryan', lastName: 'Ortiz', phone: '+573154103795' });
    const userBClient = await registerUser(env, { firstName: 'Camila', lastName: 'Rojas', phone: '+573009998877' });

    for (const cl of [userAClient, userBClient]) {
      // Inicia KYC para registrar el applicant en Sumsub y aprueba el usuario
      const kycTok = await cl.call('POST', '/v1/kyc/sumsub/token');
      expect(kycTok.status).toBe(200);
      const u = (await env.container.deps.repos.users.byId(cl.session.userId))!;
      u.kycStatus = 'approved';
      await env.container.deps.repos.users.update(u);
    }

    // Usuario A emite tarjeta 1
    const cardA1Res = await userAClient.signed('POST', '/v1/cards/virtual', { label: 'Tarjeta A1' });
    expect(cardA1Res.status).toBe(201);
    expect(cardA1Res.body.holderName).toBe('Bryan Ortiz');

    // Cancelar tarjeta A1 y crear inmediatamente una nueva tarjeta A2
    const cancelRes = await userAClient.signed('PUT', `/v1/cards/${cardA1Res.body.id}/status`, { state: 'canceled' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.status).toBe('canceled');

    const cardA2Res = await userAClient.signed('POST', '/v1/cards/virtual', { label: 'Tarjeta A2 Nueva' });
    expect(cardA2Res.status).toBe(201);
    expect(cardA2Res.body.id).not.toBe(cardA1Res.body.id);
    expect(cardA2Res.body.status).toBe('active');
    expect(cardA2Res.body.holderName).toBe('Bryan Ortiz');

    // Usuario B emite su propia tarjeta y queda a nombre de Camila Rojas, nunca de Bryan Ortiz
    const cardBRes = await userBClient.signed('POST', '/v1/cards/virtual', { label: 'Tarjeta Camila' });
    expect(cardBRes.status).toBe(201);
    expect(cardBRes.body.holderName).toBe('Camila Rojas');

    const storedCardA2 = (await env.container.deps.repos.cards.byId(cardA2Res.body.id))!;
    const storedCardB = (await env.container.deps.repos.cards.byId(cardBRes.body.id))!;
    expect(storedCardA2.providerCardHolderId).toBeTruthy();
    expect(storedCardB.providerCardHolderId).toBeTruthy();
    expect(storedCardA2.providerCardHolderId).not.toBe(storedCardB.providerCardHolderId);
  });

  it('permite actualizar correo y celular con PUT /v1/me (nombre bloqueado tras KYC) y regenera el CardHolder al reemplazar la tarjeta', async () => {
    // Dos usuarios legacy registrados con el correo placeholder 'usuario@cuypay.com' no colisionan
    const legacy1 = await registerUser(env, {
      firstName: 'Usuario',
      lastName: 'CuyPay',
      email: 'usuario@cuypay.com',
      phone: '+573005182067',
    });
    const legacy2 = await registerUser(env, {
      firstName: 'Usuario',
      lastName: 'CuyPay',
      email: 'usuario@cuypay.com',
      phone: '+573005182068',
    });
    const me1 = (await legacy1.call('GET', '/v1/me')).body;
    const me2 = (await legacy2.call('GET', '/v1/me')).body;
    expect(me1.email).toMatch(/@pendiente\.neolatam\.com$/);
    expect(me2.email).toMatch(/@pendiente\.neolatam\.com$/);
    expect(me1.email).not.toBe(me2.email);

    const u1 = (await env.container.deps.repos.users.byId(legacy1.session.userId))!;
    u1.kycStatus = 'approved';
    await env.container.deps.repos.users.update(u1);

    // Emitir tarjeta inicial (antes de actualizar perfil)
    const oldCardRes = await legacy1.signed('POST', '/v1/cards/virtual', { label: 'CuyPay Virtual' });
    expect(oldCardRes.status).toBe(201);
    const oldStoredCard = (await env.container.deps.repos.cards.byId(oldCardRes.body.id))!;

    // Rechaza guardar usuario@cuypay.com como correo real
    const badEmailRes = await legacy1.call('PUT', '/v1/me', { email: 'usuario@cuypay.com' });
    expect(badEmailRes.status).toBe(400);

    // Con KYC aprobado el nombre queda bloqueado (viene del documento verificado por Sumsub)
    const lockedRes = await legacy1.call('PUT', '/v1/me', { firstName: 'Andrés', lastName: 'Martínez' });
    expect(lockedRes.status).toBe(403);
    expect(lockedRes.body.error.code).toBe('IDENTITY_LOCKED');

    // Actualiza datos de contacto reales (correo y celular donde llegan códigos de Apple Pay)
    const updateRes = await legacy1.call('PUT', '/v1/me', {
      email: 'andres.martinez@gmail.com',
      phone: '+573154103799',
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body).toMatchObject({
      firstName: 'Usuario',
      lastName: 'CuyPay',
      email: 'andres.martinez@gmail.com',
      phone: '+573154103799',
      identityLocked: true,
    });

    // Cancela tarjeta anterior y emite una nueva tarjeta vinculada al correo y celular reales
    const cancelRes = await legacy1.signed('PUT', `/v1/cards/${oldCardRes.body.id}/status`, { state: 'canceled' });
    expect(cancelRes.status).toBe(200);

    const newCardRes = await legacy1.signed('POST', '/v1/cards/virtual', { label: 'CuyPay Virtual' });
    expect(newCardRes.status).toBe(201);
    expect(newCardRes.body.holderName).toBe('Usuario CuyPay');

    const newStoredCard = (await env.container.deps.repos.cards.byId(newCardRes.body.id))!;
    expect(newStoredCard.providerCardHolderId).toBeTruthy();
    expect(newStoredCard.providerCardHolderId).not.toBe(oldStoredCard.providerCardHolderId);
  });

  it('gestiona el bolsillo de tarjeta (recarga desde Bre-B, retiro a principal, compras, reemplazo y devolución)', async () => {
    const { fundedUser } = await import('./helpers.js');
    // Usuario con $100.000 COP ($100.000 * 100 = 10_000_000 minor) en su cuenta principal Bre-B
    const c = await fundedUser(env, 10_000_000n, {
      firstName: 'Bryan',
      lastName: 'Ortiz',
      email: 'bryan.pocket@gmail.com',
      phone: '+573154103795',
    });

    // 1. Emitir tarjeta virtual -> bolsillo inicia en $0 COP
    const issueRes = await c.signed('POST', '/v1/cards/virtual', { label: 'CuyPay Virtual' });
    expect(issueRes.status).toBe(201);
    const card1 = issueRes.body;
    expect(card1.balanceMinor).toBe(0);
    expect(card1.availableMinor).toBe(0);

    const pocketInit = await c.call('GET', '/v1/cards/pocket');
    expect(pocketInit.status).toBe(200);
    expect(pocketInit.body).toEqual({
      currency: 'COP',
      balanceMinor: 0,
      availableMinor: 0,
      mainAvailableMinor: 10_000_000,
    });

    // 2. Rechaza recarga superior al saldo principal Bre-B
    const overFund = await c.signed('POST', `/v1/cards/${card1.id}/fund`, {
      amountMinor: 15_000_000,
      idempotencyKey: 'idem_over_fund_1234',
    });
    expect(overFund.status).toBe(422);
    expect(overFund.body.error.code).toBe('INSUFFICIENT_FUNDS');

    // 3. Recarga $45.000 COP (4_500_000 minor) sin costo y verifica idempotencia
    const fundRes = await c.signed('POST', `/v1/cards/${card1.id}/fund`, {
      amountMinor: 4_500_000,
      idempotencyKey: 'idem_fund_45k_0001',
    });
    expect(fundRes.status).toBe(200);
    expect(fundRes.body.pocketBalanceMinor).toBe(4_500_000);
    expect(fundRes.body.mainAvailableMinor).toBe(5_500_000);
    expect(fundRes.body.card.availableMinor).toBe(4_500_000);
    expect(fundRes.body.transaction).toMatchObject({
      type: 'card_pocket',
      direction: 'out',
      amountMinor: 4_500_000,
      feeMinor: 0,
      status: 'completed',
    });

    // Replay idempotente no duplica el cargo
    const fundReplay = await c.signed('POST', `/v1/cards/${card1.id}/fund`, {
      amountMinor: 4_500_000,
      idempotencyKey: 'idem_fund_45k_0001',
    });
    expect(fundReplay.status).toBe(200);
    expect(fundReplay.body.transaction.id).toBe(fundRes.body.transaction.id);
    expect(fundReplay.body.mainAvailableMinor).toBe(5_500_000);

    // Verifica que el gateway mock registró la transferencia interna y actualizó el tope de gasto
    const storedCard1 = (await env.container.deps.repos.cards.byId(card1.id))!;
    expect(env.coinsenda.cardPocketTransfers).toHaveLength(1);
    expect(env.coinsenda.cardPocketTransfers[0]).toMatchObject({
      direction: 'to_card',
      amountMinor: 4_500_000n,
    });
    expect(env.coinsenda.cardSpendingLimits.get(storedCard1.providerCardId)).toBe(4_500_000n);

    // 4. Retirar $15.000 COP (1_500_000 minor) de vuelta al saldo principal Bre-B
    const withdrawRes = await c.signed('POST', `/v1/cards/${card1.id}/withdraw`, {
      amountMinor: 1_500_000,
      idempotencyKey: 'idem_withdraw_15k_1',
    });
    expect(withdrawRes.status).toBe(200);
    expect(withdrawRes.body.pocketBalanceMinor).toBe(3_000_000);
    expect(withdrawRes.body.mainAvailableMinor).toBe(7_000_000);
    expect(withdrawRes.body.transaction).toMatchObject({
      type: 'card_pocket',
      direction: 'in',
      amountMinor: 1_500_000,
      feeMinor: 0,
      status: 'completed',
    });

    // 5. Simular una compra con tarjeta de $12.000 COP (1_200_000 minor) y sincronizar poller
    env.coinsenda.simulateCardPurchase({
      providerCardId: storedCard1.providerCardId,
      amountMinor: 1_200_000n,
      merchantName: 'Spotify Colombia',
    });
    const synced = await env.container.services.cards.syncPurchases();
    expect(synced).toBe(1);

    const afterPurchaseCards = await c.call('GET', '/v1/cards');
    expect(afterPurchaseCards.body.items[0].availableMinor).toBe(1_800_000);

    const txPage = await c.call('GET', '/v1/transactions?limit=10');
    expect(txPage.body.items.some((t: any) => t.type === 'card_purchase' && t.title === 'Spotify Colombia' && t.amountMinor === 1_200_000)).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any

    // La conciliación de tesorería permanece 100% cuadrada sin quiebres
    const recon = await env.container.services.admin.treasury.reconcile(null, 'card_pocket_test');
    expect(recon.status).toBe('ok');
    expect(recon.breaks).toEqual([]);

    // 6. Reemplazar: primero se emite la nueva y luego se elimina la anterior conservando el bolsillo
    const card2Res = await c.signed('POST', '/v1/cards/virtual', { label: 'Neo Nueva' });
    expect(card2Res.status).toBe(201);
    expect(card2Res.body.availableMinor).toBe(1_800_000);
    const cancelKeepRes = await c.signed('PUT', `/v1/cards/${card1.id}/status`, {
      state: 'canceled',
      preservePocket: true,
    });
    expect(cancelKeepRes.status).toBe(200);
    expect((await c.call('GET', '/v1/cards/pocket')).body.availableMinor).toBe(1_800_000);

    // 7. Regla: no se puede eliminar la ÚLTIMA tarjeta con saldo en el bolsillo
    const blocked = await c.signed('PUT', `/v1/cards/${card2Res.body.id}/status`, { state: 'canceled' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.details.reason).toBe('card_pocket_not_empty');
    expect((await c.call('GET', '/v1/cards')).body.items.some((x: any) => x.id === card2Res.body.id && x.status !== 'canceled')).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any

    // Pasa el saldo a la cuenta principal y ahora sí puede eliminarla
    const drain = await c.signed('POST', `/v1/cards/${card2Res.body.id}/withdraw`, {
      amountMinor: 1_800_000,
      idempotencyKey: 'idem_withdraw_all_before_delete',
    });
    expect(drain.status).toBe(200);
    const cancelRefundRes = await c.signed('PUT', `/v1/cards/${card2Res.body.id}/status`, { state: 'canceled' });
    expect(cancelRefundRes.status).toBe(200);

    const finalWallets = await c.call('GET', '/v1/wallets');
    const copWallet = finalWallets.body.items.find((w: any) => w.currency === 'COP'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(copWallet.availableMinor).toBe(8_800_000); // $70.000 + $18.000 retirados = $88.000 COP
  });

  it('retira llaves Bre-B previas, genera siempre llaves genéricas por el sistema (ignorando personalizadas) y sincroniza depósitos', async () => {
    const c = await registerUser(env, { firstName: 'Bryan', lastName: 'Ortiz', phone: '+573154103792' });
    const user = (await env.container.deps.repos.users.byId(c.session.userId))!;
    user.kycStatus = 'approved';
    await env.container.deps.repos.users.update(user);

    // Simula llave legada en estado 'blocked' (previa a 'replaced')
    await env.container.deps.repos.brebKeys.create({
      id: 'brk_legacy_blocked',
      userId: user.id,
      type: 'alias',
      alias: '@xatechservicold999',
      status: 'blocked',
      holderName: 'Bryan Ortiz',
      providerKeyId: 'dp_legacy_old',
      createdAt: new Date(Date.now() - 60_000),
    });

    const blockedAttempt = await c.signed('POST', '/v1/breb/key', {});
    expect(blockedAttempt.status).toBe(409); // bloqueada legada aún figuraba hasta eliminarla

    // 1. Elimina todas las llaves previas de golpe y verifica que GET /v1/breb/key devuelva 404 inmediato y DELETE repetido sea 204
    const delRes = await c.signed('DELETE', '/v1/breb/key', {});
    expect(delRes.status).toBe(204);
    const afterDel = await c.call('GET', '/v1/breb/key');
    expect(afterDel.status).toBe(404);
    const secondDel = await c.signed('DELETE', '/v1/breb/key', {});
    expect(secondDel.status).toBe(204);

    // 2. Crea llave genérica automática por el sistema (incluso si un cliente enviara preferredAlias personalizado, lo ignora)
    const firstGeneric = await c.signed('POST', '/v1/breb/key', { preferredAlias: '@xatechservicbryan039' });
    expect(firstGeneric.status).toBe(200);
    expect(firstGeneric.body.alias).toMatch(/^@cuypay\d{6}$/);
    expect(firstGeneric.body.alias).not.toBe('@xatechservicbryan039');
    expect(firstGeneric.body.status).toBe('active');

    // 3. En modo live también genera siempre una llave genérica corporativa por el sistema al regenerar con PUT /v1/breb/key
    const prevMode = env.container.deps.config.PROVIDERS_MODE;
    env.container.deps.config.PROVIDERS_MODE = 'live';
    try {
      const liveGeneric = await c.signed('PUT', '/v1/breb/key', {});
      expect(liveGeneric.status).toBe(200);
      expect(liveGeneric.body.alias).toMatch(/^@xatechservic\d{6}$/);
      expect(liveGeneric.body.status).toBe('active');
    } finally {
      env.container.deps.config.PROVIDERS_MODE = prevMode;
    }

    // 4. Registra token APNs del dispositivo
    const pushRes = await c.call('POST', '/v1/me/push-token', {
      token: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
      environment: 'production',
    });
    expect(pushRes.status).toBe(200);
    expect(pushRes.body).toEqual({ registered: true });

    // 5. Simula depósito entrante con remitente y verifica que GET /v1/wallets?sync=1 lo acredite automáticamente
    const storedKey = (await env.container.deps.repos.brebKeys.byUser(c.session.userId))!;
    env.coinsenda.simulateDeposit({
      providerKeyId: storedKey.providerKeyId,
      amountMinor: 5_000_000n,
      payerName: 'Laura Valentina Ruiz',
    });

    const syncedWallets = await c.call('GET', '/v1/wallets?sync=1');
    expect(syncedWallets.status).toBe(200);
    const cop = syncedWallets.body.items.find((w: any) => w.currency === 'COP'); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(cop.availableMinor).toBe(5_000_000);

    const txRes = await c.call('GET', '/v1/transactions?limit=5');
    expect(txRes.status).toBe(200);
    expect(txRes.body.items[0]).toMatchObject({
      type: 'deposit',
      direction: 'in',
      amountMinor: 5_000_000,
      title: 'Laura Valentina Ruiz',
    });
  });
});
