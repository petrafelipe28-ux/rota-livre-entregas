import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { bestInsertion, compareRouteProximity, osrmEndpoint, type ProximityPlan } from '../src/lib/route-proximity';
import { POST } from '../src/app/api/distribution/proximity/route';

const makeRoute = (number: number) => ({
  id: randomUUID(), driver_id: randomUUID(),
  stops: [0, 1, 2].slice(0, number).map((i) => ({ id: randomUUID(), lat: -23.5 - i * .01, lng: -46.6 })),
});
const plan: ProximityPlan = {
  fingerprint: 'a'.repeat(64), delivery: { lat: -23.51, lng: -46.62 }, routes: [makeRoute(3), makeRoute(2)],
};
const firstMatrix = [
  [0, 1000, 2500, 950],
  [1400, 0, 1300, 800],
  [2000, 1700, 0, 2500],
  [850, 500, 560, 0],
];
const secondMatrix = [[0, 8000, 4500], [8100, 0, 6000], [4900, 3520, 0]];
const endpoint = new URL('https://osrm.example.test/private/');

test('calcula a inserção de menor acréscimo com trechos direcionais e conserva a sequência', () => {
  const route = plan.routes[0];
  assert.deepEqual(bestInsertion(route, firstMatrix), {
    route_id: route.id, after_stop_id: route.stops[1].id, before_stop_id: route.stops[2].id,
    base_meters: 2300, detour_meters: 60,
  });
  assert.equal(bestInsertion(plan.routes[1], secondMatrix)?.detour_meters, 20);
});

test('uma rota original incompleta ou sem inserção viável não recebe distância estimada', () => {
  const route = plan.routes[0];
  const incomplete = structuredClone(firstMatrix) as (number | null)[][];
  incomplete[0][1] = null;
  assert.equal(bestInsertion(route, incomplete), null);
  const disconnected = structuredClone(firstMatrix) as (number | null)[][];
  disconnected[3][1] = disconnected[3][2] = null;
  assert.equal(bestInsertion(route, disconnected), null);
  const inconsistent = structuredClone(firstMatrix);
  inconsistent[1][3] = 10;
  assert.equal(bestInsertion(route, inconsistent), null);
});

function mockRouter({
  weight = 'distance', version = 'same-map', snap = 2, unavailable = false, fallback = false,
} = {}) {
  let tables = 0;
  const fakeFetch: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin + '/private/', endpoint.href);
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.cache, 'no-store');
    assert.equal(url.searchParams.has('fallback_speed'), false);
    if (url.pathname.includes('/route/')) return Response.json({ code: 'Ok', routes: [{ weight_name: weight }], data_version: 'same-map' });
    assert.equal(url.searchParams.get('annotations'), 'distance');
    if (unavailable) return Response.json({ code: 'NoSegment' }, { status: 400 });
    const distances = [firstMatrix, secondMatrix][tables++];
    assert.deepEqual(url.searchParams.get('radiuses')?.split(';'), distances.map(() => '30'));
    const stops = distances.map(() => ({ distance: snap }));
    return Response.json({ code: 'Ok', distances, sources: stops, destinations: stops, data_version: version,
      ...(fallback ? { fallback_speed_cells: [[0, 1]] } : {}) });
  };
  return fakeFetch;
}

test('consulta o OSRM aprovado com distância, confere perfil e rejeita mapa incoerente ou estimativas', async () => {
  const signal = new AbortController().signal;
  assert.deepEqual((await compareRouteProximity(plan, endpoint, signal, undefined, mockRouter()))?.map((x) => x.detour_meters), [60, 20]);
  assert.equal(await compareRouteProximity(plan, endpoint, signal, undefined, mockRouter({ unavailable: true })), null);
  assert.equal(await compareRouteProximity(plan, endpoint, signal, undefined, mockRouter({ version: 'other-map' })), null);
  await assert.rejects(compareRouteProximity(plan, endpoint, signal, undefined, mockRouter({ weight: 'routability' })));
  assert.equal(await compareRouteProximity(plan, endpoint, signal, undefined, mockRouter({ snap: 31 })), null);
  await assert.rejects(compareRouteProximity(plan, endpoint, signal, undefined, mockRouter({ fallback: true })));
  assert.equal(osrmEndpoint(undefined), null);
  assert.equal(osrmEndpoint('http://router.example.test'), null);
  assert.equal(osrmEndpoint('http://127.0.0.1:5000')?.hostname, '127.0.0.1');
});

