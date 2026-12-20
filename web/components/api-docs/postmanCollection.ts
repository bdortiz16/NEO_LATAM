/**
 * Genera una Colección Postman v2.1 lista para importar en Postman o Insomnia
 * con variables preconfiguradas y test script automático que guarda `accessToken` al autenticar.
 */
export function buildPostmanCollection(baseUrl = "https://api.neolatam.com/v1/external", defaultClientId = "neo_live_TU_CLIENT_ID") {
  const bearerHeader = { key: "Authorization", value: "Bearer {{accessToken}}", type: "text" };
  const jsonHeader = { key: "Content-Type", value: "application/json", type: "text" };

  const req = (
    name: string,
    method: "GET" | "POST" | "DELETE",
    path: string,
    opts: { body?: unknown; headers?: { key: string; value: string; type: string }[]; description?: string; testScript?: string[] } = {},
  ) => {
    const cleanPath = path.replace(/^\/+/, "");
    const [pathOnly, queryStr] = cleanPath.split("?");
    const urlObj: Record<string, unknown> = {
      raw: `{{baseUrl}}/${cleanPath}`,
      host: ["{{baseUrl}}"],
      path: pathOnly.split("/").filter(Boolean),
    };
    if (queryStr) {
      urlObj.query = queryStr.split("&").map((pair) => {
        const [k, v] = pair.split("=");
        return { key: k, value: v ?? "" };
      });
    }
    const item: Record<string, unknown> = {
      name,
      request: {
        method,
        header: opts.headers ?? [bearerHeader],
        url: urlObj,
        description: opts.description ?? "",
        ...(opts.body !== undefined
          ? {
              body: {
                mode: "raw",
                raw: JSON.stringify(opts.body, null, 2),
                options: { raw: { language: "json" } },
              },
            }
          : {}),
      },
    };
    if (opts.testScript) {
      item.event = [{ listen: "test", script: { type: "text/javascript", exec: opts.testScript } }];
    }
    return item;
  };

  return {
    info: {
      name: "Neo Empresas · API Bre-B v1",
      description:
        "Colección oficial de la API Bre-B de Neo Empresas (XATECH SERVICES S.A.S.). Configura `clientId` y `clientSecret` en las variables de la colección y ejecuta primero `POST Obtener Access Token`.",
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    variable: [
      { key: "baseUrl", value: baseUrl },
      { key: "clientId", value: defaultClientId },
      { key: "clientSecret", value: "neo_sec_REEMPLAZAR_POR_TU_SECRET" },
      { key: "accessToken", value: "" },
      { key: "collectionId", value: "brk_REEMPLAZAR" },
      { key: "dispersionRef", value: "ERP-PAY-001" },
    ],
    item: [
      {
        name: "1. Autenticación (OAuth 2.0)",
        item: [
          req("Obtener Access Token (15 min)", "POST", "/oauth/token", {
            headers: [jsonHeader],
            description: "Intercambia client_id y client_secret por un JWT Bearer (900 s). Guarda automáticamente accessToken en la colección.",
            body: {
              grant_type: "client_credentials",
              client_id: "{{clientId}}",
              client_secret: "{{clientSecret}}",
            },
            testScript: [
              "if (pm.response.code === 200) {",
              "  const data = pm.response.json();",
              "  if (data.access_token) pm.collectionVariables.set('accessToken', data.access_token);",
              "}",
            ],
          }),
          req("Health Check", "GET", "/health", {
            headers: [],
            description: "Verifica conectividad con la API Bre-B sin autenticación.",
          }),
        ],
      },
      {
        name: "2. Generar (breb:generate)",
        item: [
          req("Crear llave principal Bre-B", "POST", "/breb/primary-key", {
            headers: [bearerHeader, jsonHeader],
            description: "Solo si la empresa aún no tiene llave principal creada.",
            body: { kind: "name", value: "MIEMPRESA" },
          }),
          req("Generar QR Bre-B (llave principal)", "POST", "/breb/qrs", {
            headers: [bearerHeader, jsonHeader, { key: "Idempotency-Key", value: "qr-{{$guid}}", type: "text" }],
            description: "Genera un código QR oficial Bre-B reutilizable o de cobro único ($150.000 COP = 15000000 centavos).",
            body: { usageMode: "single_use", amountMinor: 15000000, expirationSeconds: 1800, label: "Factura #1001" },
          }),
          req("Crear cobro / cuenta Bre-B independiente", "POST", "/breb/collections", {
            headers: [bearerHeader, jsonHeader, { key: "Idempotency-Key", value: "col-{{$guid}}", type: "text" }],
            description: "Crea una llave Bre-B independiente (single_use o multiple_use) y devuelve opcionalmente su QR.",
            body: {
              usageMode: "single_use",
              label: "Pedido #450",
              amountMinor: 25000000,
              expirationSeconds: 3600,
              includeQr: true,
            },
            testScript: [
              "if (pm.response.code === 201) {",
              "  const data = pm.response.json();",
              "  if (data.id) pm.collectionVariables.set('collectionId', data.id);",
              "}",
            ],
          }),
          req("Desactivar cobro / cuenta Bre-B", "DELETE", "/breb/collections/{{collectionId}}", {
            headers: [bearerHeader],
            description: "Deshabilita una cuenta/cobro Bre-B independiente en Mono y Neo.",
          }),
        ],
      },
      {
        name: "3. Consultar (breb:read)",
        item: [
          req("Consultar saldo COP y llave principal", "GET", "/breb/balance"),
          req("Resolver llave Bre-B o QR EMVCo", "POST", "/breb/resolve", {
            headers: [bearerHeader, jsonHeader],
            description: "Consulta el directorio federado Bre-B para validar titular, banco y obtener targetId antes de dispersar.",
            body: { value: "3001234567" },
          }),
          req("Listar QRs de llave principal", "GET", "/breb/qrs"),
          req("Listar cobros / cuentas Bre-B", "GET", "/breb/collections"),
          req("Consultar detalle y pagos de un cobro Bre-B", "GET", "/breb/collections/{{collectionId}}"),
          req("Obtener imagen QR de un cobro Bre-B", "GET", "/breb/collections/{{collectionId}}/qr"),
          req("Listar dispersiones salientes", "GET", "/breb/dispersions?limit=50"),
          req("Consultar dispersión por ID o externalReference", "GET", "/breb/dispersions/{{dispersionRef}}"),
          req("Listar movimientos COP", "GET", "/breb/movements?limit=50"),
        ],
      },
      {
        name: "4. Dispersar (breb:disperse)",
        item: [
          req("Ejecutar dispersión inmediata Bre-B", "POST", "/breb/dispersions", {
            headers: [bearerHeader, jsonHeader, { key: "Idempotency-Key", value: "disp-{{$guid}}", type: "text" }],
            description: "Envía dinero COP inmediato hacia cualquier llave Bre-B. Idempotency-Key es OBLIGATORIO.",
            body: {
              targetKey: "3001234567",
              amountMinor: 8000000,
              description: "Pago proveedor factura #980",
              externalReference: "ERP-PAY-001",
            },
          }),
        ],
      },
    ],
  };
}
