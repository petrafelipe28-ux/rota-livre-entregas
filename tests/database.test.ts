import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

test('PostgreSQL: permissões, rotas, sequência, importação e histórico', async (t) => {
  const pg = new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create schema storage;
 alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
 alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
 create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 grant usage on schema public,auth,storage to authenticated,anon; grant execute on function auth.uid() to authenticated,anon;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
 alter table storage.objects enable row level security;grant select on storage.objects to authenticated;`);
    await pg.exec(
      await readFile(
        new URL(
          '../supabase/migrations/202611160001_initial.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    await pg.exec(
      await readFile(
        new URL(
          '../supabase/migrations/202611160002_storage.sql',
          import.meta.url,
        ),
        'utf8',
      ),
    );
    await pg.exec(
      await readFile(
        new URL('../supabase/migrations/202611160003_security.sql', import.meta.url),
        'utf8',
      ),
    );
    await pg.exec(
      await readFile(
        new URL('../supabase/migrations/202611180004_driver_routes.sql', import.meta.url),
        'utf8',
      ),
    );
    const manager = randomUUID(),
      driver = randomUUID(),
      other = randomUUID();
    for (const [id, name] of [
      [manager, 'Gestor'],
      [driver, 'Motorista A'],
      [other, 'Motorista B'],
    ])
      await pg.query(
        'insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)',
        [id, `${id}@test.invalid`, JSON.stringify({ name, role: 'manager' })],
      );
    await pg.query("update profiles set role='manager' where id=$1", [manager]);
    async function as<T extends Record<string, unknown>>(
      id: string,
      sql: string,
      params: unknown[] = [],
    ) {
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [
          id,
        ]);
        return await pg.query<T>(sql, params);
      } finally {
        await pg.exec('reset role');
      }
    }
    const call = async (id: string, name: string, params: unknown[]) =>
      as(
        id,
        `select ${name}(${params.map((_, i) => '$' + (i + 1)).join(',')}) as result`,
        params,
      );
    let route = '';
    let ids: string[] = [];
    const rows = [1, 2, 3, 4].map((n) => ({
      order_number: `P-${n}`,
      invoice_number: `NF-${n}`,
      invoice_series: '1',
      customer: `Cliente ${n}`,
      address: `Rua de Teste, ${n}`,
      postal_code: '01001000',
      city: 'São Paulo',
      state: 'SP',
      volumes: n,
      weight: null,
      lat: -23.55,
      lng: -46.63,
    }));
    await t.test(
      'perfil novo sempre motorista, mesmo com metadado role=manager',
      async () => {
        const result = await as(
          driver,
          'select role from profiles where id=$1',
          [driver],
        );
        assert.equal(result.rows[0].role, 'driver');
        await assert.rejects(
          as(driver, "update profiles set role='manager' where id=$1", [
            driver,
          ]),
          /permission denied/,
        );
        await assert.rejects(
          call(driver, 'create_route', [
            'Indevida',
            'Centro',
            '2026-11-16',
            driver,
            null,
          ]),
          /gestor/,
        );
      },
    );
    await t.test('criação e atribuição de rota pelo gestor', async () => {
      route = String(
        (
          await call(manager, 'create_route', [
            'Rota A',
            'Centro',
            '2026-11-16',
            driver,
            null,
          ])
        ).rows[0].result,
      );
      assert.ok(route);
      assert.equal((await as(manager, 'select * from routes')).rows.length, 1);
      assert.equal((await as(driver, 'select * from routes')).rows.length, 0);
    });
    await t.test(
      'importação atômica e sem geocodificação implícita',
      async () => {
        await call(manager, 'import_deliveries', [
          route,
          1,
          JSON.stringify(rows),
        ]);
        const result = await as(
          manager,
          'select id,address_verified from deliveries where route_id=$1 order by position',
          [route],
        );
        ids = result.rows.map((r) => String(r.id));
        assert.equal(ids.length, 4);
        assert.ok(result.rows.every((r) => r.address_verified === false));
      },
    );
    await t.test('motorista só enxerga rota própria liberada', async () => {
      await call(manager, 'configure_route', [route, 2, driver, null, true]);
      assert.equal((await as(driver, 'select * from routes')).rows.length, 1);
      assert.equal(
        (await as(driver, 'select * from deliveries')).rows.length,
        4,
      );
      assert.equal((await as(other, 'select * from routes')).rows.length, 0);
      assert.equal(
        (await as(other, 'select * from deliveries')).rows.length,
        0,
      );
      assert.equal((await as(other, 'select * from events')).rows.length, 0);
      await assert.rejects(
        call(other, 'reorder_deliveries', [route, 3, ids]),
        /autorizada/,
      );
      await assert.rejects(
        as(driver, 'update deliveries set position=9 where id=$1', [ids[0]]),
        /permission denied/,
      );
    });
    await t.test(
      'seleção da primeira entrega e reorganização completa persistem',
      async () => {
        const order = [ids[3], ids[1], ids[0], ids[2]];
        await call(driver, 'reorder_deliveries', [route, 3, order]);
        const persisted = await as(
          driver,
          'select id,position from deliveries where route_id=$1 order by position',
          [route],
        );
        assert.deepEqual(
          persisted.rows.map((x) => x.id),
          order,
        );
        assert.deepEqual(
          persisted.rows.map((x) => x.position),
          [1, 2, 3, 4],
        );
      },
    );
    await t.test('versão antiga não sobrescreve sequência', async () => {
      await assert.rejects(
        call(driver, 'reorder_deliveries', [route, 3, ids]),
        /Recarregue/,
      );
      await assert.rejects(
        call(driver, 'reorder_deliveries', [route, null, ids]),
        /Recarregue/,
      );
    });
    await t.test(
      'rejeita sequência incompleta, repetida ou de outra rota',
      async () => {
        await assert.rejects(
          call(driver, 'reorder_deliveries', [route, 4, ids.slice(0, 3)]),
          /exatamente uma vez/,
        );
        await assert.rejects(
          call(driver, 'reorder_deliveries', [
            route,
            4,
            [ids[0], ids[0], ids[2], ids[3]],
          ]),
          /exatamente uma vez/,
        );
        await assert.rejects(
          call(driver, 'reorder_deliveries', [
            route,
            4,
            [randomUUID(), ...ids.slice(1)],
          ]),
          /exatamente uma vez/,
        );
      },
    );
    await t.test(
      'gestor confere endereço, motorista não pode validá-lo',
      async () => {
        const args = [
          ids[0],
          4,
          'Praça da Sé, 1',
          'São Paulo',
          'SP',
          '01001000',
          -23.55,
          -46.63,
        ];
        await assert.rejects(call(driver, 'verify_address', args), /gestor/);
        await call(manager, 'verify_address', args);
        assert.equal(
          (
            await as(
              driver,
              'select address_verified from deliveries where id=$1',
              [ids[0]],
            )
          ).rows[0].address_verified,
          true,
        );
      },
    );
    await t.test(
      'duplicidade e endereço inválido desfazem o lote inteiro',
      async () => {
        const extra = {
          ...rows[0],
          order_number: 'novo',
          invoice_number: 'nova',
        };
        await assert.rejects(
          call(manager, 'import_deliveries', [
            route,
            5,
            JSON.stringify([extra, rows[0]]),
          ]),
          /duplicate key/,
        );
        assert.equal(
          (await as(manager, 'select count(*)::int as n from deliveries'))
            .rows[0].n,
          4,
        );
        await assert.rejects(
          call(manager, 'import_deliveries', [
            route,
            5,
            JSON.stringify([{ ...extra, postal_code: '123' }]),
          ]),
          /CEP inválido/,
        );
        assert.equal(
          (await as(manager, 'select version from routes where id=$1', [route]))
            .rows[0].version,
          5,
        );
      },
    );
    await t.test('motorista escolhe qual rota liberada iniciar', async () => {
      await assert.rejects(
        call(driver, 'set_delivery_status', [ids[3], 5, 'delivered', '', null]),
        /Inicie/,
      );
      await call(driver, 'start_route', [route, 5]);
      assert.equal(
        (await as(driver, 'select state from routes where id=$1', [route]))
          .rows[0].state,
        'in_progress',
      );
      const second = String(
        (
          await call(manager, 'create_route', [
            'Outra rota',
            'Sul',
            '2026-11-16',
            driver,
            null,
          ])
        ).rows[0].result,
      );
      await call(manager, 'import_deliveries', [
        second,
        1,
        JSON.stringify([
          { ...rows[0], order_number: 'second', invoice_number: 'second' },
        ]),
      ]);
      await call(manager, 'configure_route', [second, 2, driver, null, true]);
      await assert.rejects(
        call(driver, 'start_route', [second, 3]),
        /duplicate key/,
      );
    });
    await t.test(
      'status registra usuário e histórico; concluídas mantêm posição',
      async () => {
        await call(driver, 'set_delivery_status', [
          ids[3],
          6,
          'delivered',
          'Recebida pelo cliente',
          null,
        ]);
        await assert.rejects(call(manager, 'verify_address', [
          ids[3], 7, 'Praça da Sé, 1', 'São Paulo', 'SP', '01001000', -23.55, -46.63,
        ]), /imutável/);
        await assert.rejects(
          call(driver, 'reorder_deliveries', [route, 7, ids]),
          /concluídas/,
        );
        const order = [ids[3], ids[2], ids[1], ids[0]];
        await call(driver, 'reorder_deliveries', [route, 7, order]);
        const logs = await as(
          driver,
          "select actor_id,data from events where kind='status_changed'",
        );
        assert.equal(logs.rows[0].actor_id, driver);
        assert.equal((logs.rows[0].data as { to: string }).to, 'delivered');
        await assert.rejects(
          as(driver, 'delete from events where route_id=$1', [route]),
          /permission denied/,
        );
      },
    );
    await t.test(
      'ocorrências requerem motivo; reagendamento exige data',
      async () => {
        await assert.rejects(
          call(driver, 'set_delivery_status', [ids[2], 8, 'failed', '', null]),
          /ocorrência/,
        );
        await assert.rejects(
          call(driver, 'set_delivery_status', [
            ids[2],
            8,
            'rescheduled',
            'Cliente ausente',
            null,
          ]),
          /nova data/,
        );
        await call(driver, 'set_delivery_status', [
          ids[2],
          8,
          'rescheduled',
          'Cliente ausente',
          '2026-11-17',
        ]);
      },
    );
    await t.test('motorista desativado perde leitura e execução', async () => {
      await pg.query('update profiles set active=false where id=$1', [driver]);
      assert.equal((await as(driver, 'select * from routes')).rows.length, 0);
      await assert.rejects(
        call(driver, 'reorder_deliveries', [
          route,
          9,
          [ids[3], ids[2], ids[1], ids[0]],
        ]),
        /autorizada/,
      );
      await pg.query('update profiles set active=true where id=$1', [driver]);
    });
    await t.test(
      'rota finaliza ao resolver todas as entregas, mantendo ocorrências visíveis',
      async () => {
        await call(driver, 'set_delivery_status', [
          ids[1],
          9,
          'failed',
          'Destinatário ausente',
          null,
        ]);
        await call(driver, 'set_delivery_status', [
          ids[0],
          10,
          'delivered',
          'Concluída',
          null,
        ]);
        const r = await as(
          driver,
          'select state,completed_at from routes where id=$1',
          [route],
        );
        assert.equal(r.rows[0].state, 'completed');
        assert.ok(r.rows[0].completed_at);
      },
    );
    await t.test('Storage privado e documentos isolados por rota', async () => {
      const key = 'private/test.xml';
      await pg.query(
        "insert into documents(delivery_id,object_path,kind,created_by) values($1,$2,'invoice',$3)",
        [ids[0], key, manager],
      );
      await pg.query(
        "insert into storage.objects(bucket_id,name) values('delivery-documents',$1)",
        [key],
      );
      assert.equal(
        (await as(driver, 'select * from storage.objects')).rows.length,
        1,
      );
      assert.equal(
        (await as(other, 'select * from storage.objects')).rows.length,
        0,
      );
      assert.equal(
        (
          await pg.query<{ public: boolean }>(
            "select public from storage.buckets where id='delivery-documents'",
          )
        ).rows[0].public,
        false,
      );
      await pg.exec(`grant insert, update, delete on storage.objects to authenticated;
        create policy broad_storage_permission on storage.objects for all to authenticated
        using (true) with check (true);`);
      assert.equal((await as(other, 'select * from storage.objects')).rows.length, 0);
      await assert.rejects(
        as(manager, "insert into storage.objects(bucket_id,name) values ('delivery-documents','other.xml')"),
        /row-level security/,
      );
      assert.equal(
        (await as(manager, "delete from storage.objects where bucket_id='delivery-documents' returning id")).rows.length,
        0,
      );
      assert.equal(
        (await as(manager, "update storage.objects set name='changed.xml' where bucket_id='delivery-documents' returning id")).rows.length,
        0,
      );
    });
    await t.test('anônimo não executa RPC nem lê dados', async () => {
      await pg.exec('set role anon');
      try {
        await assert.rejects(
          pg.query('select * from routes'),
          /permission denied/,
        );
        await assert.rejects(
          pg.query('select start_route($1,1)', [route]),
          /permission denied/,
        );
      } finally {
        await pg.exec('reset role');
      }
    });
    await t.test('privilégios amplos do Supabase são retirados das tabelas de negócio', async () => {
      const access = await as(driver, `select
        has_table_privilege('authenticated', 'public.events', 'TRUNCATE') as truncate,
        has_table_privilege('authenticated', 'public.routes', 'TRIGGER') as trigger,
        has_schema_privilege('authenticated', 'public', 'CREATE') as create,
        has_function_privilege('authenticated', 'public.new_user_profile()', 'EXECUTE') as provision`);
      assert.ok(Object.values(access.rows[0]).every((allowed) => allowed === false));
      await assert.rejects(as(manager, 'truncate public.vehicles'), /permission denied/);
    });
    await t.test('um pedido e uma nota podem ter duas entregas distintas com referências', async () => {
      const id = (await call(manager, 'create_route', [
        'Desdobramento', 'Sul', '2026-11-16', driver, null,
      ])).rows[0].result;
      const first = { ...rows[0], delivery_reference: 'Carga-1' };
      const second = { ...rows[0], delivery_reference: 'Carga-2' };
      await call(manager, 'import_deliveries', [id, 1, JSON.stringify([first, second])]);
      await assert.rejects(call(manager, 'import_deliveries', [
        id, 2, JSON.stringify([{ ...first, delivery_reference: 'carga-1' }]),
      ]), /duplicate key/);
      await assert.rejects(call(manager, 'import_deliveries', [
        id, 2, JSON.stringify([{ ...second, delivery_reference: 'Carga-3', phone: '9'.repeat(51) }]),
      ]), /check constraint/);
      const saved = await as(manager, 'select delivery_reference from deliveries where route_id = $1 order by position', [id]);
      assert.deepEqual(saved.rows.map((row) => row.delivery_reference), ['Carga-1', 'Carga-2']);
    });
    await t.test('valores separados e bairro persistem e seguem protegidos pelo RLS', async () => {
      const target = (await call(manager, 'create_route', [
        'Valores', 'Centro', '2026-11-18', driver, null,
      ])).rows[0].result;
      const invoice = { ...rows[0], delivery_reference: 'fiscal-1', district: 'Centro', invoice_amount: 1250.90, order_amount: 0 };
      const legacy = { ...rows[1], delivery_reference: 'fiscal-2' };
      await assert.rejects(call(manager, 'import_deliveries', [
        target, 1, JSON.stringify([invoice, { ...legacy, invoice_amount: 10.123 }]),
      ]), /check constraint/);
      await call(manager, 'import_deliveries', [target, 1, JSON.stringify([invoice, legacy])]);
      await call(manager, 'configure_route', [target, 2, driver, null, true]);
      const sql = 'select id, district, invoice_amount::float8 as total_nf, order_amount::float8 as total_pedido from deliveries where route_id = $1 order by position';
      const saved = (await as(driver, sql, [target])).rows;
      assert.deepEqual(saved.map(({ district, total_nf, total_pedido }) => [district, total_nf, total_pedido]), [
        ['Centro', 1250.9, 0], [null, null, null],
      ]);
      assert.deepEqual((await as(other, sql, [target])).rows, []);
      const verify = [saved[0].id, 3, invoice.address, invoice.city, invoice.state, invoice.postal_code, -23.55, -46.63, 'Vila Aurora'];
      await assert.rejects(call(driver, 'verify_address', verify), /gestor/);
      await call(manager, 'verify_address', verify);
      assert.equal((await as(driver, sql, [target])).rows[0].district, 'Vila Aurora');
    });
    await t.test('transferência manual exige gestor, duas versões e rotas planejadas do mesmo motorista no mesmo dia', async () => {
      const newRoute = async (name: string, assignee = driver, date = '2026-11-18') =>
        (await call(manager, 'create_route', [name, 'Centro', date, assignee, null])).rows[0].result;
      const source = await newRoute('Origem');
      const target = await newRoute('Destino');
      const foreign = await newRoute('Rota alheia', other);
      const otherDay = await newRoute('Outro dia', driver, '2026-11-17');
      const seed = (n: number) => ({ ...rows[n - 1], delivery_reference: 'transfer-' + n, invoice_amount: 19.5 });
      await call(manager, 'import_deliveries', [source, 1, JSON.stringify([seed(1), seed(2), seed(3)])]);
      await call(manager, 'import_deliveries', [target, 1, JSON.stringify([seed(4)])]);
      await call(manager, 'configure_route', [source, 2, driver, null, true]);
      await call(manager, 'configure_route', [target, 2, driver, null, true]);
      const moved = (await as(driver, "select id from deliveries where delivery_reference = 'transfer-2'")).rows[0].id;
      const args = [moved, source, 3, target, 3];
      await assert.rejects(call(driver, 'move_planned_delivery', args), /gestor/);
      await assert.rejects(call(manager, 'move_planned_delivery', [moved, source, 2, target, 3]), /Rota alterada/);
      await assert.rejects(call(manager, 'move_planned_delivery', [moved, source, 3, target, 2]), /Rota alterada/);
      await assert.rejects(call(manager, 'move_planned_delivery', [moved, source, 3, foreign, 1]), /mesmo motorista/);
      await assert.rejects(call(manager, 'move_planned_delivery', [moved, source, 3, otherDay, 1]), /mesma data/);
      await call(manager, 'move_planned_delivery', args);
      const positions = 'select delivery_reference, position from deliveries where route_id=$1 order by position';
      assert.deepEqual((await as(driver, positions, [source])).rows, [
        { delivery_reference: 'transfer-1', position: 1 }, { delivery_reference: 'transfer-3', position: 2 },
      ]);
      assert.deepEqual((await as(driver, positions, [target])).rows, [
        { delivery_reference: 'transfer-4', position: 1 }, { delivery_reference: 'transfer-2', position: 2 },
      ]);
      assert.deepEqual((await as(other, positions, [target])).rows, []);
      assert.equal((await as(driver, 'select invoice_amount::float8 as amount from deliveries where id=$1', [moved])).rows[0].amount, 19.5);
      const log = (await as(driver, "select kind, actor_id from events where delivery_id = $1 order by kind", [moved])).rows;
      assert.deepEqual(log, [
        { kind: 'delivery_moved_in', actor_id: manager }, { kind: 'delivery_moved_out', actor_id: manager },
      ]);
      await call(driver, 'start_route', [target, 4]);
      await assert.rejects(call(manager, 'move_planned_delivery', [moved, target, 5, source, 4]), /rotas planejadas/);
    });
    await t.test('cadastro tem cota por gestor e desativação autorizada', async () => {
      await assert.rejects(call(driver, 'reserve_driver_admin_action', []), /gestor/);
      await assert.rejects(call(driver, 'set_driver_active', [other, false]), /gestor/);
      assert.equal((await call(manager, 'set_driver_active', [manager, false])).rows[0].result, 'not_found');
      assert.equal((await call(manager, 'set_driver_active', [driver, false])).rows[0].result, 'ok');
      assert.equal((await as(driver, 'select * from routes')).rows.length, 0);
      assert.equal((await as(driver, 'select * from storage.objects')).rows.length, 0);
      for (let i = 0; i < 10; i++)
        assert.equal((await call(manager, 'reserve_driver_admin_action', [])).rows[0].result, true);
      assert.equal((await call(manager, 'reserve_driver_admin_action', [])).rows[0].result, false);
      assert.equal((await call(manager, 'set_driver_active', [driver, true])).rows[0].result, 'rate_limited');
      await pg.exec("update private.driver_admin_limits set window_started = now() - interval '61 seconds'");
      assert.equal((await call(manager, 'set_driver_active', [driver, true])).rows[0].result, 'ok');
      await pg.query('update public.profiles set active=false where id=$1', [manager]);
      await assert.rejects(call(manager, 'reserve_driver_admin_action', []), /gestor/);
      assert.equal((await as(manager, 'select * from routes')).rows.length, 0);
    });
  } finally {
    await pg.close();
  }
});
