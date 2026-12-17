/**
 * OpenAPI 3.0 spec for the KSP client API gateway, served at
 * GET /v1/openapi.json (no auth, like /v1/health).
 *
 * Source of truth for field-level detail remains docs/client-integration-guide.md
 * (and the PDF generated from it) — the schemas here cover the primary fields
 * and mark request bodies as open (additionalProperties) because the gateway
 * passes Logiwa-native fields through. KEEP THIS IN STEP with:
 *   - lib/endpoints.ts resolveEndpointType (route list)
 *   - portal Tenants.tsx ENDPOINT_OPTIONS / Console.tsx TEMPLATES
 *   - docs/client-integration-guide.md "Available Endpoints"
 */

/** Interactive docs page served at GET /v1/docs — renders /v1/openapi.json
 *  with Swagger UI (pinned major version from jsDelivr; no build step). */
export const SWAGGER_UI_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>KSP 3PL Client API — Docs</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui.css">
  <style>
    body { margin: 0; }
    .topbar { display: none; } /* Swagger's default header adds nothing here */
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: '/v1/openapi.json',
      dom_id: '#swagger-ui',
      deepLinking: true,
      persistAuthorization: true,
      tryItOutEnabled: true,
    });
  </script>
</body>
</html>`;

const err = (description: string) => ({
  description,
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/Error' },
    },
  },
});

const pagingParams = [
  { name: 'page', in: 'query', schema: { type: 'integer', default: 1 }, description: 'Page number (1-based)' },
  { name: 'size', in: 'query', schema: { type: 'integer', default: 50 }, description: 'Results per page' },
];

const lqlNote =
  'Supports LQL filtering as query parameters in the form Field.operator=value ' +
  '(e.g. Code.eq=ORD-1, CreatedDate.bt=2026-01-01,2026-01-31). Date fields support ' +
  'only the bt (between) operator. See the integration guide for per-endpoint filter keys.';

export const OPENAPI_SPEC = {
  openapi: '3.0.3',
  info: {
    title: 'KSP 3PL Client API',
    version: '1.0.0',
    description:
      'KSP Fulfillment client API gateway. Authenticate every request with your ' +
      'X-API-Key header. Rate limits are returned in X-RateLimit-* headers. ' +
      'Full field-level documentation: the KSP API Integration Guide (ask your KSP contact).',
  },
  servers: [{ url: 'https://connect.ksp3plhq.com' }],
  security: [{ ApiKeyAuth: [] }],
  paths: {
    '/v1/health': {
      get: {
        summary: 'Health check',
        security: [],
        responses: { '200': { description: 'Gateway is up' } },
      },
    },
    '/v1/orders': {
      post: {
        summary: 'Submit a single order',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/OrderCreate' } } },
        },
        responses: {
          '201': { description: 'Order accepted and created in the WMS' },
          '400': err('Validation error'),
          '401': err('Missing/invalid API key'),
          '403': err('Endpoint not enabled for this account'),
        },
      },
      get: {
        summary: 'List orders',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged order list' }, '401': err('Missing/invalid API key') },
      },
    },
    '/v1/orders/bulk': {
      post: {
        summary: 'Submit up to 50 orders at once',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { orders: { type: 'array', maxItems: 50, items: { $ref: '#/components/schemas/OrderCreate' } } },
                required: ['orders'],
              },
            },
          },
        },
        responses: { '200': { description: 'Per-order results (check each entry)' }, '401': err('Missing/invalid API key') },
      },
    },
    '/v1/orders/{orderId}': {
      get: {
        summary: 'Get order details',
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' }, description: 'Gateway order id, WMS identifier, or your external order id' }],
        responses: { '200': { description: 'Order detail' }, '404': err('Not found') },
      },
    },
    '/v1/orders/{orderId}/tracking': {
      get: {
        summary: 'Get tracking information',
        parameters: [{ name: 'orderId', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Tracking numbers, carrier, status' }, '404': err('Not found') },
      },
    },
    '/v1/carrier-labels': {
      get: {
        summary: 'Per-package carrier label pricing',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged label/pricing rows' } },
      },
    },
    '/v1/inventory': {
      get: {
        summary: 'List all inventory',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged inventory list' } },
      },
    },
    '/v1/inventory/availability': {
      get: {
        summary: 'Available-to-promise (sellable) per SKU',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged ATP rows' } },
      },
    },
    '/v1/inventory/query': {
      post: {
        summary: 'Query inventory by SKU(s)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { type: 'object', properties: { skus: { type: 'array', items: { type: 'string' } } }, required: ['skus'] },
            },
          },
        },
        responses: { '200': { description: 'Inventory for the requested SKUs' } },
      },
    },
    '/v1/products': {
      get: {
        summary: 'List products/SKUs',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged product list' } },
      },
      post: {
        summary: 'Create a product (SKU)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  sku: { type: 'string' },
                  name: { type: 'string' },
                  uomPackTypeName: { type: 'string', example: 'Unit' },
                },
                required: ['sku', 'name'],
              },
            },
          },
        },
        responses: { '201': { description: 'Product created' }, '400': err('Validation error') },
      },
    },
    '/v1/purchase-orders': {
      post: {
        summary: 'Submit a purchase order',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/PurchaseOrderCreate' } } },
        },
        responses: { '201': { description: 'PO created in the WMS' }, '400': err('Validation error') },
      },
      get: {
        summary: 'List purchase orders',
        description: lqlNote,
        parameters: pagingParams,
        responses: { '200': { description: 'Paged PO list' } },
      },
    },
    '/v1/purchase-orders/{id}': {
      get: {
        summary: 'Get purchase order details',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'PO detail' }, '404': err('Not found') },
      },
    },
    '/v1/purchase-orders/{code}/receipts': {
      get: {
        summary: 'Get PO receiving history',
        parameters: [{ name: 'code', in: 'path', required: true, schema: { type: 'string' }, description: 'Your PO code' }],
        responses: { '200': { description: 'Line-level ordered/received/short/damaged + receipt events' }, '404': err('Not found') },
      },
    },
    '/v1/returns': {
      post: {
        summary: 'Create a return order (RMA)',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/ReturnOrderCreate' } } },
        },
        responses: { '201': { description: 'Return order created in the WMS' }, '400': err('Validation error'), '403': err('Endpoint not enabled for this account') },
      },
      get: {
        summary: 'List return orders',
        description:
          lqlNote +
          ' Return-order filter keys: rmaNumber.eq, ShipmentOrderCode.eq, ReturnOrderIdentifier.eq/in, ' +
          'ShipmentOrderIdentifier.eq/in, ReturnOrderCreatedDate.bt, ScheduledReturnDate.bt, ReturnOrderStatus.eq/in.',
        parameters: pagingParams,
        responses: { '200': { description: 'Paged return-order list' } },
      },
    },
  },
  components: {
    securitySchemes: {
      ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: {
            type: 'object',
            properties: { message: { type: 'string' }, code: { type: 'string' } },
          },
        },
      },
      OrderCreate: {
        type: 'object',
        additionalProperties: true,
        description: 'Primary fields shown; the gateway passes WMS-native fields through. See the integration guide for the complete field reference.',
        required: ['code', 'shipmentAddress', 'shipmentOrderLineList'],
        properties: {
          code: { type: 'string', description: 'Your unique order number' },
          customer: {
            type: 'object',
            additionalProperties: true,
            properties: { firstName: { type: 'string' }, lastName: { type: 'string' }, email: { type: 'string' } },
          },
          shipmentAddress: {
            type: 'object',
            additionalProperties: true,
            properties: {
              country: { type: 'string', example: 'US' },
              state: { type: 'string', example: 'MN' },
              addressLine1: { type: 'string' },
              city: { type: 'string' },
              postalCode: { type: 'string' },
              phoneNumber: { type: 'string' },
            },
          },
          shippingOptionName: { type: 'string' },
          shipmentOrderLineList: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                sku: { type: 'string' },
                packType: { type: 'string', example: 'Unit' },
                packQuantity: { type: 'number' },
              },
              required: ['sku', 'packQuantity'],
            },
          },
        },
      },
      PurchaseOrderCreate: {
        type: 'object',
        additionalProperties: true,
        description: 'Primary fields shown; WMS-native fields pass through. clientIdentifier/warehouseIdentifier are set by the gateway.',
        required: ['code', 'vendor', 'purchaseOrderLineList'],
        properties: {
          code: { type: 'string', description: 'Your unique PO number' },
          vendor: { type: 'string', description: 'Vendor name (must exist in the WMS)' },
          purchaseOrderTypeName: { type: 'string', description: 'PO type name as configured in the WMS', default: 'Purchase Order' },
          purchaseOrderDate: { type: 'string', description: 'ISO date (default: today)' },
          referenceNumber: { type: 'string' },
          note: { type: 'string' },
          purchaseOrderLineList: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                sku: { type: 'string' },
                packType: { type: 'string', example: 'Unit' },
                packQuantity: { type: 'number' },
              },
              required: ['sku', 'packType', 'packQuantity'],
            },
          },
        },
      },
      ReturnOrderCreate: {
        type: 'object',
        additionalProperties: true,
        description: 'Create a return (RMA) against a previously shipped order. clientIdentifier/warehouseIdentifier are set by the gateway.',
        properties: {
          shipmentOrderCode: { type: 'string', description: 'Original order code (this or shipmentOrderIdentifier is required)' },
          shipmentOrderIdentifier: { type: 'string', format: 'uuid', description: 'Original order identifier (alternative to code)' },
          rmaNumber: { type: 'string' },
          scheduledReturnDate: { type: 'string', description: 'ISO date' },
          carrier: { type: 'string' },
          trackingNumber: { type: 'string' },
          isSendEmail: { type: 'boolean' },
          autoGenerate: { type: 'boolean', description: 'Let the WMS auto-generate return lines from the original order' },
          returnOrderProductLineList: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                productSKU: { type: 'string' },
                packType: { type: 'string', example: 'Unit' },
                requestedQuantity: { type: 'number' },
                returnReason: { type: 'string' },
                returnNote: { type: 'string' },
              },
            },
          },
        },
      },
    },
  },
} as const;
