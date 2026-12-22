import { afterEach, describe, expect, it } from 'vitest';
import { newId } from '../src/lib/clock.js';
import { hashPassword } from '../src/lib/password.js';
import { seedAppReviewAccount } from '../src/scripts/seed-app-review.js';
import { makeEnv, type TestEnv } from './helpers.js';

describe('Eliminación de cuenta in-app (Apple 5.1.1(v)) y cuenta aislada Apple App Review', () => {
  let env: TestEnv | null = null;

  afterEach(async () => {
    if (env) {
      await env.close();
      env = null;
    }
  });

  it('exige sin alertas de cumplimiento, contraseña y saldo $0; revoca accesos/Bre-B/tarjetas, conserva identidad por 10 años y bloquea re-registro', async () => {
    env = await makeEnv();
    const now = env.container.deps.clock.now();
    const phone = '+573105551122';
    const email = 'cliente.cierre@neolatam.com';
    const password = 'MiPasswordSeguro2026!';
    const user = {
      id: newId('usr', now),
      phone,
      email,
      firstName: 'Sofía',
      lastName: 'Vargas',
      country: 'CO' as const,
      accountType: 'person' as const,
      kycStatus: 'approved' as const,
      tier: 'full' as const,
      passwordHash: await hashPassword(password),
      phoneVerifiedAt: now,
      emailVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    await env.container.deps.repos.users.create(user);
    await env.container.deps.repos.brebKeys.create({
      id: newId('brk', now),
      userId: user.id,
      type: 'alias',
      alias: '@XTSOFIA26',
      status: 'active',
      holderName: 'Sofía Vargas',
      providerKeyId: 'app_review_test_key',
      provider: 'mono',
      createdAt: now,
    });
    const session = await env.container.services.auth.issueWebSession(user);
    const headers = { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' };

    // 1) Si tiene una alerta de cumplimiento abierta (SARLAFT), NO puede autocerrar la cuenta.
    const alertId = newId('alr', now);
    await env.container.deps.repos.alerts.create({
      id: alertId,
      type: 'aml_hit',
      severity: 'high',
      customerId: user.id,
      transactionId: null,
      description: 'Revisión SARLAFT abierta',
      uiafSuggested: true,
      reportToUiaf: false,
      status: 'open',
      resolution: null,
      resolutionNote: null,
      createdAt: now,
      resolvedAt: null,
      resolvedBy: null,
    });
    const underReview = await env.app.inject({
      method: 'POST',
      url: '/v1/me/delete',
      headers,
      payload: JSON.stringify({ password }),
    });
    expect(underReview.statusCode).toBe(403);
    expect(underReview.json().error.details.code).toBe('ACCOUNT_UNDER_COMPLIANCE_REVIEW');

    // Al resolver la alerta, valida contraseña y saldo $0.
    const resolvedAlert = await env.container.deps.repos.alerts.byId(alertId);
    resolvedAlert!.status = 'resolved';
    resolvedAlert!.resolvedAt = now;
    await env.container.deps.repos.alerts.update(resolvedAlert!);

    await env.container.services.ledger.credit(user.id, 'COP', 10_000_00n, 'txn_fund_test');
    const wrongPass = await env.app.inject({
      method: 'POST',
      url: '/v1/me/delete',
      headers,
      payload: JSON.stringify({ password: 'WrongPassword99!' }),
    });
    expect(wrongPass.statusCode).toBe(401);

    const hasBalance = await env.app.inject({
      method: 'POST',
      url: '/v1/me/delete',
      headers,
      payload: JSON.stringify({ password }),
    });
    expect(hasBalance.statusCode).toBe(409);
    expect(hasBalance.json().error.details.code).toBe('ACCOUNT_HAS_BALANCE');

    // 2) Al dejar el saldo en $0, permite cerrar definitivamente la cuenta conservando identidad e historial por 10 años.
    await env.container.services.ledger.hold(user.id, 'COP', 10_000_00n, 'txn_drain_test');
    await env.container.services.ledger.settleHold(user.id, 'COP', 10_000_00n, 0n, 'txn_drain_test');

    const delRes = await env.app.inject({
      method: 'POST',
      url: '/v1/me/delete',
      headers,
      payload: JSON.stringify({ password, reason: 'Ya no necesito la cuenta' }),
    });
    expect(delRes.statusCode).toBe(200);
    const delBody = delRes.json();
    expect(delBody.deleted).toBe(true);
    expect(delBody.closed).toBe(true);
    expect(typeof delBody.retentionUntil).toBe('string');

    // 3) El access token anterior, refresh token y llave Bre-B quedan revocados al instante.
    const meAfter = await env.app.inject({ method: 'GET', url: '/v1/me', headers });
    expect(meAfter.statusCode).toBe(401);

    const refreshAfter = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    expect(refreshAfter.statusCode).toBe(401);

    const keysAfter = await env.container.deps.repos.brebKeys.listByUser(user.id);
    expect(keysAfter.every((k) => k.status === 'replaced')).toBe(true);

    // 4) No puede volver a iniciar sesión con el teléfono/contraseña anteriores.
    const loginAfter = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/login/password',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ phone, password }),
    });
    expect(loginAfter.statusCode).toBe(401);

    // 5) NUNCA borra identidad ni historial financiero: conserva nombre, teléfono, correo y retención legal de 10 años.
    const stored = await env.container.deps.repos.users.byId(user.id);
    expect(stored?.deletedAt).toBeTruthy();
    expect(stored?.retentionUntil).toBeTruthy();
    expect(stored!.retentionUntil!.getUTCFullYear()).toBe(now.getUTCFullYear() + 10);
    expect(stored?.firstName).toBe('Sofía');
    expect(stored?.lastName).toBe('Vargas');
    expect(stored?.phone).toBe(phone);
    expect(stored?.email).toBe(email);
    expect(stored?.passwordHash).toBeUndefined();

    // 6) Anti-evasión AML: NO puede re-registrarse con el mismo celular para "reiniciar" su historial.
    const otpReq = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/otp/request',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ phone }),
    });
    expect(otpReq.statusCode).toBe(200);
    const { otpId } = otpReq.json();
    const { generateKeyPairSync } = await import('node:crypto');
    const kp = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const rawPub = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('base64');
    const reReg = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        otpId,
        otpCode: '123456',
        phone,
        email: 'otro.correo@neolatam.com',
        firstName: 'Sofía',
        lastName: 'Vargas',
        country: 'CO',
        deviceName: 'iPhone Nuevo',
        devicePublicKey: rawPub,
        password: 'OtraPassword2026!',
      }),
    });
    expect(reReg.statusCode).toBe(403);
    expect(reReg.json().error.details.code).toBe('ACCOUNT_CLOSED');

    // 7) Un operador Admin no puede descongelar/reactivar accidentalmente una cuenta cerrada en retención legal.
    await expect(
      env.container.services.admin.customers.unfreeze(
        {
          admin: {
            id: 'adm_test',
            email: 'admin@neolatam.com',
            name: 'Admin',
            role: 'owner',
            status: 'active',
            passwordHash: '',
            totpSecret: '',
            lastTotpStep: null,
            failedLoginCount: 0,
            lockedUntil: null,
            lastLoginAt: null,
            createdAt: now,
            updatedAt: now,
          },
          ip: '127.0.0.1',
          userAgent: 'vitest',
        },
        user.id,
        'Intento de reactivación',
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('crea cuenta aislada Apple App Review con saldo $0, login directo sin OTP y bloquea proveedores reales', async () => {
    const reviewPhone = '+573009998877';
    const reviewPassword = 'ReviewSafePassword2026!';
    env = await makeEnv({
      APPLE_REVIEW_PHONE: reviewPhone,
      APPLE_REVIEW_PASSWORD: reviewPassword,
      APPLE_REVIEW_EMAIL: 'apple.review@neolatam.com',
    });

    const seeded = await seedAppReviewAccount(env.container);
    expect(seeded).not.toBeNull();
    expect(seeded?.isAppReviewAccount).toBe(true);
    expect(seeded?.kycStatus).toBe('approved');

    // Idempotente: volver a llamarla no duplica usuarios ni transacciones.
    const seededAgain = await seedAppReviewAccount(env.container);
    expect(seededAgain?.id).toBe(seeded?.id);

    // Login desde un dispositivo nuevo sin OTP: devuelve sesión directa (no stepUp).
    const loginRes = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/login/password',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({
        phone: reviewPhone,
        password: reviewPassword,
        deviceName: 'iPhone 17 Pro (App Review)',
      }),
    });
    expect(loginRes.statusCode).toBe(200);
    const session = loginRes.json();
    expect(session.accessToken).toBeTruthy();
    expect(session.stepUp).toBeUndefined();
    expect(session.user.kycStatus).toBe('approved');

    const headers = { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' };

    // Saldo real en ledger es $0 (no desbalancea Tesorería), pero tiene historial y llave Bre-B de muestra.
    const walletsRes = await env.app.inject({ method: 'GET', url: '/v1/wallets', headers });
    expect(walletsRes.statusCode).toBe(200);
    const copWallet = walletsRes.json().items.find((w: { currency: string }) => w.currency === 'COP');
    expect(copWallet?.availableMinor ?? 0).toBe(0);

    const txnsRes = await env.app.inject({ method: 'GET', url: '/v1/transactions', headers });
    expect(txnsRes.statusCode).toBe(200);
    expect(txnsRes.json().items.length).toBeGreaterThanOrEqual(3);

    const keyRes = await env.app.inject({ method: 'GET', url: '/v1/breb/key', headers });
    expect(keyRes.statusCode).toBe(200);
    expect(keyRes.json().alias).toBe('@NEOREVIEW');

    // Nunca puede invocar proveedores reales (p. ej. PIX Ia2Pay) desde la cuenta de revisión.
    const pixOrderRes = await env.app.inject({
      method: 'POST',
      url: '/v1/pix/orders',
      headers,
      payload: JSON.stringify({ amountBrlMinor: 1000 }),
    });
    expect(pixOrderRes.statusCode).toBe(403);
    expect(pixOrderRes.json().error.details.code).toBe('APP_REVIEW_SANDBOX_ONLY');
  });
});
