import { Env } from '../index';
import { TenantContext } from '../auth';
import { badRequest, methodNotAllowed, ApiError } from '../lib/errors';
import { getLogiwaCredentials, getTenantLogiwaConfig, buildListFilters, LogiwaCredentials } from '../lib/logiwa';

/**
 * Return orders (RMAs) — passthrough to Logiwa's ReturnOrder endpoints with
 * gateway tenant scoping (added 2026-12-17 for Bokser):
 *   POST /v1/returns   -> POST /v3.2/ReturnOrder/create
 *   GET  /v1/returns   -> GET  /v3.3/ReturnOrder/list/i/{index}/s/{size}
 * Endpoint types: create_return / list_returns (tenant_endpoints-gated,
 * same as every other /v1 route).
 */

async function logiwaFetchDirect(
  creds: LogiwaCredentials,
  method: string,
  path: string,
  body?: unknown
): Promise<any> {
  const tokenRes = await fetch(`${creds.apiUrl}/v3.1/Authorize/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: creds.username, password: creds.password }),
  });
  if (!tokenRes.ok) {
    const errBody = await tokenRes.text();
    throw new ApiError(502, `Logiwa auth failed (${tokenRes.status}): ${errBody}`, 'LOGIWA_AUTH_FAILED');
  }
  const tokenData = await tokenRes.json() as { token: string };

  const res = await fetch(`${creds.apiUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenData.token}`,
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new ApiError(502, `Logiwa API error (${res.status}): ${errBody}`, 'LOGIWA_API_ERROR');
  }
  if (res.status === 204) return null;
  return res.json();
}

export async function handleReturns(
  request: Request,
  env: Env,
  tenant: TenantContext,
  path: string
): Promise<Response> {
  const method = request.method;
  const logiwaConfig = await getTenantLogiwaConfig(env, tenant.tenantId, tenant.environment);
  const creds = getLogiwaCredentials(env, logiwaConfig.environment, logiwaConfig.clientIdentifier);

  // GET /v1/returns — list return orders (LQL passthrough with tenant scoping)
  if (method === 'GET' && path === '/v1/returns') {
    if (!creds) {
      throw badRequest('Logiwa credentials not configured for this environment');
    }

    const url = new URL(request.url);
    const page = Math.max(0, parseInt(url.searchParams.get('page') || '1') - 1);
    const size = parseInt(url.searchParams.get('size') || '50');

    // Reserved keys stripped; our ClientIdentifier injected last — not overridable.
    const filters = buildListFilters(url, creds.clientIdentifier);

    try {
      const filterParams = new URLSearchParams(filters);
      const result = await logiwaFetchDirect(creds, 'GET', `/v3.3/ReturnOrder/list/i/${page}/s/${size}?${filterParams.toString()}`);
      return Response.json(result);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error('Logiwa list return orders failed:', errMsg);

      await env.DB.prepare(
        `INSERT INTO error_log (tenant_id, endpoint, method, error_message, error_code, retry_count, resolved, created_at)
         VALUES (?, '/v1/returns', 'GET', ?, 502, 0, 0, datetime('now'))`
      ).bind(tenant.tenantId, errMsg).run();

      return Response.json({ error: errMsg }, { status: 502 });
    }
  }

  // POST /v1/returns — create a return order (passthrough, Logiwa native schema)
  if (method === 'POST' && path === '/v1/returns') {
    let body: Record<string, unknown>;
    try {
      body = await request.json() as Record<string, unknown>;
    } catch {
      throw badRequest('Invalid JSON body');
    }

    if (!body.shipmentOrderCode && !body.shipmentOrderIdentifier) {
      throw badRequest('Missing required field: shipmentOrderCode or shipmentOrderIdentifier (the original order the return is against)');
    }

    if (!creds) {
      throw badRequest('Logiwa credentials not configured for this environment');
    }

    const returnId = crypto.randomUUID();
    const r2Key = `returns/${tenant.tenantId}/${returnId}/request.json`;
    await env.R2.put(r2Key, JSON.stringify(body));

    // Inject gateway scoping — always wins over client-sent values.
    const payload = {
      ...body,
      clientIdentifier: creds.clientIdentifier,
      warehouseIdentifier: creds.warehouseIdentifier,
    };
    delete (payload as Record<string, unknown>).client;
    delete (payload as Record<string, unknown>).warehouse;

    try {
      const result = await logiwaFetchDirect(creds, 'POST', '/v3.2/ReturnOrder/create', payload);
      const logiwaId = result?.data || result?.value || null;

      await env.R2.put(`returns/${tenant.tenantId}/${returnId}/response.json`, JSON.stringify(result));

      return Response.json({
        returnId,
        logiwaIdentifier: logiwaId,
        rmaNumber: (body.rmaNumber as string) || null,
        shipmentOrderCode: (body.shipmentOrderCode as string) || null,
        status: 'sent',
        message: 'Return order created in Logiwa',
      }, { status: 201 });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Failed to create return order';
      console.error('Logiwa create return order failed:', errMsg);

      await env.DB.prepare(
        `INSERT INTO error_log (tenant_id, endpoint, method, error_message, error_code, retry_count, resolved, created_at)
         VALUES (?, '/v1/returns', 'POST', ?, 502, 0, 0, datetime('now'))`
      ).bind(tenant.tenantId, errMsg).run();

      return Response.json({
        returnId,
        rmaNumber: (body.rmaNumber as string) || null,
        status: 'error',
        message: errMsg,
      }, { status: 502 });
    }
  }

  throw methodNotAllowed();
}