test('a API rejeita requisição sem sessão ou com identificadores inválidos', async () => {
  const url = `https://app.example.test/api/distribution/proximity?batch=${randomUUID()}&item=${randomUUID()}`;
  const noSession = await POST(new Request(url, { method: 'POST' }));
  assert.equal(noSession.status, 401);
  const badParams = await POST(new Request('https://app.example.test/api/distribution/proximity?batch=bad', {
    method: 'POST', headers: { Authorization: 'Bearer fake.jwt.value' },
  }));
  assert.equal(badParams.status, 400);
});

test('a API usa apenas as paradas do banco e grava os desvios pelo servidor após validar o gestor', async (t) => {
  const config = {
    VERCEL_ENV: 'preview',
    NEXT_PUBLIC_SUPABASE_URL: 'https://supabase.example.test',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-test',
    SUPABASE_SERVICE_ROLE_KEY: 'server-test',
    ROUTING_OSRM_URL: endpoint.href,
    ROUTING_OSRM_TOKEN: 'router-test',
  };
  const previous = Object.fromEntries(Object.keys(config).map((key) => [key, process.env[key]]));
  Object.assign(process.env, config);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const actor = randomUUID(), batch = randomUUID(), item = randomUUID();
  const fakeRouter = mockRouter();
  const requested: string[] = [];
  let isManager = false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(options?.headers);
    requested.push(url.pathname);
    if (url.origin === endpoint.origin) {
      assert.equal(headers.get('apikey'), null);
      assert.equal(headers.get('Authorization'), 'Bearer router-test');
      return fakeRouter(input, options);
    }
    assert.equal(url.origin, config.NEXT_PUBLIC_SUPABASE_URL);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: actor });
    if (url.pathname.endsWith('/is_manager')) return Response.json(isManager);
    assert.equal(headers.get('apikey'), config.SUPABASE_SERVICE_ROLE_KEY);
    const body = JSON.parse(String(options?.body));
    assert.deepEqual([body.p_actor, body.p_batch, body.p_item], [actor, batch, item]);
    if (url.pathname.endsWith('/get_distribution_proximity')) return Response.json(plan);
    assert.ok(url.pathname.endsWith('/store_distribution_proximity'));
    assert.equal(body.p_fingerprint, plan.fingerprint);
    assert.deepEqual(body.p_comparisons.map((value: { detour_meters: number }) => value.detour_meters), [60,20]);
    return Response.json(true);
  });
  const request = () => new Request(`https://app.example.test/api/distribution/proximity?batch=${batch}&item=${item}`, {
    method: 'POST', headers: { Authorization: 'Bearer fake.token.signature' },
  });
  assert.equal((await POST(request())).status, 403);
  assert.deepEqual(requested, ['/auth/v1/user', '/rest/v1/rpc/is_manager']);
  isManager = true;
  process.env.VERCEL_ENV = 'production';
  assert.deepEqual(await (await POST(request())).json(), { state: 'disabled' });
  assert.deepEqual(requested.slice(2), ['/auth/v1/user', '/rest/v1/rpc/is_manager']);
  process.env.VERCEL_ENV = 'preview';
  const response = await POST(request());
  assert.deepEqual(await response.json(), { state: 'compared' });
  assert.equal(response.headers.get('cache-control'), 'no-store');
});
