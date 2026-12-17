/**
 * Capa de abstracción de proveedores y configuración por país.
 *
 * Separa completamente:
 * - PERSONAS: Ia2Pay (BR PIX) + Culqi (PE) + Mono (CO Bre-B) + Sumsub (KYC) — sin cambios.
 * - EMPRESAS y RECAUDADORES: Foxbit Partners v3 (BR PIX + KYC) + Culqi (PE) + Dispersor COP nuevo (por definir).
 *
 * Permite cambiar un proveedor en el backend sin modificar la app de iOS ni la web.
 */

export type AccountType = 'person' | 'business' | 'collector';

export type SupportedCountryCode = 'BR' | 'PE' | 'CL' | 'MX' | 'CO';

export type CollectionCurrency = 'BRL' | 'PEN' | 'CLP' | 'MXN' | 'COP';

export type CollectionMethod = 'pix' | 'yape_plin' | 'card' | 'breb' | 'unconfigured';

export type ProviderId =
  | 'ia2pay'
  | 'foxbit'
  | 'culqi'
  | 'mono'
  | 'coinsenda'
  | 'sumsub'
  | 'unconfigured';

export interface CountryCollectionConfig {
  countryCode: SupportedCountryCode;
  nameEs: string;
  namePt: string;
  currency: CollectionCurrency;
  enabled: boolean;
  collectionProvider: ProviderId;
  collectionMethod: CollectionMethod;
  /** Par de conversión automática hacia COP (ej. BRL_COP, PEN_COP). */
  swapPair: `${CollectionCurrency}_COP`;
  /** Indica si el país exige que el pagador sea el mismo titular del sub-member (ej. Foxbit PIX Brasil). */
  requiresSameTitularPayer: boolean;
  notes?: string;
}

/**
 * Contrato de dispersión en COP exclusivo para EMPRESAS.
 * NUNCA se enruta a Mono (Mono queda exclusivo para Personas).
 */
export interface CopDispersorPayoutInput {
  idempotencyKey: string;
  companyUserId: string;
  amountMinor: bigint;
  destinationAccount: string;
  destinationHolderName: string;
  reference: string;
  /** Canal de salida (Bre-B por llave o ACH a cuenta bancaria). */
  rail?: 'breb' | 'ach';
  destinationBank?: string;
  destinationAccountType?: 'savings' | 'checking';
  destinationDocumentType?: string;
  destinationDocumentNumber?: string;
}

export interface CopDispersorPayoutResult {
  provider: ProviderId;
  providerReference: string;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  failureReason?: string | null;
}

export interface CopDispersorProvider {
  readonly providerId: ProviderId;
  readonly configured: boolean;
  disperseCop(input: CopDispersorPayoutInput): Promise<CopDispersorPayoutResult>;
}

/**
 * Stub seguro mientras se define el dispersor COP para Empresas.
 * Garantiza que ninguna dispersión empresarial caiga por accidente en Mono.
 */
export class UnconfiguredCopDispersorProvider implements CopDispersorProvider {
  readonly providerId: ProviderId = 'unconfigured';
  readonly configured = false;

  async disperseCop(_input: CopDispersorPayoutInput): Promise<CopDispersorPayoutResult> {
    return {
      provider: 'unconfigured',
      providerReference: '',
      status: 'failed',
      failureReason: 'Dispersor COP para empresas aún no configurado',
    };
  }
}

/**
 * Trazabilidad de tramos de una operación multi-proveedor (cobro → swap → dispersión COP).
 * Permite conciliación exacta y reintento sin pérdida ni duplicación si algún tramo falla.
 */
export type OperationLegStatus = 'pending' | 'processing' | 'completed' | 'failed';

export interface OperationLegTrace {
  leg: 'collection' | 'internal_sweep' | 'swap' | 'cop_dispersion';
  provider: ProviderId;
  providerReference: string | null;
  status: OperationLegStatus;
  failureReason?: string | null;
  updatedAt: Date;
}
