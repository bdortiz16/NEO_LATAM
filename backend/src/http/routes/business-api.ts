import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BUSINESS_API_SCOPES, type BusinessApiScope } from '../../domain/types.js';
import type { Container } from '../../container.js';
import { AppError } from '../../lib/errors.js';
import { AMBIGUOUS_PROVIDER_REASON } from '../../lib/provider-errors.js';
import { parse, type RouteHelpers } from '../app.js';
import { buildBusinessApiOpenApiSpec } from '../business-api-openapi.js';

const UseCaseEnum = z.enum(['collections_qr', 'dispersions_payouts', 'erp_reconciliation', 'marketplace_gateway']);
const VolumeEnum = z.enum(['under_50m', '50m_250m', '250m_1000m', 'over_1000m']);
const ScopeEnum = z.enum(BUSINESS_API_SCOPES);

const QuestionnaireSchema = z.object({
  signerName: z.string().trim().min(5).max(120),
  signerRole: z.string().trim().min(2).max(80),
  signerDocType: z.enum(['CC', 'CE', 'PA']),
  signerDocNumber: z.string().trim().min(5).max(30),
  hasLegalAuthority: z.boolean(),
  useCases: z.array(UseCaseEnum).min(1).max(4),
  secretStorageConfirmed: z.boolean(),
  estimatedMonthlyVolumeCop: VolumeEnum,
  securityEmail: z.string().trim().email().max(254),
});

const DeclarationsSchema = z.object({
  acceptedTerms: z.boolean(),
  acceptedCredentialCustody: z.boolean(),
  acceptedBrebRules: z.boolean(),
  acceptedComplianceSagrilaft: z.boolean(),
  acceptedDataProcessing: z.boolean(),
});

const AcceptAgreementBody = z.object({
  questionnaire: QuestionnaireSchema,
  declarations: DeclarationsSchema,
  documentSha256: z.string().trim().regex(/^[0-9a-f]{64}$/i, 'Hash SHA-256 del contrato inválido'),
  otpId: z.string().min(1).max(64),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
});

const CreateClientBody = z.object({
  name: z.string().trim().min(2).max(60),
  scopes: z.array(ScopeEnum).min(1).max(3),
  allowedIps: z.array(z.string().trim().max(64)).max(20).optional(),
  maxDisbursementMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  dailyDisbursementLimitMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  webhookUrl: z.string().trim().max(400).nullable().optional(),
  otpId: z.string().min(1).max(64),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
});

const UpdateClientBody = z.object({
  name: z.string().trim().min(2).max(60).optional(),
  status: z.enum(['active', 'paused']).optional(),
  scopes: z.array(ScopeEnum).min(1).max(3).optional(),
  allowedIps: z.array(z.string().trim().max(64)).max(20).optional(),
  maxDisbursementMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  dailyDisbursementLimitMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  webhookUrl: z.string().trim().max(400).nullable().optional(),
  otpId: z.string().min(1).max(64).optional(),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos').optional(),
});

const RotateClientBody = z.object({
  otpId: z.string().min(1).max(64),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
});

const RevokeClientBody = z.object({
  reason: z.string().trim().max(200).optional(),
});

const IdParam = z.object({ id: z.string().trim().min(1).max(96) });

const OAuthTokenBody = z.object({
  grant_type: z.literal('client_credentials').optional(),
  client_id: z.string().trim().min(6).max(120).optional(),
  client_secret: z.string().trim().min(12).max(200).optional(),
  scope: z.string().trim().max(200).optional(),
});

const ResolveBody = z.object({
  value: z.string().trim().min(3).max(500),
  format: z.enum(['plain_key', 'emvco_qr']).optional(),
});

const CreateQrBody = z.object({
  usageMode: z.enum(['multiple_use', 'single_use']).default('single_use'),
  amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  expirationSeconds: z.coerce.number().int().min(60).max(30 * 86_400).optional(),
  label: z.string().trim().max(80).optional(),
});

