import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { AppError } from '../../lib/errors.js';
import type { AuthSessionResult } from '../../services/auth.js';
import { parse, type RouteHelpers } from '../app.js';

/**
 * Neo Empresas (web): registro con verificación de correo, ingreso con contraseña + código,
 * panel con saldo, llave Bre-B de recaudo (Mono collections) y pagos recibidos.
 * Las sesiones web no tienen llave de dispositivo: no pueden usar endpoints con firma (🔐).
 */
import { presentUser } from '../../domain/presenters.js';

const SignupBody = z.object({
  legalName: z.string().trim().min(3).max(120),
  nit: z.string().trim().min(6).max(20),
  representativeName: z.string().trim().min(5).max(120),
  representativeDocType: z.enum(['CC', 'CE', 'PA', 'NIT']).optional(),
  representativeDocNumber: z.string().trim().min(4).max(30).optional(),
  address: z.string().trim().min(3).max(160).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(10).max(20),
  password: z.string().min(8).max(200),
});
const CodeBody = z.object({
  otpId: z.string().min(1).max(64),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
  deviceName: z.string().trim().min(1).max(100).optional(),
  devicePublicKey: z.string().min(80).max(120).optional(),
});
const LoginBody = z.object({ email: z.string().trim().email().max(254), password: z.string().min(1).max(200) });
const KeyBody = z.object({ kind: z.enum(['name', 'document', 'number']), value: z.string().trim().min(1).max(120) });

function presentWebSession(s: AuthSessionResult) {
  return {
    accessToken: s.accessToken,
    refreshToken: s.refreshToken,
    expiresIn: s.expiresIn,
    deviceId: s.deviceId,
    user: presentUser(s.user),
  };
}

