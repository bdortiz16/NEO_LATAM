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

  it('valida contraseña y saldo $0 antes de eliminar la cuenta, revoca sesiones e impide reingreso', async () => {
    env = await makeEnv();
    const now = env.container.deps.clock.now();
    const phone = '+573105551122';
    const password = 'MiPasswordSeguro2026!';
    const user = {
      id: newId('usr', now),
      phone,
      email: 'cliente.cierre@neolatam.com',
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
    const session = await env.container.services.auth.issueWebSession(user);
    const headers = { authorization: `Bearer ${session.accessToken}`, 'content-type': 'application/json' };

    // Con saldo COP > 0, no permite eliminar hasta retirar fondos.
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

    // Al dejar el saldo en $0, permite eliminar permanentemente la cuenta.
    await env.container.services.ledger.hold(user.id, 'COP', 10_000_00n, 'txn_drain_test');
    await env.container.services.ledger.settleHold(user.id, 'COP', 10_000_00n, 0n, 'txn_drain_test');

    const delRes = await env.app.inject({
      method: 'POST',
      url: '/v1/me/delete',
      headers,
      payload: JSON.stringify({ password, reason: 'Ya no necesito la cuenta' }),
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json().deleted).toBe(true);

    // El access token anterior y el refresh token quedan revocados al instante.
    const meAfter = await env.app.inject({ method: 'GET', url: '/v1/me', headers });
    expect(meAfter.statusCode).toBe(401);

    const refreshAfter = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    expect(refreshAfter.statusCode).toBe(401);

    // No puede volver a iniciar sesión con el teléfono/contraseña anteriores (PII anonimizada).
    const loginAfter = await env.app.inject({
      method: 'POST',
      url: '/v1/auth/login/password',
      headers: { 'content-type': 'application/json' },
      payload: JSON.stringify({ phone, password }),
    });
    expect(loginAfter.statusCode).toBe(401);

    // Verifica que quedó registro de auditoría y anonimización.
    const stored = await env.container.deps.repos.users.byId(user.id);
    expect(stored?.deletedAt).toBeTruthy();
    expect(stored?.phone).toBe(`deleted_${user.id}`);
    expect(stored?.email).toBe(`deleted+${user.id}@closed.neolatam.com`);
    expect(stored?.passwordHash).toBeUndefined();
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
