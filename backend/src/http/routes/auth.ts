import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { presentSession } from '../../domain/presenters.js';
import { parse, type RouteHelpers } from '../app.js';

const Phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Teléfono en formato E.164');

const OtpRequest = z.object({ phone: Phone });
const OtpVerify = z.object({
  otpId: z.string().min(1).max(64),
  phone: Phone,
  otpCode: z.string().regex(/^\d{4,8}$/),
});
const Register = z.object({
  otpId: z.string().min(1).max(64),
  otpCode: z.string().regex(/^\d{4,8}$/),
  phone: Phone,
  email: z.string().email().max(254).optional().default('usuario@neolatam.com'),
  firstName: z.string().trim().max(80).optional().default('Usuario'),
  lastName: z.string().trim().max(80).optional().default('CuyPay'),
  country: z.literal('CO'),
  deviceName: z.string().trim().min(1).max(100),
  devicePublicKey: z.string().min(80).max(120),
  password: z.string().min(4).max(128).optional(),
});
const ChallengeReq = z.object({ deviceId: z.string().min(1).max(64) });
const LoginReq = z.object({
  challengeId: z.string().min(1).max(64),
  deviceId: z.string().min(1).max(64),
  signature: z.string().min(8).max(200),
});
const LoginPasswordReq = z.object({
  phone: Phone,
  password: z.string().min(4).max(128),
  deviceName: z.string().trim().max(100).optional(),
  devicePublicKey: z.string().min(80).max(120).optional(),
});
const RefreshReq = z.object({ refreshToken: z.string().min(16).max(200) });
const TicketId = z.string().regex(/^lst_[0-9A-Za-z]{10,40}$/, 'Ticket inválido');
const StepUpVerifyReq = z.object({
  ticketId: TicketId,
  phoneCode: z.string().regex(/^\d{4,8}$/),
  // Opcional solo cuando el step-up indicó requiresEmail=false (correo pendiente / sin proveedor de correo).
  emailCode: z.string().regex(/^\d{4,8}$/).optional(),
});
const StepUpTicketReq = z.object({ ticketId: TicketId });
const ForgotPasswordReq = z.object({
  phone: Phone,
  newPassword: z.string().min(4).max(128),
  deviceName: z.string().trim().max(100).optional(),
  devicePublicKey: z.string().min(80).max(120).optional(),
});

export function registerAuthRoutes(app: FastifyInstance, { services }: Container, h: RouteHelpers) {
  const rl = { config: h.authRateLimit };

  app.post('/auth/otp/request', rl, async (req) => {
    const { phone } = parse(OtpRequest, req.body);
    const r = await services.auth.requestOtp(phone);
    return { otpId: r.otpId, expiresAt: r.expiresAt.toISOString(), channel: r.channel };
  });

  app.post('/auth/otp/verify', rl, async (req) => {
    const body = parse(OtpVerify, req.body);
    return services.auth.preVerifyOtp(body);
  });

  app.post('/auth/register', rl, async (req) => {
    const body = parse(Register, req.body);
    return presentSession(await services.auth.register(body));
  });

  // Dispositivo conocido → AuthSession. Dispositivo nuevo / sin llave → { stepUp } (códigos celular + correo [+ rostro]).
  app.post('/auth/login/password', rl, async (req) => {
    const body = parse(LoginPasswordReq, req.body);
    const r = await services.auth.loginWithPassword(body);
    if (r.kind === 'session') return presentSession(r.session);
    return { stepUp: { ...r.stepUp, expiresAt: r.stepUp.expiresAt.toISOString() } };
  });

  // Recuperar contraseña: siempre abre el mismo step-up (códigos celular + correo [+ rostro]).
  app.post('/auth/password/forgot', rl, async (req) => {
    const body = parse(ForgotPasswordReq, req.body);
    const stepUp = await services.auth.forgotPassword(body);
    return { stepUp: { ...stepUp, expiresAt: stepUp.expiresAt.toISOString() } };
  });

  app.post('/auth/login/step-up/verify', rl, async (req) => {
    const body = parse(StepUpVerifyReq, req.body);
    const r = await services.auth.verifyStepUp(body);
    if (r.kind === 'session') return presentSession(r.session);
    return { face: r.face };
  });

  app.post('/auth/login/step-up/face-token', rl, async (req) => {
    const { ticketId } = parse(StepUpTicketReq, req.body);
    return services.auth.stepUpFaceToken(ticketId);
  });

  app.post('/auth/login/step-up/complete', rl, async (req) => {
    const { ticketId } = parse(StepUpTicketReq, req.body);
    return presentSession(await services.auth.completeStepUpFace(ticketId));
  });

  app.post('/auth/login/step-up/resend', rl, async (req) => {
    const { ticketId } = parse(StepUpTicketReq, req.body);
    await services.auth.resendStepUp(ticketId);
    return { ok: true };
  });

  app.post('/auth/challenge', rl, async (req) => {
    const { deviceId } = parse(ChallengeReq, req.body);
    const c = await services.auth.createChallenge(deviceId);
    return { challengeId: c.challengeId, nonce: c.nonce, expiresAt: c.expiresAt.toISOString() };
  });

  app.post('/auth/login', rl, async (req) => {
    const body = parse(LoginReq, req.body);
    return presentSession(await services.auth.login(body));
  });

  app.post('/auth/refresh', rl, async (req) => {
    const { refreshToken } = parse(RefreshReq, req.body);
    return presentSession(await services.auth.refresh(refreshToken));
  });

  app.post('/auth/logout', { preHandler: [h.authenticate] }, async (req, reply) => {
    await services.auth.logout(req.auth!);
    return reply.status(204).send();
  });
}
