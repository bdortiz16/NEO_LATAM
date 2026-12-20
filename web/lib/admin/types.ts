// Tipos del Admin API v1 (ver docs/ADMIN_API.md). Montos siempre en unidades menores (enteros).

export type Currency = "COP" | "BRL";
export type Role = "owner" | "compliance" | "treasury" | "support" | "viewer";

export interface Admin {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "disabled";
  lastLoginAt: string | null;
  createdAt: string;
  /** Claves de permiso (solo en GET /admin/me). */
  permissions?: string[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type KycStatus = "not_started" | "pending" | "approved" | "rejected" | "retry";
export type Tier = "basic" | "full";
export type RiskLevel = "low" | "medium" | "high";

export interface SavingsRateTierDto {
  termDays: number;
  ratePercent: number;
  enabled: boolean;
}

export interface SavingsConfigDto {
  rates: SavingsRateTierDto[];
  minAmountMinor: string;
  maxAmountMinor: string;
  contractTerms: string;
  updatedAt: string;
  updatedBy?: string;
}

export type SavingsEscrowStatus = "unfunded" | "funded_locked" | "settled";

export interface SavingsBlockDto {
  id: string;
  userId: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  termDays: number;
  principalMinor: string;
  lockedRate: number;
  expectedYieldMinor: string;
  totalPayoutMinor: string;
  currency: string;
  status: "active" | "maturing_soon" | "completed" | "canceled";
  escrowStatus?: SavingsEscrowStatus;
  escrowFundedAt?: string | null;
  escrowFundedBy?: string | null;
  startedAt: string;
  maturesAt: string;
  completedAt: string | null;
  hoursRemaining?: number;
}

export interface SavingsPoolSummaryDto {
  currency: "COP";
  collectionPoolBalanceMinor: string;
  escrowLockedBalanceMinor: string;
  totalActivePrincipalMinor: string;
  totalPendingYieldMinor: string;
  totalActivePayoutMinor: string;
  deployedExternallyMinor: string;
  maturing72hUnfundedMinor: string;
  maturing72hFundedMinor: string;
  maturing72hUnfundedCount: number;
  maturing72hTotalCount: number;
  activeBlocksCount: number;
  completedBlocksCount: number;
}

export interface SavingsTreasuryAlertsDto {
  windowHours: number;
  totalMaturing72hMinor: string;
  unfundedMaturing72hMinor?: string;
  totalMaturingCount: number;
  unfundedMaturingCount?: number;
  maturingBlocks: Array<SavingsBlockDto & { hoursRemaining: number }>;
}

export interface LoanRateTierDto {
  termDays: number;
  rateEaPercent: number;
  enabled: boolean;
}

export interface LoanConfigDto {
  enabled: boolean;
  rates: LoanRateTierDto[];
  usuryCeilingEaPercent: number;
  moratoryRateEaPercent: number;
  minAmountMinor: string;
  maxAmountMinor: string;
  creditorLegalName: string;
  creditorNit: string;
  creditorDomicile: string;
  updatedAt: string;
  updatedBy?: string;
}

export type LoanStatus = "pending_review" | "approved_active" | "overdue" | "paid" | "rejected" | "canceled";
export type PromissoryNoteStatus = "signed_custody" | "active_enforceable" | "cancelled_paid" | "voided_rejected";

export interface ElectronicSignatureEvidenceDto {
  method: string;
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

export interface PromissoryNoteDto {
  id: string;
  number: string;
  loanId: string;
  userId: string;
  status: PromissoryNoteStatus;
  integrityVerified: boolean;
  principalMinor: string;
  interestMinor: string;
  totalDueMinor: string;
  paidMinor: string;
  remainingMinor: string;
  termDays: number;
  interestRateEa: number;
  nominalMonthlyPercent: number;
  moratoryRateEa: number;
  currency: "COP";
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
  signature: ElectronicSignatureEvidenceDto;
  disbursedAt: string | null;
  dueAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  printableHtml: string;
}

export interface LoanDto {
  id: string;
  userId: string;
  promissoryNoteId: string;
  promissoryNoteNumber: string;
  principalMinor: string;
  termDays: number;
  interestRateEa: number;
  nominalMonthlyPercent: number;
  moratoryRateEa: number;
  interestMinor: string;
  totalDueMinor: string;
  paidMinor: string;
  principalPaidMinor: string;
  interestPaidMinor: string;
  remainingMinor: string;
  currency: "COP";
  status: LoanStatus;
  purpose: string | null;
  debtorFullName: string;
  debtorDocumentType: string;
  debtorDocumentNumber: string;
  debtorEmail: string;
  debtorPhone: string;
  debtorCity: string;
  requestedAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
  disbursedAt: string | null;
  dueAt: string | null;
  paidAt: string | null;
  rejectedAt: string | null;
  rejectedReason: string | null;
  daysRemaining: number | null;
}

export interface LoanPoolSummaryDto {
  currency: "COP";
  availablePoolMinor: string;
  activePortfolioPrincipalMinor: string;
  activePortfolioRemainingMinor: string;
  pendingExpectedInterestMinor: string;
  collectedInterestMinor: string;
  pendingApplicationsPrincipalMinor: string;
  overdueRemainingMinor: string;
  pendingApplicationsCount: number;
  activeLoansCount: number;
  overdueLoansCount: number;
  paidLoansCount: number;
}

export interface AdminCustomerSummary {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  country: string;
  kycStatus: KycStatus;
  tier: Tier;
  status: "active" | "frozen";
  riskLevel: RiskLevel;
  balances: Record<Currency, number>;
  createdAt: string;
  lastActiveAt: string;
}

export type LimitOperation = "transfer_out" | "conversion" | "deposit_in";
export type LimitPeriod = "daily" | "monthly" | "annual";

export interface LimitItem {
  operation: LimitOperation;
  period: LimitPeriod;
  limitMinor: number;
  usedMinor?: number;
}

export interface LimitsSnapshot {
  tier: Tier;
  currency: "COP";
  items: LimitItem[];
}

export interface Wallet {
  currency: Currency;
  balanceMinor: number;
  availableMinor: number;
  heldMinor: number;
}

export interface Device {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string;
  revoked: boolean;
}

export interface Note {
  id: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface AmlMatch {
  list: string;
  name: string;
  score: number;
}

export interface AdminBeneficiary {
  id: string;
  customerId: string;
  customerName: string;
  alias: string;
  holderName: string;
  bankName: string;
  status: "active" | "pending_review" | "rejected";
  aml: {
    provider: "sartblock";
    result: "clear" | "hit" | "review";
    referenceId: string;
    matches: AmlMatch[];
    checkedAt: string;
  };
  createdAt: string;
}

export type TxType = "deposit" | "transfer" | "conversion" | "savings" | "loan" | "card_pocket" | "card_purchase";
export type TxStatus = "pending" | "completed" | "failed" | "reversed";

export interface ConversionInfo {
  fromCurrency: Currency;
  fromAmountMinor: number;
  toCurrency: Currency;
  toAmountMinor: number;
  rate: number;
}

export interface AdminTransaction {
  id: string;
  customerId: string;
  customerName: string;
  type: TxType;
  direction: "in" | "out";
  currency: Currency;
  amountMinor: number;
  feeMinor: number;
  status: TxStatus;
  counterparty: string;
  conversion: ConversionInfo | null;
  flagged: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntry {
  account: string;
  debitMinor: number;
  creditMinor: number;
  currency: Currency;
}

export interface TimelineEvent {
  at: string;
  event: "created" | "held" | "provider_submitted" | "provider_confirmed" | "completed" | "failed" | "reversed";
  detail: string;
}

export interface AdminTransactionDetail extends AdminTransaction {
  ledgerEntries: LedgerEntry[];
  timeline: TimelineEvent[];
  providerRefs: Record<string, string>;
}

export interface AdminCustomerDetail extends AdminCustomerSummary {
  documentType: string | null;
  documentNumber: string | null;
  kyc: {
    provider: "sumsub";
    applicantId: string;
    status: KycStatus;
    reviewAnswer: "GREEN" | "RED" | null;
    rejectLabels: string[];
    updatedAt: string;
  };
  wallets: Wallet[];
  brebKey: { alias: string; status: "active" | "blocked" | "pending"; createdAt: string } | null;
  limits: LimitsSnapshot;
  limitOverrides: LimitItem[];
  devices: Device[];
  beneficiaries: AdminBeneficiary[];
  recentTransactions: AdminTransaction[];
  notes: Note[];
  /** Tarjetas virtuales del cliente (FIJAS y TEMPORALES). */
  cards?: AdminCard[];
}

// ---------- Tarjetas virtuales ----------
export type CardKind = "fixed" | "temporary";
export type CardPurpose = "personal" | "family" | "friend" | "online" | "other";
export type AdminCardStatus = "active" | "frozen" | "canceled" | "expired";

export interface AdminCard {
  id: string;
  customerId: string;
  customerName: string | null;
  label: string;
  kind: CardKind;
  purpose: CardPurpose;
  status: AdminCardStatus;
  lastFour: string;
  brand: string;
  currency: Currency;
  providerCardId: string;
  expiresAt: string | null;
  canceledAt: string | null;
  canceledReason: "user" | "expired" | "admin" | null;
  createdAt: string;
  updatedAt: string;
}

export interface CardQuery {
  kind?: CardKind;
  status?: AdminCardStatus;
  purpose?: CardPurpose;
  customerId?: string;
  limit?: number;
  cursor?: string | null;
}

export interface AdminCardsSummary {
  activeFixed: number;
  activeTemporary: number;
  expiredLast24h: number;
  issuedLast24h: number;
  customersWithCards: number;
}

export interface AdminCardsPage extends Page<AdminCard> {
  summary: AdminCardsSummary;
}

export type AlertType =
  | "deposit_over_limit"
  | "aml_hit"
  | "velocity"
  | "large_transaction"
  | "multiple_devices"
  | "structuring"
  | "face_mismatch"
  | "reapplied_overdraft";

export type AlertResolution = "false_positive" | "customer_contacted" | "frozen" | "reported";

export interface ComplianceAlert {
  id: string;
  type: AlertType;
  severity: RiskLevel;
  customerId: string;
  customerName: string;
  transactionId: string | null;
  description: string;
  uiafSuggested: boolean;
  status: "open" | "resolved";
  resolution: AlertResolution | null;
  resolutionNote: string | null;
  reportToUiaf: boolean;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface ProviderStatus {
  id: "coinsenda" | "mono" | "sumsub" | "sartblock" | "brl_partner" | "otp" | "ia2pay" | "foxbit";
  name: string;
  status: "operational" | "degraded" | "down";
  mode: "mock" | "live";
  latencyMs: number;
  successRate24h: number;
  lastCheckAt: string;
  lastError: string | null;
}

export type PixProvider = "foxbit" | "ia2pay";

export interface PixRouting {
  collectorProvider: PixProvider;
  personProvider: "ia2pay";
  paused: Record<PixProvider, boolean>;
  maintenance: { active: boolean; until: string | null; message: string | null };
  configured: Record<PixProvider, boolean>;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface PixRoutingPatch {
  collectorProvider?: PixProvider;
  paused?: Partial<Record<PixProvider, boolean>>;
  /** Minutos de mantenimiento desde ahora (0 = terminar mantenimiento). */
  maintenanceMinutes?: number;
  maintenanceMessage?: string | null;
}

export interface TreasuryAccount {
  id: string;
  name: string;
  provider: string;
  currency: Currency;
  /** null si el proveedor no responde o no expone saldo. */
  providerBalanceMinor: number | null;
  ledgerBalanceMinor: number;
  differenceMinor: number | null;
  lastSyncedAt: string;
  status: "ok" | "stale" | "error";
  error: string | null;
}

export interface ReconBreak {
  kind: "missing_in_ledger" | "missing_in_provider" | "amount_mismatch" | "status_mismatch";
  reference: string;
  amountMinor: number;
  currency: Currency;
  detail: string;
}

export interface TreasurySnapshot {
  asOf: string;
  accounts: TreasuryAccount[];
  liabilities: Record<Currency, number>;
  coverage: { currency: Currency; providerMinor: number; liabilitiesMinor: number; differenceMinor: number; ratio: number }[];
  revenue: { todayMinor: number; monthMinor: number; currency: Currency };
  reconciliation: {
    status: "ok" | "breaks" | "running" | "never";
    lastRunAt: string | null;
    breaks: ReconBreak[];
  };
}

export interface FxConfig {
  pair: "COP/BRL";
  midRate: number;
  customerRate: number;
  brlToCopMidRate?: number | null;
  brlToCopCustomerRate?: number | null;
  businessBrlToCopCustomerRate?: number | null;
  manualBrlToCopRate?: number | null;
  businessManualBrlToCopRate?: number | null;
  businessSpreadBps?: number | null;
  penToCopMidRate?: number | null;
  penToCopCustomerRate?: number | null;
  manualPenToCopRate?: number | null;
  spreadBps: number;
  feeBps: number;
  minFeeMinor: number;
  minAmountMinor: number;
  maxAmountMinor: number;
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
}

export type FxConfigInput = Partial<
  Pick<
    FxConfig,
    | "spreadBps"
    | "feeBps"
    | "minFeeMinor"
    | "minAmountMinor"
    | "maxAmountMinor"
    | "enabled"
    | "manualBrlToCopRate"
    | "manualPenToCopRate"
    | "businessManualBrlToCopRate"
    | "businessSpreadBps"
  >
>;

export type TransferFeeMode = "none" | "fixed" | "percent";

export interface TransferFeeRule {
  mode: TransferFeeMode;
  fixedMinor: number;
  percentBps: number;
  minFeeMinor: number;
  maxFeeMinor: number | null;
}

export interface TransferFeesConfig {
  personas: TransferFeeRule;
  empresas: TransferFeeRule;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface TransferFeesPatch {
  personas?: TransferFeeRule;
  empresas?: TransferFeeRule;
}

export interface AdminPixOrderPayer {
  payerName: string | null;
  payerDocument: string | null;
  payerBankIspb: string | null;
  endToEndId: string | null;
  amountBrl: number | null;
}

export interface AdminPixOrder {
  id: string;
  providerOrderId: string;
  idempotencyKey: string;
  provider: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  amountBrlMinor: number;
  quotedCopMinor: number;
  effectiveRate: number | null;
  cryptoAmountUsdt: number | null;
  pixCode: string;
  status: "open" | "processing" | "completed" | "canceled" | "expired" | "failed";
  transactionId: string | null;
  payerName: string | null;
  payerDocument: string | null;
  payerBankIspb: string | null;
  endToEndId: string | null;
  transactionHash: string | null;
  payers: AdminPixOrderPayer[];
  createdAt: string;
  updatedAt: string;
  paidAt: string | null;
}

export interface AdminPixAuditEntry {
  id: string;
  at: string;
  action: string;
  actor: string;
  targetType: string;
  targetId: string | null;
  reason: string | null;
  after: Record<string, unknown> | null;
}

export interface AdminPixOrdersPayload {
  summary: {
    totalCount: number;
    completedCount: number;
    openCount: number;
    processingCount: number;
    expiredOrCanceledCount: number;
    totalBrlMinor: number;
    totalCopMinor: number;
  };
  items: AdminPixOrder[];
  audit: AdminPixAuditEntry[];
}

export interface SeriesPoint {
  date: string;
  depositsMinor: number;
  transfersMinor: number;
  conversionsMinor: number;
  newCustomers: number;
}

export interface Dashboard {
  generatedAt: string;
  customers: { total: number; newToday: number; kycApproved: number; kycPending: number; frozen: number };
  today: {
    deposits: { count: number; volumeMinor: number; currency: Currency };
    transfers: { count: number; volumeMinor: number; currency: Currency };
    conversions: { count: number; fromVolumeMinor: number; toVolumeMinor: number; fromCurrency: Currency; toCurrency: Currency };
    revenueMinor: number;
    revenueCurrency: Currency;
  };
  series: SeriesPoint[];
  queues: { amlReview: number; complianceAlerts: number; failedTransactions: number };
  providers: ProviderStatus[];
  treasury: TreasurySnapshot;
}

export interface LimitsConfig {
  tiers: { tier: Tier; items: LimitItem[] }[];
}

export interface AuditEntry {
  id: string;
  at: string;
  actor: { id: string; email: string; role: Role };
  action: string;
  targetType: string;
  targetId: string;
  reason: string | null;
  before: unknown;
  after: unknown;
  ip: string;
  userAgent: string;
}

export interface CreatedAdmin {
  admin: Admin;
  temporaryPassword: string;
  otpauthUrl: string;
}

export interface ReverseResult {
  transaction: AdminTransactionDetail;
  journalId: string;
  warnings: string[];
}

export interface UnfreezeResult {
  status: "active";
  releasedHeldMinor: number;
}

export type StreamEvent =
  | { type: "transaction.created" | "transaction.updated"; data: AdminTransaction }
  | { type: "customer.created" | "customer.updated"; data: AdminCustomerSummary }
  | { type: "kyc.updated"; data: { customerId: string; status: KycStatus; tier: Tier } }
  | { type: "compliance.alert"; data: ComplianceAlert }
  | { type: "beneficiary.review_required"; data: AdminBeneficiary }
  | { type: "provider.status"; data: ProviderStatus }
  | { type: "treasury.updated"; data: TreasurySnapshot }
  | { type: "ping"; data: { at: string } };

export interface CustomerQuery {
  query?: string;
  kycStatus?: string;
  tier?: string;
  status?: string;
  limit?: number;
  cursor?: string | null;
}

export interface TransactionQuery {
  type?: string;
  status?: string;
  currency?: string;
  customerId?: string;
  from?: string;
  to?: string;
  minAmountMinor?: number;
  flagged?: "true" | "false";
  limit?: number;
  cursor?: string | null;
}

export interface AuditQuery {
  actorId?: string;
  action?: string;
  targetType?: string;
  targetId?: string;
  limit?: number;
  cursor?: string | null;
}

// ---------- Llaves Pix (recibir BRL) ----------
export type PixKeyStatus = "requested" | "active" | "rejected" | "revoked";
export type PixKeyType = "cpf" | "cnpj" | "email" | "phone" | "random";

export interface AdminPixKey {
  id: string;
  customerId: string;
  customerName: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
  kycStatus: KycStatus | null;
  status: PixKeyStatus;
  key: string | null;
  keyType: PixKeyType | null;
  holderName: string | null;
  bankName: string | null;
  rejectionReason: string | null;
  requestedAt: string;
  assignedAt: string | null;
  assignedBy: string | null;
  updatedAt: string;
}

export interface AdminPixKeysPage {
  items: AdminPixKey[];
  counts: Record<PixKeyStatus, number>;
}

export interface PixAssignInput {
  key: string;
  keyType: PixKeyType;
  holderName: string;
  bankName?: string | null;
}

export interface PixDepositQuote {
  amountBrlMinor: number;
  amountCopMinor: number;
  /** COP por 1 BRL aplicado al cliente (después del spread). */
  rate: number;
  midRate: number;
  spreadBps: number;
  rateUpdatedAt: string;
}

export interface PixDepositResult {
  transaction: {
    id: string;
    type: string;
    direction: "in" | "out";
    currency: Currency;
    amountMinor: number;
    title: string;
    subtitle: string;
    flagged: boolean;
    providerRef: string;
    createdAt: string;
  };
  quote: PixDepositQuote;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

/** Reporte de la migración KYC (Sumsub como fuente de verdad). */
export interface KycMigrationReport {
  dryRun: boolean;
  synced: { id: string; name: string }[];
  reverify: { id: string; name: string; reason: string }[];
  errors: { id: string; name: string; error: string }[];
}

/** Resultado de re-sincronizar un cliente con Sumsub. */
export interface KycResyncResult {
  id: string;
  firstName: string;
  lastName: string;
  documentType: string | null;
  documentNumberLast4: string | null;
  dateOfBirth: string | null;
  reviewAnswer: string | null;
  isSandboxMockDocument: boolean;
  changed: boolean;
}

// ---------- Neo Empresas (recaudo Bre-B vía Mono + invitaciones + controles) ----------
export type BusinessStatus = "email_pending" | "pending_review" | "approved" | "rejected" | "suspended" | "blocked";
export interface BusinessFeatures {
  receiveBreb: boolean;
  sendBreb: boolean;
  issueCards: boolean;
  apiAccess?: boolean;
}
export interface BusinessKeyDto {
  id: string;
  status: string;
  key: string | null;
  kind: "name" | "document" | "number" | null;
  collectionId: string;
  createdAt: string;
}
export interface AdminBusiness {
  id: string;
  legalName: string;
  nit: string;
  representativeName: string;
  representativeDocType?: "CC" | "CE" | "PA" | "NIT" | null;
  representativeDocNumber?: string | null;
  address?: string | null;
  city?: string | null;
  email: string;
  phone: string;
  status: BusinessStatus;
  features?: BusinessFeatures;
  documents?: { hasFront: boolean; hasBack: boolean };
  reviewNote: string | null;
  createdAt: string;
  balanceMinor: string;
  key: BusinessKeyDto | null;
}
export interface AdminBusinessApiAgreementDto {
  id: string;
  certificateNumber: string;
  termsVersion: string;
  isCurrentVersion: boolean;
  documentSha256: string;
  integrityVerified: boolean;
  signerName: string;
  signerRole: string;
  signerDocType: string;
  signerDocNumber: string;
  signerEmail: string;
  signerIp: string;
  signedAt: string;
}
export interface AdminBusinessApiClientDto {
  id: string;
  name: string;
  environment: "live" | "sandbox";
  clientId: string;
  secretPrefix: string;
  scopes: string[];
  status: "active" | "paused" | "revoked";
  allowedIps: string[];
  maxDisbursementMinor: string;
  dailyDisbursementLimitMinor: string;
  dailyDispersedMinor: string;
  webhookUrl: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  requestCount: number;
  createdAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}
export interface AdminBusinessDetail extends AdminBusiness {
  heldMinor: string;
  keys: BusinessKeyDto[];
  api?: {
    agreement: AdminBusinessApiAgreementDto | null;
    clients: AdminBusinessApiClientDto[];
  };
  recentTransactions: {
    id: string;
    payerName: string;
    amountMinor: string;
    currency: "COP";
    status: string;
    flagged: boolean;
    providerRef: string | null;
    createdAt: string;
  }[];
}
export interface BusinessInviteDto {
  id: string;
  hintEmail: string | null;
  hintCompanyName: string | null;
  note: string | null;
  status: "active" | "used" | "expired" | "revoked";
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedByUserId: string | null;
  revokedAt: string | null;
}

export interface AdminBusinessDeviceDto {
  id: string;
  serialNumber: string;
  model: string;
  userId: string | null;
  companyName: string | null;
  label: string;
  linkedAccountId: string | null;
  linkedAccountLabel: string | null;
  linkedAccountKey: string | null;
  status: "online" | "offline" | "pending_link" | "blocked";
  volume: number;
  voiceEnabled: boolean;
  displayMode: "static_qr" | "dynamic_qr";
  lastSeenAt: string | null;
  blockReason: string | null;
  deviceToken?: string;
  createdAt: string;
}
export interface CreateBusinessInput {
  legalName: string;
  nit: string;
  representativeName: string;
  email: string;
  phone: string;
  password: string;
  note?: string;
}

// ───────────── Recaudadores (back-office) ─────────────
export type CollectorLinkStatus = "unlinked" | "pending_approval" | "approved" | "blocked";

export interface AdminCollector {
  userId: string;
  name: string;
  email: string;
  phone: string | null;
  entityType: "individual" | "company";
  country: string;
  kycStatus: string;
  linkStatus: CollectorLinkStatus;
  blockReason: string | null;
  companyId: string | null;
  companyName: string | null;
  canCollect: boolean;
  limitPerCollectionMinor: number | null;
  limitDailyMinor: number | null;
  createdAt: string;
  approvedAt: string | null;
  blockedAt: string | null;
  paidCount: number;
  paidCopMinor: number;
  pendingCount: number;
  lastCollectionAt: string | null;
}

export interface AdminCollectorCollection {
  id: string;
  collectorUserId: string;
  collectorName: string;
  companyName: string;
  country: string;
  originalCurrency: string;
  originalAmountMinor: number;
  copAmountMinor: number;
  status: "pending" | "paid" | "expired" | "returned" | "pending_settlement";
  provider: string;
  payerName?: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  endToEndId?: string | null;
  transactionHash?: string | null;
  paidAt: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface AdminCollectorDetail extends AdminCollector {
  linkedAt: string | null;
  profile: {
    firstName: string;
    lastName: string;
    language: string;
    emailVerified: boolean;
    birthDate: string | null;
    taxIdMasked: string | null;
    needsTaxId: boolean;
    addressLine: string | null;
    companyLegalName: string | null;
    companyTradeName: string | null;
    occupation: string | null;
    sourceOfFunds: string | null;
    monthlyIncomeRange: string | null;
    isPep: boolean | null;
    isUsPerson: boolean | null;
    beneficialOwnersCount: number;
    questionnaireCompleted: boolean;
  };
  kyc: {
    status: string;
    sumsubStatus: string;
    identityStarted: boolean;
    foxbitSubMemberSn: string | null;
    foxbitKycLevel: string | null;
    foxbitSyncedAt: string | null;
    foxbitEnvironment: string | null;
  };
  totals: Record<string, { count: number; copMinor: number }>;
  collections: AdminCollectorCollection[];
  devices: Array<{
    id: string;
    name: string;
    createdAt: string;
    lastUsedAt: string | null;
    revokedAt: string | null;
    pushRegistered: boolean;
    pushEnvironment: string | null;
  }>;
  audit: Array<{ at: string; action: string; actor: string; reason: string | null }>;
}
