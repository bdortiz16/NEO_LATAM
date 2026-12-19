import { createHmac, randomUUID } from 'node:crypto';
import type { Logger } from 'pino';
import { AppError } from '../../lib/errors.js';
import { isPlaceholderEmail, validateEmailSyntaxAndDomainRules } from '../../lib/email-validator.js';
import type { CardHolderDocumentType, KycActionResult, KycProvider, KycVerifiedAddress, KycVerifiedProfile } from '../../ports/index.js';

/** Firma de peticiones Sumsub: HMAC-SHA256(secret, ts + METHOD + pathWithQuery + body) en hex. */
export function signSumsubRequest(secret: string, ts: number, method: string, pathWithQuery: string, body = ''): string {
  return createHmac('sha256', secret).update(`${ts}${method.toUpperCase()}${pathWithQuery}${body}`).digest('hex');
}

interface SumsubIdDocPayload {
  idDocType?: string;
  idDocSubType?: string;
  country?: string;
  firstName?: string;
  firstNameEn?: string;
  lastName?: string;
  lastNameEn?: string;
  number?: string;
  dob?: string;
}

interface SumsubAddressPayload {
  country?: string;
  state?: string;
  stateEn?: string;
  town?: string;
  townEn?: string;
  postCode?: string;
  street?: string;
  streetEn?: string;
  subStreet?: string;
  subStreetEn?: string;
  buildingNumber?: string;
  buildingName?: string;
  flatNumber?: string;
  formattedAddress?: string;
}

interface SumsubApplicantInfoPayload {
  firstName?: string;
  firstNameEn?: string;
  lastName?: string;
  lastNameEn?: string;
  email?: string;
  phone?: string;
  dob?: string;
  country?: string;
  nationality?: string;
  tin?: string;
  idDocs?: SumsubIdDocPayload[];
  addresses?: SumsubAddressPayload[];
}

interface SumsubApplicantResponse {
  id?: string;
  type?: string;
  inspectionId?: string;
  externalUserId?: string;
  email?: string;
  phone?: string;
  info?: SumsubApplicantInfoPayload;
  fixedInfo?: SumsubApplicantInfoPayload;
  review?: {
    reviewStatus?: string;
    reviewResult?: { reviewAnswer?: string; reviewRejectType?: string; rejectLabels?: string[] };
  };
}

/** Applicant action (p. ej. `selfieAuth` de face authentication). */
export interface SumsubApplicantAction {
  id?: string;
  externalActionId?: string;
  applicantId?: string;
  type?: string;
  review?: {
    reviewStatus?: string; // init | pending | queued | onHold | completed …
    levelName?: string;
    reviewResult?: { reviewAnswer?: string; rejectLabels?: string[]; reviewRejectType?: string };
  };
  checks?: { answer?: string; checkType?: string }[];
}

/**
 * Traduce una applicant action de Sumsub a verde / rojo / pendiente.
 * GREEN solo con revisión `completed`; un FACE_MATCH o FACE_LIVELINESS en RED se trata como rojo aunque
 * la revisión no esté cerrada (Sumsub no hace face match si el liveness falló).
 */
export function mapSumsubActionResult(action: SumsubApplicantAction | null | undefined): KycActionResult {
  if (!action) return { status: 'pending', actionId: null };
  const answer = String(action.review?.reviewResult?.reviewAnswer ?? '').toUpperCase();
  const reviewStatus = String(action.review?.reviewStatus ?? '').toLowerCase();
  const rejectLabels = action.review?.reviewResult?.rejectLabels ?? [];
  if (reviewStatus === 'completed' && answer === 'GREEN') return { status: 'green', actionId: action.id ?? null, rejectLabels };
  if (answer === 'RED') return { status: 'red', actionId: action.id ?? null, rejectLabels };
  const failedCheck = (action.checks ?? []).some(
    (c) => ['FACE_MATCH', 'FACE_LIVELINESS'].includes(String(c.checkType ?? '').toUpperCase()) && String(c.answer ?? '').toUpperCase() === 'RED',
  );
  if (failedCheck && reviewStatus === 'completed') return { status: 'red', actionId: action.id ?? null, rejectLabels };
  return { status: 'pending', actionId: action.id ?? null };
}

