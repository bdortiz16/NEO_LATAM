"use client";

import { useMemo, useState } from "react";
import { buildPostmanCollection } from "./postmanCollection";

export interface DocsClientOption {
  id: string;
  name: string;
  clientId: string;
}

type Category = "all" | "auth" | "generate" | "query" | "disperse";
type Lang = "curl" | "node" | "python" | "php";

interface FieldDoc {
  name: string;
  location: "header" | "path" | "query" | "body";
  type: string;
  required: boolean;
  description: string;
}

interface EndpointDoc {
  id: string;
  category: Exclude<Category, "all">;
  method: "GET" | "POST" | "DELETE";
  path: string;
  title: string;
  scope: string | null;
  rateLimit: string;
  summary: string;
  notes?: string[];
  fields: FieldDoc[];
  requestExample?: Record<string, unknown>;
  headersExample?: Record<string, string>;
  responseStatus: number;
  responseExample: unknown;
  extraResponses?: { code: number; label: string; example: unknown }[];
}

const ENDPOINTS: EndpointDoc[] = [
  {
    id: "oauth-token",
    category: "auth",
    method: "POST",
    path: "/oauth/token",
    title: "Obtener Access Token (OAuth 2.0 Client Credentials)",
    scope: null,
    rateLimit: "20 req/min",
    summary:
      "Intercambia tu Client ID y Client Secret por un JWT Bearer de corta duración (900 s / 15 min). Acepta HTTP Basic Auth (recomendado) o JSON.",
    notes: [
      "Almacena en caché el token en memoria de tu servidor y renuévalo ~60 segundos antes de expirar.",
      "Tras 5 intentos consecutivos fallidos con secreto inválido, la credencial se bloquea 15 minutos (HTTP 429).",
      "Si envías el parámetro opcional `scope`, solo puede ser un subconjunto de los permisos asignados a la credencial.",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Basic base64(id:secret)", required: false, description: "Recomendado: HTTP Basic con Client ID y Client Secret. Alternativa: enviarlos en el JSON." },
      { name: "grant_type", location: "body", type: "string", required: false, description: "Debe ser `client_credentials`." },
      { name: "client_id", location: "body", type: "string", required: false, description: "Identificador público (`neo_live_...`). Obligatorio si no se usa Basic Auth." },
      { name: "client_secret", location: "body", type: "string", required: false, description: "Clave secreta (`neo_sec_...`). Obligatoria si no se usa Basic Auth." },
      { name: "scope", location: "body", type: "string", required: false, description: "Opcional: permisos separados por espacio (ej. `breb:read breb:generate`)." },
    ],
    requestExample: { grant_type: "client_credentials" },
    responseStatus: 200,
    responseExample: {
      token_type: "Bearer",
      access_token: "eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9...",
      expires_in: 900,
      scope: "breb:read breb:generate breb:disperse",
      client_id: "neo_live_a1b2c3d4e5f60718293a4b5c",
    },
    extraResponses: [
      { code: 401, label: "Credenciales inválidas / revocadas", example: { error: { code: "UNAUTHORIZED", message: "Credenciales de cliente inválidas.", details: {} } } },
      { code: 403, label: "IP fuera de lista blanca", example: { error: { code: "FORBIDDEN", message: "Tu dirección IP no está autorizada en la lista blanca de esta credencial.", details: {} } } },
      { code: 429, label: "Bloqueo temporal por fuerza bruta", example: { error: { code: "RATE_LIMITED", message: "Credencial bloqueada temporalmente por múltiples intentos fallidos.", details: { retryAfterSeconds: 900 } } } },
    ],
  },
  {
    id: "breb-primary-key",
    category: "generate",
    method: "POST",
    path: "/breb/primary-key",
    title: "Crear llave principal fija Bre-B",
    scope: "breb:generate",
    rateLimit: "40 req/min",
    summary: "Crea la llave Bre-B principal permanente de la empresa si aún no tiene una registrada.",
    notes: [
      "Mono antepone el prefijo institucional `@XT` al sufijo normalizado (2 a 12 caracteres alfanuméricos).",
      "Si la empresa ya tiene llave principal activa, devuelve `409 BREB_KEY_EXISTS`.",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:generate`." },
      { name: "kind", location: "body", type: '"name" | "document" | "number"', required: true, description: "Tipo de sufijo: nombre comercial, NIT/documento o número celular." },
      { name: "value", location: "body", type: "string", required: true, description: "Valor base para construir el sufijo (ej. `ANDINA` o `901555444`)." },
    ],
    requestExample: { kind: "name", value: "ANDINA" },
    responseStatus: 201,
    responseExample: {
      id: "brk_01JXYZ8A9B2C",
      status: "active",
      key: "@XTMX82K1ANDINA",
      kind: "name",
      collectionId: "bbcol_01JXYZ...",
      createdAt: "2026-12-20T18:00:00.000Z",
    },
  },
  {
    id: "breb-create-qr",
    category: "generate",
    method: "POST",
    path: "/breb/qrs",
    title: "Generar código QR oficial Bre-B (llave principal)",
    scope: "breb:generate",
    rateLimit: "40 req/min",
    summary: "Genera un código QR Bre-B oficial reutilizable (`multiple_use`) o de cobro único con monto exacto y vencimiento (`single_use`).",
    notes: [
      "Requiere que la empresa ya tenga llave principal Bre-B activa.",
      "Para `single_use`, `amountMinor` es obligatorio (mínimo `10000` = $100 COP). Ejemplo: $150.000 COP = `15000000`.",
      "El campo `imageDataUrl` viene listo para renderizarse directamente en `<img src={imageDataUrl} />`.",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:generate`." },
      { name: "Idempotency-Key", location: "header", type: "string (8-128)", required: false, description: "Recomendado: evita generar dos QRs ante reintentos de red." },
      { name: "usageMode", location: "body", type: '"single_use" | "multiple_use"', required: false, description: "Por defecto `single_use`." },
      { name: "amountMinor", location: "body", type: "integer (centavos COP)", required: false, description: "Obligatorio si `single_use`. Mínimo `10000` ($100 COP)." },
      { name: "expirationSeconds", location: "body", type: "integer (60 - 2592000)", required: false, description: "Segundos de vigencia (ej. `1800` = 30 min, máx. 30 días)." },
      { name: "label", location: "body", type: "string (máx. 80)", required: false, description: "Etiqueta interna o número de factura." },
    ],
    headersExample: { "Idempotency-Key": "qr-factura-2026-001" },
    requestExample: { usageMode: "single_use", amountMinor: 15000000, expirationSeconds: 1800, label: "Factura #1001" },
    responseStatus: 201,
    responseExample: {
      id: "bbqr_01JXYZ8A9B2C",
      state: "active",
      usageMode: "single_use",
      amountMinor: "15000000",
      imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
      expiresAt: "2026-12-20T18:30:00.000Z",
      label: "Factura #1001",
    },
  },
  {
    id: "breb-create-collection",
    category: "generate",
    method: "POST",
    path: "/breb/collections",
    title: "Crear cuenta o cobro Bre-B independiente",
    scope: "breb:generate",
    rateLimit: "40 req/min",
    summary: "Crea una llave Bre-B independiente (temporal `single_use` para un pedido/factura o permanente `multiple_use` para un cliente/sucursal) con saldo y conciliación aislados.",
    notes: [
      "Si envías `includeQr: true` y Mono aprovisiona la llave al instante, la respuesta incluye el objeto `qr` con `imageDataUrl`.",
      "Si `state` vuelve como `pending`, consulta `GET /breb/collections/{id}` o `GET /breb/collections/{id}/qr` unos segundos después.",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:generate`." },
      { name: "Idempotency-Key", location: "header", type: "string (8-128)", required: false, description: "Recomendado para evitar llaves duplicadas en reintentos." },
      { name: "usageMode", location: "body", type: '"single_use" | "multiple_use"', required: false, description: "Por defecto `single_use` (cobro único con expiración)." },
      { name: "label", location: "body", type: "string (2-80)", required: true, description: "Nombre del cobro, cliente, factura o punto de venta." },
      { name: "suffix", location: "body", type: "string (2-12 A-Z0-9)", required: false, description: "Sufijo personalizado opcional para la llave `@XT...`." },
      { name: "amountMinor", location: "body", type: "integer (centavos COP)", required: false, description: "Obligatorio en `single_use`. Mínimo `10000` ($100 COP)." },
      { name: "expirationSeconds", location: "body", type: "integer (300 - 2592000)", required: false, description: "Vigencia en segundos para `single_use` (por defecto 86400 = 24h)." },
      { name: "includeQr", location: "body", type: "boolean", required: false, description: "Si `true`, adjunta el QR oficial en la misma respuesta si ya está lista." },
    ],
    headersExample: { "Idempotency-Key": "col-pedido-2026-001" },
    requestExample: { usageMode: "single_use", label: "Pedido #450", amountMinor: 25000000, expirationSeconds: 3600, includeQr: true },
    responseStatus: 201,
    responseExample: {
      id: "brk_01JXYZ8A9B2C",
      collectionId: "bbcol_01JXYZ8A9B2C",
      label: "Pedido #450",
      usageMode: "single_use",
      key: "@XT92AB34PEDIDO450",
      state: "active",
      amountMinor: "25000000",
      collectedMinor: "0",
      spentMinor: "0",
      balanceMinor: "0",
      expiresAt: "2026-12-20T19:00:00.000Z",
      paidAt: null,
      createdAt: "2026-12-20T18:00:00.000Z",
      qr: { id: "bbqr_01JXYZ...", imageDataUrl: "data:image/png;base64,...", usageMode: "single_use", amountMinor: "25000000", expiresAt: "2026-12-20T19:00:00.000Z" },
    },
  },
  {
    id: "breb-delete-collection",
    category: "generate",
    method: "DELETE",
    path: "/breb/collections/{id}",
    title: "Desactivar cobro o cuenta Bre-B independiente",
    scope: "breb:generate",
    rateLimit: "40 req/min",
    summary: "Deshabilita definitivamente una cuenta o cobro Bre-B independiente en Mono para que no reciba más pagos.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:generate`." },
      { name: "id", location: "path", type: "string", required: true, description: "ID de la cuenta Bre-B (`brk_...`)." },
    ],
    responseStatus: 200,
    responseExample: { disabled: true, id: "brk_01JXYZ8A9B2C" },
  },
  {
    id: "breb-balance",
    category: "query",
    method: "GET",
    path: "/breb/balance",
    title: "Consultar saldo COP, llave principal y tarifa vigente",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Devuelve el saldo disponible y retenido en centavos COP, el estado de la llave principal Bre-B y la regla de tarifa de dispersión vigente.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
    ],
    responseStatus: 200,
    responseExample: {
      businessId: "usr_01JXYZ...",
      legalName: "COMERCIALIZADORA ANDINA SAS",
      nit: "901555444",
      balance: { currency: "COP", availableMinor: "250000000", heldMinor: "0" },
      primaryKey: { id: "brk_01JXYZ...", status: "active", key: "@XTMX82K1ANDINA", kind: "name", collectionId: "bbcol_...", createdAt: "2026-12-10T14:20:00.000Z" },
      transferFeeRule: { mode: "none", percent: 0, fixedMinor: "0", minMinor: "0" },
      asOf: "2026-12-20T18:05:00.000Z",
    },
  },
  {
    id: "breb-resolve",
    category: "query",
    method: "POST",
    path: "/breb/resolve",
    title: "Resolver llave Bre-B o QR EMVCo en el directorio federado",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Consulta el directorio federado Bre-B para validar que la llave existe y obtener nombre del titular, entidad financiera, documento (si aplica) y `targetId`.",
    notes: [
      "Acepta celulares (ej. `3001234567`), correos, documentos, llaves alfanuméricas (`@llave`) o cadenas QR EMVCo completas (`format: 'emvco_qr'`).",
      "Se recomienda llamar este endpoint antes de dispersar y pasar `targetId` + `holderName` a `POST /breb/dispersions`.",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "value", location: "body", type: "string (3-500)", required: true, description: "Llave Bre-B o payload completo del código QR EMVCo." },
      { name: "format", location: "body", type: '"plain_key" | "emvco_qr"', required: false, description: "Opcional (se autodetecta si se omite)." },
    ],
    requestExample: { value: "3001234567" },
    responseStatus: 200,
    responseExample: {
      key: "3001234567",
      holderName: "MARIA FERNANDA GOMEZ",
      bankName: "Bancolombia",
      targetId: "bbtgt_01JXYZ99AA",
      documentType: "CC",
      documentNumber: "1020304050",
    },
    extraResponses: [
      { code: 404, label: "Llave inexistente en Bre-B", example: { error: { code: "NOT_FOUND", message: "No encontramos esa llave Bre-B. Verifica e intenta de nuevo.", details: {} } } },
    ],
  },
  {
    id: "breb-list-qrs",
    category: "query",
    method: "GET",
    path: "/breb/qrs",
    title: "Listar QRs de la llave principal",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Lista los códigos QR asociados a la llave Bre-B principal de la empresa.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
    ],
    responseStatus: 200,
    responseExample: {
      items: [
        { id: "bbqr_01JXYZ...", state: "active", usageMode: "multiple_use", amountMinor: null, imageDataUrl: "data:image/png;base64,...", expiresAt: null, label: "Caja principal" },
      ],
    },
  },
  {
    id: "breb-list-collections",
    category: "query",
    method: "GET",
    path: "/breb/collections",
    title: "Listar cuentas y cobros Bre-B independientes",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Devuelve todas las llaves y cobros Bre-B independientes creados por la empresa con su estado, recaudado, gastado y saldo disponible.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
    ],
    responseStatus: 200,
    responseExample: {
      items: [
        { id: "brk_01JXYZ...", collectionId: "bbcol_01JXYZ...", label: "Pedido #450", usageMode: "single_use", key: "@XT92AB34PEDIDO450", state: "paid", amountMinor: "25000000", collectedMinor: "25000000", spentMinor: "0", balanceMinor: "25000000", expiresAt: "2026-12-20T19:00:00.000Z", paidAt: "2026-12-20T18:12:04.000Z", createdAt: "2026-12-20T18:00:00.000Z" },
      ],
    },
  },
  {
    id: "breb-get-collection",
    category: "query",
    method: "GET",
    path: "/breb/collections/{id}",
    title: "Consultar estado y pagos recibidos de un cobro Bre-B",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Consulta y concilia en vivo con Mono un cobro Bre-B específico (por `brk_...` o `bbcol_...`) devolviendo estado actual y el arreglo `payments[]` con datos del pagador y E2E.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "id", location: "path", type: "string", required: true, description: "ID de Neo (`brk_...`) o `collectionId` (`bbcol_...`)." },
    ],
    responseStatus: 200,
    responseExample: {
      id: "brk_01JXYZ...",
      collectionId: "bbcol_01JXYZ...",
      label: "Pedido #450",
      usageMode: "single_use",
      key: "@XT92AB34PEDIDO450",
      state: "paid",
      amountMinor: "25000000",
      collectedMinor: "25000000",
      balanceMinor: "25000000",
      paidAt: "2026-12-20T18:12:04.000Z",
      payments: [
        { id: "txn_01JXYZ...", amountMinor: "25000000", currency: "COP", status: "completed", payerName: "JUAN CARLOS PEREZ", payerDocument: "1020304050", endToEndId: "E00000000202612201812ABC", providerRef: "bbatt_...", createdAt: "2026-12-20T18:12:04.000Z" },
      ],
    },
  },
  {
    id: "breb-get-collection-qr",
    category: "query",
    method: "GET",
    path: "/breb/collections/{id}/qr",
    title: "Obtener imagen QR oficial de un cobro Bre-B",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Devuelve (o genera si aún no existía) la imagen QR oficial Bre-B en Data URL para una cuenta/cobro independiente.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "id", location: "path", type: "string", required: true, description: "ID del cobro (`brk_...`)." },
    ],
    responseStatus: 200,
    responseExample: {
      id: "bbqr_01JXYZ...",
      imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
      usageMode: "single_use",
      amountMinor: "25000000",
      expiresAt: "2026-12-20T19:00:00.000Z",
    },
  },
  {
    id: "breb-list-dispersions",
    category: "query",
    method: "GET",
    path: "/breb/dispersions",
    title: "Listar dispersiones salientes por Bre-B",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Lista las dispersiones/transferencias salientes COP más recientes de la empresa.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "limit", location: "query", type: "integer (1-200)", required: false, description: "Cantidad máxima de registros (por defecto `50`)." },
    ],
    responseStatus: 200,
    responseExample: {
      items: [
        { id: "txn_01JXYZ...", externalReference: "ERP-PAY-001", status: "completed", currency: "COP", amountMinor: "8000000", feeMinor: "0", totalDebitMinor: "8000000", holderName: "MARIA FERNANDA GOMEZ", targetSummary: "API Bre-B · 3001234567", providerRef: "bbtrf_01JXYZ...", createdAt: "2026-12-20T18:15:00.000Z", updatedAt: "2026-12-20T18:15:02.000Z" },
      ],
    },
  },
  {
    id: "breb-get-dispersion",
    category: "query",
    method: "GET",
    path: "/breb/dispersions/{id}",
    title: "Consultar estado de una dispersión (por ID o externalReference)",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Busca una dispersión por su ID interno (`txn_...`), tu `externalReference` (ej. `ERP-PAY-001`) o el `providerRef` de Mono. Si sigue `pending`, sincroniza el estado en vivo con Mono.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "id", location: "path", type: "string", required: true, description: "ID `txn_...`, `externalReference` o `providerRef`." },
    ],
    responseStatus: 200,
    responseExample: {
      id: "txn_01JXYZ...",
      externalReference: "ERP-PAY-001",
      status: "completed",
      currency: "COP",
      amountMinor: "8000000",
      feeMinor: "0",
      totalDebitMinor: "8000000",
      holderName: "MARIA FERNANDA GOMEZ",
      targetSummary: "API Bre-B · 3001234567",
      description: "Pago proveedor factura #980",
      sourceAccountId: null,
      providerRef: "bbtrf_01JXYZ...",
      endToEndId: "E00000000202612201815XYZ",
      failureReason: null,
      apiClientId: "neo_live_a1b2c3d4e5f60718293a4b5c",
      createdAt: "2026-12-20T18:15:00.000Z",
      updatedAt: "2026-12-20T18:15:02.000Z",
    },
  },
  {
    id: "breb-movements",
    category: "query",
    method: "GET",
    path: "/breb/movements",
    title: "Listar movimientos COP (depósitos y transferencias)",
    scope: "breb:read",
    rateLimit: "120 req/min",
    summary: "Devuelve el extracto reciente de depósitos entrantes y dispersiones salientes COP para conciliación contable/ERP.",
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:read`." },
      { name: "type", location: "query", type: '"deposit" | "transfer"', required: false, description: "Filtra solo ingresos (`deposit`) o salidas/movimientos (`transfer`)." },
      { name: "limit", location: "query", type: "integer (1-200)", required: false, description: "Cantidad máxima de registros (por defecto `50`)." },
    ],
    responseStatus: 200,
    responseExample: {
      items: [
        { id: "txn_01JXYZ...", type: "deposit", direction: "in", payerName: "JUAN CARLOS PEREZ", payerDocument: "1020304050", endToEndId: "E00000000202612201812ABC", amountMinor: "25000000", currency: "COP", status: "completed", providerRef: "bbatt_...", createdAt: "2026-12-20T18:12:04.000Z" },
      ],
    },
  },
  {
    id: "breb-disperse",
    category: "disperse",
    method: "POST",
    path: "/breb/dispersions",
    title: "Ejecutar dispersión inmediata por Bre-B",
    scope: "breb:disperse",
    rateLimit: "30 req/min",
    summary: "Transfiere fondos COP de forma inmediata hacia cualquier llave Bre-B en Colombia. Requiere encabezado `Idempotency-Key` único y respeta los topes por operación y diarios de la credencial.",
    notes: [
      "OBLIGATORIO enviar `Idempotency-Key` (8-128 caracteres, ej. UUIDv4). Si reintentas con la misma clave y mismo payload, devuelve `200` con `idempotentReplay: true` sin debitar dos veces.",
      "Si reutilizas una `Idempotency-Key` con un monto o llave destino diferente, responde `409 IDEMPOTENCY_CONFLICT`.",
      "Si omites `targetId` o `holderName`, Neo consulta automáticamente el directorio Bre-B antes de debitar el saldo.",
      "Si el proveedor responde de forma ambigua o timeout, Neo devuelve `202` con `status: 'pending'` manteniendo los fondos retenidos hasta conciliar el estado definitivo (consulta luego `GET /breb/dispersions/{id}`).",
    ],
    fields: [
      { name: "Authorization", location: "header", type: "Bearer <token>", required: true, description: "Access token con scope `breb:disperse`." },
      { name: "Idempotency-Key", location: "header", type: "string (8-128)", required: true, description: "Clave única por intención de pago. Obligatoria para prevenir pagos duplicados." },
      { name: "targetKey", location: "body", type: "string (2-160)", required: true, description: "Llave Bre-B destino (celular, correo, documento o `@llave`)." },
      { name: "amountMinor", location: "body", type: "integer (centavos COP)", required: true, description: "Monto a dispersar en centavos COP (mínimo `10000` = $100 COP)." },
      { name: "targetId", location: "body", type: "string | null", required: false, description: "ID resuelto (`bbtgt_...`) obtenido en `POST /breb/resolve`." },
      { name: "holderName", location: "body", type: "string | null", required: false, description: "Nombre del titular destino (si se omite, Neo lo autocompleta al resolver)." },
      { name: "description", location: "body", type: "string (máx. 140)", required: false, description: "Concepto o referencia contable del pago." },
      { name: "sourceAccountId", location: "body", type: "string | null", required: false, description: "Opcional: ID `brk_...` de subcuenta Bre-B origen (por defecto cuenta principal)." },
      { name: "externalReference", location: "body", type: "string (máx. 96)", required: false, description: "Tu identificador interno (ej. `ERP-PAY-001`) para consultar luego en `/dispersions/{id}`." },
    ],
    headersExample: { "Idempotency-Key": "disp-erp-2026-0001" },
    requestExample: {
      targetKey: "3001234567",
      amountMinor: 8000000,
      description: "Pago proveedor factura #980",
      externalReference: "ERP-PAY-001",
    },
    responseStatus: 201,
    responseExample: {
      id: "txn_01JXYZ8A9B2C",
      externalReference: "ERP-PAY-001",
      status: "completed",
      currency: "COP",
      amountMinor: "8000000",
      feeMinor: "0",
      totalDebitMinor: "8000000",
      holderName: "MARIA FERNANDA GOMEZ",
      targetSummary: "API Bre-B · 3001234567",
      description: "Pago proveedor factura #980",
      sourceAccountId: null,
      providerRef: "bbtrf_01JXYZ...",
      endToEndId: "E00000000202612201815XYZ",
      failureReason: null,
      apiClientId: "neo_live_a1b2c3d4e5f60718293a4b5c",
      idempotentReplay: false,
      createdAt: "2026-12-20T18:15:00.000Z",
      updatedAt: "2026-12-20T18:15:02.000Z",
    },
    extraResponses: [
      { code: 200, label: "Reintento idempotente (sin doble cobro)", example: { id: "txn_01JXYZ8A9B2C", status: "completed", idempotentReplay: true } },
      { code: 202, label: "Pendiente de conciliación (resultado ambiguo)", example: { id: "txn_01JXYZ8A9B2C", status: "pending", failureReason: "provider_ambiguous_pending_reconciliation", idempotentReplay: false } },
      { code: 409, label: "Conflicto de Idempotency-Key", example: { error: { code: "IDEMPOTENCY_CONFLICT", message: "La idempotencyKey ya se usó con otro cuerpo", details: {} } } },
      { code: 422, label: "Saldo insuficiente o tope excedido", example: { error: { code: "LIMIT_EXCEEDED", message: "El monto excede el tope por operación configurado para esta credencial ($50.000.000).", details: {} } } },
    ],
  },
];

const ERROR_TABLE = [
  { http: "400", code: "VALIDATION_ERROR", meaning: "Cuerpo JSON, parámetros o encabezado `Idempotency-Key` inválidos o faltantes.", retry: "No — corrige el payload." },
  { http: "401", code: "UNAUTHORIZED", meaning: "Token expirado (>15 min), secreto inválido o credencial pausada/rotada/revocada.", retry: "Solicita nuevo token en `/oauth/token`." },
  { http: "403", code: "FORBIDDEN / ACCOUNT_FROZEN", meaning: "Falta el scope requerido, IP fuera de la lista blanca o módulo API apagado por administración.", retry: "No — revisa permisos/IPs en el portal." },
  { http: "404", code: "NOT_FOUND", meaning: "Llave Bre-B destino inexistente o ID de cobro/dispersión no encontrado.", retry: "No — verifica el identificador." },
  { http: "409", code: "IDEMPOTENCY_CONFLICT / CONFLICT", meaning: "Reutilizaste una `Idempotency-Key` con un payload distinto, o recurso en conflicto.", retry: "Usa una nueva clave si es otra operación." },
  { http: "422", code: "INSUFFICIENT_FUNDS / LIMIT_EXCEEDED", meaning: "Saldo COP insuficiente o tope por operación/diario de la credencial superado.", retry: "No — fondea la cuenta o ajusta límites." },
  { http: "424", code: "PROVIDER_ERROR", meaning: "Rechazo definitivo del proveedor Bre-B (los fondos fueron liberados automáticamente).", retry: "Verifica la llave destino antes de reintentar." },
  { http: "429", code: "RATE_LIMITED", meaning: "Excediste el rate limit por minuto o la credencial fue bloqueada 15 min por 5 fallos.", retry: "Sí — espera `details.retryAfterSeconds`." },
];

function buildEndpointSnippet(ep: EndpointDoc, lang: Lang, baseUrl: string, clientId: string): string {
  const samplePath = ep.path.replace("{id}", ep.id.includes("dispersion") ? "ERP-PAY-001" : "brk_01JXYZ8A9B2C");
  const fullUrl = `${baseUrl}${samplePath}`;

  if (ep.id === "oauth-token") {
    if (lang === "curl") {
      return `curl -X POST "${fullUrl}" \\
  -u "${clientId}:TU_CLIENT_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{"grant_type":"client_credentials"}'`;
    }
    if (lang === "node") {
      return `const res = await fetch("${fullUrl}", {
  method: "POST",
  headers: {
    "Authorization": "Basic " + Buffer.from("${clientId}:" + process.env.NEO_CLIENT_SECRET).toString("base64"),
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ grant_type: "client_credentials" }),
});
const { access_token, expires_in } = await res.json();`;
    }
    if (lang === "python") {
      return `import os, requests

res = requests.post(
    "${fullUrl}",
    auth=("${clientId}", os.environ["NEO_CLIENT_SECRET"]),
    json={"grant_type": "client_credentials"},
    timeout=10,
)
token = res.json()["access_token"]`;
    }
    return `<?php
$ch = curl_init("${fullUrl}");
curl_setopt_array($ch, [
  CURLOPT_POST => true,
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_USERPWD => "${clientId}:" . getenv("NEO_CLIENT_SECRET"),
  CURLOPT_HTTPHEADER => ["Content-Type: application/json"],
  CURLOPT_POSTFIELDS => json_encode(["grant_type" => "client_credentials"]),
]);
$data = json_decode(curl_exec($ch), true);
$token = $data["access_token"];`;
  }

  const extraHeaders = ep.headersExample ?? {};
  if (lang === "curl") {
    const lines = [`curl -X ${ep.method} "${fullUrl}" \\`, `  -H "Authorization: Bearer $ACCESS_TOKEN"`];
    for (const [k, v] of Object.entries(extraHeaders)) lines.push(`  -H "${k}: ${v}"`);
    if (ep.requestExample) {
      lines.push(`  -H "Content-Type: application/json"`);
      lines.push(`  -d '${JSON.stringify(ep.requestExample)}'`);
    }
    return lines
      .map((l, idx) => (idx === lines.length - 1 ? l : l.endsWith("\\") ? l : `${l} \\`))
      .join("\n");
  }

  if (lang === "node") {
    const hdrEntries = [`    "Authorization": \`Bearer \${accessToken}\`,`, ...Object.entries(extraHeaders).map(([k, v]) => `    "${k}": "${v}",`)];
    if (ep.requestExample) hdrEntries.push(`    "Content-Type": "application/json",`);
    return `const res = await fetch("${fullUrl}", {
  method: "${ep.method}",
  headers: {
${hdrEntries.join("\n")}
  },${ep.requestExample ? `\n  body: JSON.stringify(${JSON.stringify(ep.requestExample, null, 2).replace(/\n/g, "\n  ")}),` : ""}
});
const data = await res.json();`;
  }

  if (lang === "python") {
    const hdrObj: Record<string, string> = { Authorization: "f'Bearer {token}'", ...extraHeaders };
    const hdrLines = Object.entries(hdrObj)
      .map(([k, v]) => (k === "Authorization" ? `        "Authorization": f"Bearer {token}",` : `        "${k}": "${v}",`))
      .join("\n");
    return `res = requests.${ep.method.toLowerCase()}(
    "${fullUrl}",
    headers={
${hdrLines}
    },${ep.requestExample ? `\n    json=${JSON.stringify(ep.requestExample, null, 4).replace(/\n/g, "\n    ").replace(/: true/g, ": True").replace(/: false/g, ": False").replace(/: null/g, ": None")},` : ""}
    timeout=15,
)
data = res.json()`;
  }

  const phpHeaders = [`"Authorization: Bearer " . $token`, ...Object.entries(extraHeaders).map(([k, v]) => `"${k}: ${v}"`)];
  if (ep.requestExample) phpHeaders.push(`"Content-Type: application/json"`);
  return `<?php
$ch = curl_init("${fullUrl}");
curl_setopt_array($ch, [
  CURLOPT_CUSTOMREQUEST => "${ep.method}",
  CURLOPT_RETURNTRANSFER => true,
  CURLOPT_HTTPHEADER => [${phpHeaders.join(", ")}],${ep.requestExample ? `\n  CURLOPT_POSTFIELDS => json_encode(${JSON.stringify(ep.requestExample)}),` : ""}
]);
$data = json_decode(curl_exec($ch), true);`;
}

