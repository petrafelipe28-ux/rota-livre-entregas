import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
async function main() {
  if (process.env.ALLOW_INTEGRATION_TESTS !== 'true')
    throw new Error(
      'Use ALLOW_INTEGRATION_TESTS=true somente em um projeto de homologação.',
    );
  const url = process.env.HML_SUPABASE_URL,
    key = process.env.HML_SUPABASE_ANON_KEY,
    secret = process.env.HML_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !secret)
    throw new Error('Configure as três variáveis do Supabase em .env.hml.');
  const ref = process.env.HML_SUPABASE_PROJECT_REF;
  if (!ref || !/^[a-z0-9]+$/.test(ref) || ref === 'uegdwuinivypxxhszodxx' ||
      new URL(url).origin !== 'https://' + ref + '.supabase.co' ||
      process.env.HML_DISPOSABLE !== 'true') {
    throw new Error('Identifique um projeto descartável separado em HML_SUPABASE_PROJECT_REF e HML_DISPOSABLE.');
  }
  // A chave service_role não deve expor o schema private via PostgREST.
  const passwordHml = process.env.HML_DB_PASSWORD;
  if (!passwordHml || spawnSync('psql', ['--version']).status !== 0)
    throw new Error('A limpeza da base descartável requer psql e HML_DB_PASSWORD.');
  const dbEnv = { NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PGHOST: 'db.' + ref + '.supabase.co',
    PGPORT: '5432', PGDATABASE: 'postgres', PGUSER: 'postgres', PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: process.env.HML_DB_CA_FILE, PGPASSWORD: passwordHml, PGCONNECT_TIMEOUT: '10' };
  const queryHml = (sql: string, vars: string[] = []) => spawnSync('psql',
    ['-X', '-w', '-v', 'ON_ERROR_STOP=1', ...vars], {env: dbEnv, input: sql, encoding: 'utf8'}).status;
  if (queryHml('select 1;') !== 0) throw new Error('Conexão TLS da limpeza indisponível no projeto descartável.');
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
    const finance = async (client: SupabaseClient, id: string) =>
      rpc(client, 'get_departure_financial_summaries', { p_driver: id, p_date: date }) as Promise<
        {number: number; invoice_cents: string; limit_cents: string | null; delivery_count: number}[]>;
    const cap = (version: number, cents: number) => rpc(mgr,'set_driver_cargo_limit',
      { p_driver: b.id, p_version: version, p_limit_cents: cents });
    // Rotas de origem independentes evitam que a versão da mesma rota mascare a disputa pelo saldo.
    const origins: string[] = [];
    for (const suffix of ['X','Y']) {
      const id = await rpc(mgr,'create_route',{p_name: prefix + suffix, p_region:'TESTE', p_date: date, p_driver:b.id,p_vehicle:null});
      routes.push(id);
      origins.push(id);
    }
    const add = (routeId: string, version: number, suffix: string, amount: number, key = '') =>
      rpc(mgr,'import_deliveries',{p_route:routeId,p_version:version,p_rows:[{
        ...input[0],order_number:prefix+suffix,delivery_reference:prefix+suffix,invoice_amount:amount,nfe_key:key,
      }]});
    await cap(0,10000);
    const key = '1'.repeat(44);
    await add(origins[0],1,'1',100,key);
    await add(origins[0],2,'2',100,key);
    await Promise.all([add(origins[0],3,'3',60),add(origins[1],1,'4',60)]);
    let totals = await finance(other,b.id);
    assert.deepEqual(totals.map(r=>r.invoice_cents),['10000','6000','6000']);
    assert.deepEqual(await finance(mgr,b.id),totals);
    assert.equal((await driver.rpc('get_departure_financial_summaries',{p_driver:b.id,p_date:date})).error?.code,'42501');
    const wave = await mgr.from('delivery_departures').select('id,version').eq('driver_id',b.id).eq('number',2).single().throwOnError();
    const waveRoute = await mgr.from('routes').select('id,version').eq('departure_id',wave.data!.id).single().throwOnError();
    const stop = await mgr.from('deliveries').select('id').eq('route_id',waveRoute.data!.id).single().throwOnError();
    const move = () => rpc(other,'move_delivery_to_next_departure',{p_delivery:stop.data!.id,p_source:waveRoute.data!.id,p_version:waveRoute.data!.version,p_reason:''});
    await assert.rejects(move(), (err: {message:string}) => /saldo/i.test(err.message));
    await cap(1,12000);
    await move();
    const refill = await mgr.from('routes').select('version').eq('id',origins[1]).single().throwOnError();
    await add(origins[1],refill.data!.version,'refill',30);
    const fresh = await mgr.from('delivery_departures').select('version').eq('id',wave.data!.id).single().throwOnError();
    await rpc(mgr,'release_delivery_departure',{p_departure:wave.data!.id,p_version:fresh.data!.version});
    const source = await mgr.from('routes').select('version').eq('id',origins[0]).single().throwOnError();
    await add(origins[0],source.data!.version,'5',30);
    await cap(2,5000);
    totals = await finance(other,b.id);
    assert.deepEqual(totals.map(r=>r.invoice_cents),['10000','3000','12000','3000']);
    assert.ok(totals.every(r=>r.limit_cents==='5000'));
    await Promise.all([
      mgr.auth.signOut(),
      driver.auth.signOut(),
      other.auth.signOut(),
      again.auth.signOut(),
    ]);
  } finally {
    const errors: string[] = [];
    if (users.length) {
      const linked = await admin.from('routes').select('id').in('driver_id', users);
      if (linked.error) errors.push('Busca das rotas temporárias falhou.');
      else routes.push(...(linked.data ?? []).map(r=>r.id));
      const requests = await admin.from('delivery_departure_requests').delete().in('driver_id',users);
      if (requests.error) errors.push('Limpeza de movimentações falhou.');
    }
    if (routes.length) {
      for (const table of ['events', 'deliveries', 'routes']) {

        const result = await admin
          .from(table)
          .delete()
          .in(table === 'routes' ? 'id' : 'route_id', routes);
        if (result.error) errors.push(`Limpeza de ${table} falhou.`);
      }
    }
    if (users.length) {
      const waves = await admin.from('delivery_departures').delete().in('driver_id',users);
      if (waves.error) errors.push('Limpeza de saídas falhou.');
    }
    if (users.length === 3 && queryHml(
      "delete from private.driver_cargo_limits where driver_id=:'driver'::uuid and updated_by=:'manager'::uuid;",
      ['-v', 'driver='+users[2], '-v', 'manager='+users[0]]) !== 0)
      errors.push('Limpeza do limite temporário falhou.');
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