const CreateCollectionBody = z.object({
  usageMode: z.enum(['single_use', 'multiple_use']).default('single_use'),
  label: z.string().trim().min(2).max(80),
  suffix: z.string().trim().max(24).optional(),
  amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  expirationSeconds: z.coerce.number().int().min(300).max(30 * 86_400).optional(),
  includeQr: z.boolean().optional(),
});

const PrimaryKeyBody = z.object({
  kind: z.enum(['name', 'document', 'number']),
  value: z.string().trim().min(1).max(120),
});

const DisperseBody = z.object({
  targetKey: z.string().trim().min(2).max(160),
  targetId: z.string().trim().max(120).nullable().optional(),
  holderName: z.string().trim().min(1).max(140).nullable().optional(),
  amountMinor: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  description: z.string().trim().max(140).optional(),
  sourceAccountId: z.string().trim().max(64).nullable().optional(),
  externalReference: z.string().trim().max(96).nullable().optional(),
});

const MovementsQuery = z.object({
  type: z.enum(['deposit', 'transfer']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const DispersionsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

function reqMeta(req: FastifyRequest) {
  return {
    ip: req.ip || '0.0.0.0',
    userAgent: String(req.headers['user-agent'] ?? 'unknown'),
  };
}

function headerValue(req: FastifyRequest, name: string): string | undefined {
  const v = req.headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0]?.trim() || undefined;
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function extractBasicAuth(req: FastifyRequest): { clientId: string; clientSecret: string } | null {
  const auth = headerValue(req, 'authorization');
  if (!auth || !auth.toLowerCase().startsWith('basic ')) return null;
  const decoded = Buffer.from(auth.slice(6).trim(), 'base64').toString('utf8');
  const idx = decoded.indexOf(':');
  if (idx <= 0) return null;
  return { clientId: decoded.slice(0, idx), clientSecret: decoded.slice(idx + 1) };
}

/**
 * Rutas de gestión del módulo API Bre-B (portal web Neo Empresas: /v1/business/api/*)
 * y endpoints públicos de consumo B2B (/v1/external/oauth/token y /v1/external/breb/*).
 */
export function registerBusinessApiRoutes(app: FastifyInstance, { services }: Container, h: RouteHelpers) {
  const auth = { preHandler: [h.authenticate] };
  const presentCode = (r: { otpId: string; maskedEmail: string; expiresAt: Date }) => ({
    otpId: r.otpId,
    maskedEmail: r.maskedEmail,
    expiresAt: r.expiresAt.toISOString(),
  });

  // ───────────── Gestión en Portal Web Neo Empresas (/v1/business/api/*) ─────────────

  app.get('/business/api/status', auth, async (req) => {
    return services.businessApi.getPortalStatus(await h.currentUser(req));
  });

  app.post('/business/api/agreement/preview', auth, async (req) => {
    const user = await h.currentUser(req);
    return services.businessApi.previewAgreement(user, parse(QuestionnaireSchema, req.body));
  });

  app.post('/business/api/agreement/otp', auth, async (req) => {
    const user = await h.currentUser(req);
    return presentCode(await services.businessApi.startAgreementOtp(user));
  });

  app.post('/business/api/agreement/accept', auth, async (req) => {
    const user = await h.currentUser(req);
    const body = parse(AcceptAgreementBody, req.body);
    return services.businessApi.acceptAgreement(user, body, reqMeta(req));
  });

  app.get('/business/api/agreement/certificate', auth, async (req) => {
    return services.businessApi.getAgreementCertificate(await h.currentUser(req));
  });

  app.post('/business/api/clients/otp', auth, async (req) => {
    const user = await h.currentUser(req);
    return presentCode(await services.businessApi.startClientOtp(user));
  });

  app.post('/business/api/clients', auth, async (req, reply) => {
    const user = await h.currentUser(req);
    const b = parse(CreateClientBody, req.body);
    const created = await services.businessApi.createClient(
      user,
      {
        name: b.name,
        scopes: b.scopes,
        allowedIps: b.allowedIps,
        maxDisbursementMinor: b.maxDisbursementMinor != null ? BigInt(b.maxDisbursementMinor) : null,
        dailyDisbursementLimitMinor: b.dailyDisbursementLimitMinor != null ? BigInt(b.dailyDisbursementLimitMinor) : null,
        webhookUrl: b.webhookUrl ?? null,
        otpId: b.otpId,
        code: b.code,
      },
      reqMeta(req),
    );
    return reply.status(201).send(created);
  });

  app.patch('/business/api/clients/:id', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(IdParam, req.params);
    const b = parse(UpdateClientBody, req.body);
    return services.businessApi.updateClient(
      user,
      id,
      {
        name: b.name,
        status: b.status,
        scopes: b.scopes,
        allowedIps: b.allowedIps,
        maxDisbursementMinor:
          b.maxDisbursementMinor === undefined ? undefined : b.maxDisbursementMinor === null ? null : BigInt(b.maxDisbursementMinor),
        dailyDisbursementLimitMinor:
          b.dailyDisbursementLimitMinor === undefined
            ? undefined
            : b.dailyDisbursementLimitMinor === null
              ? null
              : BigInt(b.dailyDisbursementLimitMinor),
        webhookUrl: b.webhookUrl,
        otpId: b.otpId,
        code: b.code,
      },
      reqMeta(req),
    );
  });

  app.post('/business/api/clients/:id/rotate', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(IdParam, req.params);
    const b = parse(RotateClientBody, req.body);
    return services.businessApi.rotateClientSecret(user, id, b, reqMeta(req));
  });

  app.delete('/business/api/clients/:id', auth, async (req) => {
    const user = await h.currentUser(req);
    const { id } = parse(IdParam, req.params);
    const b = parse(RevokeClientBody, req.body ?? {});
    return services.businessApi.revokeClient(user, id, b.reason, reqMeta(req));
  });

  // ───────────── API Pública B2B Bre-B (/v1/external/*) ─────────────

  const openApiSpec = buildBusinessApiOpenApiSpec();
  app.get('/external/health', async () => ({
    ok: true,
    service: 'neo-breb-business-api',
    version: '1.0.0',
    time: new Date().toISOString(),
  }));

  app.get('/external/openapi.json', async (_req, reply) => {
    reply.header('Content-Type', 'application/json; charset=utf-8');
    reply.header('Cache-Control', 'public, max-age=300');
    return openApiSpec;
  });

  const oauthRl = { config: { rateLimit: { max: 20, timeWindow: 60_000 } } };

  app.post('/external/oauth/token', oauthRl, async (req) => {
    const body = parse(OAuthTokenBody, req.body ?? {});
    const basic = extractBasicAuth(req);
    const clientId = basic?.clientId ?? body.client_id;
    const clientSecret = basic?.clientSecret ?? body.client_secret;
    if (body.grant_type && body.grant_type !== 'client_credentials') {
      throw new AppError('VALIDATION_ERROR', 'Solo se soporta grant_type=client_credentials.');
    }
    if (!clientId || !clientSecret) {
      throw new AppError('UNAUTHORIZED', 'Envía client_id y client_secret por HTTP Basic Auth o en el cuerpo JSON.');
    }
    return services.businessApi.issueAccessToken({
      clientId,
      clientSecret,
      requestedScope: body.scope,
      ip: req.ip || '0.0.0.0',
    });
  });

  const requireApi = (req: FastifyRequest, scope: BusinessApiScope, bucket: 'read' | 'write' | 'disperse') =>
    services.businessApi.authenticateRequest(headerValue(req, 'authorization'), scope, bucket, req.ip || '0.0.0.0');

  // ── Consultar (breb:read) ──

  app.get('/external/breb/balance', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    return services.businessApi.apiGetBalance(ctx);
  });

  app.post('/external/breb/resolve', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    return services.businessApi.apiResolveTarget(ctx, parse(ResolveBody, req.body));
  });

  app.get('/external/breb/qrs', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    return services.businessApi.apiListQrs(ctx);
  });

  app.get('/external/breb/collections', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    return services.businessApi.apiListCollections(ctx);
  });

  app.get('/external/breb/collections/:id', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    const { id } = parse(IdParam, req.params);
    return services.businessApi.apiGetCollection(ctx, id);
  });

  app.get('/external/breb/collections/:id/qr', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    const { id } = parse(IdParam, req.params);
    return services.businessApi.apiGetCollectionQr(ctx, id);
  });

  app.get('/external/breb/dispersions', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    const q = parse(DispersionsQuery, req.query ?? {});
    return services.businessApi.apiListDispersions(ctx, q.limit);
  });

  app.get('/external/breb/dispersions/:id', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    const { id } = parse(IdParam, req.params);
    return services.businessApi.apiGetDispersion(ctx, id);
  });

  app.get('/external/breb/movements', async (req) => {
    const ctx = await requireApi(req, 'breb:read', 'read');
    const q = parse(MovementsQuery, req.query ?? {});
    return services.businessApi.apiListMovements(ctx, q);
  });

  // ── Generar (breb:generate) ──

  app.post('/external/breb/primary-key', async (req, reply) => {
    const ctx = await requireApi(req, 'breb:generate', 'write');
    const key = await services.businessApi.apiEnsurePrimaryKey(ctx, parse(PrimaryKeyBody, req.body));
    return reply.status(201).send(key);
  });

  app.post('/external/breb/qrs', async (req, reply) => {
    const ctx = await requireApi(req, 'breb:generate', 'write');
    const b = parse(CreateQrBody, req.body ?? {});
    const qr = await services.businessApi.apiCreateQr(ctx, {
      usageMode: b.usageMode,
      amountMinor: b.amountMinor ? BigInt(b.amountMinor) : undefined,
      expirationSeconds: b.expirationSeconds,
      label: b.label,
      idempotencyKey: headerValue(req, 'idempotency-key'),
    });
    return reply.status(201).send(qr);
  });

  app.post('/external/breb/collections', async (req, reply) => {
    const ctx = await requireApi(req, 'breb:generate', 'write');
    const b = parse(CreateCollectionBody, req.body ?? {});
    const created = await services.businessApi.apiCreateCollection(ctx, {
      usageMode: b.usageMode,
      label: b.label,
      suffix: b.suffix,
      amountMinor: b.amountMinor ? BigInt(b.amountMinor) : undefined,
      expirationSeconds: b.expirationSeconds,
      includeQr: b.includeQr,
      idempotencyKey: headerValue(req, 'idempotency-key'),
    });
    return reply.status(201).send(created);
  });

  app.delete('/external/breb/collections/:id', async (req) => {
    const ctx = await requireApi(req, 'breb:generate', 'write');
    const { id } = parse(IdParam, req.params);
    return services.businessApi.apiDisableCollection(ctx, id);
  });

  // ── Dispersar (breb:disperse) ──

  app.post('/external/breb/dispersions', async (req, reply) => {
    const ctx = await requireApi(req, 'breb:disperse', 'disperse');
    const idempotencyKey = headerValue(req, 'idempotency-key');
    if (!idempotencyKey) {
      throw new AppError(
        'VALIDATION_ERROR',
        'El encabezado Idempotency-Key es obligatorio en dispersiones Bre-B para evitar pagos duplicados.',
        { field: 'Idempotency-Key' },
      );
    }
    const b = parse(DisperseBody, req.body);
    const res = await services.businessApi.apiDisperseBreb(ctx, {
      targetKey: b.targetKey,
      targetId: b.targetId ?? null,
      holderName: b.holderName ?? null,
      amountMinor: BigInt(b.amountMinor),
      description: b.description,
      sourceAccountId: b.sourceAccountId ?? null,
      externalReference: b.externalReference ?? null,
      idempotencyKey,
    });
    const status = res.idempotentReplay ? 200 : res.failureReason === AMBIGUOUS_PROVIDER_REASON ? 202 : 201;
    return reply.status(status).send(res);
  });
}