function CopyButton({ text, label = "Copiar" }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setOk(true);
          setTimeout(() => setOk(false), 1600);
        } catch {
          /* ignore */
        }
      }}
      style={{
        border: "1px solid #d8deea",
        background: "#ffffff",
        color: "#0f172a",
        borderRadius: 8,
        padding: "5px 10px",
        font: "inherit",
        fontSize: 12,
        fontWeight: 600,
        cursor: "pointer",
      }}
    >
      {ok ? "Copiado ✓" : label}
    </button>
  );
}

const METHOD_STYLE: Record<EndpointDoc["method"], { bg: string; fg: string; border: string }> = {
  GET: { bg: "#eff6ff", fg: "#1d4ed8", border: "#bfdbfe" },
  POST: { bg: "#ecfdf5", fg: "#047857", border: "#a7f3d0" },
  DELETE: { bg: "#fff1f2", fg: "#be123c", border: "#fecdd3" },
};

const CATEGORY_LABEL: Record<Category, string> = {
  all: "Todos (15)",
  auth: "Autenticación (1)",
  generate: "Generar Bre-B (4)",
  query: "Consultar Bre-B (9)",
  disperse: "Dispersar Bre-B (1)",
};

export function BrebApiDocsReference({
  baseUrl = "https://api.neolatam.com/v1/external",
  clients = [],
  standalone = false,
}: {
  baseUrl?: string;
  clients?: DocsClientOption[];
  standalone?: boolean;
}) {
  const [category, setCategory] = useState<Category>("all");
  const [search, setSearch] = useState("");
  const [lang, setLang] = useState<Lang>("curl");
  const [selectedClientId, setSelectedClientId] = useState(clients[0]?.clientId ?? "neo_live_TU_CLIENT_ID");
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({
    "oauth-token": true,
    "breb-create-collection": true,
    "breb-disperse": true,
  });
  const [webhookLang, setWebhookLang] = useState<"node" | "python">("node");

  const cid = selectedClientId || "neo_live_TU_CLIENT_ID";
  const openApiUrl = `${baseUrl.replace(/\/+$/, "")}/openapi.json`;
  const publicDocsUrl = "https://empresas.neolatam.com/docs/api/";

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ENDPOINTS.filter((ep) => {
      if (category !== "all" && ep.category !== category) return false;
      if (!q) return true;
      return `${ep.method} ${ep.path} ${ep.title} ${ep.summary} ${ep.scope ?? ""}`.toLowerCase().includes(q);
    });
  }, [category, search]);

  function toggleOpen(id: string) {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function expandAll(open: boolean) {
    const next: Record<string, boolean> = {};
    for (const ep of filtered) next[ep.id] = open;
    setOpenIds(next);
  }

  function downloadPostman() {
    const col = buildPostmanCollection(baseUrl, cid);
    const blob = new Blob([JSON.stringify(col, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "neo-empresas-api-breb.postman_collection.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  const webhookCode =
    webhookLang === "node"
      ? `import crypto from "node:crypto";

export function verifyNeoWebhook(rawBody, signatureHeader, webhookSecret) {
  // Header: X-Neo-Signature: t=1766254500,v1=<hmac_sha256_hex>
  const parts = Object.fromEntries(signatureHeader.split(",").map((p) => p.split("=")));
  const ts = Number(parts.t);
  const sig = parts.v1 || "";
  // Ventana anti-replay de 5 minutos
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
    return false;
  }
  const expected = crypto.createHmac("sha256", webhookSecret).update(\`\${ts}.\${rawBody}\`).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(sig, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}`
      : `import hmac, hashlib, time

def verify_neo_webhook(raw_body: str, signature_header: str, webhook_secret: str) -> bool:
    parts = dict(item.split("=", 1) for item in signature_header.split(",") if "=" in item)
    ts = int(parts.get("t", "0"))
    sig = parts.get("v1", "")
    # Ventana anti-replay de 5 minutos
    if abs(int(time.time()) - ts) > 300:
        return False
    expected = hmac.new(
        webhook_secret.encode("utf-8"),
        f"{ts}.{raw_body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, sig)`;

  const cardStyle: React.CSSProperties = {
    background: "#ffffff",
    border: "1px solid #e5e8f0",
    borderRadius: 16,
    padding: 22,
    boxShadow: "0 1px 3px rgba(15, 23, 42, 0.04)",
  };

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Barra de descargas y especificaciones técnicas */}
      <div style={{ ...cardStyle, display: "grid", gap: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 14, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 11.5, fontWeight: 800, color: "#2b3bff", textTransform: "uppercase", letterSpacing: "0.08em" }}>
              Especificación Oficial · OpenAPI 3.0.3 · REST JSON
            </div>
            <h2 style={{ margin: "4px 0 6px", fontSize: 20, color: "#0f172a" }}>Documentación Técnica — API Bre-B Neo Empresas</h2>
            <p style={{ margin: 0, fontSize: 13.5, color: "#475569", maxWidth: 720, lineHeight: 1.55 }}>
              Referencia completa de los 15 endpoints para <strong>generar</strong> QRs y llaves Bre-B, <strong>consultar</strong> saldos,
              directorio y movimientos, y <strong>dispersar</strong> fondos COP en tiempo real con OAuth 2.0, idempotencia y webhooks firmados.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              onClick={downloadPostman}
              style={{
                border: 0,
                borderRadius: 10,
                padding: "9px 14px",
                background: "#2b3bff",
                color: "#ffffff",
                font: "inherit",
                fontSize: 13,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              Descargar colección Postman (.json)
            </button>
            <a
              href={openApiUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                border: "1px solid #d8deea",
                borderRadius: 10,
                padding: "9px 14px",
                background: "#ffffff",
                color: "#0f172a",
                textDecoration: "none",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Ver OpenAPI 3.0 (.json) ↗
            </a>
            {!standalone ? (
              <a
                href="/docs/api/"
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  border: "1px solid #dbe2ff",
                  borderRadius: 10,
                  padding: "9px 14px",
                  background: "#eef1ff",
                  color: "#2b3bff",
                  textDecoration: "none",
                  fontSize: 13,
                  fontWeight: 700,
                }}
              >
                Abrir página pública de Docs ↗
              </a>
            ) : null}
          </div>
        </div>

        {/* URLs y enlace compartible para el equipo técnico */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: 12,
            background: "#f8f9fc",
            border: "1px solid #e5e8f0",
            borderRadius: 12,
            padding: 14,
          }}
        >
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>URL Base Producción</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              <code style={{ fontSize: 12.5, fontWeight: 700, color: "#1e3a8a" }}>{baseUrl}</code>
              <CopyButton text={baseUrl} />
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>Enlace público para tu equipo dev</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              <code style={{ fontSize: 12.5, fontWeight: 700, color: "#1e3a8a" }}>{publicDocsUrl}</code>
              <CopyButton text={publicDocsUrl} />
            </div>
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 700, color: "#64748b", textTransform: "uppercase" }}>OpenAPI Schema URL</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              <code style={{ fontSize: 12.5, fontWeight: 700, color: "#1e3a8a" }}>{openApiUrl}</code>
              <CopyButton text={openApiUrl} />
            </div>
          </div>
        </div>

        {/* Reglas fundamentales */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
          {[
            {
              t: "Montos en centavos COP",
              d: "Todos los montos son enteros en centavos: $100 COP = 10000 · $100.000 COP = 10000000. Mínimo por operación: $100 COP.",
            },
            {
              t: "OAuth 2.0 · 15 minutos",
              d: "Autentica con Client ID + Client Secret en POST /oauth/token. Cachea el Bearer JWT y renuévalo antes de los 900 segundos.",
            },
            {
              t: "Permisos (Scopes) y Rate Limit",
              d: "breb:read (120/min) · breb:generate (40/min) · breb:disperse (30/min) · OAuth (20/min). Límites diarios en hora Bogotá.",
            },
            {
              t: "Idempotency-Key obligatorio",
              d: "En POST /breb/dispersions es obligatorio enviar un UUID único en el header Idempotency-Key para garantizar cero pagos duplicados.",
            },
          ].map((item) => (
            <div key={item.t} style={{ padding: 13, borderRadius: 12, border: "1px solid #e5e8f0", background: "#ffffff" }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, color: "#0f172a" }}>{item.t}</div>
              <div style={{ fontSize: 12.5, color: "#475569", marginTop: 4, lineHeight: 1.5 }}>{item.d}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Controles del explorador de endpoints */}
      <div style={{ ...cardStyle, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {(["all", "auth", "generate", "query", "disperse"] as Category[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                style={{
                  border: category === cat ? "1px solid #2b3bff" : "1px solid #d8deea",
                  background: category === cat ? "#2b3bff" : "#ffffff",
                  color: category === cat ? "#ffffff" : "#334155",
                  borderRadius: 9,
                  padding: "7px 12px",
                  font: "inherit",
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {CATEGORY_LABEL[cat]}
              </button>
            ))}
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {clients.length > 0 ? (
              <select
                value={selectedClientId}
                onChange={(e) => setSelectedClientId(e.target.value)}
                aria-label="Seleccionar Client ID para ejemplos"
                style={{
                  border: "1px solid #d8deea",
                  borderRadius: 9,
                  padding: "7px 10px",
                  font: "inherit",
                  fontSize: 12.5,
                  background: "#ffffff",
                }}
              >
                {clients.map((c) => (
                  <option key={c.id} value={c.clientId}>
                    {c.name} ({c.clientId})
                  </option>
                ))}
              </select>
            ) : null}
            <div style={{ display: "inline-flex", background: "#f1f4f9", padding: 3, borderRadius: 9, gap: 2 }}>
              {(["curl", "node", "python", "php"] as Lang[]).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLang(l)}
                  style={{
                    border: 0,
                    borderRadius: 7,
                    padding: "5px 10px",
                    font: "inherit",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: "pointer",
                    background: lang === l ? "#ffffff" : "transparent",
                    color: lang === l ? "#0f172a" : "#475569",
                    boxShadow: lang === l ? "0 1px 2px rgba(15,23,42,0.1)" : "none",
                  }}
                >
                  {l === "curl" ? "cURL" : l === "node" ? "Node.js" : l === "python" ? "Python" : "PHP"}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filtrar endpoints por ruta, nombre o scope (ej. disperse, qr, resolve, balance)…"
            style={{
              flex: 1,
              minWidth: 220,
              border: "1px solid #d8deea",
              borderRadius: 10,
              padding: "9px 13px",
              font: "inherit",
              fontSize: 13.5,
            }}
          />
          <button
            type="button"
            onClick={() => expandAll(true)}
            style={{ border: "1px solid #d8deea", background: "#fff", borderRadius: 9, padding: "8px 12px", font: "inherit", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
          >
            Expandir todos
          </button>
          <button
            type="button"
            onClick={() => expandAll(false)}
            style={{ border: "1px solid #d8deea", background: "#fff", borderRadius: 9, padding: "8px 12px", font: "inherit", fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}
          >
            Contraer
          </button>
        </div>

        {/* Lista de endpoints interactivos tipo Swagger */}
        <div style={{ display: "grid", gap: 10 }}>
          {filtered.map((ep) => {
            const isOpen = Boolean(openIds[ep.id]);
            const ms = METHOD_STYLE[ep.method];
            const snippet = buildEndpointSnippet(ep, lang, baseUrl, cid);

            return (
              <div
                key={ep.id}
                style={{
                  border: isOpen ? "1.5px solid #cbd5e1" : "1px solid #e5e8f0",
                  borderRadius: 13,
                  overflow: "hidden",
                  background: "#ffffff",
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleOpen(ep.id)}
                  aria-expanded={isOpen}
                  style={{
                    width: "100%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    padding: "13px 16px",
                    border: 0,
                    background: isOpen ? "#f8f9fc" : "#ffffff",
                    cursor: "pointer",
                    textAlign: "left",
                    font: "inherit",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", minWidth: 0 }}>
                    <span
                      style={{
                        display: "inline-block",
                        minWidth: 56,
                        textAlign: "center",
                        padding: "3px 8px",
                        borderRadius: 7,
                        fontSize: 11.5,
                        fontWeight: 800,
                        background: ms.bg,
                        color: ms.fg,
                        border: `1px solid ${ms.border}`,
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {ep.method}
                    </span>
                    <code style={{ fontSize: 13.5, fontWeight: 700, color: "#0f172a" }}>{ep.path}</code>
                    <span style={{ fontSize: 13, color: "#475569" }}>{ep.title}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                    {ep.scope ? (
                      <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#eef1ff", color: "#2b3bff", fontFamily: "var(--font-mono)" }}>
                        {ep.scope}
                      </span>
                    ) : (
                      <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#f1f5f9", color: "#334155" }}>
                        OAuth 2.0
                      </span>
                    )}
                    <span style={{ fontSize: 11, color: "#64748b" }}>{ep.rateLimit}</span>
                    <span style={{ fontSize: 13, color: "#64748b", fontWeight: 700 }}>{isOpen ? "▾" : "▸"}</span>
                  </div>
                </button>

                {isOpen ? (
                  <div style={{ padding: "16px 18px 20px", borderTop: "1px solid #e5e8f0", display: "grid", gap: 16 }}>
                    <p style={{ margin: 0, fontSize: 13.5, color: "#334155", lineHeight: 1.55 }}>{ep.summary}</p>

                    {ep.notes && ep.notes.length > 0 ? (
                      <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4, fontSize: 12.5, color: "#475569", lineHeight: 1.5 }}>
                        {ep.notes.map((n, i) => (
                          <li key={i}>{n}</li>
                        ))}
                      </ul>
                    ) : null}

                    {/* Tabla de parámetros */}
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 800, color: "#0f172a", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>
                        Parámetros y encabezados
                      </div>
                      <div style={{ overflowX: "auto", border: "1px solid #e5e8f0", borderRadius: 10 }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                          <thead>
                            <tr style={{ background: "#f8f9fc", textAlign: "left", color: "#64748b", borderBottom: "1px solid #e5e8f0" }}>
                              <th style={{ padding: "8px 10px" }}>Campo</th>
                              <th style={{ padding: "8px 10px" }}>Ubicación</th>
                              <th style={{ padding: "8px 10px" }}>Tipo</th>
                              <th style={{ padding: "8px 10px" }}>Descripción</th>
                            </tr>
                          </thead>
                          <tbody>
                            {ep.fields.map((f) => (
                              <tr key={`${f.location}-${f.name}`} style={{ borderBottom: "1px solid #f1f5f9" }}>
                                <td style={{ padding: "8px 10px", whiteSpace: "nowrap" }}>
                                  <code style={{ fontWeight: 700, color: "#0f172a" }}>{f.name}</code>
                                  {f.required ? (
                                    <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 800, color: "#be123c" }}>*req</span>
                                  ) : null}
                                </td>
                                <td style={{ padding: "8px 10px", color: "#64748b", fontFamily: "var(--font-mono)", fontSize: 11.5 }}>{f.location}</td>
                                <td style={{ padding: "8px 10px", color: "#2b3bff", fontFamily: "var(--font-mono)", fontSize: 11.5 }}>{f.type}</td>
                                <td style={{ padding: "8px 10px", color: "#334155" }}>{f.description}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    {/* Ejemplo de petición y respuesta lado a lado */}
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14 }}>
                      <div style={{ display: "grid", gap: 6, alignContent: "start" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: "#0f172a", textTransform: "uppercase" }}>
                            Ejemplo ({lang === "curl" ? "cURL" : lang === "node" ? "Node.js" : lang === "python" ? "Python" : "PHP"})
                          </span>
                          <CopyButton text={snippet} />
                        </div>
                        <pre
                          style={{
                            margin: 0,
                            padding: 13,
                            borderRadius: 11,
                            background: "#0b1238",
                            color: "#e2e8f0",
                            fontSize: 12,
                            lineHeight: 1.55,
                            overflowX: "auto",
                          }}
                        >
                          {snippet}
                        </pre>
                      </div>

                      <div style={{ display: "grid", gap: 6, alignContent: "start" }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: "#047857", textTransform: "uppercase" }}>
                            Respuesta HTTP {ep.responseStatus}
                          </span>
                          <CopyButton text={JSON.stringify(ep.responseExample, null, 2)} />
                        </div>
                        <pre
                          style={{
                            margin: 0,
                            padding: 13,
                            borderRadius: 11,
                            background: "#0f172a",
                            color: "#a7f3d0",
                            fontSize: 12,
                            lineHeight: 1.55,
                            overflowX: "auto",
                          }}
                        >
                          {JSON.stringify(ep.responseExample, null, 2)}
                        </pre>
                      </div>
                    </div>

                    {ep.extraResponses && ep.extraResponses.length > 0 ? (
                      <div style={{ display: "grid", gap: 6 }}>
                        <div style={{ fontSize: 12, fontWeight: 800, color: "#64748b", textTransform: "uppercase" }}>
                          Otras respuestas posibles
                        </div>
                        <div style={{ display: "grid", gap: 8 }}>
                          {ep.extraResponses.map((er) => (
                            <div
                              key={`${er.code}-${er.label}`}
                              style={{ padding: "8px 12px", borderRadius: 9, background: "#f8f9fc", border: "1px solid #e5e8f0", fontSize: 12 }}
                            >
                              <div style={{ fontWeight: 700, color: er.code < 300 ? "#047857" : "#be123c", marginBottom: 4 }}>
                                HTTP {er.code} · {er.label}
                              </div>
                              <code style={{ color: "#334155", wordBreak: "break-all" }}>{JSON.stringify(er.example)}</code>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      {/* Webhooks y verificación HMAC-SHA256 */}
      <div style={{ ...cardStyle, display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h2 style={{ margin: "0 0 4px", fontSize: 18, color: "#0f172a" }}>Webhooks en tiempo real (HTTPS + HMAC-SHA256)</h2>
            <div style={{ fontSize: 13, color: "#64748b" }}>
              Configura una URL HTTPS pública en tu credencial para recibir notificaciones firmadas cuando llegue un cobro o finalice una dispersión.
            </div>
          </div>
          <div style={{ display: "inline-flex", background: "#f1f4f9", padding: 3, borderRadius: 9, gap: 2 }}>
            {(["node", "python"] as const).map((wl) => (
              <button
                key={wl}
                type="button"
                onClick={() => setWebhookLang(wl)}
                style={{
                  border: 0,
                  borderRadius: 7,
                  padding: "5px 10px",
                  font: "inherit",
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: "pointer",
                  background: webhookLang === wl ? "#ffffff" : "transparent",
                  color: webhookLang === wl ? "#0f172a" : "#475569",
                }}
              >
                {wl === "node" ? "Node.js" : "Python"}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", fontSize: 12.5 }}>
          <span style={{ padding: "4px 10px", borderRadius: 999, background: "#ecfdf5", color: "#047857", fontWeight: 700, fontFamily: "var(--font-mono)" }}>
            breb.deposit.credited
          </span>
          <span style={{ padding: "4px 10px", borderRadius: 999, background: "#eff6ff", color: "#1d4ed8", fontWeight: 700, fontFamily: "var(--font-mono)" }}>
            breb.dispersion.completed
          </span>
          <span style={{ padding: "4px 10px", borderRadius: 999, background: "#fff1f2", color: "#be123c", fontWeight: 700, fontFamily: "var(--font-mono)" }}>
            breb.dispersion.failed
          </span>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14 }}>
          <div style={{ display: "grid", gap: 6, alignContent: "start" }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: "#0f172a", textTransform: "uppercase" }}>Payload del evento</div>
            <pre style={{ margin: 0, padding: 13, borderRadius: 11, background: "#0f172a", color: "#e2e8f0", fontSize: 12, lineHeight: 1.55, overflowX: "auto" }}>
              {JSON.stringify(
                {
                  id: "evt_8a9b0c1d2e3f4a5b",
                  type: "breb.deposit.credited",
                  createdAt: "2026-12-20T18:12:04.000Z",
                  data: {
                    transactionId: "txn_01JXYZ...",
                    externalReference: null,
                    status: "completed",
                    direction: "in",
                    currency: "COP",
                    amountMinor: "25000000",
                    feeMinor: "0",
                    payerName: "JUAN CARLOS PEREZ",
                    payerDocument: "1020304050",
                    endToEndId: "E00000000202612201812ABC",
                    providerRef: "bbatt_...",
                  },
                },
                null,
                2,
              )}
            </pre>
          </div>

          <div style={{ display: "grid", gap: 6, alignContent: "start" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 12, fontWeight: 800, color: "#0f172a", textTransform: "uppercase" }}>
                Verificación de firma X-Neo-Signature
              </span>
              <CopyButton text={webhookCode} />
            </div>
            <pre style={{ margin: 0, padding: 13, borderRadius: 11, background: "#0b1238", color: "#e2e8f0", fontSize: 12, lineHeight: 1.55, overflowX: "auto" }}>
              {webhookCode}
            </pre>
          </div>
        </div>
      </div>

      {/* Códigos de error y estados */}
      <div style={{ ...cardStyle, display: "grid", gap: 14 }}>
        <div>
          <h2 style={{ margin: "0 0 4px", fontSize: 18, color: "#0f172a" }}>Códigos de error y política de reintentos</h2>
          <div style={{ fontSize: 13, color: "#64748b" }}>
            Todos los errores siguen el formato uniforme <code>{`{"error":{"code":"...","message":"...","details":{}}}`}</code>.
          </div>
        </div>
        <div style={{ overflowX: "auto", border: "1px solid #e5e8f0", borderRadius: 10 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
            <thead>
              <tr style={{ background: "#f8f9fc", textAlign: "left", color: "#64748b", borderBottom: "1px solid #e5e8f0" }}>
                <th style={{ padding: "9px 12px" }}>HTTP</th>
                <th style={{ padding: "9px 12px" }}>Código</th>
                <th style={{ padding: "9px 12px" }}>Significado</th>
                <th style={{ padding: "9px 12px" }}>¿Reintentar?</th>
              </tr>
            </thead>
            <tbody>
              {ERROR_TABLE.map((row) => (
                <tr key={row.code} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={{ padding: "9px 12px", fontWeight: 800, color: "#0f172a" }}>{row.http}</td>
                  <td style={{ padding: "9px 12px", fontFamily: "var(--font-mono)", fontWeight: 700, color: "#be123c" }}>{row.code}</td>
                  <td style={{ padding: "9px 12px", color: "#334155" }}>{row.meaning}</td>
                  <td style={{ padding: "9px 12px", color: "#475569" }}>{row.retry}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
