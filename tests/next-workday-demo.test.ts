import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoStore, seedDemo } from '../src/lib/demo';

function seededStore() {
  const initial = seedDemo();
  const source = initial.routes.find((r) => r.id === 'demo-route-draft')!;
  const example = initial.deliveries.find((d) => d.route_id === 'demo-route-centro')!;
  for (let position = 1; position <= 3; position++) {
    initial.deliveries.push({
      ...example, id: 'transfer-example-' + position, route_id: source.id,
      position, order_number: 'NEXT-' + position, invoice_number: 'NEXT-' + position,
      invoice_amount: 100 * position, nfe_key: '', status: 'pending',
    });
  }
  return new DemoStore({ getItem: () => JSON.stringify(initial), setItem: () => {} });
}

test('demo preview and confirmed move preserve IDs and audit the three deliveries', () => {
  const demo = seededStore();
  const ids = ['transfer-example-1', 'transfer-example-2', 'transfer-example-3'];
  const preview = demo.rpc('preview_next_workday_transfer', {
    p_source: 'demo-route-draft', p_source_version: 1, p_ids: ids, p_target: null,
  }) as { count: number; destination_date: string; projected_cents: string; can_create: boolean };
  assert.equal(preview.count, 3);
  assert.equal(preview.can_create, true);
  assert.equal(preview.projected_cents, '60000');
  const result = demo.rpc('transfer_deliveries_next_workday', {
    p_source: 'demo-route-draft', p_source_version: 1,
    p_ids: ids, p_target: null, p_target_version: null,
    p_create_target: true, p_reason: 'operational',
  }) as { count: number; target: string; destination_date: string };
  assert.equal(result.count, 3);
  assert.equal(result.destination_date, preview.destination_date);
  assert.deepEqual(demo.select('deliveries')
    .filter((d) => ids.includes(String(d.id)))
    .map((d) => d.route_id), [result.target, result.target, result.target]);
  assert.equal(demo.select('events').filter((e) => e.kind === 'next_workday_moved_in').length, 3);
  assert.equal(demo.select('events').filter((e) => e.kind === 'next_workday_moved_out').length, 3);
});

test('demo preview refuses moving duplicate IDs and non-managers', () => {
  const demo = seededStore();
  assert.throws(() => demo.rpc('preview_next_workday_transfer', {
    p_source: 'demo-route-draft', p_source_version: 1,
    p_ids: ['transfer-example-1', 'transfer-example-1'], p_target: null,
  }), /Selecione/);
  demo.choose('demo-driver-ana');
  assert.throws(() => demo.rpc('preview_next_workday_transfer', {
    p_source: 'demo-route-draft', p_source_version: 1,
    p_ids: ['transfer-example-1'], p_target: null,
  }), /gestor/i);
});


test('demo permits a pending delivery from the second departure to the next working day first departure', () => {
  const initial = seedDemo();
  const firstRoute = initial.routes.find((r) => r.id === 'demo-route-draft')!;
  const sample = initial.deliveries.find((d) => d.route_id === 'demo-route-centro')!;
  const waveId = 'example-wave-two';
  const secondRoute = 'example-route-wave-two';
  initial.delivery_departures.push({
    id: waveId,
    driver_id: firstRoute.driver_id,
    planned_date: firstRoute.planned_date,
    number: 2,
    released_at: null,
    released_by: null,
    version: 1,
  });
  initial.routes.push({
    ...firstRoute, id: secondRoute, name: '2ª saída em preparação',
    origin_route_id: firstRoute.id, departure_id: waveId,
    released: false, state: 'planned', version: 1,
  });
  initial.deliveries.push({
    ...sample, id: 'stop-second-wave', route_id: secondRoute,
    position: 1, order_number: 'SECOND', invoice_number: 'SECOND',
    nfe_key: '', invoice_amount: 150, status: 'pending',
    scheduled_date: firstRoute.planned_date,
  });
  const store = new DemoStore({ getItem: () => JSON.stringify(initial), setItem: () => {} });
  const preview = store.rpc('preview_next_workday_transfer', {
    p_source: secondRoute, p_source_version: 1,
    p_ids: ['stop-second-wave'], p_target: null,
  }) as { destination_date: string; can_create: boolean; count: number };
  assert.equal(preview.can_create, true);
  assert.equal(preview.count, 1);
  const result = store.rpc('transfer_deliveries_next_workday', {
    p_source: secondRoute, p_source_version: 1, p_ids: ['stop-second-wave'],
    p_target: null, p_target_version: null,
    p_create_target: true, p_reason: 'operational',
  }) as { count: number; target: string };
  assert.equal(result.count, 1);
  const moved = store.select('deliveries').find((d) => d.id === 'stop-second-wave')!;
  assert.equal(moved.route_id, result.target);
  assert.equal(moved.scheduled_date, preview.destination_date);
  assert.equal(store.select('routes').find((r) => r.id === result.target)?.departure_id, null);
});


test('manager calendar revisions prevent stale saves and preserve ISO weekday values', () => {
  const demo = seededStore();
  const getCalendar = () => demo.rpc('get_driver_work_calendar', {
    p_driver: 'demo-driver-ana',
  }) as { version: number; weekdays: number[]; exceptions: Array<{ kind?: string }> };
  assert.equal(getCalendar().version, 0);
  demo.rpc('save_driver_work_calendar', {
    p_route: 'demo-route-draft',
    p_weekdays: [7],
    p_exceptions: [{ date: '2026-12-06', kind: 'working', working: true, reason: 'Plantão' }],
    p_expected_version: 0,
  });
  assert.equal(getCalendar().version, 1);
  assert.deepEqual(getCalendar().weekdays, [7]);
  assert.equal(getCalendar().exceptions[0]?.kind, 'working');
  assert.throws(() => demo.rpc('save_driver_work_calendar', {
    p_route: 'demo-route-draft', p_weekdays: [1],
    p_exceptions: [], p_expected_version: 0,
  }), /Agenda alterada/);
  assert.equal(getCalendar().version, 1);
  demo.rpc('save_driver_work_calendar', {
    p_route: 'demo-route-draft', p_weekdays: [1, 2, 3, 4, 5],
    p_exceptions: [], p_expected_version: 1,
  });
  assert.equal(getCalendar().version, 2);
});
