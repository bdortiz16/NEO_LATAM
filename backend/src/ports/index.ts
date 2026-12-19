/**
 * Puertos (interfaces) hacia proveedores externos. Cada uno tiene adaptador Mock
 * (por defecto en dev/tests) y Live. Ver src/adapters/*.
 */
import type { AmlResult, Currency } from '../domain/types.js';

// ───────────────────────── Coinsenda ─────────────────────────

export interface BrebAliasHolder {
  alias: string;
  firstName: string;
  lastName: string;
  documentType: string;
  documentNumber: string;
  bankName: string;
  targetId?: string | null;
  paymentId?: string | null;
  raw: unknown;
}

export type WithdrawState = 'pending' | 'confirmed' | 'accepted' | 'rejected' | 'canceled' | 'failed' | 'unknown';

export interface CoinsendaDeposit {
  id: string;
  providerKeyId: string | null; // deposit_provider_id (llave Bre-B propia)
  amountMinor: bigint;
  currency: Currency;
  state: 'accepted' | 'pending' | 'rejected' | 'unknown';
  payerName: string | null;
  payerDocument?: string | null;
  endToEndId?: string | null;
  createdAt: Date;
  raw: unknown;
}

export type CardHolderDocumentType =
  | 'cedula_ciudadania'
  | 'cedula_extranjeria'
  | 'ppt'
  | 'pep'
  | 'pasaporte';

export interface KycVerifiedAddress {
  country?: string;
  province?: string;
  city?: string;
  zipCode?: string;
  streetName?: string;
  streetNumber?: string;
  district?: string;
  additionalInfo?: string;
}

export interface KycVerifiedProfile {
  applicantId: string;
  firstName: string;
  lastName: string;
  birthdate: string | null; // YYYY-MM-DD
  nationality: string | null;
  documentCountry: string | null;
  documentType: CardHolderDocumentType;
  documentNumber: string | null;
  isSandboxMockDocument: boolean;
  email: string | null;
  phone: string | null;
  verifiedEmailFromKyc?: string | null;
  verifiedPhoneFromKyc?: string | null;
  address: KycVerifiedAddress | null;
  /** Identificación fiscal (CPF/CNPJ/RUC) capturada por Sumsub, si existe. */
  taxId?: string | null;
  /** Decisión del applicant en Sumsub (GREEN / RED / null si aún no tiene revisión final). */
  reviewAnswer?: string | null;
  /** El applicant tiene un documento de identidad (ID_CARD / PASSPORT / RESIDENCE_PERMIT…). */
  hasIdDocument?: boolean;
}

export interface CardHolderInput {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  birthdate: string; // YYYY-MM-DD
  nationality: string;
  documentCountry: string;
  documentType: CardHolderDocumentType;
  documentNumber: string;
  address?: KycVerifiedAddress | null;
  existingCardHolderId?: string | null;
}

export interface CoinsendaGateway {
  /** Crea (reclama) una llave Bre-B genérica generada por el sistema para un usuario: depositProvider en la cuenta COP de CuyPay. */
  createBrebKey(input: {
    alias: string;
    holderName: string;
    userRef: string;
    activeOtherProviderIds?: string[];
    retiredUserProviderIds?: string[];
  }): Promise<{
    providerKeyId: string;
    alias: string;
    status: 'active' | 'pending' | 'blocked';
    raw: unknown;
  }>;
  /** Sincroniza el alias y estado actuales de una llave Bre-B en el proveedor (cuando inicia en estado pending). */
  syncBrebKey?(providerKeyId: string): Promise<{
    alias: string | null;
    status: 'active' | 'pending' | 'blocked' | 'canceled';
  } | null>;
  /** Consulta el directorio Bre-B. `null` = la llave no existe (withdrawaccount_23). */
  resolveBrebAlias(alias: string): Promise<BrebAliasHolder | null>;
  /** Inscribe la cuenta destino (Bre-B) en Coinsenda. */
  addWithdrawAccount(input: { holder: BrebAliasHolder; label: string }): Promise<{ withdrawAccountId: string; raw: unknown }>;
  /** "Eliminar" = ocultar la cuenta destino. */
  hideWithdrawAccount(withdrawAccountId: string): Promise<void>;
  /** Crea el retiro (queda `pending` hasta confirmar). */
  createWithdraw(input: { withdrawAccountId: string; amountMinor: bigint; reference: string }): Promise<{
    withdrawId: string;
    state: WithdrawState;
    raw: unknown;
  }>;
  /** Segundo paso obligatorio: addUpdateWithdraw state=confirmed. */
  confirmWithdraw(withdrawId: string): Promise<{ state: WithdrawState; raw: unknown }>;
  getWithdraw(withdrawId: string): Promise<{ state: WithdrawState; raw: unknown } | null>;
  /** Los depósitos más recientes de la cuenta (ventana de 200, order id DESC). */
  listDeposits(): Promise<CoinsendaDeposit[]>;
  /** Bloquea o reactiva una llave Bre-B propia. */
  updateBrebKeyStatus?(providerKeyId: string, status: 'active' | 'blocked'): Promise<void>;
  /** Cancela definitivamente una llave Bre-B propia. */
  cancelBrebKey?(providerKeyId: string): Promise<void>;
  /** Renueva la vigilancia en tiempo real de depósitos Bre-B para una llave en Coinsenda (~50 s TTL). */
  subscribeBrebDeposits?(providerKeyId: string): Promise<void>;