function mapSumsubDocumentType(doc?: SumsubIdDocPayload, isSandboxMock = false): CardHolderDocumentType {
  const rawType = String(doc?.idDocType ?? '').toUpperCase();
  const subType = String(doc?.idDocSubType ?? '').toUpperCase();
  const docCountry = String(doc?.country ?? '').toUpperCase();

  if (rawType === 'PASSPORT') return 'pasaporte';
  if (rawType === 'RESIDENCE_PERMIT') {
    if (subType.includes('PPT') || subType.includes('PROT') || subType.includes('TEMP')) return 'ppt';
    if (subType.includes('PEP') || subType.includes('ESP')) return 'pep';
    return 'cedula_extranjeria';
  }
  if (rawType === 'ID_CARD' && !isSandboxMock && docCountry && !['COL', 'CO', 'COLOMBIA'].includes(docCountry)) {
    return 'cedula_extranjeria';
  }
  return 'cedula_ciudadania';
}

function extractSumsubAddress(info?: SumsubApplicantInfoPayload, fixed?: SumsubApplicantInfoPayload): KycVerifiedAddress | null {
  const addr = info?.addresses?.[0] ?? fixed?.addresses?.[0];
  if (!addr) return null;

  const country = addr.country?.trim();
  const province = (addr.state || addr.stateEn)?.trim();
  const city = (addr.town || addr.townEn)?.trim();
  const zipCode = addr.postCode?.trim();
  const streetName = (addr.street || addr.streetEn || addr.formattedAddress)?.trim();
  const streetNumber = addr.buildingNumber?.trim();
  const district = (addr.subStreet || addr.subStreetEn)?.trim();
  const extraParts = [
    addr.buildingName?.trim(),
    addr.flatNumber?.trim() ? `Apto ${addr.flatNumber.trim()}` : undefined,
  ].filter(Boolean);
  const additionalInfo = extraParts.length > 0 ? extraParts.join(' ') : undefined;

  if (!country && !province && !city && !streetName) return null;
  return { country, province, city, zipCode, streetName, streetNumber, district, additionalInfo };
}

export interface LiveSumsubOptions {
  baseUrl: string;
  appToken: string;
  secretKey: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

/** Sumsub exige ISO 3166-1 alpha-3 (BRA, PER, COL...). */
const ALPHA2_TO_3: Record<string, string> = { CO: 'COL', BR: 'BRA', PE: 'PER', MX: 'MEX', AR: 'ARG', CL: 'CHL', EC: 'ECU', US: 'USA' };
function toAlpha3(country: string): string {
  const c = country.trim().toUpperCase();
  return c.length === 2 ? (ALPHA2_TO_3[c] ?? c) : c;
}

export class LiveSumsubProvider implements KycProvider {
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly opts: LiveSumsubOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  private async request<T>(method: 'GET' | 'POST' | 'PATCH', pathWithQuery: string, body?: unknown): Promise<{ status: number; json: T }> {
    const ts = Math.floor(Date.now() / 1000);
    const bodyStr = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-App-Token': this.opts.appToken,
      'X-App-Access-Ts': String(ts),
      'X-App-Access-Sig': signSumsubRequest(this.opts.secretKey, ts, method, pathWithQuery, bodyStr),
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await this.fetchImpl(this.opts.baseUrl.replace(/\/$/, '') + pathWithQuery, {
        method,
        headers,
        body: body === undefined ? undefined : bodyStr,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      this.opts.logger.error({ err: (err as Error).message, path: pathWithQuery.split('?')[0] }, 'sumsub network error');
      throw new AppError('PROVIDER_ERROR', 'Sumsub no respondió', { provider: 'sumsub' });
    }
    const json = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, json };
  }

