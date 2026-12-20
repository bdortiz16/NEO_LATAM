import type {
  AmlCheck,
  Beneficiary,
  BrebKey,
  BrebResolution,
  Card,
  Challenge,
  Currency,
  Device,
  IdempotencyRecord,
  KycApplicant,
  LedgerAccount,
  LedgerAccountKind,
  LedgerEntry,
  LimitOperation,
  LimitUsage,
  Loan,
  LoanConfig,
  Otp,
  PixKey,
  PixOrder,
  CulqiOrder,
  ProcessedDeposit,
  PromissoryNote,
  Quote,
  RefreshToken,
  SavingsBlock,
  SavingsConfig,
  Transaction,
  User,
  BusinessDevice,
  BusinessInvite,
  BusinessApiAgreement,
  BusinessApiClient,
  BusinessApiAuditLog,
  SecurityTicket,
} from '../domain/types.js';
import type {
  AdminSession,
  AdminUser,
  AuditEntry,
  ComplianceAlert,
  CustomerControl,
  CustomerNote,
  ReconciliationRun,
  SettingRecord,
} from '../domain/admin.js';

/**
 * Puertos de persistencia. Fase 1: implementación en memoria (memory.ts).
 * Producción: PostgreSQL según db/schema.sql (mismas operaciones; `transaction`
 * debe abrir una transacción SERIALIZABLE / SELECT ... FOR UPDATE por usuario).
 */

export interface UserRepo {
  create(u: User): Promise<void>;
  update(u: User): Promise<void>;
  byId(id: string): Promise<User | null>;
  byPhone(phone: string): Promise<User | null>;
  byEmail(email: string): Promise<User | null>;
  /** Todos los usuarios (portal admin). En PostgreSQL: consultas paginadas con índices. */
  listAll(): Promise<User[]>;
}

export interface DeviceRepo {
  create(d: Device): Promise<void>;
  update(d: Device): Promise<void>;
  byId(id: string): Promise<Device | null>;
  listByUser(userId: string): Promise<Device[]>;
  /** Limpia este token push de cualquier otro dispositivo (evita duplicados o fugas entre cuentas en el mismo iPhone). */
  clearPushTokenExcept?(pushToken: string, keepDeviceId: string): Promise<number>;
}

export interface OtpRepo {
  create(o: Otp): Promise<void>;
  update(o: Otp): Promise<void>;
  byId(id: string): Promise<Otp | null>;
}

export interface ChallengeRepo {
  create(c: Challenge): Promise<void>;
  /** Consume atómicamente: devuelve el challenge si no estaba consumido. */
  consume(id: string, at: Date): Promise<Challenge | null>;
}

export interface RefreshTokenRepo {
  create(t: RefreshToken): Promise<void>;
  byHash(hash: string): Promise<RefreshToken | null>;
  /** Marca como usado de forma atómica; false si ya estaba usado. */
  markUsed(id: string, at: Date): Promise<boolean>;
  revokeFamily(familyId: string, at: Date): Promise<void>;
  revokeByDevice(deviceId: string, at: Date): Promise<void>;
  revokeByUser(userId: string, at: Date): Promise<void>;
}

export interface NonceRepo {
  /** Registra el nonce; false si ya existía (replay). */
  register(deviceId: string, nonce: string, expiresAt: Date, now: Date): Promise<boolean>;
}

export interface KycRepo {
  upsert(k: KycApplicant): Promise<void>;
  byUser(userId: string): Promise<KycApplicant | null>;
  byApplicantId(applicantId: string): Promise<KycApplicant | null>;
}

export interface BrebKeyRepo {
  create(k: BrebKey): Promise<void>;
  update(k: BrebKey): Promise<void>;
  delete(id: string): Promise<void>;
  byUser(userId: string): Promise<BrebKey | null>;
  listByUser(userId: string): Promise<BrebKey[]>;
  listActive(): Promise<BrebKey[]>;
  listPending?(): Promise<BrebKey[]>;
  byProviderKeyId(providerKeyId: string): Promise<BrebKey | null>;
  byAlias(alias: string): Promise<BrebKey | null>;
  byId(id: string): Promise<BrebKey | null>;
}

