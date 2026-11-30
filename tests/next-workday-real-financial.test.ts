import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Disposable *real catalog* integration: no production connection or secrets.
test('001-011, approved 012/013 v2, and next-workday transfer SQL', async (t) => {
  const pg = new PGlite();
  try {
    await pg.exec([
      'create role anon; create role authenticated; create role service_role bypassrls;',
      'create schema auth; create schema storage;',
      'alter default privileges in schema public grant all on tables to anon,authenticated,service_role;',
      'alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;',
      "create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');",
      "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;",
      'grant usage on schema public,auth,storage to authenticated,anon;',
      'grant execute on function auth.uid() to authenticated,anon;',
      'create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);',
      'create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);',
      'alter table storage.objects enable row level security;',
      'grant select on storage.objects to authenticated;',
    ].join('\n'));
    const files = [
      '202611160001_initial.sql','202611160002_storage.sql',
      '202611160003_security.sql','202611180004_driver_routes.sql',
      '202611180005_distribution.sql','202611180006_route_proximity.sql',
      '202611180007_delivery_departures.sql','202611180008_departure_sequences.sql',
      '202611180009_driver_operation.sql','202611230010_direct_departure_moves.sql',
      '202611230011_optional_departure_reason.sql',
    ];
    for (const file of files) await pg.exec(await readFile(
      new URL('../supabase/migrations/'+file,import.meta.url),'utf8',
    ));
    const approved=await readFile(new URL('./fixtures/012_013_v2_test_only.sql',import.meta.url),'utf8');
    assert.equal(createHash('sha256').update(approved).digest('hex'),
      'c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9');
    // The production-approved v2 preflight deliberately pins five original
    // routine bodies. The historical HML branch differs from the exact live
    // catalogue checked before installation. Align *only this disposable
    // fixture* with the approved preflight definitions; never patch migrations.
    const pinned: [string,string][] = [
      ['driver_ref','public.get_driver_operation(uuid)'],
      ['move_ref','public.move_planned_delivery(uuid,uuid,integer,uuid,integer)'],
      ['ref_approve_distribution','public.approve_distribution(uuid,integer)'],
      ['ref_import_deliveries','public.import_deliveries(uuid,integer,jsonb)'],
      ['ref_import_delivery_file','public.import_delivery_file(uuid,integer,jsonb)'],
    ];
    for (const [tag,signature] of pinned) {
      const delimiter = '
    await pg.exec(await readFile(
      new URL('../supabase/proposals/next_workday_transfer_review.sql',import.meta.url),'utf8',
    ));
    const manager=randomUUID(),driver=randomUUID();
    await pg.query('insert into auth.users(id,email) values($1,$2),($3,$4)',
      [manager,'manager@example.invalid',driver,'driver@example.invalid']);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    async function as<T extends Record<string,unknown>>(actor:string,sql:string,values:unknown[]=[]){
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
        return await pg.query<T>(sql,values);
      }finally{await pg.exec('reset role');}
    }
    const createRoute="select public.create_route($1::text,'Centro',$2::date,$3::uuid,NULL::uuid) id";
    const source=(await as<{id:string}>(manager,createRoute,['Origem','2026-11-27',driver])).rows[0].id;
    const target=(await as<{id:string}>(manager,createRoute,['Destino','2026-11-30',driver])).rows[0].id;
    const ids=[randomUUID(),randomUUID(),randomUUID()],key='8'.repeat(44);
    for(let i=0;i<3;i++)await pg.query(
      "insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,$2,$3,$4,'Rua Exemplo, 123','01001000','São Paulo','SP',$5,$6,$7,$8)",
      [ids[i],source,i+1,'Cliente '+i,'ORD'+i,'INV'+i,[250,180,320][i],i===0?key:'']);
    await pg.query(
      "insert into public.deliveries(route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,1,'Cliente destino','Rua Exemplo, 456','01001000','São Paulo','SP','DEST','DEST',100,$2)",
      [target,key]);
    await as(manager,
      "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",
      [source]);
    await t.test('financial preview shares NFe between origin and destination',async()=>{
      const p=(await as<{v:{projected_cents:string;existing_cents:string;selected_cents:string}}>(
        manager,'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],$3::uuid) v',
        [source,ids,target])).rows[0].v;
      assert.equal(p.existing_cents,'10000');
      assert.equal(p.selected_cents,'75000');
      assert.equal(p.projected_cents,'75000');
    });
    await t.test('batch commits 3 deliveries and 6 audit events',async()=>{
      const p=(await as<{v:{count:number;target:string}}>(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational') v",
        [source,ids,target])).rows[0].v;
      assert.equal(p.count,3);
      assert.equal(p.target,target);
      const actual=await pg.query<{route_id:string}>(
        'select route_id from public.deliveries where id=any($1::uuid[])',[ids]);
      assert.ok(actual.rows.every(row=>row.route_id===target));
      const audits=await pg.query(
        "select id from public.events where kind in ('next_workday_moved_out','next_workday_moved_in')");
      assert.equal(audits.rows.length,6);
    });
    await t.test('stale version and unauthorized driver rejected',async()=>{
      await assert.rejects(as(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational')",
        [source,ids,target]),/alterada/i);
      await assert.rejects(as(driver,
        'select public.preview_next_workday_transfer($1::uuid,2,$2::uuid[],$3::uuid)',
        [source,ids,target]),/gestor/i);
    });
  }finally{await pg.close();}
});
+tag+'
    await pg.exec(await readFile(
      new URL('../supabase/proposals/next_workday_transfer_review.sql',import.meta.url),'utf8',
    ));
    const manager=randomUUID(),driver=randomUUID();
    await pg.query('insert into auth.users(id,email) values($1,$2),($3,$4)',
      [manager,'manager@example.invalid',driver,'driver@example.invalid']);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    async function as<T extends Record<string,unknown>>(actor:string,sql:string,values:unknown[]=[]){
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
        return await pg.query<T>(sql,values);
      }finally{await pg.exec('reset role');}
    }
    const createRoute="select public.create_route($1::text,'Centro',$2::date,$3::uuid,NULL::uuid) id";
    const source=(await as<{id:string}>(manager,createRoute,['Origem','2026-11-27',driver])).rows[0].id;
    const target=(await as<{id:string}>(manager,createRoute,['Destino','2026-11-30',driver])).rows[0].id;
    const ids=[randomUUID(),randomUUID(),randomUUID()],key='8'.repeat(44);
    for(let i=0;i<3;i++)await pg.query(
      "insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,$2,$3,$4,'Rua Exemplo, 123','01001000','São Paulo','SP',$5,$6,$7,$8)",
      [ids[i],source,i+1,'Cliente '+i,'ORD'+i,'INV'+i,[250,180,320][i],i===0?key:'']);
    await pg.query(
      "insert into public.deliveries(route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,1,'Cliente destino','Rua Exemplo, 456','01001000','São Paulo','SP','DEST','DEST',100,$2)",
      [target,key]);
    await as(manager,
      "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",
      [source]);
    await t.test('financial preview shares NFe between origin and destination',async()=>{
      const p=(await as<{v:{projected_cents:string;existing_cents:string;selected_cents:string}}>(
        manager,'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],$3::uuid) v',
        [source,ids,target])).rows[0].v;
      assert.equal(p.existing_cents,'10000');
      assert.equal(p.selected_cents,'75000');
      assert.equal(p.projected_cents,'75000');
    });
    await t.test('batch commits 3 deliveries and 6 audit events',async()=>{
      const p=(await as<{v:{count:number;target:string}}>(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational') v",
        [source,ids,target])).rows[0].v;
      assert.equal(p.count,3);
      assert.equal(p.target,target);
      const actual=await pg.query<{route_id:string}>(
        'select route_id from public.deliveries where id=any($1::uuid[])',[ids]);
      assert.ok(actual.rows.every(row=>row.route_id===target));
      const audits=await pg.query(
        "select id from public.events where kind in ('next_workday_moved_out','next_workday_moved_in')");
      assert.equal(audits.rows.length,6);
    });
    await t.test('stale version and unauthorized driver rejected',async()=>{
      await assert.rejects(as(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational')",
        [source,ids,target]),/alterada/i);
      await assert.rejects(as(driver,
        'select public.preview_next_workday_transfer($1::uuid,2,$2::uuid[],$3::uuid)',
        [source,ids,target]),/gestor/i);
    });
  }finally{await pg.close();}
});
;
      const body = approved.split(delimiter)[1];
      if (!body) throw new Error('Missing approved reference body: '+tag);
      const existing=(await pg.query<{definition:string}>(
        'SELECT pg_get_functiondef($1::regprocedure) definition',[signature],
      )).rows[0]?.definition;
      if (!existing) throw new Error('Missing baseline function: '+signature);
      const open = existing.match(/\\bAS\\s+(\\$[a-zA-Z0-9_]*\\$)/i)?.[1];
      if (!open) throw new Error('No parseable function definition: '+signature);
      const begin = existing.indexOf(open);
      const finish = existing.indexOf(open,begin+open.length);
      if (finish<0) throw new Error('Unclosed function definition: '+signature);
      const aligned = existing.slice(0,begin+open.length)+body+
        existing.slice(finish);
      await pg.exec(aligned);
    }
    await pg.exec(approved);
    await pg.exec(await readFile(
      new URL('../supabase/proposals/next_workday_transfer_review.sql',import.meta.url),'utf8',
    ));
    const manager=randomUUID(),driver=randomUUID();
    await pg.query('insert into auth.users(id,email) values($1,$2),($3,$4)',
      [manager,'manager@example.invalid',driver,'driver@example.invalid']);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    async function as<T extends Record<string,unknown>>(actor:string,sql:string,values:unknown[]=[]){
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
        return await pg.query<T>(sql,values);
      }finally{await pg.exec('reset role');}
    }
    const createRoute="select public.create_route($1::text,'Centro',$2::date,$3::uuid,NULL::uuid) id";
    const source=(await as<{id:string}>(manager,createRoute,['Origem','2026-11-27',driver])).rows[0].id;
    const target=(await as<{id:string}>(manager,createRoute,['Destino','2026-11-30',driver])).rows[0].id;
    const ids=[randomUUID(),randomUUID(),randomUUID()],key='8'.repeat(44);
    for(let i=0;i<3;i++)await pg.query(
      "insert into public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,$2,$3,$4,'Rua Exemplo, 123','01001000','São Paulo','SP',$5,$6,$7,$8)",
      [ids[i],source,i+1,'Cliente '+i,'ORD'+i,'INV'+i,[250,180,320][i],i===0?key:'']);
    await pg.query(
      "insert into public.deliveries(route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) "+
      "values($1,1,'Cliente destino','Rua Exemplo, 456','01001000','São Paulo','SP','DEST','DEST',100,$2)",
      [target,key]);
    await as(manager,
      "select public.save_driver_work_calendar($1::uuid,ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)",
      [source]);
    await t.test('financial preview shares NFe between origin and destination',async()=>{
      const p=(await as<{v:{projected_cents:string;existing_cents:string;selected_cents:string}}>(
        manager,'select public.preview_next_workday_transfer($1::uuid,1,$2::uuid[],$3::uuid) v',
        [source,ids,target])).rows[0].v;
      assert.equal(p.existing_cents,'10000');
      assert.equal(p.selected_cents,'75000');
      assert.equal(p.projected_cents,'75000');
    });
    await t.test('batch commits 3 deliveries and 6 audit events',async()=>{
      const p=(await as<{v:{count:number;target:string}}>(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational') v",
        [source,ids,target])).rows[0].v;
      assert.equal(p.count,3);
      assert.equal(p.target,target);
      const actual=await pg.query<{route_id:string}>(
        'select route_id from public.deliveries where id=any($1::uuid[])',[ids]);
      assert.ok(actual.rows.every(row=>row.route_id===target));
      const audits=await pg.query(
        "select id from public.events where kind in ('next_workday_moved_out','next_workday_moved_in')");
      assert.equal(audits.rows.length,6);
    });
    await t.test('stale version and unauthorized driver rejected',async()=>{
      await assert.rejects(as(manager,
        "select public.transfer_deliveries_next_workday($1::uuid,1,$2::uuid[],$3::uuid,1,false,'operational')",
        [source,ids,target]),/alterada/i);
      await assert.rejects(as(driver,
        'select public.preview_next_workday_transfer($1::uuid,2,$2::uuid[],$3::uuid)',
        [source,ids,target]),/gestor/i);
    });
  }finally{await pg.close();}
});
