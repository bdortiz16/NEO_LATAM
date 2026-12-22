/** Entidades de dominio (persistencia: ver db/schema.sql). Montos en unidades menores (bigint). */

import type { AccountType, CollectionCurrency, OperationLegTrace, ProviderId, SupportedCountryCode } from '../providers/types.js';

export type Currency = 'COP' | 'BRL';
export const CURRENCIES: readonly Currency[] = ['COP', 'BRL'];

export type KycStatus = 'not_started' | 'pending' | 'approved' | 'rejected' | 'retry';
export type Tier = 'basic' | 'full';

export type CollectorLanguage = 'es' | 'pt';
export type CollectorLinkStatus = 'unlinked' | 'pending_approval' | 'approved' | 'blocked';
export type CollectorCollectionStatus = 'pending' | 'paid' | 'expired' | 'returned' | 'pending_settlement' | 'canceled';
export type CollectorEntityType = 'individual' | 'company';

export interface BeneficialOwner {
  fullName: string;
  taxIdNumber: string;
  birthDate: string;
  ownershipPercent: number;
  role: string;
  isPep: boolean;
  isUsPerson: boolean;
}

/**
 * Cuestionario de Origen de Fondos y Cumplimiento (alineado a Foxbit_Requisitos_KYC.pdf):
 * - PF: profesión, actividad económica, renta mensual, origen de fondos, PEP, US Person, titularidad propia.
 * - PJ: ramo de actividad, facturación, descripción de operaciones, origen de recursos, beneficiarios finales (>=25%).
 */
export interface SourceOfFundsQuestionnaire {
  occupationOrActivity: string;
  monthlyIncomeOrRevenueRange: string;
  sourceOfFunds: string;
  operationsDescription?: string | null;
  isPep: boolean;
  isUsPerson: boolean;
  usPersonNumber?: string | null;
  sameTitularConfirmed: boolean;
  beneficialOwners?: BeneficialOwner[];
  submittedAt: Date;
}

export interface PixPayer {
  payerName: string | null;
  payerDocument: string | null;
  payerBankIspb: string | null;
  endToEndId: string | null;
  amountBrl: number | null;
}

export interface CollectorCollection {
  id: string;
  idempotencyKey: string;
  collectorUserId: string;
  collectorName: string;
  companyId: string;
  companyName: string;
  country: Exclude<SupportedCountryCode, 'CO'>;
  originalCurrency: CollectionCurrency;
  originalAmountMinor: bigint;
  /** Tasa aplicada (COP por 1 unidad de moneda original). */
  appliedRate: number;
  appliedRateScaled: bigint;
  copAmountMinor: bigint;
  feeMinor: bigint;
  status: CollectorCollectionStatus;
  provider: ProviderId;
  providerRequestId: string;
  qrCode: string | null;
  copyPaste: string | null;
  expiresAt: Date;
  paidAt: Date | null;
  depositSn: string | null;
  endToEndId: string | null;
  payerName?: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  transactionHash?: string | null;
  payers?: PixPayer[];
  sweepTransferId: string | null;
  companyTransactionId: string | null;
  rejectionReason: string | null;
  failedLeg: OperationLegTrace['leg'] | null;
  failureReason: string | null;
  legs: OperationLegTrace[];
  createdAt: Date;
  updatedAt: Date;
}

export interface CollectorAddress {
  zipCode: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
  country: string;
}

/** Perfil exclusivo de usuarios Recaudadores (Persona Natural PF o Empresa PJ, vinculados 1:1 a una Empresa). */
export interface CollectorProfile {
  country: Exclude<SupportedCountryCode, 'CO'>;
  entityType: CollectorEntityType;
  language: CollectorLanguage;
  /** Registro por pasos: true hasta que el recaudador confirma su correo con el código OTP. */
  emailPending?: boolean;
  /** CPF (11 dígitos) si PF o CNPJ (14 dígitos) si PJ (Brasil), o documento fiscal local. */
  taxIdNumber: string;
  /** Fecha de nacimiento (PF) o fecha de constitución (PJ) en formato YYYY-MM-DD. */
  birthDate: string;
  nationality?: string | null;
  /** Datos de empresa cuando el recaudador es Persona Jurídica (PJ). */
  companyLegalName?: string | null;
  companyTradeName?: string | null;
  address?: CollectorAddress | null;
  /** Verificación en Sumsub (KYC para PF / KYB para PJ) antes de reenviar por API a Foxbit. */
  sumsubApplicantId?: string | null;
  sumsubStatus?: KycStatus;
  /** Cuestionario de origen de fondos + PEP + US Person + beneficiarios finales. */
  questionnaire?: SourceOfFundsQuestionnaire | null;
  /** Identificador de sub-member en Foxbit Partners API v3. */
  foxbitSubMemberSn?: string | null;
  /** Nivel KYC reportado por Foxbit. */
  foxbitKycLevel?: string | null;
  foxbitVerificationUrl?: string | null;
  foxbitSyncedAt?: Date | null;
  /** ID del usuario Empresa colombiana al que está vinculado (estrictamente 1:1). */
  companyId?: string | null;
  companyName?: string | null;
  linkStatus: CollectorLinkStatus;
  linkedAt?: Date | null;
  approvedAt?: Date | null;
  approvedBy?: string | null;
  blockedAt?: Date | null;
  blockedBy?: string | null;
  blockReason?: string | null;
  /** Límites configurables por la empresa (unidades menores de la moneda de cobro del país). */
  limitPerCollectionMinor?: bigint | null;
  limitDailyMinor?: bigint | null;
}