  // ── Tarjetas (farming + marketplace) ──
  /** Emite o vincula una tarjeta virtual/física en Coinsenda. */
  issueCard(input: {
    userId: string;
    holderName: string;
    email: string;
    currency: Currency;
    label?: string;
    holder?: CardHolderInput;
  }): Promise<{
    providerCardId: string;
    providerCardHolderId?: string;
    /** ID de la orden (sale) creada en el marketplace del proveedor. */
    providerSaleId?: string;
    holderName?: string;
    ledgerAccountId: string;
    lastFour: string;
    brand: string;
    status: 'active' | 'frozen';
    raw: unknown;
  }>;
  /** Obtiene la URL segura (iframe del emisor) donde el usuario ve PAN, fecha y CVV. */
  getCardLookUrl(providerCardId: string, providerCardHolderId?: string): Promise<{ url: string }>;
  /** Lista metadatos actuales de las tarjetas en el proveedor para sincronizar últimos 4 dígitos y estado. */
  getProviderCards?(): Promise<
    Array<{
      providerCardId: string;
      lastFour: string;
      brand: string;
      status: 'active' | 'frozen' | 'canceled';
      label?: string;
    }>
  >;
  /** Actualiza el estado operativo: congelada (freeze), activa (reactivate) o cancelada. */
  updateCardWorkingState(providerCardId: string, state: 'active' | 'frozen' | 'canceled'): Promise<void>;
  /** Renombra la tarjeta. */
  updateCardLabel(providerCardId: string, label: string): Promise<void>;
  /** Tokenización in-app provisioning para Apple Pay. */
  tokenizeApplePay(input: {
    providerCardId: string;
    certificates: string[];
    nonce: string;
    nonceSignature: string;
  }): Promise<{
    activationData: string;
    encryptedPassData: string;
    ephemeralPublicKey: string;
  }>;
  /** Mueve fondos COP sin costo entre la billetera principal (Bre-B) y la cuenta espejo de tarjetas. */
  transferCardPocketFunds?(input: {
    direction: 'to_card' | 'from_card';
    amountMinor: bigint;
  }): Promise<{
    transferId: string;
    raw: unknown;
  }>;
  /** Sincroniza el tope de gasto por tarjeta en Coinsenda según el saldo del bolsillo del usuario. */
  syncCardSpendingLimit?(input: {
    providerCardId: string;
    allowedAmountMinor: bigint;
    cardLabel?: string;
  }): Promise<void>;
  /** Lista compras/movimientos de tarjetas reportados por el emisor en Coinsenda Farming. */
  listCardTransactions?(): Promise<CoinsendaCardTransaction[]>;
  /** Consulta el saldo disponible de la cuenta COP ómnibus (tesorería del portal admin). */
  getBalance?(): Promise<{ currency: Currency; balanceMinor: bigint; asOf: Date }>;
  /** Health check liviano (portal admin). Lanza si el proveedor no responde. */
  healthCheck?(): Promise<void>;
}

export interface CoinsendaCardTransaction {
  id: string;
  providerCardId: string;
  amountMinor: bigint;
  currency: Currency;
  merchantName: string | null;
  state: 'accepted' | 'pending' | 'rejected' | 'unknown';
  createdAt: Date;
  raw: unknown;
}

// ───────────────────────── KYC (Sumsub) ─────────────────────────