export function registerBusinessRoutes(app: FastifyInstance, { services }: Container, h: RouteHelpers) {
  const rl = { config: h.authRateLimit };
  const auth = { preHandler: [h.authenticate] };
  const presentCode = (r: { otpId: string; maskedEmail: string; expiresAt: Date }) => ({
    otpId: r.otpId,
    maskedEmail: r.maskedEmail,
    expiresAt: r.expiresAt.toISOString(),
  });

  app.post('/business/signup', rl, async (req) => presentCode(await services.business.signupStart(parse(SignupBody, req.body))));
  app.post('/business/signup/verify', rl, async (req) => presentWebSession(await services.business.signupVerify(parse(CodeBody, req.body))));
  app.post('/business/login', rl, async (req) => presentCode(await services.business.loginStart(parse(LoginBody, req.body))));
  app.post('/business/login/verify', rl, async (req) => presentWebSession(await services.business.loginVerify(parse(CodeBody, req.body))));

  app.get('/business/me', auth, async (req) => services.business.overview(await h.currentUser(req)));
  app.get('/business/payments', auth, async (req) => {
    const user = await h.currentUser(req);
    // Conciliación oportunista: si un webhook se perdió, el panel igual muestra el pago.
    await services.business.syncUserKey(user).catch(() => undefined);
    return { items: await services.business.payments(user) };
  });
  app.post('/business/key', auth, async (req) => {
    const user = await h.currentUser(req);
    if (!user.business) throw new AppError('FORBIDDEN', 'Solo para cuentas de empresa');
    return services.business.createKey(user, parse(KeyBody, req.body));
  });
  app.put('/business/key', auth, async (req) => {
    const user = await h.currentUser(req);
    if (!user.business) throw new AppError('FORBIDDEN', 'Solo para cuentas de empresa');
    return services.business.replaceKey(user, parse(KeyBody, req.body));
  });
  app.delete('/business/key', auth, async (req) => {
    const user = await h.currentUser(req);
    if (!user.business) throw new AppError('FORBIDDEN', 'Solo para cuentas de empresa');
    await services.business.deleteKey(user);
    return { deleted: true };
  });

  // ───────────── Múltiples QRs Bre-B ─────────────
  const CreateQrBody = z.object({
    usageMode: z.enum(['multiple_use', 'single_use']).default('multiple_use'),
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    expirationSeconds: z.coerce.number().int().min(60).max(30 * 86_400).optional(),
    label: z.string().trim().max(80).optional(),
  });
  app.get('/business/qrs', auth, async (req) => ({
    items: await services.business.listQrs(await h.currentUser(req)),
  }));
  app.post('/business/qrs', auth, async (req) => {
    const user = await h.currentUser(req);
    const b = parse(CreateQrBody, req.body ?? {});
    return services.business.createQr(user, {
      usageMode: b.usageMode,
      amountMinor: b.amountMinor ? BigInt(b.amountMinor) : undefined,
      expirationSeconds: b.expirationSeconds,
      label: b.label,
    });
  });

  // ───────────── Cuentas / Cobros Bre-B independientes ─────────────
  const AccountIdParam = z.object({ id: z.string().min(1).max(64) });
  const CreateAccountBody = z.object({
    usageMode: z.enum(['single_use', 'multiple_use']).default('single_use'),
    label: z.string().trim().min(2).max(80),
    suffix: z.string().trim().max(24).optional(),
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    expirationSeconds: z.coerce.number().int().min(300).max(30 * 86_400).optional(),
  });
  app.get('/business/accounts', auth, async (req) => ({
    items: await services.business.listBrebAccounts(await h.currentUser(req)),
  }));
  app.post('/business/accounts', auth, async (req) => {
    const user = await h.currentUser(req);
    const b = parse(CreateAccountBody, req.body ?? {});
    return services.business.createBrebAccount(user, {
      usageMode: b.usageMode,
      label: b.label,
      suffix: b.suffix,
      amountMinor: b.amountMinor ? BigInt(b.amountMinor) : undefined,
      expirationSeconds: b.expirationSeconds,
    });
  });
  app.delete('/business/accounts/:id', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(AccountIdParam, req.params);
    await services.business.disableBrebAccount(user, id);
    return { disabled: true };
  });
  app.get('/business/accounts/:id/qr', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(AccountIdParam, req.params);
    return services.business.getBrebAccountQr(user, id);
  });
  const MoveAccountBalanceBody = z.object({
    fromAccountId: z.string().trim().min(1).max(64),
    toAccountId: z.string().trim().min(1).max(64),
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    note: z.string().trim().max(120).optional(),
  });
  app.post('/business/accounts/move', auth, async (req) => {
    const user = await h.currentUser(req);
    const b = parse(MoveAccountBalanceBody, req.body ?? {});
    return services.business.moveBrebAccountBalance(user, {
      fromAccountId: b.fromAccountId,
      toAccountId: b.toAccountId,
      amountMinor: BigInt(b.amountMinor),
      note: b.note,
    });
  });

  // ───────────── Envíos de dinero por Bre-B (Mono) ─────────────
  const ResolveBody = z.object({
    value: z.string().trim().min(3).max(500),
    format: z.enum(['plain_key', 'emvco_qr']).optional(),
  });
  const SendBrebBody = z.object({
    targetKey: z.string().trim().min(2).max(160),
    targetId: z.string().trim().max(120).nullable().optional(),
    holderName: z.string().trim().min(1).max(140),
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    description: z.string().trim().max(140).optional(),
    sourceAccountId: z.string().trim().max(64).nullable().optional(),
    otpId: z.string().min(1).max(64),
    code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
    idempotencyKey: z.string().trim().min(6).max(128).optional(),
  });
  app.post('/business/transfers/resolve', auth, async (req) => {
    const user = await h.currentUser(req);
    return services.business.resolveBrebTarget(user, parse(ResolveBody, req.body));
  });
  app.post('/business/transfers/otp', auth, async (req) => {
    const user = await h.currentUser(req);
    return presentCode(await services.business.startBrebSendOtp(user));
  });
  app.post('/business/transfers/send', auth, async (req) => {
    const user = await h.currentUser(req);
    const b = parse(SendBrebBody, req.body);
    return services.business.sendBreb(user, {
      targetKey: b.targetKey,
      targetId: b.targetId ?? null,
      holderName: b.holderName,
      amountMinor: BigInt(b.amountMinor),
      description: b.description,
      sourceAccountId: b.sourceAccountId ?? null,
      otpId: b.otpId,
      code: b.code,
      idempotencyKey: b.idempotencyKey,
    });
  });

  // ───────────── Tarjetas virtuales para clientes con saldo asignado ─────────────
  const CardIdParam = z.object({ id: z.string().min(1).max(64) });
  const IssueCardBody = z.object({
    recipientName: z.string().trim().min(2).max(100),
    label: z.string().trim().max(30).optional(),
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  });
  const FundCardBody = z.object({
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  });
  const CardStateBody = z.object({
    state: z.enum(['active', 'frozen', 'canceled']),
  });
  app.get('/business/cards', auth, async (req) => ({
    items: await services.business.listCards(await h.currentUser(req)),
  }));
  app.post('/business/cards', auth, async (req) => {
    const user = await h.currentUser(req);
    const b = parse(IssueCardBody, req.body);
    return services.business.issueClientCard(user, {
      recipientName: b.recipientName,
      label: b.label,
      amountMinor: BigInt(b.amountMinor),
    });
  });
  app.post('/business/cards/:id/fund', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(CardIdParam, req.params);
    const b = parse(FundCardBody, req.body);
    return services.business.fundClientCard(user, id, BigInt(b.amountMinor));
  });
  app.post('/business/cards/:id/state', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(CardIdParam, req.params);
    const b = parse(CardStateBody, req.body);
    return services.business.setClientCardState(user, id, b.state);
  });
  app.get('/business/cards/:id/look', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(CardIdParam, req.params);
    return services.business.getClientCardLookUrl(user, id);
  });

  // ───────────── Dispositivos físicos (Neo Box / Soundbox Bre-B) ─────────────
  const DeviceIdParam = z.object({ id: z.string().min(1).max(64) });
  const LinkDeviceBody = z.object({
    serialNumber: z.string().trim().min(4).max(40),
    label: z.string().trim().min(2).max(60),
    model: z.string().trim().max(80).optional(),
    linkedAccountId: z.string().trim().max(64).nullable().optional(),
    displayMode: z.enum(['static_qr', 'dynamic_qr']).optional(),
  });
  const UpdateDeviceBody = z.object({
    label: z.string().trim().min(2).max(60).optional(),
    linkedAccountId: z.string().trim().max(64).optional(),
    volume: z.coerce.number().int().min(0).max(100).optional(),
    voiceEnabled: z.boolean().optional(),
    displayMode: z.enum(['static_qr', 'dynamic_qr']).optional(),
  });
  const ChargeDeviceBody = z.object({
    amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    expirationSeconds: z.coerce.number().int().min(60).max(86_400).optional(),
    note: z.string().trim().max(80).optional(),
  });
  app.get('/business/devices', auth, async (req) => ({
    items: await services.business.listDevices(await h.currentUser(req)),
  }));
  app.post('/business/devices', auth, async (req) => {
    const user = await h.currentUser(req);
    return services.business.linkDevice(user, parse(LinkDeviceBody, req.body ?? {}));
  });
  app.patch('/business/devices/:id', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(DeviceIdParam, req.params);
    return services.business.updateDevice(user, id, parse(UpdateDeviceBody, req.body ?? {}));
  });
  app.delete('/business/devices/:id', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(DeviceIdParam, req.params);
    await services.business.unlinkDevice(user, id);
    return { unlinked: true };
  });
  app.post('/business/devices/:id/test-voice', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(DeviceIdParam, req.params);
    return services.business.testDeviceVoice(user, id);
  });
  app.post('/business/devices/:id/charge', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(DeviceIdParam, req.params);
    const b = parse(ChargeDeviceBody, req.body ?? {});
    return services.business.chargeDevice(user, id, {
      amountMinor: BigInt(b.amountMinor),
      expirationSeconds: b.expirationSeconds,
      note: b.note,
    });
  });

  // Hardware / puente MQTT: el aparato reporta señal y recibe comandos de voz o cobro en pantalla.
  app.post('/devices/:serial/poll', async (req) => {
    const { serial } = parse(z.object({ serial: z.string().trim().min(4).max(40) }), req.params);
    const token = String(req.headers['x-device-token'] ?? '').trim();
    if (!token) throw new AppError('UNAUTHORIZED', 'Falta encabezado X-Device-Token.');
    const body = parse(z.object({ ackCommandId: z.string().trim().max(64).optional() }), req.body ?? {});
    return services.business.hardwarePoll(serial, token, body.ackCommandId);
  });

  // ───────────── Registro por invitación única (con verificación correo/celular y documento) ─────────────
  const TokenParam = z.object({ token: z.string().min(10).max(128) });
  const EmailReq = z.object({ email: z.string().trim().email().max(254) });
  const EmailVerifyReq = z.object({ otpId: z.string().min(1).max(64), email: z.string().trim().email().max(254), code: z.string().trim().regex(/^\d{6}$/) });
  const PhoneReq = z.object({ phone: z.string().trim().min(10).max(20) });
  const PhoneVerifyReq = z.object({ otpId: z.string().min(1).max(64), phone: z.string().trim().min(10).max(20), code: z.string().trim().regex(/^\d{6}$/) });
  const CompleteInviteReq = z.object({
    legalName: z.string().trim().min(3).max(120),
    nit: z.string().trim().min(6).max(20),
    address: z.string().trim().min(5).max(200),
    city: z.string().trim().min(2).max(80),
    representativeName: z.string().trim().min(5).max(120),
    representativeDocType: z.enum(['CC', 'CE', 'PA', 'NIT']),
    representativeDocNumber: z.string().trim().min(5).max(30),
    email: z.string().trim().email().max(254),
    emailOtpId: z.string().min(1).max(64),
    phone: z.string().trim().min(10).max(20),
    phoneOtpId: z.string().min(1).max(64),
    password: z.string().min(8).max(200),
    idFrontDataUrl: z.string().min(50).max(5_000_000),
    idBackDataUrl: z.string().min(50).max(5_000_000),
  });

  app.get('/business/invites/:token', rl, async (req) => {
    const { token } = parse(TokenParam, req.params);
    return services.business.getInviteInfo(token);
  });
  app.post('/business/invites/:token/email-otp', rl, async (req) => {
    const { token } = parse(TokenParam, req.params);
    const { email } = parse(EmailReq, req.body);
    return presentCode(await services.business.inviteSendEmailOtp(token, email));
  });
  app.post('/business/invites/:token/email-otp/verify', rl, async (req) => {
    const { token } = parse(TokenParam, req.params);
    const b = parse(EmailVerifyReq, req.body);
    return services.business.inviteVerifyEmailOtp(token, b.otpId, b.email, b.code);
  });
  app.post('/business/invites/:token/phone-otp', rl, async (req) => {
    const { token } = parse(TokenParam, req.params);
    const { phone } = parse(PhoneReq, req.body);
    const r = await services.business.inviteSendPhoneOtp(token, phone);
    return { otpId: r.otpId, maskedPhone: r.maskedPhone, expiresAt: r.expiresAt.toISOString() };
  });
  app.post('/business/invites/:token/phone-otp/verify', rl, async (req) => {
    const { token } = parse(TokenParam, req.params);
    const b = parse(PhoneVerifyReq, req.body);
    return services.business.inviteVerifyPhoneOtp(token, b.otpId, b.phone, b.code);
  });
  app.post('/business/invites/:token/complete', { ...rl, bodyLimit: 10 * 1024 * 1024 }, async (req) => {
    const { token } = parse(TokenParam, req.params);
    return services.business.completeInviteRegistration(token, parse(CompleteInviteReq, req.body));
  });
}
