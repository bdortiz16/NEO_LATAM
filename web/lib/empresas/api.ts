// Cliente HTTP de Neo Empresas (web). Sesión en localStorage; renueva el access token con /auth/refresh.
const DEFAULT_API_BASE = "https://api.neolatam.com/v1";
const STORAGE_KEY = "neo_empresas_session";

export class EmpresasApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export type BusinessStatus = "email_pending" | "pending_review" | "approved" | "rejected" | "suspended" | "blocked";
export type KeyKind = "name" | "document" | "number";

export interface CodeChallenge {
  otpId: string;
  maskedEmail: string;
  expiresAt: string;
}
interface WebSession {
  accessToken: string;
  refreshToken: string;
}
export interface BusinessKey {
  id: string;
  status: "pending" | "active" | "replaced" | string;
  key: string | null;
  kind: KeyKind | null;
  collectionId: string;
  createdAt: string;
}
export interface BusinessFeatures {
  receiveBreb: boolean;
  sendBreb: boolean;
  issueCards: boolean;
  apiAccess?: boolean;
}
export interface Overview {
  business: {
    id: string;
    legalName: string;
    nit: string;
    representativeName: string;
    email: string;
    phone: string;
    status: BusinessStatus;
    features?: BusinessFeatures;
    reviewNote: string | null;
    createdAt: string;
  };
  balance: { currency: "COP"; availableMinor: string; heldMinor: string };
  recaudoBalance?: { currency: "COP"; availableMinor: string; heldMinor: string };
  key: BusinessKey | null;
}
export interface Payment {
  id: string;
  type?: "deposit" | "transfer" | string;
  direction?: "in" | "out";
  payerName: string;
  subtitle?: string | null;
  amountMinor: string;
  currency: "COP";
  status: string;
  flagged: boolean;
  providerRef: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  endToEndId?: string | null;
  createdAt: string;
}
export interface BusinessQr {
  id: string;
  state: string;
  usageMode: "multiple_use" | "single_use";
  amountMinor: string | null;
  imageDataUrl: string | null;
  expiresAt: string | null;
  label: string | null;
}
export interface BusinessBrebAccount {
  id: string;
  collectionId: string;
  label: string;
  usageMode: "single_use" | "multiple_use";
  key: string | null;
  state: "pending" | "active" | "paid" | "expired" | "disabled";
  amountMinor: string | null;
  collectedMinor: string;
  spentMinor: string;
  balanceMinor: string;
  expiresAt: string | null;
  paidAt: string | null;
  createdAt: string;
}
export interface BrebTarget {
  key: string;
  holderName: string;
  bankName: string;
  targetId: string | null;
  /** Documento del titular cuando Bre-B lo entrega completo (para autollenar la cédula). */
  documentType?: string | null;
  documentNumber?: string | null;
}
export interface BusinessCard {
  id: string;
  status: "active" | "frozen" | "canceled" | "expired" | string;
  label: string;
  recipientName: string;
  holderName: string | null;
  lastFour: string;
  brand: string;
  allocatedMinor: string;
  providerSaleId: string | null;
  createdAt: string;
}
export interface BusinessDevice {
  id: string;
  serialNumber: string;
  model: string;
  userId: string | null;
  label: string;
  linkedAccountId: string | null;
  linkedAccountLabel: string | null;
  linkedAccountKey: string | null;
  status: "online" | "offline" | "pending_link" | "blocked";
  volume: number;
  voiceEnabled: boolean;
  displayMode: "static_qr" | "dynamic_qr";
  lastSeenAt: string | null;
  lastCommand: {
    id: string;
    type: "announce_payment" | "show_qr" | "test_voice";
    amountMinor: string | null;
    message: string;
    qrImageUrl: string | null;
    createdAt: string;
    ackAt: string | null;
  } | null;
  blockReason: string | null;
  deviceToken?: string;
  createdAt: string;
}
export interface SignupInput {
  legalName: string;
  nit: string;
  representativeName: string;
  email: string;
  phone: string;
  password: string;
}

/** Evento global emitido cuando el refresh falla y la sesión se limpia (EmpresasApp vuelve al login). */
export const SESSION_EXPIRED_EVENT = "neo-empresas-session-expired";

