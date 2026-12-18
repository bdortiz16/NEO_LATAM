import { afterEach, describe, expect, it } from 'vitest';
import type { MockOtpSender } from '../src/adapters/otp/sender.js';
import { isScryptHash } from '../src/lib/password.js';
import {
  LOGIN_LOCK_MS,
  LOGIN_MAX_FAILED_ATTEMPTS,
  OTP_SEND_MAX_PER_HOUR,
  OTP_SEND_MIN_INTERVAL_MS,
  STEP_UP_MAX_ATTEMPTS,
} from '../src/services/auth.js';
import { makeEnv, registerUser, type TestClient, type TestEnv } from './helpers.js';

const PIN = '4821';
const PASSWORD = 'Clave-Segura-2026';

let env: TestEnv;
afterEach(async () => {
  await env?.close();
});

async function post(url: string, payload: unknown) {
  const res = await env.app.inject({ method: 'POST', url, payload: payload as object });
  return { status: res.statusCode, body: res.json() };
}

async function phoneOf(c: TestClient) {
  return (await env.container.deps.repos.users.byId(c.session.userId))!.phone;
}

async function userOf(c: TestClient) {
  return (await env.container.deps.repos.users.byId(c.session.userId))!;
}

async function userWithPassword(password = PASSWORD) {
  const c = await registerUser(env);
  const r = await c.call('POST', '/v1/me/password', { newPassword: password });
  expect(r.status).toBe(200);
  return c;
}

const login = (c: TestClient, phone: string, password: string) =>
  post('/v1/auth/login/password', { phone, password, devicePublicKey: c.session.device.publicKeyX963 });

describe('(a) bloqueo por cuenta tras intentos fallidos de contraseña/PIN', () => {
  it(`bloquea ${LOGIN_LOCK_MS / 60_000} min tras ${LOGIN_MAX_FAILED_ATTEMPTS} fallos, incluso con la contraseña correcta; luego se libera`, async () => {
    env = await makeEnv();
    const c = await userWithPassword(PIN);
    const phone = await phoneOf(c);

    for (let i = 1; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) {
      const r = await login(c, phone, '0000');
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('UNAUTHORIZED');
    }
    const locking = await login(c, phone, '0000');
    expect(locking.status).toBe(429);
    expect(locking.body.error.code).toBe('RATE_LIMITED');

    // Con el bloqueo activo ni la contraseña/PIN correcto entra.
    const correctWhileLocked = await login(c, phone, PIN);
    expect(correctWhileLocked.status).toBe(429);

    env.clock.advance(LOGIN_LOCK_MS - 1_000);
    expect((await login(c, phone, PIN)).status).toBe(429);
    env.clock.advance(2_000);
    const ok = await login(c, phone, PIN);
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
  });

  it('el contador se reinicia con un login exitoso', async () => {
    env = await makeEnv();
    const c = await userWithPassword(PIN);
    const phone = await phoneOf(c);
    for (let round = 0; round < 3; round++) {
      for (let i = 1; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) expect((await login(c, phone, '0000')).status).toBe(401);
      expect((await login(c, phone, PIN)).status).toBe(200);
    }
    const u = await userOf(c);
    expect(u.loginFailedAttempts ?? 0).toBe(0);
    expect(u.loginLockedUntil ?? null).toBeNull();
  });

  it('cambiar contraseña con la actual errónea cuenta para el mismo bloqueo', async () => {
    env = await makeEnv();
    const c = await userWithPassword(PIN);
    for (let i = 1; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) {
      const r = await c.call('POST', '/v1/me/password', { currentPassword: '0000', newPassword: 'Otra-Clave-1' });
      expect(r.status).toBe(401);
    }
    const r = await c.call('POST', '/v1/me/password', { currentPassword: '0000', newPassword: 'Otra-Clave-1' });
    expect(r.status).toBe(429);
    expect((await login(c, await phoneOf(c), PIN)).status).toBe(429);
  });

  it('códigos de recuperación (step-up): 5 fallos bloquean la cuenta 15 min aunque se abran tickets nuevos', async () => {
    env = await makeEnv();
    const c = await userWithPassword(PASSWORD);
    const phone = await phoneOf(c);

    const f1 = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-1' });
    expect(f1.status).toBe(200);
    const t1 = f1.body.stepUp.ticketId as string;
    let last: Awaited<ReturnType<typeof post>> | undefined;
    for (let i = 0; i < STEP_UP_MAX_ATTEMPTS; i++) {
      last = await post('/v1/auth/login/step-up/verify', { ticketId: t1, phoneCode: '000000', emailCode: '000000' });
      expect(last.status).toBeGreaterThanOrEqual(401);
    }
    expect(last!.status).toBe(410);
    expect(last!.body.error.code).toBe('STEP_UP_EXPIRED');
    expect((await userOf(c)).stepUpLockedUntil).toBeTruthy();

    // Ni siquiera el código correcto del ticket quemado sirve; un ticket nuevo es un señuelo (sin envío real).
    expect((await post('/v1/auth/login/step-up/verify', { ticketId: t1, phoneCode: '123456', emailCode: '123456' })).status).toBe(410);
    env.clock.advanceSeconds(31);
    const sentBefore = (env.container.deps.otp as unknown as MockOtpSender).sent.length;
    const f2 = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-2' });
    expect(f2.status).toBe(200);
    expect((env.container.deps.otp as unknown as MockOtpSender).sent.length).toBe(sentBefore);
    const v2 = await post('/v1/auth/login/step-up/verify', { ticketId: f2.body.stepUp.ticketId, phoneCode: '123456', emailCode: '123456' });
    expect(v2.status).toBe(401);

    // Pasado el bloqueo, la recuperación vuelve a funcionar y levanta también el bloqueo de contraseña.
    env.clock.advance(LOGIN_LOCK_MS + 1_000);
    const f3 = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-3', devicePublicKey: c.session.device.publicKeyX963 });
    const v3 = await post('/v1/auth/login/step-up/verify', { ticketId: f3.body.stepUp.ticketId, phoneCode: '123456', emailCode: '123456' });
    expect(v3.status).toBe(200);
    expect(v3.body.accessToken).toBeTruthy();
    expect((await login(c, phone, 'Nueva-Clave-3')).status).toBe(200);
  });
});

