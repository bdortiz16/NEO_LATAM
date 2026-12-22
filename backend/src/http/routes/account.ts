import { autoApproveKyc } from '../../lib/flags.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { presentLimits, presentUser, presentWallet } from '../../domain/presenters.js';
import { parse, type RouteHelpers } from '../app.js';

const TxQuery = z.object({
  currency: z.enum(['COP', 'BRL']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.string().max(200).optional(),
});
const IdParam = z.object({ id: z.string().min(1).max(64) });
const Phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Teléfono en formato E.164');

const UpdateMe = z.object({
  firstName: z.string().trim().min(2).max(80).optional(),
  lastName: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: Phone.optional(),
  otpId: z.string().min(1).max(64).optional(),
  otpCode: z.string().regex(/^\d{4,8}$/).optional(),
  faceProof: z.string().min(10).max(200).optional(),
});

const ContactOtpReq = z.object({
  phone: Phone.optional(),
  email: z.string().trim().email().max(254).optional(),
  channel: z.enum(['whatsapp', 'email']).optional(),
});

const ContactConfirmReq = z.object({
  otpId: z.string().min(1).max(64),
  otpCode: z.string().regex(/^\d{4,8}$/),
  firstName: z.string().trim().min(2).max(80).optional(),
  lastName: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(254).optional(),
  phone: Phone.optional(),
  faceProof: z.string().min(10).max(200).optional(),
});

const FacePurposeSchema = z.enum(['password_change', 'contact_change']);
const FaceActionId = z.string().regex(/^fac_[0-9A-Za-z]{10,40}$/, 'Verificación inválida');

const WalletsQuery = z.object({
  sync: z.enum(['0', '1', 'true', 'false']).optional(),
});

const PushTokenReq = z.object({
  token: z.string().trim().min(16).max(512),
  environment: z.enum(['sandbox', 'production']).optional(),
});

import { getFxSettings } from '../../services/runtime-config.js';

export function registerAccountRoutes(app: FastifyInstance, { deps, services }: Container, h: RouteHelpers) {
  const auth = { preHandler: [h.authenticate] };
  const signed = { preHandler: [h.authenticate, h.requireSignature] };
  const authRl = { preHandler: [h.authenticate], config: h.authRateLimit };

  app.get('/me', auth, async (req) => {
    let user = await h.currentUser(req);
    if (user.accountType !== 'collector') {
      if (autoApproveKyc() && user.kycStatus !== 'approved') {
        await services.kyc.applyStatus(user, 'approved', { applicantId: null, reviewAnswer: 'GREEN', rejectLabels: [], rejectType: null });
      } else if (user.kycStatus !== 'approved') {
        await services.kyc.reconcileFromProvider(user);
        user = (await deps.repos.users.byId(user.id)) ?? user;
      }
    }
    const kyc = await deps.repos.kyc.byUser(user.id);
    return presentUser(user, kyc);
  });

  app.put('/me', auth, async (req) => {
    const { faceProof, ...body } = parse(UpdateMe, req.body);
    const user = await h.currentUser(req);
    // Cambio de celular/correo por esta vía: misma exigencia de rostro que /me/contact/confirm.
    const contactChanging =
      (body.phone !== undefined && body.phone !== user.phone) ||
      (body.email !== undefined && body.email.toLowerCase() !== user.email.toLowerCase());
    const proof = contactChanging ? await services.identity.checkFaceProof(user, 'contact_change', faceProof) : null;
    const updated = await services.auth.updateProfile(req.auth!.userId, body);
    await services.identity.consumeFaceProof(proof);
    const kyc = await deps.repos.kyc.byUser(updated.id);
    return presentUser(updated, kyc);
  });

  app.post('/me/contact/otp/request', authRl, async (req) => {
    const body = parse(ContactOtpReq, req.body);
    const r = await services.auth.requestContactChangeOtp(req.auth!.userId, body);
    return {
      otpId: r.otpId,
      channel: r.channel,
      maskedDestination: r.maskedDestination,
      expiresAt: r.expiresAt.toISOString(),
      emailOtpAvailable: r.emailOtpAvailable,
    };
  });

  app.post('/me/contact/confirm', authRl, async (req) => {
    const { faceProof, ...body } = parse(ContactConfirmReq, req.body);
    const proof = await services.identity.checkFaceProof(await h.currentUser(req), 'contact_change', faceProof);
    const updated = await services.auth.confirmContactUpdate(req.auth!.userId, body);
    await services.identity.consumeFaceProof(proof);
    const kyc = await deps.repos.kyc.byUser(updated.id);
    return presentUser(updated, kyc);
  });

  // ── Verificación con rostro (Sumsub face authentication) para acciones sensibles ──
  app.post('/me/face/start', authRl, async (req) => {
    const { purpose } = parse(z.object({ purpose: FacePurposeSchema }), req.body);
    return services.identity.startFace(await h.currentUser(req), purpose);
  });

  app.post('/me/face/token', authRl, async (req) => {
    const { actionId } = parse(z.object({ actionId: FaceActionId }), req.body);
    return services.identity.faceToken(await h.currentUser(req), actionId);
  });

  app.post('/me/face/complete', authRl, async (req) => {
    const { actionId } = parse(z.object({ actionId: FaceActionId }), req.body);
    const r = await services.identity.completeFace(await h.currentUser(req), actionId);
    return { faceProof: r.faceProof, expiresAt: r.expiresAt.toISOString() };
  });

  app.post('/me/push-token', auth, async (req) => {
    const body = parse(PushTokenReq, req.body);
    return services.devices.registerPushToken(
      req.auth!.userId,
      req.auth!.deviceId,
      body.token,
      body.environment ?? 'production',
    );
  });

  // Desregistra el push del dispositivo actual (la app lo llama al cerrar sesión / cambiar de cuenta).
  app.delete('/me/push-token', auth, async (req, reply) => {
    await services.devices.unregisterPushToken(req.auth!.userId, req.auth!.deviceId);
    return reply.status(204).send();
  });

  app.get('/wallets', auth, async (req) => {
    const q = parse(WalletsQuery, req.query ?? {});
    const wantsSync = q.sync === '1' || q.sync === 'true';
    if (deps.config.PROVIDERS_MODE === 'live' || wantsSync) {
      const minGap = wantsSync ? 2_500 : 4_000;
      await Promise.all([
        services.deposits.pollIfStale(minGap),
        services.pix.reconcileUserPendingOrders(req.auth!.userId, minGap),
        services.culqi.reconcileUserPendingOrders(req.auth!.userId, minGap),
      ]);
    }
    const fx = await getFxSettings(deps);
    const allWallets = await services.ledger.wallets(req.auth!.userId);
    const active = fx.value.enabled ? allWallets : allWallets.filter((w) => w.currency === 'COP');
    return { items: active.map(presentWallet) };
  });

  app.get('/limits', auth, async (req) => presentLimits(await services.limits.snapshot(await h.currentUser(req))));

  app.get('/transactions', auth, async (req) => {
    if (deps.config.PROVIDERS_MODE === 'live') {
      await Promise.all([
        services.deposits.pollIfStale(4_000),
        services.pix.reconcileUserPendingOrders(req.auth!.userId, 4_000),
        services.culqi.reconcileUserPendingOrders(req.auth!.userId, 4_000),
      ]);
    }
    const q = parse(TxQuery, req.query);
    return services.transactions.list(req.auth!.userId, q);
  });

  app.get('/devices', auth, async (req) => services.devices.list(req.auth!.userId, req.auth!.deviceId));

  app.delete('/devices/:id', signed, async (req, reply) => {
    const { id } = parse(IdParam, req.params);
    await services.devices.revoke(req.auth!.userId, id);
    return reply.status(204).send();
  });

  app.get('/me/security', auth, async (req) => {
    const user = await h.currentUser(req);
    return {
      idleTimeoutMinutes: 15,
      autoLockSeconds: 60,
      biometryRequired: true,
      hasPassword: Boolean(user.passwordHash),
      allowedIdleOptions: [0, 60, 300, 900],
      faceRequired: await services.identity.faceRequired(user),
      emailOtpAvailable: Boolean(deps.emailOtp?.isConfigured),
    };
  });

  app.post('/me/password', authRl, async (req) => {
    const body = parse(
      z.object({
        currentPassword: z.string().min(1).max(128).optional(),
        newPassword: z.string().min(4, 'La nueva contraseña debe tener al menos 4 caracteres').max(128),
        faceProof: z.string().min(10).max(200).optional(),
      }),
      req.body,
    );
    const proof = await services.identity.checkFaceProof(await h.currentUser(req), 'password_change', body.faceProof);
    await services.auth.changePassword(req.auth!.userId, { currentPassword: body.currentPassword, newPassword: body.newPassword });
    await services.identity.consumeFaceProof(proof);
    return { updated: true };
  });

  // ── Eliminación / cierre definitivo de cuenta por el titular (Apple Guideline 5.1.1(v)) ──
  const DeleteAccountBody = z.object({
    password: z.string().min(1).max(128).optional(),
    reason: z.string().trim().max(300).optional(),
  });

  const handleDeleteAccount = async (req: { auth?: { userId: string }; body: unknown; ip?: string; headers: Record<string, string | string[] | undefined> }) => {
    const body = parse(DeleteAccountBody, req.body ?? {});
    const ua = req.headers['user-agent'];
    return services.auth.deleteAccount(req.auth!.userId, body, {
      ip: req.ip,
      userAgent: typeof ua === 'string' ? ua : undefined,
    });
  };

  app.post('/me/delete', authRl, async (req) => handleDeleteAccount(req));
  app.delete('/me', authRl, async (req) => handleDeleteAccount(req));
}

