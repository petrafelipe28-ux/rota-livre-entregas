import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Financial-mock smoke test only. The 005-013 migrations are not present
// on GitHub main; real-migration compatibility remains a release gate.
test('next-workday SQL proposal in an isolated PGlite database', async (t) => {
  const pg = new PGlite();
  try {
    await pg.exec([
      'create role anon; create role authenticated;',
      'create schema auth; create schema storage; create schema private;',
      'alter default privileges in schema public grant all on tables to anon, authenticated;',
      'alter default privileges in schema public grant execute on functions to anon, authenticated;',
      "create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');",
      "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;",
      'grant usage on schema public,auth,storage to authenticated,anon;',
      'grant execute on function auth.uid() to authenticated,anon;',
      'create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);',
      'create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);',
      'alter table storage.objects enable row level security;',
      'grant select on storage.objects to authenticated;',
    ].join('\n'));
    for (const path of ['202611160001_initial.sql','202611180004_driver_routes.sql'])
      await pg.exec(await readFile(new URL('../supabase/migrations/'+path,import.meta.url),'utf8'));
    await pg.exec([
      'alter table public.routes add column departure_id uuid;',
      'alter function public.create_route(text,text,date,uuid,uuid) set search_path = pg_catalog, public, pg_temp;',
      'create table public.delivery_departures(id uuid primary key default gen_random_uuid(),driver_id uuid,planned_date date,number integer,released_at timestamptz,version integer not null default 1);',
      'create table public.delivery_departure_requests(delivery_id uuid,status text);',
      'create table private.driver_cargo_limits(driver_id uuid primary key,limit_cents bigint);',
      'create function private.departure_invoice_values(p_driver uuid,p_date date,p_wave uuid) returns table(invoice_key text,amount numeric)',
      "language sql stable security definer set search_path='' as $$",
      "select case when btrim(d.nfe_key) ~ '^[0-9]{44}$' then btrim(d.nfe_key) else d.id::text end,max(d.invoice_amount)",
      'from public.deliveries d join public.routes r on r.id=d.route_id',
      'where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from p_wave',
      'and d.invoice_amount is not null group by 1 $$;',
      'create function private.lock_departure_financial_write() returns trigger language plpgsql',
      'as $$ begin perform pg_advisory_xact_lock(20261118,5); return null; end $$;',
      // The real preflight requires the installed 013 fiscal guard.
      // The mock uses a no-op guard; the real-catalogue/Postgres17 tests
      // separately exercise the unmodified approved financial functions.
      "create function private.guard_invoice_edit_capacity() returns trigger language plpgsql security definer set search_path='' as $$ begin return new; end $$;",
      "create function private.guard_departure_capacity() returns trigger language plpgsql security definer set search_path='' as $$ begin return new; end $$;",
      'drop index if exists public.unique_nfe;',
    ].join('\n'));
    await pg.exec(await readFile(
      new URL('../supabase/proposals/next_workday_transfer_review.sql',import.meta.url),'utf8',
    ));
    await pg.exec(await readFile(
      new URL('../supabase/migrations/20261202194056_next_day_selected_routes.sql',import.meta.url),'utf8',
    ));
    const manager = randomUUID(), driver = randomUUID();
    await pg.query('insert into auth.users(id,email) values($1,$2),($3,$4)',[
      manager,'manager@example.invalid',driver,'driver@example.invalid',
    ]);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    await pg.query('insert into private.driver_cargo_limits(driver_id,limit_cents) values($1,100000)',[driver]);
    async function as<T extends Record<string,unknown>>(actor:string,sql:string,args:unknown[]=[]){
      await pg.exec('set role authenticated');
      try{
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
        return await pg.query<T>(sql,args);
      }finally{await pg.exec('reset role');}
    }
    const routeCreate = "select public.create_route($1,'Centro',$2::date,$3::uuid,NULL::uuid) id";
    await t.test('rascunho: transfere de duas rotas no banco simulado e bloqueia reenvio', async () => {
      await pg.exec('begin');
      try {
      const day = '2026-12-10';
      const first = (await as<{id:string}>(manager,routeCreate,['Primeira',day,driver])).rows[0].id;
      const third = (await as<{id:string}>(manager,routeCreate,['Terceira',day,driver])).rows[0].id;
      const assign='select public.assign_next_day_unit(NULL::uuid,$1,$2::uuid[],$3::jsonb) unit';
      const unit=(await as<{unit:string}>(manager,assign,['Unidade fictícia',[first,third],JSON.stringify({[first]:1,[third]:1})])).rows[0].unit;
      assert.equal((await as(manager,'select * from public.get_next_day_route_units($1::uuid[])',[ [first,third] ])).rows.length,2);
      const wave = randomUUID();
      await pg.query('insert into public.delivery_departures(id,driver_id,planned_date,number) values($1,$2,$3::date,3)',[wave,driver,day]);
      await pg.query('update public.routes set departure_id=$1 where id=$2',[wave,third]);
      const a=randomUUID(),b=randomUUID();
      for (const [id,route] of [[a,first],[b,third]]) await pg.query(
        "insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount) values($1,$2,1,'Cliente fictício','Rua fictícia','01001000','São Paulo','SP',$3,$3,10)",[id,route,id]);
      const versions = JSON.stringify({[first]:2,[third]:2});
      const sql='select public.create_next_day_selected_routes($1::uuid,$2::date,$3::uuid,$4::uuid[],$5::jsonb) as result';
      const result = await as<{result:{count:number;target:string}}>(manager,sql,[driver,day,unit,[a,b],versions]);
      assert.equal(result.rows[0].result.count,2);
      assert.equal((await pg.query<{n:number}>('select count(*)::int n from public.deliveries where id=any($1::uuid[]) and route_id=$2',[ [a,b],result.rows[0].result.target ])).rows[0].n,2);
      await assert.rejects(as(manager,sql,[driver,day,unit,[a,b],versions]));
      } finally { await pg.exec('rollback'); }
    });
    const source=(await as<{id:string}>(manager,routeCreate,['Origem','2026-11-27',driver])).rows[0].id;
    const target=(await as<{id:string}>(manager,routeCreate,['Destino','2026-11-30',driver])).rows[0].id;
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    for(let i=0;i<3;i++)
      await pg.query([
        'insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,',
        'order_number,invoice_number,invoice_amount)',
        "values($1,$2,$3,$4,'Rua Exemplo 123','01001000','São Paulo','SP',$5,$6,$7)",
      ].join(''),[ids[i],source,i+1,'Cliente '+i,'ORDER'+i,'INV'+i,[250,180,320][i]]);
    await pg.query([
      'insert into public.deliveries(route_id,position,customer,address,postal_code,city,state,',
      'order_number,invoice_number,invoice_amount)',
      "values($1,1,'Cliente destino','Rua Exemplo 123','01001000','São Paulo','SP','DEST1','DESTINV',100)",
    ].join(''),[target]);
    await t.test('no calendar blocks preview',async()=>{
      await assert.rejects(as(manager,
        'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],NULL::uuid)',
        [source,ids]),/agenda/i);
    });
    await t.test('non-manager blocked',async()=>{
      await assert.rejects(as(driver,
        "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",
        [source]),/gestor/i);
    });
    await t.test('schedule, preview and three-stop transfer',async()=>{
      await as(manager,
        "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",[source]);
      const check=(await as<{result:{destination_date:string;projected_cents:string;capacity_ok:boolean}}>(
        manager,'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],$3::uuid) result',
        [source,ids,target])).rows[0].result;
      assert.equal(check.destination_date,'2026-11-30');
      assert.equal(check.projected_cents,'85000');
      assert.equal(check.capacity_ok,true);
      const answer=(await as<{result:{count:number;target:string}}>(
        manager,"select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational') result",
        [source,ids,target])).rows[0].result;
      assert.equal(answer.count,3);
      assert.equal(answer.target,target);
      const result=await pg.query<{route_id:string}>(
        'select route_id from public.deliveries where id=any($1::uuid[])',[ids]);
      assert.ok(result.rows.every(r=>r.route_id===target));
      const events=await pg.query(
        "select id from public.events where kind in ('next_workday_moved_out','next_workday_moved_in')");
      assert.equal(events.rows.length,6);
    });
    await t.test('source version prevents replay',async()=>{
      await assert.rejects(as(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational')",
        [source,ids,target]),/Rota alterada/i);
    });
    await t.test('a holiday changes next working date',async()=>{
      await as(manager,
        'select public.save_driver_work_calendar($1::uuid,$2::smallint[],$3::jsonb)',
        [source,[1,2,3,4,5],JSON.stringify([{date:'2026-11-30',working:false,reason:'feriado'}])]);
      const next=(await pg.query<{work_date:string}>(
        "select private.next_driver_workday($1::uuid,'2026-11-27'::date)::text AS work_date",
        [driver])).rows[0].work_date;
      assert.equal(next,'2026-12-01');
    });
    await t.test('duplicate NF-e is counted once and blocked batch leaves data unchanged',async()=>{
      await as(manager,
        "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",[source]);
      const second=(await as<{id:string}>(manager,routeCreate,
        ['Outra origem','2026-11-27',driver])).rows[0].id;
      const duplicateKey='7'.repeat(44);
      await pg.query('update public.deliveries set nfe_key=$1 where id=$2',
        [duplicateKey,ids[0]]);
      const newIds=[randomUUID(),randomUUID()];
      for(let i=0;i<2;i++)
        await pg.query([
          'insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,',
          'order_number,invoice_number,invoice_amount,nfe_key)',
          "values($1,$2,$3,$4,'Rua Exemplo 123','01001000','São Paulo','SP',$5,$6,$7,$8)",
        ].join(''),[newIds[i],second,i+1,'Segundo cliente '+i,
          'NEW'+i,'NEWINV'+i,[100,300][i],i===0?duplicateKey:'']);
      const preview=(await as<{result:{
        selected_cents:string;existing_cents:string;projected_cents:string;capacity_ok:boolean
      }}>(manager,'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],$3::uuid) result',
        [second,newIds,target])).rows[0].result;
      assert.equal(preview.selected_cents,'40000');
      assert.equal(preview.existing_cents,'85000');
      assert.equal(preview.projected_cents,'115000');
      assert.equal(preview.capacity_ok,false);
      await assert.rejects(as(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,2,false,'limit')",
        [second,newIds,target]),/saldo financeiro/i);
      const unmoved=await pg.query<{route_id:string}>(
        'select route_id from public.deliveries where id=any($1::uuid[])',[newIds]);
      assert.ok(unmoved.rows.every((r)=>r.route_id===second));
    });
  }finally{await pg.close();}
});
