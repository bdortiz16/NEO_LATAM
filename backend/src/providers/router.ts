import type { AccountType, CountryCollectionConfig, ProviderId, SupportedCountryCode } from './types.js';

/**
 * Registro central de países para Recaudadores / Empresas.
 * - Brasil (BR): Foxbit · PIX (solo desde cuenta personal del recaudador, mismo CPF).
 * - Perú (PE): Culqi · Yape / Plin / Tarjeta.
 * - Chile (CL) y México (MX): estructura lista, deshabilitados hasta definir proveedor.
 */
export const COLLECTOR_COUNTRIES: readonly CountryCollectionConfig[] = [
  {
    countryCode: 'BR',
    nameEs: 'Brasil',
    namePt: 'Brasil',
    currency: 'BRL',
    enabled: true,
    collectionProvider: 'foxbit',
    collectionMethod: 'pix',
    swapPair: 'BRL_COP',
    requiresSameTitularPayer: true,
    notes: 'PIX vía Foxbit Partners (deposit_requests, mismo CPF del recaudador)',
  },
  {
    countryCode: 'PE',
    nameEs: 'Perú',
    namePt: 'Peru',
    currency: 'PEN',
    enabled: true,
    collectionProvider: 'culqi',
    collectionMethod: 'yape_plin',
    swapPair: 'PEN_COP',
    requiresSameTitularPayer: false,
    notes: 'Yape, Plin, billeteras QR y tarjeta vía Culqi',
  },
  {
    countryCode: 'CL',
    nameEs: 'Chile',
    namePt: 'Chile',
    currency: 'CLP',
    enabled: false,
    collectionProvider: 'unconfigured',
    collectionMethod: 'unconfigured',
    swapPair: 'CLP_COP',
    requiresSameTitularPayer: false,
    notes: 'Proveedor y método de cobro por definir',
  },
  {
    countryCode: 'MX',
    nameEs: 'México',
    namePt: 'México',
    currency: 'MXN',
    enabled: false,
    collectionProvider: 'unconfigured',
    collectionMethod: 'unconfigured',
    swapPair: 'MXN_COP',
    requiresSameTitularPayer: false,
    notes: 'Proveedor y método de cobro por definir',
  },
];

export function getCollectorCountryConfig(countryCode: string): CountryCollectionConfig | null {
  const code = countryCode.trim().toUpperCase();
  return COLLECTOR_COUNTRIES.find((c) => c.countryCode === code) ?? null;
}

export interface AccountProviderRouting {
  accountType: AccountType;
  kycProvider: ProviderId;
  brlCollectionProvider: ProviderId;
  penCollectionProvider: ProviderId;
  copPayoutProvider: ProviderId;
}

/**
 * Resuelve explícitamente qué proveedor atiende cada tipo de cuenta.
 * Garantiza aislamiento estricto entre Personas (Ia2Pay/Mono/Sumsub) y Empresas/Recaudadores (Foxbit + Dispersor nuevo).
 */
export function resolveProvidersForAccount(
  accountType: AccountType,
  copDispersorId: ProviderId = 'unconfigured',
): AccountProviderRouting {
  if (accountType === 'person') {
    return {
      accountType: 'person',
      kycProvider: 'sumsub',
      brlCollectionProvider: 'ia2pay',
      penCollectionProvider: 'culqi',
      copPayoutProvider: 'mono',
    };
  }
  return {
    accountType,
    kycProvider: 'foxbit',
    brlCollectionProvider: 'foxbit',
    penCollectionProvider: 'culqi',
    copPayoutProvider: copDispersorId,
  };
}

export function listSupportedCountries(): CountryCollectionConfig[] {
  return COLLECTOR_COUNTRIES.map((c) => ({ ...c }));
}

export function isSupportedCollectorCountry(code: string): code is Exclude<SupportedCountryCode, 'CO'> {
  return ['BR', 'PE', 'CL', 'MX'].includes(code.trim().toUpperCase());
}
