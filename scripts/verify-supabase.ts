import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
async function main() {
  if (process.env.ALLOW_INTEGRATION_TESTS !== 'true')
    throw new Error(
      'Use ALLOW_INTEGRATION_TESTS=true somente em um projeto de homologação.',
    );
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL,
    key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !secret)
    throw new Error('Configure as três variáveis do Supabase em .env.local.');
  const options = {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  };
  const admin = createClient(url, secret, options),
    users: string[] = [],
    routes: string[] = [];
  const prefix = 'rl-test-' + randomUUID(),
    password = randomBytes(24).toString('base64url') + 'aA1!';
  async function createUser(label: string) {
    const email = `${prefix}-${label}@example.com`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name: `TESTE TEMPORÁRIO ${label}` },
    });
    if (error) throw error;
    users.push(data.user.id);
    return { id: data.user.id, email };
  }
  async function login(email: string) {
    const client = createClient(url!, key!, options);
    const { data, error } = await client.auth.signInWithPassword({
      email,
      password,
    });
    if (error) throw error;
    assert.ok(data.user);
    return client;
  }
  async function rpc(
    client: SupabaseClient,
    name: string,
    args: Record<string, unknown>,
  ) {
    const result = await client.rpc(name, args);
    if (result.error) throw result.error;
    return result.data;
  }
  try {
    const manager = await createUser('manager'),
      a = await createUser('driver-a'),
      b = await createUser('driver-b');
    const promoted = await admin
      .from('profiles')
      .update({ role: 'manager' })
      .eq('id', manager.id);
    if (promoted.error) throw promoted.error;
    const mgr = await login(manager.email),
      driver = await login(a.email),
      other = await login(b.email);
    console.log('OK: login real de gestor e motoristas.');
    const date = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const route = await rpc(mgr, 'create_route', {
      p_name: prefix,
      p_region: 'TESTE TEMPORÁRIO',
      p_date: date,
      p_driver: a.id,
      p_vehicle: null,
    });
    routes.push(route);
    const second = await rpc(mgr, 'create_route', {
      p_name: prefix + ' B',
      p_region: 'TESTE TEMPORÁRIO',
      p_date: date,
      p_driver: b.id,
      p_vehicle: null,
    });
    routes.push(second);
    const unauthorized = await driver.rpc('create_route', {
      p_name: 'indev',
      p_region: 'teste',
      p_date: date,
      p_driver: a.id,
      p_vehicle: null,
    });
    assert.ok(unauthorized.error);
    const input = [1, 2, 3].map((n) => ({
      order_number: `${prefix}-${n}`,
      customer: `CLIENTE DE TESTE ${n}`,
      address: `ENDEREÇO DE TESTE, ${n}`,
      postal_code: '01001000',
      city: 'São Paulo',
      state: 'SP',
      volumes: n,
    }));
    await rpc(mgr, 'import_deliveries', {
      p_route: route,
      p_version: 1,
      p_rows: input,
    });
    await rpc(mgr, 'configure_route', {
      p_route: route,
      p_version: 2,
      p_driver: a.id,
      p_vehicle: null,
      p_released: true,
    });
    await rpc(mgr, 'configure_route', {
      p_route: second,
      p_version: 1,
      p_driver: b.id,
      p_vehicle: null,
      p_released: true,
    });
    const readA = await driver.from('routes').select('id').in('id', routes),
      readB = await other.from('routes').select('id').in('id', routes);
    if (readA.error) throw readA.error;
    if (readB.error) throw readB.error;
    assert.deepEqual(
      readA.data.map((r) => r.id),
      [route],
    );
    assert.deepEqual(
      readB.data.map((r) => r.id),
      [second],
    );
    const hidden = await other
      .from('deliveries')
      .select('id')
      .eq('route_id', route);
    if (hidden.error) throw hidden.error;
    assert.equal(hidden.data.length, 0);
    console.log('OK: RLS e isolamento das rotas.');
    const stops = await driver
      .from('deliveries')
      .select('id')
      .eq('route_id', route)
      .order('position');
    if (stops.error) throw stops.error;
    const ids = stops.data.map((d) => d.id);
    assert.equal(ids.length, 3);
    const order = [ids[2], ids[0], ids[1]];
    await rpc(driver, 'reorder_deliveries', {
      p_route: route,
      p_version: 3,
      p_ids: order,
    });
    const again = await login(a.email);
    const persisted = await again
      .from('deliveries')
      .select('id')
      .eq('route_id', route)
      .order('position');
    if (persisted.error) throw persisted.error;
    assert.deepEqual(
      persisted.data.map((d) => d.id),
      order,
    );
    const stale = await driver.rpc('reorder_deliveries', {
      p_route: route,
      p_version: 3,
      p_ids: ids,
    });
    assert.equal(stale.error?.code, '40001');
    const cross = await other.rpc('reorder_deliveries', {
      p_route: route,
      p_version: 4,
      p_ids: ids,
    });
    assert.equal(cross.error?.code, '42501');
    console.log(
      'OK: sequência persistida entre sessões e conflitos bloqueados.',
    );
    const duplicate = await mgr.rpc('import_deliveries', {
      p_route: route,
      p_version: 4,
      p_rows: input,
    });
    assert.equal(duplicate.error?.code, '23505');
    await rpc(driver, 'start_route', { p_route: route, p_version: 4 });
    await rpc(driver, 'set_delivery_status', {
      p_delivery: order[0],
      p_version: 5,
      p_status: 'delivered',
      p_notes: 'TESTE TEMPORÁRIO',
      p_scheduled_date: null,
    });
    const fixed = await driver.rpc('reorder_deliveries', {
      p_route: route,
      p_version: 6,
      p_ids: ids,
    });
    assert.ok(fixed.error);
    const history = await driver
      .from('events')
      .select('actor_id')
      .eq('route_id', route)
      .eq('kind', 'status_changed');
    if (history.error) throw history.error;
    assert.equal(history.data[0]?.actor_id, a.id);
    console.log(
      'OK: duplicidade, atualização de status, posição concluída e histórico.',
    );
    await Promise.all([
      mgr.auth.signOut(),
      driver.auth.signOut(),
      other.auth.signOut(),
      again.auth.signOut(),
    ]);
  } finally {
    const errors: string[] = [];
    if (routes.length) {
      for (const table of ['events', 'documents', 'deliveries', 'routes']) {
        if (table === 'documents') continue;
        const result = await admin
          .from(table)
          .delete()
          .in(table === 'routes' ? 'id' : 'route_id', routes);
        if (result.error) errors.push(`Limpeza de ${table} falhou.`);
      }
    }
    for (const id of users) {
      const { error } = await admin.auth.admin.deleteUser(id);
      if (error) errors.push(`Limpeza do usuário temporário ${id} falhou.`);
    }
    if (errors.length)
      throw new Error(
        errors.join(' ') + ' Confira apenas os registros com prefixo ' + prefix,
      );
    console.log('OK: contas e dados temporários removidos.');
  }
}
main().catch((error: unknown) => {
  console.error(
    'Falha na integração:',
    error instanceof Error
      ? error.message
      : ((error as { message?: string })?.message ?? 'Erro não identificado'),
  );
  process.exitCode = 1;
});
