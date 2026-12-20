# Neo Empresas · API Bre-B (Documentación Técnica v1.0)

API REST B2B de **Neo Empresas (XATECH SERVICES S.A.S.)** para integrar pagos inmediatos **Bre-B** en Colombia desde backends, ERP, pasarelas de pago o plataformas de recaudo y tesorería.

- **Portal de documentación interactiva (público):** `https://empresas.neolatam.com/docs/api/`
- **Especificación OpenAPI 3.0.3 (Swagger / Postman / Insomnia):** `https://api.neolatam.com/v1/external/openapi.json`
- **Base URL (Producción):** `https://api.neolatam.com/v1/external`
- **Consola de credenciales y contrato electrónico:** `https://empresas.neolatam.com/empresas/` → menú **Productos → API** (solo web)

---

## 1. Requisitos previos y gobernanza legal

1. Cuenta **Neo Empresas** aprobada (KYC/KYB empresarial aprobado) y módulo `apiAccess` habilitado.
2. Firma electrónica del **Contrato de Uso de API Bre-B** (versión vigente `1.0-2026`, conforme a Ley 527 de 1999, Decreto 2364 de 2012, Circular Externa DSP-465 del Banco de la República, Ley 1581 de 2012 y régimen SAGRILAFT) dentro del portal web `empresas.neolatam.com`.
3. Creación de una credencial OAuth 2.0 (`client_id` + `client_secret`) validada por OTP al correo corporativo. El `client_secret` y el `webhookSecret` (`whsec_...`) se muestran **una sola vez** al momento de crearse o rotarse.

---

## 2. Convenciones generales

- **Formato:** `application/json; charset=utf-8` sobre HTTPS (TLS 1.2+).
- **Montos:** siempre en **centavos COP** (entero en peticiones, string entero en respuestas para evitar pérdida de precisión).
  - Ejemplo: `$100.000 COP` = `10000000`; monto mínimo operativo = `10000` (`$100 COP`).
- **Fechas:** ISO-8601 en UTC (`2026-12-20T18:00:00.000Z`). Los cupos diarios de dispersión se reinician a las `00:00` hora de Bogotá (`America/Bogota`).
- **Errores estándar:**

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Descripción legible del error",
    "details": {}
  }
}
```

---

## 3. Autenticación (OAuth 2.0 Client Credentials)

### `POST /v1/external/oauth/token`

Intercambia `client_id` y `client_secret` por un **Access Token JWT Bearer** con vigencia de **900 segundos (15 minutos)**.

- **Rate limit:** `20 req/min`.
- **Anti fuerza bruta:** 5 intentos fallidos consecutivos bloquean temporalmente la credencial durante 15 minutos (`HTTP 429`).
- **Acepta:** HTTP Basic Auth (`Authorization: Basic base64(client_id:client_secret)`, recomendado) o cuerpo JSON.

```bash
curl -X POST https://api.neolatam.com/v1/external/oauth/token \
  -u "neo_live_TU_CLIENT_ID:neo_sec_TU_CLIENT_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"grant_type":"client_credentials"}'
```

Respuesta `200 OK`:

```json
{
  "token_type": "Bearer",
  "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6ImF0K2p3dCJ9...",
  "expires_in": 900,
  "scope": "breb:read breb:generate breb:disperse",
  "client_id": "neo_live_a1b2c3d4e5f60718293a4b5c"
}
```

### Scopes disponibles

| Scope | Descripción | Rate limit |
| --- | --- | --- |
| `breb:read` | Consultar saldos COP, resolver llaves/QRs Bre-B, consultar QRs, cobros, dispersiones y movimientos. | `120 req/min` |
| `breb:generate` | Crear llave principal, generar QRs Bre-B, crear y desactivar cobros/cuentas Bre-B independientes. | `40 req/min` |
| `breb:disperse` | Ejecutar dispersiones inmediatas salientes por Bre-B (sujetas a topes por operación y diario). | `20 req/min` |

> **Controles de seguridad activos:** lista blanca opcional de IPs/CIDR (IPv4/IPv6), revocación y rotación instantánea vía `tokenVersion`, kill-switch administrativo en vivo y auditoría por operación.

---

## 4. Catálogo completo de endpoints (15)

### Sistema (públicos)

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/v1/external/health` | Estado de salud de la API (`{ ok: true, service, version, time }`). |
| `GET` | `/v1/external/openapi.json` | Especificación oficial OpenAPI 3.0.3 (cacheable 5 min). |

