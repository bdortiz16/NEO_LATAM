import { autoApproveKyc } from '../../lib/flags.js';
import type { FastifyInstance } from 'fastify';
import type { Container } from '../../container.js';
import { AppError } from '../../lib/errors.js';
import type { RouteHelpers } from '../app.js';

export function registerKycRoutes(app: FastifyInstance, { services, deps }: Container, h: RouteHelpers) {
  const auth = { preHandler: [h.authenticate] };

  app.post('/kyc/sumsub/token', auth, async (req) => {
    const user = await h.currentUser(req);
    if (autoApproveKyc()) {
      await services.kyc.applyStatus(user, 'approved', { applicantId: null, reviewAnswer: 'GREEN', rejectLabels: [], rejectType: null });
    }
    const r = await services.kyc.sdkToken(user);
    return { token: r.token, levelName: r.levelName, expiresAt: r.expiresAt.toISOString() };
  });

  app.get('/kyc/status', auth, async (req) => {
    const user = await h.currentUser(req);
    if (autoApproveKyc() && user.kycStatus !== 'approved') {
      await services.kyc.applyStatus(user, 'approved', { applicantId: null, reviewAnswer: 'GREEN', rejectLabels: [], rejectType: null });
    }
    return services.kyc.status(user);
  });

  // Solo permitido en modo mock o con AUTO_APPROVE_KYC=true; en producción real no existe.
  app.post('/kyc/approve', auth, async (req) => {
    if (deps.config.PROVIDERS_MODE === 'live' && !autoApproveKyc()) {
      throw new AppError('NOT_FOUND', 'Ruta no encontrada');
    }
    const user = await h.currentUser(req);
    await services.kyc.applyStatus(user, 'approved', { applicantId: null, reviewAnswer: 'GREEN', rejectLabels: [], rejectType: null });
    return services.kyc.status(user);
  });

  // Server-to-server: autenticado por HMAC X-Payload-Digest sobre el cuerpo crudo.
  app.post('/webhooks/sumsub', async (req) => {
    const header = (n: string) => {
      const v = req.headers[n];
      return typeof v === 'string' ? v : undefined;
    };
    await services.kyc.handleWebhook(req.rawBody, header('x-payload-digest'), header('x-payload-digest-alg'));
    return { ok: true };
  });
}
