import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Container } from '../../container.js';
import { presentSession } from '../../domain/presenters.js';
import { parse, type RouteHelpers } from '../app.js';

const Phone = z.string().regex(/^\+[1-9]\d{7,14}$/, 'Teléfono en formato E.164');

const CollectorAddressSchema = z.object({
  zipCode: z.string().trim().min(4).max(16),
  street: z.string().trim().min(2).max(120),
  number: z.string().trim().min(1).max(20),
  complement: z.string().trim().max(80).optional(),
  neighborhood: z.string().trim().min(1).max(80),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(10),
  country: z.string().trim().min(2).max(4).default('BR'),
});

const RegisterCollectorBody = z.object({
  phone: Phone.optional(),
  email: z.string().trim().email().max(254),
  firstName: z.string().trim().min(2).max(80),
  lastName: z.string().trim().min(2).max(80),
  password: z.string().min(6).max(64),
  country: z.enum(['BR', 'PE', 'CL', 'MX']),
  entityType: z.enum(['individual', 'company']).optional().default('individual'),
  language: z.enum(['es', 'pt']).optional(),
  taxIdNumber: z.string().trim().min(6).max(20),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha YYYY-MM-DD'),
  nationality: z.string().trim().min(2).max(60).optional(),
  companyLegalName: z.string().trim().min(2).max(140).optional(),
  companyTradeName: z.string().trim().max(140).optional(),
  address: CollectorAddressSchema.optional(),
  deviceName: z.string().trim().min(1).max(100).optional(),
  devicePublicKey: z.string().min(80).max(120).optional(),
});

const SignupCollectorBody = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(64),
  country: z.enum(['BR', 'PE']),
  language: z.enum(['es', 'pt']).optional(),
});

const SignupVerifyBody = z.object({
  otpId: z.string().min(1).max(64),
  code: z.string().trim().regex(/^\d{6}$/, 'Código de 6 dígitos'),
  deviceName: z.string().trim().min(1).max(100).optional(),
  devicePublicKey: z.string().min(80).max(120).optional(),
});

const BeneficialOwnerSchema = z.object({
  fullName: z.string().trim().min(3).max(120),
  taxIdNumber: z.string().trim().min(5).max(24),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  ownershipPercent: z.number().min(1).max(100),
  role: z.string().trim().min(2).max(80),
  isPep: z.boolean(),
  isUsPerson: z.boolean(),
});

const QuestionnaireBody = z.object({
  occupationOrActivity: z.string().trim().min(2).max(160),
  monthlyIncomeOrRevenueRange: z.string().trim().min(2).max(120),
  sourceOfFunds: z.string().trim().min(2).max(240),
  operationsDescription: z.string().trim().max(400).optional(),
  isPep: z.boolean(),
  isUsPerson: z.boolean(),
  usPersonNumber: z.string().trim().max(30).optional(),
  sameTitularConfirmed: z.boolean(),
  taxIdNumber: z.string().trim().min(6).max(20).optional(),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha YYYY-MM-DD').optional(),
  beneficialOwners: z.array(BeneficialOwnerSchema).max(10).optional(),
});

const CompanyCodeBody = z.object({
  companyCode: z.string().trim().min(4).max(32),
});

const LanguageBody = z.object({
  language: z.enum(['es', 'pt']),
});

const LimitsBody = z.object({
  limitPerCollectionMinor: z.number().int().positive().nullable().optional(),
  limitDailyMinor: z.number().int().positive().nullable().optional(),
});

const BlockBody = z.object({
  reason: z.string().trim().max(200).optional(),
});

const IdParam = z.object({ id: z.string().min(1).max(64) });

