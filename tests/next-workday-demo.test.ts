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
