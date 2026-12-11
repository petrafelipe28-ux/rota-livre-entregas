import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { Workbook } from 'exceljs';
import { readRouteWorkbook } from '../src/lib/cep-driver-import';

test('códigos de perfis manuais e vínculos de nomes respeitam permissões e versões', async () => {
  const pg=new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create schema private; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table public.profiles(id uuid primary key,name text not null,role text not null,active boolean not null,created_at timestamptz not null default now());
      create table private.cep_driver_plans(id uuid primary key,actor uuid not null,total integer not null);
      create table private.cep_driver_plan_rows(plan_id uuid not null,line_number integer not null,driver_id uuid,route_metadata jsonb,cep text);
      create table private.cep_driver_route_changes(plan_id uuid,line_number integer,actor uuid,old_metadata jsonb,new_metadata jsonb,old_driver uuid,new_driver uuid);
      create function public.is_manager() returns boolean language sql stable security definer set search_path='' as $$
        select exists(select 1 from public.profiles where id=auth.uid() and role='manager' and active) $$;
      grant usage on schema public,auth to authenticated,anon; grant execute on function auth.uid() to authenticated;`);
    const manager=randomUUID(), driver=randomUUID(), duplicate=randomUUID(), other=randomUUID();
    await pg.query("insert into public.profiles(id,name,role,active) values ($1,'Gestora','manager',true),($2,'João Lima','driver',true)",[manager,driver]);
    await pg.exec(await readFile(new URL('../supabase/migrations/20261207195006_territorial_manual_drivers.sql',import.meta.url),'utf8'));
    await pg.query("insert into public.profiles(id,name,role,active) values ($1,'Outro','driver',true)",[other]);
    const initial=await pg.query<{profile_id:string;code_number:string}>('select * from private.territorial_driver_codes order by code_number');
    assert.equal(initial.rows.length,2);
    const before=initial.rows.find(row=>row.profile_id===driver)?.code_number;
    await pg.query('update public.profiles set active=false where id=$1',[driver]);
    await pg.query('update public.profiles set active=true where id=$1',[driver]);
    assert.equal((await pg.query<{code_number:string}>('select code_number from private.territorial_driver_codes where profile_id=$1',[driver])).rows[0].code_number,before);
    await pg.exec('set role authenticated');
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[manager]);
    const resolve=async(name:string)=>(await pg.query<{profile_id:string|null;status:string;driver_code:string|null}>('select * from public.resolve_territorial_driver_names($1::text[])',[[name]])).rows[0];
    assert.equal((await resolve('JOAO LIMA')).profile_id,driver);
    assert.equal((await resolve('Nome ausente')).status,'missing');
    await pg.query('select public.bind_territorial_driver_name($1,$2,$3)', ['Nome da planilha',driver,null]);
    const linked=await resolve('nome da PLANILHA');
    assert.equal(linked.profile_id,driver); assert.match(linked.driver_code!,/^MOT-\d+$/); assert.equal(linked.status,'linked');
    await pg.exec('reset role');
    const plan=randomUUID();
    await pg.query('insert into private.cep_driver_plans values ($1,$2,4)',[plan,manager]);
    const single={routes:['1'],routeDrivers:{'1':['Nome da planilha']},risk:false};
    const multi={routes:['2'],routeDrivers:{'2':['Nome da planilha','Nome pendente']},risk:false};
    const risk={routes:['RISCO'],routeDrivers:{risco:['Nome da planilha']},risk:true};
    for (const [line,metadata] of [[1,single],[2,single],[3,multi],[4,risk]] as const)
      await pg.query('insert into private.cep_driver_plan_rows(plan_id,line_number,driver_id,route_metadata,cep) values ($1,$2,null,$3,$4)',[plan,line,JSON.stringify(metadata),String(1000000+line).padStart(8,'0')]);
    await pg.exec('set role authenticated');
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[manager]);
    assert.equal((await pg.query<{count:number}>('select public.refresh_single_driver_territorial_plan($1) count',[plan])).rows[0].count,2);
    assert.equal((await pg.query<{count:number}>('select public.refresh_single_driver_territorial_plan($1) count',[plan])).rows[0].count,0);
    const queryMulti=()=>pg.query<{route_code:string;profile_id:string|null;priority:number;status:string}>('select * from public.list_territorial_route_drivers($1) where route_number=$2 order by priority',[plan,'2']);
    const beforeBinding=await queryMulti();
    assert.deepEqual(beforeBinding.rows.map(row=>[row.route_code,row.profile_id,row.priority,row.status]),[['RT-002',driver,1,'linked'],['RT-002',null,2,'missing']]);
    await pg.query('select public.bind_territorial_driver_name($1,$2,$3)', ['Nome pendente',other,null]);
    const multiDrivers=await queryMulti();
    assert.deepEqual(multiDrivers.rows.map(row=>[row.route_code,row.profile_id,row.priority]),[['RT-002',driver,1],['RT-002',other,2]]);
    assert.equal((await pg.query<{revision:number}>("select public.set_territorial_driver_day($1,'2026-12-10',0,true,10,250) revision",[driver])).rows[0].revision,1);
    await assert.rejects(pg.query("select public.set_territorial_driver_day($1,'2026-12-10',0,false,null,null)",[driver]),/alterada/i);
    assert.equal((await pg.query<{available:boolean}>("select * from public.get_territorial_driver_day($1,'2026-12-10')",[driver])).rows[0].available,true);
    await pg.query('select public.activate_territorial_base($1)',[plan]);
    const multiResult=(await pg.query<{result:{status:string;route_code:string;candidates:Array<{profile_id:string|null;available:boolean|null}>}}>("select public.inspect_territorial_cep('01000003','2026-12-10') result")).rows[0].result;
    assert.equal(multiResult.status,'ok');assert.equal(multiResult.route_code,'RT-002');
    assert.deepEqual(multiResult.candidates.map(candidate=>[candidate.profile_id,candidate.available]),[[driver,true],[other,null]]);
    assert.equal((await pg.query<{result:{status:string}}>("select public.inspect_territorial_cep('01000004','2026-12-10') result")).rows[0].result.status,'risk');
    await assert.rejects(pg.query('select public.bind_territorial_driver_name($1,$2,$3)', ['Nome da planilha',other,null]),/alterado/i);
    await assert.rejects(pg.query('select * from private.territorial_driver_codes'),/permission denied/i);
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[driver]);
    await assert.rejects(resolve('Nome da planilha'),/gestor/i);
    await assert.rejects(pg.query("select public.set_territorial_driver_day($1,'2026-12-10',1,true,10,250)",[driver]),/gestor/i);
    await assert.rejects(pg.query('select public.bind_territorial_driver_name($1,$2,$3)', ['Outro',driver,null]),/gestor/i);
    await pg.exec('reset role');
    assert.equal((await pg.query<{count:number}>('select count(*)::int count from private.cep_driver_plan_rows where driver_id=$1',[driver])).rows[0].count,2);
    assert.equal((await pg.query<{count:number}>('select count(*)::int count from private.cep_driver_route_changes')).rows[0].count,2);
    assert.equal((await pg.query<{count:number}>('select count(*)::int count from private.territorial_driver_alias_audit')).rows[0].count,2);
    assert.equal((await pg.query<{allowed:boolean}>("select has_function_privilege('anon','public.bind_territorial_driver_name(text,uuid,uuid)','execute') allowed")).rows[0].allowed,false);
    await pg.query("insert into public.profiles(id,name,role,active) values ($1,'JOAO LIMA','driver',true)",[duplicate]);
    await pg.exec('set role authenticated');
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[manager]);
    assert.equal((await resolve('João Lima')).status,'ambiguous');
    assert.equal((await resolve('Nome da planilha')).profile_id,driver);
    await pg.exec('reset role');
    assert.equal((await pg.query<{count:number}>('select count(*)::int count from public.profiles')).rows[0].count,4);
  } finally { await pg.close(); }
});

test('planilha original: vínculo aplica em lote sem tocar CEPs de outras rotas ou RISCO', async (t) => {
  const path=process.env.ROTAS_ORIGINAL_WORKBOOK;
  if(!path) {t.skip('Planilha original não fornecida.'); return;}
  const book=new Workbook();
  await book.xlsx.load((await readFile(path)) as unknown as Parameters<typeof book.xlsx.load>[0]);
  const imported=readRouteWorkbook(book); assert.ok(imported); assert.equal(imported.length,9050);
  const chosen=imported.find(row=>!row.risk && row.routes.length===1 && Object.values(row.routeDrivers)[0]?.length===1);
  assert.ok(chosen);
  const target=Object.values(chosen.routeDrivers)[0][0];
  const expected=imported.filter(row=>!row.risk && row.routes.length===1 && Object.values(row.routeDrivers)[0]?.length===1 && Object.values(row.routeDrivers)[0][0]===target).length;
  assert.ok(expected>0);
  const pg=new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create schema private; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create table public.profiles(id uuid primary key,name text not null,role text not null,active boolean not null,created_at timestamptz not null default now());
      create function public.is_manager() returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.profiles where id=auth.uid() and role='manager' and active) $$;
      create table private.cep_driver_plans(id uuid primary key,actor uuid not null,total integer not null);
      create table private.cep_driver_plan_rows(plan_id uuid not null,line_number integer not null,driver_id uuid,route_metadata jsonb,cep text);
      create table private.cep_driver_route_changes(plan_id uuid,line_number integer,actor uuid,old_metadata jsonb,new_metadata jsonb,old_driver uuid,new_driver uuid);
      grant usage on schema public,auth to authenticated;`);
    const manager=randomUUID(),driver=randomUUID(),plan=randomUUID();
    await pg.query("insert into public.profiles(id,name,role,active) values ($1,'Gestora de ensaio','manager',true),($2,$3,'driver',true)",[manager,driver,target]);
    await pg.exec(await readFile(new URL('../supabase/migrations/20261207195006_territorial_manual_drivers.sql',import.meta.url),'utf8'));
    await pg.query('insert into private.cep_driver_plans values ($1,$2,$3)',[plan,manager,imported.length]);
    for(let start=0;start<imported.length;start+=1000) {
      const rows=imported.slice(start,start+1000).map(({cep,...metadata},index)=>{void cep;return {line:start+index+1,metadata};});
      await pg.query('insert into private.cep_driver_plan_rows(plan_id,line_number,driver_id,route_metadata) select $1,x.line,null,x.metadata from jsonb_to_recordset($2::jsonb) as x(line integer,metadata jsonb)',[plan,JSON.stringify(rows)]);
    }
    await pg.exec('set role authenticated');
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[manager]);
    const actual=await pg.query<{count:number}>('select public.refresh_single_driver_territorial_plan($1) count',[plan]);
    assert.equal(actual.rows[0].count,expected);
    const assignments=await pg.query<{route_number:string;driver_name:string}>('select * from public.list_territorial_route_drivers($1)',[plan]);
    assert.equal(new Set(assignments.rows.map(row=>row.route_number)).size,14);
    assert.equal(new Set(assignments.rows.map(row=>row.driver_name.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('pt-BR'))).size,15);
    await pg.exec('reset role');
    assert.equal((await pg.query<{count:number}>('select count(*)::int count from private.cep_driver_plan_rows where driver_id=$1',[driver])).rows[0].count,expected);
    assert.equal((await pg.query<{count:number}>("select count(*)::int count from private.cep_driver_plan_rows where (route_metadata->>'risk')::boolean and driver_id is not null")).rows[0].count,0);
  } finally {await pg.close();}
});

test('ensaio da migration com rollback não instala objetos nem altera perfis', async () => {
  const pg=new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create schema private; create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create table public.profiles(id uuid primary key,name text not null,role text not null,active boolean not null,created_at timestamptz not null default now());
      create table private.cep_driver_plans(id uuid primary key,actor uuid,total integer);
      create table private.cep_driver_plan_rows(plan_id uuid,line_number integer,driver_id uuid,route_metadata jsonb,cep text);
      create function public.is_manager() returns boolean language sql stable as $$ select false $$;`);
    const driver=randomUUID();
    await pg.query("insert into public.profiles(id,name,role,active) values ($1,'Motorista de ensaio','driver',true)",[driver]);
    const migration=await readFile(new URL('../supabase/migrations/20261207195006_territorial_manual_drivers.sql',import.meta.url),'utf8');
    assert.match(migration,/commit;\s*$/i);
    await pg.exec(migration.replace(/commit;\s*$/i,'rollback;'));
    const result=await pg.query<{identity_table:string|null;profiles:number}>("select to_regclass('private.territorial_driver_codes')::text identity_table,(select count(*)::int from public.profiles) profiles");
    assert.deepEqual(result.rows,[{identity_table:null,profiles:1}]);
  } finally { await pg.close(); }
});
