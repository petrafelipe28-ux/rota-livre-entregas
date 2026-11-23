import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildDepartureGroups, departureMapItems, departureRouteVersions, editableDepartureDeliveries,
  matchesDelivery, moveDepartureDelivery, routeOriginLabels,
} from '../src/lib/delivery-departures';
import { verifiedDeliveryCoordinates } from '../src/lib/driver-routes';
import { DEMO_MANAGER, DemoStore, seedDemo } from '../src/lib/demo';
import type { Delivery, DeliveryDeparture, DepartureOrder, Route } from '../src/lib/types';

const ana = 'demo-driver-ana';
const other = 'demo-driver-bruno';

test('o motorista encontra seus pedidos de várias rotas e filtra por cliente, pedido, NF, CEP, status e data', () => {
  const demo = new DemoStore();
  demo.choose(ana);
  const routes = demo.select('routes') as unknown as Route[];
  const deliveries = demo.select('deliveries') as unknown as Delivery[];
  const groups = buildDepartureGroups(routes, deliveries, [], ana);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].future, false);
  assert.equal(groups[0].entries.length, 9);
  assert.equal(new Set(groups[0].entries.map(({ route }) => route.id)).size, 2);
  const entry = groups[0].entries[0];
  const searched = { ...entry, delivery: { ...entry.delivery, customer: 'Clínica São Luís', postal_code: '01234000' } };
  for (const query of ['clinica sao', searched.delivery.order_number, searched.delivery.invoice_number, '01234-000'])
    assert.equal(matchesDelivery(searched, query, searched.delivery.status, searched.delivery.scheduled_date ?? searched.route.planned_date), true);
  assert.equal(matchesDelivery(searched, '------', '', ''), false);
  assert.equal(matchesDelivery(searched, '', 'delivered', ''), false);
  assert.equal(matchesDelivery(searched, '', '', '2000-01-01'), false);
});

test('gestora e motorista movem diretamente a mesma entrega fictícia, uma saída por vez', () => {
  const demo = new DemoStore();
  const id = 'demo-stop-3-0';
  const original = demo.select('deliveries').find((item) => item.id === id)!;
  const move = (source: string, version: number) => demo.rpc('move_delivery_to_next_departure', {
    p_delivery: id, p_source: source, p_version: version, p_reason: 'Organizar o carregamento',
  });
  demo.rpc('configure_route', { p_route: 'demo-route-draft', p_version: 1, p_driver: ana, p_vehicle: 'demo-van', p_released: true });
  move('demo-route-draft', 2);
  const wave = demo.select('delivery_departures')[0];
  demo.rpc('release_delivery_departure', { p_departure: wave.id, p_version: wave.version });
  demo.choose(other);
  assert.throws(() => move('demo-route-draft', 1), /autorizada/i);
  demo.choose(ana);
  const second = demo.select('deliveries').find((item) => item.id === id)!;
  const secondRoute = demo.select('routes').find((route) => route.id === second.route_id)!;
  assert.equal(demo.select('delivery_departures')[0].number, 2);
  assert.throws(() => move('demo-route-draft', Number(secondRoute.version)), /Rota alterada/);
  move(String(secondRoute.id), Number(secondRoute.version));
  const third = demo.select('deliveries').find((item) => item.id === id)!;
  const thirdRoute = demo.select('routes').find((route) => route.id === third.route_id)!;
  assert.equal(thirdRoute.origin_route_id, 'demo-route-draft');
  assert.equal(thirdRoute.driver_id, ana);
  assert.equal(demo.select('delivery_departures').find((wave) => wave.id === thirdRoute.departure_id)?.number, 3);
  assert.deepEqual({ ...third, route_id: original.route_id, updated_at: original.updated_at }, original);
  const audit = demo.select('events').filter((event) => event.delivery_id === id && event.kind === 'departure_moved');
  assert.equal(audit.length, 2);
  assert.deepEqual(new Set(audit.map((event) => event.actor_id)), new Set([DEMO_MANAGER, ana]));
});

