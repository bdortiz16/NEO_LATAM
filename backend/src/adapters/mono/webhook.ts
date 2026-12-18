import { createHmac, timingSafeEqual } from 'node:crypto';
import type { MonoTransferState } from '../../ports/index.js';

/** Tolerancia anti-replay para el timestamp `t=` de `Mono-Signature`. */
export const MONO_WEBHOOK_TOLERANCE_MS = 5 * 60 * 1000;

export interface MonoSignatureOptions {
  /** Reloj inyectable (tests). Por defecto `Date.now()`. */
  nowMs?: number;
  toleranceMs?: number;
}

/** Interpreta `t=` como epoch en segundos, epoch en milisegundos o fecha ISO. `null` si no es interpretable. */
function parseSignatureTimestampMs(raw: string): number | null {
  const v = raw.trim();
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return n >= 1e11 ? n : n * 1000;
  }
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Verifica el header `Mono-Signature` (HMAC-SHA256) sobre el cuerpo crudo del webhook.
 * Soporta formatos:
 *  - `<hex>`
 *  - `sha256=<hex>`
 *  - `v1=<hex>` o `t=<timestamp>,v1=<hex>` (verifica `rawBody` y `${t}.${rawBody}`; con `t=` rechaza si |now - t| > 5 min)
 */
export function verifyMonoWebhookSignature(
  secret: string | ReadonlyArray<string | undefined> | undefined,
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined,
  opts: MonoSignatureOptions = {},
): boolean {
  // Varios secretos: el mismo endpoint recibe webhooks de Mono producción y de Mono sandbox,
  // y cada ambiente firma con su propio secreto.
  if (Array.isArray(secret)) {
    const unique = [...new Set(secret.map((s) => s?.trim()).filter((s): s is string => Boolean(s)))];
    return unique.some((s) => verifyMonoWebhookSignature(s, rawBody, signatureHeader, opts));
  }
  const cleanSecret = (secret as string | undefined)?.trim();
  if (!cleanSecret || !rawBody || !signatureHeader) return false;
  const header = signatureHeader.trim();
  if (!header) return false;

  const candidates: Array<{ sigHex: string; payload: Buffer }> = [];

  if (/^(t|v1|sha256|hmac-sha256)=/i.test(header) || header.includes(',')) {
    const parts = header.split(',').map((p) => p.trim());
    let timestamp: string | null = null;
    const sigs: string[] = [];
    for (const part of parts) {
      const idx = part.indexOf('=');
      if (idx <= 0) continue;
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      if (k === 't') timestamp = v;
      if (k === 'v1' || k === 'sha256' || k === 'hmac-sha256') sigs.push(v);
    }
    // Anti-replay: si la firma trae timestamp `t=`, debe estar dentro de ±5 min. Sin timestamp se mantiene compatibilidad.
    if (timestamp !== null) {
      const tsMs = parseSignatureTimestampMs(timestamp);
      const nowMs = opts.nowMs ?? Date.now();
      if (tsMs === null || Math.abs(nowMs - tsMs) > (opts.toleranceMs ?? MONO_WEBHOOK_TOLERANCE_MS)) return false;
    }
    for (const sigHex of sigs) {
      if (timestamp) {
        candidates.push({
          sigHex,
          payload: Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]),
        });
      }
      candidates.push({ sigHex, payload: rawBody });
    }
  } else {
    candidates.push({ sigHex: header, payload: rawBody });
  }

  for (const c of candidates) {
    const expected = createHmac('sha256', cleanSecret).update(c.payload).digest();
    let given: Buffer | null = null;
    if (/^[0-9a-fA-F]+$/.test(c.sigHex) && c.sigHex.length % 2 === 0) {
      given = Buffer.from(c.sigHex, 'hex');
    } else if (/^[A-Za-z0-9+/]+={0,2}$/.test(c.sigHex)) {
      given = Buffer.from(c.sigHex, 'base64');
    }
    if (given && given.length === expected.length && timingSafeEqual(given, expected)) {
      return true;
    }
  }
  return false;
}

const VALID_STATES = new Set<MonoTransferState>([
  'created',
  'processing',
  'target_resolved',
  'held',
  'sent_to_breb_provider',
  'successful',
  'failed',
  'canceled',
  'reversed',
  'reapplied',
]);

export function normalizeMonoTransferState(raw?: string | null): MonoTransferState {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (s === 'sent') return 'sent_to_breb_provider';
  if (VALID_STATES.has(s as MonoTransferState)) return s as MonoTransferState;
  return 'unknown';
}

