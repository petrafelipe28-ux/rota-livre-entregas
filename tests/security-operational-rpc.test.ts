import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Regressão de autorização para RPCs operacionais SECURITY DEFINER.
// Banco PostgreSQL descartável, Auth simulado e registros exclusivamente sintéticos.
// Não instala propostas nem abre conexão com Supabase.
test('hardening: isolamento financeiro, sequenciamento e mudança de saída', async () => {
  const pg = new PGlite();
  const read = (path:string)=>readFile(new URL('../supabase/'+path,import.meta.url),'utf8');
  const a=randomUUID(), b=randomUUID(), manager=randomUUID();
  const sa=randomUUID(), sb=randomUUID(), sm=randomUUID(), fresh=randomUUID(), expired=randomUUID();
  const ra=randomUUID(), rb=randomUUID(), da=randomUUID(), da2=randomUUID(), db=randomUUID(), db2=randomUUID();
  const day='2026-12-14';
  const segment=(sql:string,start:string,end:string)=>{
    const i=sql.indexOf(start),j=sql.indexOf(end,i);
    assert.ok(i>=0&&j>i,'Limites do SQL de teste: '+start);
    return sql.slice(i,j);
  };
  const functionDefinition=(sql:string,name:string)=>{
    const start=sql.indexOf('CREATE OR REPLACE FUNCTION public.'+name+'(');
    const end=sql.indexOf('$function$;',sql.indexOf('AS $function$',start)+14);
    assert.ok(start>=0&&end>start,'Função versionada não localizada: '+name);
    return sql.slice(start,end+'$function$;'.length);
  };
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage; create schema private;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}',encrypted_password text);
      create table auth.sessions(id uuid primary key,user_id uuid not null,aal text not null,created_at timestamptz not null,not_after timestamptz);
      create table auth.mfa_factors(id uuid primary key,user_id uuid not null,status text not null);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      grant usage on schema public,auth,storage to authenticated,anon;
      grant execute on function auth.uid(),auth.jwt() to authenticated,anon;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
      alter table storage.objects enable row level security;
      grant select on storage.objects to authenticated;`);

    for(const file of [
      '202611160001_initial.sql','202611160002_storage.sql','202611160003_security.sql',
      '202611180004_driver_routes.sql','202611180005_distribution.sql','202611180006_route_proximity.sql',
      '202611180007_delivery_departures.sql','202611180008_departure_sequences.sql',
      '202611180009_driver_operation.sql','202611230010_direct_departure_moves.sql',
      '202611230011_optional_departure_reason.sql',
    ]) await pg.exec(await read('migrations/'+file));
    const approved=await readFile(new URL('./fixtures/012_013_v2_test_only.sql',import.meta.url),'utf8');
    assert.equal(createHash('sha256').update(approved).digest('hex'),
      'c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9');
    const start=approved.indexOf('create function private.departure_invoice_values(');
    const end=approved.lastIndexOf('\nDO $check$\n');
    assert.ok(start>0&&end>start);
    await pg.exec(approved.slice(start,end));
    const mfa=await read('proposals/manager_mfa_hardening.sql');
    const rev=await read('proposals/session_revocation_hardening.sql');
    await pg.exec(segment(mfa,'create table private.manager_mfa_policy','-- As duas exceções'));
    await pg.exec(segment(rev,'create table private.account_session_cutoffs','-- Defesa em profundidade'));
    for(const table of ['profiles','routes','deliveries','events','documents','vehicles','delivery_departures',
      'delivery_departure_requests','delivery_coverages','distribution_audit','distribution_batches','distribution_items','delivery_import_sources']){
      const policy=rev.split('\n').find(line=>line.startsWith('create policy rotas_valid_session on public.'+table+' '));
      assert.ok(policy,'Política ausente: '+table);
      await pg.exec(policy);
    }
    for(const name of ['is_manager','can_access_route','can_read_approved_distribution','get_departure_orders',
      'get_departure_financial_summaries','save_departure_order','move_delivery_to_next_departure'])
      await pg.exec(functionDefinition(rev,name));
    await pg.exec(functionDefinition(mfa,'set_driver_cargo_limit'));
    await pg.query("insert into auth.users(id,email) values($1,'a@example.invalid'),($2,'b@example.invalid'),($3,'manager@example.invalid')",[a,b,manager]);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    await pg.query("insert into auth.sessions values($1,$2,'aal1',clock_timestamp(),null),($3,$4,'aal1',clock_timestamp(),null),($5,$6,'aal1',clock_timestamp(),null),($7,$2,'aal1',clock_timestamp(),now()-interval '1 day')",[sa,a,sb,b,sm,manager,expired]);
    await pg.query("insert into public.routes(id,name,planned_date,driver_id,released) values($1,'Rota A',$5,$2,true),($3,'Rota B',$5,$4,true)",[ra,a,rb,b,day]);
    for(const [id,route,pos,amount] of [[da,ra,1,100],[da2,ra,2,200],[db,rb,1,400],[db2,rb,2,500]]){
      await pg.query("insert into public.deliveries(id,route_id,position,customer,address,city,state,order_number,invoice_amount) values($1,$2,$3,'Cliente fictício','Rua fictícia','São Paulo','SP',$4,$5)",[id,route,pos,String(id),amount]);
    }
    async function as<T extends Record<string,unknown>>(actor:string,sid:string,sql:string,values:unknown[]=[],aal='aal1',amr:unknown=[{method:'password'}]){
      await pg.exec('set role authenticated');
      try {
        await pg.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
          [actor,JSON.stringify({sub:actor,session_id:sid,aal,amr})]);
        return (await pg.query<T>(sql,values)).rows;
      }finally{await pg.exec('reset role');}
    }
    type Summary={number:number;invoice_cents:string;delivery_count:number;limit_cents:string|null};
    const financial='select public.get_departure_financial_summaries($1::uuid,$2::date) as v';
    const save='select public.save_departure_order($1::date,null,$2::jsonb,$3::uuid[])';
    const move="select public.move_delivery_to_next_departure($1::uuid,$2::uuid,$3::integer,'') as id";
    const orderA=[day,JSON.stringify({[ra]:1}),[da2,da]];
    const orderB=[day,JSON.stringify({[rb]:1}),[db2,db]];
    const ownA=(await as<{v:Summary[]}>(a,sa,financial,[a,day]))[0].v;
    const ownB=(await as<{v:Summary[]}>(b,sb,financial,[b,day]))[0].v;
    assert.equal(ownA[0].invoice_cents,'30000');
    assert.equal(ownB[0].invoice_cents,'90000');
    await assert.rejects(as(a,sa,financial,[b,day]),{code:'42501'});
    await assert.rejects(as(b,sb,financial,[a,day]),{code:'42501'});
    await assert.rejects(as(a,sb,financial,[a,day]),{code:'42501'});
    await assert.rejects(as(a,expired,financial,[a,day]),{code:'42501'});
    await assert.rejects(as(a,sa,financial,[a,day],'aal1',{method:'password'}),{code:'42501'});
    await assert.rejects(as(a,sa,financial,[a,day],'aal1',[{method:'password'},{method:'recovery'}]),{code:'42501'});
    await assert.rejects(as(a,sa,save,orderB),{code:'40001'});
    await assert.rejects(as(a,sa,save,[day,JSON.stringify({[ra]:1}),[da2,db]]),/sequência completa/);
    await assert.rejects(as(a,sa,move,[db,rb,1]),{code:'42501'});
    await assert.rejects(as(b,sb,move,[da,ra,1]),{code:'42501'});
    await as(a,sa,save,orderA);
    await as(b,sb,save,orderB);
    assert.deepEqual(await as(a,sa,'select delivery_ids from public.get_departure_orders()'),[{delivery_ids:[da2,da]}]);
    assert.deepEqual(await as(b,sb,'select delivery_ids from public.get_departure_orders()'),[{delivery_ids:[db2,db]}]);
    assert.deepEqual(await as(a,sb,'select delivery_ids from public.get_departure_orders()'),[]);
    assert.deepEqual(await as(a,expired,'select delivery_ids from public.get_departure_orders()'),[]);
    await assert.rejects(as(a,sa,save,orderA),{code:'40001'});
    assert.equal((await as<{v:Summary[]}>(manager,sm,financial,[b,day]))[0].v[0].invoice_cents,'90000');
    await pg.query("insert into auth.mfa_factors values($1,$2,'verified')",[randomUUID(),manager]);
    await assert.rejects(as(manager,sm,financial,[a,day]),{code:'42501'});
    await assert.rejects(as(manager,sm,move,[da,ra,2]),{code:'42501'});
    await assert.rejects(as(manager,sm,'select public.set_driver_cargo_limit($1::uuid,0,100000)',[a]),{code:'42501'});
    await assert.rejects(as(manager,sm,financial,[a,day],'aal2'),{code:'42501'});
    await pg.query("update auth.sessions set aal='aal2' where id=$1",[sm]);
    await as(manager,sm,'select public.set_driver_cargo_limit($1::uuid,0,100000)',[a],'aal2');
    assert.equal((await as<{v:Summary[]}>(manager,sm,financial,[a,day],'aal2'))[0].v[0].limit_cents,'100000');
    await assert.rejects(as(a,sa,'select public.set_driver_cargo_limit($1::uuid,0,100000)',[b]),{code:'42501'});
    const moved=await as<{id:string}>(a,sa,move,[da,ra,2]);
    assert.ok(moved[0].id);
    const after=(await as<{v:Summary[]}>(a,sa,financial,[a,day]))[0].v;
    assert.deepEqual(after.map(x=>[x.number,x.invoice_cents,x.delivery_count]),[[1,'20000',1],[2,'10000',1]]);
    assert.equal((await as<{v:Summary[]}>(b,sb,financial,[b,day]))[0].v[0].invoice_cents,'90000');
    assert.deepEqual(await as(a,sa,'select driver_id from public.delivery_departures'),[{driver_id:a}]);
    assert.deepEqual(await as(b,sb,'select driver_id from public.delivery_departures'),[]);
    assert.deepEqual(await as(b,sb,'select id from public.delivery_departure_requests'),[]);
    const aRoute=(await pg.query<{route_id:string}>('select route_id from public.deliveries where id=$1',[da])).rows[0].route_id;
    assert.notEqual(aRoute,ra);
    const aVersion=(await pg.query<{version:number}>('select version from public.routes where id=$1',[aRoute])).rows[0].version;
    await assert.rejects(as(b,sb,move,[da,aRoute,aVersion]),{code:'42501'});
    await pg.query("update auth.users set email='a-new@example.invalid',raw_app_meta_data=$2 where id=$1",
      [a,JSON.stringify({rotas_admin_action:{action:'edit',nonce:randomUUID()}})]);
    await assert.rejects(as(a,sa,financial,[a,day]),{code:'42501'});
    await assert.rejects(as(a,sa,move,[da,aRoute,aVersion]),{code:'42501'});
    await assert.rejects(as(a,sa,save,[day,JSON.stringify({[ra]:3}),[da2]]),{code:'42501'});
    assert.deepEqual(await as(a,sa,'select delivery_ids from public.get_departure_orders()'),[]);
    assert.deepEqual(await as(a,sa,'select id from public.delivery_departures'),[]);
    assert.deepEqual(await as(a,sa,'select id from public.delivery_departure_requests'),[]);
    await pg.query("insert into auth.sessions values($1,$2,'aal1',clock_timestamp(),null)",[fresh,a]);
    assert.equal((await as<{v:Summary[]}>(a,fresh,financial,[a,day]))[0].v.length,2);
    assert.deepEqual(await as(a,fresh,'select driver_id from public.delivery_departures'),[{driver_id:a}]);
    assert.deepEqual(await as(b,sb,'select delivery_ids from public.get_departure_orders()'),[{delivery_ids:[db2,db]}]);
    assert.equal((await pg.query<{n:number}>('select count(*)::int n from public.deliveries')).rows[0].n,4);
  }finally{await pg.close();}
});
