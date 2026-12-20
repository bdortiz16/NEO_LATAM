import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { SignJWT, jwtVerify } from 'jose';
import {
  BUSINESS_API_SCOPES,
  type BrebKey,
  type BusinessApiAgreement,
  type BusinessApiAgreementDeclarations,
  type BusinessApiAgreementQuestionnaire,
  type BusinessApiAuditLog,
  type BusinessApiClient,
  type BusinessApiScope,
  type BusinessApiUseCase,
  type BusinessApiVolumeRange,
  type Transaction,
  type User,
} from '../domain/types.js';
import { newId } from '../lib/clock.js';
import { sha256Hex } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { AMBIGUOUS_PROVIDER_REASON, isDefinitiveProviderRejection } from '../lib/provider-errors.js';
import { BOGOTA_TZ, localDate } from '../lib/time.js';
import type { AdminContext, AuditService } from './admin/audit.js';
import type { AuthService } from './auth.js';
import type { BusinessKeyKind, BusinessService } from './business.js';
import type { DepositService } from './deposits.js';
import { KeyedMutex, type ServiceDeps } from './deps.js';
import type { IdempotencyService } from './idempotency.js';
import type { LedgerService } from './ledger.js';
import { assertNotFrozen, computeTransferFeeMinor, getTransferFeesSettings } from './runtime-config.js';

export const CURRENT_API_TERMS_VERSION = '1.0-2026';
export const API_JWT_AUDIENCE = 'neo-breb-api-v1';
export const API_ACCESS_TOKEN_TTL_SECONDS = 900; // 15 minutos
export const MAX_ACTIVE_CLIENTS_PER_BUSINESS = 10;
export const DEFAULT_MAX_DISBURSEMENT_MINOR = 50_000_000_00n; // $50.000.000 COP por operación
export const DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR = 200_000_000_00n; // $200.000.000 COP diarios
export const HARD_MAX_DISBURSEMENT_MINOR = 500_000_000_00n; // $500.000.000 COP tope absoluto por operación
export const HARD_MAX_DAILY_LIMIT_MINOR = 2_000_000_000_00n; // $2.000.000.000 COP tope absoluto diario

const AUTH_MAX_FAILED_ATTEMPTS = 5;
const AUTH_LOCK_MS = 15 * 60_000;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_READ_PER_MIN = 120;
const RATE_LIMIT_WRITE_PER_MIN = 40;
const RATE_LIMIT_DISPERSE_PER_MIN = 30;
const CREDITOR_ENTITY_NAME = 'XATECH SERVICES S.A.S.';
const CREDITOR_ENTITY_NIT = '901.799.579';
const CREDITOR_ENTITY_DOMICILE = 'Bogotá D.C., República de Colombia';
const PUBLIC_API_BASE_URL = 'https://api.neolatam.com/v1/external';

const USE_CASE_LABELS: Record<BusinessApiUseCase, string> = {
  collections_qr: 'Generación de códigos QR y cobros Bre-B automatizados',
  dispersions_payouts: 'Dispersiones y pagos salientes por Bre-B (proveedores, nómina o clientes)',
  erp_reconciliation: 'Consulta de saldos, movimientos y conciliación contable / ERP',
  marketplace_gateway: 'Integración en plataforma tecnológica, comercio electrónico o pasarela propia',
};

const VOLUME_LABELS: Record<BusinessApiVolumeRange, string> = {
  under_50m: 'Menos de $50.000.000 COP / mes',
  '50m_250m': 'Entre $50.000.000 y $250.000.000 COP / mes',
  '250m_1000m': 'Entre $250.000.000 y $1.000.000.000 COP / mes',
  over_1000m: 'Más de $1.000.000.000 COP / mes',
};

export interface ApiAuthContext {
  user: User & { business: NonNullable<User['business']> };
  client: BusinessApiClient;
  grantedScopes: BusinessApiScope[];
  ip: string;
}

export interface ApiRequestMeta {
  ip: string;
  userAgent: string;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeIp(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (isIP(v4) === 4) return v4;
  }
  return trimmed;
}

function ipv4ToUint32(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0]! << 24) >>> 0) + ((parts[1]! << 16) >>> 0) + ((parts[2]! << 8) >>> 0) + (parts[3]! >>> 0)) >>> 0;
}

function isPrivateOrReservedIp(raw: string): boolean {
  const ip = normalizeIp(raw).toLowerCase();
  const v = isIP(ip);
  if (v === 4) {
    const n = ipv4ToUint32(ip);
    const inRange = (base: string, maskBits: number) => {
      const mask = maskBits === 0 ? 0 : (0xffffffff << (32 - maskBits)) >>> 0;
      return (n & mask) === (ipv4ToUint32(base) & mask);
    };
    return (
      inRange('0.0.0.0', 8) ||
      inRange('10.0.0.0', 8) ||
      inRange('100.64.0.0', 10) ||
      inRange('127.0.0.0', 8) ||
      inRange('169.254.0.0', 16) ||
      inRange('172.16.0.0', 12) ||
      inRange('192.0.0.0', 24) ||
      inRange('192.168.0.0', 16) ||
      inRange('198.18.0.0', 15) ||
      inRange('224.0.0.0', 4) ||
      inRange('240.0.0.0', 4)
    );
  }
  if (v === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true; // ULA fc00::/7
    if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true; // fe80::/10
    if (ip.startsWith('ff')) return true; // multicast
    return false;
  }
  return true;
}

export function validateAllowedIps(entries: string[]): string[] {
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const raw of entries) {
    const item = raw.trim();
    if (!item) continue;
    if (item.includes('/')) {
      const [addr, prefixStr, extra] = item.split('/');
      if (!addr || !prefixStr || extra !== undefined) {
        throw new AppError('VALIDATION_ERROR', `Rango CIDR inválido: ${item}`, { field: 'allowedIps' });
      }
      const normAddr = normalizeIp(addr);
      const prefix = Number(prefixStr);
      if (isIP(normAddr) !== 4 || !Number.isInteger(prefix) || prefix < 8 || prefix > 32) {
        throw new AppError('VALIDATION_ERROR', `Solo se permiten rangos CIDR IPv4 válidos (/8 a /32): ${item}`, {
          field: 'allowedIps',
        });
      }
      const canonical = `${normAddr}/${prefix}`;
      if (!seen.has(canonical)) {
        seen.add(canonical);
        cleaned.push(canonical);
      }
    } else {
      const norm = normalizeIp(item);
      if (isIP(norm) === 0) {
        throw new AppError('VALIDATION_ERROR', `Dirección IP inválida: ${item}`, { field: 'allowedIps' });
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        cleaned.push(norm);
      }
    }
  }
  if (cleaned.length > 20) {
    throw new AppError('VALIDATION_ERROR', 'Máximo 20 IPs o rangos CIDR permitidos por credencial.', { field: 'allowedIps' });
  }
  return cleaned;
}

export function ipMatchesAllowedList(rawIp: string, allowedIps: string[]): boolean {
  if (!allowedIps.length) return true;
  const ip = normalizeIp(rawIp);
  const ipVersion = isIP(ip);
  if (ipVersion === 0) return false;
  for (const rule of allowedIps) {
    if (rule.includes('/')) {
      if (ipVersion !== 4) continue;
      const [base, bitsStr] = rule.split('/');
      const bits = Number(bitsStr);
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      if ((ipv4ToUint32(ip) & mask) === (ipv4ToUint32(base!) & mask)) return true;
    } else if (normalizeIp(rule).toLowerCase() === ip.toLowerCase()) {
      return true;
    }
  }
  return false;
}

