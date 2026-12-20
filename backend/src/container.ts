import { randomBytes } from 'node:crypto';
import type { JWTVerifyGetKey } from 'jose';
import { pino, type Logger } from 'pino';
import type { AppConfig } from './config.js';
import { systemClock, type Clock } from './lib/clock.js';
import { createMemoryRepositories } from './repositories/memory.js';
import type { Repositories } from './repositories/types.js';
import type { AmlProvider, BrlLiquidityProvider, CoinsendaGateway, EmailOtpSender, KycProvider, MonoGateway, OtpSender } from './ports/index.js';
import { MockCoinsendaGateway } from './adapters/coinsenda/mock.js';
import { LiveCoinsendaGateway } from './adapters/coinsenda/live.js';
import { MockMonoGateway } from './adapters/mono/mock.js';
import { LiveMonoGateway } from './adapters/mono/live.js';
import { LiveIa2PayGateway, MockIa2PayGateway, type Ia2PayGateway } from './adapters/ia2pay/index.js';
import { LiveCulqiGateway, MockCulqiGateway, type CulqiGateway } from './adapters/culqi/index.js';
import { LiveFoxbitGateway, MockFoxbitGateway, type FoxbitGateway } from './adapters/foxbit/index.js';
import { UnconfiguredCopDispersorProvider, type CopDispersorProvider } from './providers/types.js';
import { LiveSumsubProvider, MockSumsubProvider } from './adapters/sumsub/provider.js';
import { LiveSartblockProvider, MockAmlProvider } from './adapters/sartblock/provider.js';
import { LiveBrlLiquidityProvider, MockBrlLiquidityProvider } from './adapters/brl/provider.js';
import { MockOtpSender, UnconfiguredOtpSender } from './adapters/otp/sender.js';
import { TwilioWhatsAppOtpSender } from './adapters/otp/twilio.js';
import { MockEmailOtpSender, ResendEmailOtpSender, UnconfiguredEmailOtpSender } from './adapters/otp/resend.js';
import { KeyedMutex, type ServiceDeps } from './services/deps.js';
import { LedgerService } from './services/ledger.js';
import { LimitsService } from './services/limits.js';
import { IdempotencyService } from './services/idempotency.js';
import { AuthService } from './services/auth.js';
import { SignatureService } from './services/signature.js';
import { IdentityService } from './services/identity.js';
import { KycService } from './services/kyc.js';
import { BrebService } from './services/breb.js';
import { CardService } from './services/cards.js';
import { BeneficiaryService } from './services/beneficiaries.js';
import { TransferService } from './services/transfers.js';
import { FxService } from './services/fx.js';
import { BusinessService } from './services/business.js';
import { BusinessApiService } from './services/business-api.js';
import { CollectorService } from './services/collectors.js';
import { DepositService } from './services/deposits.js';
import { DeviceService, TransactionService } from './services/feed.js';
import { EventBus } from './services/events.js';
import { AuditService } from './services/admin/audit.js';
import { AdminAuthService } from './services/admin/auth.js';
import { AdminCustomerService } from './services/admin/customers.js';
import { AdminCardService } from './services/admin/cards.js';
import { AdminTransactionService } from './services/admin/transactions.js';
import { ComplianceService } from './services/admin/compliance.js';
import { ProviderHealthService } from './services/admin/providers.js';
import { PixRoutingService } from './services/admin/pix-routing.js';
import { SavingsService } from './services/savings.js';
import { LoansService } from './services/loans.js';
import { PixService } from './services/pix.js';
import { CulqiService } from './services/culqi.js';
import { LimitsConfigService, TreasuryService } from './services/admin/treasury.js';
import { DashboardService } from './services/admin/dashboard.js';
import { StreamService } from './services/admin/stream.js';
import { PushNotificationService } from './services/push.js';
import { createCfAccessVerifier } from './http/cf-access.js';