export interface KycProvider {
  createApplicant(input: {
    externalUserId: string;
    levelName: string;
    email: string;
    phone: string;
    firstName: string;
    lastName: string;
    country: string;
    /** `company` crea un applicant KYB (nivel de tipo empresa). Por defecto `individual`. */
    applicantType?: 'individual' | 'company';
  }): Promise<{ applicantId: string }>;
  /**
   * Token del SDK (WebSDK / MobileSDK). Con `externalActionId` el token queda ligado a una
   * applicant action (p. ej. face authentication con un nivel de tipo "Applicant actions").
   */
  createSdkAccessToken(input: {
    externalUserId: string;
    levelName: string;
    ttlInSecs: number;
    externalActionId?: string;
  }): Promise<{ token: string }>;
  getApplicantProfile?(input: { applicantId?: string | null; externalUserId: string }): Promise<KycVerifiedProfile | null>;
  /**
   * Resultado de una applicant action (face authentication) por nuestro externalActionId.
   * `pending` = aún no la completa o Sumsub sigue procesando.
   */
  getActionResult?(input: { applicantId: string; externalActionId: string }): Promise<KycActionResult>;
  /** Descarga la foto de selfie / prueba de vida (liveness) verificada en Sumsub. */
  getApplicantSelfiePhoto?(input: {
    applicantId?: string | null;
    externalUserId: string;
  }): Promise<{ buffer: Buffer; contentType: string } | null>;
  /**
   * Corrige un applicant existente cuyo `fixedInfo` tenía un nombre provisional (p. ej. prefijo del correo)
   * que causó rechazo Cross-Check `dataMismatch_fullName`, y relanza la revisión automática cuando ya hay OCR.
   */
  repairPlaceholderFixedInfo?(input: {
    applicantId?: string | null;
    externalUserId: string;
    email?: string;
    extraPlaceholders?: string[];
  }): Promise<boolean>;
  /** true en el proveedor simulado (protege operaciones masivas en producción). */
  readonly isMock?: boolean;
  healthCheck?(): Promise<void>;
}

export interface KycActionResult {
  status: 'green' | 'red' | 'pending';
  actionId?: string | null;
  rejectLabels?: string[];
}

// ───────────────────────── AML (Sartblock) ─────────────────────────

export interface AmlScreenInput {
  fullName: string;
  documentType: string;
  documentNumber: string;
  country: string;
}
export interface AmlProvider {
  screen(input: AmlScreenInput): Promise<{ result: AmlResult; referenceId: string; raw: unknown }>;
  healthCheck?(): Promise<void>;
}

// ───────────────────────── Liquidez BRL ─────────────────────────

export interface BrlLiquidityProvider {
  /** Tasa media (sin spread de CuyPay), escalada por RATE_SCALE. */
  getMidRate(from: Currency, to: Currency): Promise<{ rateScaled: bigint; updatedAt: Date }>;
  /** Historial diario de tasa media (para la gráfica). */
  getHistory(from: Currency, to: Currency, days: number): Promise<{ date: string; rateScaled: bigint }[]>;
  /** Ejecuta la conversión con el socio de liquidez (fase 1: COP→BRL). */
  executeConversion(input: {
    reference: string;
    fromCurrency: Currency;
    toCurrency: Currency;
    fromAmountMinor: bigint;
    toAmountMinor: bigint;
    rateScaled: bigint;
  }): Promise<{ providerRef: string }>;
  /** Saldo BRL de CuyPay en el socio (respaldo de los bolsillos BRL). */
  getBalance?(): Promise<{ currency: Currency; balanceMinor: bigint; asOf: Date }>;
  healthCheck?(): Promise<void>;
}

// ───────────────────────── OTP (WhatsApp / SMS / Email) ─────────────────────────

export interface OtpDispatchResult {
  verificationMode?: 'local' | 'twilio_verify';
  channel?: 'whatsapp' | 'sms';
  externalSid?: string;
}

export interface OtpSender {
  send(phone: string, code: string): Promise<OtpDispatchResult | void>;
  verifyExternal?(phone: string, code: string): Promise<boolean>;
  healthCheck?(): Promise<void>;
}

export interface EmailOtpSender {
  readonly isConfigured: boolean;
  sendEmailOtp(input: {
    email: string;
    code: string;
    purpose: EmailOtpPurpose;
    firstName?: string;
  }): Promise<void>;
  /** Aviso de seguridad (p. ej. "Nuevo inicio de sesión en Neo"). Opcional según el proveedor. */
  sendSecurityNotice?(input: SecurityNoticeEmail): Promise<void>;
  healthCheck?(): Promise<void>;
}

export type EmailOtpPurpose = 'verify_email' | 'change_contact' | 'login' | 'password_reset';

export interface SecurityNoticeEmail {
  email: string;
  firstName?: string;
  subject: string;
  title: string;
  lines: string[];
}

// ───────────────────────── Mono (Bre-B Participant · Dispersiones) ─────────────────────────

export type MonoTransferState =
  | 'created'
  | 'processing'
  | 'target_resolved'
  | 'held'
  | 'sent_to_breb_provider'
  | 'successful'
  | 'failed'
  | 'canceled'
  | 'reversed'
  | 'reapplied'
  | 'unknown';

export interface MonoTenantAccount {
  id: string;
  balanceMinor: bigint | null;
  currency: Currency;
  raw: unknown;
}