  /**
   * Health check: consulta firmada de un applicant inexistente. 404 = Sumsub responde y la firma es válida;
   * 401/403 = credenciales inválidas; 5xx / red = caído.
   */
  async healthCheck(): Promise<void> {
    const { status } = await this.request('GET', '/resources/applicants/-;externalUserId=cuypay-healthcheck/one');
    if (status === 401 || status === 403) throw new AppError('PROVIDER_ERROR', 'Sumsub rechazó las credenciales', { provider: 'sumsub', status });
    if (status >= 500) throw new AppError('PROVIDER_ERROR', `Sumsub respondió ${status}`, { provider: 'sumsub', status });
  }

  async createApplicant(input: {
    externalUserId: string;
    levelName: string;
    email: string;
    phone: string;
    firstName: string;
    lastName: string;
    country: string;
    applicantType?: 'individual' | 'company';
  }) {
    const path = `/resources/applicants?levelName=${encodeURIComponent(input.levelName)}`;
    const emailCheck = validateEmailSyntaxAndDomainRules(input.email);
    const rawPhone = input.phone.trim();
    const isSyntheticCollectorPhone = /^\+5500\d{10}$/.test(rawPhone);
    // No enviamos `firstName`/`lastName` sin verificar en `fixedInfo`: el nivel `idv-and-phone-verification`
    // no tiene paso de edición de datos del solicitante, por lo que cualquier nombre provisional (p. ej. prefijo
    // del correo en recaudadores, razón social/NIT en empresas o nombre parcial) causa rechazo Cross-Check
    // `dataMismatch_fullName`. Sumsub extrae el nombre legal del documento (`info`) y nuestro backend lo aplica.
    const fixedInfo: Record<string, string> = {
      country: toAlpha3(input.country),
    };

    const { status, json } = await this.request<{ id?: string; description?: string; code?: number }>('POST', path, {
      externalUserId: input.externalUserId,
      ...(input.applicantType === 'company' ? { type: 'company' } : {}),
      ...(emailCheck.valid ? { email: emailCheck.email } : {}),
      ...(rawPhone && !isSyntheticCollectorPhone ? { phone: rawPhone } : {}),
      fixedInfo,
    });
    if (status === 409) {
      // Ya existe un applicant con ese externalUserId: lo leemos.
      const existing = await this.request<{ id?: string }>(
        'GET',
        `/resources/applicants/-;externalUserId=${encodeURIComponent(input.externalUserId)}/one`,
      );
      if (existing.status < 300 && existing.json.id) return { applicantId: existing.json.id };
    }
    if (status >= 300 || !json.id) {
      const detail = json.description ? ` (${status}: ${json.description})` : ` (HTTP ${status})`;
      this.opts.logger.warn({ status, code: json.code, description: json.description }, 'sumsub createApplicant failed');
      throw new AppError('PROVIDER_ERROR', `No se pudo crear el applicant en Sumsub${detail}`, { provider: 'sumsub', status });
    }
    return { applicantId: json.id };
  }