export type ParsedMonoWebhook =
  | {
      kind: 'outgoing_transfer';
      eventName: string;
      transferId: string | null;
      externalId: string | null;
      state: MonoTransferState;
      failureReason: string | null;
      raw: unknown;
    }
  | {
      kind: 'target_resolution';
      eventName: string;
      targetId: string | null;
      resolutionState: 'created' | 'resolved' | 'failed' | 'unknown';
      failureReason: string | null;
      raw: unknown;
    }
  | {
      kind: 'collection';
      eventName: string;
      /** ID de la collection (bbcol_…). */
      collectionId: string | null;
      /** ID del intento de pago (bbcolat_…), en eventos de attempts. */
      attemptId: string | null;
      externalId: string | null;
      state: string | null;
      amountMinor: number | null;
      raw: unknown;
    }
  | {
      kind: 'unknown';
      eventName: string;
      raw: unknown;
    };

export function parseMonoWebhookEvent(payload: unknown): ParsedMonoWebhook {
  if (!payload || typeof payload !== 'object') {
    return { kind: 'unknown', eventName: '', raw: payload };
  }
  const p = payload as Record<string, unknown>;
  const eventName = String(p.event ?? p.type ?? p.event_type ?? '').trim().toLowerCase();
  const data = (p.data && typeof p.data === 'object' ? p.data : p) as Record<string, unknown>;

  const dataId = typeof data.id === 'string' ? data.id : '';
  if (eventName.startsWith('collection') || dataId.startsWith('bbcol')) {
    const isAttempt = eventName.includes('attempt') || dataId.startsWith('bbcolat_');
    const collectionObj = data.collection && typeof data.collection === 'object' ? (data.collection as Record<string, unknown>) : null;
    const amountObj = (data.amount ?? data.paid_amount) as Record<string, unknown> | number | undefined;
    const amountMinor =
      typeof amountObj === 'number' ? amountObj : typeof amountObj?.amount === 'number' ? (amountObj.amount as number) : null;
    return {
      kind: 'collection',
      eventName,
      collectionId:
        (typeof data.collection_id === 'string' && data.collection_id) ||
        (typeof collectionObj?.id === 'string' && collectionObj.id) ||
        (!isAttempt && dataId) ||
        null,
      attemptId: (typeof data.attempt_id === 'string' && data.attempt_id) || (isAttempt && dataId) || null,
      externalId:
        (typeof data.external_id === 'string' && data.external_id) ||
        (typeof collectionObj?.external_id === 'string' && collectionObj.external_id) ||
        null,
      state: typeof data.state === 'string' ? data.state : null,
      amountMinor,
      raw: payload,
    };
  }

  if (eventName.startsWith('outgoing_transfer.') || data.object === 'outgoing_transfer' || typeof data.external_id === 'string') {
    const suffix = eventName.startsWith('outgoing_transfer.') ? eventName.slice('outgoing_transfer.'.length) : null;
    const state = normalizeMonoTransferState(
      (typeof data.state === 'string' && data.state) || (typeof data.status === 'string' && data.status) || suffix,
    );
    const errObj = data.error && typeof data.error === 'object' ? (data.error as Record<string, unknown>) : null;
    const failureReason =
      (typeof data.state_reason === 'string' && data.state_reason) ||
      (typeof data.failure_reason === 'string' && data.failure_reason) ||
      (typeof data.error_code === 'string' && data.error_code) ||
      (typeof errObj?.code === 'string' && errObj.code) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      (typeof data.reason === 'string' && data.reason) ||
      null;

    return {
      kind: 'outgoing_transfer',
      eventName,
      transferId: typeof data.id === 'string' ? data.id : typeof data.transfer_id === 'string' ? data.transfer_id : null,
      externalId: typeof data.external_id === 'string' ? data.external_id : null,
      state,
      failureReason,
      raw: payload,
    };
  }

  if (eventName.startsWith('target_resolution.') || eventName.startsWith('target.')) {
    const suffix = eventName.split('.').pop() ?? '';
    const resolutionState =
      suffix === 'created' || suffix === 'resolved' || suffix === 'failed'
        ? suffix
        : data.state === 'resolved' || data.state === 'failed' || data.state === 'created'
          ? (data.state as 'created' | 'resolved' | 'failed')
          : 'unknown';
    const errObj = data.error && typeof data.error === 'object' ? (data.error as Record<string, unknown>) : null;
    const failureReason =
      (typeof data.state_reason === 'string' && data.state_reason) ||
      (typeof data.failure_reason === 'string' && data.failure_reason) ||
      (typeof data.error_code === 'string' && data.error_code) ||
      (typeof errObj?.code === 'string' && errObj.code) ||
      (typeof errObj?.message === 'string' && errObj.message) ||
      (typeof data.reason === 'string' && data.reason) ||
      null;
    const targetObj = data.target && typeof data.target === 'object' ? (data.target as Record<string, unknown>) : null;

    return {
      kind: 'target_resolution',
      eventName,
      targetId: typeof data.target_id === 'string' ? data.target_id : typeof targetObj?.id === 'string' ? targetObj.id : null,
      resolutionState,
      failureReason,
      raw: payload,
    };
  }

  return { kind: 'unknown', eventName, raw: payload };
}
