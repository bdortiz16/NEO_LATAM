import { describe, expect, it } from 'vitest';
import { makeEnv } from './helpers.js';
import type { MockSumsubProvider } from '../src/adapters/sumsub/provider.js';

describe('Registro de Recaudador por pasos (país → correo/contraseña/OTP → app → Verificar identidad)', () => {
  it('crea cuenta mínima, verifica correo, deja entrar y arranca Sumsub como Persona; Foxbit se crea al aprobar', async () => {
    const env = await makeEnv();
    const { app } = env;

    const start = await app.inject({
      method: 'POST',
      url: '/v1/collectors/signup',
      payload: { email: 'recaudador.nuevo@gmail.com', password: 'Clave12345', country: 'BR' },
    });
    expect(start.statusCode).toBe(200);
    const { otpId } = start.json();
    expect(otpId).toBeTruthy();

    // Sin verificar el correo no puede iniciar sesión.
    const early = await app.inject({
      method: 'POST',
      url: '/v1/collectors/login',
      payload: { identifier: 'recaudador.nuevo@gmail.com', password: 'Clave12345' },
    });
    expect(early.statusCode).toBe(403);

    const bad = await app.inject({ method: 'POST', url: '/v1/collectors/signup/verify', payload: { otpId, code: '000000' } });
    expect(bad.statusCode).toBeGreaterThanOrEqual(400);

    const verify = await app.inject({ method: 'POST', url: '/v1/collectors/signup/verify', payload: { otpId, code: '123456' } });
    expect(verify.statusCode).toBe(200);
    const vb = verify.json();
    expect(vb.collector.emailVerified).toBe(true);
    expect(vb.collector.identityStarted).toBe(false);
    expect(vb.collector.country).toBe('BR');
    expect(vb.collector.language).toBe('pt');
    expect(vb.collector.foxbitSubMemberSn).toBeNull();
    const token = vb.accessToken as string;
    expect(token).toBeTruthy();

    // «Verificar identidad» → Persona → token de Sumsub.
    const idStart = await app.inject({
      method: 'POST',
      url: '/v1/collectors/identity/start',
      headers: { authorization: `Bearer ${token}` },
      payload: { entityType: 'individual' },
    });
    expect(idStart.statusCode).toBe(200);
    expect(idStart.json().entityType).toBe('individual');
    expect(idStart.json().token).toBeTruthy();

    // No puede cambiar a Empresa una vez iniciado el applicant.
    const change = await app.inject({
      method: 'POST',
      url: '/v1/collectors/identity/start',
      headers: { authorization: `Bearer ${token}` },
      payload: { entityType: 'company' },
    });
    expect(change.statusCode).toBe(400);

    // Sumsub aprueba (sin CPF) → needsTaxId; con CPF vía cuestionario se crea el sub-member Foxbit.
    const userId = vb.collector.userId as string;
    const kyc = env.container.deps.kyc as unknown as MockSumsubProvider;
    kyc.profiles.set(userId, {
      applicantId: 'mock_applicant_x',
      firstName: 'Maria',
      lastName: 'Silva',
      birthdate: '1990-05-10',
      nationality: 'BRA',
      documentCountry: 'BRA',
      documentType: 'cedula',
      documentNumber: 'MG1234567',
      isSandboxMockDocument: false,
      email: null,
      phone: null,
      address: null,
      reviewAnswer: 'GREEN',
    } as never);
    const me = await app.inject({ method: 'GET', url: '/v1/collectors/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.statusCode).toBe(200);
    expect(me.json().sumsubStatus).toBe('approved');
    expect(me.json().needsTaxId).toBe(true);
    expect(me.json().foxbitSubMemberSn).toBeNull();

    const q = await app.inject({
      method: 'POST',
      url: '/v1/collectors/questionnaire',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        occupationOrActivity: 'Comerciante',
        monthlyIncomeOrRevenueRange: 'R$ 5.000 - R$ 10.000',
        sourceOfFunds: 'Ventas',
        isPep: false,
        isUsPerson: false,
        sameTitularConfirmed: true,
        taxIdNumber: '529.982.247-25',
        birthDate: '1990-05-10',
      },
    });
    expect(q.statusCode).toBe(200);
    expect(q.json().foxbitSubMemberSn).toBeTruthy();
    expect(q.json().needsTaxId).toBe(false);
  });

  it('empresa (KYB) fija entityType company y no permite registrar el mismo correo dos veces', async () => {
    const env = await makeEnv();
    const { app } = env;
    const start = await app.inject({
      method: 'POST',
      url: '/v1/collectors/signup',
      payload: { email: 'pe.empresa@gmail.com', password: 'Clave12345', country: 'PE' },
    });
    const verify = await app.inject({
      method: 'POST',
      url: '/v1/collectors/signup/verify',
      payload: { otpId: start.json().otpId, code: '123456' },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().collector.language).toBe('es');
    const token = verify.json().accessToken as string;
    const idStart = await app.inject({
      method: 'POST',
      url: '/v1/collectors/identity/start',
      headers: { authorization: `Bearer ${token}` },
      payload: { entityType: 'company' },
    });
    expect(idStart.statusCode).toBe(200);
    expect(idStart.json().entityType).toBe('company');

    const dup = await app.inject({
      method: 'POST',
      url: '/v1/collectors/signup',
      payload: { email: 'pe.empresa@gmail.com', password: 'Clave12345', country: 'PE' },
    });
    expect(dup.statusCode).toBe(409);
  });
});