  /**
   * Repara applicants individuales creados anteriormente con `fixedInfo.firstName/lastName` provisionales
   * (p. ej. prefijo de correo como `binancebrasil267`, `Usuario`, `CuyPay` o razón social) que dispararon
   * Cross-Check `dataMismatch_fullName`. Si Sumsub ya extrajo el nombre real del documento (`info`),
   * sincroniza `fixedInfo` con ese nombre y relanza la revisión automática (`POST .../status/pending`).
   */
  async repairPlaceholderFixedInfo(input: {
    applicantId?: string | null;
    externalUserId: string;
    email?: string;
    extraPlaceholders?: string[];
  }): Promise<boolean> {
    try {
      let applicant: SumsubApplicantResponse | null = null;
      if (input.applicantId && !input.applicantId.startsWith('mock_applicant_')) {
        const byId = await this.request<SumsubApplicantResponse>(
          'GET',
          `/resources/applicants/${encodeURIComponent(input.applicantId)}/one`,
        );
        if (byId.status < 300 && byId.json?.id) applicant = byId.json;
      }
      if (!applicant) {
        const byExt = await this.request<SumsubApplicantResponse>(
          'GET',
          `/resources/applicants/-;externalUserId=${encodeURIComponent(input.externalUserId)}/one`,
        );
        if (byExt.status < 300 && byExt.json?.id) applicant = byExt.json;
      }
      if (!applicant?.id || applicant.type === 'company') return false;

      const reviewAnswer = String(applicant.review?.reviewResult?.reviewAnswer ?? '').toUpperCase();
      if (reviewAnswer === 'GREEN') return false;

      const fixedFirst = (applicant.fixedInfo?.firstName ?? '').trim();
      const fixedLast = (applicant.fixedInfo?.lastName ?? '').trim();
      if (!fixedFirst && !fixedLast) return false;

      const placeholders = new Set(
        [
          'usuario',
          'cuypay',
          'neo',
          'neo empresas',
          (input.email ?? applicant.email ?? '').split('@')[0] ?? '',
          ...(input.extraPlaceholders ?? []),
        ]
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      );
      const hasPlaceholderFixedName =
        (Boolean(fixedFirst) && placeholders.has(fixedFirst.toLowerCase())) ||
        (Boolean(fixedLast) && placeholders.has(fixedLast.toLowerCase()));

      const reviewRejectType = String(applicant.review?.reviewResult?.reviewRejectType ?? '').toUpperCase();
      const rejectLabels = (applicant.review?.reviewResult?.rejectLabels ?? []).map((l) => String(l).toUpperCase());
      const hasDataMismatchRetry =
        reviewAnswer === 'RED' &&
        reviewRejectType === 'RETRY' &&
        rejectLabels.some((l) => l.includes('PROBLEMATIC_APPLICANT_DATA') || l.includes('INCONSISTENT_PROFILE') || l.includes('DATA_MISMATCH'));

      const info = applicant.info;
      const docs = info?.idDocs ?? [];
      const primaryDoc =
        docs.find((d) => ['ID_CARD', 'RESIDENCE_PERMIT', 'PASSPORT', 'DRIVERS'].includes(String(d.idDocType ?? '').toUpperCase())) ??
        docs[0];
      const rawDocNumber = String(primaryDoc?.number ?? '').trim();
      const isSandboxMock =
        /^mock-/i.test(rawDocNumber) ||
        /mock-doe/i.test(String(info?.lastName ?? '')) ||
        /mock-doe/i.test(String(primaryDoc?.lastName ?? ''));

      const docFirst = isSandboxMock ? '' : (info?.firstName || info?.firstNameEn || primaryDoc?.firstName || '').trim();
      const docLast = isSandboxMock ? '' : (info?.lastName || info?.lastNameEn || primaryDoc?.lastName || '').trim();

      if (!hasPlaceholderFixedName && !hasDataMismatchRetry) return false;

      // Si ya coincide con el documento, no reintentar en bucle.
      if (
        docFirst &&
        docFirst.toLowerCase() === fixedFirst.toLowerCase() &&
        docLast.toLowerCase() === fixedLast.toLowerCase()
      ) {
        return false;
      }

      const patchBody: Record<string, string> = docFirst
        ? {
            firstName: docFirst,
            ...(docLast || fixedLast ? { lastName: docLast } : {}),
          }
        : {
            ...(fixedFirst ? { firstName: '' } : {}),
            ...(fixedLast ? { lastName: '' } : {}),
          };

      const patchRes = await this.request<SumsubApplicantResponse>(
        'PATCH',
        `/resources/applicants/${encodeURIComponent(applicant.id)}/fixedInfo`,
        patchBody,
      );
      if (patchRes.status >= 300) {
        this.opts.logger.warn(
          { applicantId: applicant.id, status: patchRes.status },
          'sumsub fixedInfo repair skipped (permission or status)',
        );
        return false;
      }

      const reviewStatus = String(applicant.review?.reviewStatus ?? '').toLowerCase();
      if (docFirst && !['pending', 'queued', 'prechecked'].includes(reviewStatus)) {
        await this.request(
          'POST',
          `/resources/applicants/${encodeURIComponent(applicant.id)}/status/pending?reason=sync_fixed_info_from_document`,
        );
      }
      this.opts.logger.info(
        { applicantId: applicant.id, syncedFromDoc: Boolean(docFirst) },
        'sumsub placeholder fixedInfo repaired',
      );
      return true;
    } catch (err) {
      this.opts.logger.warn(
        { applicantId: input.applicantId ?? null, err: (err as Error).message },
        'sumsub fixedInfo repair failed (non-fatal)',
      );
      return false;
    }
  }

