import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DemoStore, DEMO_KEY, DEMO_MANAGER, isDemo } from '../src/lib/demo';
import { db } from '../src/lib/supabase';
import type { Route, Delivery } from '../src/lib/types';
function setup() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
  return { store: new DemoStore(storage), storage, map };
}
function route(store: DemoStore) {
  return store
    .select('routes')
    .find((r) => r.id === 'demo-route-centro') as unknown as Route;
}
function stops(store: DemoStore) {
  return store
    .select('deliveries')
    .filter((d) => d.route_id === 'demo-route-centro')
    .sort(
      (a, b) => Number(a.position) - Number(b.position),
    ) as unknown as Delivery[];
}
test('demo tem gestor, dois motoristas e dados fictícios; não se ativa no servidor', () => {
  const { store } = setup();
  assert.equal(isDemo(), false);
  assert.equal(store.actors().length, 3);
  assert.equal(store.session()?.user.id, DEMO_MANAGER);
  assert.ok(
    store
      .select('deliveries')
      .every((d) => String(d.customer).includes('fictício')),
  );
  assert.match(store.session()!.access_token, /NAO-E-UM-JWT/);
});
test('demo alterna perfis e filtra rotas de cada motorista e liberação', () => {
  const { store } = setup();
  store.choose('demo-driver-ana');
  assert.equal(store.select('routes').length, 2);
  assert.ok(
    store
      .select('routes')
      .every((r) => r.driver_id === 'demo-driver-ana' && r.released),
  );
  store.choose('demo-driver-bruno');
  assert.equal(store.select('routes').length, 1);
  assert.ok(
    store
      .select('deliveries')
      .every((d) => String(d.route_id) === 'demo-route-norte'),
  );
});
test('demo escolhe primeira parada e persiste ordem ao reconstruir o armazenamento', () => {
  const { store, storage, map } = setup();
  store.choose('demo-driver-ana');
  const ids = stops(store)
    .map((d) => d.id)
    .reverse();
  store.rpc('reorder_deliveries', {
    p_route: route(store).id,
    p_version: 1,
    p_ids: ids,
  });
  const reloaded = new DemoStore(storage);
  assert.deepEqual(
    stops(reloaded).map((d) => d.id),
    ids,
  );
  assert.equal(map.size, 1);
  assert.ok(map.has(DEMO_KEY));
  assert.equal(route(reloaded).version, 2);
});
test('demo rejeita versão antiga, sequência inválida e rota de outro perfil', () => {
  const { store } = setup();
  store.choose('demo-driver-ana');
  const r = route(store),
    ids = stops(store).map((d) => d.id);
  assert.throws(
    () =>
      store.rpc('reorder_deliveries', {
        p_route: r.id,
        p_version: 0,
        p_ids: ids,
      }),
    /Recarregue/,
  );
  assert.throws(
    () =>
      store.rpc('reorder_deliveries', {
        p_route: r.id,
        p_version: 1,
        p_ids: ids.slice(1),
      }),
    /exatamente uma vez/,
  );
  assert.throws(
    () =>
      store.rpc('start_route', { p_route: 'demo-route-norte', p_version: 1 }),
    /indisponível/,
  );
  assert.equal(route(store).version, 1);
});
test('demo inicia rota, registra histórico e fixa posição concluída', () => {
  const { store } = setup();
  store.choose('demo-driver-ana');
  const r = route(store),
    ids = stops(store).map((d) => d.id);
  store.rpc('start_route', { p_route: r.id, p_version: 1 });
  store.rpc('set_delivery_status', {
    p_delivery: ids[0],
    p_version: 2,
    p_status: 'delivered',
    p_notes: 'Teste fictício',
  });
  assert.equal(stops(store)[0].status, 'delivered');
  assert.throws(
    () =>
      store.rpc('reorder_deliveries', {
        p_route: r.id,
        p_version: 3,
        p_ids: ids.toReversed(),
      }),
    /mantêm sua posição/,
  );
  assert.ok(
    store
      .select('events')
      .some(
        (e) => e.kind === 'status_changed' && e.actor_id === 'demo-driver-ana',
      ),
  );
});
test('demo desfaz lote duplicado e reset restaura somente sua chave local', () => {
  const { store, storage, map } = setup();
  map.set('outro-sistema', 'preservado');
  const r = route(store);
  const before = store.select('deliveries').length;
  const item = {
    order_number: 'DEMO-NOVO',
    invoice_number: '',
    invoice_series: '',
    nfe_key: '',
    customer: 'Loja fictícia',
    address: 'Rua Fictícia, 1',
    postal_code: '00000000',
    city: 'Cidade Demonstração',
    state: 'SP',
  };
  assert.throws(
    () =>
      store.rpc('import_deliveries', {
        p_route: r.id,
        p_version: 1,
        p_rows: [item, item],
      }),
    /duplicado/,
  );
  assert.equal(store.select('deliveries').length, before);
  store.choose('demo-driver-ana');
  store.reset();
  assert.equal(new DemoStore(storage).session()?.user.id, DEMO_MANAGER);
  assert.equal(map.get('outro-sistema'), 'preservado');
});
test('adaptador usado pelas telas executa consultas e gravação locais sem fetch', async () => {
  const { storage } = setup();
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window'),
    originalFetch = globalThis.fetch;
  let calls = 0;
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { pathname: '/demo' }, localStorage: storage },
  });
  globalThis.fetch = async () => {
    calls++;
    throw new Error('Demonstração não deve fazer chamadas HTTP de dados.');
  };
  try {
    const client = db();
    assert.equal(
      (await client.auth.getSession()).data.session?.user.id,
      DEMO_MANAGER,
    );
    const profile = await client
      .from('profiles')
      .select('*')
      .eq('id', DEMO_MANAGER)
      .single();
    assert.equal(profile.error, null);
    assert.equal(profile.data.role, 'manager');
    const inserted = await client
      .from('vehicles')
      .insert({ name: 'Teste fictício', plate: 'TEST001' });
    assert.equal(inserted.error, null);
    const vehicles = await client
      .from('vehicles')
      .select('*')
      .order('id')
      .range(0, 999);
    assert.equal(vehicles.data?.length, 3);
    assert.equal(vehicles.error, null);
    const result = await client.rpc('create_route', {
      p_name: 'Teste fictício',
      p_region: 'Cenário',
      p_date: '2026-11-16',
      p_driver: 'demo-driver-ana',
      p_vehicle: null,
    });
    assert.equal(result.error, null);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow)
      Object.defineProperty(globalThis, 'window', originalWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
