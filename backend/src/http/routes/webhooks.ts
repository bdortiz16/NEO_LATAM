import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Container } from '../../container.js';
import { AppError } from '../../lib/errors.js';

export function registerWebhookRoutes(app: FastifyInstance, { services, deps }: Container) {
  const { logger } = deps;
  /**
   * Webhooks de Mono (Bre-B Participant · Target Resolutions & Outgoing Transfers).
   * Autenticado mediante firma HMAC-SHA256 en el header `Mono-Signature` sobre el cuerpo crudo.
   */
  const handleMono = async (req: { headers: Record<string, string | string[] | undefined>; rawBody?: Buffer; body: unknown }) => {
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
    };
    const sig = header('mono-signature') ?? header('x-mono-signature');
    return services.transfers.handleMonoWebhook(req.rawBody, sig, req.body);
  };

  app.post('/webhooks/mono', handleMono);
  app.post('/Webhook', handleMono);
  app.post('/webhook', handleMono);

  /**
   * Webhooks de Ia2Pay (PIX ↔ USDT).
   * Responde 200 a verificaciones de disponibilidad (GET) y registra notificaciones entrantes (POST).
   */
  app.get('/webhooks/ia2pay', async () => ({ ok: true, service: 'neo-ia2pay-webhook' }));
  // Rate limit por IP: el webhook es público y dispara consultas a Ia2Pay (una por request).
  app.post('/webhooks/ia2pay', { config: { rateLimit: { max: 60, timeWindow: 60_000 } } }, async (req) => {
    const secret = process.env.IA2PAY_WEBHOOK_SECRET?.trim();
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
    };
    const sig = header('x-signature') ?? header('x-ia2pay-signature') ?? header('x-webhook-signature');
    const raw = (req as { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));

    // Con secreto configurado la firma es OBLIGATORIA (falta o inválida → 401).
    // Sin secreto (IA2PAY_WEBHOOK_SECRET aún no configurado en producción) NO es fail-closed: se procesa, pero el
    // payload solo sirve para localizar UNA orden (un único order_id por request) cuyo estado real se consulta
    // siempre a la API de Ia2Pay antes de acreditar; el payload nunca decide el pago.
    if (secret) {
      if (!sig) {
        logger.warn({ hasSig: false }, 'ia2pay webhook missing signature');
        throw new AppError('UNAUTHORIZED', 'Firma de webhook Ia2Pay requerida');
      }
      const expected = createHmac('sha256', secret).update(raw).digest('hex');
      const provided = sig.replace(/^sha256=/i, '').trim().toLowerCase();
      const ok =
        provided.length === expected.length &&
        timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
      if (!ok) {
        logger.warn({ hasSig: true }, 'ia2pay webhook signature mismatch');
        throw new AppError('UNAUTHORIZED', 'Firma de webhook Ia2Pay inválida');
      }
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    logger.info(
      {
        event: body.event ?? body.type ?? null,
        orderId: body.order_id ?? (body.data as Record<string, unknown> | undefined)?.order_id ?? null,
        status: body.status ?? (body.data as Record<string, unknown> | undefined)?.status ?? null,
        hasSignatureHeader: Boolean(sig),
      },
      'ia2pay webhook received',
    );
    const result = await services.pix.handleIa2PayWebhook(req.body);
    if (!result.matched) {
      // No es una orden de Personas: puede ser un cobro PIX de un Recaudador (Ia2Pay activo).
      const col = await services.collectors.handleIa2PayCollectionWebhook(req.body);
      if (col.matched) return { ok: true, received: true, matched: true, orderId: col.collectionId, scope: 'collector' };
    }
    return { ok: true, received: true, ...result };
  });

  /**
   * Webhooks de Culqi (Perú: Yape, Plin / Billeteras QR, PagoEfectivo, Tarjetas).
   * Siempre verifica el estado real consultando la API de Culqi antes de acreditar COP.
   */
  app.get('/webhooks/culqi', async () => ({ ok: true, service: 'neo-culqi-webhook' }));
  app.post('/webhooks/culqi', async (req) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    logger.info({ event: body.type ?? body.event ?? null }, 'culqi webhook received');
    const result = await services.culqi.handleWebhook(req.body);
    return { ok: true, received: true, ...result };
  });

  /**
   * Webhooks de Foxbit Partners API v3 (SUB_MEMBER_KYC, SUB_MEMBER_DEPOSIT, SUB_MEMBER_WITHDRAW).
   * Valida la firma V2 en el header `X-FB-SIGNATURE` sobre el rawBody exacto recibido.
   */
  app.get('/webhooks/foxbit', async () => ({ ok: true, service: 'neo-foxbit-webhook' }));
  app.post('/webhooks/foxbit', async (req) => {
    const header = (name: string) => {
      const v = req.headers[name];
      return typeof v === 'string' ? v : Array.isArray(v) ? v[0] : undefined;
    };
    const sig = header('x-fb-signature');
    const raw = (req as { rawBody?: Buffer }).rawBody;
    return services.collectors.handleFoxbitWebhook(raw, sig, req.body);
  });
}