  async createSdkAccessToken(input: { externalUserId: string; levelName: string; ttlInSecs: number; externalActionId?: string }) {
    const { status, json } = await this.request<{ token?: string }>('POST', '/resources/accessTokens/sdk', {
      userId: input.externalUserId,
      levelName: input.levelName,
      ttlInSecs: input.ttlInSecs,
      // Solo para niveles de tipo "Applicant actions" (face authentication); liga el token a la acción.
      ...(input.externalActionId ? { externalActionId: input.externalActionId } : {}),
    });
    if (status >= 300 || !json.token) {
      this.opts.logger.warn({ status }, 'sumsub access token failed');
      throw new AppError('PROVIDER_ERROR', 'No se pudo obtener el token de Sumsub', { provider: 'sumsub', status });
    }
    return { token: json.token };
  }

  /**
   * Resultado de la face authentication: GET /resources/applicantActions/-;applicantId={id}
   * y se filtra por nuestro externalActionId (único en toda la cuenta Sumsub).
   */
  async getActionResult(input: { applicantId: string; externalActionId: string }): Promise<KycActionResult> {
    const { status, json } = await this.request<{ list?: { items?: SumsubApplicantAction[] }; items?: SumsubApplicantAction[] }>(
      'GET',
      `/resources/applicantActions/-;applicantId=${encodeURIComponent(input.applicantId)}?limit=100&offset=0`,
    );
    if (status === 404) return { status: 'pending', actionId: null };
    if (status >= 300) {
      this.opts.logger.warn({ status }, 'sumsub get applicant actions failed');
      throw new AppError('PROVIDER_ERROR', 'No se pudo consultar la verificación facial en Sumsub', { provider: 'sumsub', status });
    }
    const items = json.list?.items ?? json.items ?? [];
    const action = items.find((a) => a.externalActionId === input.externalActionId);
    if (action?.id && !action.review?.reviewResult?.reviewAnswer) {
      // Detalle completo de la acción (incluye checks) por si la lista vino resumida.
      const one = await this.request<SumsubApplicantAction>('GET', `/resources/applicantActions/${encodeURIComponent(action.id)}/one`);
      if (one.status < 300 && one.json?.id) return mapSumsubActionResult(one.json);
    }
    return mapSumsubActionResult(action);
  }

