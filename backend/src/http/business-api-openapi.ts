/**
 * Especificación OpenAPI 3.0.3 oficial de la API Bre-B de Neo Empresas.
 * Expuesta públicamente en `GET /v1/external/openapi.json` para importar en Swagger, Postman, Insomnia o Redoc.
 */
export function buildBusinessApiOpenApiSpec(serverUrl = 'https://api.neolatam.com/v1/external') {
  const errorResponse = (description: string, exampleCode: string, exampleMessage: string) => ({
    description,
    content: {
      'application/json': {
        schema: { $ref: '#/components/schemas/ErrorResponse' },
        example: { error: { code: exampleCode, message: exampleMessage, details: {} } },
      },
    },
  });

  return {
    openapi: '3.0.3',
    info: {
      title: 'Neo Empresas · API Bre-B',
      version: '1.0.0',
      description:
        'API REST B2B de Neo Empresas (XATECH SERVICES S.A.S.) para generar QRs y cobros Bre-B, consultar saldos, directorio federado, cobros y movimientos, y ejecutar dispersiones inmediatas en COP. Todos los montos están en centavos COP (10000000 = $100.000 COP).',
      contact: {
        name: 'Soporte Técnico Neo Empresas',
        email: 'empresas@neolatam.com',
        url: 'https://empresas.neolatam.com/docs/api/',
      },
    },
    servers: [
      {
        url: serverUrl,
        description: 'Servidor principal API Bre-B (Producción)',
      },
    ],
    tags: [
      { name: 'Autenticación', description: 'Intercambio de Client ID y Client Secret por Access Token OAuth 2.0 (15 min).' },
      { name: 'Generar (Bre-B)', description: 'Generación de llave principal, códigos QR Bre-B y cobros/cuentas Bre-B independientes.' },
      { name: 'Consultar (Bre-B)', description: 'Consulta de saldos COP, directorio federado Bre-B, cobros, dispersiones y movimientos.' },
      { name: 'Dispersar (Bre-B)', description: 'Envío de dispersiones inmediatas salientes por Bre-B con idempotencia obligatoria.' },
      { name: 'Sistema', description: 'Diagnóstico y especificación OpenAPI.' },
    ],
    components: {
      securitySchemes: {
        BasicAuth: {
          type: 'http',
          scheme: 'basic',
          description: 'Client ID como usuario y Client Secret como contraseña (solo para POST /oauth/token).',
        },
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token obtenido en POST /oauth/token (vigencia 900 segundos / 15 minutos).',
        },
      },
      parameters: {
        IdempotencyKeyRequired: {
          name: 'Idempotency-Key',
          in: 'header',
          required: true,
          description: 'Clave única (8 a 128 caracteres, ej. UUIDv4) por intención de dispersión para prevenir pagos duplicados.',
          schema: { type: 'string', minLength: 8, maxLength: 128, example: 'disp-erp-2026-0001' },
        },
        IdempotencyKeyOptional: {
          name: 'Idempotency-Key',
          in: 'header',
          required: false,
          description: 'Clave opcional (8 a 128 caracteres) para garantizar creación idempotente ante reintentos de red.',
          schema: { type: 'string', minLength: 8, maxLength: 128, example: 'col-pedido-2026-001' },
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'details'],
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string', example: 'Datos inválidos' },
                details: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
        OAuthTokenResponse: {
          type: 'object',
          properties: {
            token_type: { type: 'string', enum: ['Bearer'] },
            access_token: { type: 'string' },
            expires_in: { type: 'integer', example: 900 },
            scope: { type: 'string', example: 'breb:read breb:generate breb:disperse' },
            client_id: { type: 'string', example: 'neo_live_a1b2c3d4e5f60718293a4b5c' },
          },
        },
        BalanceResponse: {
          type: 'object',
          properties: {
            businessId: { type: 'string' },
            legalName: { type: 'string' },
            nit: { type: 'string' },
            balance: {
              type: 'object',
              properties: {
                currency: { type: 'string', enum: ['COP'] },
                availableMinor: { type: 'string', example: '250000000' },
                heldMinor: { type: 'string', example: '0' },
              },
            },
            primaryKey: {
              type: 'object',
              nullable: true,
              properties: {
                id: { type: 'string' },
                status: { type: 'string', enum: ['pending', 'active', 'replaced'] },
                key: { type: 'string', nullable: true, example: '@XTMX82K1ANDINA' },
                kind: { type: 'string', nullable: true, enum: ['name', 'document', 'number'] },
                collectionId: { type: 'string' },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
            transferFeeRule: { type: 'object', additionalProperties: true },
            asOf: { type: 'string', format: 'date-time' },
          },
        },
        ResolveResponse: {
          type: 'object',
          properties: {
            key: { type: 'string', example: '3001234567' },
            holderName: { type: 'string', example: 'MARIA FERNANDA GOMEZ' },
            bankName: { type: 'string', example: 'Bancolombia' },
            targetId: { type: 'string', nullable: true, example: 'bbtgt_01JXYZ...' },
            documentType: { type: 'string', nullable: true, example: 'CC' },
            documentNumber: { type: 'string', nullable: true, example: '1020304050' },
          },
        },
        QrItem: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'bbqr_01JXYZ...' },
            state: { type: 'string', example: 'active' },
            usageMode: { type: 'string', enum: ['single_use', 'multiple_use'] },
            amountMinor: { type: 'string', nullable: true, example: '15000000' },
            imageDataUrl: { type: 'string', nullable: true, description: 'Imagen PNG/SVG en Data URL lista para mostrar en checkout.' },
            expiresAt: { type: 'string', format: 'date-time', nullable: true },
            label: { type: 'string', nullable: true },
          },
        },
        CollectionItem: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'brk_01JXYZ...' },
            collectionId: { type: 'string', example: 'bbcol_01JXYZ...' },
            label: { type: 'string', example: 'Pedido #450' },
            usageMode: { type: 'string', enum: ['single_use', 'multiple_use'] },
            key: { type: 'string', nullable: true, example: '@XT92AB34PEDIDO450' },
            state: { type: 'string', enum: ['pending', 'active', 'paid', 'expired', 'disabled'] },
            amountMinor: { type: 'string', nullable: true, example: '25000000' },
            collectedMinor: { type: 'string', example: '0' },
            spentMinor: { type: 'string', example: '0' },
            balanceMinor: { type: 'string', example: '0' },
            expiresAt: { type: 'string', format: 'date-time', nullable: true },
            paidAt: { type: 'string', format: 'date-time', nullable: true },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        DispersionItem: {
          type: 'object',
          properties: {
            id: { type: 'string', example: 'txn_01JXYZ...' },
            externalReference: { type: 'string', nullable: true, example: 'ERP-PAY-001' },
            status: { type: 'string', enum: ['pending', 'completed', 'failed', 'reversed'] },
            currency: { type: 'string', enum: ['COP'] },
            amountMinor: { type: 'string', example: '8000000' },
            feeMinor: { type: 'string', example: '0' },
            totalDebitMinor: { type: 'string', example: '8000000' },
            holderName: { type: 'string', example: 'MARIA FERNANDA GOMEZ' },
            targetSummary: { type: 'string', example: 'API Bre-B · 3001234567' },
            description: { type: 'string', nullable: true },
            sourceAccountId: { type: 'string', nullable: true },
            providerRef: { type: 'string', nullable: true, example: 'bbtrf_01JXYZ...' },
            endToEndId: { type: 'string', nullable: true },
            failureReason: { type: 'string', nullable: true },
            apiClientId: { type: 'string', nullable: true },
            idempotentReplay: { type: 'boolean', description: 'true si la respuesta proviene de un reintento idempotente.' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    paths: {
      '/health': {
        get: {
          tags: ['Sistema'],
          summary: 'Health check de la API Bre-B',
          responses: {
            200: {
              description: 'Servicio operativo',
              content: {
                'application/json': {
                  example: { ok: true, service: 'neo-breb-business-api', version: '1.0.0', time: '2026-12-20T18:00:00.000Z' },
                },
              },
            },
          },
        },
      },
      '/oauth/token': {
        post: {
          tags: ['Autenticación'],
          summary: 'Obtener Access Token OAuth 2.0 (Client Credentials)',
          description:
            'Intercambia `client_id` y `client_secret` (vía HTTP Basic Auth o cuerpo JSON) por un JWT Bearer con vigencia de 15 minutos (900 s). Límite: 20 req/min. Bloqueo temporal tras 5 intentos fallidos.',
          security: [{ BasicAuth: [] }, {}],
          requestBody: {
            required: false,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    grant_type: { type: 'string', enum: ['client_credentials'], default: 'client_credentials' },
                    client_id: { type: 'string', description: 'Opcional si se usa HTTP Basic Auth.' },
                    client_secret: { type: 'string', description: 'Opcional si se usa HTTP Basic Auth.' },
                    scope: { type: 'string', description: 'Opcional: subconjunto de permisos separados por espacio.' },
                  },
                },
                example: { grant_type: 'client_credentials' },
              },
            },
          },
          responses: {
            200: {
              description: 'Access token emitido',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/OAuthTokenResponse' } } },
            },
            401: errorResponse('Credenciales inválidas, pausadas o revocadas', 'UNAUTHORIZED', 'Credenciales de cliente inválidas.'),
            403: errorResponse('IP fuera de lista blanca o módulo API deshabilitado', 'FORBIDDEN', 'Tu dirección IP no está autorizada en la lista blanca de esta credencial.'),
            429: errorResponse('Límite de intentos excedido o credencial bloqueada temporalmente', 'RATE_LIMITED', 'Credencial bloqueada temporalmente por múltiples intentos fallidos.'),
          },
        },
      },
      '/breb/balance': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Consultar saldo COP, llave principal y tarifa',
          description: 'Requiere scope `breb:read`. Sincroniza oportunistamente abonos recientes de Mono antes de responder.',
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description: 'Saldo y llave principal',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/BalanceResponse' } } },
            },
            401: errorResponse('Token inválido o expirado', 'UNAUTHORIZED', 'Access token inválido o expirado.'),
            403: errorResponse('Scope insuficiente o IP bloqueada', 'FORBIDDEN', "Permiso insuficiente: se requiere el scope 'breb:read'."),
          },
        },
      },
      '/breb/resolve': {
        post: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Resolver llave Bre-B o QR EMVCo en el directorio federado',
          description:
            'Requiere scope `breb:read`. Recomendado antes de dispersar para confirmar nombre del titular, banco y obtener `targetId`.',
          security: [{ BearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['value'],
                  properties: {
                    value: { type: 'string', minLength: 3, maxLength: 500, example: '3001234567' },
                    format: { type: 'string', enum: ['plain_key', 'emvco_qr'] },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Destinatario encontrado en el directorio Bre-B',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/ResolveResponse' } } },
            },
            404: errorResponse('Llave no encontrada', 'NOT_FOUND', 'No encontramos esa llave Bre-B. Verifica e intenta de nuevo.'),
          },
        },
      },
      '/breb/primary-key': {
        post: {
          tags: ['Generar (Bre-B)'],
          summary: 'Crear llave principal fija Bre-B de la empresa',
          description: 'Requiere scope `breb:generate`. Solo si la empresa aún no tiene llave principal creada.',
          security: [{ BearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['kind', 'value'],
                  properties: {
                    kind: { type: 'string', enum: ['name', 'document', 'number'] },
                    value: { type: 'string', example: 'MIEMPRESA' },
                  },
                },
              },
            },
          },
          responses: {
            201: { description: 'Llave principal creada o en aprovisionamiento' },
            409: errorResponse('La empresa ya tiene llave principal', 'BREB_KEY_EXISTS', 'Tu empresa ya tiene una llave Bre-B.'),
          },
        },
      },
      '/breb/qrs': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Listar QRs generados sobre la llave principal',
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description: 'Listado de QRs',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/QrItem' } } } },
                },
              },
            },
          },
        },
        post: {
          tags: ['Generar (Bre-B)'],
          summary: 'Generar código QR oficial Bre-B sobre llave principal',
          description:
            'Requiere scope `breb:generate`. Para `single_use`, `amountMinor` es obligatorio (mínimo `10000` = $100 COP).',
          security: [{ BearerAuth: [] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    usageMode: { type: 'string', enum: ['single_use', 'multiple_use'], default: 'single_use' },
                    amountMinor: { type: 'integer', minimum: 10000, example: 15000000 },
                    expirationSeconds: { type: 'integer', minimum: 60, maximum: 2592000, example: 1800 },
                    label: { type: 'string', maxLength: 80, example: 'Factura #1001' },
                  },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'QR generado',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/QrItem' } } },
            },
            409: errorResponse('Falta crear llave principal', 'CONFLICT', 'Primero crea la llave Bre-B de tu empresa.'),
          },
        },
      },
      '/breb/collections': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Listar cuentas y cobros Bre-B independientes',
          security: [{ BearerAuth: [] }],
          responses: {
            200: {
              description: 'Listado de cobros/cuentas Bre-B',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/CollectionItem' } } } },
                },
              },
            },
          },
        },
        post: {
          tags: ['Generar (Bre-B)'],
          summary: 'Crear cuenta o cobro Bre-B independiente (llave única + QR opcional)',
          description:
            'Requiere scope `breb:generate`. Permite generar una llave Bre-B temporal (`single_use` con monto y expiración) o permanente (`multiple_use`) con conciliación por separado.',
          security: [{ BearerAuth: [] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyOptional' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['label'],
                  properties: {
                    usageMode: { type: 'string', enum: ['single_use', 'multiple_use'], default: 'single_use' },
                    label: { type: 'string', minLength: 2, maxLength: 80, example: 'Pedido #450' },
                    suffix: { type: 'string', maxLength: 24, description: 'Opcional: 2 a 12 caracteres alfanuméricos para el sufijo de llave.' },
                    amountMinor: { type: 'integer', minimum: 10000, example: 25000000 },
                    expirationSeconds: { type: 'integer', minimum: 300, maximum: 2592000, example: 3600 },
                    includeQr: { type: 'boolean', default: false, description: 'Si true y la llave queda lista de inmediato, devuelve el objeto `qr`.' },
                  },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'Cobro Bre-B creado',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/CollectionItem' } } },
            },
          },
        },
      },
      '/breb/collections/{id}': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Consultar detalle de un cobro Bre-B y sus pagos recibidos',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, description: 'ID `brk_...` o `collectionId` (`bbcol_...`).' }],
          responses: {
            200: { description: 'Estado actualizado del cobro y arreglo `payments[]`' },
            404: errorResponse('No encontrado', 'NOT_FOUND', 'Cobro / cuenta Bre-B no encontrada.'),
          },
        },
        delete: {
          tags: ['Generar (Bre-B)'],
          summary: 'Desactivar cuenta o cobro Bre-B independiente',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: { description: 'Cobro desactivado', content: { 'application/json': { example: { disabled: true, id: 'brk_01JXYZ' } } } },
          },
        },
      },
      '/breb/collections/{id}/qr': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Obtener código QR oficial de un cobro Bre-B',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            200: { description: 'Imagen QR en `imageDataUrl`', content: { 'application/json': { schema: { $ref: '#/components/schemas/QrItem' } } } },
            409: errorResponse('Llave todavía en aprovisionamiento', 'CONFLICT', 'La llave todavía se está creando en Bre-B. Intenta en unos segundos.'),
          },
        },
      },
      '/breb/dispersions': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Listar dispersiones salientes por Bre-B',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }],
          responses: {
            200: {
              description: 'Listado de dispersiones',
              content: {
                'application/json': {
                  schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/DispersionItem' } } } },
                },
              },
            },
          },
        },
        post: {
          tags: ['Dispersar (Bre-B)'],
          summary: 'Ejecutar dispersión inmediata por Bre-B',
          description:
            'Requiere scope `breb:disperse` y encabezado `Idempotency-Key` obligatorio. Si no envías `targetId` o `holderName`, Neo resuelve automáticamente la llave en el directorio Bre-B antes de debitar el saldo.',
          security: [{ BearerAuth: [] }],
          parameters: [{ $ref: '#/components/parameters/IdempotencyKeyRequired' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['targetKey', 'amountMinor'],
                  properties: {
                    targetKey: { type: 'string', example: '3001234567' },
                    targetId: { type: 'string', nullable: true, description: 'Opcional (obtenido previamente en POST /breb/resolve).' },
                    holderName: { type: 'string', nullable: true, description: 'Opcional (se autocompleta al resolver la llave).' },
                    amountMinor: { type: 'integer', minimum: 10000, example: 8000000, description: 'Monto en centavos COP.' },
                    description: { type: 'string', maxLength: 140, example: 'Pago proveedor factura #980' },
                    sourceAccountId: { type: 'string', nullable: true, description: 'Opcional: ID `brk_...` de subcuenta Bre-B origen.' },
                    externalReference: { type: 'string', maxLength: 96, nullable: true, example: 'ERP-PAY-001' },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Respuesta idempotente (replay): misma Idempotency-Key y mismo payload, no debita dos veces.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/DispersionItem' } } },
            },
            201: {
              description: 'Dispersión creada (`completed`, `pending` o `failed`)',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/DispersionItem' } } },
            },
            202: {
              description: 'Resultado ambiguo con proveedor: saldo retenido mientras la conciliación automática confirma el resultado final.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/DispersionItem' } } },
            },
            409: errorResponse('Misma Idempotency-Key reutilizada con otro cuerpo', 'IDEMPOTENCY_CONFLICT', 'La idempotencyKey ya se usó con otro cuerpo'),
            422: errorResponse('Saldo insuficiente o límite por operación/diario excedido', 'LIMIT_EXCEEDED', 'El monto excede el tope por operación configurado para esta credencial.'),
            424: errorResponse('Rechazo definitivo del proveedor Bre-B (fondos liberados)', 'PROVIDER_ERROR', 'El proveedor Bre-B rechazó la dispersión.'),
          },
        },
      },
      '/breb/dispersions/{id}': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Consultar una dispersión por ID de Neo, externalReference o providerRef',
          description: 'Requiere scope `breb:read`. Si la dispersión sigue `pending`, consulta a Mono en vivo para actualizar su estado.',
          security: [{ BearerAuth: [] }],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: 'ERP-PAY-001' }],
          responses: {
            200: { description: 'Estado de la dispersión', content: { 'application/json': { schema: { $ref: '#/components/schemas/DispersionItem' } } } },
            404: errorResponse('No encontrada', 'NOT_FOUND', 'Dispersión no encontrada.'),
          },
        },
      },
      '/breb/movements': {
        get: {
          tags: ['Consultar (Bre-B)'],
          summary: 'Listar movimientos COP (depósitos y transferencias)',
          security: [{ BearerAuth: [] }],
          parameters: [
            { name: 'type', in: 'query', schema: { type: 'string', enum: ['deposit', 'transfer'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: {
            200: { description: 'Listado de movimientos COP con datos de pagador y E2E cuando estén disponibles' },
          },
        },
      },
    },
  };
}
