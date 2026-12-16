import { randomUUID } from 'node:crypto';
import type { Clock } from '../../lib/clock.js';
import { verifyFoxbitWebhookSignature } from './live.js';
import type {
  FoxbitCreateSubMemberInput,
  FoxbitDepositRequest,
  FoxbitDepositRequestInput,
  FoxbitGateway,
  FoxbitInternalTransferResult,
  FoxbitKycLevel,
  FoxbitSubMember,
  FoxbitVerificationUrlResult,
} from './types.js';

/**
 * Adaptador determinístico de Foxbit Partners v3 para pruebas automatizadas y desarrollo local
 * (cuando aún no hay credenciales de Foxbit Sandbox configuradas).
 */
export class MockFoxbitGateway implements FoxbitGateway {
  readonly isMock = true;
  readonly environment = 'mock' as const;
  private readonly subMembers = new Map<string, FoxbitSubMember>();
  private readonly byExternalId = new Map<string, string>();
  private readonly depositRequests = new Map<string, FoxbitDepositRequest>();
  private readonly idempotentDeposits = new Map<string, string>();

  constructor(
    private readonly clock: Clock,
    private readonly webhookSecret = 'foxbit-mock-webhook-secret',
  ) {}

  verifyWebhookSignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
    return verifyFoxbitWebhookSignature(rawBody, signatureHeader, this.webhookSecret);
  }

  async createSubMember(input: FoxbitCreateSubMemberInput): Promise<FoxbitSubMember> {
    const existingSn = this.byExternalId.get(input.externalId);
    if (existingSn) {
      const existing = this.subMembers.get(existingSn);
      if (existing) return { ...existing };
    }
    const sn = `FBM${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
    const member: FoxbitSubMember = {
      sn,
      externalId: input.externalId,
      email: input.email,
      status: 'ACTIVE',
      kycLevel: 'PENDING',
    };
    this.subMembers.set(sn, member);
    this.byExternalId.set(input.externalId, sn);
    return { ...member };
  }

  async updateSubMember(
    subMemberSn: string,
    _patch: { isPep?: boolean; isUsPerson?: boolean; usPersonNumber?: string | null },
  ): Promise<FoxbitSubMember> {
    const existing = this.subMembers.get(subMemberSn);
    if (!existing) {
      return { sn: subMemberSn, externalId: '', email: '', status: 'ACTIVE', kycLevel: 'PENDING' };
    }
    return { ...existing };
  }

  async submitKycMetadata(_subMemberSn: string, _metadata: Record<string, unknown>): Promise<{ synced: boolean }> {
    return { synced: true };
  }

  async getSubMember(subMemberSn: string): Promise<FoxbitSubMember | null> {
    const m = this.subMembers.get(subMemberSn);
    return m ? { ...m } : null;
  }

  async getSubMemberByExternalId(externalId: string): Promise<FoxbitSubMember | null> {
    const sn = this.byExternalId.get(externalId);
    return sn ? this.getSubMember(sn) : null;
  }

  async getVerificationUrl(subMemberSn: string): Promise<FoxbitVerificationUrlResult> {
    const expiresAt = new Date(this.clock.now().getTime() + 60 * 60 * 1000).toISOString();
    return {
      url: `https://kyc.sandbox.foxbit.com.br/verify/${encodeURIComponent(subMemberSn)}`,
      expiresAt,
    };
  }

  async createPixDepositRequest(input: FoxbitDepositRequestInput): Promise<FoxbitDepositRequest> {
    const cachedId = this.idempotentDeposits.get(input.idempotencyKey);
    if (cachedId) {
      const cached = this.depositRequests.get(cachedId);
      if (cached) return { ...cached };
    }
    const id = `fbdr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const expiresAt = new Date(this.clock.now().getTime() + 60 * 60 * 1000).toISOString();
    const copyPaste = `00020126580014BR.GOV.BCB.PIX0136foxbit-sandbox-${id}52040000530398654${input.amountBrl}5802BR5914FOXBIT SANDBOX6009SAO PAULO62070503***6304ABCD`;
    const req: FoxbitDepositRequest = {
      id,
      status: 'ACTIVE',
      amount: input.amountBrl,
      qrCode: copyPaste,
      copyPaste,
      expiresAt,
    };
    this.depositRequests.set(id, req);
    this.idempotentDeposits.set(input.idempotencyKey, id);
    return { ...req };
  }

  async getPixDepositRequest(_subMemberSn: string, requestId: string): Promise<FoxbitDepositRequest | null> {
    const req = this.depositRequests.get(requestId);
    return req ? { ...req } : null;
  }

  /** Toggle para tests: simula un fallo temporal en el barrido interno (sub-cuenta → empresa). */
  failNextInternalTransfer = false;

  async internalCashOutToRoot(input: {
    subMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult> {
    if (this.failNextInternalTransfer) {
      this.failNextInternalTransfer = false;
      throw new Error('Foxbit internal_cash_out temporary failure');
    }
    return {
      transferId: `fbtr_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      status: 'COMPLETED',
      raw: input,
    };
  }

  async internalTransferBetweenSubMembers(input: {
    originSubMemberSn: string;
    targetSubMemberSn: string;
    currencySymbol: string;
    amount: string;
  }): Promise<FoxbitInternalTransferResult> {
    if (this.failNextInternalTransfer) {
      this.failNextInternalTransfer = false;
      throw new Error('Foxbit internal_transfers temporary failure');
    }
    return {
      transferId: `fbtr_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      status: 'COMPLETED',
      raw: input,
    };
  }

  /** Helper para tests: simula la aprobación/rechazo de KYC por el equipo de Foxbit en Sandbox. */
  setSubMemberKycLevel(subMemberSn: string, kycLevel: FoxbitKycLevel): void {
    const m = this.subMembers.get(subMemberSn);
    if (m) m.kycLevel = kycLevel;
  }

  /** Helper para tests: marca un deposit_request como pagado (COMPLETED). */
  simulateDepositPaid(requestId: string, depositSn = `FBD_${randomUUID().slice(0, 8)}`, endToEndId = `E12345678${Date.now()}`): void {
    const req = this.depositRequests.get(requestId);
    if (req) {
      req.status = 'COMPLETED';
      req.depositSn = depositSn;
      req.endToEndId = endToEndId;
    }
  }

  async healthCheck(): Promise<void> {
    // ok
  }
}