export interface MonoOutgoingTransferResult {
  transferId: string;
  externalId: string;
  state: MonoTransferState;
  batchStatus: 'accepted' | 'duplicated' | 'rejected';
  rejectionReason?: string | null;
  rejectionCode?: string | null;
  raw: unknown;
}

export interface MonoTransferLookup {
  transferId: string;
  externalId: string | null;
  state: MonoTransferState;
  amountMinor: bigint | null;
  failureReason?: string | null;
  raw: unknown;
}

/** Collection de recaudo Bre-B (llave `@XT…` asignada por Mono). */
export interface MonoCollection {
  collectionId: string;
  externalId: string | null;
  /** created → ready (llave asignada) → paid/expired/canceled… */
  state: string;
  enabled: boolean;
  /** Llave Bre-B completa asignada por Mono (p. ej. `@XTFQWLLX3GPRUEBANEO1`); null mientras se aprovisiona. */
  keyValue: string | null;
  customKeyValue: string | null;
  merchantName: string | null;
  raw: unknown;
}

/** Intento de pago (attempt) recibido en una collection. */
export interface MonoCollectionAttempt {
  attemptId: string;
  collectionId: string;
  state: string;
  amountMinor: bigint;
  payerName: string | null;
  payerDocument: string | null;
  keyValue: string | null;
  endToEndId: string | null;
  raw: unknown;
}

export interface MonoGateway {
  /** Cuentas del tenant originadoras (Bancoomeva / Bre-B Participant). */
  getTenantAccounts(): Promise<MonoTenantAccount[]>;
  /** Resuelve una llave Bre-B contra el directorio y devuelve titular + target_id (`bbtgt_...`). */
  resolveTarget(input: {
    value: string;
    format?: 'plain_key' | 'emvco_qr';
    tenantAccountId?: string;
  }): Promise<BrebAliasHolder | null>;
  /** Crea dispersión batch (1 ítem) en centavos con X-Idempotency-Key + external_id. */
  createOutgoingTransfer(input: {
    targetId?: string | null;
    queryValue?: string | null;
    amountMinor: bigint;
    externalId: string;
    idempotencyKey: string;
    description?: string;
    expectedCreditor?: { documentType: string; documentNumber: string } | null;
  }): Promise<MonoOutgoingTransferResult>;
  /** Consulta transferencia por ID (`GET /api/v1/outgoing_transfers/{transfer_id}`). */
  getOutgoingTransfer(transferId: string): Promise<MonoTransferLookup | null>;
  /** Responde 200 solo si está `successful`; `{ found: false, badState }` en 400. */
  findSuccessfulTransferByExternalId(
    externalId: string,
  ): Promise<{ found: true; transferId: string; state: 'successful'; raw: unknown } | { found: false; badState?: string; raw?: unknown }>;
  /** Lista transferencias filtrando por `external_id` en cualquier estado (conciliación). */
  listOutgoingTransfersByExternalId(externalId: string): Promise<MonoTransferLookup[]>;
  /** Verifica firma HMAC-SHA256 del header `Mono-Signature` sobre el cuerpo crudo. */
  verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean;
  healthCheck(): Promise<void>;

  // ── Recaudo (collections) ──
  /** Crea una collection (llave Bre-B `multiple_use` o `single_use`) con sufijo `customKeyValue` (1-12, A-Z0-9). */
  createCollection?(input: {
    externalId: string;
    customKeyValue: string;
    merchantName: string;
    nickname?: string;
    usageMode?: 'multiple_use' | 'single_use';
    amountMinor?: bigint;
    expiresAt?: string;
    idempotencyKey: string;
  }): Promise<MonoCollection>;
  getCollection?(collectionId: string): Promise<MonoCollection | null>;
  /** Intentos de pago de una collection (`GET /api/v1/collections/{id}/attempts`). */
  listCollectionAttempts?(collectionId: string): Promise<MonoCollectionAttempt[]>;
  /** Genera un QR Bre-B oficial para una collection (`POST /api/v1/collections/{id}/qr`). */
  createCollectionQr?(
    collectionId: string,
    input: {
      usageMode: 'multiple_use' | 'single_use';
      amountMinor?: bigint;
      expirationSeconds?: number;
    },
  ): Promise<MonoCollectionQr>;
  /** Lista los QRs generados de una collection (`GET /api/v1/collections/{id}/qr`). */
  listCollectionQrs?(collectionId: string): Promise<MonoCollectionQr[]>;
  /** Deshabilita una collection (`PATCH /api/v1/collections/{id}` `{ enabled: false }`). */
  disableCollection?(collectionId: string): Promise<void>;
}

export interface MonoCollectionQr {
  id: string;
  state: string;
  usageMode: 'multiple_use' | 'single_use';
  amountMinor: bigint | null;
  imageDataUrl: string | null;
  expiresAt: string | null;
  raw: unknown;
}

