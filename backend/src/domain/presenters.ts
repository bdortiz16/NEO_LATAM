import { rateToNumber, toSafeNumber } from '../lib/money.js';
import type { LimitsSnapshot } from '../services/limits.js';
import type { WalletBalance } from '../services/ledger.js';
import type { AmlCheck, Beneficiary, BrebKey, BrebResolution, Card, Device, KycApplicant, Quote, Transaction, User } from './types.js';
import { maskDocument, maskHolderName } from '../services/beneficiaries.js';

/** Serialización a los JSON del contrato (camelCase, ISO-8601, enteros en unidades menores). */

const iso = (d: Date) => d.toISOString();
const n = toSafeNumber;

export const presentUser = (u: User, kyc?: KycApplicant | null) => ({
  id: u.id,
  firstName: u.firstName,
  lastName: u.lastName,
  email: u.email,
  phone: u.phone,
  phoneVerified: Boolean(u.phoneVerifiedAt ?? true),
  emailVerified: Boolean(u.emailVerifiedAt),
  country: u.country,
  accountType: u.accountType ?? (u.collector ? 'collector' : u.business ? 'business' : 'person'),
  kycStatus: u.kycStatus,
  tier: u.tier,
  /** Nombre verificado con el documento (KYC aprobado en Sumsub/Foxbit): la app no permite editarlo. */
  identityLocked: u.kycStatus === 'approved',
  documentType: kyc?.documentType ?? null,
  documentNumberMasked: kyc?.documentNumber ? `•••• ${kyc.documentNumber.slice(-4)}` : null,
  createdAt: iso(u.createdAt),
});

export const presentSession = (s: { accessToken: string; refreshToken: string; expiresIn: number; deviceId: string; user: User }) => ({
  accessToken: s.accessToken,
  refreshToken: s.refreshToken,
  expiresIn: s.expiresIn,
  deviceId: s.deviceId,
  user: presentUser(s.user),
});

export const presentDevice = (d: Device, currentDeviceId: string, cooldownEndsAt?: Date | null) => ({
  id: d.id,
  name: d.name,
  createdAt: iso(d.createdAt),
  lastUsedAt: d.lastUsedAt ? iso(d.lastUsedAt) : null,
  current: d.id === currentDeviceId,
  cooldownEndsAt: cooldownEndsAt ? iso(cooldownEndsAt) : null,
});

export const presentWallet = (w: WalletBalance) => ({
  currency: w.currency,
  balanceMinor: n(w.balanceMinor),
  availableMinor: n(w.availableMinor),
  heldMinor: n(w.heldMinor),
});

export const presentBrebKey = (k: BrebKey) => ({
  id: k.id,
  type: k.type ?? 'alias',
  alias: k.alias,
  status: k.status,
  holderName: k.holderName,
  provider: k.provider ?? 'coinsenda',
  qrPayload: k.qrPayload ?? null,
  createdAt: iso(k.createdAt),
});

/** Textos guardados antes del cambio de marca (CuyPay → Neo) se muestran con la marca actual. */
const rebrand = (text: string): string => text.replace(/CuyPay/g, 'Neo').replace(/CUYPAY/g, 'NEO');

export const presentCard = (c: Card, pocketBalanceMinor = 0n) => ({
  id: c.id,
  cardType: c.cardType,
  status: c.status,
  label: rebrand(c.label),
  holderName: c.holderName ?? null,
  lastFour: c.lastFour,
  brand: c.brand,
  currency: c.currency,
  balanceMinor: c.status === 'canceled' ? 0 : n(pocketBalanceMinor),
  availableMinor: c.status === 'canceled' ? 0 : n(pocketBalanceMinor),
  kind: c.kind ?? 'fixed',
  purpose: c.purpose ?? 'personal',
  expiresAt: c.expiresAt ? iso(c.expiresAt) : null,
  canceledReason: c.canceledReason ?? null,
  createdAt: iso(c.createdAt),
  updatedAt: iso(c.updatedAt),
});

export const presentResolution = (r: BrebResolution) => {
  const isMerchant = Boolean(r.isMerchant || r.documentType.toUpperCase() === 'NIT');
  const fullName = `${r.holderFirstName} ${r.holderLastName}`.trim() || (r.merchantName ?? '');
  return {
    resolutionId: r.id,
    alias: r.alias,
    holderName: maskHolderName(r.holderFirstName, r.holderLastName, isMerchant) || fullName.toUpperCase(),
    holderNameFull: fullName,
    documentType: r.documentType,
    documentMasked: maskDocument(r.documentNumber || r.alias),
    bankName: r.bankName,
    isMerchant,
    merchantName: r.merchantName ?? null,
    suggestedAmountMinor: r.suggestedAmountMinor ?? null,
    suggestedReference: r.suggestedReference ?? null,
    expiresAt: iso(r.expiresAt),
  };
};

export const presentBeneficiary = (b: Beneficiary, aml: AmlCheck | null) => ({
  id: b.id,
  alias: b.alias,
  holderName: b.holderName,
  nickname: b.nickname,
  bankName: b.bankName,
  status: b.status,
  aml: aml
    ? { provider: aml.provider, result: aml.result, referenceId: aml.referenceId, checkedAt: iso(aml.checkedAt) }
    : null,
  createdAt: iso(b.createdAt),
});

export const presentTransaction = (t: Transaction) => ({
  id: t.id,
  type: t.type,
  direction: t.direction,
  currency: t.currency,
  amountMinor: n(t.amountMinor),
  feeMinor: n(t.feeMinor),
  status: t.status,
  title: rebrand(t.title),
  subtitle: rebrand(t.subtitle),
  description: t.description ?? null,
  failureReason: t.failureReason ?? null,
  providerRef: t.providerRef ?? null,
  payerName: t.payerName ?? null,
  payerDocument: t.payerDocument ?? null,
  payerBankIspb: t.payerBankIspb ?? null,
  endToEndId: t.endToEndId ?? null,
  ...(t.conversion
    ? {
        conversion: {
          fromCurrency: t.conversion.fromCurrency,
          fromAmountMinor: n(t.conversion.fromAmountMinor),
          toCurrency: t.conversion.toCurrency,
          toAmountMinor: n(t.conversion.toAmountMinor),
          rate: rateToNumber(t.conversion.rateScaled),
        },
      }
    : {}),
  createdAt: iso(t.createdAt),
});
export type TransactionJson = ReturnType<typeof presentTransaction>;

export const presentQuote = (q: Quote) => ({
  quoteId: q.id,
  fromCurrency: q.fromCurrency,
  toCurrency: q.toCurrency,
  fromAmountMinor: n(q.fromAmountMinor),
  feeMinor: n(q.feeMinor),
  toAmountMinor: n(q.toAmountMinor),
  rate: rateToNumber(q.rateScaled),
  expiresAt: iso(q.expiresAt),
});

export const presentLimits = (s: LimitsSnapshot) => ({
  tier: s.tier,
  currency: s.currency,
  items: s.items.map((i) => ({ operation: i.operation, period: i.period, limitMinor: n(i.limitMinor), usedMinor: n(i.usedMinor) })),
});
