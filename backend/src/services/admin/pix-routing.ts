import { AppError } from '../../lib/errors.js';
import type { ServiceDeps } from '../deps.js';
import {
  getPixRouting,
  setPixRouting,
  type PixProviderId,
  type PixRouting,
} from '../runtime-config.js';
import type { AdminContext, AuditService } from './audit.js';

export interface PixRoutingPatch {
  collectorProvider?: PixProviderId;
  paused?: Partial<Record<PixProviderId, boolean>>;
  /** Minutos de mantenimiento a partir de ahora (0 = terminar mantenimiento). */
  maintenanceMinutes?: number;
  maintenanceMessage?: string | null;
}

/**
 * Cambio en caliente del proveedor PIX (BRL): Personas = Ia2Pay; Recaudadores = Foxbit o Ia2Pay.
 * Permite pausar un proveedor y abrir una ventana de mantenimiento (p. ej. 30 min) con un solo botón.
 */
export class PixRoutingService {
  onUpdated?: (routing: PixRouting) => void;

  constructor(
    private readonly d: ServiceDeps,
    private readonly audit: AuditService,
  ) {}

  async get() {
    const r = await getPixRouting(this.d);
    return {
      collectorProvider: r.value.collectorProvider,
      personProvider: 'ia2pay' as const,
      paused: r.value.paused,
      maintenance: {
        active: r.maintenanceActive,
        until: r.maintenanceActive ? r.value.maintenanceUntil : null,
        message: r.value.maintenanceMessage,
      },
      configured: {
        ia2pay: Boolean(this.d.ia2pay),
        foxbit: !this.d.foxbit.isMock || this.d.config.NODE_ENV !== 'production',
      },
      updatedAt: r.updatedAt?.toISOString() ?? null,
      updatedBy: r.updatedBy,
    };
  }

  async update(ctx: AdminContext, patch: PixRoutingPatch, reason: string) {
    const before = (await getPixRouting(this.d)).value;
    const next: PixRouting = { ...before, paused: { ...before.paused } };

    if (patch.collectorProvider) {
      if (patch.collectorProvider === 'ia2pay' && !this.d.ia2pay) {
        throw new AppError('VALIDATION_ERROR', 'Ia2Pay no está configurado en este entorno', { field: 'collectorProvider' });
      }
      if (patch.collectorProvider === 'foxbit' && this.d.config.NODE_ENV === 'production' && this.d.foxbit.isMock) {
        throw new AppError('VALIDATION_ERROR', 'Foxbit no tiene credenciales reales configuradas en producción', {
          field: 'collectorProvider',
        });
      }
      next.collectorProvider = patch.collectorProvider;
    }
    if (patch.paused) {
      if (patch.paused.foxbit !== undefined) next.paused.foxbit = patch.paused.foxbit;
      if (patch.paused.ia2pay !== undefined) next.paused.ia2pay = patch.paused.ia2pay;
    }
    if (patch.maintenanceMessage !== undefined) next.maintenanceMessage = patch.maintenanceMessage?.trim() || null;
    if (patch.maintenanceMinutes !== undefined) {
      if (patch.maintenanceMinutes <= 0) {
        next.maintenanceUntil = null;
        next.maintenanceMessage = patch.maintenanceMessage?.trim() || null;
      } else {
        next.maintenanceUntil = new Date(this.d.clock.now().getTime() + patch.maintenanceMinutes * 60_000).toISOString();
      }
    }

    await setPixRouting(this.d, next, ctx.admin.email);
    this.onUpdated?.(next);
    await this.audit.record(ctx, {
      action: 'providers.pix_routing_update',
      targetType: 'provider',
      targetId: 'brl_pix',
      reason,
      before,
      after: next,
    });
    return this.get();
  }
}
