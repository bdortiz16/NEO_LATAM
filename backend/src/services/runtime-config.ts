import { z } from 'zod';
import { LimitsConfigSchema, type LimitsConfig } from '../config.js';
import type { CustomerControl } from '../domain/admin.js';
import { AppError } from '../lib/errors.js';
import type { ServiceDeps } from './deps.js';

/**
 * Configuración editable en caliente desde el portal admin (tabla `settings`).
 * Si no hay valor guardado se usan los valores de entorno (config.ts).
 */

export const FxSettingsSchema = z.object({
  spreadBps: z.number().int().min(0).max(5000),
  feeBps: z.number().int().min(0).max(5000),
  minFeeMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  minAmountMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  maxAmountMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  enabled: z.boolean(),
  /** Tasa fija manual BRL → COP (COP por 1 BRL). Null/vacío = usa la tasa real de mercado por API menos el spread. */
  manualBrlToCopRate: z.number().positive().max(100_000).nullable().optional(),
  /** Tasa fija manual PEN → COP (COP por 1 Sol peruano). Null/vacío = usa la tasa real de mercado por API menos el spread. */
  manualPenToCopRate: z.number().positive().max(100_000).nullable().optional(),
});
export type FxSettings = z.infer<typeof FxSettingsSchema>;

export interface Versioned<T> {
  value: T;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const FX_KEY = 'fx.COP/BRL';
const LIMITS_KEY = 'limits';

export async function getFxSettings(d: ServiceDeps): Promise<Versioned<FxSettings>> {
  const rec = await d.repos.settings.get<FxSettings>(FX_KEY);
  if (rec) {
    return {
      value: {
        ...rec.value,
        manualBrlToCopRate: rec.value.manualBrlToCopRate ?? null,
        manualPenToCopRate: rec.value.manualPenToCopRate ?? null,
      },
      updatedAt: rec.updatedAt,
      updatedBy: rec.updatedBy,
    };
  }
  return {
    value: {
      spreadBps: d.config.FX_SPREAD_BPS,
      feeBps: d.config.CONVERSION_FEE_BPS,
      minFeeMinor: d.config.CONVERSION_FEE_MIN_MINOR,
      minAmountMinor: 0,
      maxAmountMinor: null,
      enabled: true,
      manualBrlToCopRate: null,
      manualPenToCopRate: null,
    },
    updatedAt: null,
    updatedBy: null,
  };
}

export async function setFxSettings(d: ServiceDeps, value: FxSettings, updatedBy: string): Promise<void> {
  await d.repos.settings.set({ key: FX_KEY, value: FxSettingsSchema.parse(value), updatedAt: d.clock.now(), updatedBy });
}

export async function getLimitsConfig(d: ServiceDeps): Promise<Versioned<LimitsConfig>> {
  const rec = await d.repos.settings.get<LimitsConfig>(LIMITS_KEY);
  if (rec) return { value: rec.value, updatedAt: rec.updatedAt, updatedBy: rec.updatedBy };
  return { value: d.config.limits, updatedAt: null, updatedBy: null };
}

export async function setLimitsConfig(d: ServiceDeps, value: LimitsConfig, updatedBy: string): Promise<void> {
  await d.repos.settings.set({ key: LIMITS_KEY, value: LimitsConfigSchema.parse(value), updatedAt: d.clock.now(), updatedBy });
}

// ── Estado del cliente (congelado / overrides) ──

export async function getCustomerControl(d: ServiceDeps, userId: string): Promise<CustomerControl> {
  return (
    (await d.repos.customerControls.get(userId)) ?? {
      userId,
      status: 'active',
      frozenAt: null,
      frozenReason: null,
      limitOverrides: [],
      heldDepositTxnIds: [],
      updatedAt: d.clock.now(),
    }
  );
}

export async function isFrozen(d: ServiceDeps, userId: string): Promise<boolean> {
  return (await d.repos.customerControls.get(userId))?.status === 'frozen';
}

/** 403 ACCOUNT_FROZEN si cumplimiento congeló la cuenta (bloquea login, envíos y conversiones). */
export async function assertNotFrozen(d: ServiceDeps, userId: string): Promise<void> {
  if (await isFrozen(d, userId)) {
    throw new AppError('ACCOUNT_FROZEN', 'Tu cuenta está temporalmente bloqueada. Contacta a soporte de Neo.');
  }
}

// ── Ruteo de proveedores PIX (BRL) · cambio en caliente desde el portal admin ──

export type PixProviderId = 'foxbit' | 'ia2pay';

export const PixRoutingSchema = z.object({
  /** Proveedor que atiende los cobros PIX de Recaudadores (Personas siempre usa Ia2Pay). */
  collectorProvider: z.enum(['foxbit', 'ia2pay']),
  /** Proveedor pausado (p. ej. bloqueado o en mantenimiento): no recibe operaciones nuevas. */
  paused: z.object({ foxbit: z.boolean(), ia2pay: z.boolean() }),
  /** Fin de la ventana de mantenimiento (ISO). Pasada esa hora el servicio se reanuda solo. */
  maintenanceUntil: z.string().datetime().nullable(),
  maintenanceMessage: z.string().max(300).nullable(),
});
export type PixRouting = z.infer<typeof PixRoutingSchema>;

const PIX_ROUTING_KEY = 'providers.brl_pix';

export const DEFAULT_PIX_ROUTING: PixRouting = {
  collectorProvider: 'foxbit',
  paused: { foxbit: false, ia2pay: false },
  maintenanceUntil: null,
  maintenanceMessage: null,
};

export const DEFAULT_MAINTENANCE_MESSAGE =
  'Estamos realizando un mantenimiento programado en los cobros PIX. Vuelve a intentarlo en unos minutos.';

export async function getPixRouting(d: ServiceDeps): Promise<Versioned<PixRouting> & { maintenanceActive: boolean }> {
  const rec = await d.repos.settings.get<PixRouting>(PIX_ROUTING_KEY);
  const value: PixRouting = rec
    ? {
        collectorProvider: rec.value.collectorProvider === 'ia2pay' ? 'ia2pay' : 'foxbit',
        paused: { foxbit: Boolean(rec.value.paused?.foxbit), ia2pay: Boolean(rec.value.paused?.ia2pay) },
        maintenanceUntil: rec.value.maintenanceUntil ?? null,
        maintenanceMessage: rec.value.maintenanceMessage ?? null,
      }
    : DEFAULT_PIX_ROUTING;
  const maintenanceActive = value.maintenanceUntil !== null && new Date(value.maintenanceUntil).getTime() > d.clock.now().getTime();
  return { value, updatedAt: rec?.updatedAt ?? null, updatedBy: rec?.updatedBy ?? null, maintenanceActive };
}

export async function setPixRouting(d: ServiceDeps, value: PixRouting, updatedBy: string): Promise<void> {
  await d.repos.settings.set({ key: PIX_ROUTING_KEY, value: PixRoutingSchema.parse(value), updatedAt: d.clock.now(), updatedBy });
}

/**
 * Devuelve el proveedor PIX activo para la audiencia o lanza un error de mantenimiento
 * (visible tal cual en las apps) si hay ventana de mantenimiento o el proveedor está pausado.
 * Personas siempre usa Ia2Pay; Recaudadores usa el proveedor elegido en el portal admin.
 */
export async function resolvePixProvider(d: ServiceDeps, audience: 'person' | 'collector'): Promise<PixProviderId> {
  const routing = await getPixRouting(d);
  const provider: PixProviderId = audience === 'person' ? 'ia2pay' : routing.value.collectorProvider;
  if (routing.maintenanceActive || routing.value.paused[provider]) {
    throw new AppError(
      'PROVIDER_ERROR',
      routing.value.maintenanceMessage?.trim() || DEFAULT_MAINTENANCE_MESSAGE,
      { maintenance: true, until: routing.value.maintenanceUntil, provider },
    );
  }
  return provider;
}