  async getApplicantProfile(input: { applicantId?: string | null; externalUserId: string }): Promise<KycVerifiedProfile | null> {
    let applicant: SumsubApplicantResponse | null = null;

    if (input.applicantId && !input.applicantId.startsWith('mock_applicant_')) {
      const byId = await this.request<SumsubApplicantResponse>(
        'GET',
        `/resources/applicants/${encodeURIComponent(input.applicantId)}/one`,
      );
      if (byId.status < 300 && byId.json?.id) {
        applicant = byId.json;
      } else if (byId.status >= 500 || byId.status === 401 || byId.status === 403) {
        throw new AppError('PROVIDER_ERROR', 'No se pudo consultar el perfil verificado en Sumsub', {
          provider: 'sumsub',
          status: byId.status,
        });
      }
    }

    if (!applicant) {
      const byExt = await this.request<SumsubApplicantResponse>(
        'GET',
        `/resources/applicants/-;externalUserId=${encodeURIComponent(input.externalUserId)}/one`,
      );
      if (byExt.status === 404) return null;
      if (byExt.status >= 300 || !byExt.json?.id) {
        throw new AppError('PROVIDER_ERROR', 'No se pudo consultar el perfil verificado en Sumsub', {
          provider: 'sumsub',
          status: byExt.status,
        });
      }
      applicant = byExt.json;
    }

    const info = applicant.info;
    const fixed = applicant.fixedInfo;
    const docs = [...(info?.idDocs ?? []), ...(fixed?.idDocs ?? [])];
    const primaryDoc =
      docs.find((d) => ['ID_CARD', 'RESIDENCE_PERMIT', 'PASSPORT', 'DRIVERS'].includes(String(d.idDocType ?? '').toUpperCase())) ??
      docs[0];

    const rawDocNumber = String(primaryDoc?.number ?? '').trim();
    const isSandboxMockDocument =
      /^mock-/i.test(rawDocNumber) ||
      /mock-doe/i.test(String(info?.lastName ?? '')) ||
      /mock-doe/i.test(String(primaryDoc?.lastName ?? ''));

    const hasExtractedName = Boolean(
      info?.firstName || info?.firstNameEn || primaryDoc?.firstName || info?.lastName || info?.lastNameEn || primaryDoc?.lastName,
    );

    const firstName = (
      isSandboxMockDocument
        ? fixed?.firstName || fixed?.firstNameEn || ''
        : hasExtractedName
          ? info?.firstName || info?.firstNameEn || primaryDoc?.firstName || ''
          : fixed?.firstName || fixed?.firstNameEn || ''
    ).trim();

    const lastName = (
      isSandboxMockDocument
        ? fixed?.lastName || fixed?.lastNameEn || ''
        : hasExtractedName
          ? info?.lastName || info?.lastNameEn || primaryDoc?.lastName || ''
          : fixed?.lastName || fixed?.lastNameEn || ''
    ).trim();

    const documentType = mapSumsubDocumentType(primaryDoc, isSandboxMockDocument);
    let documentNumber: string | null = null;
    if (!isSandboxMockDocument && rawDocNumber) {
      documentNumber =
        documentType === 'pasaporte'
          ? rawDocNumber.replace(/[^0-9A-Za-z]/g, '').toUpperCase()
          : rawDocNumber.replace(/\D/g, '') || rawDocNumber.replace(/[^0-9A-Za-z]/g, '');
    } else if (isSandboxMockDocument) {
      const fixedRealDoc = (fixed?.idDocs ?? []).find((d) => d.number && !/^mock-/i.test(d.number));
      if (fixedRealDoc?.number) {
        documentNumber = fixedRealDoc.number.replace(/[^0-9A-Za-z]/g, '');
      }
    }

    const birthdate = (
      isSandboxMockDocument
        ? fixed?.dob || info?.dob || primaryDoc?.dob || null
        : info?.dob || primaryDoc?.dob || fixed?.dob || null
    );

    const nationality = (
      isSandboxMockDocument
        ? fixed?.nationality || fixed?.country || info?.nationality || info?.country || null
        : info?.nationality || info?.country || fixed?.nationality || fixed?.country || null
    );

    const documentCountry = (
      isSandboxMockDocument
        ? fixed?.country || 'COL'
        : primaryDoc?.country || info?.country || fixed?.country || 'COL'
    );

    let emailStepVerified = false;
    let phoneStepVerified = false;
    try {
      const stepsRes = await this.request<Record<string, { reviewResult?: { reviewAnswer?: string } }>>(
        'GET',
        `/resources/applicants/${encodeURIComponent(applicant.id!)}/requiredIdDocsStatus`,
      );
      if (stepsRes.status < 300 && stepsRes.json && typeof stepsRes.json === 'object') {
        emailStepVerified = stepsRes.json.EMAIL_VERIFICATION?.reviewResult?.reviewAnswer === 'GREEN';
        phoneStepVerified = stepsRes.json.PHONE_VERIFICATION?.reviewResult?.reviewAnswer === 'GREEN';
      }
    } catch {
      // Si falla la consulta auxiliar de pasos, continuamos con los datos base del applicant.
    }

    const cleanEmailCandidate = (raw?: string | null): string | null => {
      if (!raw || isPlaceholderEmail(raw)) return null;
      const check = validateEmailSyntaxAndDomainRules(raw);
      return check.valid ? check.email : null;
    };
    const verifiedEmailFromKyc =
      cleanEmailCandidate(info?.email) ??
      (emailStepVerified ? cleanEmailCandidate(applicant.email) : null) ??
      cleanEmailCandidate(fixed?.email);
    const verifiedPhoneFromKyc =
      info?.phone?.trim() ||
      (phoneStepVerified ? applicant.phone?.trim() : null) ||
      fixed?.phone?.trim() ||
      null;

    return {
      applicantId: applicant.id!,
      firstName,
      lastName,
      birthdate: birthdate ? String(birthdate).slice(0, 10) : null,
      nationality,
      documentCountry,
      documentType,
      documentNumber: documentNumber || null,
      isSandboxMockDocument,
      email: verifiedEmailFromKyc ?? cleanEmailCandidate(applicant.email),
      phone: verifiedPhoneFromKyc ?? (applicant.phone?.trim() || null),
      verifiedEmailFromKyc,
      verifiedPhoneFromKyc,
      address: extractSumsubAddress(info, fixed),
      taxId: (info?.tin || fixed?.tin || '').trim() || null,
      reviewAnswer: applicant.review?.reviewResult?.reviewAnswer ?? null,
      hasIdDocument: docs.some((d) => ['ID_CARD', 'RESIDENCE_PERMIT', 'PASSPORT', 'DRIVERS'].includes(String(d.idDocType ?? '').toUpperCase())),
    };
  }

