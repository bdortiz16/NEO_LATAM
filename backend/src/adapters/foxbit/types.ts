/**
 * Tipos del adaptador Foxbit Partners REST API v3.
 * Basado en https://docs.foxbit.com.br/rest/v3/partners/
 */

export interface FoxbitAddressInput {
  zip_code: string;
  street: string;
  number: string;
  complement?: string;
  neighborhood: string;
  city: string;
  state: string;
  country?: string;
}

export interface FoxbitCreateSubMemberInput {
  externalId: string;
  email: string;
  name: string;
  /** CPF (11 dígitos) o CNPJ (14 dígitos) sin símbolos. */
  taxIdNumber: string;
  /** YYYY-MM-DD */
  birthDate: string;
  phoneNumber?: string;
  isPep?: boolean;
  isUsPerson?: boolean;
  address: {
    zipCode: string;
    street: string;
    number: string;
    complement?: string;
    neighborhood: string;
    city: string;
    state: string;
    country?: string;
  };
}

export type FoxbitKycLevel =
  | 'UNVERIFIED'
  | 'PENDING'
  | 'VERIFIED_SIMPLE_ACCOUNT'
  | 'VERIFIED_FULL_ACCOUNT'
  | 'REJECTED'
  | string;

export interface FoxbitSubMember {
  sn: string;
  externalId: string;
  email: string;
  status: string;
  kycLevel: FoxbitKycLevel;
  raw?: unknown;
}

export interface FoxbitVerificationUrlResult {
  url: string;
  expiresAt?: string | null;
  raw?: unknown;
}

export interface FoxbitDepositRequestInput {
  subMemberSn: string;
  /** Monto decimal en BRL, ej. "100.00". */
  amountBrl: string;
  idempotencyKey: string;
}

export type FoxbitDepositRequestStatus =
  | 'ACTIVE'
  | 'COMPLETED'
  | 'EXPIRED'
  | 'RETURNED'
  | 'REJECTED'
  | string;

export interface FoxbitDepositRequest {
  id: string;
  status: FoxbitDepositRequestStatus;
  amount: string;
  qrCode: string | null;
  copyPaste: string | null;
  expiresAt: string | null;
  depositSn?: string | null;
  endToEndId?: string | null;
  rejectionReason?: string | null;
  raw?: unknown;
}

export interface FoxbitInternalTransferResult {
  transferId: string;
  status: string;
  raw?: unknown;
}

export interface FoxbitGateway {
  readonly isMock: boolean;
  readonly environment: 'sandbox' | 'production' | 'mock';
  createSubMember(input: FoxbitCreateSubMemberInput): Promise<FoxbitSubMember>;
  updateSubMember(subMemberSn: string, patch: { isPep?: boolean; isUsPerson?: boolean; usPersonNumber?: string | null }): Promise<FoxbitSubMember>;
  submitKycMetadata?(subMemberSn: string, metadata: Record<string, unknown>): Promise<{ synced: boolean }>;
  getSubMember(subMemberSn: string): Promise<FoxbitSubMember | null>;
  getSubMemberByExternalId(externalId: string): Promise<FoxbitSubMember | null>;
  getVerificationUrl(subMemberSn: string): Promise<FoxbitVerificationUrlResult>;
  createPixDepositRequest(input: FoxbitDepositRequestInput): Promise<FoxbitDepositRequest>;
  getPixDepositRequest(subMemberSn: string, requestId: string): Promise<FoxbitDepositRequest | null>;
  internalCashOutToRoot(input: {
    subMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult>;
  internalTransferBetweenSubMembers(input: {
    originSubMemberSn: string;
    targetSubMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult>;
  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean;
  healthCheck?(): Promise<void>;
}