export interface PixKeyRepo {
  create(k: PixKey): Promise<void>;
  update(k: PixKey): Promise<void>;
  byId(id: string): Promise<PixKey | null>;
  /** Registro más reciente del usuario (por requestedAt DESC, id DESC). */
  latestByUser(userId: string): Promise<PixKey | null>;
  /** Todas las llaves (portal admin), requestedAt DESC. */
  listAll(): Promise<PixKey[]>;
}

export interface CardRepo {
  create(c: Card): Promise<void>;
  update(c: Card): Promise<void>;
  byId(id: string): Promise<Card | null>;
  listByUser(userId: string): Promise<Card[]>;
  byProviderCardId(providerCardId: string): Promise<Card | null>;
  /** Todas las tarjetas (barrido de vencimiento de temporales y portal admin). */
  listAll(): Promise<Card[]>;
}

export interface ResolutionRepo {
  create(r: BrebResolution): Promise<void>;
  byId(id: string): Promise<BrebResolution | null>;
}

export interface BeneficiaryRepo {
  create(b: Beneficiary): Promise<void>;
  update(b: Beneficiary): Promise<void>;
  byId(id: string): Promise<Beneficiary | null>;
  listByUser(userId: string): Promise<Beneficiary[]>;
  listAll(): Promise<Beneficiary[]>;
}

export interface AmlRepo {
  create(c: AmlCheck): Promise<void>;
  byId(id: string): Promise<AmlCheck | null>;
}

export interface LedgerRepo {
  getOrCreateAccount(kind: LedgerAccountKind, userId: string | null, currency: Currency, now: Date): Promise<LedgerAccount>;
  insertEntries(entries: LedgerEntry[]): Promise<void>;
  balance(accountId: string): Promise<bigint>;
  allEntries(): Promise<LedgerEntry[]>;
  entriesByTransaction(transactionId: string): Promise<LedgerEntry[]>;
  accounts(): Promise<LedgerAccount[]>;
}

export interface TransactionRepo {
  create(t: Transaction): Promise<void>;
  update(t: Transaction): Promise<void>;
  byId(id: string): Promise<Transaction | null>;
  /** Orden: createdAt DESC, id DESC. `after` = cursor (createdAt, id) exclusivo. */
  listByUser(
    userId: string,
    opts: { currency?: Currency; limit: number; after?: { createdAt: Date; id: string } },
  ): Promise<Transaction[]>;
  listPendingTransfers(): Promise<Transaction[]>;
  /** Todas las transacciones, createdAt DESC, id DESC (portal admin). */
  listAll(): Promise<Transaction[]>;
}

export interface QuoteRepo {
  create(q: Quote): Promise<void>;
  update(q: Quote): Promise<void>;
  byId(id: string): Promise<Quote | null>;
}

export interface IdempotencyRepo {
  get(userId: string, scope: string, key: string): Promise<IdempotencyRecord | null>;
  /** Inserta si no existe; false si ya existía. */
  tryInsert(r: IdempotencyRecord): Promise<boolean>;
  complete(userId: string, scope: string, key: string, status: number, body: unknown): Promise<void>;
  remove(userId: string, scope: string, key: string): Promise<void>;
}

export interface LimitUsageRepo {
  add(u: LimitUsage): Promise<void>;
  voidByTransaction(transactionId: string, at: Date): Promise<void>;
  sum(userId: string, operation: LimitOperation, from: Date, to: Date): Promise<bigint>;
}

export interface ProcessedDepositRepo {
  /** Inserta si no existe; false si el depósito ya fue procesado (dedupe). */
  tryInsert(d: ProcessedDeposit): Promise<boolean>;
  get(providerDepositId: string): Promise<ProcessedDeposit | null>;
}

// ───────────────────────── Portal admin ─────────────────────────

export interface AdminUserRepo {
  create(a: AdminUser): Promise<void>;
  update(a: AdminUser): Promise<void>;
  byId(id: string): Promise<AdminUser | null>;
  byEmail(email: string): Promise<AdminUser | null>;
  list(): Promise<AdminUser[]>;
}

