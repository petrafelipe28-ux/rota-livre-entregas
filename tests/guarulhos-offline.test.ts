import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { FileSource, PMTiles } from 'pmtiles';
import { NextRequest } from 'next/server';
import { DEMO_MANAGER, DemoStore, seedGuarulhosDemo } from '../src/lib/demo';
import { pilotArchive, pilotBytes, pilotOperations, pilotPage, selectsGuarulhos } from '../src/lib/guarulhos-pilot';
import { buildDepartureGroups } from '../src/lib/delivery-departures';
import { verifiedDeliveryCoordinates } from '../src/lib/driver-routes';
import { proxy } from '../src/proxy';
import { checkInterval, initialMap, manifestPath, parseManifest, type MapManifest } from '../src/lib/guarulhos-version';
import { checkMap, installMap, readCartography, recoverMap, removeOfflinePackage, storedMap } from '../src/lib/guarulhos-offline';

test('o recorte PMTiles fornece tiles reais de Guarulhos por leitura local do arquivo', async () => {
  const bytes = await readFile(new URL(`../public${pilotArchive}`, import.meta.url));
  assert.equal(bytes.byteLength, pilotBytes);
  const archive = new PMTiles(new FileSource(new File([new Uint8Array(bytes)], 'local.pmtiles')));
  const header = await archive.getHeader();
  assert.equal(header.maxZoom, 15);
  const z = 14;
  const x = Math.floor((-46.531 + 180) / 360 * 2 ** z);
  const lat = -23.468 * Math.PI / 180;
  const y = Math.floor((1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * 2 ** z);
  assert.ok((await archive.getZxy(z, x, y))?.data.byteLength);
});

test('o retrato local mantém sequência, saídas, pedidos sem coordenadas e isolamento entre motoristas', () => {
  const demo = new DemoStore(undefined, true);
  const snapshot = demo.offlineSnapshot();
  assert.doesNotMatch(snapshot, /demo-stop-2-/);
  const restored = new DemoStore({ getItem: (key) => key === pilotOperations ? null : snapshot, setItem: () => {} }, true);
  const state = seedGuarulhosDemo();
  const groups = buildDepartureGroups(state.routes, state.deliveries, state.delivery_departures, 'demo-driver-ana', state.departureOrders);
  assert.deepEqual(groups.map((group) => group.number), [1, 2, 3]);
  assert.deepEqual(groups[0].entries.map(({ delivery }) => delivery.id), [
    'demo-stop-0-2', 'demo-stop-0-0', 'demo-stop-0-1', 'demo-stop-0-3',
  ]);
  assert.ok(state.deliveries.every((delivery) => verifiedDeliveryCoordinates(delivery) === null));
  const old = JSON.parse(snapshot);
  Object.assign(old.deliveries[0], { lat: -23.468, lng: -46.531, address_verified: true });
  const oldRestored = new DemoStore({ getItem: () => JSON.stringify(old), setItem: () => {} }, true);
  assert.equal(oldRestored.select('deliveries')[0].lat, null);
  assert.equal(oldRestored.select('deliveries')[0].address_verified, false);
  assert.deepEqual(restored.select('deliveries'), demo.select('deliveries'));
  assert.throws(() => restored.rpc('save_departure_order', {}), /somente para consulta/);
  restored.choose('demo-driver-bruno');
  assert.deepEqual(restored.select('deliveries'), []);
  restored.refreshGuarulhos();
  assert.deepEqual(restored.select('deliveries').map((delivery) => delivery.id), ['demo-stop-2-0', 'demo-stop-2-1', 'demo-stop-2-2']);
});

test('Guarulhos permite só a mudança direta online e restaura a simulação após recarga', (t) => {
  const seed = seedGuarulhosDemo();
  const first=seed.routes[0];
  const started=seed.routes.find(route=>route.driver_id==='demo-driver-bruno')!;
  let online = true;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return online; } } });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  const values = new Map([[pilotOperations, JSON.stringify(seed)]]);
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
  const move = (store: DemoStore, delivery: string, source: string, version: number, reason = '') => store.rpc('move_delivery_to_next_departure', {
    p_delivery: delivery, p_source: source, p_version: version, p_reason: reason,
  });
  const demo = new DemoStore(storage, true);
  const id = 'demo-stop-0-0';
  assert.throws(() => move(demo, 'demo-stop-2-2', started.id, started.version), /autorizada/);
  online = false;
  assert.throws(() => move(demo, id, first.id, first.version), /internet/);
  online = true;
  move(demo, id, first.id, first.version);
  assert.throws(() => move(demo, id, first.id, first.version), /Rota alterada/);
  const reloaded = new DemoStore(storage, true);
  reloaded.refreshGuarulhos();
  const second = reloaded.select('deliveries').find((item) => item.id === id)!;
  const route = reloaded.select('routes').find((item) => item.id === second.route_id)!;
  assert.equal(route.origin_route_id, first.id);
  move(reloaded, id, String(route.id), Number(route.version), 'OK');
  const third = reloaded.select('deliveries').find((item) => item.id === id)!;
  const thirdRoute = reloaded.select('routes').find((item) => item.id === third.route_id)!;
  assert.ok(reloaded.select('delivery_departures').some((wave) => wave.id === thirdRoute.departure_id && wave.number === 3));
  for (const field of ['id', 'order_number', 'invoice_number', 'postal_code']) assert.equal(third[field], second[field]);
  assert.equal(reloaded.select('deliveries').filter((item) => item.id === id).length, 1);
  assert.equal(reloaded.select('events').filter((item) => item.kind === 'departure_moved' && item.delivery_id === id).length, 2);
  assert.deepEqual(reloaded.select('events').filter((item) => item.kind === 'departure_moved' && item.delivery_id === id)
    .map((item) => (item.data as { reason: string }).reason), ['', 'OK']);
  reloaded.choose(DEMO_MANAGER);
  assert.throws(() => move(reloaded, 'demo-stop-2-0', started.id, started.version), /rotas planejadas/);
  assert.throws(() => move(reloaded, 'demo-stop-2-2', started.id, started.version), /rotas planejadas/);
  const remaining = reloaded.select('routes').find((item) => item.id === first.id)!;
  const storedState = JSON.parse(values.get(pilotOperations)!);
  storedState.delivery_departures[0].released_at = new Date().toISOString();
  values.set(pilotOperations, JSON.stringify(storedState));
  assert.throws(() => move(reloaded, 'demo-stop-0-1', first.id, Number(remaining.version)), /destino já foi liberada/);
  storedState.delivery_departures[0].released_at = null;
  values.set(pilotOperations, JSON.stringify(storedState));
  move(reloaded, 'demo-stop-0-1', first.id, Number(remaining.version));
  assert.throws(() => reloaded.rpc('release_delivery_departure', {}), /somente para consulta/);
});