test('solicitação, aprovação, nova saída e liberação continuam após reload e preservam o mesmo pedido', () => {
  const memory = new Map<string, string>();
  const store = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value); } };
  const demo = new DemoStore(store);
  const deliveryId = 'demo-stop-0-0';
  demo.choose(ana);
  assert.throws(() => demo.rpc('request_delivery_departure', {
    p_delivery: deliveryId, p_version: 1, p_number: 2, p_reason: 'Organizar a carga da segunda saída',
  }), /aguardam liberação/);
  demo.choose(DEMO_MANAGER);
  demo.rpc('configure_route', { p_route: 'demo-route-centro', p_version: 1, p_driver: ana, p_vehicle: 'demo-van', p_released: false });
  demo.choose(ana);
  const request = demo.rpc('request_delivery_departure', {
    p_delivery: deliveryId, p_version: 2, p_number: 2, p_reason: 'Organizar a carga da segunda saída',
  });
  assert.equal(demo.select('deliveries').find((item) => item.id === deliveryId)?.route_id, 'demo-route-centro');
  demo.choose(DEMO_MANAGER);
  demo.rpc('review_delivery_departure', { p_request: request, p_version: 1, p_approve: true, p_note: '' });
  demo.choose(ana);
  const loaded = new DemoStore(store);
  function groups() {
    return buildDepartureGroups(loaded.select('routes') as unknown as Route[], loaded.select('deliveries') as unknown as Delivery[],
      loaded.select('delivery_departures') as unknown as DeliveryDeparture[], ana);
  }
  const [current, future] = groups();
  assert.equal(current.entries.length, 8);
  assert.equal(future.number, 2);
  assert.equal(future.future, true);
  assert.equal(future.entries.length, 1);
  const { delivery, route } = future.entries[0];
  assert.equal(delivery.id, deliveryId);
  assert.equal(delivery.status, 'pending');
  assert.equal(route.origin_route_id, 'demo-route-centro');
  assert.equal(routeOriginLabels([route]).get(route.id), 'ROTA 1');
  assert.equal(loaded.select('delivery_departure_requests')[0].status, 'approved');
  assert.throws(() => loaded.rpc('start_route', { p_route: route.id, p_version: route.version }), /autoriz|indisponível/i);
  loaded.choose(other);
  assert.equal(loaded.select('delivery_departures').length, 0);
  assert.equal(loaded.select('deliveries').some((item) => item.id === deliveryId), false);
  loaded.choose(DEMO_MANAGER);
  loaded.rpc('release_delivery_departure', { p_departure: future.plan!.id, p_version: future.plan!.version });
  loaded.choose(ana);
  const released = groups()[1];
  assert.ok(released.plan?.released_at);
  loaded.rpc('start_route', { p_route: route.id, p_version: released.entries[0].route.version });
  assert.equal(groups()[1].future, false);
});

test('a sequência entre rotas é persistida e projetada com as mesmas posições que o mapa', () => {
  const store = new Map<string, string>();
  const memory = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); } };
  let demo = new DemoStore(memory);
  demo.choose(ana);
  const read = () => buildDepartureGroups(demo.select('routes') as unknown as Route[],
    demo.select('deliveries') as unknown as Delivery[], demo.select('delivery_departures') as unknown as DeliveryDeparture[],
    ana, demo.rpc('get_departure_orders', {}) as DepartureOrder[])[0];
  const group = read();
  const ids = group.entries.map((entry) => entry.delivery.id);
  const order = moveDepartureDelivery(ids, ids[6], ids[0], editableDepartureDeliveries(group.entries));
  const args = { p_date: group.date, p_departure: null, p_versions: departureRouteVersions(group.entries), p_ids: order };
  assert.throws(() => demo.rpc('save_departure_order', { ...args, p_ids: order.slice(0, 4) }), /sequência completa/);
  demo.rpc('save_departure_order', args);
  assert.throws(() => demo.rpc('save_departure_order', args), /saída foi alterada/i);
  demo = new DemoStore(memory);
  const reloaded = read();
  assert.deepEqual(reloaded.entries.map((entry) => entry.delivery.id), order);
  const map = departureMapItems(reloaded);
  assert.deepEqual(map.map((delivery) => delivery.id), order);
  assert.deepEqual(map.map((delivery) => delivery.position), order.map((_, index) => index + 1));
  assert.equal(new Set(map.map((item) => item.route_id)).size, 2);
  demo.choose(other);
  assert.deepEqual(demo.rpc('get_departure_orders', {}), []);
  assert.throws(() => demo.rpc('save_departure_order', args), /alterada|autorizada/);
});

test('o mapa mantém na sequência as paradas autorizadas de rotas retidas e sem coordenadas conferidas', () => {
  const { routes, deliveries } = seedDemo();
  const center = routes.find((route) => route.id === 'demo-route-centro')!;
  center.released = false;
  deliveries[0].address_verified = false;
  const group = buildDepartureGroups(routes, deliveries, [], ana)[0];
  const editable = editableDepartureDeliveries(group.entries);
  const ids = group.entries.map(({ delivery }) => delivery.id);
  assert.deepEqual(moveDepartureDelivery(ids, ids[7], ids[6], editable).slice(0, 6), ids.slice(0, 6));
  assert.deepEqual(moveDepartureDelivery(ids, ids[7], ids[0], editable), ids);
  const map = departureMapItems(group);
  assert.deepEqual(map.map((item) => item.id), ids);
  assert.equal(map[0].position, 1);
  assert.equal(map[6].position, 7);
  assert.equal(verifiedDeliveryCoordinates(map[0]), null);
  assert.equal(verifiedDeliveryCoordinates({ ...map[6], lat: 91 }), null);
  assert.ok(verifiedDeliveryCoordinates(map[6]));
  assert.equal(map.some((item) => item.route_id === 'demo-route-norte'), false);
});
