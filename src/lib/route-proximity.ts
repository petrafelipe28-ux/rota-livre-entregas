import { z } from 'zod';

const coordinate = { lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) };
const snapRadius = 30;
const waypoint = z.object({ distance: z.number().min(0) });
const roadDistance = z.number().min(0).max(40_100_000).nullable();
const routeSchema = z.object({
  id: z.uuid(), driver_id: z.uuid(), stops: z.object({ id: z.uuid(), ...coordinate }).array().min(2).max(80),
});
export const proximityPlanSchema = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  delivery: z.object(coordinate),
  routes: routeSchema.array().min(2).max(8),
});
const tableSchema = z.object({
  code: z.literal('Ok'), distances: z.array(z.array(roadDistance)),
  sources: z.array(waypoint), destinations: z.array(waypoint),
  data_version: z.string().optional(), fallback_speed_cells: z.array(z.unknown()).max(0).optional(),
});
const profileSchema = z.object({
  code: z.literal('Ok'), routes: z.array(z.object({ weight_name: z.literal('distance') })).min(1),
  data_version: z.string().optional(),
});
const noPath = z.object({ code: z.enum(['NoRoute', 'NoSegment', 'NoTable']) });

type Coordinate = z.infer<typeof proximityPlanSchema>['delivery'];
type PlannedRoute = z.infer<typeof routeSchema>;
export type ProximityPlan = z.infer<typeof proximityPlanSchema>;

export function bestInsertion(route: PlannedRoute, distances: (number | null)[][]) {
  const size = route.stops.length + 1;
  if (distances.length !== size || distances.some((row) => row.length !== size)) return null;
  const extra = size - 1;
  let base = 0;
  let best: { index: number; distance: number } | undefined;
  for (let i = 0; i < extra - 1; i++) {
    const direct = distances[i][i + 1];
    if (direct === null) return null;
    base += direct;
    const out = distances[i][extra];
    const back = distances[extra][i + 1];
    if (out === null || back === null) continue;
    const added = out + back - direct;
    // Tolerância de um metro para o arredondamento dos trechos da matriz.
    if (added < -1) return null;
    if (!best || added < best.distance) best = { index: i, distance: added };
  }
  if (!best || base > 2_000_000_000) return null;
  return {
    route_id: route.id, after_stop_id: route.stops[best.index].id, before_stop_id: route.stops[best.index + 1].id,
    base_meters: Math.round(base), detour_meters: Math.max(0, Math.round(best.distance)),
  };
}

export function osrmEndpoint(configured: string | undefined) {
  if (!configured) return null;
  try {
    const url = new URL(configured);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')))
      return null;
    return url;
  } catch {
    return null;
  }
}

export async function compareRouteProximity(
  plan: ProximityPlan,
  endpoint: URL,
  signal: AbortSignal,
  token?: string,
  request: typeof fetch = fetch,
) {
  async function query(service: 'route' | 'table', points: Coordinate[]) {
    const coordinates = points.map(({ lng, lat }) => `${lng},${lat}`).join(';');
    const url = new URL(endpoint);
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${service}/v1/driving/${coordinates}`;
    url.searchParams.set('radiuses', points.map(() => String(snapRadius)).join(';'));
    url.searchParams.set('generate_hints', 'false');
    if (service === 'route') url.searchParams.set('overview', 'false');
    else url.searchParams.set('annotations', 'distance');
    const response = await request(url, {
      signal, redirect: 'error', cache: 'no-store', headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    const result: unknown = await response.json();
    if (noPath.safeParse(result).success) return null;
    if (!response.ok) throw new Error('Roteamento indisponível');
    return result;
  }

  // A rota de controle confirma o peso do grafo antes de consultar as matrizes.
  const control = await query('route', plan.routes[0].stops.slice(0, 2));
  if (control === null) return null;
  const profile = profileSchema.parse(control);
  const graphs = new Set(profile.data_version ? [profile.data_version] : []);
  const comparisons = await Promise.all(plan.routes.map(async (route) => {
    const points = [...route.stops, plan.delivery];
    const result = await query('table', points);
    if (result === null) return null;
    const table = tableSchema.parse(result);
    if (table.sources.length !== points.length || table.destinations.length !== points.length ||
      [...table.sources, ...table.destinations].some(({ distance }) => distance > snapRadius)) return null;
    if (table.data_version) graphs.add(table.data_version);
    return bestInsertion(route, table.distances);
  }));
  return graphs.size <= 1 && comparisons.every((result) => result !== null) ? comparisons : null;
}