export interface AdminSessionRepo {
  create(s: AdminSession): Promise<void>;
  byId(id: string): Promise<AdminSession | null>;
  revoke(id: string, at: Date): Promise<void>;
  revokeByAdmin(adminId: string, at: Date): Promise<void>;
}

/** Append-only: no hay update ni delete (en PostgreSQL: REVOKE UPDATE, DELETE). */
export interface AuditRepo {
  append(e: AuditEntry): Promise<void>;
  /** Orden: at DESC, id DESC. */
  list(): Promise<AuditEntry[]>;
}

export interface AlertRepo {
  create(a: ComplianceAlert): Promise<void>;
  update(a: ComplianceAlert): Promise<void>;
  byId(id: string): Promise<ComplianceAlert | null>;
  list(): Promise<ComplianceAlert[]>;
}

export interface NoteRepo {
  create(n: CustomerNote): Promise<void>;
  listByUser(userId: string): Promise<CustomerNote[]>;
}

export interface CustomerControlRepo {
  get(userId: string): Promise<CustomerControl | null>;
  upsert(c: CustomerControl): Promise<void>;
}

export interface ReconciliationRepo {
  create(r: ReconciliationRun): Promise<void>;
  update(r: ReconciliationRun): Promise<void>;
  latest(): Promise<ReconciliationRun | null>;
}

export interface SettingsRepo {
  get<T>(key: string): Promise<SettingRecord<T> | null>;
  set<T>(rec: SettingRecord<T>): Promise<void>;
}

export interface SavingsBlockRepo {
  create(b: SavingsBlock): Promise<void>;
  update(b: SavingsBlock): Promise<void>;
  byId(id: string): Promise<SavingsBlock | null>;
  listByUser(userId: string): Promise<SavingsBlock[]>;
  listAll(): Promise<SavingsBlock[]>;
  findMaturing(withinMs: number, now: Date): Promise<SavingsBlock[]>;
}

export interface SavingsConfigRepo {
  get(): Promise<SavingsConfig>;
  set(cfg: SavingsConfig): Promise<void>;
}

export interface LoanRepo {
  create(l: Loan): Promise<void>;
  update(l: Loan): Promise<void>;
  byId(id: string): Promise<Loan | null>;
  listByUser(userId: string): Promise<Loan[]>;
  listAll(): Promise<Loan[]>;
}

export interface LoanConfigRepo {
  get(): Promise<LoanConfig>;
  set(cfg: LoanConfig): Promise<void>;
}

export interface PromissoryNoteRepo {
  create(p: PromissoryNote): Promise<void>;
  update(p: PromissoryNote): Promise<void>;
  byId(id: string): Promise<PromissoryNote | null>;
  byLoanId(loanId: string): Promise<PromissoryNote | null>;
  listByUser(userId: string): Promise<PromissoryNote[]>;
  listAll(): Promise<PromissoryNote[]>;
  nextSequence(): Promise<number>;
}

export interface SecurityTicketRepo {
  create(t: SecurityTicket): Promise<void>;
  update(t: SecurityTicket): Promise<void>;
  byId(id: string): Promise<SecurityTicket | null>;
}

export interface BusinessInviteRepo {
  create(i: BusinessInvite): Promise<void>;
  update(i: BusinessInvite): Promise<void>;
  byId(id: string): Promise<BusinessInvite | null>;
  byTokenHash(tokenHash: string): Promise<BusinessInvite | null>;
  listAll(): Promise<BusinessInvite[]>;
}

export interface BusinessDeviceRepo {
  create(d: BusinessDevice): Promise<void>;
  update(d: BusinessDevice): Promise<void>;
  delete(id: string): Promise<void>;
  byId(id: string): Promise<BusinessDevice | null>;
  bySerial(serialNumber: string): Promise<BusinessDevice | null>;
  listByUser(userId: string): Promise<BusinessDevice[]>;
  listAll(): Promise<BusinessDevice[]>;
}

