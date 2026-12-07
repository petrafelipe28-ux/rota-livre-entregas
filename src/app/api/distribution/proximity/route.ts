import { createClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { compareRouteProximity, osrmEndpoint, proximityPlanSchema } from '@/lib/route-proximity';

export const runtime = 'nodejs';
export const maxDuration = 25;

const uuid = z.uuid();
const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };
const respond = (state: string, status = 200) => Response.json({ state }, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const authorization = request.headers.get('authorization') ?? '';
  if (authorization.length > 8192 || !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization)) return respond('unauthenticated', 401);
  const params = new URL(request.url).searchParams;
  const batch = uuid.safeParse(params.get('batch'));
  const item = uuid.safeParse(params.get('item'));
  if (!batch.success || !item.success) return respond('invalid', 400);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return respond('disabled');

  try {
    const client = createClient(url, anon, { auth, global: { headers: { Authorization: authorization } } });
    const identity = await client.auth.getUser(authorization.slice(7));
    if (identity.error?.status && identity.error.status >= 500) return respond('unavailable', 503);
    if (!identity.data.user) return respond('unauthenticated', 401);
    const manager = await client.rpc('is_manager');
    if (manager.error) return respond('unavailable', 503);
    if (!manager.data) return respond('forbidden', 403);

    if (process.env.VERCEL_ENV !== 'preview') return respond('disabled');
    const endpoint = osrmEndpoint(process.env.ROUTING_OSRM_URL);
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!endpoint || !key) return respond('disabled');
    const server = createClient(url, key, { auth });
    const args = { p_actor: identity.data.user.id, p_batch: batch.data, p_item: item.data };
    const { data, error } = await server.rpc('get_distribution_proximity', args);
    if (error) return respond(error.code === '42501' ? 'forbidden' : 'unavailable', error.code === '42501' ? 403 : 503);
    if (!data) return respond('pending');

    const plan = proximityPlanSchema.parse(data);
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(12_000)]);
    const comparisons = await compareRouteProximity(plan, endpoint, signal, process.env.ROUTING_OSRM_TOKEN);
    if (!comparisons) return respond('pending');
    const saved = await server.rpc('store_distribution_proximity', { ...args, p_fingerprint: plan.fingerprint, p_comparisons: comparisons });
    if (saved.error) return respond(saved.error.code === '42501' ? 'forbidden' : 'unavailable', saved.error.code === '42501' ? 403 : 503);
    return respond(saved.data ? 'compared' : 'changed');
  } catch {
    return respond('unavailable', 503);
  }
}
