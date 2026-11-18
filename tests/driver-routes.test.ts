import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driverRoutes, suggestRoute } from '../src/lib/driver-routes';
import { displayBrl, displayPlannedDate } from '../src/lib/delivery-display';
import { seedDemo } from '../src/lib/demo';

test('motorista vê só rotas próprias, liberadas e com pedidos na sequência salva', () => {
  const { routes, deliveries } = seedDemo();
  const entries = driverRoutes(routes, deliveries.toReversed(), 'demo-driver-ana');
  assert.deepEqual(entries.map(({ label, route }) => [label, route.id, route.state]), [
    ['ROTA 1', 'demo-route-centro', 'planned'],
    ['ROTA 2', 'demo-route-jardins', 'planned'],
  ]);
  assert.deepEqual(entries[0].deliveries.map((stop) => stop.position), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(driverRoutes(routes, [], 'demo-driver-ana'), []);
  const bruno = driverRoutes(routes, deliveries, 'demo-driver-bruno');
  assert.equal(bruno.length, 1);
  assert.equal(bruno[0].deliveries[0].status, 'delivered');
});

test('mais de quinze rotas continuam consultáveis em grupos sem alterar os dados', () => {
  const fixture = seedDemo();
  const routes = Array.from({ length: 17 }, (_, i) => ({
    ...fixture.routes[0], id: `route-${String(i).padStart(2, '0')}`,
  }));
  const deliveries = routes.map((route) => ({ ...fixture.deliveries[0], id: route.id, route_id: route.id }));
  const entries = driverRoutes(routes.toReversed(), deliveries, routes[0].driver_id);
  assert.equal(entries.length, 17);
  assert.deepEqual(entries.slice(14).map(({ group, label }) => [group, label]), [
    [1, 'ROTA 15'], [2, 'ROTA 1'], [2, 'ROTA 2'],
  ]);
  assert.equal(routes[0].name, fixture.routes[0].name);
});

test('agrupamento requer coordenadas conferidas, vizinhos próximos e diferença entre candidatos', () => {
  const fixture = seedDemo();
  const source = fixture.routes[0];
  const near = fixture.routes[1];
  const competing = { ...near, id: 'competing' };
  const foreign = { ...near, id: 'foreign', driver_id: 'demo-driver-bruno' };
  const differentDay = { ...near, id: 'different-day', planned_date: '2026-01-01' };
  const stop = { ...fixture.deliveries[0], lat: -23.55, lng: -46.63 };
  const point = (id: string, route_id: string, lat: number, address_verified = true) =>
    ({ ...stop, id, route_id, lat, address_verified });
  const deliveries = [
    stop, point('original', source.id, -23.6),
    point('a', near.id, -23.551), point('b', near.id, -23.552),
    point('foreign-a', foreign.id, -23.55), point('foreign-b', foreign.id, -23.55),
    point('day-a', differentDay.id, -23.55), point('day-b', differentDay.id, -23.55),
  ];
  const routes = [near, competing, foreign, differentDay];
  assert.equal(suggestRoute(source, stop, routes, deliveries)?.id, near.id);
  assert.equal(suggestRoute(source, { ...stop, address_verified: false }, routes, deliveries), null);
  assert.equal(suggestRoute(source, stop, routes, deliveries.map((d) => d.id === 'b' ? { ...d, address_verified: false } : d)), null);
  assert.equal(suggestRoute(source, stop, routes, [...deliveries, point('far', near.id, -24)]), null);
  assert.equal(suggestRoute(source, stop, routes, [
    ...deliveries, point('c', competing.id, -23.551), point('d', competing.id, -23.552),
  ]), null);
});

test('os valores e a data exibem o dado informado em formato brasileiro', () => {
  assert.equal(displayBrl(1250.90).replace(/\s/g, ' '), 'R$ 1.250,90');
  assert.equal(displayBrl(0).replace(/\s/g, ' '), 'R$ 0,00');
  assert.equal(displayBrl(undefined), 'Valor não informado');
  assert.equal(displayPlannedDate(''), null);
  assert.match(displayPlannedDate('2026-11-18') ?? '', /18.*2026/);
});
