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
  /** Tasa fija manual BRL → COP para Personas (COP por 1 BRL). Null/vacío = tasa de mercado menos spread. */
  manualBrlToCopRate: z.number().positive().max(100_000).nullable().optional(),
  /** Tasa fija manual PEN → COP (COP por 1 Sol peruano). Null/vacío = tasa de mercado menos spread. */
  manualPenToCopRate: z.number().positive().max(100_000).nullable().optional(),
  /** Tasa fija manual BRL → COP exclusiva para Empresas y Recaudadores. Null = hereda la configuración general. */
  businessManualBrlToCopRate: z.number().positive().max(100_000).nullable().optional(),
  /** Spread exclusivo para Empresas/Recaudadores en bps (100 = 1%). Null = hereda `spreadBps`. */
  businessSpreadBps: z.number().int().min(0).max(5000).nullable().optional(),
});
export type FxSettings = z.infer<typeof FxSettingsSchema>;

export const TransferFeeRuleSchema = z
  .object({
    /** 'none' = $0 (sin costo), 'fixed' = monto fijo COP, 'percent' = porcentaje en bps (100 bps = 1%). */
    mode: z.enum(['none', 'fixed', 'percent']),
    /** Valor fijo en centavos COP (ej. 150000 = $1.500 COP). */
    fixedMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    /** Porcentaje en basis points (ej. 50 = 0.50%, máx 2000 = 20%). */
    percentBps: z.number().int().min(0).max(2000),
    /** Tope mínimo opcional en centavos COP cuando mode === 'percent'. */
    minFeeMinor: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
    /** Tope máximo opcional en centavos COP cuando mode === 'percent'. Null = sin tope. */
    maxFeeMinor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().default(null),
  })
  .refine(
    (v) => v.maxFeeMinor === null || v.maxFeeMinor >= v.minFeeMinor,
    'El tope máximo de comisión debe ser mayor o igual al mínimo',
  );
export type TransferFeeRule = z.infer<typeof TransferFeeRuleSchema>;

export const TransferFeesSettingsSchema = z.object({
  personas: TransferFeeRuleSchema,
  empresas: TransferFeeRuleSchema,
});
export type TransferFeesSettings = z.infer<typeof TransferFeesSettingsSchema>;

export const DEFAULT_TRANSFER_FEE_RULE: TransferFeeRule = {
  mode: 'none',
  fixedMinor: 0,
  percentBps: 0,
  minFeeMinor: 0,
  maxFeeMinor: null,
};

export const DEFAULT_TRANSFER_FEES: TransferFeesSettings = {
  personas: { ...DEFAULT_TRANSFER_FEE_RULE },
  empresas: { ...DEFAULT_TRANSFER_FEE_RULE },
};

/** Calcula el costo de una transferencia saliente en centavos COP según la regla activa. */
export function computeTransferFeeMinor(amountMinor: bigint, rule: TransferFeeRule): bigint {
  if (amountMinor <= 0n || rule.mode === 'none') return 0n;
  if (rule.mode === 'fixed') return BigInt(Math.max(0, Math.round(rule.fixedMinor)));
  let fee = (amountMinor * BigInt(rule.percentBps) + 5_000n) / 10_000n;
  const minFee = BigInt(Math.max(0, Math.round(rule.minFeeMinor ?? 0)));
  if (fee < minFee) fee = minFee;
  if (rule.maxFeeMinor !== null && rule.maxFeeMinor !== undefined) {
    const maxFee = BigInt(Math.max(0, Math.round(rule.maxFeeMinor)));
    if (fee > maxFee) fee = maxFee;
  }
  return fee;
}

export interface Versioned<T> {
  value: T;
  updatedAt: Date | null;
  updatedBy: string | null;
}

const FX_KEY = 'fx.COP/BRL';
const LIMITS_KEY = 'limits';
const TRANSFER_FEES_KEY = 'fees.transfers';