test('cartografia verifica mensalmente, serializa abas e ativa somente pacotes íntegros', async (t) => {
  const original = await readFile(new URL(`../public${pilotArchive}`, import.meta.url));
  const next = Buffer.concat([original, Buffer.from([1])]);
  const digest = (source: Buffer) => createHash('sha256').update(source).digest('hex');
  const nextMap = { ...initialMap, version: '2026-12-01', url: '/guarulhos/dezembro.pmtiles', bytes: next.length, sha256: digest(next) };
  let published: MapManifest = initialMap;
  let body: Buffer | 'interrupted' = original;
  let requests = 0, downloads = 0;
  let online = true, quota = 100_000_000, checkedAt = Date.now();
  let queue: Promise<unknown> = Promise.resolve();
  const records = new Map<string, string>();
  const caches = new Map<string, Map<string, Response>>();
  const origin = 'https://demo.example.invalid';
  const urls = (input: string | Request) => typeof input === 'string' ? new URL(input, origin).href : input.url;
  const cacheApi = {
    async open(name: string) {
      let entries = caches.get(name);
      if (!entries) caches.set(name, entries = new Map());
      const store = entries;
      return {
        async put(path: string, response: Response) { store.set(urls(path), response.clone()); },
        async delete(path: string | Request) { return store.delete(urls(path)); },
        async keys() { return [...store.keys()].map((path) => new Request(path)); },
      };
    },
    async match(path: string, options: { cacheName: string }) { return caches.get(options.cacheName)?.get(urls(path))?.clone(); },
    async delete(name: string) { return caches.delete(name); },
  };
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    caches: cacheApi, dispatchEvent() {}, localStorage: {
      getItem: (key: string) => records.get(key) ?? null, setItem: (key: string, value: string) => records.set(key, value),
      removeItem: (key: string) => records.delete(key),
    },
  } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    get onLine() { return online; }, storage: { async estimate() { return { quota, usage: 0 }; } },
    locks: { request(_name: string, run: () => Promise<unknown>) { const result = queue.then(run); queue = result.catch(() => {}); return result; } },
  } });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  });
  t.mock.method(Date, 'now', () => checkedAt);
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path === manifestPath) { requests++; return Response.json(published); }
    downloads++;
    if (body === 'interrupted') return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array([1])); controller.error(new Error('Conexão interrompida')); },
    }));
    return new Response(new Uint8Array(body));
  });
  const ignore = () => {};
  const shell = async () => {};
  const install = (verify = async () => {}) => installMap(ignore, verify, shell);
  await assert.rejects(() => checkMap(true).then(() => parseManifest({ ...initialMap, url: 'https://outro.example/map.pmtiles' })), /manifesto/);
  const first = await install();
  assert.equal(first.active?.version, initialMap.version);
  assert.equal(downloads, 1);
  const firstCheck = first.lastCheck;
  checkedAt += checkInterval - 1;
  await checkMap();
  assert.equal(requests, 1);
  assert.equal((await readCartography()).lastCheck, firstCheck);
  checkedAt++;
  await checkMap();
  assert.equal(requests, 2);
  assert.equal(downloads, 1);
  assert.equal((await readCartography()).available, undefined);
  const changedOrders = seedGuarulhosDemo();
  const firstRoute = changedOrders.routes[0].id;
  const waveRoute = changedOrders.routes[1].id;
  const delivery = changedOrders.deliveries.find((item) => item.route_id === firstRoute)!;
  delivery.route_id = waveRoute;
  delivery.position = 3;
  changedOrders.departureOrders[0].delivery_ids = changedOrders.departureOrders[0].delivery_ids
    .filter((id) => id !== delivery.id).reverse();
  changedOrders.departureOrders[1].delivery_ids.push(delivery.id);
  const changed = new DemoStore({ getItem: () => JSON.stringify(changedOrders), setItem: () => {} }, true);
  const operationalSnapshot = changed.offlineSnapshot();
  assert.match(operationalSnapshot, new RegExp(waveRoute));
  assert.equal(JSON.parse(operationalSnapshot).deliveries.find((item: { id: string }) => item.id === delivery.id).route_id, waveRoute);
  assert.deepEqual(JSON.parse(operationalSnapshot).departureOrders[0].delivery_ids, changedOrders.departureOrders[0].delivery_ids);
  assert.equal(downloads, 1);
  published = nextMap;
  await checkMap(true);
  assert.equal((await readCartography()).available?.version, nextMap.version);
  assert.equal(downloads, 1);

  online = false;
  await assert.rejects(install(), /internet/);
  assert.ok(await storedMap((await readCartography()).active));
  online = true;
  quota = 10;
  await assert.rejects(install(), /Espaço insuficiente/);
  assert.equal(downloads, 1);
  quota = 100_000_000;
  body = 'interrupted';
  await assert.rejects(install(), /interrompida/);
  body = original;
  await assert.rejects(install(), /Tamanho incorreto/);
  body = Buffer.concat([original, Buffer.from([2])]);
  await assert.rejects(install(), /SHA-256/);
  const invalid = Buffer.alloc(200);
  published = { ...nextMap, version: 'invalido', bytes: invalid.length, sha256: digest(invalid) };
  await checkMap(true);
  body = invalid;
  await assert.rejects(install(), /PMTiles inválido/);
  assert.equal((await readCartography()).active?.version, initialMap.version);
  published = nextMap;
  body = next;
  await checkMap(true);
  await assert.rejects(install(async () => { throw Error('Falha MapLibre'); }), /Falha MapLibre/);
  const downloadBeforeUpdate = downloads;
  const verify = async () => {
    const installed = (await readCartography()).active;
    assert.equal(installed?.version, initialMap.version);
    assert.equal((await storedMap(installed))?.size, original.length);
  };
  const [firstTab, secondTab] = await Promise.all([install(verify), install()]);
  assert.equal(downloads - downloadBeforeUpdate, 1);
  assert.equal(firstTab.active?.version, nextMap.version);
  assert.equal(secondTab.active?.version, nextMap.version);
  assert.equal(firstTab.previous?.version, initialMap.version);
  assert.equal(firstTab.metrics?.transferredBytes, next.length);
  const rollback = await recoverMap(nextMap.sha256);
  assert.equal(rollback.active?.version, initialMap.version);
  assert.ok(await storedMap(rollback.active));
  await removeOfflinePackage();
  const cleared = await readCartography();
  assert.equal(cleared.active, undefined);
  assert.equal(cleared.previous, undefined);
  assert.equal(await storedMap(rollback.active), undefined);
  assert.equal(cleared.lastCheck, rollback.lastCheck);
});

test('o piloto permite recursos locais sem adicionar Supabase à demonstração', () => {
  const request = new NextRequest(new URL(pilotPage, 'https://app.example.invalid'));
  const policy = proxy(request).headers.get('content-security-policy');
  assert.match(policy ?? '', /connect-src 'self';/);
  assert.match(policy ?? '', /worker-src 'self' blob:/);
  assert.equal(selectsGuarulhos(['guarulhos', 'outro']), true);
  assert.equal(selectsGuarulhos(undefined), false);
});
