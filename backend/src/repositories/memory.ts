import { chmodSync, copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { newId } from '../lib/clock.js';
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
  BusinessDevice,
  BusinessInvite,
  BusinessApiAgreement,
  BusinessApiClient,
  BusinessApiAuditLog,
  SecurityTicket,
  Transaction,
  User,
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
import type { CollectorStateSnapshot, Repositories } from './types.js';

/**
 * Implementación en memoria (fase 1 / dev / tests). Persiste en STORE_PATH cuando está activo.
 * Se devuelven copias superficiales/profundas para que los servicios no muten el estado
 * sin pasar por `update`.
 */
const clone = <T extends object>(v: T): T => ({ ...v });

export function createMemoryRepositories(): Repositories {
  const users = new Map<string, User>();
  const devices = new Map<string, Device>();
  const otps = new Map<string, Otp>();
  const challenges = new Map<string, Challenge>();
  const refresh = new Map<string, RefreshToken>();
  const nonces = new Map<string, Date>();
  const kyc = new Map<string, KycApplicant>();
  const brebKeys = new Map<string, BrebKey>();
  const cards = new Map<string, Card>();
  const resolutions = new Map<string, BrebResolution>();
  const beneficiaries = new Map<string, Beneficiary>();
  const aml = new Map<string, AmlCheck>();
  const ledgerAccounts = new Map<string, LedgerAccount>();
  const ledgerEntries: LedgerEntry[] = [];
  const balances = new Map<string, bigint>();
  const txns = new Map<string, Transaction>();
  const quotes = new Map<string, Quote>();
  const idem = new Map<string, IdempotencyRecord>();
  const usage: LimitUsage[] = [];
  const processed = new Map<string, ProcessedDeposit>();
  const adminUsers = new Map<string, AdminUser>();
  const adminSessions = new Map<string, AdminSession>();
  const audit: AuditEntry[] = [];
  const alerts = new Map<string, ComplianceAlert>();
  const notes: CustomerNote[] = [];
  const controls = new Map<string, CustomerControl>();
  const recons: ReconciliationRun[] = [];
  const settings = new Map<string, SettingRecord>();
  const savingsBlocks = new Map<string, SavingsBlock>();
  const pixKeys = new Map<string, PixKey>();
  const pixOrders = new Map<string, PixOrder>();
  const culqiOrders = new Map<string, CulqiOrder>();
  const securityTickets = new Map<string, SecurityTicket>();
  const businessInvites = new Map<string, BusinessInvite>();
  const businessDevices = new Map<string, BusinessDevice>();
  const businessApiAgreements = new Map<string, BusinessApiAgreement>();
  const businessApiClients = new Map<string, BusinessApiClient>();
  const businessApiLogs: BusinessApiAuditLog[] = [];
  let apiAgreementSeq = 100;
  let collectorState: CollectorStateSnapshot | null = null;
  let savingsConfig: SavingsConfig = {
    rates: [
      { termDays: 30, ratePercent: 3.0, enabled: true },
      { termDays: 60, ratePercent: 4.5, enabled: true },
      { termDays: 90, ratePercent: 6.0, enabled: true },
      { termDays: 180, ratePercent: 8.5, enabled: true },
      { termDays: 360, ratePercent: 11.5, enabled: true },
    ],
    minAmountMinor: 50_000_00n, // $50,000 COP
    maxAmountMinor: 50_000_000_00n, // $50,000,000 COP
    contractTerms: `# Contrato Virtual de Bolsillo de Ahorro a Plazo Fijo\n\n**Entidad:** XATECH SERVICES S.A.S. (CuyPay) — NIT 901.799.579\n**Producto:** Bolsillo de Ahorro Programado con Rendimiento Fijo Garantizado (30, 60, 90, 180 o 360 días)\n\n1. **Constitución e Inmovilización:** El Cliente instruye y autoriza expresamente a CuyPay a debitar el capital seleccionado de su billetera COP disponible y trasladarlo al Bolsillo de Recaudo de Ahorros durante el plazo elegido (30, 60, 90, 180 o 360 días calendario).\n2. **Tasa Fija Garantizada:** La tasa de rendimiento Efectivo Anual (% E.A.) pactada al momento de constituir el bolsillo queda congelada e inalterable durante toda la vigencia del plazo.\n3. **Reserva Previa de 72 Horas y Reintegro en Hora Exacta:** Faltando setenta y dos (72) horas para el cumplimiento del plazo, la tesorería de CuyPay bloquea en reserva dedicada el 100% del capital más los intereses causados, acreditándolos de manera automática e inmediata en la billetera principal del Cliente en el día y la hora exacta de vencimiento.\n4. **Sin cobro de 4x1000 ni cuotas ocultas:** La constitución y la liquidación del Bolsillo de Ahorro dentro de CuyPay no causan comisiones administrativas.`,
    updatedAt: new Date(),
    updatedBy: 'system',
  };
  const loans = new Map<string, Loan>();
  const promissoryNotes = new Map<string, PromissoryNote>();
  let promissorySeq = 100;
  let loanConfig: LoanConfig = {
    enabled: true,
    rates: [
      { termDays: 30, rateEaPercent: 18.5, enabled: true },
      { termDays: 60, rateEaPercent: 19.5, enabled: true },
      { termDays: 90, rateEaPercent: 20.5, enabled: true },
      { termDays: 180, rateEaPercent: 22.0, enabled: true },
      { termDays: 360, rateEaPercent: 23.5, enabled: true },
    ],
    usuryCeilingEaPercent: 25.5,
    moratoryRateEaPercent: 25.5,
    minAmountMinor: 100_000_00n, // $100,000 COP
    maxAmountMinor: 20_000_000_00n, // $20,000,000 COP
    creditorLegalName: 'XATECH SERVICES S.A.S.',
    creditorNit: '901.799.579',
    creditorDomicile: 'Bogotá D.C., República de Colombia',
    updatedAt: new Date(),
    updatedBy: 'system',
  };

  const byCreatedDesc = <T extends { createdAt: Date; id: string }>(a: T, b: T) =>
    b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  const byRequestedDesc = <T extends { requestedAt: Date; id: string }>(a: T, b: T) =>
    b.requestedAt.getTime() - a.requestedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
  // Copia profunda simple para objetos con arrays / JSON anidado (Date se preserva con structuredClone).
  const deep = <T,>(v: T): T => structuredClone(v);

  const find = <T>(m: Map<string, T>, pred: (v: T) => boolean): T | null => {
    for (const v of m.values()) if (pred(v)) return v;
    return null;
  };
  const opt = <T extends object>(v: T | null | undefined): T | null => (v ? clone(v) : null);

  const STORE_PATH = process.env.STORE_PATH || (process.env.NODE_ENV === 'test' ? null : '/tmp/cuypay_store.json');

  const save = () => {
    if (!STORE_PATH) return;
    try {
      const data = {
        users: Array.from(users.entries()),
        devices: Array.from(devices.entries()),
        otps: Array.from(otps.entries()),
        kyc: Array.from(kyc.entries()),
        brebKeys: Array.from(brebKeys.entries()),
        cards: Array.from(cards.entries()),
        beneficiaries: Array.from(beneficiaries.entries()),
        ledgerAccounts: Array.from(ledgerAccounts.entries()),
        ledgerEntries: ledgerEntries.map(clone),
        balances: Array.from(balances.entries()).map(([k, v]) => [k, v.toString() + 'n']),
        txns: Array.from(txns.entries()),
        processedDeposits: Array.from(processed.entries()),
        adminUsers: Array.from(adminUsers.entries()),
        refreshTokens: Array.from(refresh.entries()),
        audit: audit.slice(-1000),
        alerts: Array.from(alerts.entries()),
        notes: notes.map(clone),
        customerControls: Array.from(controls.entries()),
        limitUsage: usage.map(clone),
        settings: Array.from(settings.entries()),
        savingsBlocks: Array.from(savingsBlocks.entries()),
        pixKeys: Array.from(pixKeys.entries()),
        savingsConfig,
        loans: Array.from(loans.entries()),
        promissoryNotes: Array.from(promissoryNotes.entries()),
        promissorySeq,
        loanConfig,
        securityTickets: Array.from(securityTickets.entries()),
        businessInvites: Array.from(businessInvites.entries()),
        businessDevices: Array.from(businessDevices.entries()),
        businessApiAgreements: Array.from(businessApiAgreements.entries()),
        businessApiClients: Array.from(businessApiClients.entries()),
        businessApiLogs: businessApiLogs.slice(-2000),
        apiAgreementSeq,
        pixOrders: Array.from(pixOrders.entries()),
        culqiOrders: Array.from(culqiOrders.entries()),
        collectorState,
      };
      const payload = JSON.stringify(data, (_key, val) => (typeof val === 'bigint' ? val.toString() + 'n' : val));
      const tmpPath = `${STORE_PATH}.${process.pid}.tmp`;
      writeFileSync(tmpPath, payload, { mode: 0o600 });
      try {
        chmodSync(tmpPath, 0o600);
      } catch {
        // Sistemas de archivos sin POSIX chmod
      }
      // Escritura atómica: un reinicio/crash a mitad de escritura no corrompe el snapshot anterior.
      renameSync(tmpPath, STORE_PATH);
    } catch (err) {
      console.error('Failed to save store to STORE_PATH:', err);
    }
  };

  const load = () => {
    if (!STORE_PATH || !existsSync(STORE_PATH)) return;
    try {
      try {
        chmodSync(STORE_PATH, 0o600);
      } catch {
        // noop
      }
      const text = readFileSync(STORE_PATH, 'utf8');
      const data = JSON.parse(text, (_k, v) => {
        if (typeof v === 'string') {
          if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return new Date(v);
          if (/^-?\d+n$/.test(v)) return BigInt(v.slice(0, -1));
        }
        return v;
      });
      if (data.users) for (const [k, v] of data.users) users.set(k, v);
      if (data.devices) for (const [k, v] of data.devices) devices.set(k, v);
      if (data.otps) for (const [k, v] of data.otps) otps.set(k, v);
      if (data.kyc) for (const [k, v] of data.kyc) kyc.set(k, v);
      if (data.brebKeys) {
        for (const [k, v] of data.brebKeys) {
          if (v && typeof v === 'object') {
            v.alias = typeof v.alias === 'string' ? v.alias : '';
            v.createdAt = v.createdAt instanceof Date ? v.createdAt : new Date(v.createdAt ?? Date.now());
            brebKeys.set(k, v);
          }
        }
      }
      if (data.cards) for (const [k, v] of data.cards) cards.set(k, v);
      if (data.beneficiaries) for (const [k, v] of data.beneficiaries) beneficiaries.set(k, v);
      if (data.ledgerAccounts) for (const [k, v] of data.ledgerAccounts) ledgerAccounts.set(k, v);
      if (data.ledgerEntries) for (const e of data.ledgerEntries) ledgerEntries.push(e);
      if (data.balances) for (const [k, v] of data.balances) balances.set(k, v);
      if (data.txns) for (const [k, v] of data.txns) txns.set(k, v);
      if (data.processedDeposits) for (const [k, v] of data.processedDeposits) processed.set(k, v);
      if (data.adminUsers) for (const [k, v] of data.adminUsers) adminUsers.set(k, v);
      if (data.refreshTokens) for (const [k, v] of data.refreshTokens) refresh.set(k, v);
      if (data.audit) for (const e of data.audit) audit.push(e);
      if (data.alerts) for (const [k, v] of data.alerts) alerts.set(k, v);
      if (data.notes) for (const n of data.notes) notes.push(n);
      if (data.customerControls) for (const [k, v] of data.customerControls) controls.set(k, v);
      if (data.limitUsage) for (const u of data.limitUsage) usage.push(u);
      if (data.settings) for (const [k, v] of data.settings) settings.set(k, v);
      if (data.savingsBlocks) for (const [k, v] of data.savingsBlocks) savingsBlocks.set(k, v);
      if (data.pixKeys) for (const [k, v] of data.pixKeys) pixKeys.set(k, v);
      if (data.savingsConfig) savingsConfig = { ...savingsConfig, ...data.savingsConfig };
      if (data.loans) for (const [k, v] of data.loans) loans.set(k, v);
      if (data.promissoryNotes) for (const [k, v] of data.promissoryNotes) promissoryNotes.set(k, v);
      if (typeof data.promissorySeq === 'number') promissorySeq = data.promissorySeq;
      if (data.loanConfig) loanConfig = { ...loanConfig, ...data.loanConfig };
      if (data.securityTickets) for (const [k, v] of data.securityTickets) securityTickets.set(k, v);
      if (data.businessInvites) for (const [k, v] of data.businessInvites) businessInvites.set(k, v);
      if (data.businessDevices) for (const [k, v] of data.businessDevices) businessDevices.set(k, v);
      if (data.businessApiAgreements) for (const [k, v] of data.businessApiAgreements) businessApiAgreements.set(k, v);
      if (data.businessApiClients) for (const [k, v] of data.businessApiClients) businessApiClients.set(k, v);
      if (data.businessApiLogs) for (const e of data.businessApiLogs) businessApiLogs.push(e);
      if (typeof data.apiAgreementSeq === 'number') apiAgreementSeq = data.apiAgreementSeq;
      if (data.pixOrders) for (const [k, v] of data.pixOrders) pixOrders.set(k, v);
      if (data.culqiOrders) for (const [k, v] of data.culqiOrders) culqiOrders.set(k, v);
      if (data.collectorState && typeof data.collectorState === 'object') {
        collectorState = data.collectorState as CollectorStateSnapshot;
      }
    } catch (err) {
      // No descartar en silencio un snapshot corrupto: respaldarlo antes de que un save() posterior lo pise.
      const backupPath = `${STORE_PATH}.corrupt-${Date.now()}`;
      try {
        copyFileSync(STORE_PATH, backupPath);
        chmodSync(backupPath, 0o600);
        console.error(`CRITICAL: Failed to load ${STORE_PATH}; corrupt snapshot backed up to ${backupPath}:`, err);
      } catch (bakErr) {
        console.error(`CRITICAL: Failed to load ${STORE_PATH} and could not back it up:`, err, bakErr);
      }
    }
  };
  load();

  return {
    users: {
      async create(u) {
        users.set(u.id, clone(u));
        save();
      },
      async update(u) {
        users.set(u.id, clone(u));
        save();
      },
      async byId(id) {
        return opt(users.get(id));
      },
      async byPhone(phone) {
        return opt(find(users, (u) => u.phone === phone));
      },
      async byEmail(email) {
        return opt(find(users, (u) => u.email.toLowerCase() === email.toLowerCase()));
      },
      async listAll() {
        return [...users.values()].sort(byCreatedDesc).map(clone);
      },
    },
    devices: {
      async create(d) {
        devices.set(d.id, clone(d));
        save();
      },
      async update(d) {
        devices.set(d.id, clone(d));
        save();
      },
      async byId(id) {
        return opt(devices.get(id));
      },
      async listByUser(userId) {
        return [...devices.values()].filter((d) => d.userId === userId).map(clone);
      },
      async clearPushTokenExcept(pushToken, keepDeviceId) {
        const target = pushToken.trim().toLowerCase();
        let cleared = 0;
        for (const d of devices.values()) {
          if (d.id !== keepDeviceId && d.pushToken && d.pushToken.trim().toLowerCase() === target) {
            d.pushToken = null;
            d.pushEnvironment = null;
            cleared += 1;
          }
        }
        if (cleared > 0) save();
        return cleared;
      },
    },
    otps: {
      async create(o) {
        otps.set(o.id, clone(o));
        save();
      },
      async update(o) {
        otps.set(o.id, clone(o));
        save();
      },
      async byId(id) {
        return opt(otps.get(id));
      },
    },
    challenges: {
      async create(c) {
        challenges.set(c.id, clone(c));
      },
      async consume(id, at) {
        const c = challenges.get(id);
        if (!c || c.consumedAt) return null;
        c.consumedAt = at;
        return clone(c);
      },
    },
    refreshTokens: {
      async create(t) {
        refresh.set(t.id, clone(t));
        save();
      },
      async byHash(hash) {
        return opt(find(refresh, (t) => t.tokenHash === hash));
      },
      async markUsed(id, at) {
        const t = refresh.get(id);
        if (!t || t.usedAt) return false;
        t.usedAt = at;
        save();
        return true;
      },
      async revokeFamily(familyId, at) {
        for (const t of refresh.values()) if (t.familyId === familyId && !t.revokedAt) t.revokedAt = at;
        save();
      },
      async revokeByDevice(deviceId, at) {
        for (const t of refresh.values()) if (t.deviceId === deviceId && !t.revokedAt) t.revokedAt = at;
        save();
      },
      async revokeByUser(userId, at) {
        for (const t of refresh.values()) if (t.userId === userId && !t.revokedAt) t.revokedAt = at;
        save();
      },
    },
    nonces: {
      async register(deviceId, nonce, expiresAt, now) {
        // Limpieza oportunista de nonces vencidos.
        if (nonces.size > 10_000) for (const [k, exp] of nonces) if (exp <= now) nonces.delete(k);
        const k = `${deviceId}:${nonce}`;
        const exp = nonces.get(k);
        if (exp && exp > now) return false;
        nonces.set(k, expiresAt);
        return true;
      },
    },
    kyc: {
      async upsert(k) {
        kyc.set(k.userId, { ...k, rejectLabels: [...k.rejectLabels] });
        save();
      },
      async byUser(userId) {
        return opt(kyc.get(userId));
      },
      async byApplicantId(applicantId) {
        return opt(find(kyc, (k) => k.applicantId === applicantId));
      },
    },
    brebKeys: {
      async create(k) {
        brebKeys.set(k.id, clone(k));
        save();
      },
      async update(k) {
        brebKeys.set(k.id, clone(k));
        save();
      },
      async delete(id) {
        brebKeys.delete(id);
        save();
      },
      async byUser(userId) {
        const isUserAliasKey = (k: BrebKey) =>
          k.userId === userId && k.status !== 'replaced' && k.type !== 'national_id' && Boolean(k.alias);
        return (
          opt(find(brebKeys, (k) => isUserAliasKey(k) && k.status === 'active')) ??
          opt(find(brebKeys, (k) => isUserAliasKey(k) && k.status === 'pending')) ??
          opt(find(brebKeys, (k) => isUserAliasKey(k)))
        );
      },
      async listByUser(userId) {
        return [...brebKeys.values()].filter((k) => k.userId === userId).map(clone);
      },
      async listActive() {
        return [...brebKeys.values()].filter((k) => k.status === 'active' && k.type !== 'national_id').map(clone);
      },
      async listPending() {
        return [...brebKeys.values()].filter((k) => k.status === 'pending' && k.type !== 'national_id').map(clone);
      },
      async byProviderKeyId(pid) {
        return opt(find(brebKeys, (k) => k.providerKeyId === pid));
      },
      async byAlias(alias) {
        const target = alias.trim().toLowerCase();
        return opt(
          find(
            brebKeys,
            (k) => k.status !== 'replaced' && typeof k.alias === 'string' && k.alias.trim().toLowerCase() === target,
          ),
        );
      },
      async byId(id) {
        return opt(brebKeys.get(id));
      },
    },
    cards: {
      async create(c) {
        cards.set(c.id, clone(c));
        save();
      },
      async update(c) {
        cards.set(c.id, clone(c));
        save();
      },
      async byId(id) {
        return opt(cards.get(id));
      },
      async listByUser(userId) {
        return [...cards.values()].filter((c) => c.userId === userId).map(clone);
      },
      async byProviderCardId(pid) {
        return opt(find(cards, (c) => c.providerCardId === pid));
      },
      async listAll() {
        return [...cards.values()].map(clone);
      },
    },
    resolutions: {
      async create(r) {
        resolutions.set(r.id, clone(r));
      },
      async byId(id) {
        return opt(resolutions.get(id));
      },
    },
    beneficiaries: {
      async create(b) {
        beneficiaries.set(b.id, clone(b));
        save();
      },
      async update(b) {
        beneficiaries.set(b.id, clone(b));
        save();
      },
      async byId(id) {
        return opt(beneficiaries.get(id));
      },
      async listByUser(userId) {
        return [...beneficiaries.values()]
          .filter((b) => b.userId === userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map(clone);
      },
      async listAll() {
        return [...beneficiaries.values()].sort(byCreatedDesc).map(clone);
      },
    },
    aml: {
      async create(c) {
        aml.set(c.id, clone(c));
      },
      async byId(id) {
        return opt(aml.get(id));
      },
    },
    ledger: {
      async getOrCreateAccount(kind: LedgerAccountKind, userId: string | null, currency: Currency, now: Date) {
        const existing = find(ledgerAccounts, (a) => a.kind === kind && a.userId === userId && a.currency === currency);
        if (existing) return clone(existing);
        const acc: LedgerAccount = { id: newId('lac', now), kind, userId, currency, createdAt: now };
        ledgerAccounts.set(acc.id, acc);
        save();
        return clone(acc);
      },
      async insertEntries(entries) {
        for (const e of entries) {
          ledgerEntries.push(clone(e));
          balances.set(e.accountId, (balances.get(e.accountId) ?? 0n) + e.amountMinor);
        }
        save();
      },
      async balance(accountId) {
        return balances.get(accountId) ?? 0n;
      },
      async allEntries() {
        return ledgerEntries.map(clone);
      },
      async entriesByTransaction(transactionId) {
        return ledgerEntries.filter((e) => e.transactionId === transactionId).map(clone);
      },
      async accounts() {
        return [...ledgerAccounts.values()].map(clone);
      },
    },
    transactions: {
      async create(t) {
        txns.set(t.id, { ...t, conversion: t.conversion ? { ...t.conversion } : null });
        save();
      },
      async update(t) {
        txns.set(t.id, { ...t, conversion: t.conversion ? { ...t.conversion } : null });
        save();
      },
      async byId(id) {
        return opt(txns.get(id));
      },
      async listByUser(userId, { currency, limit, after }) {
        return [...txns.values()]
          .filter((t) => t.userId === userId)
          .filter((t) => !currency || t.currency === currency || t.conversion?.toCurrency === currency)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
          .filter((t) => {
            if (!after) return true;
            const dt = t.createdAt.getTime() - after.createdAt.getTime();
            return dt < 0 || (dt === 0 && t.id < after.id);
          })
          .slice(0, limit)
          .map(clone);
      },
      async listPendingTransfers() {
        return [...txns.values()].filter((t) => t.type === 'transfer' && t.status === 'pending').map(clone);
      },
      async listAll() {
        return [...txns.values()].sort(byCreatedDesc).map(clone);
      },
    },
    quotes: {
      async create(q) {
        quotes.set(q.id, clone(q));
      },
      async update(q) {
        quotes.set(q.id, clone(q));
      },
      async byId(id) {
        return opt(quotes.get(id));
      },
    },
    idempotency: {
      async get(userId, scope, key) {
        return opt(idem.get(`${userId}|${scope}|${key}`));
      },
      async tryInsert(r) {
        const k = `${r.userId}|${r.scope}|${r.key}`;
        if (idem.has(k)) return false;
        idem.set(k, clone(r));
        return true;
      },
      async complete(userId, scope, key, status, body) {
        const r = idem.get(`${userId}|${scope}|${key}`);
        if (r) {
          r.status = 'completed';
          r.responseStatus = status;
          r.responseBody = body;
        }
      },
      async remove(userId, scope, key) {
        idem.delete(`${userId}|${scope}|${key}`);
      },
    },
    limitUsage: {
      async add(u) {
        usage.push(clone(u));
        save();
      },
      async voidByTransaction(transactionId, at) {
        let changed = false;
        for (const u of usage) {
          if (u.transactionId === transactionId && !u.voidedAt) {
            u.voidedAt = at;
            changed = true;
          }
        }
        if (changed) save();
      },
      async sum(userId: string, operation: LimitOperation, from: Date, to: Date) {
        let total = 0n;
        for (const u of usage) {
          if (u.userId !== userId || u.operation !== operation || u.voidedAt) continue;
          if (u.occurredAt >= from && u.occurredAt < to) total += u.amountMinor;
        }
        return total;
      },
    },
    processedDeposits: {
      async tryInsert(d) {
        if (processed.has(d.providerDepositId)) {
          const existing = processed.get(d.providerDepositId);
          if (existing && !existing.transactionId && d.transactionId) {
            processed.set(d.providerDepositId, clone(d));
            save();
            return true;
          }
          return false;
        }
        processed.set(d.providerDepositId, clone(d));
        save();
        return true;
      },
      async get(id) {
        return opt(processed.get(id));
      },
    },
    adminUsers: {
      async create(a) {
        adminUsers.set(a.id, clone(a));
        save();
      },
      async update(a) {
        adminUsers.set(a.id, clone(a));
        save();
      },
      async byId(id) {
        return opt(adminUsers.get(id));
      },
      async byEmail(email) {
        return opt(find(adminUsers, (a) => a.email === email.toLowerCase()));
      },
      async list() {
        return [...adminUsers.values()].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()).map(clone);
      },
    },
    adminSessions: {
      async create(s) {
        adminSessions.set(s.id, clone(s));
      },
      async byId(id) {
        return opt(adminSessions.get(id));
      },
      async revoke(id, at) {
        const s = adminSessions.get(id);
        if (s && !s.revokedAt) s.revokedAt = at;
      },
      async revokeByAdmin(adminId, at) {
        for (const s of adminSessions.values()) if (s.adminId === adminId && !s.revokedAt) s.revokedAt = at;
      },
    },
    audit: {
      async append(e) {
        audit.push(deep(e));
      },
      async list() {
        return audit
          .map(deep)
          .sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
      },
    },
    alerts: {
      async create(a) {
        alerts.set(a.id, clone(a));
        save();
      },
      async update(a) {
        alerts.set(a.id, clone(a));
        save();
      },
      async byId(id) {
        return opt(alerts.get(id));
      },
      async list() {
        return [...alerts.values()].sort(byCreatedDesc).map(clone);
      },
    },
    notes: {
      async create(n) {
        notes.push(clone(n));
        save();
      },
      async listByUser(userId) {
        return notes.filter((n) => n.userId === userId).sort(byCreatedDesc).map(clone);
      },
    },
    customerControls: {
      async get(userId) {
        const c = controls.get(userId);
        return c ? deep(c) : null;
      },
      async upsert(c) {
        controls.set(c.userId, deep(c));
        save();
      },
    },
    reconciliations: {
      async create(r) {
        recons.push(deep(r));
      },
      async update(r) {
        const i = recons.findIndex((x) => x.id === r.id);
        if (i >= 0) recons[i] = deep(r);
      },
      async latest() {
        const r = recons[recons.length - 1];
        return r ? deep(r) : null;
      },
    },
    settings: {
      async get<T>(key: string) {
        const r = settings.get(key);
        return r ? (deep(r) as SettingRecord<T>) : null;
      },
      async set(rec) {
        settings.set(rec.key, deep(rec));
        save();
      },
    },
    pixKeys: {
      async create(k) {
        pixKeys.set(k.id, deep(k));
        save();
      },
      async update(k) {
        pixKeys.set(k.id, deep(k));
        save();
      },
      async byId(id) {
        const k = pixKeys.get(id);
        return k ? deep(k) : null;
      },
      async latestByUser(userId) {
        const rows = [...pixKeys.values()].filter((k) => k.userId === userId).sort(byRequestedDesc);
        return rows[0] ? deep(rows[0]) : null;
      },
      async listAll() {
        return [...pixKeys.values()].sort(byRequestedDesc).map(deep);
      },
    },
    savingsBlocks: {
      async create(b) {
        savingsBlocks.set(b.id, deep(b));
        save();
      },
      async update(b) {
        savingsBlocks.set(b.id, deep(b));
        save();
      },
      async byId(id) {
        const b = savingsBlocks.get(id);
        return b ? deep(b) : null;
      },
      async listByUser(userId) {
        return [...savingsBlocks.values()]
          .filter((b) => b.userId === userId)
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map(deep);
      },
      async listAll() {
        return [...savingsBlocks.values()]
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .map(deep);
      },
      async findMaturing(withinMs, now) {
        return [...savingsBlocks.values()]
          .filter(
            (b) =>
              b.status === 'active' &&
              b.maturesAt.getTime() - now.getTime() <= withinMs,
          )
          .sort((a, b) => a.maturesAt.getTime() - b.maturesAt.getTime())
          .map(deep);
      },
    },
    savingsConfig: {
      async get() {
        return deep(savingsConfig);
      },
      async set(cfg) {
        savingsConfig = deep(cfg);
        save();
      },
    },
    loans: {
      async create(l) {
        loans.set(l.id, deep(l));
        save();
      },
      async update(l) {
        loans.set(l.id, deep(l));
        save();
      },
      async byId(id) {
        const l = loans.get(id);
        return l ? deep(l) : null;
      },
      async listByUser(userId) {
        return [...loans.values()]
          .filter((l) => l.userId === userId)
          .sort(byCreatedDesc)
          .map(deep);
      },
      async listAll() {
        return [...loans.values()].sort(byCreatedDesc).map(deep);
      },
    },
    loanConfig: {
      async get() {
        return deep(loanConfig);
      },
      async set(cfg) {
        loanConfig = deep(cfg);
        save();
      },
    },
    promissoryNotes: {
      async create(p) {
        promissoryNotes.set(p.id, deep(p));
        save();
      },
      async update(p) {
        promissoryNotes.set(p.id, deep(p));
        save();
      },
      async byId(id) {
        const p = promissoryNotes.get(id);
        return p ? deep(p) : null;
      },
      async byLoanId(loanId) {
        const p = find(promissoryNotes, (n) => n.loanId === loanId);
        return p ? deep(p) : null;
      },
      async listByUser(userId) {
        return [...promissoryNotes.values()]
          .filter((p) => p.userId === userId)
          .sort(byCreatedDesc)
          .map(deep);
      },
      async listAll() {
        return [...promissoryNotes.values()].sort(byCreatedDesc).map(deep);
      },
      async nextSequence() {
        promissorySeq += 1;
        save();
        return promissorySeq;
      },
    },
    securityTickets: {
      async create(t) {
        securityTickets.set(t.id, clone(t));
        save();
      },
      async update(t) {
        securityTickets.set(t.id, clone(t));
        save();
      },
      async byId(id) {
        return opt(securityTickets.get(id));
      },
    },
    businessInvites: {
      async create(i) {
        businessInvites.set(i.id, clone(i));
        save();
      },
      async update(i) {
        businessInvites.set(i.id, clone(i));
        save();
      },
      async byId(id) {
        return opt(businessInvites.get(id));
      },
      async byTokenHash(tokenHash) {
        return opt(find(businessInvites, (x) => x.tokenHash === tokenHash));
      },
      async listAll() {
        return [...businessInvites.values()].sort(byCreatedDesc).map(clone);
      },
    },
    businessDevices: {
      async create(d) {
        businessDevices.set(d.id, clone(d));
        save();
      },
      async update(d) {
        businessDevices.set(d.id, clone(d));
        save();
      },
      async delete(id) {
        businessDevices.delete(id);
        save();
      },
      async byId(id) {
        return opt(businessDevices.get(id));
      },
      async bySerial(serialNumber) {
        const s = serialNumber.trim().toUpperCase();
        return opt(find(businessDevices, (x) => x.serialNumber.toUpperCase() === s));
      },
      async listByUser(userId) {
        return [...businessDevices.values()].filter((x) => x.userId === userId).sort(byCreatedDesc).map(clone);
      },
      async listAll() {
        return [...businessDevices.values()].sort(byCreatedDesc).map(clone);
      },
    },
    pixOrders: {
      async create(o) {
        pixOrders.set(o.id, clone(o));
        save();
      },
      async update(o) {
        pixOrders.set(o.id, clone(o));
        save();
      },
      async byId(id) {
        return opt(pixOrders.get(id));
      },
      async byProviderOrderId(providerOrderId) {
        return opt(find(pixOrders, (x) => x.providerOrderId === providerOrderId));
      },
      async byIdempotencyKey(idempotencyKey) {
        return opt(find(pixOrders, (x) => x.idempotencyKey === idempotencyKey));
      },
      async listByUser(userId) {
        return [...pixOrders.values()].filter((x) => x.userId === userId).sort(byCreatedDesc).map(clone);
      },
      async listAll() {
        return [...pixOrders.values()].sort(byCreatedDesc).map(clone);
      },
    },
    culqiOrders: {
      async create(o) {
        culqiOrders.set(o.id, clone(o));
        save();
      },
      async update(o) {
        culqiOrders.set(o.id, clone(o));
        save();
      },
      async byId(id) {
        return opt(culqiOrders.get(id));
      },
      async byProviderOrderId(providerOrderId) {
        return opt(find(culqiOrders, (x) => x.providerOrderId === providerOrderId));
      },
      async byIdempotencyKey(idempotencyKey) {
        return opt(find(culqiOrders, (x) => x.idempotencyKey === idempotencyKey));
      },
      async listByUser(userId) {
        return [...culqiOrders.values()].filter((x) => x.userId === userId).sort(byCreatedDesc).map(clone);
      },
      async listAll() {
        return [...culqiOrders.values()].sort(byCreatedDesc).map(clone);
      },
    },
    businessApiAgreements: {
      async create(a) {
        businessApiAgreements.set(a.id, deep(a));
        save();
      },
      async byId(id) {
        const v = businessApiAgreements.get(id);
        return v ? deep(v) : null;
      },
      async latestByUser(userId) {
        const list = [...businessApiAgreements.values()].filter((x) => x.userId === userId).sort(byCreatedDesc);
        return list[0] ? deep(list[0]) : null;
      },
      async listByUser(userId) {
        return [...businessApiAgreements.values()].filter((x) => x.userId === userId).sort(byCreatedDesc).map((x) => deep(x));
      },
      async nextSequence() {
        apiAgreementSeq += 1;
        save();
        return apiAgreementSeq;
      },
    },
    businessApiClients: {
      async create(c) {
        businessApiClients.set(c.id, deep(c));
        save();
      },
      async update(c) {
        businessApiClients.set(c.id, deep(c));
        save();
      },
      async byId(id) {
        const v = businessApiClients.get(id);
        return v ? deep(v) : null;
      },
      async byClientId(clientId) {
        const v = find(businessApiClients, (x) => x.clientId === clientId);
        return v ? deep(v) : null;
      },
      async listByUser(userId) {
        return [...businessApiClients.values()].filter((x) => x.userId === userId).sort(byCreatedDesc).map((x) => deep(x));
      },
      async listAll() {
        return [...businessApiClients.values()].sort(byCreatedDesc).map((x) => deep(x));
      },
    },
    businessApiLogs: {
      async append(entry) {
        businessApiLogs.push(deep(entry));
        if (businessApiLogs.length > 2500) {
          businessApiLogs.splice(0, businessApiLogs.length - 2000);
        }
        save();
      },
      async listByUser(userId, limit = 50) {
        return businessApiLogs
          .filter((x) => x.userId === userId)
          .sort(byCreatedDesc)
          .slice(0, Math.min(Math.max(limit, 1), 200))
          .map((x) => deep(x));
      },
    },
    collectorState: {
      loadSync() {
        return collectorState ? deep(collectorState) : null;
      },
      async load() {
        return collectorState ? deep(collectorState) : null;
      },
      async save(snapshot) {
        collectorState = deep(snapshot);
        save();
      },
    },
  };
}