  /**
   * Descarga la foto de selfie / prueba de vida (liveness) verificada en Sumsub.
   * 1) Obtiene applicantId + inspectionId.
   * 2) Busca el imageId de SELFIE en requiredIdDocsStatus o metadata/resources.
   * 3) Descarga el binario desde /resources/inspections/{inspectionId}/resources/{imageId}.
   */
  async getApplicantSelfiePhoto(input: {
    applicantId?: string | null;
    externalUserId: string;
  }): Promise<{ buffer: Buffer; contentType: string } | null> {
    let applicant: SumsubApplicantResponse | null = null;
    if (input.applicantId && !input.applicantId.startsWith('mock_applicant_')) {
      const byId = await this.request<SumsubApplicantResponse>(
        'GET',
        `/resources/applicants/${encodeURIComponent(input.applicantId)}/one`,
      );
      if (byId.status < 300 && byId.json?.id) applicant = byId.json;
    }
    if (!applicant) {
      const byExt = await this.request<SumsubApplicantResponse>(
        'GET',
        `/resources/applicants/-;externalUserId=${encodeURIComponent(input.externalUserId)}/one`,
      );
      if (byExt.status < 300 && byExt.json?.id) applicant = byExt.json;
    }
    if (!applicant?.id || !applicant.inspectionId) return null;

    let imageId: string | null = null;
    try {
      const stepsRes = await this.request<Record<string, { imageIds?: Array<string | number>; reviewResult?: { reviewAnswer?: string } }>>(
        'GET',
        `/resources/applicants/${encodeURIComponent(applicant.id)}/requiredIdDocsStatus`,
      );
      if (stepsRes.status < 300 && stepsRes.json && typeof stepsRes.json === 'object') {
        const selfieIds = stepsRes.json.SELFIE?.imageIds ?? stepsRes.json.SELFIE2?.imageIds ?? [];
        if (selfieIds.length > 0) {
          imageId = String(selfieIds[selfieIds.length - 1]);
        }
      }
    } catch {
      // Fallback a metadata/resources
    }

    if (!imageId) {
      try {
        const metaRes = await this.request<{
          items?: Array<{
            id?: string | number;
            deactivated?: boolean;
            idDocDef?: { idDocType?: string; idDocSubType?: string };
            fileMetadata?: { contentType?: string };
          }>;
        }>('GET', `/resources/applicants/${encodeURIComponent(applicant.id)}/metadata/resources`);
        if (metaRes.status < 300 && Array.isArray(metaRes.json?.items)) {
          const activeImages = metaRes.json.items.filter(
            (item) => !item.deactivated && item.id != null && (item.fileMetadata?.contentType ?? 'image/').startsWith('image/'),
          );
          const selfieItem =
            activeImages.find((item) => {
              const t = String(item.idDocDef?.idDocType ?? '').toUpperCase();
              const st = String(item.idDocDef?.idDocSubType ?? '').toUpperCase();
              return t.includes('SELFIE') || t.includes('LIVENESS') || st.includes('SELFIE') || st.includes('LIVENESS');
            }) ?? null;
          if (selfieItem?.id != null) imageId = String(selfieItem.id);
        }
      } catch {
        // Sin metadatos accesibles
      }
    }

    if (!imageId) return null;

    const pathWithQuery = `/resources/inspections/${encodeURIComponent(applicant.inspectionId)}/resources/${encodeURIComponent(imageId)}`;
    const ts = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      Accept: 'image/*',
      'X-App-Token': this.opts.appToken,
      'X-App-Access-Ts': String(ts),
      'X-App-Access-Sig': signSumsubRequest(this.opts.secretKey, ts, 'GET', pathWithQuery, ''),
    };
    try {
      const res = await this.fetchImpl(this.opts.baseUrl.replace(/\/$/, '') + pathWithQuery, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const contentType = res.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) return null;
      const arr = await res.arrayBuffer();
      if (arr.byteLength === 0) return null;
      return { buffer: Buffer.from(arr), contentType };
    } catch (err) {
      this.opts.logger.warn({ err: (err as Error).message, applicantId: applicant.id }, 'sumsub selfie fetch failed');
      return null;
    }
  }
}