/** Rutas de log con secretos/PII que pino debe ocultar. */
export const LOG_REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers["x-cuypay-signature"]',
  'req.headers["x-payload-digest"]',
  'req.headers["x-admin-key"]',
  'req.headers["cf-access-jwt-assertion"]',
  'req.headers["x-neo-signature"]',
  'req.headers.cookie',
  '*.password',
  '*.currentPassword',
  '*.newPassword',
  '*.mfaToken',
  '*.totpSecret',
  '*.temporaryPassword',
  '*.otpCode',
  '*.code',
  '*.devicePublicKey',
  '*.signature',
  '*.refreshToken',
  '*.accessToken',
  '*.access_token',
  '*.clientSecret',
  '*.client_secret',
  '*.webhookSecret',
  '*.token',
  '*.documentNumber',
  '*.privateKey',
  '*.email',
  '*.phone',
];

export function createLogger(config: AppConfig): Logger {
  return pino({
    level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
    redact: { paths: LOG_REDACT_PATHS, censor: '[REDACTED]' },
    base: { service: 'cuypay-backend' },
  });
}

export interface ContainerOverrides {
  clock?: Clock;
  repos?: Repositories;
  logger?: Logger;
  coinsenda?: CoinsendaGateway;
  mono?: MonoGateway | null;
  ia2pay?: Ia2PayGateway | null;
  culqi?: CulqiGateway | null;
  foxbit?: FoxbitGateway;
  copDispersor?: CopDispersorProvider;
  kyc?: KycProvider;
  aml?: AmlProvider;
  brl?: BrlLiquidityProvider;
  otp?: OtpSender;
  emailOtp?: EmailOtpSender;
  events?: EventBus;
  /** JWKS de Cloudflare Access (tests); por defecto el remoto del equipo. */
  cfAccessKeySet?: JWTVerifyGetKey;
}

