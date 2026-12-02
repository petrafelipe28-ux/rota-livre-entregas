import assert from 'node:assert/strict';
import test from 'node:test';
import { DemoStore, seedDemo } from '../src/lib/demo';
import type { Route } from '../src/lib/types';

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


test('demo can create a first departure on next workday without deliveries', () => {
  const demo = new DemoStore({ getItem: () => JSON.stringify(seedDemo()), setItem: () => {} });
  const source = demo.select('routes').find((r) => r.id === 'demo-route-draft') as Route;
  const before = demo.select('routes').length;
  const review = demo.rpc('preview_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
  }) as { can_create: boolean; destination_date: string; existing: unknown[] };
  assert.equal(review.can_create, true);
  assert.equal(review.existing.length, 0);
  const created = demo.rpc('create_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
    p_expected_date: review.destination_date,
  }) as { target: string; destination_date: string };
  assert.equal(created.destination_date, review.destination_date);
  assert.equal(demo.select('routes').length, before + 1);
  const target = demo.select('routes').find((r) => r.id === created.target)!;
  assert.equal(target.driver_id, source.driver_id);
  assert.equal(target.departure_id ?? null, null);
  assert.equal(target.planned_date, review.destination_date);
  assert.equal(target.released, false);
  assert.equal(target.state, 'planned');
  assert.equal(demo.select('deliveries').filter((d) => d.route_id === target.id).length, 0);
  assert.equal(demo.select('events').filter((e) =>
    e.kind === 'next_workday_first_departure_created' && e.route_id === target.id).length, 1);
  const after = demo.rpc('preview_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
  }) as { can_create: boolean; existing: Array<{id:string}> };
  assert.equal(after.can_create, false);
  assert.equal(after.existing[0].id, created.target);
  assert.throws(() => demo.rpc('create_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
    p_expected_date: review.destination_date,
  }), /já existe/i);
  assert.equal(demo.select('routes').length, before + 1);
});

test('first departure creation rejects wrong date, stale source and driver role', () => {
  const demo = new DemoStore({ getItem: () => JSON.stringify(seedDemo()), setItem: () => {} });
  const source = demo.select('routes').find((r) => r.id === 'demo-route-draft') as Route;
  assert.throws(() => demo.rpc('create_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
    p_expected_date: '2030-01-01',
  }), /agenda foi alterada/i);
  assert.throws(() => demo.rpc('preview_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version + 1,
  }), /Rota alterada/);
  demo.choose(source.driver_id);
  assert.throws(() => demo.rpc('preview_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
  }), /gestor/i);
  assert.throws(() => demo.rpc('create_next_workday_first_departure', {
    p_source: source.id, p_source_version: source.version,
    p_expected_date: '2030-01-01',
  }), /gestor/i);
});
