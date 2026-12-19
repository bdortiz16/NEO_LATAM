import { randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';
import type {
  BrebAliasHolder,
  MonoCollection,
  MonoCollectionAttempt,
  MonoCollectionQr,
  MonoGateway,
  MonoOutgoingTransferResult,
  MonoTenantAccount,
  MonoTransferLookup,
} from '../../ports/index.js';
import { normalizeMonoTransferState, verifyMonoWebhookSignature } from './webhook.js';

export interface LiveMonoOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  tenantAccountId?: string;
  webhookSecret?: string | ReadonlyArray<string | undefined>;
  logger: Logger;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const TRANSIENT_STATUSES = new Set([502, 503, 504]);

/** Formatea llaves móviles CO según regla de Mono (`3XXXXXXXXX`, 10 dígitos sin `+57`). */
export function formatMonoPlainKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('@') || trimmed.includes('@')) return trimmed;
  const compact = trimmed.replace(/[\s()-]/g, '');
  if (/^\+573\d{9}$/.test(compact)) return compact.slice(3);
  if (/^573\d{9}$/.test(compact)) return compact.slice(2);
  if (/^3\d{9}$/.test(compact)) return compact;
  return trimmed;
}

/** Normaliza el alias al formato canónico interno de Neo (celulares de 10 dígitos sin +57, @alias en minúsculas). */
function canonicalAliasFromMono(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('@')) return trimmed.toLowerCase();
  if (trimmed.includes('@')) return trimmed.replace(/\s+/g, '').toLowerCase();
  const compact = trimmed.replace(/[\s()-]/g, '');
  if (/^\+?573\d{9}$/.test(compact)) return compact.replace(/^\+?57/, '');
  return trimmed.replace(/[\s-]/g, '');
}

function splitFullName(full: string): { firstName: string; lastName: string } {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { firstName: '', lastName: '' };
  if (tokens.length === 1) return { firstName: tokens[0]!, lastName: '' };
  return { firstName: tokens[0]!, lastName: tokens.slice(1).join(' ') };
}

export class LiveMonoGateway implements MonoGateway {
  private readonly baseUrl: string;
  private readonly scope: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  private cachedToken: { token: string; expiresAtMs: number } | null = null;
  private tokenInFlight: Promise<string> | null = null;
  private cachedTenantAccountId: string | null;

  constructor(private readonly opts: LiveMonoOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.scope = opts.scope?.trim() || 'collections outgoing_transfers target_resolutions tenant_accounts';
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 12_000;
    this.cachedTenantAccountId = opts.tenantAccountId?.trim() || null;
  }

  verifyWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean {
    return verifyMonoWebhookSignature(this.opts.webhookSecret, rawBody, signatureHeader);
  }