export async function getFxSettings(d: ServiceDeps): Promise<Versioned<FxSettings>> {
  const rec = await d.repos.settings.get<FxSettings>(FX_KEY);
  if (rec) {
    return {
      value: {
        ...rec.value,
        manualBrlToCopRate: rec.value.manualBrlToCopRate ?? null,
        manualPenToCopRate: rec.value.manualPenToCopRate ?? null,
        businessManualBrlToCopRate: rec.value.businessManualBrlToCopRate ?? null,
        businessSpreadBps: rec.value.businessSpreadBps ?? null,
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
      businessManualBrlToCopRate: null,
      businessSpreadBps: null,
    },
    updatedAt: null,
    updatedBy: null,
  };
}

export async function setFxSettings(d: ServiceDeps, value: FxSettings, updatedBy: string): Promise<void> {
  await d.repos.settings.set({ key: FX_KEY, value: FxSettingsSchema.parse(value), updatedAt: d.clock.now(), updatedBy });
}

export async function getTransferFeesSettings(d: ServiceDeps): Promise<Versioned<TransferFeesSettings>> {
  const rec = await d.repos.settings.get<TransferFeesSettings>(TRANSFER_FEES_KEY);
  if (rec) {
    const norm = (r?: Partial<TransferFeeRule>): TransferFeeRule => ({
      mode: r?.mode === 'fixed' || r?.mode === 'percent' ? r.mode : 'none',
      fixedMinor: typeof r?.fixedMinor === 'number' && r.fixedMinor >= 0 ? Math.round(r.fixedMinor) : 0,
      percentBps: typeof r?.percentBps === 'number' && r.percentBps >= 0 ? Math.round(r.percentBps) : 0,
      minFeeMinor: typeof r?.minFeeMinor === 'number' && r.minFeeMinor >= 0 ? Math.round(r.minFeeMinor) : 0,
      maxFeeMinor: typeof r?.maxFeeMinor === 'number' && r.maxFeeMinor > 0 ? Math.round(r.maxFeeMinor) : null,
    });
    return {
      value: { personas: norm(rec.value?.personas), empresas: norm(rec.value?.empresas) },
      updatedAt: rec.updatedAt,
      updatedBy: rec.updatedBy,
    };
  }
  const envFee = d.config.TRANSFER_FEE_MINOR;
  return {
    value: {
      personas: envFee > 0 ? { ...DEFAULT_TRANSFER_FEE_RULE, mode: 'fixed', fixedMinor: envFee } : { ...DEFAULT_TRANSFER_FEE_RULE },
      empresas: { ...DEFAULT_TRANSFER_FEE_RULE },
    },
    updatedAt: null,
    updatedBy: null,
  };
}

export async function setTransferFeesSettings(
  d: ServiceDeps,
  value: TransferFeesSettings,
  updatedBy: string,
): Promise<void> {
  await d.repos.settings.set({
    key: TRANSFER_FEES_KEY,
    value: TransferFeesSettingsSchema.parse(value),
    updatedAt: d.clock.now(),
    updatedBy,
  });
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

/** Impide que la cuenta aislada de Apple App Review invoque proveedores reales o mueva fondos productivos. */
export function assertNotAppReviewAccount(
  user: { isAppReviewAccount?: boolean },
  action = 'esta operación',
): void {
  if (user.isAppReviewAccount) {
    throw new AppError(
      'FORBIDDEN',
      `La cuenta de revisión de App Store está en modo de evaluación seguro y no ejecuta ${action} con fondos reales.`,
      { code: 'APP_REVIEW_SANDBOX_ONLY' },
    );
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
  const rawUntil = rec?.value.maintenanceUntil as unknown;
  const maintenanceUntil =
    rawUntil instanceof Date ? rawUntil.toISOString() : typeof rawUntil === 'string' ? rawUntil : null;
  // En producción, si Foxbit no tiene credenciales reales (modo mock) y Ia2Pay sí está live,
  // nunca enrutar Recaudadores a Foxbit mock (evita sub-cuentas FBM ficticias y enlaces kyc.sandbox.foxbit.com.br rotos).
  const foxbitUnavailableInProd =
    d.config.NODE_ENV === 'production' && d.foxbit.isMock && Boolean(d.ia2pay);
  const configuredProvider: PixProviderId = rec
    ? rec.value.collectorProvider === 'ia2pay'
      ? 'ia2pay'
      : 'foxbit'
    : DEFAULT_PIX_ROUTING.collectorProvider;
  const value: PixRouting = rec
    ? {
        collectorProvider: foxbitUnavailableInProd ? 'ia2pay' : configuredProvider,
        paused: { foxbit: Boolean(rec.value.paused?.foxbit), ia2pay: Boolean(rec.value.paused?.ia2pay) },
        maintenanceUntil,
        maintenanceMessage: rec.value.maintenanceMessage ?? null,
      }
    : {
        ...DEFAULT_PIX_ROUTING,
        collectorProvider: foxbitUnavailableInProd ? 'ia2pay' : DEFAULT_PIX_ROUTING.collectorProvider,
      };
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
