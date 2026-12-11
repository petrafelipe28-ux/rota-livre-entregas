import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { Workbook } from 'exceljs';
import { readRouteWorkbook } from '../src/lib/cep-driver-import';
import { parseFile, previewRows, suggestMapping } from '../src/lib/imports';
import { buildDepartureGroups } from '../src/lib/delivery-departures';
import { completeDriverOperation, type DriverOperationResponse } from '../src/lib/driver-operation';
import type { Delivery, Route } from '../src/lib/types';
import type { DriverOperationData } from '../src/lib/types';

test('PostgreSQL decide, revisa e aprova a distribuição com isolamento e atomicidade', async (t) => {
  const pg = new PGlite();
  try {
    await pg.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      grant usage on schema public,auth,storage to authenticated,anon;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
      alter table storage.objects enable row level security;
    `);
    const folder = new URL('../supabase/migrations/', import.meta.url);
    for (const name of (await readdir(folder)).filter((file) => /^(?:\d{12}|\d{14})_(?!.*revisada).+\.sql$/.test(file)).sort()) {
      // This suite exercises the standalone 012 distribution baseline; the
      // next-day migration requires the separate 012/013 financial fixture.
      if (name === '20261202194056_next_day_selected_routes.sql' || name === '20261204192646_cep_driver_route_workbook.sql') continue;
      const sql = await readFile(new URL(name, folder), 'utf8');
      if (name === '20261211143617_territorial_management.sql') {
        await t.test('ensaio da gestão territorial reverte os novos objetos', async () => {
          const before=(await pg.query("select to_regprocedure('public.inspect_territorial_cep(text,date)')::oid as inspection, to_regclass('private.territorial_driver_defaults') as defaults")).rows;
          await pg.exec(sql.replace(/commit;\s*$/i,'rollback;'));
          assert.deepEqual((await pg.query("select to_regprocedure('public.inspect_territorial_cep(text,date)')::oid as inspection, to_regclass('private.territorial_driver_defaults') as defaults")).rows,before);
        });
      }
      if (name === '20261209152925_territorial_batch_integration.sql') {
        await t.test('ensaio territorial com ROLLBACK preserva as funções e não instala tabelas', async () => {
          const probe=`select to_regclass('private.territorial_batch_items')::text as marker,
            to_regprocedure('public.prepare_distribution(date,jsonb)')::oid as prepare_oid,
            to_regprocedure('public.approve_distribution(uuid,integer)')::oid as approve_oid`;
          const before=(await pg.query(probe)).rows;
          assert.match(sql,/commit;\s*$/i);
          await pg.exec(sql.replace(/commit;\s*$/i,'rollback;'));
          assert.deepEqual((await pg.query(probe)).rows,before);
        });
      }
      if (name === '202611230010_direct_departure_moves.sql') {
        await t.test('uma falha ao instalar a migration 010 desfaz funções e políticas', async () => {
          const probe = `select to_regprocedure('public.move_delivery_to_next_departure(uuid,uuid,integer,text)') as move,
            to_regprocedure('private.apply_delivery_departure_review(uuid,integer,boolean,text,boolean)') as helper,
            pg_get_functiondef('public.review_delivery_departure(uuid,integer,boolean,text)'::regprocedure) as review,
            exists(select 1 from pg_policies where schemaname='public' and tablename='events' and policyname='departure_moves_read') as policy`;
          const before = (await pg.query(probe)).rows;
          await assert.rejects(pg.exec(sql.replace(/COMMIT;\s*$/, 'select 1/0; COMMIT;')), /division by zero/);
          await pg.exec('rollback');
          assert.deepEqual((await pg.query(probe)).rows, before);
        });
      }
      await pg.exec(sql);
    }
    const manager = randomUUID(), driver = randomUUID(), other = randomUUID(), retired = randomUUID();
    for (const id of [manager, driver, other, retired])
      await pg.query('insert into auth.users(id,email) values($1,$2)', [id, `${id}@test.invalid`]);
    await pg.query("update profiles set role='manager' where id=$1", [manager]);
    await pg.query('update profiles set active=false where id=$1', [retired]);
    async function as(actor: string, sql: string, params: unknown[] = []) {
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
        return (await pg.query<Record<string, unknown>>(sql, params)).rows;
      } finally {
        await pg.exec('reset role');
      }
    }
    async function rpc(actor: string, name: string, ...params: unknown[]) {
      return (await as(actor, `select public.${name}(${params.map((_, i) => '$' + (i + 1)).join(',')}) as result`, params))[0].result as string;
    }
    const rule = (assignee: string, first: string, last: string, name = 'Centro') => ({
      driver_id: assignee, name, city: 'São Paulo', state: 'SP', district: null,
      first_cep: first, last_cep: last, valid_from: '2026-11-01', valid_until: '2026-11-30', active: true,
    });
    const data = (reference: string, patch = {}) => ({
      row: {
        delivery_reference: reference, order_number: reference, customer: 'Destino fictício',
        district: 'Centro', address: 'Rua de Teste, 10', city: 'São Paulo', state: 'SP', postal_code: '01001000',
        invoice_amount: 1250.90, order_amount: 1299, notes: 'Observação de teste',
        ...patch,
      },
      source: { fields: { 'Coluna adicional': 'Preservada', CEP: '01001-000' }, xml: '<NFe/>' },
    });
    const date = '2026-11-18';
    const prepare = async (rows: ReturnType<typeof data>[]) => rpc(manager, 'prepare_distribution', date, JSON.stringify(rows));
    const items = (batch: string) => as(manager, 'select * from public.distribution_items where batch_id=$1 order by line', [batch]);
    const decision = (item: Record<string, unknown>) => item.decision as { reason: string; driver_id?: string; rule?: { id: string }; impediments?:string[] };

    for (const cep of ['01001000','02002000','03003000','04004000']) {
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values($1,'SP','são paulo','rua de teste, 10','centro',-23.55,-46.63)`, [cep]);
    }
    const main = rule(driver, '01000000','01999999');
    const mainRule = await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(main));
    await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(rule(retired, '03000000','03999999','Leste')));

    await t.test('CEP conhecido, ausente, inválido, cidade/UF divergentes e motorista inativo', async () => {
      const rows = [
        data('valid'), data('uncatalogued', { postal_code: '02002000' }),
        data('invalid', { postal_code: '01A01-000' }), data('wrong-city', { city: 'Santos' }),
        data('wrong-state', { state: 'RJ' }), data('inactive', { postal_code: '03003000' }),
        data('unproven', { address: 'Rua sem correspondência, 150', lat: -23.5, lng: -46 }),
        data('wrong-district', { district: 'Outro bairro' }),
        data('out-of-date', { scheduled_date: '2026-12-01' }),
      ];
      const batch = await prepare(rows);
      const records = await items(batch);
      assert.deepEqual(records.map((item) => decision(item).reason), [
        'automatic', 'no_coverage', 'invalid_cep', 'unverified_address', 'unverified_address',
        'inactive_driver', 'unverified_address', 'address_conflict', 'no_coverage',
      ]);
      assert.equal(decision(records[0]).driver_id, driver);
      assert.equal(decision(records[0]).rule?.id, mainRule);
      assert.deepEqual(records[0].source, rows[0].source);
      await assert.rejects(prepare(rows.toReversed()), /já foi enviado/);
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 1), /pendências/i);
      assert.equal((await as(manager, 'select id from public.routes')).length, 0);
      assert.equal((await as(driver, 'select id from public.distribution_batches')).length, 0);
      assert.equal((await as(driver, 'select id from public.distribution_items')).length, 0);
      assert.equal((await as(driver, 'select id from public.delivery_coverages')).length, 0);
      await assert.rejects(rpc(driver, 'approve_distribution', batch, 1), /gestor/);
      await assert.rejects(rpc(driver, 'prepare_distribution', date, JSON.stringify(rows)), /gestor/);
      await assert.rejects(rpc(driver, 'save_delivery_coverage', null, null, JSON.stringify(main)), /gestor/);
    });
    await t.test('conflito novo invalida uma sugestão e exige revisão humana, mesmo com dois motoristas ativos', async () => {
      const batch = await prepare([data('conflict')]);
      assert.equal(decision((await items(batch))[0]).reason, 'automatic');
      const competing = rule(other, '01001000','01002000','Concorrente');
      const competingId = await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(competing));
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 1), /Recalcule/);
      await rpc(manager, 'recalculate_distribution', batch, 1);
      const [row] = await items(batch);
      assert.equal(decision(row).reason, 'ambiguous');
      assert.equal(decision(row).driver_id, undefined);
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 1), /Lote alterado/);
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 2), /pendências/i);
      await rpc(manager, 'save_delivery_coverage', competingId, 1, JSON.stringify({ ...competing, active: false }));
      await assert.rejects(rpc(manager, 'save_delivery_coverage', competingId, 1, JSON.stringify(competing)), /Cobertura alterada/);
    });
    await t.test('gestor corrige CEP e registra escolha, motorista anterior e aprovação', async () => {
      const batch = await prepare([data('manual')]);
      const [row] = await items(batch);
      const address = { ...data('manual').row, postal_code: '01001000' };
      const review = [batch, 1, row.id, JSON.stringify(address), false, other, 'Atribuição revista por escala de atendimento.'];
      await assert.rejects(rpc(manager, 'review_distribution_item', ...review.slice(0,-1), ''), /justificativa/);
      await assert.rejects(rpc(driver, 'review_distribution_item', ...review), /gestor/);
      await rpc(manager, 'review_distribution_item', ...review);
      const audit = (await as(manager, "select actor_id,previous_driver_id,new_driver_id,reason from public.distribution_audit where item_id=$1", [row.id]))[0];
      assert.deepEqual(audit, { actor_id: manager, previous_driver_id: driver, new_driver_id: other, reason: review.at(-1) });
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 1), /Lote alterado/);
      await rpc(manager, 'approve_distribution', batch, 2);
      await assert.rejects(rpc(manager, 'approve_distribution', batch, 3), /já foi aprovado/);
      const [route] = await as(manager, 'select * from public.routes where driver_id=$1', [other]);
      assert.equal(route.released, false);
      assert.deepEqual(await as(other, 'select delivery_reference from public.deliveries where route_id=$1', [route.id]), [{ delivery_reference: 'manual' }]);
      await assert.rejects(rpc(other, 'start_route', route.id, route.version), /autorizada|liberada/);
      await rpc(manager, 'configure_route', route.id, route.version, other, null, true);
      assert.deepEqual(await as(driver, 'select id from public.deliveries where route_id=$1', [route.id]), []);
      const [saved] = await as(other, 'select postal_code,invoice_amount::float8,order_amount::float8,notes,address_verified from public.deliveries where route_id=$1', [route.id]);
      assert.deepEqual(saved, { postal_code:'01001000', invoice_amount:1250.9, order_amount:1299, notes:'Observação de teste', address_verified:true });
      assert.deepEqual(await as(other, 'select id from public.distribution_audit where batch_id=$1', [batch]), []);
      assert.equal((await as(manager, "select actor_id from public.distribution_audit where batch_id=$1 and kind='approved'", [batch]))[0].actor_id, manager);
    });
    await t.test('novas importações apendam na rota reservada e falhas de duplicidade não criam rotas nem gravações parciais', async () => {
      const first = await prepare([data('append1')]);
      await rpc(manager, 'approve_distribution', first, 1);
      const [route] = await as(manager, 'select * from public.routes where driver_id=$1', [driver]);
      const second = await prepare([data('append2')]);
      await rpc(manager, 'approve_distribution', second, 1);
      const select = 'select delivery_reference,position from public.deliveries where route_id=$1 order by position';
      assert.deepEqual(await as(manager, select, [route.id]), [
        { delivery_reference:'append1',position:1 }, { delivery_reference:'append2',position:2 },
      ]);
      await assert.rejects(rpc(manager, 'configure_route', route.id, route.version, driver, null, true), /Rota alterada/);
      const dup = await prepare([data('new-in-duplicate'), data('append1', { order_amount: 1 })]);
      await assert.rejects(rpc(manager, 'approve_distribution', dup, 1), /duplicate key/);
      assert.equal((await as(manager, select, [route.id])).length, 2);
      assert.equal((await as(manager, 'select approved_at from public.distribution_batches where id=$1', [dup]))[0].approved_at, null);
      await rpc(manager, 'configure_route', route.id, Number(route.version) + 1, driver, null, true);
      await rpc(driver, 'start_route', route.id, Number(route.version) + 2);
      const next = await prepare([data('append3')]);
      await rpc(manager, 'approve_distribution', next, 1);
      assert.equal((await as(manager, select, [route.id])).length, 2);
      assert.equal((await as(manager, 'select id from public.routes where driver_id=$1', [driver])).length, 2);
    });
    await t.test('confirmação fundamentada corrige CEP e exige coordenadas verificadas em regras geográficas', async () => {
      await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify({
        ...rule(other, '04000000','04999999','Área conferida'),
        min_lat:-23.56,max_lat:-23.54,min_lng:-46.64,max_lng:-46.62,
      }));
      const batch = await prepare([data('geo', { postal_code:'inválido', address:'Travessa Nova, 42' })]);
      const [row] = await items(batch);
      const address = { postal_code:'04004000',address:'Travessa Nova, 42',city:'São Paulo',state:'SP',district:'Centro' };
      await rpc(manager, 'review_distribution_item', batch, 1, row.id, JSON.stringify(address), true, null, 'Endereço validado em cadastro interno.');
      assert.equal(decision((await items(batch))[0]).reason, 'unverified_area');
      await rpc(manager, 'review_distribution_item', batch, 2, row.id, JSON.stringify({ ...address, lat:-23.55,lng:-46.63 }), true, null, 'Coordenadas validadas em cadastro interno.');
      assert.equal(decision((await items(batch))[0]).driver_id, other);
      assert.equal((await items(batch))[0].source && (await items(batch))[0].id, row.id);
    });
    await t.test('importação manual mantém a linha original e protege os dados de origem', async () => {
      const route = await rpc(manager, 'create_route', 'Manual', 'Centro', date, driver, null);
      const row = data('manual-file');
      await rpc(manager, 'import_delivery_file', route, 1, JSON.stringify([row]));
      const [source] = await as(manager, 'select source from public.delivery_import_sources');
      assert.deepEqual(source.source, row.source);
      assert.deepEqual(await as(driver, 'select source from public.delivery_import_sources'), []);
      await assert.rejects(rpc(manager, 'import_delivery_file', route, 2, JSON.stringify([row])), /duplicate key/);
    });
    await t.test('lote de 520 entregas reaproveita uma rota planejada e mantém totais, região, data e posição', async () => {
      const route = await rpc(manager, 'create_route', 'Planejamento existente', 'São Paulo', '2026-11-19', driver, null);
      const file = new Workbook();
      const sheet = file.addWorksheet('Entregas');
      sheet.addRow(['Referência da entrega','Pedido','Cliente','Endereço','Bairro','Cidade','UF','CEP','Valor da NF','Valor do pedido','Data prevista']);
      for (let i = 0; i < 520; i++)
        sheet.addRow([`volume-${i}`,`volume-${i}`,'Destino fictício','Rua de Teste, 10','Centro','São Paulo','SP','01001000',1250.9,1299,'2026-11-19']);
      const source = await parseFile(new File([await file.xlsx.writeBuffer()], 'entregas.xlsx'));
      const normalized = previewRows(source, suggestMapping(Object.keys(source[0])));
      assert.ok(normalized.every((row) => !row.errors.length));
      const batch = await rpc(manager, 'prepare_distribution', date, JSON.stringify(normalized.map(({ row }, index) => ({ row, source: { fields: source[index] } }))));
      assert.equal((await items(batch)).length, 520);
      await rpc(manager, 'approve_distribution', batch, 1);
      assert.deepEqual(await as(manager, `select count(*)::int as total,sum(d.invoice_amount)::float8 as nf,
        sum(d.order_amount)::float8 as orders,min(d.position) as first,max(d.position) as last
        from public.deliveries d join public.routes r on r.id=d.route_id
        where d.coverage_region='Centro' and r.id=$1 and r.driver_id=$2 and r.planned_date='2026-11-19' and not r.released`, [route,driver]),
      [{ total: 520, nf: 650468, orders: 675480, first: 1, last: 520 }]);
      const [current] = await as(manager, 'select version from public.routes where id=$1', [route]);
      await rpc(manager, 'import_deliveries', route, current.version, JSON.stringify([data('ordinary-held-delivery').row]));
      assert.deepEqual(await as(driver, 'select count(*)::int as total from public.deliveries where route_id=$1', [route]), [{ total: 520 }]);
      assert.deepEqual(await as(other, 'select id from public.deliveries where route_id=$1', [route]), []);
    });
    await t.test('desempate compara todos os motoristas e insere a entrega na parada calculada', async () => {
      const third = randomUUID();
      await pg.query('insert into auth.users(id,email) values($1,$2)', [third, 'terceiro@test.invalid']);
      for (const driverId of [driver, other, third])
        await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(rule(driverId, '02000000','02999999','Sobreposição')));
      const day = '2026-11-20';
      const routes: { id: string; stops: string[] }[] = [];
      for (const [index, driverId] of [driver, other, third].entries()) {
        const route = await rpc(manager, 'create_route', 'Planejada', 'Centro', day, driverId, null);
        await rpc(manager, 'import_deliveries', route, 1, JSON.stringify([data(`percurso-${index}-1`).row,data(`percurso-${index}-2`).row]));
        await pg.query("update public.deliveries set address_verified=true,lat=-23.55,lng=-46.63-position/1000.0 where route_id=$1", [route]);
        const stops = await as(manager, 'select id from public.deliveries where route_id=$1 order by position', [route]);
        routes.push({ id: route, stops: stops.map((row) => row.id as string) });
      }
      async function service(name: string, ...params: unknown[]) {
        await pg.exec('set role service_role');
        try {
          return (await pg.query<{ result: unknown }>(`select public.${name}(${params.map((_, i) => '$' + (i + 1)).join(',')}) as result`, params)).rows[0].result;
        } finally {
          await pg.exec('reset role');
        }
      }
      type Plan = { fingerprint: string; routes: { id: string }[] };
      const draft = async (reference: string) => {
        const batch = await prepare([data(reference, { scheduled_date: day, postal_code: '02002000' })]);
        const [item] = await items(batch);
        return { batch, id: item.id };
      };
      const compare = (distances: number[]) => JSON.stringify(routes.map((route, index) => ({
        route_id: route.id, after_stop_id: route.stops[0], before_stop_id: route.stops[1],
        base_meters: 12000, detour_meters: distances[index],
      })));
      const getPlan = ({ batch, id }: Awaited<ReturnType<typeof draft>>, actor = manager) =>
        service('get_distribution_proximity', actor, batch, id) as Promise<Plan | null>;
      const store = ({ batch, id }: Awaited<ReturnType<typeof draft>>, plan: Plan, distances: number[]) =>
        service('store_distribution_proximity', manager, batch, id, plan.fingerprint, compare(distances));

      const missing = await draft('without-comparison');
      await pg.query('update public.deliveries set address_verified=false where id=$1', [routes[2].stops[0]]);
      assert.equal(await getPlan(missing), null);
      await pg.query('update public.deliveries set address_verified=true where id=$1', [routes[2].stops[0]]);
      await assert.rejects(getPlan(missing, driver), /gestor/);
      await assert.rejects(rpc(manager, 'get_distribution_proximity', manager, missing.batch, missing.id), /permission denied/);
      await assert.rejects(rpc(manager, 'store_distribution_proximity', manager, missing.batch, missing.id, 'fake', compare([0,0,0])), /permission denied/);

      const tie = await draft('tie-on-road');
      const tiePlan = await getPlan(tie);
      assert.ok(tiePlan);
      assert.equal(tiePlan.routes.length, 3);
      assert.equal(await store(tie, tiePlan, [200,200,400]), true);
      const [tied] = await items(tie.batch);
      assert.equal(decision(tied).driver_id, undefined);
      assert.equal((tied.decision as { proximity: { outcome: string } }).proximity.outcome, 'tie');
      await assert.rejects(rpc(manager, 'approve_distribution', tie.batch, 2), /pendências/i);

      const chosen = await draft('chosen-on-road');
      const plan = await getPlan(chosen);
      assert.ok(plan);
      assert.equal(await store(chosen, plan, [1200,500,100]), true);
      assert.equal(decision((await items(chosen.batch))[0]).driver_id, third);
      await rpc(manager, 'reorder_deliveries', routes[0].id, 2, routes[0].stops.toReversed());
      await assert.rejects(rpc(manager, 'approve_distribution', chosen.batch, 2), /Recalcule/);
      await rpc(manager, 'recalculate_distribution', chosen.batch, 2);
      const refreshed = await getPlan(chosen);
      assert.ok(refreshed);
      assert.notEqual(refreshed.fingerprint, plan.fingerprint);
      assert.equal(await store(chosen, plan, [1200,500,100]), false);
      routes[0].stops.reverse();
      assert.equal(await store(chosen, refreshed, [1200,500,100]), true);
      await rpc(manager, 'approve_distribution', chosen.batch, 4);
      assert.deepEqual(await as(manager, 'select delivery_reference from public.deliveries where route_id=$1 order by position', [routes[2].id]), [
        { delivery_reference: 'percurso-2-1' }, { delivery_reference: 'chosen-on-road' }, { delivery_reference: 'percurso-2-2' },
      ]);
      assert.equal((await as(manager, 'select released from public.routes where id=$1', [routes[2].id]))[0].released, false);
      assert.deepEqual(await as(third, 'select delivery_reference from public.deliveries where route_id=$1', [routes[2].id]), [
        { delivery_reference: 'chosen-on-road' },
      ]);
      assert.equal((await as(manager, "select count(*)::int as total from public.distribution_audit where batch_id=$1 and kind='route_proximity'", [chosen.batch]))[0].total, 2);
    });
    await t.test('solicitações agrupam rotas em uma saída, preservam entregas e exigem liberação', async () => {
      const courier = randomUUID();
      await pg.query('insert into auth.users(id,email) values($1,$2)', [courier, 'saidas@test.invalid']);
      const day = '2026-11-26';
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('05005000','SP','são paulo','rua de teste, 10','centro',-23.55,-46.63)`);
      await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(rule(courier, '05000000','05999999')));
      const routeA = await rpc(manager, 'create_route', 'Rua A', 'Área A', day, courier, null);
      const approved = await prepare(['move-a', 'reject-a', 'third-a', 'move-b', 'later-b']
        .map((reference) => data(reference, { postal_code: '05005000', scheduled_date: day })));
      await rpc(manager, 'approve_distribution', approved, 1);
      const routeB = await rpc(manager, 'create_route', 'Rua B', 'Área B', day, courier, null);
      for (const ref of ['move-b', 'later-b']) {
        const [first] = await as(manager, 'select id,version from public.routes where id=$1', [routeA]);
        const [second] = await as(manager, 'select id,version from public.routes where id=$1', [routeB]);
        const [entry] = await as(manager, 'select id from public.deliveries where delivery_reference=$1', [ref]);
        await rpc(manager, 'move_planned_delivery', entry.id, first.id, first.version, second.id, second.version);
      }
      const visible = `select d.id,d.route_id,d.position,d.delivery_reference,r.version,r.released
        from public.deliveries d join public.routes r on r.id=d.route_id order by delivery_reference`;
      const initial = await as(courier, visible);
      assert.equal(initial.length, 5);
      assert.ok(initial.every((delivery) => delivery.released === false));
      assert.equal(new Set(initial.map((delivery) => delivery.route_id)).size, 2);
      const stop = (ref: string) => initial.find((entry) => entry.delivery_reference === ref)!.id;
      const version = (ref: string) => Number(initial.find((entry) => entry.delivery_reference === ref)!.version);
      await assert.rejects(rpc(other, 'request_delivery_departure', stop('move-a'), version('move-a'), 2, 'Conferência da carga'), /autorizada/);
      await assert.rejects(rpc(courier, 'request_delivery_departure', stop('move-a'), version('move-a') - 1, 2, 'Conferência da carga'), /Rota alterada/);
      await assert.rejects(rpc(courier, 'request_delivery_departure', stop('move-a'), version('move-a'), 3, 'Conferência da carga'), /saída futura/);
      const approvedA = await rpc(courier, 'request_delivery_departure', stop('move-a'), version('move-a'), 2, 'Conferência da carga');
      const approvedB = await rpc(courier, 'request_delivery_departure', stop('move-b'), version('move-b'), 2, 'Entrega na segunda viagem');
      const rejected = await rpc(courier, 'request_delivery_departure', stop('reject-a'), version('reject-a'), 2, 'Cliente pediu outro horário');
      const third = await rpc(manager, 'request_delivery_departure', stop('third-a'), version('third-a'), 3, 'Agendado com o cliente');
      await assert.rejects(rpc(courier, 'request_delivery_departure', stop('move-a'), version('move-a'), 2, 'Segunda tentativa'), /já existe/i);
      await assert.rejects(rpc(courier, 'review_delivery_departure', approvedA, 1, true, ''), /gestor/);
      await assert.rejects(rpc(manager, 'review_delivery_departure', rejected, 1, false, ''), /rejeição/);
      assert.deepEqual(await as(courier, visible), initial);
      assert.deepEqual(await as(other, 'select id from public.delivery_departure_requests'), []);
      await assert.rejects(as(courier, "update public.delivery_departure_requests set status='rejected' where id=$1", [approvedA]), /permission denied/);

      await rpc(manager, 'review_delivery_departure', approvedA, 1, true, '');
      await assert.rejects(rpc(manager, 'review_delivery_departure', approvedA, 1, true, ''), /Solicitação alterada/);
      await rpc(manager, 'review_delivery_departure', approvedB, 1, true, '');
      await rpc(manager, 'review_delivery_departure', rejected, 1, false, 'Manter na primeira saída');
      await rpc(manager, 'review_delivery_departure', third, 1, true, 'Agendamento aceito');
      const waves = await as(courier, 'select id,number,version,released_at from public.delivery_departures order by number');
      assert.deepEqual(waves.map((wave) => [wave.number, wave.released_at]), [[2, null], [3, null]]);
      assert.deepEqual(await as(other, 'select id from public.delivery_departures'), []);
      const assigned = await as(courier, `select d.id,d.delivery_reference,d.status,d.position,d.notes,
        d.invoice_amount::float8 as nf,d.order_amount::float8 as pedido,r.id as route,r.origin_route_id,r.version,
        r.region,r.released,r.origin_number,w.number as wave from public.deliveries d join public.routes r on r.id=d.route_id
        left join public.delivery_departures w on w.id=r.departure_id order by delivery_reference`);
      assert.equal(assigned.length, 5);
      assert.equal(new Set(assigned.map((row) => row.id)).size, 5);
      assert.deepEqual(assigned.map((row) => [row.delivery_reference,row.wave,row.origin_route_id,row.region,row.status]), [
        ['later-b',null,null,'Área B','pending'], ['move-a',2,routeA,'Área A','pending'], ['move-b',2,routeB,'Área B','pending'],
        ['reject-a',null,null,'Área A','pending'], ['third-a',3,routeA,'Área A','pending'],
      ]);
      const moved = assigned.find((row) => row.delivery_reference === 'move-a')!;
      assert.equal(moved.origin_number, (await as(manager, 'select origin_number from public.routes where id=$1', [routeA]))[0].origin_number);
      assert.deepEqual([moved.id, moved.nf, moved.pedido, moved.notes, moved.released], [
        stop('move-a'),1250.9,1299,'Observação de teste',false,
      ]);
      await assert.rejects(rpc(other, 'start_route', moved.route, moved.version), /autorizada/);
      await assert.rejects(rpc(courier, 'start_route', moved.route, moved.version), /autorizada|liberada/);
      await assert.rejects(rpc(manager, 'configure_route', moved.route, moved.version, courier, null, true), /Libere a saída inteira/);
      await assert.rejects(rpc(manager, 'import_deliveries', moved.route, moved.version, JSON.stringify([data('blocked-wave').row])), /saída inicial/);
      await assert.rejects(rpc(courier, 'release_delivery_departure', waves[0].id, waves[0].version), /gestor/);
      await assert.rejects(rpc(manager, 'release_delivery_departure', waves[0].id, 1), /Saída alterada/);
      const later = assigned.find((row) => row.delivery_reference === 'later-b')!;
      const remaining = assigned.find((row) => row.delivery_reference === 'reject-a')!;
      await assert.rejects(rpc(manager, 'move_planned_delivery', later.id, later.route, later.version, moved.route, moved.version), /solicitação/);
      const tooLate = await rpc(courier, 'request_delivery_departure', later.id, later.version, 2, 'Avaliar após conferência');
      await rpc(manager, 'configure_route', remaining.route, remaining.version, courier, null, true);
      const releasedVersion = Number(await rpc(manager, 'configure_route', later.route, later.version, courier, null, true));
      await assert.rejects(rpc(courier, 'request_delivery_departure', later.id, releasedVersion, 2, 'Rota planejada já liberada'), /rotas planejadas/);
      await assert.rejects(rpc(manager, 'review_delivery_departure', tooLate, 1, true, ''), /rota foi alterada/);
      const incoming = await prepare([data('new-first-wave', { postal_code:'05005000',scheduled_date:day })]);
      await rpc(manager, 'approve_distribution', incoming, 1);
      assert.deepEqual(await as(courier, `select r.departure_id from public.routes r join public.deliveries d on d.route_id=r.id
        where d.delivery_reference='new-first-wave'`), [{ departure_id: null }]);

      await rpc(courier, 'start_route', later.route, releasedVersion);
      await assert.rejects(rpc(courier, 'request_delivery_departure', later.id, releasedVersion + 1, 2, 'Após início'), /rotas planejadas/);
      await rpc(courier, 'set_delivery_status', later.id, releasedVersion + 1, 'delivered', '', null);
      await assert.rejects(rpc(courier, 'request_delivery_departure', later.id, releasedVersion + 2, 2, 'Após encerramento'), /rotas planejadas/);
      await rpc(manager, 'review_delivery_departure', tooLate, 1, false, 'Rota já iniciada');
      const moveAgain = assigned.find((row) => row.delivery_reference === 'move-b')!;
      const postpone = await rpc(manager, 'request_delivery_departure', moveAgain.id, moveAgain.version, 3, 'Reorganização antes da liberação');
      await rpc(manager, 'review_delivery_departure', postpone, 1, true, '');
      await assert.rejects(rpc(manager, 'release_delivery_departure', waves[0].id, waves[0].version), /Saída alterada/);
      await rpc(manager, 'release_delivery_departure', waves[0].id, Number(waves[0].version) + 1);
      assert.equal((await as(courier, 'select count(*)::int as total from public.routes where departure_id=$1 and released', [waves[0].id]))[0].total, 2);
      await rpc(courier, 'start_route', moved.route, Number(moved.version) + 1);
      assert.equal((await as(courier, 'select status from public.deliveries where id=$1', [moved.id]))[0].status, 'pending');
      assert.deepEqual(await as(other, 'select id from public.deliveries where id=$1', [moved.id]), []);
      const [history] = await as(manager, 'select status,reason,review_note,requested_by,reviewed_by from public.delivery_departure_requests where id=$1', [rejected]);
      assert.deepEqual(history, { status:'rejected',reason:'Cliente pediu outro horário',review_note:'Manter na primeira saída',requested_by:courier,reviewed_by:manager });
    });
    await t.test('remanejamento direto aplica autorização, versão e histórico no banco', async () => {
      const courier = randomUUID();
      const day = '2026-11-27';
      await pg.query('insert into auth.users(id,email) values($1,$2)', [courier, 'mudanca-direta@test.invalid']);
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('07005000','SP','são paulo','rua de teste, 10','centro',-23.55,-46.63)`);
      await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(rule(courier, '07000000','07999999')));
      const batch = await prepare([data('direct-move', { postal_code: '07005000', scheduled_date: day })]);
      await rpc(manager, 'approve_distribution', batch, 1);
      const read = async (actor = courier) => (await as(actor, `select d.id,d.route_id,d.postal_code,d.order_number,
        d.invoice_number,d.invoice_amount,d.order_amount,r.version,r.driver_id,r.origin_route_id,w.number,w.id as wave,w.version as wave_version
        from public.deliveries d join public.routes r on r.id=d.route_id
        left join public.delivery_departures w on w.id=r.departure_id where d.delivery_reference='direct-move'`))[0];
      const held = await read();
      await rpc(manager, 'configure_route', held.route_id, held.version, courier, null, true);
      const first = await read();
      const move = (actor: string, row: typeof first, reason: string | null = '') => rpc(actor, 'move_delivery_to_next_departure',
        row.id, row.route_id, row.version, reason);
      await assert.rejects(move(other, first), /autorizada/);
      await assert.rejects(move(courier, { ...first, version: Number(first.version) - 1 }), /Rota alterada/);
      const direct = await move(manager, first);
      const second = await read();
      assert.equal(second.number, 2);
      await assert.rejects(move(manager, first), /Rota alterada/);
      await move(courier, second, null);
      const third = await read();
      assert.equal(third.number, 3);
      assert.equal(third.origin_route_id, first.route_id);
      for (const key of ['id','driver_id','postal_code','order_number','invoice_number','invoice_amount','order_amount'])
        assert.equal(third[key], first[key]);
      assert.equal(await read(other), undefined);
      assert.deepEqual((await as(manager, 'select status,reason from public.delivery_departure_requests where id=$1', [direct]))[0],
        { status: 'approved', reason: '' });
      const history = await as(courier, "select actor_id,data,created_at from public.events where delivery_id=$1 and kind='departure_moved' order by created_at", [first.id]);
      assert.deepEqual(history.map((row) => row.actor_id), [manager, courier]);
      assert.deepEqual(history.map((row) => {
        const event = row.data as Record<string, unknown>;
        return [event.source_number, event.destination_number, event.reason];
      }), [[1, 2, ''], [2, 3, '']]);
      assert.ok(history.every((row) => row.created_at));
      await rpc(manager, 'release_delivery_departure', third.wave, third.wave_version);
      const released = await read();
      await assert.rejects(move(courier, released, 'x'.repeat(1001)), /1000 caracteres/);
      await move(courier, released, 'OK');
      const fourth = await read();
      assert.equal(fourth.number, 4);
      const [withReason] = await as(courier, "select data->>'reason' as reason from public.events where delivery_id=$1 and kind='departure_moved' and data->>'destination_number'='4'", [first.id]);
      assert.equal(withReason.reason, 'OK');
      await rpc(manager, 'release_delivery_departure', fourth.wave, fourth.wave_version);
      const ready = await read();
      await rpc(courier, 'start_route', ready.route_id, ready.version);
      const started = await read();
      await assert.rejects(move(courier, started), /rotas planejadas/);
      await rpc(courier, 'set_delivery_status', started.id, started.version, 'delivered', '', null);
      await assert.rejects(move(manager, await read()), /rotas planejadas/);
    });
    await t.test('limite de NF fecha a primeira saída e preserva importação, distribuição e auditoria', async () => {
      const courier = randomUUID();
      const day = '2026-11-29';
      await pg.query('insert into auth.users(id,email) values($1,$2)', [courier, 'limite-saida@test.invalid']);
      await rpc(manager, 'set_driver_cargo_limit', courier, 0, 10000);
      const route = await rpc(manager, 'create_route', 'Limite', 'Centro', day, courier, null);
      const summary = async (actor = courier, selected = day) => await rpc(actor, 'get_departure_financial_summaries', courier, selected) as unknown as {
        number: number; invoice_cents: string; limit_cents: string | null; delivery_count: number; redirected_count: number;
      }[];
      const totals = async () => (await summary()).map(({ number, invoice_cents, delivery_count }) => [number, invoice_cents, delivery_count]);
      const rows = ['limite-1', 'limite-2', 'limite-3'].map((key, index) => data(key, {
        invoice_amount: [60, 50, 20][index], scheduled_date: day,
      }));
      await rpc(manager, 'import_delivery_file', route, 1, JSON.stringify(rows.slice(0, 1)));
      assert.deepEqual(await totals(), [[1, '6000', 1]]);
      await rpc(manager, 'import_delivery_file', route, 2, JSON.stringify(rows.slice(1)));
      assert.deepEqual(await totals(), [[1, '8000', 2], [2, '5000', 1]]);
      const [moved] = await as(manager, `select d.id,r.origin_route_id,w.number,d.invoice_amount,d.position
        from public.deliveries d join public.routes r on r.id=d.route_id
        join public.delivery_departures w on w.id=r.departure_id where d.delivery_reference='limite-2'`);
      assert.equal(moved.origin_route_id, route);
      assert.equal(moved.number, 2);
      assert.equal(moved.position, 1);
      assert.equal((await as(manager, "select count(*)::int as count from public.events where delivery_id=$1 and kind='departure_limit_redirected'", [moved.id]))[0].count, 1);
      assert.equal((await as(manager, 'select count(*)::int as count from public.delivery_import_sources where delivery_id=$1', [moved.id]))[0].count, 1);

      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('08005000','SP','são paulo','rua de teste, 10','centro',-23.55,-46.63)`);
      await rpc(manager, 'save_delivery_coverage', null, null, JSON.stringify(rule(courier, '08000000','08999999')));
      const batch = await prepare([data('limite-automatico', { postal_code: '08005000', scheduled_date: day, invoice_amount: 60 })]);
      await rpc(manager, 'approve_distribution', batch, 1);
      assert.deepEqual(await totals(), [[1, '8000', 2], [2, '5000', 1], [3, '6000', 1]]);
      assert.equal((await as(manager, "select count(*)::int as count from public.distribution_items i join public.deliveries d on d.id=i.delivery_id where d.delivery_reference='limite-automatico' and d.address_verified"))[0].count, 1);
      const [wave] = await as(manager, 'select id,version from public.delivery_departures where driver_id=$1 and number=2', [courier]);
      await rpc(manager, 'release_delivery_departure', wave.id, wave.version);
      const [revision] = await as(manager, 'select version from public.routes where id=$1', [route]);
      await rpc(manager, 'import_delivery_file', route, revision.version, JSON.stringify([data('limite-pula-liberada', { invoice_amount: 30 })]));
      assert.deepEqual(await totals(), [[1, '8000', 2], [2, '5000', 1], [3, '9000', 2]]);
      assert.deepEqual(await summary(manager), await summary());
      await assert.rejects(rpc(other, 'get_departure_financial_summaries', courier, day), /responsável/);
      const [after] = await as(manager, 'select version from public.routes where id=$1', [route]);
      await assert.rejects(rpc(manager, 'import_delivery_file', route, after.version, JSON.stringify([data('limite-sem-destino')])), /excede o limite/);

      const nextDay = '2026-11-30';
      const nextRoute = await rpc(manager, 'create_route', 'Limite exato', 'Centro', nextDay, courier, null);
      await rpc(manager, 'import_deliveries', nextRoute, 1, JSON.stringify([
        data('limite-exato', { invoice_amount: 100, nfe_key: '8'.repeat(44) }).row,
        data('limite-nota-repetida', { invoice_amount: 100, nfe_key: '8'.repeat(44) }).row,
        data('limite-depois', { invoice_amount: 1 }).row,
      ]));
      assert.deepEqual((await summary(courier, nextDay)).map(({ invoice_cents, delivery_count }) => [invoice_cents, delivery_count]),
        [['10000', 2], ['100', 1]]);
      const moves = await as(manager, `select d.id,r.id as source,r.version from public.deliveries d
        join public.routes r on r.id=d.route_id where d.delivery_reference='limite-exato'`);
      await assert.rejects(rpc(courier, 'move_delivery_to_next_departure', moves[0].id, moves[0].source, moves[0].version, ''),
        /autorizada/);
      await assert.rejects(rpc(manager, 'move_delivery_to_next_departure', moves[0].id, moves[0].source, moves[0].version, ''),
        /saldo financeiro/);
      const [allowedMove] = await as(manager, `select d.id,r.id as source,r.version from public.deliveries d
        join public.routes r on r.id=d.route_id where d.delivery_reference='limite-depois'`);
      await rpc(courier, 'move_delivery_to_next_departure', allowedMove.id, allowedMove.source, allowedMove.version, '');
      assert.deepEqual((await summary(courier, nextDay)).map(({ invoice_cents, delivery_count }) => [invoice_cents, delivery_count]),
        [['10000', 2], ['0', 0], ['100', 1]]);
      await rpc(manager, 'set_driver_cargo_limit', courier, 1, 5000);
      assert.deepEqual((await summary(courier, nextDay)).map(({ invoice_cents, limit_cents, delivery_count }) => [invoice_cents, limit_cents, delivery_count]),
        [['10000', '5000', 2], ['0', '5000', 0], ['100', '5000', 1]]);
      await rpc(manager, 'set_driver_cargo_limit', courier, 2, null);
      assert.ok((await summary(courier, nextDay)).every(({ limit_cents }) => limit_cents === null));
    });
    await t.test('salva todos os pedidos de várias rotas, rejeita conflito e mantém posições bloqueadas', async () => {
      const courier = randomUUID();
      await pg.query('insert into auth.users(id,email) values($1,$2)', [courier, 'sequencia@test.invalid']);
      const day = '2026-11-28';
      const first = await rpc(manager, 'create_route', 'Norte', 'Norte', day, courier, null);
      const second = await rpc(manager, 'create_route', 'Sul', 'Sul', day, courier, null);
      for (const [letter, route] of [['a',first],['b',second]]) {
        const bulk = Array.from({ length: 15 }, (_, index) => data(`ordem-${letter}-${index}`).row);
        await rpc(manager, 'import_deliveries', route, 1, JSON.stringify(bulk));
        await rpc(manager, 'configure_route', route, 2, courier, null, true);
      }
      const read = async () => as(courier, `select d.id,r.id as route,r.version,d.position
        from public.deliveries d join public.routes r on r.id=d.route_id where r.planned_date=$1
        order by r.origin_number,d.position`, [day]);
      const versions = (rows: Awaited<ReturnType<typeof read>>) => JSON.stringify(Object.fromEntries(rows.map((row) => [row.route, row.version])));
      const initial = await read();
      assert.equal(initial.length, 30);
      const firstIds = initial.slice(0,15).map((row) => row.id as string);
      const secondIds = initial.slice(15).map((row) => row.id as string);
      const order = secondIds.toReversed().flatMap((id,index) => [id,firstIds[index]]);
      let version = versions(initial);
      const save = (ids: string[], actor = courier, wave: string | null = null) => rpc(actor, 'save_departure_order', day, wave, version, ids);
      await assert.rejects(save(order.slice(0,24)), /sequência completa/);
      await assert.rejects(save([order[1],...order.slice(1)]), /repetidas/);
      await assert.rejects(save(order, other), /não autorizada/);
      await assert.rejects(save(order, manager), /exclusiva do motorista/);
      await assert.rejects(save(order, courier, randomUUID()), /não autorizada/);
      await save(order);
      await assert.rejects(save(order), /saída foi alterada/i);
      assert.deepEqual(await as(other, 'select * from public.get_departure_orders()'), []);
      assert.deepEqual(await as(courier, 'select planned_date::text,departure_id,delivery_ids from public.get_departure_orders()'), [
        { planned_date: day, departure_id: null, delivery_ids: order },
      ]);
      let current = await read();
      assert.deepEqual(current.filter((row) => row.route===second).map((row) => row.id), secondIds.toReversed());
      assert.equal((await as(courier, "select count(*)::int as total from public.events where kind='departure_sequence_saved'"))[0].total, 2);
      await rpc(courier, 'reorder_deliveries', second,current.find((row) => row.route===second)!.version,secondIds);
      const expected = secondIds.flatMap((id,index) => [id,firstIds[index]]);
      const [projected] = (await pg.query<{ ids: string[] }>(`select private.effective_departure_order($1,$2,null,$3::uuid[]) as ids`,
        [courier,day,order])).rows;
      assert.deepEqual(projected.ids,expected);
      const [managerView] = await as(manager, 'select public.get_driver_operation($1) as operation', [courier]);
      const operationRoutes = await as(manager, 'select r.*, r.planned_date::text as planned_date from public.routes r where r.driver_id=$1', [courier]);
      const operationDeliveries = await as(manager, 'select d.* from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=$1', [courier]);
      const view = completeDriverOperation(managerView.operation as DriverOperationResponse, courier,
        operationRoutes as unknown as Route[], operationDeliveries as unknown as Delivery[]);
      const [group] = buildDepartureGroups(view.routes, view.deliveries, view.departures, courier, view.orders, new Set(view.visible_delivery_ids));
      assert.deepEqual(group.entries.map(({ delivery }) => delivery.id), expected);
      assert.equal(group.sequenceSource, 'manual');
      assert.equal(view.limit_cents, null);
      current = await read();
      await rpc(courier, 'start_route', first,current.find((row) => row.route===first)!.version);
      version = versions(await read());
      await assert.rejects(save([expected[1], expected[0], ...expected.slice(2)]), /mantêm a posição/);
      assert.deepEqual((await as(courier, 'select delivery_ids from public.get_departure_orders()'))[0].delivery_ids, order);
    });
    await t.test('somente o gestor cadastra e consulta um limite individual, com concorrência e desligamento da regra', async () => {
      const read = async (actor: string, target = driver) =>
        (await as(actor, 'select public.get_driver_operation($1) as operation', [target]))[0].operation as DriverOperationData;
      const save = (actor: string, version: number, cents: number | null) => rpc(actor, 'set_driver_cargo_limit', driver, version, cents);
      assert.equal((await read(manager)).limit_version, 0);
      await assert.rejects(read(driver), /exclusiva do gestor/);
      await assert.rejects(read(other), /exclusiva do gestor/);
      await assert.rejects(read(retired), /exclusiva do gestor/);
      await assert.rejects(save(driver, 0, 125000), /exclusiva do gestor/);
      await assert.rejects(save(manager, 0, -1), /confira o limite/i);
      await assert.rejects(as(driver, 'select limit_cents from private.driver_cargo_limits'), /permission denied/);
      await save(manager, 0, 125000);
      assert.equal((await read(manager)).limit_cents, 125000);
      assert.equal((await read(manager, other)).limit_cents, null);
      await assert.rejects(save(manager, 0, null), /limite foi alterado/);
      await save(manager, 1, null);
      assert.equal((await read(manager)).limit_cents, null);
      assert.equal((await read(manager)).limit_version, 2);
      assert.equal((await pg.query<{ allowed: boolean }>(
        "select has_function_privilege('anon','public.get_driver_operation(uuid)','execute') as allowed",
      )).rows[0].allowed, false);
    });
    await t.test('planejamento CEP conserva endereços conferidos e bloqueia divergência da cobertura', async()=>{
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('08008000','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`);
      await rpc(manager,'save_delivery_coverage',null,null,JSON.stringify({...rule(driver,'08008000','08008000','Teste CEP'),city:'Guarulhos'}));
      const plan=randomUUID();
      await rpc(manager,'begin_cep_driver_plan',plan,'plan.xlsx','f'.repeat(64),'Dados',1);
      await rpc(manager,'append_cep_driver_chunk',plan,0,JSON.stringify([{cep:'08008000',driver_id:other}]));
      await rpc(manager,'activate_cep_driver_plan',plan);
      const pending=await prepare([data('cep-plan-conflict',{postal_code:'08008000',city:'Guarulhos'})]);
      assert.equal(decision((await items(pending))[0]).reason,'cep_driver_review');
      await assert.rejects(rpc(manager,'approve_distribution',pending,1),/pendências/i);
      const unknown=await prepare([data('cep-plan-unverified',{postal_code:'08008000',city:'Guarulhos',address:'Sem endereço conferido'})]);
      assert.equal(decision((await items(unknown))[0]).reason,'unverified_address');
      const overlap=await rpc(manager,'save_delivery_coverage',null,null,JSON.stringify({...rule(other,'08008000','08008000','Cobertura sobreposta'),city:'Guarulhos'}));
      const ambiguous=await prepare([data('cep-plan-ambiguous',{postal_code:'08008000',city:'Guarulhos'})]);
      assert.equal(decision((await items(ambiguous))[0]).reason,'cep_driver_review');
      await rpc(manager,'save_delivery_coverage',overlap,1,JSON.stringify({...rule(other,'08008000','08008000','Cobertura sobreposta'),city:'Guarulhos',active:false}));
      await rpc(manager,'update_cep_driver_plan_row',plan,1,'08008000',other,'08008000',driver);
      await rpc(manager,'recalculate_distribution',pending,1);
      const [ready]=await items(pending);
      assert.equal(decision(ready).reason,'automatic');
      assert.equal(decision(ready).driver_id,driver);
      assert.equal((ready.decision as {cep_driver_plan_id:string}).cep_driver_plan_id,plan);
      await rpc(manager,'approve_distribution',pending,2);
      const [approved]=await as(manager,`select d.id,d.postal_code,d.lat,d.lng,d.address_verified,r.driver_id
        from public.distribution_items i join public.deliveries d on d.id=i.delivery_id
        join public.routes r on r.id=d.route_id where i.batch_id=$1`,[pending]);
      assert.equal(approved.driver_id,driver);
      assert.equal(approved.postal_code,'08008000');
      assert.equal(approved.address_verified,true);
      assert.equal(approved.lat,-23.46);assert.equal(approved.lng,-46.53);
      await rpc(manager,'update_cep_driver_plan_row',plan,1,'08008000',driver,'08008000',other);
      const [unchanged]=await as(manager,'select r.driver_id from public.deliveries d join public.routes r on r.id=d.route_id where d.id=$1',[approved.id]);
      assert.equal(unchanged.driver_id,driver);
      await pg.exec(await readFile(new URL('../supabase/proposals/cep_driver_disable_distribution.sql',import.meta.url),'utf8'));
      await rpc(manager,'recalculate_distribution',ambiguous,1);
      assert.equal(decision((await items(ambiguous))[0]).reason,'automatic');
      const retained=await as(manager,'select * from public.read_cep_driver_plan($1,0)',[plan]);
      assert.equal(retained.length,1);
    });
    await t.test('base territorial com dois motoristas abastece o importador real', async()=>{
      // Install the real workbook importer in this disposable PGlite database,
      // never against production. The earlier baseline tests run without it.
      await pg.exec(await readFile(new URL('../supabase/migrations/20261204192646_cep_driver_route_workbook.sql',import.meta.url),'utf8'));
      // Fresh, manually provisioned test profiles keep this scenario independent
      // of deliveries created by earlier subtests in the same database.
      const driver=randomUUID(),other=randomUUID();
      for(const id of [driver,other]) await pg.query('insert into auth.users(id,email) values($1,$2)',[id,`${id}@test.invalid`]);
      await pg.query("update public.profiles set name=case when id=$1 then 'Motorista A' else 'Motorista B' end where id in ($1,$2)",[driver,other]);
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('09009000','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`);
      const plan=randomUUID();
      await rpc(manager,'begin_cep_driver_plan',plan,'territorial.xlsx','a'.repeat(64),'ROTA',1);
      const metadata={routes:['1'],routeDrivers:{'1':['Motorista A','Motorista B']},driverNames:['Motorista A','Motorista B'],lines:[2],risk:false,errors:[]};
      assert.equal(Number(await rpc(manager,'append_cep_driver_chunk',plan,0,JSON.stringify([{cep:'09009000',driver_id:null,route_metadata:metadata}]))),1);
      await rpc(manager,'set_territorial_driver_day',driver,date,0,true,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,date,0,true,100,1000);
      await rpc(manager,'activate_territorial_base',plan);
      const inspect=async (day:string)=>await rpc(manager,'inspect_territorial_cep','09009000',day) as unknown as {candidates:Array<{profile_id:string;priority:number;available:boolean|null;max_volumes:number|null;settings_source:string|null}>};
      const candidate=(result:Awaited<ReturnType<typeof inspect>>)=>result.candidates.find(item=>item.profile_id===driver)!;
      const third=randomUUID();
      await pg.query('insert into auth.users(id,email) values($1,$2)',[third,`${third}@test.invalid`]);
      await pg.query("update public.profiles set name='Motorista C' where id=$1",[third]);
      await assert.rejects(rpc(driver,'manage_territorial_route_driver',plan,'1','Motorista C',third,null,3),/gestor/i);
      await assert.rejects(rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',driver,null,3),/não corresponde/i);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',third,null,3);
      assert.equal((await inspect(date)).candidates.length,3);
      await assert.rejects(rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',third,3,2),/prioridade/i);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',third,3,4);
      assert.equal((await inspect(date)).candidates.find(item=>item.profile_id===third)?.priority,4);
      await assert.rejects(rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',third,3,null),/alterado/i);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista B',other,2,null);
      await rpc(manager,'refresh_single_driver_territorial_plan',plan);
      assert.equal((await inspect(date)).candidates.some(item=>item.profile_id===other),false);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista B',other,null,2);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista C',third,4,null);
      assert.equal((await inspect(date)).candidates.length,2);
      // A rota vazia permanece vazia mesmo ao retomar a mesma importação.
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista A',driver,1,null);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista B',other,2,null);
      await rpc(manager,'refresh_single_driver_territorial_plan',plan);
      await rpc(manager,'activate_territorial_base',plan);
      assert.equal((await inspect(date)).candidates.length,0);
      assert.equal(Number(await rpc(manager,'append_cep_driver_chunk',plan,0,JSON.stringify([{cep:'09009000',driver_id:null,route_metadata:metadata}]))),1);
      await rpc(manager,'refresh_single_driver_territorial_plan',plan);
      assert.equal((await inspect(date)).candidates.length,0);
      const emptyBatch=await prepare([data('territorial-empty',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10})]);
      assert.deepEqual(decision((await items(emptyBatch))[0]).impediments,['no_responsible']);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista A',driver,null,1);
      await rpc(manager,'manage_territorial_route_driver',plan,'1','Motorista B',other,null,2);
      await rpc(manager,'bind_territorial_driver_name','Nome alternativo',third,null);
      await pg.query('update public.profiles set active=false where id=$1',[third]);
      await assert.rejects(rpc(driver,'rebind_inactive_territorial_driver_name','Nome alternativo',driver),/gestor/i);
      await rpc(manager,'rebind_inactive_territorial_driver_name','Nome alternativo',driver);
      await assert.rejects(rpc(manager,'rebind_inactive_territorial_driver_name','Nome alternativo',other),/alterado/i);
      const rebound=await as(manager,'select profile_id from public.resolve_territorial_driver_names($1::text[])',[['Nome alternativo']]);
      assert.equal(rebound[0].profile_id,driver);
      assert.equal(candidate(await inspect('2026-12-10')).available,null);
      await assert.rejects(rpc(driver,'set_territorial_driver_defaults',driver,0,true,3,30),/gestor/i);
      assert.equal(Number(await rpc(manager,'set_territorial_driver_defaults',driver,0,true,3,30)),1);
      await assert.rejects(rpc(manager,'set_territorial_driver_defaults',driver,0,true,3,30),/alterada/i);
      assert.equal(candidate(await inspect('2026-12-10')).available,true);
      assert.equal(candidate(await inspect('2026-12-10')).max_volumes,3);
      await rpc(manager,'set_territorial_driver_day',driver,'2026-12-10',0,false,2,20);
      assert.equal(candidate(await inspect('2026-12-10')).available,false);
      assert.equal(candidate(await inspect('2026-12-10')).settings_source,'day');
      const defaultBatch=await rpc(manager,'prepare_distribution','2026-12-11',JSON.stringify([
        data('territorial-default',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.equal(decision((await items(defaultBatch))[0]).driver_id,driver);
      await rpc(manager,'set_territorial_driver_defaults',driver,1,false,null,null);
      await assert.rejects(rpc(manager,'approve_distribution',defaultBatch,1),/mudou|recalcule/i);
      const overview=await rpc(manager,'territorial_plan_overview',plan) as unknown as {active:boolean;total:number;routes:Array<{route:string;count:number}>};
      assert.equal(overview.active,true);assert.equal(overview.total,1);assert.deepEqual(overview.routes,[{route:'1',count:1}]);
      const found=await as(manager,'select cep from public.search_territorial_ceps($1,0,$2,$3,$4,$5)',[plan,'9009','1',driver,'normal']);
      assert.equal(found.length,1);
      await assert.rejects(as(driver,'select * from public.search_territorial_ceps($1,0,$2,$3,$4,$5)',[plan,'','',null,'']),/gestor/i);
      const batch=await prepare([data('territorial-multi',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10})]);
      const outcome=decision((await items(batch))[0]);
      assert.ok([driver,other].some(id=>id===outcome.driver_id),`A base territorial não foi considerada: ${JSON.stringify(outcome)}`);
      const origins=await as(manager,'select automatic,route_number from public.list_territorial_batch_origins($1)',[batch]);
      assert.deepEqual(origins,[{automatic:true,route_number:'1'}]);
      await assert.rejects(as(driver,'select * from public.list_territorial_batch_origins($1)',[batch]),/gestor/i);
      await rpc(manager,'approve_distribution',batch,1);
      const [saved]=await as(manager,`select r.driver_id from public.distribution_items i join public.deliveries d on d.id=i.delivery_id join public.routes r on r.id=d.route_id where i.batch_id=$1`,[batch]);
      assert.equal(saved.driver_id,outcome.driver_id);

      const rows=Array.from({length:4},(_,index)=>data(`territorial-balance-${index}`,{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}));
      const balanced=await prepare(rows);
      const allocated=(await items(balanced)).map(item=>decision(item).driver_id);
      assert.equal(allocated.filter(id=>id===driver).length,2);
      assert.equal(allocated.filter(id=>id===other).length,2);
      await rpc(manager,'approve_distribution',balanced,1);
      for(const person of [driver,other]) {
        const visible=await as(person,`select d.id,r.driver_id from public.deliveries d join public.routes r on r.id=d.route_id where d.delivery_reference like 'territorial-balance-%'`);
        assert.equal(visible.length,2);
        assert.ok(visible.every(row=>row.driver_id===person));
      }

      const changedDate='2026-11-19';
      await rpc(manager,'set_territorial_driver_day',driver,changedDate,0,false,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,changedDate,0,true,2,20);
      const prepareOther=(rows:ReturnType<typeof data>[])=>rpc(manager,'prepare_distribution',changedDate,JSON.stringify(rows));
      const limited=await prepareOther(Array.from({length:3},(_,index)=>data(`territorial-cap-${index}`,{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10})));
      const limitedRows=await items(limited);
      assert.deepEqual(limitedRows.map(item=>decision(item).driver_id??null),[other,other,null]);
      assert.ok(decision(limitedRows[2]).impediments?.includes('volume_capacity'));
      assert.ok(decision(limitedRows[2]).impediments?.includes('weight_capacity'));
      assert.ok(decision(limitedRows[2]).impediments?.includes('driver_unavailable'));
      await assert.rejects(rpc(manager,'approve_distribution',limited,1),/pendências/i);
      const stale=await prepareOther([data('territorial-stale',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10})]);
      assert.equal(decision((await items(stale))[0]).driver_id,other);
      await rpc(manager,'set_territorial_driver_day',other,changedDate,1,false,2,20);
      await assert.rejects(rpc(manager,'approve_distribution',stale,1),/mudou|recalcule/i);

      // Mixed legacy/territorial orders must reserve the same capacity regardless
      // of the order of the source rows. These are disposable test profiles.
      const mixedDate='2026-11-26';
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('09009002','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`);
      await rpc(manager,'save_delivery_coverage',null,null,JSON.stringify({...rule(driver,'09009002','09009002','Cobertura legada mista'),city:'Guarulhos'}));
      await rpc(manager,'set_territorial_driver_day',driver,mixedDate,0,true,1,10);
      await rpc(manager,'set_territorial_driver_day',other,mixedDate,0,false,100,1000);
      for(const legacyFirst of [true,false]) {
        const suffix=legacyFirst?'first':'last';
        const territorial=data('mixed-territorial-'+suffix,{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10});
        const legacy=data('mixed-legacy-'+suffix,{postal_code:'09009002',city:'Guarulhos',volumes:1,weight:10});
        const mixed=await rpc(manager,'prepare_distribution',mixedDate,JSON.stringify(legacyFirst?[legacy,territorial]:[territorial,legacy]));
        const mixedItems=await items(mixed);
        assert.equal(decision(mixedItems[legacyFirst?0:1]).driver_id,driver);
        assert.equal(decision(mixedItems[legacyFirst?1:0]).reason,'cep_driver_review');
        assert.equal(decision(mixedItems[legacyFirst?1:0]).driver_id,undefined);
        await assert.rejects(rpc(manager,'approve_distribution',mixed,1),/pendências/i);
      }
      await rpc(manager,'set_territorial_driver_day',other,mixedDate,1,true,1,10);
      const mixedReady=await rpc(manager,'prepare_distribution',mixedDate,JSON.stringify([
        data('mixed-ready-territorial',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
        data('mixed-ready-legacy',{postal_code:'09009002',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.deepEqual((await items(mixedReady)).map(item=>decision(item).driver_id),[other,driver]);
      await rpc(manager,'approve_distribution',mixedReady,1);

      const competitorDate='2026-11-24';
      await rpc(manager,'set_territorial_driver_day',driver,competitorDate,0,false,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,competitorDate,0,true,100,1000);
      const competitor=await rpc(manager,'prepare_distribution',competitorDate,JSON.stringify([
        data('territorial-competitor',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.equal(decision((await items(competitor))[0]).driver_id,other);
      await rpc(manager,'set_territorial_driver_day',driver,competitorDate,1,true,100,1000);
      await assert.rejects(rpc(manager,'approve_distribution',competitor,1),/mudou|recalcule/i);
      assert.equal(decision((await items(competitor))[0]).driver_id,other);

      const financialDate='2026-11-20';
      await rpc(manager,'set_territorial_driver_day',driver,financialDate,0,true,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,financialDate,0,true,100,1000);
      await rpc(manager,'set_driver_cargo_limit',driver,0,1000);
      const financiallyEligible=await rpc(manager,'prepare_distribution',financialDate,JSON.stringify([
        data('territorial-financial-eligible',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.equal(decision((await items(financiallyEligible))[0]).driver_id,other);

      const departuresDate='2026-11-21';
      await rpc(manager,'set_territorial_driver_day',driver,departuresDate,0,false,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,departuresDate,0,true,100,1000);
      await rpc(manager,'set_driver_cargo_limit',other,0,130000);
      const departures=await rpc(manager,'prepare_distribution',departuresDate,JSON.stringify([
        data('territorial-wave-1',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
        data('territorial-wave-2',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.deepEqual((await items(departures)).map(item=>decision(item).driver_id),[other,other]);
      await rpc(manager,'approve_distribution',departures,1);
      const waves=await as(manager,`select distinct coalesce(r.departure_id::text,'first') wave from public.distribution_items i
        join public.deliveries d on d.id=i.delivery_id join public.routes r on r.id=d.route_id where i.batch_id=$1`,[departures]);
      assert.equal(waves.length,2);

      const unknownDate='2026-11-22';
      await rpc(manager,'set_territorial_driver_day',driver,unknownDate,0,false,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,unknownDate,0,true,100,1000);
      const unknownRoute=await rpc(manager,'create_route','Carga já atribuída','Ensaio',unknownDate,other,null);
      await pg.query(`insert into public.deliveries(route_id,position,customer,address,city,state,order_number)
        values($1,1,'Destino de ensaio','Rua de Teste, 10','Guarulhos','SP','unknown-load')`,[unknownRoute]);
      const unknownLoad=await rpc(manager,'prepare_distribution',unknownDate,JSON.stringify([
        data('territorial-unknown-load',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      assert.equal(decision((await items(unknownLoad))[0]).reason,'cep_driver_review');

      const reviewDate='2026-11-23';
      await rpc(manager,'set_driver_cargo_limit',driver,1,null);
      await rpc(manager,'set_territorial_driver_day',driver,reviewDate,0,true,100,1000);
      await rpc(manager,'set_territorial_driver_day',other,reviewDate,0,true,100,1000);
      const reviewedBatch=await rpc(manager,'prepare_distribution',reviewDate,JSON.stringify([
        data('territorial-reviewed',{postal_code:'09009000',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      const [reviewedItem]=await items(reviewedBatch);
      assert.equal(decision(reviewedItem).driver_id,driver);
      await rpc(manager,'review_distribution_item',reviewedBatch,1,reviewedItem.id,
        JSON.stringify({postal_code:'09009000',address:'Rua de Teste, 10',city:'Guarulhos',state:'SP',district:'Centro'}),false,other,'Ajuste operacional');
      assert.equal(decision((await items(reviewedBatch))[0]).driver_id,other);
      await rpc(manager,'approve_distribution',reviewedBatch,2);
      const [reviewedSaved]=await as(manager,`select r.driver_id from public.distribution_items i join public.deliveries d on d.id=i.delivery_id
        join public.routes r on r.id=d.route_id where i.batch_id=$1`,[reviewedBatch]);
      assert.equal(reviewedSaved.driver_id,other);

      const riskPlan=randomUUID();
      await rpc(manager,'begin_cep_driver_plan',riskPlan,'risk.xlsx','b'.repeat(64),'ROTA',2);
      const riskMetadata={routes:['RISCO'],routeDrivers:{risco:[]},driverNames:[],lines:[3],risk:true,errors:[]};
      assert.equal(Number(await rpc(manager,'append_cep_driver_chunk',riskPlan,0,JSON.stringify([
        {cep:'09009000',driver_id:null,route_metadata:metadata},
        {cep:'09009001',driver_id:null,route_metadata:riskMetadata},
      ]))),2);
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values('09009001','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`);
      await rpc(manager,'save_delivery_coverage',null,null,JSON.stringify({...rule(other,'09009001','09009001','Cobertura legada'),city:'Guarulhos'}));
      await rpc(manager,'activate_territorial_base',riskPlan);
      const risky=await rpc(manager,'prepare_distribution',departuresDate,JSON.stringify([
        data('territorial-risk',{postal_code:'09009001',city:'Guarulhos',volumes:1,weight:10}),
      ]));
      const [riskItem]=await items(risky);
      assert.equal(decision(riskItem).reason,'cep_driver_review');
      assert.deepEqual(decision(riskItem).impediments,['risk']);
      assert.equal(decision(riskItem).driver_id,undefined);
      await assert.rejects(rpc(manager,'approve_distribution',risky,1),/pendências/i);
      await assert.rejects(rpc(manager,'review_distribution_item',risky,1,riskItem.id,
        JSON.stringify({postal_code:'09009001',address:'Rua de Teste, 10',city:'Guarulhos',state:'SP',district:'Centro'}),false,other,'Revisão gerencial'),/elegível/i);
    });
    await t.test('ROTA.xlsx original prepara e aprova pedidos para dois perfis isolados', async(t)=>{
      const path=process.env.ROTAS_ORIGINAL_WORKBOOK;
      if(!path) {t.skip('Planilha original não fornecida.');return;}
      const book=new Workbook();
      await book.xlsx.load((await readFile(path)) as unknown as Parameters<typeof book.xlsx.load>[0]);
      const territorialRows=readRouteWorkbook(book);
      assert.ok(territorialRows);assert.equal(territorialRows.length,9050);
      const selected=territorialRows.find(row=>!row.risk && row.routes.length===1 && Object.values(row.routeDrivers)[0]?.length===2);
      assert.ok(selected);
      const names=Object.values(selected.routeDrivers)[0];
      const first=randomUUID(),second=randomUUID(),originalPlan=randomUUID();
      for(const id of [first,second]) await pg.query('insert into auth.users(id,email) values($1,$2)',[id,`${id}@test.invalid`]);
      await pg.query('update public.profiles set name=case when id=$1 then $3 else $4 end where id in ($1,$2)',[first,second,names[0],names[1]]);
      await rpc(manager,'begin_cep_driver_plan',originalPlan,'ROTA.xlsx','e'.repeat(64),'ROTA',territorialRows.length);
      // Use the same RPC as the application's real batch importer, including
      // retries of identical chunks and verification of the persisted count.
      for(let start=0;start<territorialRows.length;start+=1000) {
        const rows: Array<{cep: string; driver_id: null; route_metadata: Omit<import('../src/lib/cep-driver-import').RouteWorkbookRow, 'cep'>}> = territorialRows.slice(start,start+1000).map(({cep,...metadata})=>({cep,driver_id:null,route_metadata:metadata}));
        const expected=Math.min(start+1000,territorialRows.length);
        assert.equal(Number(await rpc(manager,'append_cep_driver_chunk',originalPlan,start/1000,JSON.stringify(rows))),expected);
        assert.equal(Number(await rpc(manager,'append_cep_driver_chunk',originalPlan,start/1000,JSON.stringify(rows))),expected);
      }
      const progress=await rpc(manager,'get_cep_driver_plan_progress',originalPlan) as unknown as {confirmed:number;total:number};
      assert.equal(progress.confirmed,9050);assert.equal(progress.total,9050);
      await rpc(manager,'activate_territorial_base',originalPlan);
      const stats=await rpc(manager,'territorial_plan_overview',originalPlan) as unknown as {total:number;routes:Array<unknown>;risk:number};
      assert.equal(stats.total,9050);assert.equal(stats.routes.length,14);assert.equal(stats.risk,1);
      const exact=await as(manager,'select cep from public.search_territorial_ceps($1,0,$2,$3,$4,$5)',[originalPlan,selected.cep,'',first,'']);
      assert.deepEqual(exact,[{cep:selected.cep}]);
      const risks=await as(manager,'select cep from public.search_territorial_ceps($1,0,$2,$3,$4,$5)',[originalPlan,'','',null,'risk']);
      assert.equal(risks.length,1);
      const mapped=await as(manager,'select route_number,driver_name from public.list_territorial_route_drivers($1)',[originalPlan]);
      assert.equal(new Set(mapped.map(row=>row.route_number)).size,14);
      assert.equal(new Set(mapped.map(row=>String(row.driver_name).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR'))).size,15);
      const plannedDate='2026-11-25';
      await rpc(manager,'set_territorial_driver_day',first,plannedDate,0,true,100,1000);
      await rpc(manager,'set_territorial_driver_day',second,plannedDate,0,true,100,1000);
      await pg.query(`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
        values($1,'SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`,[selected.cep]);
      const batch=await rpc(manager,'prepare_distribution',plannedDate,JSON.stringify(Array.from({length:4},(_,index)=>
        data(`original-workbook-${index}`,{postal_code:selected.cep,city:'Guarulhos',volumes:1,weight:10}))));
      const assigned=(await items(batch)).map(item=>decision(item).driver_id);
      assert.equal(assigned.filter(id=>id===first).length,2);
      assert.equal(assigned.filter(id=>id===second).length,2);
      await rpc(manager,'approve_distribution',batch,1);
      for(const driverId of [first,second]) {
        const visible=await as(driverId,`select d.id,r.driver_id from public.deliveries d join public.routes r on r.id=d.route_id
          where d.delivery_reference like 'original-workbook-%'`);
        assert.equal(visible.length,2);assert.ok(visible.every(row=>row.driver_id===driverId));
      }
    });
    await t.test('revisão de conflito altera a rota usada pelo motor sem liberar RISCO', async()=>{
      const id=randomUUID();
      const conflict={routes:['1','2'],routeDrivers:{'1':['Motorista A'],'2':['Motorista B']},driverNames:['Motorista A','Motorista B'],lines:[2,3],risk:false,errors:['conflito']};
      const risk={...conflict,routes:['1','RISCO'],risk:true};
      await rpc(manager,'begin_cep_driver_plan',id,'conflitos.xlsx','f'.repeat(64),'ROTA',2);
      await rpc(manager,'append_cep_driver_chunk',id,0,JSON.stringify([{cep:'09008000',driver_id:null,route_metadata:conflict},{cep:'09008001',driver_id:null,route_metadata:risk}]));
      await rpc(manager,'activate_territorial_base',id);
      const inspect=async(cep:string)=>await rpc(manager,'inspect_territorial_cep',cep,'2026-11-18') as unknown as {status:string;route_number?:string};
      assert.equal((await inspect('09008000')).status,'route_conflict');
      await assert.rejects(rpc(driver,'resolve_territorial_route_conflict',id,1,'1',JSON.stringify(conflict)),/gestor/i);
      await assert.rejects(rpc(manager,'resolve_territorial_route_conflict',id,2,'1',JSON.stringify(risk)),/RISCO/i);
      await rpc(manager,'resolve_territorial_route_conflict',id,1,'1',JSON.stringify(conflict));
      assert.equal((await inspect('09008000')).route_number,'1');
      await assert.rejects(rpc(manager,'resolve_territorial_route_conflict',id,1,'2',JSON.stringify(conflict)),/alterado/i);
      const changed=await pg.query<{original:unknown}>("select route_metadata->'originalRoutes' original from private.cep_driver_plan_rows where plan_id=$1 and line_number=1",[id]);
      assert.deepEqual(changed.rows[0].original,['1','2']);
    });
  } finally {
    await pg.close();
  }
});