export function registerCollectorRoutes(app: FastifyInstance, { services }: Container, h: RouteHelpers) {
  const rl = { config: h.authRateLimit };
  const auth = { preHandler: [h.authenticate] };
  const collectorOnly = { preHandler: [h.authenticate, h.requireAccountType(['collector'])] };
  const businessOnly = { preHandler: [h.authenticate, h.requireAccountType(['business'])] };

  /** Catálogo de países, monedas y proveedores configurados para Recaudadores. */
  app.get('/providers/countries', async () => services.collectors.listCountries());

  /** Registro de nuevo Recaudador (PF o PJ, por correo + contraseña) + Sumsub + Foxbit sub-member. */
  app.post('/collectors/register', rl, async (req) => {
    const body = parse(RegisterCollectorBody, req.body);
    const { session, collector } = await services.collectors.registerCollector(body);
    return {
      ...presentSession(session),
      collector,
    };
  });

  /** Registro por pasos (1/2): país + correo + contraseña → envía código OTP al correo. */
  app.post('/collectors/signup', rl, async (req) => {
    const r = await services.collectors.signupStart(parse(SignupCollectorBody, req.body));
    return { otpId: r.otpId, maskedEmail: r.maskedEmail, expiresAt: r.expiresAt.toISOString() };
  });

  /** Registro por pasos (2/2): confirma el código y abre sesión (la identidad se verifica después con Sumsub). */
  app.post('/collectors/signup/verify', rl, async (req) => {
    const { session, collector } = await services.collectors.signupVerify(parse(SignupVerifyBody, req.body));
    return { ...presentSession(session), collector };
  });

  /** «Verificar identidad»: Persona (KYC) o Empresa (KYB) → token del SDK de Sumsub. */
  app.post('/collectors/identity/start', collectorOnly, async (req) => {
    const body = parse(z.object({ entityType: z.enum(['individual', 'company']) }), req.body);
    return services.collectors.startIdentityVerification(await h.currentUser(req), body.entityType);
  });

  /** Inicio de sesión de un Recaudador existente por correo o teléfono + contraseña. */
  app.post('/collectors/login', rl, async (req) => {
    const body = parse(
      z.object({
        identifier: z.string().trim().min(4).max(254),
        password: z.string().min(4).max(64),
        deviceName: z.string().trim().min(1).max(100).optional(),
        devicePublicKey: z.string().min(80).max(120).optional(),
      }),
      req.body,
    );
    const { session, collector } = await services.collectors.loginCollector(body);
    return {
      ...presentSession(session),
      collector,
    };
  });

  /** Estado actual del recaudador (Sumsub KYC/KYB, cuestionario, Foxbit, empresa vinculada, límites). */
  app.get('/collectors/me', collectorOnly, async (req) => {
    return services.collectors.getCollectorMe(await h.currentUser(req));
  });

  /** Token del SDK nativo de Sumsub para verificación KYC (PF) o KYB (PJ) del Recaudador. */
  app.get('/collectors/kyc/sumsub-token', collectorOnly, async (req) => {
    return services.collectors.getCollectorSumsubToken(await h.currentUser(req));
  });

  /** Cuestionario de Origen de Fondos + PEP + US Person + Beneficiarios Finales → sincroniza por API a Foxbit. */
  app.post('/collectors/questionnaire', collectorOnly, async (req) => {
    const body = parse(QuestionnaireBody, req.body);
    return services.collectors.submitCollectorQuestionnaire(await h.currentUser(req), body);
  });

  /** Refresca el enlace KYC de Foxbit y sincroniza el estado actual del sub-member. */
  app.post('/collectors/kyc/link', collectorOnly, async (req) => {
    return services.collectors.refreshKycUrl(await h.currentUser(req));
  });

  /** Token Sumsub KYB y Cuestionario de Origen de Fondos para Empresas Colombianas. */
  app.get('/business/kyc/sumsub-token', businessOnly, async (req) => {
    return services.collectors.getBusinessSumsubToken(await h.currentUser(req));
  });
  app.post('/business/questionnaire', businessOnly, async (req) => {
    const body = parse(QuestionnaireBody, req.body);
    return services.collectors.submitBusinessQuestionnaire(await h.currentUser(req), body);
  });

  /** Cambia el idioma del recaudador (Español / Portugués). */
  app.patch('/collectors/language', collectorOnly, async (req) => {
    const { language } = parse(LanguageBody, req.body);
    return services.collectors.updateLanguage(await h.currentUser(req), language);
  });
  app.put('/collectors/language', collectorOnly, async (req) => {
    const { language } = parse(LanguageBody, req.body);
    return services.collectors.updateLanguage(await h.currentUser(req), language);
  });

  /** Valida un Código de Empresa y devuelve el nombre para confirmación antes de vincularse. */
  app.post('/collectors/company/lookup', auth, async (req) => {
    const { companyCode } = parse(CompanyCodeBody, req.body);
    return services.collectors.lookupCompanyByCode(companyCode);
  });

  /** Vincula al recaudador a una sola empresa (queda pendiente de aprobación de la empresa). */
  app.post('/collectors/company/link', collectorOnly, async (req) => {
    const { companyCode } = parse(CompanyCodeBody, req.body);
    return services.collectors.linkToCompany(await h.currentUser(req), companyCode);
  });

  // ── Cobros PIX del Recaudador (Fase 2 · Foxbit deposit_requests 1h + barrido automático a COP) ──

  app.post('/collectors/collections/pix', collectorOnly, async (req) => {
    const body = parse(
      z.object({
        amountBrlMinor: z.number().int().positive().max(100_000_000),
        idempotencyKey: z.string().trim().min(6).max(128).optional(),
      }),
      req.body,
    );
    return services.collectors.createPixCollection(await h.currentUser(req), body);
  });

  app.get('/collectors/collections', collectorOnly, async (req) => {
    return services.collectors.listCollectorCollections(await h.currentUser(req));
  });

  app.get('/collectors/collections/:id', collectorOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    return services.collectors.getCollectorCollection(await h.currentUser(req), id);
  });

  app.delete('/collectors/collections/:id', collectorOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    return services.collectors.cancelCollectorCollection(await h.currentUser(req), id);
  });

  // ── Gestión de Código de Empresa y Recaudadores (exclusivo Empresa) ──

  app.get('/business/company-code', businessOnly, async (req) => {
    return services.collectors.getOrCreateCompanyCode(await h.currentUser(req));
  });

  app.post('/business/company-code/regenerate', businessOnly, async (req) => {
    return services.collectors.regenerateCompanyCode(await h.currentUser(req));
  });

  app.get('/business/collectors', businessOnly, async (req) => {
    const collectors = await services.collectors.listCompanyCollectors(await h.currentUser(req));
    return { collectors };
  });

  app.get('/business/collectors/:id/photo', businessOnly, async (req, reply) => {
    const { id } = parse(IdParam, req.params);
    const photo = await services.collectors.getCollectorSelfiePhoto(await h.currentUser(req), id);
    if (!photo) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Foto de verificación aún no disponible' } });
    }
    return reply
      .header('Content-Type', photo.contentType)
      .header('Cache-Control', 'private, max-age=900')
      .send(photo.buffer);
  });

  app.post('/business/collectors/:id/approve', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    const body = parse(LimitsBody, req.body ?? {});
    return services.collectors.approveCollector(await h.currentUser(req), id, body);
  });

  app.post('/business/collectors/:id/block', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    const body = parse(BlockBody, req.body ?? {});
    return services.collectors.blockCollector(await h.currentUser(req), id, body.reason);
  });

  app.patch('/business/collectors/:id/limits', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    const body = parse(LimitsBody, req.body);
    return services.collectors.updateCollectorLimits(await h.currentUser(req), id, body);
  });
  app.put('/business/collectors/:id/limits', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    const body = parse(LimitsBody, req.body);
    return services.collectors.updateCollectorLimits(await h.currentUser(req), id, body);
  });

  app.get('/business/collections', businessOnly, async (req) => {
    const q = parse(
      z.object({
        collectorId: z.string().trim().min(1).max(64).optional(),
        country: z.enum(['BR', 'PE', 'CL', 'MX']).optional(),
        status: z.enum(['pending', 'paid', 'expired', 'returned', 'pending_settlement', 'canceled']).optional(),
        from: z.string().trim().optional(),
        to: z.string().trim().optional(),
      }),
      req.query ?? {},
    );
    return services.collectors.listBusinessCollections(await h.currentUser(req), q);
  });

  app.post('/business/collections/:id/retry', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    return services.collectors.retryFailedCollection(await h.currentUser(req), id);
  });

  app.get('/business/collections/export.csv', businessOnly, async (req, reply) => {
    const q = parse(
      z.object({
        collectorId: z.string().trim().min(1).max(64).optional(),
        country: z.enum(['BR', 'PE', 'CL', 'MX']).optional(),
        status: z.enum(['pending', 'paid', 'expired', 'returned', 'pending_settlement', 'canceled']).optional(),
        from: z.string().trim().optional(),
        to: z.string().trim().optional(),
      }),
      req.query ?? {},
    );
    const csv = await services.collectors.exportBusinessCollectionsCsv(await h.currentUser(req), q);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="neo-empresas-cobros.csv"')
      .send(csv);
  });

  app.get('/business/dispersions', businessOnly, async (req) => {
    return services.collectors.listBusinessDispersions(await h.currentUser(req));
  });

  app.post('/business/dispersions', businessOnly, async (req) => {
    const body = parse(
      z.object({
        destinationAccount: z.string().trim().min(3).max(120),
        destinationHolderName: z.string().trim().min(2).max(120),
        amountCopMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        reference: z.string().trim().max(140).optional(),
        idempotencyKey: z.string().trim().min(6).max(128).optional(),
        rail: z.enum(['breb', 'ach']).optional(),
        destinationBank: z.string().trim().max(80).optional(),
        destinationAccountType: z.enum(['savings', 'checking']).optional(),
        destinationDocumentType: z.preprocess(
          (v) => (typeof v === 'string' && v.trim() ? v.trim().toUpperCase() : undefined),
          z.enum(['CC', 'CE', 'NIT', 'PA', 'TI', 'PPT']).optional(),
        ),
        destinationDocumentNumber: z.string().trim().max(30).optional(),
      }),
      req.body,
    );
    return services.collectors.createBusinessDispersion(await h.currentUser(req), body);
  });

  app.get('/business/beneficiaries', businessOnly, async (req) => {
    return services.collectors.listBusinessBeneficiaries(await h.currentUser(req));
  });

  app.post('/business/beneficiaries', businessOnly, async (req) => {
    const body = parse(
      z.object({
        holderName: z.string().trim().min(2).max(120),
        documentType: z.enum(['CC', 'CE', 'NIT', 'PA']),
        documentNumber: z.string().trim().min(4).max(30),
        destinationType: z.enum(['breb', 'bank_account']),
        bankName: z.string().trim().min(2).max(80),
        accountType: z.enum(['breb_key', 'savings', 'checking']),
        accountNumberOrKey: z.string().trim().min(3).max(120),
        alias: z.string().trim().max(80).optional(),
      }),
      req.body,
    );
    return services.collectors.createBusinessBeneficiary(await h.currentUser(req), body);
  });

  app.delete('/business/beneficiaries/:id', businessOnly, async (req) => {
    const { id } = parse(IdParam, req.params);
    return services.collectors.deleteBusinessBeneficiary(await h.currentUser(req), id);
  });
}