### Autenticación

| Método | Ruta | Scope | Descripción |
| --- | --- | --- | --- |
| `POST` | `/v1/external/oauth/token` | *(Basic / JSON)* | Emite Access Token JWT Bearer (vigencia 15 min). |

### Generar (`breb:generate`)

| Método | Ruta | Idempotencia | Descripción |
| --- | --- | --- | --- |
| `POST` | `/v1/external/breb/primary-key` | No | Crea la llave fija principal Bre-B de la empresa (`kind: name\|document\|number`, `value`). |
| `POST` | `/v1/external/breb/qrs` | Opcional | Genera código QR oficial Bre-B sobre la llave principal (`single_use` o `multiple_use`). |
| `POST` | `/v1/external/breb/collections` | Opcional | Crea cuenta o cobro Bre-B independiente (`single_use` temporal o `multiple_use` permanente; `includeQr: true` opcional). |
| `DELETE` | `/v1/external/breb/collections/{id}` | No | Desactiva definitivamente una cuenta o cobro Bre-B independiente. |

### Consultar (`breb:read`)

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/v1/external/breb/balance` | Saldo disponible y retenido en centavos COP, llave principal y tarifa vigente. |
| `POST` | `/v1/external/breb/resolve` | Resuelve una llave Bre-B o cadena QR EMVCo en el directorio federado (`holderName`, `bankName`, `targetId`). |
| `GET` | `/v1/external/breb/qrs` | Lista los códigos QR generados sobre la llave principal. |
| `GET` | `/v1/external/breb/collections` | Lista cuentas y cobros Bre-B independientes con estado y saldo recaudado. |
| `GET` | `/v1/external/breb/collections/{id}` | Detalle actualizado de un cobro Bre-B (`brk_...` o `bbcol_...`) y su arreglo `payments[]`. |
| `GET` | `/v1/external/breb/collections/{id}/qr` | Obtiene la imagen QR oficial (`imageDataUrl`) de un cobro Bre-B. |
| `GET` | `/v1/external/breb/dispersions?limit=50` | Lista dispersiones salientes por Bre-B (`limit`: 1 a 200). |
| `GET` | `/v1/external/breb/dispersions/{id}` | Consulta y concilia en vivo una dispersión por ID Neo (`txn_...`), `externalReference` o `providerRef`. |
| `GET` | `/v1/external/breb/movements?type=&limit=50` | Lista movimientos COP (`type`: `deposit` o `transfer`, `limit`: 1 a 200) con pagador y `endToEndId`. |

### Dispersar (`breb:disperse`)

| Método | Ruta | Idempotencia | Descripción |
| --- | --- | --- | --- |
| `POST` | `/v1/external/breb/dispersions` | **Obligatoria** | Ejecuta una dispersión inmediata saliente por Bre-B. |

#### Ejemplo de dispersión segura

1. (Recomendado) Resuelve primero la llave con `POST /v1/external/breb/resolve` para verificar el titular y obtener `targetId`.
2. Envía `POST /v1/external/breb/dispersions` con un `Idempotency-Key` único (8 a 128 caracteres, p. ej. UUIDv4 por orden de pago):

```bash
curl -X POST https://api.neolatam.com/v1/external/breb/dispersions \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: disp-erp-2026-0001" \
  -d '{
    "targetKey": "3001234567",
    "targetId": "bbtgt_01JXYZ99AA",
    "holderName": "MARIA FERNANDA GOMEZ",
    "amountMinor": 8000000,
    "description": "Pago proveedor factura #980",
    "externalReference": "ERP-PAY-001"
  }'