  private async getAccessToken(forceRefresh = false, timeoutOverrideMs?: number): Promise<string> {
    const now = Date.now();
    if (!forceRefresh && this.cachedToken && this.cachedToken.expiresAtMs > now + 60_000) {
      return this.cachedToken.token;
    }
    if (this.tokenInFlight) return this.tokenInFlight;

    this.tokenInFlight = (async () => {
      try {
        const res = await this.fetchJsonWithTimeout(
          `${this.baseUrl}/api/v1/oauth/token`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              grant_type: 'client_credentials',
              client_id: this.opts.clientId,
              client_secret: this.opts.clientSecret,
              scope: this.scope,
            }),
          },
          timeoutOverrideMs,
        );
        const body = res.data;
        if (!res.ok) {
          this.opts.logger.error({ status: res.status, body }, 'mono oauth token failed');
          throw new AppError('PROVIDER_ERROR', `No se pudo autenticar con Mono (HTTP ${res.status})`, {
            provider: 'mono',
            status: res.status,
          });
        }
        const token = String((body as Record<string, unknown>)?.access_token ?? '');
        const expiresIn = Number((body as Record<string, unknown>)?.expires_in ?? 3600);
        if (!token) {
          throw new AppError('PROVIDER_ERROR', 'Mono no devolvió access_token', { provider: 'mono' });
        }
        this.cachedToken = {
          token,
          expiresAtMs: Date.now() + Math.max(120, Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000,
        };
        return token;
      } finally {
        this.tokenInFlight = null;
      }
    })();

    return this.tokenInFlight;
  }

  private async fetchJsonWithTimeout(
    url: string,
    init: RequestInit,
    timeoutOverrideMs?: number,
  ): Promise<{ ok: boolean; status: number; data: unknown }> {
    const controller = new AbortController();
    const ms = timeoutOverrideMs ?? this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), ms);
    timer.unref?.();
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      const data = await this.safeJson(res);
      return { ok: res.ok, status: res.status, data };
    } catch (err) {
      throw new AppError('PROVIDER_ERROR', 'Mono no está respondiendo en este momento. Intenta de nuevo en unos segundos.', {
        provider: 'mono',
        cause: (err as Error).message,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async safeJson(res: Response): Promise<unknown> {
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return { rawText: text };
    }
  }

  private async request(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    opts: {
      body?: unknown;
      idempotencyKey?: string;
      allowNotFound?: boolean;
      allowBadState400?: boolean;
      timeoutMs?: number;
      maxAttempts?: number;
    } = {},
  ): Promise<{ status: number; data: unknown }> {
    const executeOnce = async (forceRefresh: boolean) => {
      const tokenTimeout = opts.timeoutMs ? Math.min(opts.timeoutMs, 5_000) : undefined;
      const token = await this.getAccessToken(forceRefresh, tokenTimeout);
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
      };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.idempotencyKey) headers['X-Idempotency-Key'] = opts.idempotencyKey;

      return this.fetchJsonWithTimeout(
        `${this.baseUrl}${path}`,
        {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        },
        opts.timeoutMs,
      );
    };

    const maxAttempts = opts.maxAttempts ?? 2;
    let attempt = 0;
    while (true) {
      attempt++;
      let res = await executeOnce(false);
      if (res.status === 401) {
        this.cachedToken = null;
        res = await executeOnce(true);
      }

      const data = res.data;
      if (res.ok || (opts.allowNotFound && res.status === 404) || (opts.allowBadState400 && res.status === 400)) {
        return { status: res.status, data };
      }

      // Reintento solo en errores transitorios (502/503/504). Nunca en 4xx (regla de oro de Mono).
      if (TRANSIENT_STATUSES.has(res.status) && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 250));
        continue;
      }

      this.opts.logger.warn({ method, path, status: res.status, data }, 'mono api error');
      const errInfo = this.extractError(data);

      if (res.status === 409) {
        throw new AppError('CONFLICT', errInfo.message || 'Conflicto de idempotencia en Mono', {
          provider: 'mono',
          status: res.status,
          code: errInfo.code,
        });
      }
      if (res.status === 400 || res.status === 422) {
        throw new AppError('VALIDATION_ERROR', errInfo.message || `Datos rechazados por Mono (HTTP ${res.status})`, {
          provider: 'mono',
          status: res.status,
          code: errInfo.code,
        });
      }
      if (res.status === 401 || res.status === 403) {
        throw new AppError('PROVIDER_ERROR', errInfo.message || `Acceso rechazado por Mono (HTTP ${res.status})`, {
          provider: 'mono',
          status: res.status,
          code: errInfo.code,
        });
      }
      throw new AppError('PROVIDER_ERROR', errInfo.message || `Error del proveedor Mono (HTTP ${res.status})`, {
        provider: 'mono',
        status: res.status,
        code: errInfo.code,
      });
    }
  }

  private extractError(data: unknown): { code: string | null; message: string | null } {
    if (!data || typeof data !== 'object') return { code: null, message: null };
    const d = data as Record<string, unknown>;
    const nested = (d.error && typeof d.error === 'object' ? d.error : null) as Record<string, unknown> | null;
    const errorsArr = Array.isArray(d.errors) ? d.errors : null;
    const firstErr = errorsArr?.[0] && typeof errorsArr[0] === 'object' ? (errorsArr[0] as Record<string, unknown>) : null;
    const code =
      (typeof firstErr?.error_code === 'string' && firstErr.error_code) ||
      (typeof firstErr?.code === 'string' && firstErr.code) ||
      (typeof nested?.error_code === 'string' && nested.error_code) ||
      (typeof nested?.code === 'string' && nested.code) ||
      (typeof d.error_code === 'string' && d.error_code) ||
      (typeof d.code === 'string' && d.code) ||
      null;
    const message =
      (typeof firstErr?.message === 'string' && firstErr.message) ||
      (typeof firstErr?.detail === 'string' && firstErr.detail) ||
      (typeof nested?.message === 'string' && nested.message) ||
      (typeof d.message === 'string' && d.message) ||
      (typeof d.detail === 'string' && d.detail) ||
      null;
    return { code, message };
  }

  async getTenantAccounts(timeoutOverrideMs?: number): Promise<MonoTenantAccount[]> {
    const { data } = await this.request('GET', '/api/v1/tenant/accounts', {
      timeoutMs: timeoutOverrideMs,
      maxAttempts: timeoutOverrideMs ? 1 : undefined,
    });
    const list = Array.isArray(data)
      ? data
      : Array.isArray((data as Record<string, unknown>)?.data)
        ? ((data as Record<string, unknown>).data as unknown[])
        : Array.isArray((data as Record<string, unknown>)?.accounts)
          ? ((data as Record<string, unknown>).accounts as unknown[])
          : [];

    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => {
        const rawBal =
          (item.balance as Record<string, unknown> | undefined)?.amount ??
          (item.available_balance as Record<string, unknown> | undefined)?.amount ??
          item.balance_amount ??
          null;
        const balanceMinor = rawBal !== null && Number.isFinite(Number(rawBal)) ? BigInt(Math.round(Number(rawBal))) : null;
        return {
          id: String(item.id ?? ''),
          balanceMinor,
          currency: 'COP' as const,
          raw: item,
        };
      })
      .filter((a) => Boolean(a.id));
  }

  private async resolveTenantAccountId(timeoutOverrideMs?: number): Promise<string> {
    if (this.cachedTenantAccountId) return this.cachedTenantAccountId;
    const accounts = await this.getTenantAccounts(timeoutOverrideMs);
    const first = accounts[0];
    if (!first) {
      throw new AppError('PROVIDER_ERROR', 'No hay cuentas originadoras disponibles en Mono', { provider: 'mono' });
    }
    this.cachedTenantAccountId = first.id;
    return first.id;
  }

  /** Interpreta un código o `state_reason` de resolución de llave Bre-B en Mono. */
  private classifyResolveErrorCode(rawCode: string | null | undefined): 'not_found' | 'none' {
    const code = (rawCode ?? '').trim().toLowerCase();
    if (!code) return 'none';
    if (code.includes('key_not_found') || code.includes('target_not_found') || code === 'not_found') {
      return 'not_found';
    }
    if (code.includes('key_suspended') || code.includes('key_blocked') || code === 'suspended' || code === 'blocked') {
      throw new AppError('BREB_ALIAS_NOT_FOUND', 'La llave Bre-B está suspendida o inactiva', {
        provider: 'mono',
        code,
      });
    }
    if (
      code.includes('key_provider_unavailable') ||
      code.includes('service_is_unavailable') ||
      code.includes('participant_unavailable') ||
      code.includes('key_unavailable')
    ) {
      throw new AppError(
        'PROVIDER_ERROR',
        'La entidad destino de la llave Bre-B no está disponible temporalmente. Intenta de nuevo en unos minutos.',
        { provider: 'mono', code },
      );
    }
    if (code.includes('timeout')) {
      throw new AppError(
        'PROVIDER_ERROR',
        'El directorio Bre-B tardó demasiado en responder. Intenta de nuevo en unos segundos.',
        { provider: 'mono', code },
      );
    }
    if (code.includes('invalid_key') || code.includes('invalid_format')) {
      throw new AppError(
        'VALIDATION_ERROR',
        'El formato de la llave Bre-B no es válido. Verifica que esté bien escrita.',
        { provider: 'mono', code },
      );
    }
    return 'none';
  }

  async resolveTarget(input: {
    value: string;
    format?: 'plain_key' | 'emvco_qr';
    tenantAccountId?: string;
    allowFallback?: boolean;
    timeoutMs?: number;
  }): Promise<BrebAliasHolder | null> {
    const startedAt = Date.now();
    const tenantAccountId = input.tenantAccountId ?? (await this.resolveTenantAccountId(5_000));
    const formattedValue =
      input.format === 'emvco_qr' ? input.value.trim() : formatMonoPlainKey(input.value);
    const allowFallback = input.allowFallback !== false;
    // Si el usuario escribe `@3XXXXXXXXX`, respaldamos con `3XXXXXXXXX` (celular sin `@`).
    // Si escribe `3XXXXXXXXX` y no existe como celular, respaldamos con `@3XXXXXXXXX` (alias alfanumérico) solo si sobra tiempo.
    const maybeFallbackKey =
      !allowFallback || input.format === 'emvco_qr'
        ? null
        : /^@3\d{9}$/.test(formattedValue)
          ? formattedValue.slice(1)
          : /^3\d{9}$/.test(formattedValue)
            ? `@${formattedValue}`
            : null;
    const tryFallbackIfFast = (): Promise<BrebAliasHolder | null> | null => {
      if (!maybeFallbackKey) return null;
      const elapsed = Date.now() - startedAt;
      // Para `@3XXXXXXXXX` → `3XXXXXXXXX` siempre intentamos el celular estándar si quedan >= 2 s;
      // para `3XXXXXXXXX` → `@3XXXXXXXXX` solo si la consulta principal respondió rápido (< 4 s).
      const isStripAt = formattedValue.startsWith('@');
      if (!isStripAt && elapsed >= 4_000) return null;
      const remaining = Math.max(2_500, (input.timeoutMs ?? 11_000) - elapsed);
      return this.resolveTarget({
        value: maybeFallbackKey,
        format: 'plain_key',
        tenantAccountId,
        allowFallback: false,
        timeoutMs: Math.min(remaining, 4_500),
      });
    };

    let res: { status: number; data: unknown };
    try {
      res = await this.request('POST', '/api/v1/targets/resolve', {
        idempotencyKey: randomUUID(),
        allowNotFound: true,
        timeoutMs: input.timeoutMs ?? 11_000,
        maxAttempts: 1,
        body: {
          tenant_account_id: tenantAccountId,
          format: input.format ?? 'plain_key',
          value: formattedValue,
        },
      });
    } catch (err) {
      if (err instanceof AppError && (err.code === 'VALIDATION_ERROR' || err.code === 'PROVIDER_ERROR')) {
        const errCode = String(err.details?.code ?? '');
        if (this.classifyResolveErrorCode(errCode) === 'not_found') {
          const fb = tryFallbackIfFast();
          return fb ?? null;
        }
      }
      throw err;
    }

    if (res.status === 404) {
      const fb = tryFallbackIfFast();
      return fb ?? null;
    }

    const payload = (res.data ?? {}) as Record<string, unknown>;
    const errInfo = this.extractError(payload);
    if (this.classifyResolveErrorCode(errInfo.code) === 'not_found') {
      const fb = tryFallbackIfFast();
      return fb ?? null;
    }

    const resolutionState = typeof payload.state === 'string' ? payload.state.trim().toLowerCase() : '';
    const stateReason = typeof payload.state_reason === 'string' ? payload.state_reason.trim() : '';
    if (resolutionState === 'failed' || resolutionState === 'rejected' || resolutionState === 'error') {
      if (this.classifyResolveErrorCode(stateReason || errInfo.code) === 'not_found') {
        const fb = tryFallbackIfFast();
        return fb ?? null;
      }
      this.opts.logger.warn(
        { state: resolutionState, stateReason: stateReason || null, ms: Date.now() - startedAt },
        'mono target resolve returned failed state',
      );
      throw new AppError(
        'PROVIDER_ERROR',
        'No pudimos verificar esta llave Bre-B en este momento. Intenta de nuevo en unos segundos.',
        { provider: 'mono', state: resolutionState, code: stateReason || errInfo.code },
      );
    }

    const hasNestedTarget = Boolean(payload.target && typeof payload.target === 'object');
    const target = (hasNestedTarget ? payload.target : payload) as Record<string, unknown>;
    const creditor = (
      target.creditor && typeof target.creditor === 'object'
        ? target.creditor
        : payload.creditor && typeof payload.creditor === 'object'
          ? payload.creditor
          : {}
    ) as Record<string, unknown>;
    const institution = (
      target.financial_institution && typeof target.financial_institution === 'object'
        ? target.financial_institution
        : payload.financial_institution && typeof payload.financial_institution === 'object'
          ? payload.financial_institution
          : {}
    ) as Record<string, unknown>;

    const targetId = typeof target.id === 'string' ? target.id : typeof payload.target_id === 'string' ? payload.target_id : null;
    const paymentId = typeof payload.payment_id === 'string' ? payload.payment_id : typeof target.payment_id === 'string' ? target.payment_id : null;

    let firstName = String(creditor.first_name ?? creditor.firstName ?? '').trim();
    let lastName = String(creditor.last_name ?? creditor.lastName ?? '').trim();
    const fullName = String(creditor.full_name ?? creditor.fullName ?? creditor.name ?? creditor.business_name ?? '').trim();
    if (!firstName && !lastName && fullName) {
      const split = splitFullName(fullName);
      firstName = split.firstName;
      lastName = split.lastName;
    }

    if (
      (resolutionState === 'pending' || resolutionState === 'created' || resolutionState === 'processing') &&
      !hasNestedTarget &&
      !firstName &&
      !lastName
    ) {
      throw new AppError(
        'PROVIDER_ERROR',
        'La verificación de la llave en Bre-B sigue en proceso. Intenta de nuevo en unos segundos.',
        { provider: 'mono', state: resolutionState },
      );
    }

    const docType = String(creditor.document_type ?? creditor.documentType ?? 'CC').trim() || 'CC';
    const docNum = String(creditor.document_number ?? creditor.documentNumber ?? '').trim();
    const bankName =
      String(
        institution.name ??
          institution.short_name ??
          target.bank_name ??
          target.participant_name ??
          payload.bank_name ??
          'Bre-B',
      ).trim() || 'Bre-B';

    const resolvedKey =
      String(target.key_value ?? target.value ?? formattedValue).trim() || formattedValue;

    return {
      alias: canonicalAliasFromMono(resolvedKey),
      firstName: firstName || 'Titular',
      lastName,
      documentType: docType,
      documentNumber: docNum,
      bankName,
      targetId,
      paymentId,
      raw: payload,
    };
  }

  async createOutgoingTransfer(input: {
    targetId?: string | null;
    queryValue?: string | null;
    amountMinor: bigint;
    externalId: string;
    idempotencyKey: string;
    description?: string;
    expectedCreditor?: { documentType: string; documentNumber: string } | null;
  }): Promise<MonoOutgoingTransferResult> {
    const tenantAccountId = await this.resolveTenantAccountId();

    const item: Record<string, unknown> = {
      amount: {
        amount: Number(input.amountMinor),
        currency: 'COP',
      },
      external_id: input.externalId,
      description: input.description?.trim() || `Envío Neo ${input.externalId}`,
    };

    if (input.targetId) {
      item.target_id = input.targetId;
    } else if (input.queryValue) {
      const resolved = await this.resolveTarget({ value: input.queryValue, format: 'plain_key' });
      if (!resolved?.targetId) {
        return {
          transferId: '',
          externalId: input.externalId,
          state: 'failed',
          batchStatus: 'rejected',
          rejectionCode: 'target_not_found',
          rejectionReason: 'No encontramos esa llave Bre-B en el directorio.',
          raw: { queryValue: input.queryValue },
        };
      }
      const rawDoc = input.expectedCreditor?.documentNumber?.trim() ?? '';
      const resolvedDoc = resolved.documentNumber?.trim() ?? '';
      if (/^\d{4,15}$/.test(rawDoc) && rawDoc !== '0000' && /^\d{4,15}$/.test(resolvedDoc) && resolvedDoc !== rawDoc) {
        return {
          transferId: '',
          externalId: input.externalId,
          state: 'failed',
          batchStatus: 'rejected',
          rejectionCode: 'target_creditor_mismatch',
          rejectionReason: 'El titular de la llave Bre-B cambió; vuelve a consultar la llave antes de enviar.',
          raw: { expected: rawDoc, actual: resolvedDoc },
        };
      }
      item.target_id = resolved.targetId;
    } else {
      throw new AppError('VALIDATION_ERROR', 'Falta target_id o query para crear la transferencia en Mono');
    }

    const { data } = await this.request('POST', '/api/v1/outgoing_transfers', {
      idempotencyKey: input.idempotencyKey,
      body: {
        tenant_account_id: tenantAccountId,
        description: input.description?.trim() || `Dispersión Neo ${input.externalId}`,
        transfers: [item],
      },
    });

    const d = (data ?? {}) as Record<string, unknown>;
    const accepted = Array.isArray(d.accepted_transfers) ? (d.accepted_transfers as Record<string, unknown>[]) : [];
    const duplicated = Array.isArray(d.duplicated_transfers) ? (d.duplicated_transfers as Record<string, unknown>[]) : [];
    const rejected = Array.isArray(d.rejected_transfers) ? (d.rejected_transfers as Record<string, unknown>[]) : [];
    const legacyList = Array.isArray(d.transfers) ? (d.transfers as Record<string, unknown>[]) : [];

    if (rejected.length > 0 && accepted.length === 0 && duplicated.length === 0) {
      const rej = rejected[0]!;
      const errObj = (rej.error && typeof rej.error === 'object' ? rej.error : rej) as Record<string, unknown>;
      return {
        transferId: String(rej.id ?? ''),
        externalId: String(rej.external_id ?? input.externalId),
        state: 'failed',
        batchStatus: 'rejected',
        rejectionCode:
          (typeof rej.state_reason === 'string' && rej.state_reason) ||
          (typeof errObj.error_code === 'string' && errObj.error_code) ||
          (typeof errObj.code === 'string' && errObj.code) ||
          null,
        rejectionReason:
          (typeof rej.state_reason === 'string' && rej.state_reason) ||
          (typeof errObj.message === 'string' && errObj.message) ||
          (typeof errObj.reason === 'string' && errObj.reason) ||
          'transfer_rejected_by_mono',
        raw: d,
      };
    }

    const isDup = duplicated.length > 0 && accepted.length === 0;
    const itemOut = accepted[0] ?? duplicated[0] ?? legacyList[0] ?? (typeof d.id === 'string' ? d : null);
    if (!itemOut) {
      throw new AppError('PROVIDER_ERROR', 'Respuesta inesperada de Mono al crear la transferencia', {
        provider: 'mono',
        raw: d,
      });
    }

    return {
      transferId: String(itemOut.id ?? ''),
      externalId: String(itemOut.external_id ?? input.externalId),
      state: normalizeMonoTransferState(typeof itemOut.state === 'string' ? itemOut.state : 'created'),
      batchStatus: isDup ? 'duplicated' : 'accepted',
      raw: d,
    };
  }

  private parseTransferLookup(obj: Record<string, unknown>): MonoTransferLookup {
    const amtObj = obj.amount && typeof obj.amount === 'object' ? (obj.amount as Record<string, unknown>) : null;
    const rawAmt = amtObj?.amount ?? obj.amount_minor ?? null;
    const amountMinor = rawAmt !== null && Number.isFinite(Number(rawAmt)) ? BigInt(Math.round(Number(rawAmt))) : null;
    const errObj = obj.error && typeof obj.error === 'object' ? (obj.error as Record<string, unknown>) : null;
    return {
      transferId: String(obj.id ?? ''),
      externalId: typeof obj.external_id === 'string' ? obj.external_id : null,
      state: normalizeMonoTransferState(typeof obj.state === 'string' ? obj.state : typeof obj.status === 'string' ? obj.status : null),
      amountMinor,
      failureReason:
        (typeof obj.state_reason === 'string' && obj.state_reason) ||
        (typeof obj.failure_reason === 'string' && obj.failure_reason) ||
        (typeof obj.error_code === 'string' && obj.error_code) ||
        (typeof errObj?.code === 'string' && errObj.code) ||
        (typeof errObj?.message === 'string' && errObj.message) ||
        null,
      raw: obj,
    };
  }

  async getOutgoingTransfer(transferId: string): Promise<MonoTransferLookup | null> {
    const { status, data } = await this.request('GET', `/api/v1/outgoing_transfers/${encodeURIComponent(transferId)}`, {
      allowNotFound: true,
    });
    if (status === 404 || !data || typeof data !== 'object') return null;
    return this.parseTransferLookup(data as Record<string, unknown>);
  }

  async findSuccessfulTransferByExternalId(
    externalId: string,
  ): Promise<{ found: true; transferId: string; state: 'successful'; raw: unknown } | { found: false; badState?: string; raw?: unknown }> {
    const { status, data } = await this.request(
      'GET',
      `/api/v1/outgoing_transfers/find_successful_by?external_id=${encodeURIComponent(externalId)}`,
      { allowNotFound: true, allowBadState400: true },
    );
    if (status === 404) return { found: false, raw: data };
    if (status === 400) {
      const errInfo = this.extractError(data);
      return { found: false, badState: errInfo.code ?? 'outgoing_transfer_bad_state', raw: data };
    }
    const obj = (data ?? {}) as Record<string, unknown>;
    return { found: true, transferId: String(obj.id ?? ''), state: 'successful', raw: data };
  }

  async listOutgoingTransfersByExternalId(externalId: string): Promise<MonoTransferLookup[]> {
    const { data } = await this.request(
      'GET',
      `/api/v1/outgoing_transfers?external_id=${encodeURIComponent(externalId)}&page_size=20`,
    );
    const items = Array.isArray(data)
      ? data
      : Array.isArray((data as Record<string, unknown>)?.data)
        ? ((data as Record<string, unknown>).data as unknown[])
        : Array.isArray((data as Record<string, unknown>)?.transfers)
          ? ((data as Record<string, unknown>).transfers as unknown[])
          : Array.isArray((data as Record<string, unknown>)?.items)
            ? ((data as Record<string, unknown>).items as unknown[])
            : [];
    return items
      .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((x) => this.parseTransferLookup(x));
  }

  async healthCheck(): Promise<void> {
    await this.getTenantAccounts();
  }

  // ───────────── Recaudo (collections) ─────────────

  private static toCollection(item: Record<string, unknown>): MonoCollection {
    const keys = Array.isArray(item.keys) ? (item.keys as Array<Record<string, unknown>>) : [];
    const state = typeof item.state === 'string' ? item.state : 'unknown';
    const active = keys.find((k) => k?.state === 'active') ?? (state === 'ready' ? keys[0] : undefined);
    return {
      collectionId: String(item.id ?? ''),
      externalId: typeof item.external_id === 'string' ? item.external_id : null,
      state,
      enabled: item.enabled !== false,
      keyValue: typeof active?.value === 'string' ? active.value : null,
      customKeyValue: typeof item.custom_key_value === 'string' ? item.custom_key_value : null,
      merchantName: typeof item.custom_merchant_name === 'string' ? item.custom_merchant_name : null,
      raw: item,
    };
  }

  async createCollection(input: {
    externalId: string;
    customKeyValue: string;
    merchantName: string;
    nickname?: string;
    usageMode?: 'multiple_use' | 'single_use';
    amountMinor?: bigint;
    expiresAt?: string;
    idempotencyKey: string;
  }): Promise<MonoCollection> {
    const tenantAccountId = await this.resolveTenantAccountId();
    const usageMode = input.usageMode ?? 'multiple_use';
    const colBody: Record<string, unknown> = {
      external_id: input.externalId,
      usage_mode: usageMode,
      custom_key_value: input.customKeyValue,
      custom_merchant_name: input.merchantName.slice(0, 60),
    };
    if (input.nickname) colBody.nickname = input.nickname.slice(0, 60);
    if (input.amountMinor && input.amountMinor > 0n) {
      colBody.amount = { amount: Number(input.amountMinor), currency: 'COP' };
    }
    if (input.expiresAt) colBody.expires_at = input.expiresAt;
    const { data } = await this.request('POST', '/api/v1/collections', {
      idempotencyKey: input.idempotencyKey,
      body: {
        tenant_account_id: tenantAccountId,
        collections: [colBody],
      },
    });
    const d = (data ?? {}) as Record<string, unknown>;
    const pick = (k: string) => (Array.isArray(d[k]) ? (d[k] as Array<Record<string, unknown>>) : []);
    const item = pick('created')[0] ?? pick('duplicated')[0];
    if (!item) {
      const rejected = pick('rejected')[0];
      const reason =
        (typeof rejected?.reason === 'string' && rejected.reason) ||
        (typeof rejected?.message === 'string' && rejected.message) ||
        'Mono rechazó la creación de la llave';
      throw new AppError('VALIDATION_ERROR', reason, { provider: 'mono', rejected: rejected ?? null });
    }
    return LiveMonoGateway.toCollection(item);
  }

  async getCollection(collectionId: string): Promise<MonoCollection | null> {
    const { status, data } = await this.request('GET', `/api/v1/collections/${encodeURIComponent(collectionId)}`, {
      allowNotFound: true,
    });
    if (status === 404 || !data || typeof data !== 'object') return null;
    return LiveMonoGateway.toCollection(data as Record<string, unknown>);
  }

  async listCollectionAttempts(collectionId: string): Promise<MonoCollectionAttempt[]> {
    const out: MonoCollectionAttempt[] = [];
    for (let page = 1; page <= 20; page++) {
      const { data } = await this.request(
        'GET',
        `/api/v1/collections/${encodeURIComponent(collectionId)}/attempts?page_size=50&page_number=${page}`,
      );
      const d = (data ?? {}) as Record<string, unknown>;
      const list = Array.isArray(d.attempts) ? (d.attempts as Array<Record<string, unknown>>) : [];
      for (const a of list) {
        const payer = (a.payer ?? null) as Record<string, unknown> | null;
        const amount = (a.amount ?? null) as Record<string, unknown> | null;
        const pick = (...vals: unknown[]) => {
          for (const v of vals) {
            if (typeof v === 'string' && v.trim()) return v.trim();
            if (typeof v === 'number' && Number.isFinite(v)) return String(v);
          }
          return null;
        };
        out.push({
          attemptId: String(a.id ?? ''),
          collectionId: String(a.collection_id ?? collectionId),
          state: typeof a.state === 'string' ? a.state : 'unknown',
          amountMinor: BigInt(Math.round(Number(amount?.amount ?? 0))),
          payerName: pick(payer?.full_name, payer?.name, a.payer_name),
          payerDocument: pick(payer?.document_number, payer?.document, payer?.tax_id, a.payer_document),
          keyValue: typeof a.key_value === 'string' ? a.key_value : null,
          endToEndId: pick(a.end_to_end_id, a.endToEndId, a.end_to_end, a.reference_id),
          raw: a,
        });
      }
      const pg = (d.pagination ?? {}) as Record<string, unknown>;
      if (list.length === 0 || Number(pg.total_pages ?? 1) <= page) break;
    }
    return out;
  }

  private static toCollectionQr(item: Record<string, unknown>): MonoCollectionQr {
    const amount = (item.amount ?? null) as Record<string, unknown> | null;
    const rawAmt = amount?.amount;
    const amountMinor =
      rawAmt !== undefined && rawAmt !== null && Number.isFinite(Number(rawAmt)) && Number(rawAmt) > 0
        ? BigInt(Math.round(Number(rawAmt)))
        : null;
    return {
      id: String(item.id ?? ''),
      state: typeof item.state === 'string' ? item.state : 'active',
      usageMode: item.usage_mode === 'single_use' ? 'single_use' : 'multiple_use',
      amountMinor,
      imageDataUrl: typeof item.image === 'string' ? item.image : null,
      expiresAt: typeof item.expires_at === 'string' ? item.expires_at : null,
      raw: item,
    };
  }

  async createCollectionQr(
    collectionId: string,
    input: {
      usageMode: 'multiple_use' | 'single_use';
      amountMinor?: bigint;
      expirationSeconds?: number;
    },
  ): Promise<MonoCollectionQr> {
    const body: Record<string, unknown> = { usage_mode: input.usageMode };
    if (input.amountMinor && input.amountMinor > 0n) {
      body.amount = { amount: Number(input.amountMinor), currency: 'COP' };
    }
    if (input.usageMode === 'single_use') {
      body.expiration_seconds = Math.min(Math.max(input.expirationSeconds ?? 86_400, 60), 30 * 86_400);
    } else if (input.expirationSeconds) {
      body.expiration_seconds = input.expirationSeconds;
    }
    const { data } = await this.request('POST', `/api/v1/collections/${encodeURIComponent(collectionId)}/qr`, { body });
    return LiveMonoGateway.toCollectionQr((data ?? {}) as Record<string, unknown>);
  }

  async listCollectionQrs(collectionId: string): Promise<MonoCollectionQr[]> {
    const { data } = await this.request('GET', `/api/v1/collections/${encodeURIComponent(collectionId)}/qr`);
    const d = (data ?? {}) as Record<string, unknown>;
    const list = Array.isArray(d.qr) ? (d.qr as Array<Record<string, unknown>>) : [];
    return list.map((q) => LiveMonoGateway.toCollectionQr(q));
  }

  async disableCollection(collectionId: string): Promise<void> {
    await this.request('PATCH', `/api/v1/collections/${encodeURIComponent(collectionId)}`, {
      body: { enabled: false },
    });
  }
}
