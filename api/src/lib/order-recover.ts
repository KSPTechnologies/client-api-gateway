import { Env } from '../index';
import { getLogiwaCredentials, getTenantLogiwaConfig, logiwaFetch, LogiwaCredentials, LogiwaEnvironment } from './logiwa';

/**
 * Stuck-order self-heal (hourly cron).
 *
 * An order row stays at 'received' with no logiwa_order_id when the create
 * request dies between the Logiwa POST and our status UPDATE (worker eviction
 * or client abort mid-flight — see the 5 Bokser Home orders of 2026-11/12,
 * all stuck in exactly this state while Shipped in Logiwa). The tracking sync
 * only looks at status='sent' AND logiwa_order_id IS NOT NULL, so such rows
 * are invisible to it forever.
 *
 * This sweep reconciles them: any 'received' row older than an hour (and
 * younger than 30 days) is looked up in Logiwa by its order code under the
 * tenant's client. Found → backfill logiwa_order_id, set status='sent', and
 * nudge updated_at to the queue front so the next tracking-sync pass flips it
 * (shipped→fulfilled, cancelled→closed) with its normal logic, callbacks
 * included. Not found → the order genuinely never reached Logiwa; the row is
 * left alone (it ages out of the window) for the client to resubmit.
 *
 * ADDITIVE: new file, new heartbeat; touches only rows no other path can see.
 * Guarded UPDATE (AND status='received') so it can never clobber a row a
 * concurrent request already advanced.
 */

const SWEEP_LIMIT = 25; // per run — bounds Logiwa lookups to 25/hour worst case

interface StuckRow {
  id: string;
  tenant_id: string;
  external_order_id: string | null;
  environment: string | null;
}

export async function recoverStuckOrders(env: Env): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT id, tenant_id, external_order_id, environment FROM orders
     WHERE status = 'received' AND logiwa_order_id IS NULL
       AND external_order_id IS NOT NULL
       AND created_at < datetime('now', '-1 hour')
       AND created_at > datetime('now', '-30 days')
     ORDER BY created_at ASC
     LIMIT ${SWEEP_LIMIT}`
  ).all();
  if (!results || results.length === 0) return;

  // Resolve creds once per tenant+environment.
  const credsCache = new Map<string, LogiwaCredentials | null>();
  const getCreds = async (tenantId: string, environment: string | null): Promise<LogiwaCredentials | null> => {
    const envOverride = environment === 'production' || environment === 'sandbox'
      ? (environment as LogiwaEnvironment)
      : undefined;
    const key = `${tenantId}:${envOverride ?? 'default'}`;
    if (!credsCache.has(key)) {
      const cfg = await getTenantLogiwaConfig(env, tenantId, envOverride);
      const c = cfg.clientIdentifier
        ? getLogiwaCredentials(env, cfg.environment, cfg.clientIdentifier)
        : null;
      credsCache.set(key, c);
    }
    return credsCache.get(key) ?? null;
  };

  let recovered = 0;
  let notFound = 0;
  const errs: string[] = [];

  for (const row of results as unknown as StuckRow[]) {
    try {
      const creds = await getCreds(row.tenant_id, row.environment);
      if (!creds || !creds.clientIdentifier) continue; // no Logiwa mapping — nothing to reconcile against

      const res = await logiwaFetch(
        creds,
        'GET',
        `/v3.1/ShipmentOrder/list/i/0/s/5?ClientIdentifier.eq=${creds.clientIdentifier}&Code.eq=${encodeURIComponent(row.external_order_id as string)}`
      );
      const match = (res?.data || []).find((o: any) => o?.identifier);
      if (!match) { notFound++; continue; }

      // '2000-01-01' = front of the tracking-sync queue (established nudge).
      const r = await env.DB.prepare(
        `UPDATE orders SET logiwa_order_id = ?, status = 'sent', updated_at = '2000-01-01 00:00:00'
         WHERE id = ? AND status = 'received'`
      ).bind(String(match.identifier), row.id).run();
      if ((r.meta?.changes ?? 0) > 0) {
        recovered++;
        console.log(`[recover] order ${row.id} (${row.external_order_id}): backfilled logiwa id ${match.identifier}, Logiwa status=${match.shipmentOrderStatusName}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[recover] order ${row.id} failed:`, msg);
      errs.push(`${row.id}: ${msg}`);
    }
  }

  console.log(`[recover] done: checked=${results.length} recovered=${recovered} notFound=${notFound} errors=${errs.length}`);
  if (errs.length) throw new Error(errs.join(' | ')); // surfaces in the heartbeat
}