export function createContainer(config: AppConfig, o: ContainerOverrides = {}) {
  const clock = o.clock ?? systemClock;
  const logger = o.logger ?? createLogger(config);
  const live = config.PROVIDERS_MODE === 'live';

  const coinsenda =
    o.coinsenda ??
    (live
      ? new LiveCoinsendaGateway({
          domain: config.COINSENDA_DOMAIN,
          email: config.COINSENDA_EMAIL!,
          privateKeyPem: config.COINSENDA_PRIVATE_KEY_PEM!,
          brebDepositAccountId: config.COINSENDA_BREB_DEPOSIT_ACCOUNT_ID!,
          copAccountId: config.COINSENDA_COP_ACCOUNT_ID!,
          brebWithdrawProviderId: config.COINSENDA_BREB_WITHDRAW_PROVIDER_ID,
          logger,
        })
      : new MockCoinsendaGateway(clock));

  const monoExplicitOff = config.BREB_PAYOUT_PROVIDER === 'coinsenda';
  const hasMonoCreds = Boolean(config.MONO_CLIENT_ID && config.MONO_CLIENT_SECRET);
  const useMono = o.mono !== undefined ? Boolean(o.mono) : !monoExplicitOff && (config.BREB_PAYOUT_PROVIDER === 'mono' || hasMonoCreds);
  const mono: MonoGateway | null =
    o.mono !== undefined
      ? o.mono
      : !useMono
        ? null
        : live && hasMonoCreds
          ? new LiveMonoGateway({
              baseUrl: config.MONO_BASE_URL,
              clientId: config.MONO_CLIENT_ID!,
              clientSecret: config.MONO_CLIENT_SECRET!,
              scope: config.MONO_SCOPE,
              tenantAccountId: config.MONO_TENANT_ACCOUNT_ID,
              webhookSecret: [config.MONO_WEBHOOK_SECRET, config.MONO_SANDBOX_WEBHOOK_SECRET],
              logger,
            })
          : new MockMonoGateway(clock);

  const kyc =
    o.kyc ??
    (live && config.SUMSUB_APP_TOKEN && config.SUMSUB_SECRET_KEY
      ? new LiveSumsubProvider({ baseUrl: config.SUMSUB_BASE_URL, appToken: config.SUMSUB_APP_TOKEN!, secretKey: config.SUMSUB_SECRET_KEY!, logger })
      : new MockSumsubProvider());
  const aml =
    o.aml ??
    (live && config.SARTBLOCK_API_KEY
      ? new LiveSartblockProvider({ baseUrl: config.SARTBLOCK_BASE_URL!, apiKey: config.SARTBLOCK_API_KEY!, logger })
      : new MockAmlProvider());
  // TODO(brl-partner): el socio BRL aún no está definido; en modo live se usa el stub que responde PROVIDER_ERROR
  // salvo que se fuerce el mock con BRL_PROVIDER_MODE=mock.
  const brlMode = config.BRL_PROVIDER_MODE ?? config.PROVIDERS_MODE;
  const brl = o.brl ?? (brlMode === 'live' ? new LiveBrlLiquidityProvider(clock) : new MockBrlLiquidityProvider(clock));
  const otp =
    o.otp ??
    (config.OTP_PROVIDER_MODE === 'twilio' && config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN
      ? new TwilioWhatsAppOtpSender({
          accountSid: config.TWILIO_ACCOUNT_SID,
          authToken: config.TWILIO_AUTH_TOKEN,
          verifyServiceSid: config.TWILIO_VERIFY_SERVICE_SID,
          whatsappFrom: config.TWILIO_WHATSAPP_FROM,
          whatsappContentSid: config.TWILIO_WHATSAPP_CONTENT_SID,
          smsFrom: config.TWILIO_SMS_FROM,
          logger,
        })
      : config.OTP_PROVIDER_MODE === 'live'
        ? new UnconfiguredOtpSender()
        : new MockOtpSender(logger));
  const emailOtp =
    o.emailOtp ??
    (config.RESEND_API_KEY
      ? new ResendEmailOtpSender({
          apiKey: config.RESEND_API_KEY,
          fromEmail: config.RESEND_FROM_EMAIL,
          logger,
        })
      : live
        ? new UnconfiguredEmailOtpSender()
        : new MockEmailOtpSender(logger));

  const hasIa2PayCreds = Boolean(config.IA2PAY_API_KEY && config.IA2PAY_API_SECRET);
  const ia2pay: Ia2PayGateway | null =
    o.ia2pay !== undefined
      ? o.ia2pay
      : live && hasIa2PayCreds
        ? new LiveIa2PayGateway({
            baseUrl: config.IA2PAY_BASE_URL,
            apiKey: config.IA2PAY_API_KEY!,
            apiSecret: config.IA2PAY_API_SECRET!,
            logger,
          })
        : live
          ? null
          : new MockIa2PayGateway();

  const hasCulqiCreds = Boolean(config.CULQI_PUBLIC_KEY && config.CULQI_SECRET_KEY);
  const culqi: CulqiGateway | null =
    o.culqi !== undefined
      ? o.culqi
      : hasCulqiCreds
        ? new LiveCulqiGateway({
            baseUrl: config.CULQI_BASE_URL,
            publicKey: config.CULQI_PUBLIC_KEY!,
            secretKey: config.CULQI_SECRET_KEY!,
            logger,
          })
        : live
          ? null
          : new MockCulqiGateway();

  const hasFoxbitCreds = Boolean(config.FOXBIT_API_KEY && config.FOXBIT_API_SECRET);
  const foxbit: FoxbitGateway =
    o.foxbit !== undefined
      ? o.foxbit
      : hasFoxbitCreds
        ? new LiveFoxbitGateway({
            baseUrl: config.FOXBIT_BASE_URL,
            apiKey: config.FOXBIT_API_KEY!,
            apiSecret: config.FOXBIT_API_SECRET!,
            webhookSecret: config.FOXBIT_WEBHOOK_SECRET,
            environment: config.FOXBIT_ENVIRONMENT,
            logger,
          })
        : new MockFoxbitGateway(
            clock,
            config.FOXBIT_WEBHOOK_SECRET ??
              // En producción el mock no debe tener un secreto público conocido (webhooks forjables).
              (config.NODE_ENV === 'production' ? randomBytes(32).toString('hex') : 'foxbit-mock-webhook-secret'),
          );

  const copDispersor: CopDispersorProvider = o.copDispersor ?? new UnconfiguredCopDispersorProvider();

  const repos = o.repos ?? createMemoryRepositories();
  const events = o.events ?? new EventBus(logger);
  const deps: ServiceDeps = {
    config,
    repos,
    clock,
    logger,
    coinsenda,
    mono,
    ia2pay,
    culqi,
    foxbit,
    copDispersor,
    kyc,
    aml,
    brl,
    otp,
    emailOtp,
    events,
  };
  const mutex = new KeyedMutex();
  const ledger = new LedgerService(deps);
  const limits = new LimitsService(deps);
  const idempotency = new IdempotencyService(deps);
  const beneficiaries = new BeneficiaryService(deps);
  const devices = new DeviceService(deps);

  // ── Portal admin ──
  const audit = new AuditService(deps);
  const adminCustomers = new AdminCustomerService(deps, audit, ledger, limits, devices, mutex);
  const compliance = new ComplianceService(deps, audit, beneficiaries, adminCustomers);
  compliance.start();
  const push = new PushNotificationService(deps);
  push.start();
  const providers = new ProviderHealthService(deps);
  const treasury = new TreasuryService(deps, audit);
  const savings = new SavingsService(deps, ledger, audit, mutex);
  const loans = new LoansService(deps, ledger, mutex, audit);
  const cards = new CardService(deps, ledger, idempotency, mutex);
  const pix = new PixService(deps, ledger, limits, audit, mutex);
  const culqiService = new CulqiService(deps, ledger, limits, mutex);
  const kycService = new KycService(deps);
  const identity = new IdentityService(deps, kycService, audit);
  const admin = {
    audit,
    cards: new AdminCardService(deps, audit, cards),
    auth: new AdminAuthService(deps, audit),
    customers: adminCustomers,
    transactions: new AdminTransactionService(deps, audit, ledger, limits, mutex),
    compliance,
    providers,
    pixRouting: new PixRoutingService(deps, audit),
    treasury,
    savings,
    loans,
    pix,
    limitsConfig: new LimitsConfigService(deps, audit),
    dashboard: new DashboardService(deps, treasury, providers),
    stream: new StreamService(deps),
    cfAccess: createCfAccessVerifier(config, clock, o.cfAccessKeySet),
  };

  const deposits = new DepositService(deps, ledger, limits, mutex);
  const authService = new AuthService(deps, mutex);
  const business = new BusinessService(deps, authService, ledger, deposits, audit, mutex);
  const businessApi = new BusinessApiService(deps, authService, business, ledger, deposits, idempotency, audit, mutex);
  businessApi.start();
  const collectors = new CollectorService(deps, authService, audit, ledger, push, mutex);
  collectors.hydrateFromStoreSync();
  admin.pixRouting.onUpdated = (routing) => collectors.invalidateProviderCache(routing.collectorProvider);
  const transfers = new TransferService(deps, ledger, limits, beneficiaries, idempotency, mutex);
  transfers.onCollectionEvent = (evt) => business.handleCollectionWebhook(evt);

  const services = {
    ledger,
    limits,
    idempotency,
    auth: authService,
    signature: new SignatureService(deps),
    kyc: kycService,
    identity,
    breb: new BrebService(deps),
    cards,
    savings,
    loans,
    pix,
    culqi: culqiService,
    beneficiaries,
    transfers,
    fx: new FxService(deps, ledger, limits, idempotency, mutex),
    deposits,
    business,
    businessApi,
    collectors,
    transactions: new TransactionService(deps),
    devices,
    push,
    admin,
  };
  return { config, deps, services };
}

export type Container = ReturnType<typeof createContainer>;
