import { isAppError } from './errors.js';

/** Motivo con el que se deja una transacción `pending` cuando el resultado del proveedor es AMBIGUO. */
export const AMBIGUOUS_PROVIDER_REASON = 'ambiguous_provider_error';

/** Tras este tiempo sin poder confirmar el resultado en el proveedor se marca para revisión manual (sin liberar fondos). */
export const AMBIGUOUS_REVIEW_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * ¿El error del proveedor es un rechazo DEFINITIVO (el pago NO se ejecutó y no se ejecutará)?
 *
 * Solo se considera definitivo un rechazo de validación del proveedor (HTTP 400/422 → `VALIDATION_ERROR`)
 * o una llave Bre-B inexistente (se detecta ANTES de enviar el pago). Todo lo demás — timeout, error de red,
 * 5xx, 409 de idempotencia, respuesta inesperada, errores no tipados — es AMBIGUO: el pago pudo haberse
 * ejecutado, por lo que NO se debe liberar la retención (dinero gratis) hasta conciliar con el proveedor.
 */
export function isDefinitiveProviderRejection(err: unknown): boolean {
  if (!isAppError(err)) return false;
  if (err.code === 'BREB_ALIAS_NOT_FOUND') return true;
  if (err.code !== 'VALIDATION_ERROR') return false;
  const status = (err.details as { status?: unknown } | undefined)?.status;
  // Sin status: validación local previa al envío (p. ej. falta target_id) → nada salió hacia el proveedor.
  if (typeof status !== 'number') return true;
  return status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 425 && status !== 429;
}

export const isAmbiguousProviderError = (err: unknown): boolean => !isDefinitiveProviderRejection(err);