export function assertSafeWebhookUrl(rawUrl: string): string {
  let u: URL;
  try {
    u = new URL(rawUrl.trim());
  } catch {
    throw new AppError('VALIDATION_ERROR', 'La URL del webhook no es válida.', { field: 'webhookUrl' });
  }
  if (u.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', 'El webhook debe usar HTTPS obligatorio (https://).', { field: 'webhookUrl' });
  }
  if (u.username || u.password) {
    throw new AppError('VALIDATION_ERROR', 'La URL del webhook no puede contener credenciales incrustadas.', {
      field: 'webhookUrl',
    });
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.localhost')) {
    throw new AppError('VALIDATION_ERROR', 'El host del webhook no puede ser local ni interno.', { field: 'webhookUrl' });
  }
  if (isIP(host) !== 0 && isPrivateOrReservedIp(host)) {
    throw new AppError('VALIDATION_ERROR', 'El webhook no puede apuntar a direcciones IP privadas o reservadas.', {
      field: 'webhookUrl',
    });
  }
  return u.toString();
}

function formatCopPesos(minor: bigint): string {
  const pesos = Number(minor) / 100;
  return new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(pesos);
}

/**
 * Genera el texto íntegro del Contrato Marco de API Bre-B de Neo Empresas (Colombia).
 * Determinista para los mismos datos: el hash SHA-256 validado al firmar garantiza integridad total.
 */
export function buildBusinessApiContractMarkdown(params: {
  legalName: string;
  nit: string;
  companyEmail: string;
  questionnaire: BusinessApiAgreementQuestionnaire;
  termsVersion?: string;
}): string {
  const ver = params.termsVersion ?? CURRENT_API_TERMS_VERSION;
  const q = params.questionnaire;
  const useCaseLines = q.useCases.map((u) => `- ${USE_CASE_LABELS[u]}`).join('\n');

  return [
    `# CONTRATO MARCO DE HABILITACIÓN, ACCESO Y USO DE LA API BRE-B — NEO EMPRESAS`,
    ``,
    `**Versión legal:** ${ver}`,
    `**Proveedor tecnológico:** ${CREDITOR_ENTITY_NAME} (marca comercial **Neo** / **Neo Latam**) · NIT ${CREDITOR_ENTITY_NIT} · Domicilio: ${CREDITOR_ENTITY_DOMICILE}`,
    `**La Empresa Comercio:** ${params.legalName} · NIT ${params.nit} · Correo corporativo: ${params.companyEmail}`,
    `**Firmante autorizado:** ${q.signerName} (${q.signerRole}) · Documento: ${q.signerDocType} ${q.signerDocNumber}`,
    `**Correo técnico y de alertas de seguridad:** ${q.securityEmail}`,
    `**Volumen mensual estimado por API:** ${VOLUME_LABELS[q.estimatedMonthlyVolumeCop]}`,
    ``,
    `**Casos de uso declarados:**`,
    useCaseLines,
    ``,
    `---`,
    ``,
    `## CLÁUSULA PRIMERA — OBJETO Y ALCANCE DE LA API BRE-B`,
    `${CREDITOR_ENTITY_NAME} ("**Neo**") habilita a favor de **${params.legalName}** ("**La Empresa**") el acceso programático a la **API Bre-B de Neo Empresas** exclusivamente gestionada desde el portal web corporativo de Neo Empresas, con el fin de integrar los siguientes servicios en pesos colombianos (COP) sobre la cuenta empresarial aprobada de La Empresa:`,
    `1. **Generar:** creación programática de códigos QR oficiales Bre-B (reutilizables o de cobro único con monto y expiración) y cuentas o cobros Bre-B independientes.`,
    `2. **Consultar:** consulta en tiempo real de saldos COP, estado de llaves, cobros Bre-B, movimientos, estado de dispersiones y resolución de llaves en el Directorio Federado Bre-B.`,
    `3. **Dispersar:** ejecución de órdenes de pago y/o transferencias inmediatas salientes por Bre-B hacia llaves válidas en Colombia, debitando el saldo disponible COP de La Empresa.`,
    ``,
    `## CLÁUSULA SEGUNDA — MARCO REGULATORIO E INTEROPERABILIDAD BRE-B`,
    `Neo es una sociedad comercial prestadora de infraestructura tecnológica financiera y **no es un establecimiento bancario**. Los servicios de recaudo, consulta de directorio y dispersión inmediata Bre-B se ejecutan a través de aliados y participantes autorizados del ecosistema de **Sistemas de Pago de Bajo Valor Inmediatos (SPBVI)** regulado por el **Banco de la República** mediante la **Circular Reglamentaria Externa DSP-465 (Asunto 18 — Interoperabilidad Bre-B)** y sus modificaciones vigentes, así como los estándares técnicos de códigos QR definidos en la **Circular Básica Jurídica de la Superintendencia Financiera de Colombia**.`,
    ``,
    `## CLÁUSULA TERCERA — FACULTADES DEL FIRMANTE Y VERACIDAD`,
    `Quien suscribe electrónicamente el presente instrumento (**${q.signerName}**, ${q.signerRole}, ${q.signerDocType} ${q.signerDocNumber}) declara bajo la gravedad de juramento que cuenta con facultades legales o autorización expresa y vigente de la representación legal de **${params.legalName}** para aceptar estas condiciones, habilitar la interfaz API y obligar a La Empresa frente a toda operación generada mediante sus credenciales.`,
    ``,
    `## CLÁUSULA CUARTA — CUSTODIA EXCLUSIVA DE CREDENCIALES (CLIENT ID Y CLIENT SECRET)`,
    `1. El acceso a la API opera mediante **OAuth 2.0 (Client Credentials)** con un identificador público (\`client_id\`) y una clave secreta (\`client_secret\`) exhibida **una única vez** al momento de creación o rotación. Neo almacena exclusivamente un hash criptográfico irreversible (\`scrypt\`) del \`client_secret\` y no puede recuperarlo posteriormente.`,
    `2. **La Empresa asume la custodia exclusiva, absoluta e indelegable** sobre cada \`client_id\`, \`client_secret\`, token Bearer temporal y secreto de webhook (\`webhook_secret\`).`,
    `3. **Prohibición estricta:** Queda prohibido almacenar o exponer el \`client_secret\` en navegadores web (JavaScript/HTML frontend), aplicaciones móviles, repositorios públicos de código, correos no cifrados o compartirlo con terceros no autorizados. Debe resguardarse únicamente en servidores backend seguros o gestores de secretos cifrados.`,
    `4. Ante cualquier sospecha de filtración, acceso no autorizado o compromiso de infraestructura, La Empresa deberá **revocar o rotar inmediatamente** la credencial desde el portal web Neo Empresas y notificar sin demora a **seguridad@neolatam.com**.`,
    ``,
    `## CLÁUSULA QUINTA — PRESUNCIÓN DE AUTORIZACIÓN E IRREVERSIBILIDAD DE DISPERSIONES BRE-B`,
    `1. Toda solicitud de generación, consulta o **dispersión de fondos** autenticada con un token emitido válidamente a partir de las credenciales activas de La Empresa se presume emitida, verificada y autorizada por La Empresa con plena validez comercial y contable.`,
    `2. Conforme a la naturaleza del esquema **Bre-B**, las órdenes de pago y transferencias inmediatas **son definitivas e irrevocables** una vez liquidadas en la red. Neo no será responsable por dispersiones ejecutadas con errores de monto, llave destino o duplicidad originados en los sistemas de La Empresa.`,
    `3. La Empresa se obliga a implementar y enviar un encabezado \`Idempotency-Key\` único por cada intención de dispersión para prevenir pagos duplicados ante reintentos de red, y a validar previamente al titular destino mediante el endpoint de resolución del directorio Bre-B.`,
    ``,
    `## CLÁUSULA SEXTA — CONTROLES DE SEGURIDAD, LÍMITES Y LISTA BLANCA DE IPS`,
    `La Empresa se compromete a aplicar el principio de mínimo privilegio asignando a cada credencial únicamente los permisos (\`scopes\`) necesarios (\`breb:read\`, \`breb:generate\`, \`breb:disperse\`), configurar topes por operación y diarios acordes a su tesorería, y restringir el origen mediante **lista blanca de direcciones IP / rangos CIDR** en ambientes productivos. Neo podrá aplicar límites de frecuencia (*rate limiting*), bloqueos automáticos por intentos fallidos y controles antifraude sin previo aviso para proteger los recursos de La Empresa.`,
    ``,
    `## CLÁUSULA SÉPTIMA — TARIFAS, COMISIONES Y CONCILIACIÓN`,
    `Las operaciones ejecutadas a través de la API causarán las tarifas y comisiones vigentes para Neo Empresas informadas en el portal corporativo y consultables vía API. Para ejecutar una dispersión, el saldo disponible COP deberá cubrir el monto a transferir más la comisión aplicable. Ante respuestas ambiguas de red o del proveedor participante, el saldo permanecerá retenido preventivamente hasta la conciliación automática definitiva.`,
    ``,
    `## CLÁUSULA OCTAVA — PREVENCIÓN DE LA/FT/FPADM (SAGRILAFT / SARLAFT)`,
    `La Empresa declara bajo la gravedad de juramento que los recursos recaudados y dispersados a través de la API provienen y se destinan a actividades estrictamente lícitas, en cumplimiento de la normativa colombiana de prevención de Lavado de Activos, Financiación del Terrorismo y Financiación de la Proliferación de Armas de Destrucción Masiva (**Circular Externa 100-000016 de 2020 de la Superintendencia de Sociedades**, normativa UIAF y políticas SAGRILAFT/SARLAFT de Neo y sus aliados). Queda prohibido usar la API para subarrendar acceso a terceros no aprobados (agregación no autorizada) o actividades restringidas. Neo podrá suspender, bloquear o congelar credenciales y fondos de forma inmediata ante alertas de cumplimiento, requerimientos judiciales o administrativos.`,
    ``,
    `## CLÁUSULA NOVENA — PROTECCIÓN DE DATOS PERSONALES (LEY 1581 DE 2012)`,
    `En cumplimiento de la **Ley Estatutaria 1581 de 2012**, el **Decreto 1377 de 2013** y normas concordantes sobre **Habeas Data**, La Empresa declara que cuenta con las autorizaciones previas, expresas e informadas de sus pagadores, clientes, empleados y beneficiarios para transmitir y consultar sus datos (nombre, documento de identidad y llave Bre-B) a través de la API con finalidad estrictamente transaccional y de cumplimiento, y acepta la Política de Privacidad de Neo vigente en https://www.neolatam.com/privacidad/.`,
    ``,
    `## CLÁUSULA DÉCIMA — DISPONIBILIDAD Y LIMITACIÓN DE RESPONSABILIDAD`,
    `Neo realizará sus mejores esfuerzos técnicos para mantener alta disponibilidad de la API. Sin embargo, Neo no será responsable por interrupciones, latencias o rechazos originados en: (i) la red interoperable Bre-B, el Banco de la República, los SPBVI o las entidades financieras receptoras; (ii) fallas de conectividad, software o seguridad de La Empresa; o (iii) fuerza mayor o caso fortuito.`,
    ``,
    `## CLÁUSULA DÉCIMA PRIMERA — SUSPENSIÓN, REVOCACIÓN Y TERMINACIÓN`,
    `La Empresa puede pausar o revocar sus credenciales API en cualquier momento con efecto inmediato. Neo podrá suspender o revocar el módulo API si la cuenta empresarial pierde el estado aprobado, presenta incumplimiento contractual, riesgo de seguridad o alerta de cumplimiento. La terminación no extingue las obligaciones, comisiones ni responsabilidades derivadas de operaciones previamente ejecutadas.`,
    ``,
    `## CLÁUSULA DÉCIMA SEGUNDA — FIRMA ELECTRÓNICA, VALOR PROBATORIO Y LEY APLICABLE`,
    `Las partes acuerdan expresamente la validez jurídica, autenticidad e integridad de la presente contratación electrónica mediante **autenticación de sesión empresarial, aceptación explícita (*click-wrap*), verificación por código OTP de un solo uso al correo corporativo registrado, dirección IP, marca de tiempo UTC y sello criptográfico SHA-256**, de conformidad con los **artículos 6, 7 y 10 de la Ley 527 de 1999**, el **Decreto 2364 de 2012**, el **artículo 824 del Código de Comercio** y el **artículo 244 del Código General del Proceso (Ley 1564 de 2012)**. Este contrato se rige íntegramente por las leyes de la **República de Colombia** y cualquier controversia será conocida por los jueces competentes de **Bogotá D.C.**.`,
  ].join('\n');
}

export function buildBusinessApiCertificateHtml(agreement: BusinessApiAgreement, integrityVerified: boolean): string {
  const sig = agreement.signature;
  const paragraphs = agreement.documentMarkdown
    .split('\n')
    .map((line) => {
      if (line.startsWith('# ')) return `<h1>${escapeHtml(line.slice(2))}</h1>`;
      if (line.startsWith('## ')) return `<h2>${escapeHtml(line.slice(3))}</h2>`;
      if (line === '---') return '<hr/>';
      if (line.startsWith('- ')) return `<li>${escapeHtml(line.slice(2))}</li>`;
      if (!line.trim()) return '';
      const formatted = escapeHtml(line)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/`(.+?)`/g, '<code>$1</code>');
      return `<p>${formatted}</p>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8"/>
<title>Certificado Legal API Bre-B · ${escapeHtml(agreement.certificateNumber)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 32px auto; max-width: 820px; line-height: 1.55; padding: 0 20px; }
  .banner { background: #0b1238; color: #fff; padding: 20px 24px; border-radius: 14px; margin-bottom: 24px; }
  .banner h1 { margin: 0 0 6px; font-size: 20px; color: #fff; }
  .meta { font-size: 13px; opacity: 0.9; }
  .cert { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 12px; padding: 16px 20px; margin: 20px 0; font-size: 13px; }
  .cert strong { color: #0f172a; }
  .ok { color: #15803d; font-weight: 700; }
  .bad { color: #b91c1c; font-weight: 700; }
  h1 { font-size: 18px; margin-top: 22px; }
  h2 { font-size: 14.5px; margin-top: 18px; color: #1e293b; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; }
  p, li { font-size: 13.5px; }
  code { background: #eef1ff; color: #1e3a8a; padding: 1px 5px; border-radius: 4px; font-size: 12.5px; }
  hr { border: 0; border-top: 1px solid #e2e8f0; margin: 18px 0; }
  @media print { body { margin: 12px; } .banner { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
  <div class="banner">
    <h1>NEO EMPRESAS · CERTIFICADO DE ACEPTACIÓN LEGAL API BRE-B</h1>
    <div class="meta">Certificado N.º ${escapeHtml(agreement.certificateNumber)} · Versión ${escapeHtml(agreement.termsVersion)} · ${escapeHtml(CREDITOR_ENTITY_NAME)} (NIT ${CREDITOR_ENTITY_NIT})</div>
  </div>

  <div class="cert">
    <strong>CERTIFICADO PROBATORIO DE FIRMA ELECTRÓNICA (LEY 527 DE 1999 Y DECRETO 2364 DE 2012)</strong><br/><br/>
    • <strong>Empresa Comercio:</strong> ${escapeHtml(agreement.companyLegalName)} (NIT ${escapeHtml(agreement.companyNit)})<br/>
    • <strong>Firmante Autorizado:</strong> ${escapeHtml(sig.signerName)} · ${escapeHtml(sig.signerRole)} (${escapeHtml(sig.signerDocType)} ${escapeHtml(sig.signerDocNumber)})<br/>
    • <strong>Correo Corporativo Verificado (OTP):</strong> ${escapeHtml(sig.signerEmail)} (ID OTP: ${escapeHtml(sig.otpId)})<br/>
    • <strong>Método de Firma:</strong> ${escapeHtml(sig.method)}<br/>
    • <strong>Fecha y Hora Exacta (UTC):</strong> ${escapeHtml(sig.signedAt)}<br/>
    • <strong>Dirección IP Firmante:</strong> ${escapeHtml(sig.signerIp)}<br/>
    • <strong>User-Agent:</strong> ${escapeHtml(sig.signerUserAgent)}<br/>
    • <strong>Hash SHA-256 del Documento Íntegro:</strong> <code>${escapeHtml(agreement.documentSha256)}</code><br/>
    • <strong>Verificación de Integridad:</strong> <span class="${integrityVerified ? 'ok' : 'bad'}">${integrityVerified ? 'VÁLIDO — Documento íntegro sin alteraciones' : 'ERROR DE INTEGRIDAD'}</span>
  </div>

  ${paragraphs}
</body>
</html>`;
}

/**
 * Gestión del módulo API Bre-B de Neo Empresas (solo portal web) + runtime público OAuth2 (/v1/external/*).
 */
export class BusinessApiService {
  private readonly jwtKey: Uint8Array;
  private dummyHashPromise: Promise<string> | null = null;
  private readonly rateBuckets = new Map<string, number[]>();

  constructor(
    private readonly d: ServiceDeps,
    private readonly auth: AuthService,
    private readonly business: BusinessService,
    private readonly ledger: LedgerService,
    private readonly deposits: DepositService,
    private readonly idempotency: IdempotencyService,
    private readonly audit: AuditService,
    private readonly mutex: KeyedMutex = new KeyedMutex(),
  ) {
    // Clave derivada dedicada para aislar criptográficamente JWTs de API externa vs sesiones de usuarios/admin.
    this.jwtKey = createHmac('sha256', d.config.JWT_SECRET).update('neo-business-api-jwt-v1').digest();
  }

  /** Suscribe el despachador de webhooks de clientes API a eventos de depósitos/dispersiones. */
  start(): void {
    this.d.events.subscribe((ev) => {
      if (ev.type === 'transaction.created' || ev.type === 'transaction.updated') {
        void this.dispatchTransactionWebhook(ev.txn).catch((err) => {
          this.d.logger.warn({ err: (err as Error)?.message, txnId: ev.txn.id }, 'business api webhook dispatch error');
        });
      }
    });
  }

  private requireBusiness(user: User): asserts user is User & { business: NonNullable<User['business']> } {
    if (!user.business) throw new AppError('FORBIDDEN', 'Esta función es exclusiva para cuentas de Neo Empresas.');
  }

  private assertApiAccessEnabled(user: User & { business: NonNullable<User['business']> }) {
    const feat = this.business.effectiveFeatures(user);
    if (feat.apiAccess === false) {
      throw new AppError('FORBIDDEN', 'El módulo API Bre-B no está habilitado para tu empresa. Contáctanos en empresas@neolatam.com.');
    }
  }

  private assertApprovedBusiness(user: User & { business: NonNullable<User['business']> }) {
    if (user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'Tu empresa debe estar aprobada y activa para usar la API Bre-B.');
    }
  }

  private isCurrentAgreement(a: BusinessApiAgreement | null): a is BusinessApiAgreement {
    return Boolean(a && a.termsVersion === CURRENT_API_TERMS_VERSION);
  }

  private normalizeQuestionnaire(raw: BusinessApiAgreementQuestionnaire): BusinessApiAgreementQuestionnaire {
    const signerName = raw.signerName.trim().replace(/\s+/g, ' ');
    const signerRole = raw.signerRole.trim().replace(/\s+/g, ' ');
    const signerDocNumber = raw.signerDocNumber.trim().replace(/[^A-Za-z0-9-]/g, '');
    const securityEmail = raw.securityEmail.trim().toLowerCase();
    const useCases = Array.from(new Set(raw.useCases));

    if (signerName.split(' ').length < 2 || signerName.length < 5) {
      throw new AppError('VALIDATION_ERROR', 'Ingresa el nombre y apellido completos del firmante autorizado.', { field: 'signerName' });
    }
    if (signerRole.length < 2) {
      throw new AppError('VALIDATION_ERROR', 'Indica el cargo o calidad del firmante (ej. Representante Legal, CTO).', { field: 'signerRole' });
    }
    if (signerDocNumber.length < 5) {
      throw new AppError('VALIDATION_ERROR', 'Número de documento del firmante inválido.', { field: 'signerDocNumber' });
    }
    if (!raw.hasLegalAuthority) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Solo un representante legal o apoderado con facultades expresas puede habilitar la API Bre-B de la empresa.',
        { field: 'hasLegalAuthority' },
      );
    }
    if (useCases.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Selecciona al menos un caso de uso para la integración API.', { field: 'useCases' });
    }
    if (!raw.secretStorageConfirmed) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Debes confirmar que el Client Secret se almacenará únicamente en servidores backend seguros y nunca en frontend ni apps móviles.',
        { field: 'secretStorageConfirmed' },
      );
    }
    return {
      signerName,
      signerRole,
      signerDocType: raw.signerDocType,
      signerDocNumber,
      hasLegalAuthority: true,
      useCases,
      secretStorageConfirmed: true,
      estimatedMonthlyVolumeCop: raw.estimatedMonthlyVolumeCop,
      securityEmail,
    };
  }

  private presentAgreementSummary(a: BusinessApiAgreement) {
    const integrityVerified = sha256Hex(Buffer.from(a.documentMarkdown, 'utf8')) === a.documentSha256;
    return {
      id: a.id,
      certificateNumber: a.certificateNumber,
      termsVersion: a.termsVersion,
      isCurrentVersion: a.termsVersion === CURRENT_API_TERMS_VERSION,
      documentSha256: a.documentSha256,
      integrityVerified,
      signerName: a.signature.signerName,
      signerRole: a.signature.signerRole,
      signerDocType: a.signature.signerDocType,
      signerDocNumber: a.signature.signerDocNumber,
      signerEmail: a.signature.signerEmail,
      signerIp: a.signature.signerIp,
      signedAt: a.signature.signedAt,
      questionnaire: a.questionnaire,
      declarations: a.declarations,
    };
  }

  private presentClient(c: BusinessApiClient) {
    const todayBogota = localDate(this.d.clock.now(), BOGOTA_TZ);
    const dailyDispersed = c.dailyDispersedDate === todayBogota ? c.dailyDispersedMinor : 0n;
    const effectiveMaxOp = c.maxDisbursementMinor ?? DEFAULT_MAX_DISBURSEMENT_MINOR;
    const effectiveDaily = c.dailyDisbursementLimitMinor ?? DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR;
    return {
      id: c.id,
      name: c.name,
      environment: c.environment,
      clientId: c.clientId,
      secretPrefix: c.secretPrefix,
      scopes: [...c.scopes],
      status: c.status,
      allowedIps: [...c.allowedIps],
      maxDisbursementMinor: effectiveMaxOp.toString(),
      dailyDisbursementLimitMinor: effectiveDaily.toString(),
      dailyDispersedMinor: dailyDispersed.toString(),
      webhookUrl: c.webhookUrl,
      hasWebhookSecret: Boolean(c.webhookSecret),
      lastUsedAt: c.lastUsedAt ? c.lastUsedAt.toISOString() : null,
      lastUsedIp: c.lastUsedIp,
      requestCount: c.requestCount,
      createdByEmail: c.createdByEmail,
      createdAt: c.createdAt.toISOString(),
      updatedAt: c.updatedAt.toISOString(),
      revokedAt: c.revokedAt ? c.revokedAt.toISOString() : null,
      revokedReason: c.revokedReason,
    };
  }

  private presentLog(l: BusinessApiAuditLog) {
    return {
      id: l.id,
      clientId: l.clientId,
      clientName: l.clientName,
      method: l.method,
      path: l.path,
      action: l.action,
      statusCode: l.statusCode,
      amountMinor: l.amountMinor !== null ? l.amountMinor.toString() : null,
      referenceId: l.referenceId,
      ip: l.ip,
      createdAt: l.createdAt.toISOString(),
    };
  }

  private notifySecurityEmail(user: User, extraEmail: string | null | undefined, subject: string, title: string, lines: string[]) {
    const emailOtp = this.d.emailOtp;
    if (!emailOtp?.sendSecurityNotice) return;
    const recipients = Array.from(new Set([user.email, extraEmail].filter((x): x is string => Boolean(x && x.trim()))));
    for (const email of recipients) {
      void emailOtp
        .sendSecurityNotice({
          email,
          firstName: user.business?.legalName || user.firstName,
          subject,
          title,
          lines,
        })
        .catch(() => undefined);
    }
  }

  // ───────────── Gestión en Portal Web Neo Empresas ─────────────

  async getPortalStatus(user: User) {
    this.requireBusiness(user);
    const feat = this.business.effectiveFeatures(user);
    const [agreement, clients, logs, fees] = await Promise.all([
      this.d.repos.businessApiAgreements.latestByUser(user.id),
      this.d.repos.businessApiClients.listByUser(user.id),
      this.d.repos.businessApiLogs.listByUser(user.id, 50),
      getTransferFeesSettings(this.d),
    ]);
    return {
      apiAccessEnabled: feat.apiAccess !== false,
      businessStatus: user.business.status,
      features: feat,
      termsVersion: CURRENT_API_TERMS_VERSION,
      baseUrl: PUBLIC_API_BASE_URL,
      tokenTtlSeconds: API_ACCESS_TOKEN_TTL_SECONDS,
      defaults: {
        maxDisbursementMinor: DEFAULT_MAX_DISBURSEMENT_MINOR.toString(),
        dailyDisbursementLimitMinor: DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR.toString(),
        hardMaxDisbursementMinor: HARD_MAX_DISBURSEMENT_MINOR.toString(),
        hardMaxDailyLimitMinor: HARD_MAX_DAILY_LIMIT_MINOR.toString(),
      },
      transferFeeRule: fees.value.empresas,
      agreement: agreement ? this.presentAgreementSummary(agreement) : null,
      clients: clients.map((c) => this.presentClient(c)),
      recentLogs: logs.map((l) => this.presentLog(l)),
    };
  }

  async previewAgreement(user: User, rawQuestionnaire: BusinessApiAgreementQuestionnaire) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    const questionnaire = this.normalizeQuestionnaire(rawQuestionnaire);
    const documentMarkdown = buildBusinessApiContractMarkdown({
      legalName: user.business.legalName,
      nit: user.business.nit,
      companyEmail: user.email,
      questionnaire,
      termsVersion: CURRENT_API_TERMS_VERSION,
    });
    const documentSha256 = sha256Hex(Buffer.from(documentMarkdown, 'utf8'));
    return {
      termsVersion: CURRENT_API_TERMS_VERSION,
      documentMarkdown,
      documentSha256,
      questionnaire,
    };
  }

  async startAgreementOtp(user: User) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    return this.auth.sendEmailCode(user, 'login_step_up');
  }

  async acceptAgreement(
    user: User,
    input: {
      questionnaire: BusinessApiAgreementQuestionnaire;
      declarations: BusinessApiAgreementDeclarations;
      documentSha256: string;
      otpId: string;
      code: string;
    },
    meta: ApiRequestMeta,
  ) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    await assertNotFrozen(this.d, user.id);

    const questionnaire = this.normalizeQuestionnaire(input.questionnaire);
    const dec = input.declarations;
    if (
      !dec.acceptedTerms ||
      !dec.acceptedCredentialCustody ||
      !dec.acceptedBrebRules ||
      !dec.acceptedComplianceSagrilaft ||
      !dec.acceptedDataProcessing
    ) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Debes marcar todas las declaraciones legales obligatorias para firmar electrónicamente el contrato de la API Bre-B.',
      );
    }

    const documentMarkdown = buildBusinessApiContractMarkdown({
      legalName: user.business.legalName,
      nit: user.business.nit,
      companyEmail: user.email,
      questionnaire,
      termsVersion: CURRENT_API_TERMS_VERSION,
    });
    const expectedSha256 = sha256Hex(Buffer.from(documentMarkdown, 'utf8'));
    if (input.documentSha256.trim().toLowerCase() !== expectedSha256) {
      throw new AppError(
        'CONFLICT',
        'El contrato cambió o no coincide con la versión generada por el servidor. Vuelve a revisar el documento antes de firmar.',
        { expectedSha256 },
      );
    }

    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'login_step_up');
    if (otp.userId !== user.id) {
      throw new AppError('OTP_INVALID', 'Código de autorización inválido.');
    }

    const now = this.d.clock.now();
    const seq = await this.d.repos.businessApiAgreements.nextSequence();
    const certificateNumber = `API-LEGAL-${now.getUTCFullYear()}-${String(seq).padStart(6, '0')}`;
    const agreement: BusinessApiAgreement = {
      id: newId('apiag', now),
      certificateNumber,
      userId: user.id,
      companyLegalName: user.business.legalName,
      companyNit: user.business.nit,
      termsVersion: CURRENT_API_TERMS_VERSION,
      documentMarkdown,
      documentSha256: expectedSha256,
      questionnaire,
      declarations: {
        acceptedTerms: true,
        acceptedCredentialCustody: true,
        acceptedBrebRules: true,
        acceptedComplianceSagrilaft: true,
        acceptedDataProcessing: true,
      },
      signature: {
        method: 'EMAIL_OTP_CLICKWRAP_SHA256',
        otpId: otp.id,
        signerEmail: user.email,
        signerName: questionnaire.signerName,
        signerRole: questionnaire.signerRole,
        signerDocType: questionnaire.signerDocType,
        signerDocNumber: questionnaire.signerDocNumber,
        signerIp: normalizeIp(meta.ip),
        signerUserAgent: (meta.userAgent || 'unknown').slice(0, 300),
        signedAt: now.toISOString(),
      },
      createdAt: now,
    };
    await this.d.repos.businessApiAgreements.create(agreement);
    await this.d.repos.audit.append({
      id: newId('aud', now),
      at: now,
      actor: { id: user.id, email: user.email, role: 'support' },
      action: 'business.api_agreement_signed',
      targetType: 'customer',
      targetId: user.id,
      reason: `Contrato API Bre-B ${certificateNumber} firmado por ${questionnaire.signerName} (${questionnaire.signerRole})`,
      before: null,
      after: {
        agreementId: agreement.id,
        certificateNumber,
        termsVersion: agreement.termsVersion,
        documentSha256: agreement.documentSha256,
        signerIp: agreement.signature.signerIp,
      },
      ip: agreement.signature.signerIp,
      userAgent: agreement.signature.signerUserAgent,
    });

    this.notifySecurityEmail(
      user,
      questionnaire.securityEmail,
      `Contrato API Bre-B firmado · ${certificateNumber}`,
      'Habilitación legal de la API Bre-B confirmada',
      [
        `Empresa: ${user.business.legalName} (NIT ${user.business.nit})`,
        `Certificado: ${certificateNumber} · Versión ${CURRENT_API_TERMS_VERSION}`,
        `Firmante: ${questionnaire.signerName} (${questionnaire.signerRole})`,
        `Fecha UTC: ${agreement.signature.signedAt} · IP: ${agreement.signature.signerIp}`,
        `Huella SHA-256: ${agreement.documentSha256}`,
      ],
    );

    this.d.logger.info(
      { userId: user.id, agreementId: agreement.id, certificateNumber },
      'business API legal agreement signed',
    );
    return {
      ...this.presentAgreementSummary(agreement),
      documentMarkdown: agreement.documentMarkdown,
      printableHtml: buildBusinessApiCertificateHtml(agreement, true),
    };
  }

  async getAgreementCertificate(user: User) {
    this.requireBusiness(user);
    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    if (!agreement) throw new AppError('NOT_FOUND', 'Tu empresa aún no ha firmado el contrato legal de la API Bre-B.');
    const integrityVerified = sha256Hex(Buffer.from(agreement.documentMarkdown, 'utf8')) === agreement.documentSha256;
    return {
      ...this.presentAgreementSummary(agreement),
      documentMarkdown: agreement.documentMarkdown,
      printableHtml: buildBusinessApiCertificateHtml(agreement, integrityVerified),
    };
  }

  // ───────────── Gestión de Credenciales (Client ID / Client Secret) ─────────────

  async startClientOtp(user: User) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    if (!this.isCurrentAgreement(agreement)) {
      throw new AppError('FORBIDDEN', 'Primero debes completar y firmar el contrato legal de la API Bre-B.');
    }
    return this.auth.sendEmailCode(user, 'login_step_up');
  }

  private normalizeScopes(scopes: BusinessApiScope[], user: User): BusinessApiScope[] {
    const validSet = new Set<string>(BUSINESS_API_SCOPES);
    const unique = Array.from(new Set(scopes)).filter((s): s is BusinessApiScope => validSet.has(s));
    if (unique.length === 0) {
      throw new AppError('VALIDATION_ERROR', 'Selecciona al menos un permiso (scope) para la credencial.', { field: 'scopes' });
    }
    const feat = this.business.effectiveFeatures(user);
    if (unique.includes('breb:generate') && !feat.receiveBreb) {
      throw new AppError('FORBIDDEN', 'El recaudo y generación Bre-B está desactivado para tu empresa.');
    }
    if (unique.includes('breb:disperse') && !feat.sendBreb) {
      throw new AppError('FORBIDDEN', 'Las dispersiones / envíos por Bre-B están desactivados para tu empresa.');
    }
    return unique;
  }

  private validateLimits(maxOp?: bigint | null, daily?: bigint | null): { maxOp: bigint; daily: bigint } {
    const effectiveMaxOp = maxOp ?? DEFAULT_MAX_DISBURSEMENT_MINOR;
    const effectiveDaily = daily ?? DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR;
    if (effectiveMaxOp < 10_000n || effectiveMaxOp > HARD_MAX_DISBURSEMENT_MINOR) {
      throw new AppError(
        'VALIDATION_ERROR',
        `El tope por dispersión debe estar entre $100 COP y ${formatCopPesos(HARD_MAX_DISBURSEMENT_MINOR)}.`,
        { field: 'maxDisbursementMinor' },
      );
    }
    if (effectiveDaily < effectiveMaxOp || effectiveDaily > HARD_MAX_DAILY_LIMIT_MINOR) {
      throw new AppError(
        'VALIDATION_ERROR',
        `El límite diario debe ser mayor o igual al tope por operación y máximo ${formatCopPesos(HARD_MAX_DAILY_LIMIT_MINOR)}.`,
        { field: 'dailyDisbursementLimitMinor' },
      );
    }
    return { maxOp: effectiveMaxOp, daily: effectiveDaily };
  }

  async createClient(
    user: User,
    input: {
      name: string;
      scopes: BusinessApiScope[];
      allowedIps?: string[];
      maxDisbursementMinor?: bigint | null;
      dailyDisbursementLimitMinor?: bigint | null;
      webhookUrl?: string | null;
      otpId: string;
      code: string;
    },
    meta: ApiRequestMeta,
  ) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    await assertNotFrozen(this.d, user.id);

    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    if (!this.isCurrentAgreement(agreement)) {
      throw new AppError('FORBIDDEN', 'Debes aceptar y firmar electrónicamente el contrato legal de la API antes de crear credenciales.');
    }

    const existing = await this.d.repos.businessApiClients.listByUser(user.id);
    const activeCount = existing.filter((c) => c.status !== 'revoked').length;
    if (activeCount >= MAX_ACTIVE_CLIENTS_PER_BUSINESS) {
      throw new AppError('LIMIT_EXCEEDED', `Máximo ${MAX_ACTIVE_CLIENTS_PER_BUSINESS} credenciales API activas o pausadas por empresa.`);
    }

    const name = input.name.trim().replace(/\s+/g, ' ');
    if (name.length < 2 || name.length > 60) {
      throw new AppError('VALIDATION_ERROR', 'El nombre de la credencial debe tener entre 2 y 60 caracteres.', { field: 'name' });
    }
    const scopes = this.normalizeScopes(input.scopes, user);
    const allowedIps = validateAllowedIps(input.allowedIps ?? []);
    const { maxOp, daily } = this.validateLimits(input.maxDisbursementMinor, input.dailyDisbursementLimitMinor);
    const webhookUrl = input.webhookUrl?.trim() ? assertSafeWebhookUrl(input.webhookUrl) : null;

    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'login_step_up');
    if (otp.userId !== user.id) {
      throw new AppError('OTP_INVALID', 'Código de autorización inválido.');
    }

    const now = this.d.clock.now();
    const env: 'live' | 'sandbox' = this.d.config.PROVIDERS_MODE === 'live' ? 'live' : 'sandbox';
    const idPrefix = env === 'live' ? 'neo_live_' : 'neo_test_';
    const clientId = `${idPrefix}${randomBytes(12).toString('hex')}`;
    const clientSecret = `neo_sec_${randomBytes(32).toString('hex')}`;
    const secretHash = await hashPassword(clientSecret);
    const webhookSecret = webhookUrl ? `whsec_${randomBytes(24).toString('hex')}` : null;

    const client: BusinessApiClient = {
      id: newId('apic', now),
      userId: user.id,
      agreementId: agreement.id,
      name,
      environment: env,
      clientId,
      secretPrefix: clientSecret.slice(0, 14),
      secretHash,
      tokenVersion: 1,
      scopes,
      status: 'active',
      allowedIps,
      maxDisbursementMinor: maxOp,
      dailyDisbursementLimitMinor: daily,
      dailyDispersedDate: null,
      dailyDispersedMinor: 0n,
      webhookUrl,
      webhookSecret,
      failedAuthAttempts: 0,
      lockedUntil: null,
      lastUsedAt: null,
      lastUsedIp: null,
      requestCount: 0,
      createdByEmail: user.email,
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
      revokedReason: null,
    };
    await this.d.repos.businessApiClients.create(client);
    await this.d.repos.audit.append({
      id: newId('aud', now),
      at: now,
      actor: { id: user.id, email: user.email, role: 'support' },
      action: 'business.api_client_created',
      targetType: 'customer',
      targetId: user.id,
      reason: `Credencial API ${name} (${clientId}) creada con scopes: ${scopes.join(', ')}`,
      before: null,
      after: { clientId, scopes, allowedIpsCount: allowedIps.length, hasWebhook: Boolean(webhookUrl) },
      ip: normalizeIp(meta.ip),
      userAgent: (meta.userAgent || 'unknown').slice(0, 300),
    });

    this.notifySecurityEmail(
      user,
      agreement.questionnaire.securityEmail,
      `Nueva credencial API Bre-B creada · ${name}`,
      'Se creó una nueva credencial API en Neo Empresas',
      [
        `Nombre: ${name}`,
        `Client ID: ${clientId}`,
        `Permisos: ${scopes.join(', ')}`,
        `IPs permitidas: ${allowedIps.length ? allowedIps.join(', ') : 'Sin restricción (recomendamos configurar IPs)'}`,
        `Origen: ${normalizeIp(meta.ip)} · ${now.toISOString()}`,
        'Si no reconoces esta acción, revoca la credencial de inmediato en empresas.neolatam.com.',
      ],
    );

    this.d.logger.info({ userId: user.id, clientId, scopes }, 'business API client created');
    return {
      client: this.presentClient(client),
      clientSecret,
      webhookSecret,
    };
  }

  async updateClient(
    user: User,
    id: string,
    patch: {
      name?: string;
      status?: 'active' | 'paused';
      scopes?: BusinessApiScope[];
      allowedIps?: string[];
      maxDisbursementMinor?: bigint | null;
      dailyDisbursementLimitMinor?: bigint | null;
      webhookUrl?: string | null;
      otpId?: string;
      code?: string;
    },
    meta: ApiRequestMeta,
  ) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    const client = await this.d.repos.businessApiClients.byId(id);
    if (!client || client.userId !== user.id) throw new AppError('NOT_FOUND', 'Credencial API no encontrada.');
    if (client.status === 'revoked') throw new AppError('CONFLICT', 'No puedes modificar una credencial revocada.');

    const addingDisperse = Boolean(patch.scopes && patch.scopes.includes('breb:disperse') && !client.scopes.includes('breb:disperse'));
    const currentMaxOp = client.maxDisbursementMinor ?? DEFAULT_MAX_DISBURSEMENT_MINOR;
    const currentDaily = client.dailyDisbursementLimitMinor ?? DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR;
    const raisingLimits =
      (patch.maxDisbursementMinor !== undefined && patch.maxDisbursementMinor !== null && patch.maxDisbursementMinor > currentMaxOp) ||
      (patch.dailyDisbursementLimitMinor !== undefined && patch.dailyDisbursementLimitMinor !== null && patch.dailyDisbursementLimitMinor > currentDaily);

    if (addingDisperse || raisingLimits) {
      if (!patch.otpId || !patch.code) {
        throw new AppError(
          'OTP_INVALID',
          'Activar el permiso de dispersión o aumentar los límites requiere confirmación con código OTP al correo corporativo.',
        );
      }
      const otp = await this.auth.consumeEmailCode(patch.otpId, patch.code, 'login_step_up');
      if (otp.userId !== user.id) throw new AppError('OTP_INVALID', 'Código de autorización inválido.');
    }

    if (patch.name !== undefined) {
      const clean = patch.name.trim().replace(/\s+/g, ' ');
      if (clean.length < 2 || clean.length > 60) {
        throw new AppError('VALIDATION_ERROR', 'El nombre debe tener entre 2 y 60 caracteres.', { field: 'name' });
      }
      client.name = clean;
    }
    if (patch.scopes !== undefined) {
      client.scopes = this.normalizeScopes(patch.scopes, user);
    }
    if (patch.allowedIps !== undefined) {
      client.allowedIps = validateAllowedIps(patch.allowedIps);
    }
    if (patch.maxDisbursementMinor !== undefined || patch.dailyDisbursementLimitMinor !== undefined) {
      const { maxOp, daily } = this.validateLimits(
        patch.maxDisbursementMinor === undefined ? client.maxDisbursementMinor : patch.maxDisbursementMinor,
        patch.dailyDisbursementLimitMinor === undefined ? client.dailyDisbursementLimitMinor : patch.dailyDisbursementLimitMinor,
      );
      client.maxDisbursementMinor = maxOp;
      client.dailyDisbursementLimitMinor = daily;
    }
    let newWebhookSecret: string | null = null;
    if (patch.webhookUrl !== undefined) {
      if (!patch.webhookUrl || !patch.webhookUrl.trim()) {
        client.webhookUrl = null;
        client.webhookSecret = null;
      } else {
        const nextUrl = assertSafeWebhookUrl(patch.webhookUrl);
        if (nextUrl !== client.webhookUrl || !client.webhookSecret) {
          client.webhookUrl = nextUrl;
          client.webhookSecret = `whsec_${randomBytes(24).toString('hex')}`;
          newWebhookSecret = client.webhookSecret;
        }
      }
    }
    if (patch.status !== undefined && patch.status !== client.status) {
      client.status = patch.status;
      if (patch.status === 'paused') {
        client.tokenVersion += 1;
      }
    }
    client.updatedAt = this.d.clock.now();
    await this.d.repos.businessApiClients.update(client);

    await this.d.repos.audit.append({
      id: newId('aud', client.updatedAt),
      at: client.updatedAt,
      actor: { id: user.id, email: user.email, role: 'support' },
      action: 'business.api_client_updated',
      targetType: 'customer',
      targetId: user.id,
      reason: `Credencial API ${client.name} (${client.clientId}) actualizada`,
      before: null,
      after: { status: client.status, scopes: client.scopes, allowedIpsCount: client.allowedIps.length },
      ip: normalizeIp(meta.ip),
      userAgent: (meta.userAgent || 'unknown').slice(0, 300),
    });

    return {
      client: this.presentClient(client),
      ...(newWebhookSecret ? { webhookSecret: newWebhookSecret } : {}),
    };
  }

  async rotateClientSecret(user: User, id: string, input: { otpId: string; code: string }, meta: ApiRequestMeta) {
    this.requireBusiness(user);
    this.assertApprovedBusiness(user);
    this.assertApiAccessEnabled(user);
    const client = await this.d.repos.businessApiClients.byId(id);
    if (!client || client.userId !== user.id) throw new AppError('NOT_FOUND', 'Credencial API no encontrada.');
    if (client.status === 'revoked') throw new AppError('CONFLICT', 'No puedes rotar una credencial revocada.');

    const otp = await this.auth.consumeEmailCode(input.otpId, input.code, 'login_step_up');
    if (otp.userId !== user.id) throw new AppError('OTP_INVALID', 'Código de autorización inválido.');

    const now = this.d.clock.now();
    const clientSecret = `neo_sec_${randomBytes(32).toString('hex')}`;
    client.secretPrefix = clientSecret.slice(0, 14);
    client.secretHash = await hashPassword(clientSecret);
    client.tokenVersion += 1;
    client.failedAuthAttempts = 0;
    client.lockedUntil = null;
    client.updatedAt = now;
    await this.d.repos.businessApiClients.update(client);

    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    this.notifySecurityEmail(
      user,
      agreement?.questionnaire.securityEmail,
      `Client Secret rotado · ${client.name}`,
      'Se rotó el Client Secret de tu credencial API Bre-B',
      [
        `Credencial: ${client.name} (${client.clientId})`,
        'Todos los tokens Bearer anteriores fueron invalidados de inmediato.',
        `Origen: ${normalizeIp(meta.ip)} · ${now.toISOString()}`,
      ],
    );

    return {
      client: this.presentClient(client),
      clientSecret,
    };
  }

  async revokeClient(user: User, id: string, reason: string | undefined, meta: ApiRequestMeta) {
    this.requireBusiness(user);
    const client = await this.d.repos.businessApiClients.byId(id);
    if (!client || client.userId !== user.id) throw new AppError('NOT_FOUND', 'Credencial API no encontrada.');
    if (client.status === 'revoked') return this.presentClient(client);

    const now = this.d.clock.now();
    client.status = 'revoked';
    client.tokenVersion += 1;
    client.revokedAt = now;
    client.revokedReason = reason?.trim() || 'Revocada desde el portal Neo Empresas';
    client.updatedAt = now;
    await this.d.repos.businessApiClients.update(client);

    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    this.notifySecurityEmail(
      user,
      agreement?.questionnaire.securityEmail,
      `Credencial API revocada · ${client.name}`,
      'Credencial API Bre-B revocada definitivamente',
      [
        `Credencial: ${client.name} (${client.clientId})`,
        `Motivo: ${client.revokedReason}`,
        `Fecha UTC: ${now.toISOString()} · IP: ${normalizeIp(meta.ip)}`,
      ],
    );

    return this.presentClient(client);
  }

  // ───────────── Admin helpers ─────────────

  async adminGetBusinessApiSummary(userId: string) {
    const [agreement, clients] = await Promise.all([
      this.d.repos.businessApiAgreements.latestByUser(userId),
      this.d.repos.businessApiClients.listByUser(userId),
    ]);
    return {
      agreement: agreement ? this.presentAgreementSummary(agreement) : null,
      clients: clients.map((c) => this.presentClient(c)),
    };
  }

  async adminRevokeClient(ctx: AdminContext, businessUserId: string, clientDbId: string, reason: string) {
    const client = await this.d.repos.businessApiClients.byId(clientDbId);
    if (!client || client.userId !== businessUserId) {
      throw new AppError('NOT_FOUND', 'Credencial API no encontrada para esta empresa.');
    }
    const now = this.d.clock.now();
    client.status = 'revoked';
    client.tokenVersion += 1;
    client.revokedAt = now;
    client.revokedReason = `Admin (${ctx.admin.email}): ${reason.trim()}`;
    client.updatedAt = now;
    await this.d.repos.businessApiClients.update(client);
    await this.audit.record(ctx, {
      action: 'business.api_client_revoke',
      targetType: 'customer',
      targetId: businessUserId,
      reason: reason.trim(),
      after: { clientId: client.clientId, clientDbId: client.id },
    });
    return this.presentClient(client);
  }

  // ───────────── OAuth 2.0 Runtime & Seguridad por Request ─────────────

  private async dummyScrypt(secret: string): Promise<void> {
    this.dummyHashPromise ??= hashPassword('neo-api-dummy-secret-timing-equalization');
    await verifyPassword(secret, await this.dummyHashPromise);
  }

  private assertRateLimit(clientId: string, bucket: 'read' | 'write' | 'disperse', maxPerMin: number) {
    const key = `${clientId}:${bucket}`;
    const nowMs = this.d.clock.now().getTime();
    const cutoff = nowMs - RATE_WINDOW_MS;
    const list = (this.rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
    if (list.length >= maxPerMin) {
      throw new AppError('RATE_LIMITED', `Límite de velocidad excedido (${maxPerMin} req/min para ${bucket}).`, {
        retryAfterSeconds: Math.max(1, Math.ceil((list[0]! + RATE_WINDOW_MS - nowMs) / 1000)),
      });
    }
    list.push(nowMs);
    this.rateBuckets.set(key, list);
    if (this.rateBuckets.size > 5_000) {
      for (const [k, v] of this.rateBuckets) {
        if (v.length === 0 || v[v.length - 1]! <= cutoff) this.rateBuckets.delete(k);
      }
    }
  }

  private async logApiCall(
    ctx: { userId: string; clientId: string; clientName: string; ip: string },
    entry: { method: string; path: string; action: string; statusCode: number; amountMinor?: bigint | null; referenceId?: string | null },
  ) {
    const now = this.d.clock.now();
    await this.d.repos.businessApiLogs
      .append({
        id: newId('alog', now),
        userId: ctx.userId,
        clientId: ctx.clientId,
        clientName: ctx.clientName,
        method: entry.method,
        path: entry.path,
        action: entry.action,
        statusCode: entry.statusCode,
        amountMinor: entry.amountMinor ?? null,
        referenceId: entry.referenceId ?? null,
        ip: normalizeIp(ctx.ip),
        createdAt: now,
      })
      .catch(() => undefined);
  }

  /** Intercambia client_id + client_secret por un JWT Bearer de corta duración (15 min) con scopes acotados. */
  async issueAccessToken(input: { clientId: string; clientSecret: string; requestedScope?: string; ip: string }) {
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    const ip = normalizeIp(input.ip);
    const now = this.d.clock.now();

    const client = await this.d.repos.businessApiClients.byClientId(clientId);
    if (!client) {
      await this.dummyScrypt(clientSecret);
      throw new AppError('UNAUTHORIZED', 'Credenciales de cliente inválidas.');
    }
    if (client.lockedUntil && client.lockedUntil.getTime() > now.getTime()) {
      const retryAfterSeconds = Math.max(1, Math.ceil((client.lockedUntil.getTime() - now.getTime()) / 1000));
      throw new AppError('RATE_LIMITED', 'Credencial bloqueada temporalmente por múltiples intentos fallidos.', { retryAfterSeconds });
    }
    const secretOk = await verifyPassword(clientSecret, client.secretHash);
    if (!secretOk) {
      client.failedAuthAttempts += 1;
      if (client.failedAuthAttempts >= AUTH_MAX_FAILED_ATTEMPTS) {
        client.lockedUntil = new Date(now.getTime() + AUTH_LOCK_MS);
        client.failedAuthAttempts = 0;
      }
      client.updatedAt = now;
      await this.d.repos.businessApiClients.update(client);
      await this.logApiCall(
        { userId: client.userId, clientId: client.clientId, clientName: client.name, ip },
        { method: 'POST', path: '/v1/external/oauth/token', action: 'oauth.token.failed', statusCode: 401 },
      );
      throw new AppError('UNAUTHORIZED', 'Credenciales de cliente inválidas.');
    }

    if (client.status !== 'active') {
      throw new AppError('UNAUTHORIZED', client.status === 'paused' ? 'Credencial API pausada.' : 'Credencial API revocada.');
    }
    if (!ipMatchesAllowedList(ip, client.allowedIps)) {
      await this.logApiCall(
        { userId: client.userId, clientId: client.clientId, clientName: client.name, ip },
        { method: 'POST', path: '/v1/external/oauth/token', action: 'oauth.token.ip_denied', statusCode: 403 },
      );
      throw new AppError('FORBIDDEN', 'Tu dirección IP no está autorizada en la lista blanca de esta credencial.');
    }

    const user = await this.d.repos.users.byId(client.userId);
    if (!user?.business || user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'La cuenta empresarial asociada no está activa.');
    }
    this.assertApiAccessEnabled(user as User & { business: NonNullable<User['business']> });
    await assertNotFrozen(this.d, user.id);

    const agreement = await this.d.repos.businessApiAgreements.latestByUser(user.id);
    if (!this.isCurrentAgreement(agreement)) {
      throw new AppError('FORBIDDEN', 'El contrato legal de la API requiere actualización en el portal Neo Empresas.');
    }

    // Scopes solicitados (si se especifican) deben ser un subconjunto de los scopes asignados a la credencial.
    let grantedScopes: BusinessApiScope[] = [...client.scopes];
    if (input.requestedScope?.trim()) {
      const requested = input.requestedScope.trim().split(/\s+/).filter(Boolean);
      for (const sc of requested) {
        if (!client.scopes.includes(sc as BusinessApiScope)) {
          throw new AppError('FORBIDDEN', `La credencial no tiene autorizado el permiso '${sc}'.`, { scope: sc });
        }
      }
      grantedScopes = Array.from(new Set(requested)) as BusinessApiScope[];
    }

    client.failedAuthAttempts = 0;
    client.lockedUntil = null;
    client.lastUsedAt = now;
    client.lastUsedIp = ip;
    client.updatedAt = now;
    await this.d.repos.businessApiClients.update(client);

    const iat = Math.floor(now.getTime() / 1000);
    const accessToken = await new SignJWT({
      cid: client.clientId,
      bid: client.id,
      ver: client.tokenVersion,
      scp: grantedScopes,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'at+jwt' })
      .setSubject(user.id)
      .setIssuer(this.d.config.JWT_ISSUER)
      .setAudience(API_JWT_AUDIENCE)
      .setIssuedAt(iat)
      .setExpirationTime(iat + API_ACCESS_TOKEN_TTL_SECONDS)
      .setJti(newId('atj', now))
      .sign(this.jwtKey);

    await this.logApiCall(
      { userId: user.id, clientId: client.clientId, clientName: client.name, ip },
      { method: 'POST', path: '/v1/external/oauth/token', action: 'oauth.token.issued', statusCode: 200 },
    );

    return {
      token_type: 'Bearer' as const,
      access_token: accessToken,
      expires_in: API_ACCESS_TOKEN_TTL_SECONDS,
      scope: grantedScopes.join(' '),
      client_id: client.clientId,
    };
  }

  /** Valida un Bearer JWT de API externa en vivo (revocación instantánea, IP, scopes y estado de la empresa). */
  async authenticateRequest(
    authHeader: string | undefined,
    requiredScope: BusinessApiScope,
    bucket: 'read' | 'write' | 'disperse',
    ipRaw: string,
  ): Promise<ApiAuthContext> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new AppError('UNAUTHORIZED', 'Falta encabezado Authorization: Bearer <access_token>.');
    }
    const token = authHeader.slice(7).trim();
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.jwtKey, {
        issuer: this.d.config.JWT_ISSUER,
        audience: API_JWT_AUDIENCE,
        algorithms: ['HS256'],
        currentDate: this.d.clock.now(),
      }));
    } catch {
      throw new AppError('UNAUTHORIZED', 'Access token inválido o expirado. Solicita uno nuevo en POST /v1/external/oauth/token.');
    }

    const userId = payload.sub;
    const clientDbId = payload.bid;
    const tokenVersion = payload.ver;
    const tokenScopes = payload.scp;
    if (
      typeof userId !== 'string' ||
      typeof clientDbId !== 'string' ||
      typeof tokenVersion !== 'number' ||
      !Array.isArray(tokenScopes)
    ) {
      throw new AppError('UNAUTHORIZED', 'Token de API malformado.');
    }

    const client = await this.d.repos.businessApiClients.byId(clientDbId);
    if (!client || client.userId !== userId || client.status !== 'active' || client.tokenVersion !== tokenVersion) {
      throw new AppError('UNAUTHORIZED', 'Credencial API pausada, rotada o revocada.');
    }

    const ip = normalizeIp(ipRaw);
    if (!ipMatchesAllowedList(ip, client.allowedIps)) {
      throw new AppError('FORBIDDEN', 'Dirección IP no autorizada para esta credencial API.');
    }

    const user = await this.d.repos.users.byId(userId);
    if (!user?.business || user.business.status !== 'approved') {
      throw new AppError('FORBIDDEN', 'La cuenta empresarial no está activa.');
    }
    const bizUser = user as User & { business: NonNullable<User['business']> };
    this.assertApiAccessEnabled(bizUser);
    await assertNotFrozen(this.d, user.id);

    const grantedScopes = (tokenScopes as string[]).filter((s): s is BusinessApiScope =>
      client.scopes.includes(s as BusinessApiScope),
    );
    if (!grantedScopes.includes(requiredScope)) {
      throw new AppError('FORBIDDEN', `Permiso insuficiente: se requiere el scope '${requiredScope}'.`, {
        requiredScope,
      });
    }

    const maxPerMin =
      bucket === 'disperse' ? RATE_LIMIT_DISPERSE_PER_MIN : bucket === 'write' ? RATE_LIMIT_WRITE_PER_MIN : RATE_LIMIT_READ_PER_MIN;
    this.assertRateLimit(client.clientId, bucket, maxPerMin);

    client.lastUsedAt = this.d.clock.now();
    client.lastUsedIp = ip;
    client.requestCount += 1;
    await this.d.repos.businessApiClients.update(client);

    return { user: bizUser, client, grantedScopes, ip };
  }

  // ───────────── Operaciones Bre-B vía API (Consultar · Generar · Dispersar) ─────────────

  async apiGetBalance(ctx: ApiAuthContext) {
    const overview = await this.business.overview(ctx.user);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'GET', path: '/v1/external/breb/balance', action: 'breb.balance.read', statusCode: 200 },
    );
    return {
      businessId: ctx.user.id,
      legalName: ctx.user.business.legalName,
      nit: ctx.user.business.nit,
      balance: overview.balance,
      primaryKey: overview.key,
      transferFeeRule: overview.transferFeeRule,
      asOf: this.d.clock.now().toISOString(),
    };
  }

  async apiResolveTarget(ctx: ApiAuthContext, input: { value: string; format?: 'plain_key' | 'emvco_qr' }) {
    const res = await this.business.resolveBrebTarget(ctx.user, input);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'POST', path: '/v1/external/breb/resolve', action: 'breb.directory.resolve', statusCode: 200, referenceId: res.key },
    );
    return res;
  }

  async apiListQrs(ctx: ApiAuthContext) {
    const items = await this.business.listQrs(ctx.user);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'GET', path: '/v1/external/breb/qrs', action: 'breb.qrs.list', statusCode: 200 },
    );
    return { items };
  }

  async apiCreateQr(
    ctx: ApiAuthContext,
    input: {
      usageMode: 'multiple_use' | 'single_use';
      amountMinor?: bigint;
      expirationSeconds?: number;
      label?: string;
      idempotencyKey?: string;
    },
  ) {
    const exec = async () => {
      const qr = await this.business.createQr(ctx.user, {
        usageMode: input.usageMode,
        amountMinor: input.amountMinor,
        expirationSeconds: input.expirationSeconds,
        label: input.label,
      });
      await this.logApiCall(
        { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
        {
          method: 'POST',
          path: '/v1/external/breb/qrs',
          action: 'breb.qr.create',
          statusCode: 201,
          amountMinor: input.amountMinor ?? null,
          referenceId: qr.id,
        },
      );
      return { status: 201, body: qr };
    };

    if (input.idempotencyKey) {
      const idem = await this.mutex.run(ctx.user.id, () =>
        this.idempotency.run(
          ctx.user.id,
          'business_api_qr',
          input.idempotencyKey!,
          {
            usageMode: input.usageMode,
            amountMinor: input.amountMinor?.toString() ?? null,
            expirationSeconds: input.expirationSeconds ?? null,
            label: input.label ?? null,
          },
          exec,
        ),
      );
      return idem.body;
    }
    return (await exec()).body;
  }

  async apiListCollections(ctx: ApiAuthContext) {
    const items = await this.business.listBrebAccounts(ctx.user);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'GET', path: '/v1/external/breb/collections', action: 'breb.collections.list', statusCode: 200 },
    );
    return { items };
  }

  async apiGetCollection(ctx: ApiAuthContext, collectionAccountId: string) {
    const accounts = await this.business.listBrebAccounts(ctx.user);
    const acc = accounts.find((a) => a.id === collectionAccountId || a.collectionId === collectionAccountId);
    if (!acc) throw new AppError('NOT_FOUND', 'Cobro / cuenta Bre-B no encontrada.');
    if (acc.collectionId) {
      await this.deposits.syncMonoCollection(acc.collectionId).catch(() => undefined);
    }
    const refreshed = (await this.business.listBrebAccounts(ctx.user)).find((a) => a.id === acc.id) ?? acc;
    const txns = await this.d.repos.transactions.listByUser(ctx.user.id, { currency: 'COP', limit: 100 });
    const relatedPayments = txns
      .filter((t) => t.type === 'deposit' && refreshed.key && t.subtitle.includes(refreshed.key))
      .map((t) => ({
        id: t.id,
        amountMinor: t.amountMinor.toString(),
        currency: t.currency,
        status: t.status,
        payerName: t.payerName ?? t.title,
        payerDocument: t.payerDocument ?? null,
        endToEndId: t.endToEndId ?? null,
        providerRef: t.providerRef,
        createdAt: t.createdAt.toISOString(),
      }));

    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      {
        method: 'GET',
        path: `/v1/external/breb/collections/${collectionAccountId}`,
        action: 'breb.collection.get',
        statusCode: 200,
        referenceId: refreshed.id,
      },
    );
    return { ...refreshed, payments: relatedPayments };
  }

  async apiGetCollectionQr(ctx: ApiAuthContext, collectionAccountId: string) {
    const qr = await this.business.getBrebAccountQr(ctx.user, collectionAccountId);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      {
        method: 'GET',
        path: `/v1/external/breb/collections/${collectionAccountId}/qr`,
        action: 'breb.collection.qr',
        statusCode: 200,
        referenceId: qr.id,
      },
    );
    return qr;
  }

  async apiCreateCollection(
    ctx: ApiAuthContext,
    input: {
      usageMode: 'single_use' | 'multiple_use';
      label: string;
      suffix?: string;
      amountMinor?: bigint;
      expirationSeconds?: number;
      includeQr?: boolean;
      idempotencyKey?: string;
    },
  ) {
    const exec = async () => {
      const created = await this.business.createBrebAccount(ctx.user, {
        usageMode: input.usageMode,
        label: input.label,
        suffix: input.suffix,
        amountMinor: input.amountMinor,
        expirationSeconds: input.expirationSeconds,
      });
      let qr: Awaited<ReturnType<BusinessService['getBrebAccountQr']>> | null = null;
      if (input.includeQr && created.key) {
        qr = await this.business.getBrebAccountQr(ctx.user, created.id).catch(() => null);
      }
      await this.logApiCall(
        { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
        {
          method: 'POST',
          path: '/v1/external/breb/collections',
          action: 'breb.collection.create',
          statusCode: 201,
          amountMinor: input.amountMinor ?? null,
          referenceId: created.id,
        },
      );
      return { status: 201, body: { ...created, qr } };
    };

    if (input.idempotencyKey) {
      const idem = await this.mutex.run(ctx.user.id, () =>
        this.idempotency.run(
          ctx.user.id,
          'business_api_collection',
          input.idempotencyKey!,
          {
            usageMode: input.usageMode,
            label: input.label,
            suffix: input.suffix ?? null,
            amountMinor: input.amountMinor?.toString() ?? null,
            expirationSeconds: input.expirationSeconds ?? null,
            includeQr: Boolean(input.includeQr),
          },
          exec,
        ),
      );
      return idem.body;
    }
    return (await exec()).body;
  }

  async apiDisableCollection(ctx: ApiAuthContext, collectionAccountId: string) {
    await this.business.disableBrebAccount(ctx.user, collectionAccountId);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      {
        method: 'DELETE',
        path: `/v1/external/breb/collections/${collectionAccountId}`,
        action: 'breb.collection.disable',
        statusCode: 200,
        referenceId: collectionAccountId,
      },
    );
    return { disabled: true as const, id: collectionAccountId };
  }

  /** Crea llave principal Bre-B si la empresa todavía no la tiene (scoped a breb:generate). */
  async apiEnsurePrimaryKey(ctx: ApiAuthContext, input: { kind: BusinessKeyKind; value: string }) {
    const key = await this.business.createKey(ctx.user, input);
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      {
        method: 'POST',
        path: '/v1/external/breb/primary-key',
        action: 'breb.primary_key.create',
        statusCode: 201,
        referenceId: key.id,
      },
    );
    return key;
  }

  private presentDispersion(t: Transaction) {
    return {
      id: t.id,
      externalReference: t.externalReference ?? null,
      status: t.status,
      currency: t.currency,
      amountMinor: t.amountMinor.toString(),
      feeMinor: t.feeMinor.toString(),
      totalDebitMinor: (t.amountMinor + t.feeMinor).toString(),
      holderName: t.title,
      targetSummary: t.subtitle,
      description: t.description,
      sourceAccountId: t.sourceAccountId ?? null,
      providerRef: t.providerRef,
      endToEndId: t.endToEndId ?? null,
      failureReason: t.failureReason,
      apiClientId: t.apiClientId ?? null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  /**
   * Dispersión programática Bre-B (POST /v1/external/breb/dispersions).
   * Requiere scope `breb:disperse`, encabezado `Idempotency-Key`, y aplica límites por credencial + mutex de saldo + ledger atómico.
   */
  async apiDisperseBreb(
    ctx: ApiAuthContext,
    input: {
      targetKey: string;
      targetId?: string | null;
      holderName?: string | null;
      amountMinor: bigint;
      description?: string;
      sourceAccountId?: string | null;
      externalReference?: string | null;
      idempotencyKey: string;
    },
  ) {
    if (!this.business.effectiveFeatures(ctx.user).sendBreb) {
      throw new AppError('FORBIDDEN', 'Las dispersiones por Bre-B no están habilitadas para tu empresa.');
    }
    if (!this.d.mono) {
      throw new AppError('PROVIDER_ERROR', 'El proveedor Bre-B no está disponible en este momento.', { provider: 'mono' });
    }
    if (input.amountMinor < 10_000n) {
      throw new AppError('VALIDATION_ERROR', 'El monto mínimo de dispersión es $100 COP (10000 centavos).', {
        field: 'amountMinor',
      });
    }

    const idemKey = input.idempotencyKey.trim();
    if (idemKey.length < 8 || idemKey.length > 128) {
      throw new AppError('VALIDATION_ERROR', 'El encabezado Idempotency-Key es obligatorio (entre 8 y 128 caracteres).', {
        field: 'Idempotency-Key',
      });
    }

    const requestPayloadForHash = {
      targetKey: input.targetKey.trim(),
      targetId: input.targetId?.trim() || null,
      amountMinor: input.amountMinor.toString(),
      sourceAccountId: input.sourceAccountId?.trim() || null,
      externalReference: input.externalReference?.trim() || null,
    };

    const result = await this.mutex.run(ctx.user.id, () =>
      this.idempotency.run(ctx.user.id, 'business_api_disperse', idemKey, requestPayloadForHash, async () => {
        await assertNotFrozen(this.d, ctx.user.id);

        // Relee credencial bajo mutex para garantizar atomicidad del acumulador diario.
        const freshClient = await this.d.repos.businessApiClients.byId(ctx.client.id);
        if (!freshClient || freshClient.status !== 'active') {
          throw new AppError('UNAUTHORIZED', 'Credencial API pausada o revocada.');
        }

        const now = this.d.clock.now();
        const todayBogota = localDate(now, BOGOTA_TZ);
        const dailyUsed = freshClient.dailyDispersedDate === todayBogota ? freshClient.dailyDispersedMinor : 0n;
        const maxOp = freshClient.maxDisbursementMinor ?? DEFAULT_MAX_DISBURSEMENT_MINOR;
        const maxDaily = freshClient.dailyDisbursementLimitMinor ?? DEFAULT_DAILY_DISBURSEMENT_LIMIT_MINOR;

        if (input.amountMinor > maxOp) {
          throw new AppError(
            'LIMIT_EXCEEDED',
            `El monto excede el tope por operación configurado para esta credencial (${formatCopPesos(maxOp)}).`,
            { maxDisbursementMinor: maxOp.toString() },
          );
        }
        if (dailyUsed + input.amountMinor > maxDaily) {
          throw new AppError(
            'LIMIT_EXCEEDED',
            `Esta dispersión excede el límite diario de la credencial (${formatCopPesos(maxDaily)}).`,
            { dailyDisbursementLimitMinor: maxDaily.toString(), dailyDispersedMinor: dailyUsed.toString() },
          );
        }

        const fees = await getTransferFeesSettings(this.d);
        const feeMinor = computeTransferFeeMinor(input.amountMinor, fees.value.empresas);
        const totalDebit = input.amountMinor + feeMinor;

        let sourceAccount: BrebKey | null = null;
        if (input.sourceAccountId?.trim()) {
          const allKeys = await this.d.repos.brebKeys.listByUser(ctx.user.id);
          sourceAccount =
            allKeys.find((k) => k.id === input.sourceAccountId!.trim() && k.provider === 'mono' && k.purpose === 'sub_account') ?? null;
          if (!sourceAccount) throw new AppError('NOT_FOUND', 'Cuenta Bre-B de origen no encontrada.');
          const collected = sourceAccount.collectedMinor ?? 0n;
          const spent = sourceAccount.spentMinor ?? 0n;
          const available = collected > spent ? collected - spent : 0n;
          if (available < totalDebit) {
            throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en la subcuenta Bre-B indicada.');
          }
        }

        const wallet = await this.ledger.wallet(ctx.user.id, 'COP');
        if (wallet.availableMinor < totalDebit) {
          throw new AppError('INSUFFICIENT_FUNDS', 'Saldo disponible insuficiente en COP.', {
            availableMinor: wallet.availableMinor.toString(),
            requiredMinor: totalDebit.toString(),
          });
        }

        // Si el integrador no envió targetId o holderName, resolvemos en directorio Bre-B antes de tocar el ledger.
        let resolvedHolder = input.holderName?.trim() || '';
        let resolvedTargetId = input.targetId?.trim() || null;
        if (!resolvedHolder || !resolvedTargetId) {
          const resolved = await this.business.resolveBrebTarget(ctx.user, { value: input.targetKey.trim() });
          if (!resolvedHolder) resolvedHolder = resolved.holderName;
          if (!resolvedTargetId) resolvedTargetId = resolved.targetId;
        }

        const txn: Transaction = {
          id: newId('txn', now),
          userId: ctx.user.id,
          type: 'transfer',
          direction: 'out',
          currency: 'COP',
          amountMinor: input.amountMinor,
          feeMinor,
          status: 'pending',
          title: resolvedHolder || input.targetKey.trim(),
          subtitle: sourceAccount
            ? `API Bre-B · Desde ${sourceAccount.label || 'Subcuenta'} · ${input.targetKey.trim()}`
            : `API Bre-B · ${input.targetKey.trim()}`,
          description: input.description?.trim() || null,
          conversion: null,
          beneficiaryId: null,
          quoteId: null,
          providerRef: null,
          sourceAccountId: sourceAccount?.id ?? null,
          apiClientId: freshClient.clientId,
          externalReference: input.externalReference?.trim() || null,
          flagged: false,
          failureReason: null,
          createdAt: now,
          updatedAt: now,
        };
        await this.d.repos.transactions.create(txn);
        await this.ledger.hold(ctx.user.id, 'COP', totalDebit, txn.id);

        try {
          const res = await this.d.mono!.createOutgoingTransfer({
            targetId: resolvedTargetId,
            queryValue: resolvedTargetId ? null : input.targetKey.trim(),
            amountMinor: input.amountMinor,
            externalId: txn.id,
            idempotencyKey: idemKey,
            description: txn.description ?? `Dispersión API Neo · ${input.targetKey.trim()}`,
          });
          if (res.transferId) txn.providerRef = res.transferId;

          if (res.batchStatus === 'rejected') {
            await this.ledger.releaseHold(ctx.user.id, 'COP', totalDebit, txn.id);
            txn.status = 'failed';
            txn.failureReason = res.rejectionReason ?? res.rejectionCode ?? 'mono_rejected';
            txn.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(txn);
            await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
            await this.logApiCall(
              { userId: ctx.user.id, clientId: freshClient.clientId, clientName: freshClient.name, ip: ctx.ip },
              {
                method: 'POST',
                path: '/v1/external/breb/dispersions',
                action: 'breb.dispersion.rejected',
                statusCode: 424,
                amountMinor: input.amountMinor,
                referenceId: txn.id,
              },
            );
            throw new AppError('PROVIDER_ERROR', 'El proveedor Bre-B rechazó la dispersión.', {
              transactionId: txn.id,
              provider: 'mono',
              code: res.rejectionCode ?? null,
              reason: res.rejectionReason ?? null,
            });
          }

          if (res.state === 'failed' || res.state === 'canceled') {
            await this.ledger.releaseHold(ctx.user.id, 'COP', totalDebit, txn.id);
            txn.status = 'failed';
            txn.failureReason = res.rejectionReason ?? `mono_${res.state}`;
            txn.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(txn);
            await this.d.events.publish({ type: 'transaction.updated', txn: { ...txn } });
            await this.logApiCall(
              { userId: ctx.user.id, clientId: freshClient.clientId, clientName: freshClient.name, ip: ctx.ip },
              {
                method: 'POST',
                path: '/v1/external/breb/dispersions',
                action: 'breb.dispersion.failed',
                statusCode: 201,
                amountMinor: input.amountMinor,
                referenceId: txn.id,
              },
            );
            return { status: 201, body: this.presentDispersion(txn) };
          }

          if (res.state === 'successful') {
            await this.ledger.settleHold(ctx.user.id, 'COP', input.amountMinor, feeMinor, txn.id);
            txn.status = 'completed';
          }
          if (sourceAccount) {
            sourceAccount.spentMinor = (sourceAccount.spentMinor ?? 0n) + totalDebit;
            await this.d.repos.brebKeys.update(sourceAccount);
          }

          freshClient.dailyDispersedDate = todayBogota;
          freshClient.dailyDispersedMinor = dailyUsed + input.amountMinor;
          freshClient.updatedAt = this.d.clock.now();
          await this.d.repos.businessApiClients.update(freshClient);

          txn.updatedAt = this.d.clock.now();
          await this.d.repos.transactions.update(txn);
          await this.d.events.publish({ type: 'transaction.created', txn: { ...txn } });
          await this.logApiCall(
            { userId: ctx.user.id, clientId: freshClient.clientId, clientName: freshClient.name, ip: ctx.ip },
            {
              method: 'POST',
              path: '/v1/external/breb/dispersions',
              action: txn.status === 'completed' ? 'breb.dispersion.completed' : 'breb.dispersion.pending',
              statusCode: 201,
              amountMinor: input.amountMinor,
              referenceId: txn.id,
            },
          );
          return { status: 201, body: this.presentDispersion(txn) };
        } catch (err) {
          if (txn.status !== 'pending') throw err;
          if (!txn.providerRef && isDefinitiveProviderRejection(err)) {
            await this.ledger.releaseHold(ctx.user.id, 'COP', totalDebit, txn.id).catch(() => undefined);
            txn.status = 'failed';
            txn.failureReason = err instanceof Error ? err.message : 'provider_error';
            txn.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(txn);
            throw err;
          }
          // Resultado AMBIGUO: conserva hold y contabiliza en cupo diario mientras la conciliación confirma con Mono.
          txn.failureReason = AMBIGUOUS_PROVIDER_REASON;
          txn.updatedAt = this.d.clock.now();
          await this.d.repos.transactions.update(txn).catch(() => undefined);
          if (sourceAccount) {
            sourceAccount.spentMinor = (sourceAccount.spentMinor ?? 0n) + totalDebit;
            await this.d.repos.brebKeys.update(sourceAccount).catch(() => undefined);
          }
          freshClient.dailyDispersedDate = todayBogota;
          freshClient.dailyDispersedMinor = dailyUsed + input.amountMinor;
          freshClient.updatedAt = this.d.clock.now();
          await this.d.repos.businessApiClients.update(freshClient).catch(() => undefined);
          this.d.logger.error(
            { txnId: txn.id, userId: ctx.user.id, clientId: freshClient.clientId, providerRef: txn.providerRef },
            'business API Bre-B dispersion AMBIGUOUS: hold kept pending reconciliation',
          );
          return { status: 202, body: this.presentDispersion(txn) };
        }
      }),
    );

    return { ...result.body, idempotentReplay: result.replayed };
  }

  async apiListDispersions(ctx: ApiAuthContext, limit = 50) {
    const txns = await this.d.repos.transactions.listByUser(ctx.user.id, {
      currency: 'COP',
      limit: Math.min(Math.max(limit, 1), 200),
    });
    const items = txns
      .filter((t) => t.type === 'transfer' && t.direction === 'out')
      .map((t) => this.presentDispersion(t));
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'GET', path: '/v1/external/breb/dispersions', action: 'breb.dispersions.list', statusCode: 200 },
    );
    return { items };
  }

  async apiGetDispersion(ctx: ApiAuthContext, idOrExternalRef: string) {
    let txn = await this.d.repos.transactions.byId(idOrExternalRef);
    if (!txn || txn.userId !== ctx.user.id || txn.type !== 'transfer' || txn.direction !== 'out') {
      const list = await this.d.repos.transactions.listByUser(ctx.user.id, { currency: 'COP', limit: 200 });
      txn =
        list.find(
          (t) =>
            t.type === 'transfer' &&
            t.direction === 'out' &&
            (t.externalReference === idOrExternalRef || t.providerRef === idOrExternalRef),
        ) ?? null;
    }
    if (!txn) throw new AppError('NOT_FOUND', 'Dispersión no encontrada.');

    // Conciliación oportunista si sigue pendiente en Mono.
    if (txn.status === 'pending' && txn.providerRef && this.d.mono?.getOutgoingTransfer) {
      const lookup = await this.d.mono.getOutgoingTransfer(txn.providerRef).catch(() => null);
      if (lookup) {
        await this.mutex.run(ctx.user.id, async () => {
          const cur = await this.d.repos.transactions.byId(txn!.id);
          if (!cur || cur.status !== 'pending') return;
          if (lookup.state === 'successful') {
            await this.ledger.settleHold(ctx.user.id, 'COP', cur.amountMinor, cur.feeMinor, cur.id);
            cur.status = 'completed';
            cur.failureReason = null;
            cur.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(cur);
            await this.d.events.publish({ type: 'transaction.updated', txn: { ...cur } });
            txn = cur;
          } else if (lookup.state === 'failed' || lookup.state === 'canceled' || lookup.state === 'reversed') {
            await this.ledger.releaseHold(ctx.user.id, 'COP', cur.amountMinor + cur.feeMinor, cur.id);
            if (cur.sourceAccountId) {
              const allKeys = await this.d.repos.brebKeys.listByUser(ctx.user.id);
              const src = allKeys.find((k) => k.id === cur.sourceAccountId);
              if (src) {
                const debit = cur.amountMinor + cur.feeMinor;
                src.spentMinor = (src.spentMinor ?? 0n) > debit ? (src.spentMinor ?? 0n) - debit : 0n;
                await this.d.repos.brebKeys.update(src);
              }
            }
            cur.status = lookup.state === 'reversed' ? 'reversed' : 'failed';
            cur.failureReason = lookup.failureReason ?? `mono_${lookup.state}`;
            cur.updatedAt = this.d.clock.now();
            await this.d.repos.transactions.update(cur);
            await this.d.events.publish({ type: 'transaction.updated', txn: { ...cur } });
            txn = cur;
          }
        });
      }
    }

    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      {
        method: 'GET',
        path: `/v1/external/breb/dispersions/${idOrExternalRef}`,
        action: 'breb.dispersion.get',
        statusCode: 200,
        referenceId: txn.id,
      },
    );
    return this.presentDispersion(txn);
  }

  async apiListMovements(ctx: ApiAuthContext, opts: { type?: 'deposit' | 'transfer'; limit?: number } = {}) {
    await this.business.syncUserKey(ctx.user).catch(() => undefined);
    const items = await this.business.payments(ctx.user, opts.limit ?? 50);
    const filtered = opts.type ? items.filter((p) => p.type === opts.type) : items;
    await this.logApiCall(
      { userId: ctx.user.id, clientId: ctx.client.clientId, clientName: ctx.client.name, ip: ctx.ip },
      { method: 'GET', path: '/v1/external/breb/movements', action: 'breb.movements.list', statusCode: 200 },
    );
    return { items: filtered };
  }

  // ───────────── Despacho seguro de Webhooks a clientes API (SSRF-safe + HMAC-SHA256) ─────────────

  private async dispatchTransactionWebhook(txn: Transaction): Promise<void> {
    if (this.d.config.NODE_ENV === 'test') return;
    const clients = await this.d.repos.businessApiClients.listByUser(txn.userId);
    const targets = clients.filter((c) => c.status === 'active' && c.webhookUrl && c.webhookSecret);
    if (targets.length === 0) return;

    let eventType: string | null = null;
    if (txn.type === 'deposit' && txn.direction === 'in' && txn.status === 'completed') {
      eventType = 'breb.deposit.credited';
    } else if (txn.type === 'transfer' && txn.direction === 'out' && txn.status === 'completed') {
      eventType = 'breb.dispersion.completed';
    } else if (txn.type === 'transfer' && txn.direction === 'out' && (txn.status === 'failed' || txn.status === 'reversed')) {
      eventType = 'breb.dispersion.failed';
    }
    if (!eventType) return;

    const payloadObj = {
      id: `evt_${randomUUID().replace(/-/g, '')}`,
      type: eventType,
      createdAt: this.d.clock.now().toISOString(),
      data: {
        transactionId: txn.id,
        externalReference: txn.externalReference ?? null,
        status: txn.status,
        direction: txn.direction,
        currency: txn.currency,
        amountMinor: txn.amountMinor.toString(),
        feeMinor: txn.feeMinor.toString(),
        payerName: txn.payerName ?? (txn.direction === 'in' ? txn.title : null),
        payerDocument: txn.payerDocument ?? null,
        holderName: txn.direction === 'out' ? txn.title : null,
        endToEndId: txn.endToEndId ?? null,
        providerRef: txn.providerRef,
        failureReason: txn.failureReason,
      },
    };
    const body = JSON.stringify(payloadObj);

    for (const c of targets) {
      try {
        const u = new URL(c.webhookUrl!);
        const host = u.hostname.replace(/^\[|\]$/g, '');
        if (isIP(host) === 0) {
          const resolved = await dnsLookup(host, { all: true });
          if (resolved.length === 0 || resolved.some((r) => isPrivateOrReservedIp(r.address))) {
            this.d.logger.warn({ clientId: c.clientId, host }, 'blocked webhook dispatch to private DNS target');
            continue;
          }
        } else if (isPrivateOrReservedIp(host)) {
          continue;
        }
        const ts = Math.floor(Date.now() / 1000).toString();
        const sig = createHmac('sha256', c.webhookSecret!).update(`${ts}.${body}`).digest('hex');
        await fetch(c.webhookUrl!, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Neo-BreB-Webhook/1.0',
            'X-Neo-Event': eventType,
            'X-Neo-Signature': `t=${ts},v1=${sig}`,
          },
          body,
          redirect: 'error',
          signal: AbortSignal.timeout(5_000),
        });
      } catch (err) {
        this.d.logger.warn(
          { clientId: c.clientId, eventType, err: (err as Error)?.message },
          'business API webhook delivery failed',
        );
      }
    }
  }
}