function apiBase(): string {
  // Override por localStorage solo fuera de producción (o con NEXT_PUBLIC_ADMIN_MOCK=1 en build).
  const overridesAllowed = process.env.NODE_ENV !== "production" || process.env.NEXT_PUBLIC_ADMIN_MOCK === "1";
  if (typeof window !== "undefined" && overridesAllowed) {
    const custom = localStorage.getItem("neo_empresas_api_base");
    if (custom) return custom.replace(/\/+$/, "");
  }
  return (process.env.NEXT_PUBLIC_ADMIN_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, "");
}

function loadSession(): WebSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as WebSession) : null;
  } catch {
    return null;
  }
}
function saveSession(s: WebSession | null) {
  if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify({ accessToken: s.accessToken, refreshToken: s.refreshToken }));
  else localStorage.removeItem(STORAGE_KEY);
}

export function hasSession(): boolean {
  return loadSession() !== null;
}
export function logout() {
  const s = loadSession();
  saveSession(null);
  if (s) {
    void fetch(`${apiBase()}/auth/logout`, { method: "POST", headers: { Authorization: `Bearer ${s.accessToken}` } }).catch(() => undefined);
  }
}

async function call<T>(method: string, path: string, body?: unknown, authed = false, retried = false): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const session = authed ? loadSession() : null;
  if (authed && !session) throw new EmpresasApiError(401, "UNAUTHORIZED", "Tu sesión terminó. Ingresa de nuevo.");
  if (session) headers.Authorization = `Bearer ${session.accessToken}`;
  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new EmpresasApiError(0, "NETWORK_ERROR", "No se pudo conectar con el servidor. Revisa tu conexión.");
  }
  if (res.status === 401 && session && !retried) {
    if (await refresh(session)) return call<T>(method, path, body, authed, true);
    saveSession(null);
    if (typeof window !== "undefined") window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
    throw new EmpresasApiError(401, "UNAUTHORIZED", "Tu sesión terminó. Ingresa de nuevo.");
  }
  const text = await res.text();
  let json: { error?: { code?: string; message?: string } } | undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // Respuesta no-JSON (p. ej. HTML 5xx de Cloudflare): error de API genérico, sin SyntaxError.
    throw new EmpresasApiError(res.status, `HTTP_${res.status}`, res.ok ? "Respuesta inválida del servidor." : `Error del servidor (${res.status}). Intenta de nuevo.`);
  }
  if (!res.ok) {
    throw new EmpresasApiError(res.status, json?.error?.code ?? `HTTP_${res.status}`, json?.error?.message ?? `Error ${res.status}`);
  }
  return json as T;
}

let refreshing: Promise<boolean> | null = null;

