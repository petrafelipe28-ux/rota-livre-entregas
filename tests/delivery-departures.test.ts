import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildDepartureGroups, matchesDelivery } from '../src/lib/delivery-departures';
import { DEMO_MANAGER, DemoStore, seedDemo } from '../src/lib/demo';
import type { Delivery, DeliveryDeparture, Route } from '../src/lib/types';

const ana = 'demo-driver-ana';
const other = 'demo-driver-bruno';

test('o motorista encontra seus pedidos de várias rotas e filtra por cliente, pedido, NF, CEP, status e data', () => {
  const { routes, deliveries } = seedDemo();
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