/** Sumsub simulado: tokens opacos; la aprobación llega por webhook firmado (o /v1/dev/kyc/approve). */
export class MockSumsubProvider implements KycProvider {
  readonly isMock = true;
  /** Perfiles verificados simulados por externalUserId (tests / dev). */
  readonly profiles = new Map<string, KycVerifiedProfile | null>();
  /** Fotos selfie simuladas por externalUserId (tests / dev). */
  readonly selfiePhotos = new Map<string, { buffer: Buffer; contentType: string }>();
  /** Resultado simulado de applicant actions por externalActionId (por defecto GREEN). */
  readonly actionResults = new Map<string, KycActionResult['status']>();
  defaultActionResult: KycActionResult['status'] = 'green';
  /** Tokens emitidos (inspección en tests). */
  readonly issuedTokens: { externalUserId: string; levelName: string; externalActionId?: string }[] = [];

  async createApplicant() {
    return { applicantId: `mock_applicant_${randomUUID()}` };
  }
  async createSdkAccessToken(input: { externalUserId: string; levelName: string; externalActionId?: string }) {
    this.issuedTokens.push({ externalUserId: input.externalUserId, levelName: input.levelName, externalActionId: input.externalActionId });
    return { token: `_act-sbx-mock-${input.externalUserId}-${randomUUID()}` };
  }
  async getApplicantProfile(input: { externalUserId: string }): Promise<KycVerifiedProfile | null> {
    return this.profiles.get(input.externalUserId) ?? null;
  }
  async getActionResult(input: { applicantId: string; externalActionId: string }): Promise<KycActionResult> {
    const status = this.actionResults.get(input.externalActionId) ?? this.defaultActionResult;
    return { status, actionId: `mock_action_${input.externalActionId}` };
  }
  async getApplicantSelfiePhoto(input: { externalUserId: string }): Promise<{ buffer: Buffer; contentType: string } | null> {
    return this.selfiePhotos.get(input.externalUserId) ?? null;
  }
}