/** Una sola renovación a la vez: reusar un refresh token ya rotado revoca toda la sesión en el backend. */
function refresh(s: WebSession): Promise<boolean> {
  if (!refreshing) {
    refreshing = doRefresh(s).finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function doRefresh(s: WebSession): Promise<boolean> {
  const current = loadSession();
  if (!current) return false;
  if (current.accessToken !== s.accessToken) return true; // otra pestaña/llamada ya renovó
  try {
    const res = await fetch(`${apiBase()}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: s.refreshToken }),
    });
    if (!res.ok) return false;
    // Si el usuario cerró sesión mientras el refresh estaba en vuelo, no reescribimos el token.
    if (!loadSession()) return false;
    const j = (await res.json()) as WebSession;
    saveSession(j);
    return true;
  } catch {
    return false;
  }
}

export interface InviteInfo {
  valid: true;
  hintEmail: string | null;
  hintCompanyName: string | null;
  expiresAt: string;
}

export interface CompleteInviteInput {
  legalName: string;
  nit: string;
  address: string;
  city: string;
  representativeName: string;
  representativeDocType: "CC" | "CE" | "PA" | "NIT";
  representativeDocNumber: string;
  email: string;
  emailOtpId: string;
  phone: string;
  phoneOtpId: string;
  password: string;
  idFrontDataUrl: string;
  idBackDataUrl: string;
}

export const empresasApi = {
  signup: (input: SignupInput) => call<CodeChallenge>("POST", "/business/signup", input),
  login: (email: string, password: string) => call<CodeChallenge>("POST", "/business/login", { email, password }),
  async verify(kind: "signup" | "login", otpId: string, code: string) {
    const s = await call<WebSession>("POST", kind === "signup" ? "/business/signup/verify" : "/business/login/verify", { otpId, code });
    saveSession(s);
  },
  me: () => call<Overview>("GET", "/business/me", undefined, true),
  payments: () => call<{ items: Payment[] }>("GET", "/business/payments", undefined, true),
  createKey: (kind: KeyKind, value: string) => call<BusinessKey>("POST", "/business/key", { kind, value }, true),
  replaceKey: (kind: KeyKind, value: string) => call<BusinessKey>("PUT", "/business/key", { kind, value }, true),
  deleteKey: () => call<{ deleted: true }>("DELETE", "/business/key", undefined, true),
  qrs: () => call<{ items: BusinessQr[] }>("GET", "/business/qrs", undefined, true),
  createQr: (input: { usageMode: "multiple_use" | "single_use"; amountMinor?: number; expirationSeconds?: number; label?: string }) =>
    call<BusinessQr>("POST", "/business/qrs", input, true),
  accounts: () => call<{ items: BusinessBrebAccount[] }>("GET", "/business/accounts", undefined, true),
  createAccount: (input: {
    usageMode: "single_use" | "multiple_use";
    label: string;
    suffix?: string;
    amountMinor?: number;
    expirationSeconds?: number;
  }) => call<BusinessBrebAccount>("POST", "/business/accounts", input, true),
  disableAccount: (id: string) => call<{ disabled: true }>("DELETE", `/business/accounts/${encodeURIComponent(id)}`, undefined, true),
  accountQr: (id: string) =>
    call<{ id: string; imageDataUrl: string | null; usageMode: "single_use" | "multiple_use"; amountMinor: string | null; expiresAt: string | null }>(
      "GET",
      `/business/accounts/${encodeURIComponent(id)}/qr`,
      undefined,
      true,
    ),
  moveAccountBalance: (input: { fromAccountId: string; toAccountId: string; amountMinor: number; note?: string }) =>
    call<{ moved: true; transaction: Payment }>("POST", "/business/accounts/move", input, true),
  resolveBreb: (value: string, format?: "plain_key" | "emvco_qr") =>
    call<BrebTarget>("POST", "/business/transfers/resolve", { value, format }, true),
  sendBrebOtp: () => call<CodeChallenge>("POST", "/business/transfers/otp", {}, true),
  sendBreb: (input: {
    targetKey: string;
    targetId?: string | null;
    holderName: string;
    amountMinor: number;
    description?: string;
    sourceAccountId?: string | null;
    otpId: string;
    code: string;
    idempotencyKey?: string;
  }) => call<Payment>("POST", "/business/transfers/send", input, true),
  cards: () => call<{ items: BusinessCard[] }>("GET", "/business/cards", undefined, true),
  issueCard: (input: { recipientName: string; label?: string; amountMinor: number }) =>
    call<BusinessCard>("POST", "/business/cards", input, true),
  fundCard: (id: string, amountMinor: number) =>
    call<BusinessCard>("POST", `/business/cards/${encodeURIComponent(id)}/fund`, { amountMinor }, true),
  setCardState: (id: string, state: "active" | "frozen" | "canceled") =>
    call<BusinessCard>("POST", `/business/cards/${encodeURIComponent(id)}/state`, { state }, true),
  cardLookUrl: (id: string) => call<{ url: string }>("GET", `/business/cards/${encodeURIComponent(id)}/look`, undefined, true),
  devices: () => call<{ items: BusinessDevice[] }>("GET", "/business/devices", undefined, true),
  linkDevice: (input: {
    serialNumber: string;
    label: string;
    model?: string;
    linkedAccountId?: string | null;
    displayMode?: "static_qr" | "dynamic_qr";
  }) => call<BusinessDevice>("POST", "/business/devices", input, true),
  updateDevice: (
    id: string,
    patch: { label?: string; linkedAccountId?: string; volume?: number; voiceEnabled?: boolean; displayMode?: "static_qr" | "dynamic_qr" },
  ) => call<BusinessDevice>("PATCH", `/business/devices/${encodeURIComponent(id)}`, patch, true),
  unlinkDevice: (id: string) => call<{ unlinked: true }>("DELETE", `/business/devices/${encodeURIComponent(id)}`, undefined, true),
  testDeviceVoice: (id: string) => call<BusinessDevice>("POST", `/business/devices/${encodeURIComponent(id)}/test-voice`, {}, true),
  chargeDevice: (id: string, input: { amountMinor: number; expirationSeconds?: number; note?: string }) =>
    call<BusinessDevice>("POST", `/business/devices/${encodeURIComponent(id)}/charge`, input, true),

  // Registro por link único de invitación
  inviteInfo: (token: string) => call<InviteInfo>("GET", `/business/invites/${encodeURIComponent(token)}`),
  inviteSendEmailOtp: (token: string, email: string) =>
    call<CodeChallenge>("POST", `/business/invites/${encodeURIComponent(token)}/email-otp`, { email }),
  inviteVerifyEmailOtp: (token: string, otpId: string, email: string, code: string) =>
    call<{ verified: true }>("POST", `/business/invites/${encodeURIComponent(token)}/email-otp/verify`, { otpId, email, code }),
  inviteSendPhoneOtp: (token: string, phone: string) =>
    call<{ otpId: string; maskedPhone: string; expiresAt: string }>("POST", `/business/invites/${encodeURIComponent(token)}/phone-otp`, { phone }),
  inviteVerifyPhoneOtp: (token: string, otpId: string, phone: string, code: string) =>
    call<{ verified: true }>("POST", `/business/invites/${encodeURIComponent(token)}/phone-otp/verify`, { otpId, phone, code }),
  inviteComplete: (token: string, input: CompleteInviteInput) =>
    call<{ id: string; legalName: string; status: BusinessStatus }>("POST", `/business/invites/${encodeURIComponent(token)}/complete`, input),

  // Recaudadores, Código de Empresa, Cobros y Dispersiones COP (Nuevo Dispersor)
  companyCode: () => call<{ companyCode: string; updatedAt: string }>("GET", "/business/company-code", undefined, true),
  regenerateCompanyCode: () => call<{ companyCode: string; updatedAt: string }>("POST", "/business/company-code/regenerate", {}, true),
  collectors: () => call<{ collectors: BusinessCollectorItem[] }>("GET", "/business/collectors", undefined, true),
  approveCollector: (id: string, limits?: { limitPerCollectionMinor?: number | null; limitDailyMinor?: number | null }) =>
    call<BusinessCollectorItem>("POST", `/business/collectors/${encodeURIComponent(id)}/approve`, limits ?? {}, true),
  blockCollector: (id: string, reason?: string) =>
    call<BusinessCollectorItem>("POST", `/business/collectors/${encodeURIComponent(id)}/block`, { reason }, true),
  updateCollectorLimits: (id: string, limits: { limitPerCollectionMinor?: number | null; limitDailyMinor?: number | null }) =>
    call<BusinessCollectorItem>("PATCH", `/business/collectors/${encodeURIComponent(id)}/limits`, limits, true),
  collectorPhotoBlobUrl: async (id: string): Promise<string | null> => {
    const session = loadSession();
    if (!session) return null;
    try {
      const res = await fetch(`${apiBase()}/business/collectors/${encodeURIComponent(id)}/photo`, {
        headers: { Authorization: `Bearer ${session.accessToken}`, Accept: "image/*" },
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  },
  collections: (params?: { country?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.country && params.country !== "all") qs.set("country", params.country);
    if (params?.status && params.status !== "all") qs.set("status", params.status);
    const q = qs.toString();
    return call<BusinessCollectionsPayload>("GET", `/business/collections${q ? `?${q}` : ""}`, undefined, true);
  },
  retryCollection: (id: string) =>
    call<BusinessCollectionItem>("POST", `/business/collections/${encodeURIComponent(id)}/retry`, {}, true),
  dispersions: () => call<BusinessDispersionsPayload>("GET", "/business/dispersions", undefined, true),
  createDispersion: (input: {
    destinationAccount: string;
    destinationHolderName: string;
    amountCopMinor: number;
    reference?: string;
    idempotencyKey?: string;
  }) => call<BusinessDispersionRecord>("POST", "/business/dispersions", input, true),
  beneficiaries: () => call<{ items: BusinessBeneficiaryItem[] }>("GET", "/business/beneficiaries", undefined, true),
  createBeneficiary: (input: {
    holderName: string;
    documentType: "CC" | "CE" | "NIT" | "PA";
    documentNumber: string;
    destinationType: "breb" | "bank_account";
    bankName: string;
    accountType: "breb_key" | "savings" | "checking";
    accountNumberOrKey: string;
    alias?: string;
  }) => call<BusinessBeneficiaryItem>("POST", "/business/beneficiaries", input, true),
  deleteBeneficiary: (id: string) =>
    call<{ ok: true; id: string }>("DELETE", `/business/beneficiaries/${encodeURIComponent(id)}`, undefined, true),

  // API Bre-B para desarrolladores (solo portal web Neo Empresas)
  apiStatus: () => call<BusinessApiStatusPayload>("GET", "/business/api/status", undefined, true),
  apiPreviewAgreement: (questionnaire: BusinessApiQuestionnaire) =>
    call<BusinessApiAgreementPreview>("POST", "/business/api/agreement/preview", questionnaire, true),
  apiAgreementOtp: () => call<CodeChallenge>("POST", "/business/api/agreement/otp", {}, true),
  apiAcceptAgreement: (input: {
    questionnaire: BusinessApiQuestionnaire;
    declarations: BusinessApiDeclarations;
    documentSha256: string;
    otpId: string;
    code: string;
  }) => call<BusinessApiCertificatePayload>("POST", "/business/api/agreement/accept", input, true),
  apiCertificate: () => call<BusinessApiCertificatePayload>("GET", "/business/api/agreement/certificate", undefined, true),
  apiClientOtp: () => call<CodeChallenge>("POST", "/business/api/clients/otp", {}, true),
  apiCreateClient: (input: {
    name: string;
    scopes: BusinessApiScope[];
    allowedIps?: string[];
    maxDisbursementMinor?: number | null;
    dailyDisbursementLimitMinor?: number | null;
    webhookUrl?: string | null;
    otpId: string;
    code: string;
  }) => call<BusinessApiCreateClientResponse>("POST", "/business/api/clients", input, true),
  apiUpdateClient: (
    id: string,
    patch: {
      name?: string;
      status?: "active" | "paused";
      scopes?: BusinessApiScope[];
      allowedIps?: string[];
      maxDisbursementMinor?: number | null;
      dailyDisbursementLimitMinor?: number | null;
      webhookUrl?: string | null;
      otpId?: string;
      code?: string;
    },
  ) => call<{ client: BusinessApiClientItem; webhookSecret?: string }>("PATCH", `/business/api/clients/${encodeURIComponent(id)}`, patch, true),
  apiRotateClient: (id: string, input: { otpId: string; code: string }) =>
    call<{ client: BusinessApiClientItem; clientSecret: string }>("POST", `/business/api/clients/${encodeURIComponent(id)}/rotate`, input, true),
  apiRevokeClient: (id: string, reason?: string) =>
    call<BusinessApiClientItem>("DELETE", `/business/api/clients/${encodeURIComponent(id)}`, { reason }, true),
};

export type BusinessApiScope = "breb:read" | "breb:generate" | "breb:disperse";
export type BusinessApiUseCase = "collections_qr" | "dispersions_payouts" | "erp_reconciliation" | "marketplace_gateway";
export type BusinessApiVolumeRange = "under_50m" | "50m_250m" | "250m_1000m" | "over_1000m";

export interface BusinessApiQuestionnaire {
  signerName: string;
  signerRole: string;
  signerDocType: "CC" | "CE" | "PA";
  signerDocNumber: string;
  hasLegalAuthority: boolean;
  useCases: BusinessApiUseCase[];
  secretStorageConfirmed: boolean;
  estimatedMonthlyVolumeCop: BusinessApiVolumeRange;
  securityEmail: string;
}

export interface BusinessApiDeclarations {
  acceptedTerms: boolean;
  acceptedCredentialCustody: boolean;
  acceptedBrebRules: boolean;
  acceptedComplianceSagrilaft: boolean;
  acceptedDataProcessing: boolean;
}

export interface BusinessApiAgreementSummary {
  id: string;
  certificateNumber: string;
  termsVersion: string;
  isCurrentVersion: boolean;
  documentSha256: string;
  integrityVerified: boolean;
  signerName: string;
  signerRole: string;
  signerDocType: "CC" | "CE" | "PA";
  signerDocNumber: string;
  signerEmail: string;
  signerIp: string;
  signedAt: string;
  questionnaire: BusinessApiQuestionnaire;
  declarations: BusinessApiDeclarations;
}

export interface BusinessApiAgreementPreview {
  termsVersion: string;
  documentMarkdown: string;
  documentSha256: string;
  questionnaire: BusinessApiQuestionnaire;
}

export interface BusinessApiCertificatePayload extends BusinessApiAgreementSummary {
  documentMarkdown: string;
  printableHtml: string;
}

export interface BusinessApiClientItem {
  id: string;
  name: string;
  environment: "live" | "sandbox";
  clientId: string;
  secretPrefix: string;
  scopes: BusinessApiScope[];
  status: "active" | "paused" | "revoked";
  allowedIps: string[];
  maxDisbursementMinor: string;
  dailyDisbursementLimitMinor: string;
  dailyDispersedMinor: string;
  webhookUrl: string | null;
  hasWebhookSecret: boolean;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  requestCount: number;
  createdByEmail: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface BusinessApiCreateClientResponse {
  client: BusinessApiClientItem;
  clientSecret: string;
  webhookSecret: string | null;
}

export interface BusinessApiAuditLogItem {
  id: string;
  clientId: string;
  clientName: string;
  method: string;
  path: string;
  action: string;
  statusCode: number;
  amountMinor: string | null;
  referenceId: string | null;
  ip: string;
  createdAt: string;
}

export interface BusinessApiStatusPayload {
  apiAccessEnabled: boolean;
  businessStatus: BusinessStatus;
  features: BusinessFeatures;
  termsVersion: string;
  baseUrl: string;
  tokenTtlSeconds: number;
  defaults: {
    maxDisbursementMinor: string;
    dailyDisbursementLimitMinor: string;
    hardMaxDisbursementMinor: string;
    hardMaxDailyLimitMinor: string;
  };
  transferFeeRule?: { mode: string; percent?: number; fixedMinor?: string; minMinor?: string };
  agreement: BusinessApiAgreementSummary | null;
  clients: BusinessApiClientItem[];
  recentLogs: BusinessApiAuditLogItem[];
}

export interface BusinessBeneficiaryItem {
  id: string;
  holderName: string;
  documentType: "CC" | "CE" | "NIT" | "PA";
  documentNumber: string;
  destinationType: "breb" | "bank_account";
  bankName: string;
  accountType: "breb_key" | "savings" | "checking";
  accountNumberOrKey: string;
  alias: string | null;
  createdAt: string;
}

export interface BusinessCollectorItem {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  entityType?: "individual" | "company";
  companyLegalName?: string | null;
  country: string;
  kycStatus: string;
  sumsubStatus?: string;
  questionnaireCompleted?: boolean;
  linkStatus: string;
  blockReason: string | null;
  limitPerCollectionMinor: number | null;
  limitDailyMinor: number | null;
  createdAt?: string;
  linkedAt?: string | null;
  approvedAt?: string | null;
  blockedAt?: string | null;
  hasPhoto?: boolean;
}

export interface BusinessCollectionItem {
  id: string;
  collectorUserId?: string;
  collectorName: string;
  country: string;
  originalCurrency: string;
  originalAmountMinor: number;
  appliedRate: number;
  copAmountMinor: number;
  status: string;
  provider: string;
  endToEndId: string | null;
  payerName?: string | null;
  payerDocument?: string | null;
  payerBankIspb?: string | null;
  transactionHash?: string | null;
  depositSn: string | null;
  failedLeg: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface BusinessCollectionsPayload {
  totalCopMinor: number;
  pendingSettlementCount: number;
  collections: BusinessCollectionItem[];
}

export interface BusinessDispersionRecord {
  id: string;
  amountMinor: number;
  currency: string;
  destinationAccount: string;
  destinationHolderName: string;
  reference: string;
  provider: string;
  providerReference: string | null;
  status: string;
  failureReason: string | null;
  createdAt: string;
}

export interface BusinessDispersionsPayload {
  dispersorProvider: string;
  dispersorConfigured: boolean;
  items: BusinessDispersionRecord[];
}

/** Previsualización local del sufijo (misma regla que el backend). */
export function previewSuffix(kind: KeyKind, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const base = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  if (kind === "name") {
    const v = base.replace(/[^A-Z0-9]/g, "");
    return v.length < 2 ? { ok: false, error: "Mínimo 2 letras" } : { ok: true, value: v.slice(0, 12) };
  }
  const digits = base.replace(/\D/g, "");
  if (kind === "document") {
    return digits.length < 5 || digits.length > 12 ? { ok: false, error: "Entre 5 y 12 dígitos" } : { ok: true, value: digits };
  }
  const local = digits.length === 12 && digits.startsWith("57") ? digits.slice(2) : digits;
  return local.length < 7 || local.length > 12 ? { ok: false, error: "Entre 7 y 12 dígitos" } : { ok: true, value: local };
}

export function formatCop(minor: string | number): string {
  const n = Number(minor) / 100;
  return new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(n);
}