describe('(b) throttle por celular en requestOtp', () => {
  it(`exige ${OTP_SEND_MIN_INTERVAL_MS / 1000} s entre envíos y máx. ${OTP_SEND_MAX_PER_HOUR} por hora por celular`, async () => {
    env = await makeEnv();
    const phone = '+573001112233';
    const sender = env.container.deps.otp as unknown as MockOtpSender;

    expect((await post('/v1/auth/otp/request', { phone })).status).toBe(200);
    const tooSoon = await post('/v1/auth/otp/request', { phone });
    expect(tooSoon.status).toBe(429);
    expect(tooSoon.body.error.code).toBe('RATE_LIMITED');
    // Otro celular no se ve afectado.
    expect((await post('/v1/auth/otp/request', { phone: '+573004445566' })).status).toBe(200);

    for (let i = 1; i < OTP_SEND_MAX_PER_HOUR; i++) {
      env.clock.advance(OTP_SEND_MIN_INTERVAL_MS + 1_000);
      expect((await post('/v1/auth/otp/request', { phone })).status).toBe(200);
    }
    env.clock.advance(OTP_SEND_MIN_INTERVAL_MS + 1_000);
    const overHour = await post('/v1/auth/otp/request', { phone });
    expect(overHour.status).toBe(429);
    expect(sender.sent.filter((s) => s.phone === phone)).toHaveLength(OTP_SEND_MAX_PER_HOUR);

    env.clock.advance(3_600_000);
    expect((await post('/v1/auth/otp/request', { phone })).status).toBe(200);
  });

  it('forgotPassword también se throttlea por celular (exista o no la cuenta)', async () => {
    env = await makeEnv();
    for (const phone of ['+573999999999', await phoneOf(await registerUser(env))]) {
      env.clock.advanceSeconds(60);
      expect((await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-9' })).status).toBe(200);
      const again = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-9' });
      expect(again.status).toBe(429);
    }
  });
});

describe('(c) respuestas uniformes (sin enumerar usuarios)', () => {
  it('forgotPassword: celular inexistente → misma estructura que existente, sin OTP real', async () => {
    env = await makeEnv();
    const c = await registerUser(env);
    const phone = await phoneOf(c);
    const sender = env.container.deps.otp as unknown as MockOtpSender;
    const before = sender.sent.length;

    const unknown = await post('/v1/auth/password/forgot', { phone: '+573888888888', newPassword: 'Nueva-Clave-99' });
    expect(unknown.status).toBe(200);
    expect(sender.sent.length).toBe(before); // no se creó/envió OTP

    const known = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-99' });
    expect(known.status).toBe(200);
    expect(sender.sent.length).toBe(before + 1);

    expect(Object.keys(unknown.body.stepUp).sort()).toEqual(Object.keys(known.body.stepUp).sort());
    expect(unknown.body.stepUp.ticketId).toMatch(/^lst_[0-9A-Za-z]{10,40}$/);
    expect(typeof unknown.body.stepUp.expiresAt).toBe('string');
    expect(unknown.body.stepUp.phoneMasked).toBeTruthy();
  });

  it('el ticket señuelo se comporta como uno real: OTP_INVALID con attemptsLeft y luego STEP_UP_EXPIRED', async () => {
    env = await makeEnv();
    const r = await post('/v1/auth/password/forgot', { phone: '+573888888888', newPassword: 'Nueva-Clave-99' });
    const ticketId = r.body.stepUp.ticketId as string;
    for (let i = 1; i < STEP_UP_MAX_ATTEMPTS; i++) {
      const v = await post('/v1/auth/login/step-up/verify', { ticketId, phoneCode: '123456', emailCode: '123456' });
      expect(v.status).toBe(401);
      expect(v.body.error.code).toBe('OTP_INVALID');
      expect(v.body.error.details?.attemptsLeft ?? v.body.error.attemptsLeft).toBeDefined();
    }
    const last = await post('/v1/auth/login/step-up/verify', { ticketId, phoneCode: '123456', emailCode: '123456' });
    expect(last.body.error.code).toBe('STEP_UP_EXPIRED');
    const face = await post('/v1/auth/login/step-up/complete', { ticketId });
    expect(face.status).toBe(410);
  });

  it('login con celular inexistente responde igual que con contraseña errónea (y se bloquea igual)', async () => {
    env = await makeEnv();
    const c = await userWithPassword(PASSWORD);
    const known = await login(c, await phoneOf(c), 'incorrecta-1');
    const unknown = await post('/v1/auth/login/password', { phone: '+573777777777', password: 'incorrecta-1' });
    expect(unknown.status).toBe(known.status);
    expect(unknown.body.error.code).toBe(known.body.error.code);
    expect(unknown.body.error.message).toBe(known.body.error.message);

    // Mismo bloqueo por celular también para cuentas inexistentes.
    for (let i = 2; i < LOGIN_MAX_FAILED_ATTEMPTS; i++) {
      expect((await post('/v1/auth/login/password', { phone: '+573777777777', password: 'x'.repeat(5) })).status).toBe(401);
    }
    expect((await post('/v1/auth/login/password', { phone: '+573777777777', password: 'x'.repeat(5) })).status).toBe(429);
  });
});

describe('(d) contadores de intentos atómicos frente a concurrencia', () => {
  it('OTP de auth: adivinar en paralelo no excede el límite de intentos', async () => {
    env = await makeEnv();
    const phone = '+573005550000';
    const req = await post('/v1/auth/otp/request', { phone });
    const otpId = req.body.otpId as string;
    const max = env.container.deps.config.OTP_MAX_ATTEMPTS;

    // Muchos intentos incorrectos en paralelo + el código correcto al final.
    const wrong = Array.from({ length: max * 3 }, (_, i) =>
      post('/v1/auth/otp/verify', { otpId, phone, otpCode: String(100000 + i).padStart(6, '0') }),
    );
    const right = post('/v1/auth/otp/verify', { otpId, phone, otpCode: '123456' });
    const results = await Promise.all([...wrong, right]);

    expect(results.every((r) => r.status === 401)).toBe(true);
    const otp = await env.container.deps.repos.otps.byId(otpId);
    expect(otp!.attempts).toBe(max); // exactamente el límite: ni más ni menos
    // El código correcto llegó tarde: el OTP ya está agotado.
    expect((await post('/v1/auth/otp/verify', { otpId, phone, otpCode: '123456' })).status).toBe(401);
  });

  it('OTP: un intento correcto no consume intentos (solo cuentan los fallos)', async () => {
    env = await makeEnv();
    const phone = '+573005550001';
    const otpId = (await post('/v1/auth/otp/request', { phone })).body.otpId as string;
    expect((await post('/v1/auth/otp/verify', { otpId, phone, otpCode: '000001' })).status).toBe(401);
    expect((await post('/v1/auth/otp/verify', { otpId, phone, otpCode: '123456' })).status).toBe(200);
    expect((await env.container.deps.repos.otps.byId(otpId))!.attempts).toBe(1);
  });

  it('step-up: intentos paralelos incluido el código correcto no evaden el límite de 5', async () => {
    env = await makeEnv();
    const c = await userWithPassword(PASSWORD);
    const phone = await phoneOf(c);
    const f = await post('/v1/auth/password/forgot', { phone, newPassword: 'Nueva-Clave-1' });
    const ticketId = f.body.stepUp.ticketId as string;

    const wrong = Array.from({ length: STEP_UP_MAX_ATTEMPTS * 3 }, (_, i) =>
      post('/v1/auth/login/step-up/verify', { ticketId, phoneCode: String(200000 + i), emailCode: '000000' }),
    );
    const right = post('/v1/auth/login/step-up/verify', { ticketId, phoneCode: '123456', emailCode: '123456' });
    const results = await Promise.all([...wrong, right]);

    expect(results.some((r) => r.status === 200)).toBe(false);
    const t = await env.container.deps.repos.securityTickets.byId(ticketId);
    expect(t!.attempts).toBeLessThanOrEqual(STEP_UP_MAX_ATTEMPTS);
    expect(t!.status).toBe('burned');
    // La contraseña NO cambió.
    expect((await login(c, phone, PASSWORD)).status).toBe(200);
  });
});

describe('(e) hash scrypt para contraseñas nuevas y migración desde HMAC', () => {
  it('contraseña nueva/cambiada se guarda en scrypt con sal propia', async () => {
    env = await makeEnv();
    const a = await userWithPassword(PIN);
    const b = await userWithPassword(PIN);
    const ua = await userOf(a);
    const ub = await userOf(b);
    expect(isScryptHash(ua.passwordHash)).toBe(true);
    expect(ua.passwordHash!.startsWith('scrypt$')).toBe(true);
    // Sal propia: el mismo PIN produce hashes distintos.
    expect(ua.passwordHash).not.toBe(ub.passwordHash);
    // El PIN de 4 dígitos sigue funcionando.
    expect((await login(a, ua.phone, PIN)).status).toBe(200);
    expect((await login(a, ua.phone, '4822')).status).toBe(401);
    // Y checkPassword (síncrono, usado por Empresas) acepta ambos formatos.
    expect(env.container.services.auth.checkPassword(ua, PIN)).toBe(true);
    expect(env.container.services.auth.checkPassword(ua, '4822')).toBe(false);
  });

  it('hash HMAC antiguo: verifica con el esquema viejo y en login exitoso re-hashea a scrypt', async () => {
    env = await makeEnv();
    const c = await registerUser(env);
    const repos = env.container.deps.repos;
    const u = await userOf(c);
    const legacy = env.container.services.auth.passwordHashFor(u.id, PIN);
    expect(isScryptHash(legacy)).toBe(false);
    expect(legacy).toMatch(/^[0-9a-f]{64}$/);
    u.passwordHash = legacy;
    await repos.users.update(u);

    // Contraseña errónea: rechazada y el hash antiguo no cambia.
    expect((await login(c, u.phone, '0000')).status).toBe(401);
    expect((await repos.users.byId(u.id))!.passwordHash).toBe(legacy);
    // checkPassword síncrono (Empresas) sigue aceptando el formato antiguo.
    expect(env.container.services.auth.checkPassword(u, PIN)).toBe(true);

    // Login correcto con hash antiguo: sesión inmediata + re-hash.
    const ok = await login(c, u.phone, PIN);
    expect(ok.status).toBe(200);
    expect(ok.body.accessToken).toBeTruthy();
    const migrated = (await repos.users.byId(u.id))!;
    expect(isScryptHash(migrated.passwordHash)).toBe(true);
    expect(migrated.passwordHash).not.toBe(legacy);

    // Tras la migración sigue funcionando (y la clave errónea no).
    expect((await login(c, u.phone, PIN)).status).toBe(200);
    expect((await login(c, u.phone, '0000')).status).toBe(401);
    expect(env.container.services.auth.checkPassword(migrated, PIN)).toBe(true);
  });

  it('cambiar contraseña verifica la actual en formato antiguo y guarda la nueva en scrypt', async () => {
    env = await makeEnv();
    const c = await registerUser(env);
    const repos = env.container.deps.repos;
    const u = await userOf(c);
    u.passwordHash = env.container.services.auth.passwordHashFor(u.id, PIN);
    await repos.users.update(u);

    const bad = await c.call('POST', '/v1/me/password', { currentPassword: '0000', newPassword: 'Nueva-Clave-7' });
    expect(bad.status).toBe(401);
    const good = await c.call('POST', '/v1/me/password', { currentPassword: PIN, newPassword: 'Nueva-Clave-7' });
    expect(good.status).toBe(200);
    expect(isScryptHash((await repos.users.byId(u.id))!.passwordHash)).toBe(true);
    expect((await login(c, u.phone, 'Nueva-Clave-7')).status).toBe(200);
  });
});

describe('DELETE /me/push-token', () => {
  it('borra el token del dispositivo actual (idempotente) y exige autenticación', async () => {
    env = await makeEnv();
    const c = await registerUser(env);
    const token = 'a'.repeat(64);
    expect((await c.call('POST', '/v1/me/push-token', { token, environment: 'sandbox' })).status).toBe(200);
    const repos = env.container.deps.repos;
    expect((await repos.devices.byId(c.session.deviceId))!.pushToken).toBe(token);

    expect((await c.call('DELETE', '/v1/me/push-token')).status).toBe(204);
    expect((await repos.devices.byId(c.session.deviceId))!.pushToken ?? null).toBeNull();
    expect((await c.call('DELETE', '/v1/me/push-token')).status).toBe(204);

    const anon = await env.app.inject({ method: 'DELETE', url: '/v1/me/push-token' });
    expect(anon.statusCode).toBe(401);
  });
});