export interface User {
  id: string;
  phone: string;
  email: string;
  firstName: string;
  lastName: string;
  country: SupportedCountryCode;
  /** Tipo de cuenta: 'person' por defecto para total retrocompatibilidad con usuarios actuales. */
  accountType?: AccountType;
  kycStatus: KycStatus;
  tier: Tier;
  /** scrypt (`scrypt$N$r$p$salt$hash`) o, en cuentas antiguas, HMAC-SHA256 hex (se migra a scrypt en el login). */
  passwordHash?: string;
  /** Bloqueo por cuenta tras fallos de contraseña/PIN (services/auth.ts). */
  loginFailedAttempts?: number;
  loginLockedUntil?: Date | null;
  /** Bloqueo por cuenta tras fallos de códigos de step-up / recuperación de contraseña. */
  stepUpFailedAttempts?: number;
  stepUpLockedUntil?: Date | null;
  phoneVerifiedAt?: Date | null;
  emailVerifiedAt?: Date | null;
  /** Solo cuentas de empresa creadas desde la web o app (Neo Empresas). */
  business?: BusinessProfile;
  /** Solo cuentas de recaudadores (Fase 1+). */
  collector?: CollectorProfile;
  /** Fecha en la que el titular cerró definitivamente su cuenta (Apple Guideline 5.1.1(v)). */
  deletedAt?: Date | null;
  /** Fecha límite de retención legal obligatoria (10 años — Código de Comercio Art. 60 / SARLAFT / Ley 1581 Art. 15). */
  retentionUntil?: Date | null;
  /** Motivo declarado por el titular al solicitar el cierre definitivo de su cuenta. */
  deletionReason?: string | null;
  /** Cuenta aislada de revisión para Apple App Review (sin OTP de dispositivo nuevo y sin tocar liquidez real). */
  isAppReviewAccount?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * email_pending: registró datos pero no confirmó el correo · pending_review: espera aprobación de un admin ·
 * approved: activa · rejected: no aprobada · suspended: suspendida temporalmente · blocked: bloqueada.
 */
export type BusinessStatus = 'email_pending' | 'pending_review' | 'approved' | 'rejected' | 'suspended' | 'blocked';

export interface BusinessFeatures {
  /** Recaudo y generación de QRs/llaves Bre-B (Mono). */
  receiveBreb: boolean;
  /** Envío de dinero por Bre-B (Mono). */
  sendBreb: boolean;
  /** Emisión de tarjetas virtuales para clientes con saldo asignado. */
  issueCards: boolean;
  /** Acceso a la API Bre-B para desarrolladores (solo portal web Neo Empresas). */
  apiAccess?: boolean;
}

export const DEFAULT_BUSINESS_FEATURES: BusinessFeatures = {
  receiveBreb: true,
  sendBreb: true,
  issueCards: true,
  apiAccess: true,
};

export interface BusinessDocumentRef {
  mime: string;
  storageKey: string;
  uploadedAt: Date;
}

export interface BusinessBeneficiary {
  id: string;
  holderName: string;
  documentType: 'CC' | 'CE' | 'NIT' | 'PA';
  documentNumber: string;
  destinationType: 'breb' | 'bank_account';
  bankName: string;
  accountType: 'breb_key' | 'savings' | 'checking';
  accountNumberOrKey: string;
  alias: string | null;
  createdAt: string;
}

export interface BusinessProfile {
  legalName: string;
  /** NIT sin dígito de verificación ni puntos. */
  nit: string;
  representativeName: string;
  representativeDocType?: 'CC' | 'CE' | 'PA' | 'NIT';
  representativeDocNumber?: string;
  address?: string;
  city?: string;
  status: BusinessStatus;
  /** Código único compartible de la empresa para vincular recaudadores (regenerable). */
  companyCode?: string | null;
  companyCodeUpdatedAt?: Date | null;
  /** Verificación KYB en Sumsub + cuestionario de origen de fondos para empresas colombianas. */
  sumsubApplicantId?: string | null;
  questionnaire?: SourceOfFundsQuestionnaire | null;
  /** Beneficiarios inscritos de la empresa (cuentas bancarias y llaves Bre-B). */
  beneficiaries?: BusinessBeneficiary[];
  /** Sub-member o cuenta asociada en Foxbit (cuando aplique). */
  foxbitSubMemberSn?: string | null;
  features?: BusinessFeatures;
  documents?: {
    idFront?: BusinessDocumentRef | null;
    idBack?: BusinessDocumentRef | null;
  };
  inviteId?: string | null;
  reviewedAt?: Date | null;
  reviewedBy?: string | null;
  reviewNote?: string | null;
}

export interface BusinessInvite {
  id: string;
  tokenHash: string;
  hintEmail?: string | null;
  hintCompanyName?: string | null;
  note?: string | null;
  createdBy: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt?: Date | null;
  usedByUserId?: string | null;
  revokedAt?: Date | null;
}

export type BusinessDeviceStatus = 'online' | 'offline' | 'pending_link' | 'blocked';

export interface BusinessDeviceCommand {
  id: string;
  type: 'announce_payment' | 'show_qr' | 'test_voice';
  amountMinor?: bigint | null;
  message: string;
  qrImageUrl?: string | null;
  createdAt: Date;
  ackAt?: Date | null;
}

/** Terminal físico de cobro Bre-B (Neo Box / Soundbox 4G-WiFi) vinculado a una empresa y cuenta Bre-B. */
export interface BusinessDevice {
  id: string;
  /** Número de serie único del aparato en mayúsculas (ej. JT26-001234). */
  serialNumber: string;
  model: string;
  /** Empresa a la que pertenece (null si está en inventario de Admin sin asignar). */
  userId: string | null;
  label: string;
  /** 'principal' o id de una subcuenta Bre-B (BrebKey.id). */
  linkedAccountId: string | null;
  status: BusinessDeviceStatus;
  volume: number;
  voiceEnabled: boolean;
  displayMode: 'static_qr' | 'dynamic_qr';
  /** Token secreto para autenticar el aparato vía HTTP/MQTT. */
  deviceToken: string;
  lastSeenAt: Date | null;
  lastCommand: BusinessDeviceCommand | null;
  blockReason?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Device {
  id: string;
  userId: string;
  name: string;
  publicKey: string; // base64 X9.63
  pushToken?: string | null;
  pushEnvironment?: 'sandbox' | 'production' | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  /**
   * Inicio del periodo de enfriamiento de dispositivo nuevo (vinculado por step-up o re-enrolamiento).
   * Durante NEW_DEVICE_COOLDOWN_HOURS los envíos por operación quedan topados.
   */
  cooldownFrom?: Date | null;
}

export type OtpPurpose = 'auth' | 'contact_change' | 'email_verify' | 'login_step_up';
export type OtpChannel = 'whatsapp' | 'sms' | 'email';
export type OtpVerificationMode = 'local' | 'twilio_verify';

export interface Otp {
  id: string;
  phone: string;
  email?: string | null;
  userId?: string | null;
  purpose?: OtpPurpose;
  channel?: OtpChannel;
  verificationMode?: OtpVerificationMode;
  codeHash: string;
  attempts: number;
  verifiedAt?: Date | null;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface Challenge {
  id: string;
  deviceId: string;
  nonce: string;
  expiresAt: Date;
  consumedAt: Date | null;
}

export interface RefreshToken {
  id: string;
  tokenHash: string;
  familyId: string;
  userId: string;
  deviceId: string;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface KycApplicant {
  userId: string;
  provider: 'sumsub';
  applicantId: string | null;
  providerCardHolderId?: string | null;
  levelName: string;
  status: KycStatus;
  reviewAnswer: string | null;
  rejectLabels: string[];
  rejectType: string | null;
  /** Datos del documento verificado por Sumsub (fuente de verdad de la identidad). */
  documentType?: string | null;
  documentNumber?: string | null;
  dateOfBirth?: string | null;
  nationality?: string | null;
  /** Última sincronización del perfil verificado desde Sumsub. */
  profileSyncedAt?: Date | null;
  updatedAt: Date;
}

/** Propósitos que admiten prueba facial (faceProof). */
export type FacePurpose = 'password_change' | 'contact_change';

/**
 * Ticket de seguridad de corta vida:
 *  - `login_step_up` (lst_): login desde dispositivo nuevo → códigos por celular + correo (+ rostro).
 *  - `face_action` (fac_): verificación facial Sumsub (applicant action) para una acción sensible.
 *  - `face_proof` (fpr_): prueba facial de un solo uso (5 min) ligada a usuario + propósito.
 */
export interface SecurityTicket {
  id: string;
  kind: 'login_step_up' | 'face_action' | 'face_proof';
  userId: string;
  status: 'pending' | 'codes_ok' | 'completed' | 'burned';
  purpose?: FacePurpose | 'login' | 'password_reset' | null;
  requiresFace?: boolean;
  requiresEmail?: boolean;
  deviceName?: string | null;
  devicePublicKey?: string | null;
  /** Contraseña pendiente (migración suave de usuarios sin contraseña): se fija solo al completar el step-up. */
  pendingPasswordHash?: string | null;
  phoneOtpId?: string | null;
  emailOtpId?: string | null;
  attempts: number;
  sendCount: number;
  lastSentAt?: Date | null;
  /** Hash del secreto de la prueba facial (face_proof). */
  secretHash?: string | null;
  /** Ticket de origen (face_proof ← face_action). */
  sourceId?: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type BrebKeyType = 'phone' | 'email' | 'national_id' | 'alias';
export type BrebKeyStatus = 'active' | 'blocked' | 'pending' | 'replaced';
export interface BrebKey {
  id: string;
  userId: string;
  type?: BrebKeyType;
  alias: string;
  status: BrebKeyStatus;
  holderName: string;
  providerKeyId: string; // deposit_provider_id en Coinsenda · collection_id (bbcol_…) en Mono
  /** Proveedor de la llave. Ausente ⇒ 'coinsenda' (llaves históricas de la app iOS). */
  provider?: 'coinsenda' | 'mono';
  /** Llaves Mono: qué eligió el cliente como sufijo (nombre, documento o número). */
  customKeyKind?: 'name' | 'document' | 'number';
  /** 'primary' = llave principal fija de la empresa (ausente ⇒ 'primary'). 'sub_account' = cuenta/cobro Bre-B independiente. */
  purpose?: 'primary' | 'sub_account';
  /** Modo de uso en Mono: permanente (reutilizable) o temporal (cobro único). */
  usageMode?: 'multiple_use' | 'single_use';
  /** Nombre de referencia / cliente / sucursal para cuentas Bre-B independientes. */
  label?: string | null;
  /** Monto fijo en centavos COP (para cobros temporales single_use). */
  amountMinor?: bigint | null;
  /** Fecha de vencimiento (para cobros temporales single_use). */
  expiresAt?: Date | null;
  /** Fecha en que Mono reportó la collection como pagada. */
  paidAt?: Date | null;
  /** Total recaudado históricamente en esta llave/cuenta Bre-B (centavos COP). */
  collectedMinor?: bigint;
  /** Código EMV QR oficial de Bre-B generado por Mono para la collection. */
  qrPayload?: string | null;
  /** Total enviado/dispuesto directamente desde esta cuenta Bre-B (centavos COP). */
  spentMinor?: bigint;
  createdAt: Date;
}

/**
 * Llave Pix para recibir BRL. Fase 1 (sin API de socio Pix): el cliente la solicita y un admin
 * asigna manualmente una llave de la cuenta del negocio en Brasil. Los depósitos que llegan se
 * registran desde el portal y se convierten automáticamente a COP.
 */
export type PixKeyStatus = 'requested' | 'active' | 'rejected' | 'revoked';
export type PixKeyType = 'cpf' | 'cnpj' | 'email' | 'phone' | 'random';
export const PIX_KEY_TYPES: readonly PixKeyType[] = ['cpf', 'cnpj', 'email', 'phone', 'random'];
export interface PixKey {
  id: string;
  userId: string;
  status: PixKeyStatus;
  keyValue: string | null;
  keyType: PixKeyType | null;
  holderName: string | null;
  bankName: string | null;
  rejectionReason: string | null;
  requestedAt: Date;
  assignedAt: Date | null;
  assignedBy: string | null;
  updatedAt: Date;
}

export type PixOrderStatus = 'open' | 'processing' | 'completed' | 'canceled' | 'expired' | 'failed';

/** Orden de cobro PIX dinámico (Ia2Pay ReceivePix) para recibir BRL y acreditar COP en Neo Personas. */
export interface PixOrder {
  id: string;
  userId: string;
  provider: 'ia2pay';
  providerOrderId: string;
  idempotencyKey: string;
  amountBrlMinor: bigint;
  quotedCopMinor: bigint;
  cryptoAmountUsdt: number | null;
  pixCode: string;
  status: PixOrderStatus;
  transactionId: string | null;
  payerName?: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  endToEndId?: string | null;
  transactionHash?: string | null;
  payers?: PixPayer[];
  createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
}

export type CulqiOrderStatus = 'open' | 'completed' | 'canceled' | 'expired' | 'failed';
export type CulqiPaymentMethod = 'yape' | 'billetera' | 'card' | 'pagoefectivo';

/** Orden de cobro en Perú (Culqi: Yape, Plin/Billeteras QR y Tarjeta) para recibir PEN y acreditar COP en Neo. */
export interface CulqiOrder {
  id: string;
  userId: string;
  recipientName: string;
  provider: 'culqi';
  providerOrderId: string;
  orderNumber: string;
  idempotencyKey: string;
  amountPenMinor: bigint;
  quotedCopMinor: bigint;
  rateScaled: bigint;
  paymentUrl: string;
  paymentCode: string | null;
  paymentMethod: CulqiPaymentMethod | null;
  chargeId: string | null;
  payerEmail: string | null;
  payerLabel: string | null;
  description: string;
  status: CulqiOrderStatus;
  transactionId: string | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
  paidAt: Date | null;
}

export type CardType = 'virtual' | 'physical';
export type CardStatus = 'active' | 'frozen' | 'canceled';
/** FIJA: permanece hasta que el cliente la elimine. TEMPORAL: vence sola 24 h después de crearse (estilo Nubank). */
export type CardKind = 'fixed' | 'temporary';
/** Para quién / para qué es la tarjeta virtual adicional. */
export type CardPurpose = 'personal' | 'family' | 'friend' | 'online' | 'other';
export type CardCancelReason = 'user' | 'expired' | 'admin';
export interface Card {
  id: string;
  userId: string;
  cardType: CardType;
  status: CardStatus;
  label: string;
  holderName?: string;
  lastFour: string;
  brand: string;
  currency: Currency;
  providerCardId: string;
  providerCardHolderId?: string;
  /** ID de la orden (sale) en el marketplace de Coinsenda que originó la tarjeta. */
  providerSaleId?: string;
  ledgerAccountId: string;
  /** Ausente en tarjetas antiguas ⇒ se trata como 'fixed'. */
  kind?: CardKind;
  purpose?: CardPurpose;
  /** Solo tarjetas temporales: momento en que se cancela automáticamente. */
  expiresAt?: Date | null;
  canceledAt?: Date | null;
  canceledReason?: CardCancelReason | null;
  /** Solo tarjetas emitidas por Neo Empresas: saldo asignado individualmente a esta tarjeta (centavos COP). */
  allocatedMinor?: bigint;
  /** Nombre del cliente o colaborador al que la empresa asignó esta tarjeta. */
  recipientName?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BrebResolution {
  id: string;
  userId: string;
  alias: string;
  holderFirstName: string;
  holderLastName: string;
  documentType: string;
  documentNumber: string;
  bankName: string;
  isMerchant?: boolean;
  merchantName?: string | null;
  suggestedAmountMinor?: number | null;
  suggestedReference?: string | null;
  /** ID de destino resuelto en Mono (`bbtgt_...`) para evitar re-resolución en el envío. */
  providerTargetId?: string | null;
  providerPaymentId?: string | null;
  raw: unknown;
  expiresAt: Date;
  createdAt: Date;
}

export type AmlResult = 'clear' | 'hit' | 'review';
export interface AmlCheck {
  id: string;
  userId: string;
  subjectType: 'beneficiary';
  subjectId: string;
  provider: 'sartblock';
  result: AmlResult;
  referenceId: string;
  checkedAt: Date;
  raw: unknown;
}

export type BeneficiaryStatus = 'active' | 'pending_review' | 'rejected';
export interface Beneficiary {
  id: string;
  userId: string;
  alias: string;
  holderName: string;
  documentType: string;
  documentNumber: string;
  nickname: string | null;
  bankName: string;
  status: BeneficiaryStatus;
  amlCheckId: string;
  providerWithdrawAccountId: string | null;
  createdAt: Date;
  deletedAt: Date | null;
}

export type TxnType = 'deposit' | 'transfer' | 'conversion' | 'card_pocket' | 'card_purchase' | 'savings' | 'loan';
export type TxnStatus = 'pending' | 'completed' | 'failed' | 'reversed';
export interface ConversionInfo {
  fromCurrency: Currency;
  fromAmountMinor: bigint;
  toCurrency: Currency;
  toAmountMinor: bigint;
  rateScaled: bigint;
}
export interface Transaction {
  id: string;
  userId: string;
  type: TxnType;
  direction: 'in' | 'out';
  currency: Currency;
  amountMinor: bigint;
  feeMinor: bigint;
  status: TxnStatus;
  title: string;
  subtitle: string;
  description: string | null;
  conversion: ConversionInfo | null;
  beneficiaryId: string | null;
  quoteId: string | null;
  providerRef: string | null; // id de depósito / retiro en Coinsenda, o ref. del proveedor BRL
  /** Subcuenta Bre-B de origen cuando una Empresa envía desde una subcuenta (para revertir spentMinor si Mono falla/reversa). */
  sourceAccountId?: string | null;
  /** Trazabilidad de dispersiones ejecutadas vía API Bre-B de Neo Empresas. */
  apiClientId?: string | null;
  externalReference?: string | null;
  /** Datos del pagador (PIX Brasil / Bre-B Mono) para comprobante y trazabilidad. */
  payerName?: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  endToEndId?: string | null;
  flagged: boolean; // marcado para cumplimiento (p. ej. depósito sobre límite)
  failureReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Quote {
  id: string;
  userId: string;
  fromCurrency: Currency;
  toCurrency: Currency;
  fromAmountMinor: bigint;
  feeMinor: bigint;
  toAmountMinor: bigint;
  rateScaled: bigint; // después del spread
  midRateScaled: bigint;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

export type LimitOperation = 'transfer_out' | 'conversion' | 'deposit_in';
export interface LimitUsage {
  id: string;
  userId: string;
  operation: LimitOperation;
  amountMinor: bigint; // COP equivalente
  transactionId: string;
  occurredAt: Date;
  voidedAt: Date | null;
}

export interface IdempotencyRecord {
  userId: string;
  scope: string;
  key: string;
  requestHash: string;
  status: 'in_progress' | 'completed';
  responseStatus: number | null;
  responseBody: unknown;
  createdAt: Date;
}

/** Cuentas del libro mayor. Las de usuario son pasivos (saldo positivo = dinero del usuario). */
export type LedgerAccountKind =
  | 'user_available'
  | 'user_held'
  | 'card_pocket' // bolsillo dedicado de la tarjeta virtual (pasivo de usuario)
  | 'savings_vault' // bolsillo recaudo de ahorros / intereses (fondos captados de bloques a plazo)
  | 'savings_escrow' // reserva bloqueada 72h antes del vencimiento (capital + intereses listos para reintegro)
  | 'loan_pool' // bolsillo disponible de préstamos (recursos propios para desembolsar créditos)
  | 'treasury_capital' // contrapartida patrimonial interna para fondeo/retiro de bolsillos admin
  | 'breb_settlement' // contrapartida: cuenta COP en Coinsenda
  | 'fx_clearing' // contrapartida con el proveedor de liquidez BRL
  | 'fee_revenue'
  | 'seed_equity'; // solo para datos demo
export interface LedgerAccount {
  id: string;
  kind: LedgerAccountKind;
  userId: string | null;
  currency: Currency;
  createdAt: Date;
}
export interface LedgerEntry {
  id: string;
  journalId: string;
  accountId: string;
  currency: Currency;
  amountMinor: bigint; // con signo; cada journal suma 0 por moneda
  transactionId: string | null;
  createdAt: Date;
}

export interface ProcessedDeposit {
  providerDepositId: string;
  userId: string | null;
  transactionId: string | null;
  processedAt: Date;
  note: string | null;
}

// ───────────── Bloques de Ahorro (Bolsillo de Ahorros a Plazo) ─────────────

export type SavingsBlockStatus = 'active' | 'maturing_soon' | 'completed' | 'canceled';
export type SavingsEscrowStatus = 'unfunded' | 'funded_locked' | 'settled';

export interface SavingsRateTier {
  termDays: number;
  ratePercent: number;
  enabled: boolean;
}

export interface SavingsConfig {
  rates: SavingsRateTier[];
  minAmountMinor: bigint;
  maxAmountMinor: bigint;
  contractTerms: string;
  updatedAt: Date;
  updatedBy: string;
}

export interface SavingsBlock {
  id: string;
  userId: string;
  principalMinor: bigint;
  termDays: number;
  lockedRate: number; // Tasa fija garantizada al momento de apertura (inmutable)
  expectedYieldMinor: bigint;
  totalPayoutMinor: bigint;
  currency: Currency;
  status: SavingsBlockStatus;
  escrowStatus?: SavingsEscrowStatus;
  escrowFundedAt?: Date | null;
  escrowFundedBy?: string | null;
  startedAt: Date;
  maturesAt: Date;
  completedAt: Date | null;
  contractVersion: number;
  contractAcceptedAt: Date;
  createdAt: Date;
}

// ───────────── Créditos con Recursos Propios + Pagaré Electrónico (Colombia) ─────────────

export const ALLOWED_LOAN_TERMS = [30, 60, 90, 180, 360] as const;
export type LoanTermDays = (typeof ALLOWED_LOAN_TERMS)[number];

export type LoanStatus =
  | 'pending_review'
  | 'approved_active'
  | 'overdue'
  | 'paid'
  | 'rejected'
  | 'canceled';

export type PromissoryNoteStatus =
  | 'signed_custody'
  | 'active_enforceable'
  | 'cancelled_paid'
  | 'voided_rejected';

export interface LoanRateTier {
  termDays: number;
  rateEaPercent: number;
  enabled: boolean;
}

export interface LoanConfig {
  enabled: boolean;
  rates: LoanRateTier[];
  /** Tope máximo legal de usura E.A. certificado por la Superintendencia Financiera de Colombia. */
  usuryCeilingEaPercent: number;
  /** Tasa moratoria E.A. aplicable en caso de mora (siempre <= usuryCeilingEaPercent). */
  moratoryRateEaPercent: number;
  minAmountMinor: bigint;
  maxAmountMinor: bigint;
  creditorLegalName: string;
  creditorNit: string;
  creditorDomicile: string;
  updatedAt: Date;
  updatedBy: string;
}

export interface ElectronicSignatureEvidence {
  method: 'ECDSA_P256_SHA256_SECURE_ENCLAVE';
  deviceId: string;
  deviceName: string;
  devicePublicKey: string;
  ecdsaSignatureBase64: string;
  canonicalSha256: string;
  nonce: string;
  timestampSec: number;
  signedAt: string;
  signerIp: string;
  signerUserAgent: string;
  acceptedPagare: boolean;
  acceptedInstructionLetter: boolean;
  acceptedCreditBureauAuth: boolean;
}

export interface PromissoryNote {
  id: string;
  number: string; // Ej: PAG-2026-000101
  loanId: string;
  userId: string;
  status: PromissoryNoteStatus;
  principalMinor: bigint;
  interestMinor: bigint;
  totalDueMinor: bigint;
  termDays: number;
  interestRateEa: number;
  nominalMonthlyPercent: number;
  moratoryRateEa: number;
  currency: Currency;
  creditorLegalName: string;
  creditorNit: string;
  creditorDomicile: string;
  debtorFullName: string;
  debtorDocumentType: string;
  debtorDocumentNumber: string;
  debtorEmail: string;
  debtorPhone: string;
  debtorCity: string;
  sumsubApplicantId: string | null;
  documentMarkdown: string;
  documentSha256: string;
  signature: ElectronicSignatureEvidence;
  disbursedAt: Date | null;
  dueAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Loan {
  id: string;
  userId: string;
  promissoryNoteId: string;
  promissoryNoteNumber: string;
  principalMinor: bigint;
  termDays: number;
  interestRateEa: number;
  nominalMonthlyPercent: number;
  moratoryRateEa: number;
  interestMinor: bigint;
  totalDueMinor: bigint;
  paidMinor: bigint;
  principalPaidMinor: bigint;
  interestPaidMinor: bigint;
  remainingMinor: bigint;
  currency: Currency;
  status: LoanStatus;
  purpose: string | null;
  debtorFullName: string;
  debtorDocumentType: string;
  debtorDocumentNumber: string;
  debtorEmail: string;
  debtorPhone: string;
  debtorCity: string;
  requestedAt: Date;
  approvedAt: Date | null;
  approvedBy: string | null;
  disbursedAt: Date | null;
  dueAt: Date | null;
  paidAt: Date | null;
  rejectedAt: Date | null;
  rejectedBy: string | null;
  rejectedReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// ───────────── API Bre-B para Neo Empresas (Solo Web · OAuth2 Client Credentials + Firma Electrónica Legal) ─────────────

export const BUSINESS_API_SCOPES = ['breb:read', 'breb:generate', 'breb:disperse'] as const;
export type BusinessApiScope = (typeof BUSINESS_API_SCOPES)[number];

export type BusinessApiUseCase = 'collections_qr' | 'dispersions_payouts' | 'erp_reconciliation' | 'marketplace_gateway';

export type BusinessApiVolumeRange = 'under_50m' | '50m_250m' | '250m_1000m' | 'over_1000m';

export interface BusinessApiAgreementQuestionnaire {
  signerName: string;
  signerRole: string;
  signerDocType: 'CC' | 'CE' | 'PA';
  signerDocNumber: string;
  hasLegalAuthority: boolean;
  useCases: BusinessApiUseCase[];
  secretStorageConfirmed: boolean;
  estimatedMonthlyVolumeCop: BusinessApiVolumeRange;
  securityEmail: string;
}

export interface BusinessApiAgreementDeclarations {
  acceptedTerms: boolean;
  acceptedCredentialCustody: boolean;
  acceptedBrebRules: boolean;
  acceptedComplianceSagrilaft: boolean;
  acceptedDataProcessing: boolean;
}

export interface BusinessApiSignatureEvidence {
  method: 'EMAIL_OTP_CLICKWRAP_SHA256';
  otpId: string;
  signerEmail: string;
  signerName: string;
  signerRole: string;
  signerDocType: 'CC' | 'CE' | 'PA';
  signerDocNumber: string;
  signerIp: string;
  signerUserAgent: string;
  signedAt: string;
}

export interface BusinessApiAgreement {
  id: string;
  certificateNumber: string; // Ej: API-LEGAL-2026-000101
  userId: string;
  companyLegalName: string;
  companyNit: string;
  termsVersion: string;
  documentMarkdown: string;
  documentSha256: string;
  questionnaire: BusinessApiAgreementQuestionnaire;
  declarations: BusinessApiAgreementDeclarations;
  signature: BusinessApiSignatureEvidence;
  createdAt: Date;
}

export type BusinessApiClientStatus = 'active' | 'paused' | 'revoked';

export interface BusinessApiClient {
  id: string;
  userId: string;
  agreementId: string;
  name: string;
  environment: 'live' | 'sandbox';
  /** Identificador público de la credencial (ej. neo_live_…). */
  clientId: string;
  /** Primeros caracteres del secret para identificación visual (nunca el secreto completo). */
  secretPrefix: string;
  /** Hash scrypt irreversible del client_secret (jamás se guarda en texto plano). */
  secretHash: string;
  /** Versión de token: se incrementa al rotar o revocar para invalidar JWTs activos de inmediato. */
  tokenVersion: number;
  scopes: BusinessApiScope[];
  status: BusinessApiClientStatus;
  /** Lista opcional de IPs o rangos CIDR IPv4 permitidos (vacío = cualquier IP). */
  allowedIps: string[];
  /** Tope máximo por dispersión individual (centavos COP). null = tope de seguridad por defecto. */
  maxDisbursementMinor: bigint | null;
  /** Tope máximo diario acumulado por credencial (centavos COP, día calendario Bogotá). */
  dailyDisbursementLimitMinor: bigint | null;
  /** Acumulador de dispersiones del día calendario Bogotá (YYYY-MM-DD). */
  dailyDispersedDate: string | null;
  dailyDispersedMinor: bigint;
  /** Webhook opcional HTTPS para notificaciones en tiempo real. */
  webhookUrl: string | null;
  /** Secreto HMAC-SHA256 del webhook (solo se usa para firmar eventos salientes). */
  webhookSecret: string | null;
  /** Contadores de protección anti fuerza bruta sobre client_secret. */
  failedAuthAttempts: number;
  lockedUntil: Date | null;
  lastUsedAt: Date | null;
  lastUsedIp: string | null;
  requestCount: number;
  createdByEmail: string;
  createdAt: Date;
  updatedAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export interface BusinessApiAuditLog {
  id: string;
  userId: string;
  clientId: string;
  clientName: string;
  method: string;
  path: string;
  action: string;
  statusCode: number;
  amountMinor: bigint | null;
  referenceId: string | null;
  ip: string;
  createdAt: Date;
}