export interface PixOrderRepo {
  create(o: PixOrder): Promise<void>;
  update(o: PixOrder): Promise<void>;
  byId(id: string): Promise<PixOrder | null>;
  byProviderOrderId(providerOrderId: string): Promise<PixOrder | null>;
  byIdempotencyKey(idempotencyKey: string): Promise<PixOrder | null>;
  listByUser(userId: string): Promise<PixOrder[]>;
  listAll(): Promise<PixOrder[]>;
}

export interface CulqiOrderRepo {
  create(o: CulqiOrder): Promise<void>;
  update(o: CulqiOrder): Promise<void>;
  byId(id: string): Promise<CulqiOrder | null>;
  byProviderOrderId(providerOrderId: string): Promise<CulqiOrder | null>;
  byIdempotencyKey(idempotencyKey: string): Promise<CulqiOrder | null>;
  listByUser(userId: string): Promise<CulqiOrder[]>;
  listAll(): Promise<CulqiOrder[]>;
}

export interface CollectorStateSnapshot {
  collections: unknown[];
  dispersions: unknown[];
  processedWebhookEvents: string[];
}

export interface CollectorStateRepo {
  load(): Promise<CollectorStateSnapshot | null>;
  loadSync?(): CollectorStateSnapshot | null;
  save(snapshot: CollectorStateSnapshot): Promise<void>;
}

export interface BusinessApiAgreementRepo {
  create(a: BusinessApiAgreement): Promise<void>;
  byId(id: string): Promise<BusinessApiAgreement | null>;
  latestByUser(userId: string): Promise<BusinessApiAgreement | null>;
  listByUser(userId: string): Promise<BusinessApiAgreement[]>;
  nextSequence(): Promise<number>;
}

export interface BusinessApiClientRepo {
  create(c: BusinessApiClient): Promise<void>;
  update(c: BusinessApiClient): Promise<void>;
  byId(id: string): Promise<BusinessApiClient | null>;
  byClientId(clientId: string): Promise<BusinessApiClient | null>;
  listByUser(userId: string): Promise<BusinessApiClient[]>;
  listAll(): Promise<BusinessApiClient[]>;
}

export interface BusinessApiLogRepo {
  append(entry: BusinessApiAuditLog): Promise<void>;
  listByUser(userId: string, limit?: number): Promise<BusinessApiAuditLog[]>;
}

export interface Repositories {
  users: UserRepo;
  devices: DeviceRepo;
  otps: OtpRepo;
  challenges: ChallengeRepo;
  refreshTokens: RefreshTokenRepo;
  nonces: NonceRepo;
  kyc: KycRepo;
  brebKeys: BrebKeyRepo;
  pixKeys: PixKeyRepo;
  pixOrders: PixOrderRepo;
  culqiOrders: CulqiOrderRepo;
  cards: CardRepo;
  resolutions: ResolutionRepo;
  beneficiaries: BeneficiaryRepo;
  aml: AmlRepo;
  ledger: LedgerRepo;
  transactions: TransactionRepo;
  quotes: QuoteRepo;
  idempotency: IdempotencyRepo;
  limitUsage: LimitUsageRepo;
  processedDeposits: ProcessedDepositRepo;
  adminUsers: AdminUserRepo;
  adminSessions: AdminSessionRepo;
  audit: AuditRepo;
  alerts: AlertRepo;
  notes: NoteRepo;
  customerControls: CustomerControlRepo;
  reconciliations: ReconciliationRepo;
  settings: SettingsRepo;
  savingsBlocks: SavingsBlockRepo;
  savingsConfig: SavingsConfigRepo;
  loans: LoanRepo;
  loanConfig: LoanConfigRepo;
  promissoryNotes: PromissoryNoteRepo;
  securityTickets: SecurityTicketRepo;
  businessInvites: BusinessInviteRepo;
  businessDevices: BusinessDeviceRepo;
  businessApiAgreements: BusinessApiAgreementRepo;
  businessApiClients: BusinessApiClientRepo;
  businessApiLogs: BusinessApiLogRepo;
  collectorState?: CollectorStateRepo;
}