```

#### Semántica de códigos HTTP en `POST /v1/external/breb/dispersions`

- **`201 Created`:** Dispersión creada (`status`: `completed`, `pending` o `failed`).
- **`200 OK` (`idempotentReplay: true`):** Reintento seguro con la misma `Idempotency-Key` y el mismo payload; **no** debita dos veces.
- **`202 Accepted`:** Respuesta ambigua del proveedor Bre-B. El saldo queda retenido en `heldMinor` mientras Neo concilia automáticamente; consulta `GET /v1/external/breb/dispersions/{id}` o espera el webhook. **No** generes una nueva `Idempotency-Key`.
- **`409 IDEMPOTENCY_CONFLICT`:** Reutilizaste la misma `Idempotency-Key` con un monto o destinatario distinto.
- **`422 INSUFFICIENT_FUNDS` / `LIMIT_EXCEEDED`:** Saldo insuficiente o tope por operación/diario superado.
- **`424 PROVIDER_ERROR`:** Rechazo definitivo de Bre-B; los fondos retenidos se liberan inmediatamente.

---

## 5. Webhooks firmados (HMAC-SHA256)

Si configuras una `webhookUrl` HTTPS pública en tu credencial, Neo envía notificaciones firmadas en tiempo real para los eventos:

- `breb.deposit.credited`
- `breb.dispersion.completed`
- `breb.dispersion.failed`

### Encabezados enviados

- `X-Neo-Event`: nombre del evento.
- `X-Neo-Signature`: `t=<unix_seconds>,v1=<hex_hmac_sha256>` donde el mensaje firmado es `` `${t}.${rawBody}` `` usando tu `webhookSecret` (`whsec_...`).

### Verificación recomendada (Node.js)

```js
import crypto from "node:crypto";

export function verifyNeoWebhook(rawBody, signatureHeader, webhookSecret, maxAgeSeconds = 300) {
  const parts = Object.fromEntries(
    String(signatureHeader || "").split(",").map((kv) => kv.split("="))
  );
  const ts = Number(parts.t);
  const sig = parts.v1;
  if (!Number.isFinite(ts) || !sig) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - ts) > maxAgeSeconds) return false;

  const expected = crypto
    .createHmac("sha256", webhookSecret)
    .update(`${ts}.${rawBody}`, "utf8")
    .digest("hex");

  const a = Buffer.from(sig, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

---

## 6. Códigos de error y reintentos

| HTTP | Código | ¿Reintentar? | Acción sugerida |
| --- | --- | --- | --- |
| `400` | `VALIDATION_ERROR` | No | Corrige los campos del payload o la cabecera `Idempotency-Key`. |
| `401` | `UNAUTHORIZED` | Sí (con nuevo token) | Renueva el Access Token en `POST /oauth/token`. |
| `403` | `FORBIDDEN` | No | Verifica scopes, lista blanca de IPs o estado activo de la credencial/empresa. |
| `404` | `NOT_FOUND` | No | Recurso o llave Bre-B inexistente. |
| `409` | `IDEMPOTENCY_CONFLICT` / `CONFLICT` | No | Revisa conflicto de `Idempotency-Key` o estado de la llave. |
| `422` | `INSUFFICIENT_FUNDS` / `LIMIT_EXCEEDED` | No | Fondea la cuenta COP o ajusta topes en el portal web Neo Empresas. |
| `424` | `PROVIDER_ERROR` | Evaluar con nueva key | Rechazo definitivo de Bre-B (fondos liberados). |
| `429` | `RATE_LIMITED` | Sí (backoff) | Respeta `retryAfterSeconds` y reduce la cadencia. |
| `5xx` | `INTERNAL_ERROR` | Sí (misma `Idempotency-Key`) | Reintenta con backoff exponencial conservando la misma `Idempotency-Key`. |
