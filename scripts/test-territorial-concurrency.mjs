// Only connects to the explicitly named disposable local cluster.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';

const {default:postgres}=await import(process.env.ROTAS_TERRITORIAL_POSTGRES_JS);
const options={host:'127.0.0.1',port:55483,database:'postgres',username:'postgres',password:process.env.ROTAS_TERRITORIAL_TEST_PASSWORD,onnotice:()=>{}};
const sql=postgres({...options,max:1});
const pool=postgres({...options,max:4});
try {
  assert.equal((await sql`show cluster_name`)[0].cluster_name,'rotas_territorial_concurrency_lab');
  await sql.unsafe(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema public,auth,storage to authenticated,anon;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;`).simple();
  const folder=new URL('../supabase/migrations/',import.meta.url);
  const files=(await readdir(folder)).filter(name=>/^(?:\d{12}|\d{14})_(?!.*revisada).+\.sql$/.test(name)).sort();
  for(const file of files) {
    if(file==='20261204192646_cep_driver_route_workbook.sql') continue;
    if(file==='202611230012_first_departure_invoice_limit.sql') {
      const fixture=await readFile(new URL('../tests/fixtures/012_013_v2_test_only.sql',import.meta.url),'utf8');
      assert.equal(createHash('sha256').update(fixture).digest('hex'),'c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9');
      const start=fixture.indexOf('create function private.departure_invoice_values('),end=fixture.lastIndexOf('\nDO $check$\n');
      assert.ok(start>0 && end>start);
      await sql.unsafe(fixture.slice(start,end)).simple();
      continue;
    }
    if(file==='20261207195006_territorial_manual_drivers.sql') {
      // Only reconstruct the already-installed route-workbook schema in this
      // temporary database; the prohibited migration is never executed.
      await sql.unsafe(`alter table private.cep_driver_plan_rows alter column driver_id drop not null;
        alter table private.cep_driver_plan_rows add column route_metadata jsonb;
        create table private.cep_driver_route_changes(plan_id uuid,line_number integer,actor uuid,old_metadata jsonb,new_metadata jsonb,old_driver uuid,new_driver uuid);`).simple();
    }
    await sql.unsafe(await readFile(new URL(file,folder),'utf8')).simple();
  }
  const manager=randomUUID(),driver=randomUUID(),plan=randomUUID();
  await sql`insert into auth.users(id,email) values (${manager},${manager+'@test.invalid'}),(${driver},${driver+'@test.invalid'})`;
  await sql`update public.profiles set role='manager' where id=${manager}`;
  await sql`update public.profiles set name='Motorista de ensaio' where id=${driver}`;
  await sql`insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
    values('09009000','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`;
  const metadata={routes:['1'],routeDrivers:{'1':['Motorista de ensaio']},driverNames:['Motorista de ensaio'],lines:[2],risk:false,errors:[]};
  const act=(fn)=>pool.begin(async tx=>{
    await tx.unsafe('set local role authenticated');
    await tx`select set_config('request.jwt.claim.sub',${manager},true)`;
    return fn(tx);
  });
  await act(tx=>tx`select public.begin_cep_driver_plan(${plan},'teste.xlsx',${'c'.repeat(64)},'ROTA',1)`);
  await sql`insert into private.cep_driver_plan_rows(plan_id,line_number,cep,driver_id,route_metadata)
    values(${plan},1,'09009000',null,${sql.json(metadata)})`;
  await act(tx=>tx`select public.activate_territorial_base(${plan})`);
  await act(tx=>tx`select public.set_territorial_driver_day(${driver},'2026-11-18',0,true,1,100)`);
  const input=(reference)=>[{row:{delivery_reference:reference,order_number:reference,customer:'Teste isolado',address:'Rua de Teste, 10',district:'Centro',city:'Guarulhos',state:'SP',postal_code:'09009000',invoice_amount:10,volumes:1,weight:10},source:{fields:{}}}];
  const [first]=await act(tx=>tx`select public.prepare_distribution('2026-11-18',${tx.json(input('concurrent-a'))}) id`);
  const [second]=await act(tx=>tx`select public.prepare_distribution('2026-11-18',${tx.json(input('concurrent-b'))}) id`);
  const results=await Promise.allSettled([
    act(tx=>tx`select public.approve_distribution(${first.id},1)`),
    act(tx=>tx`select public.approve_distribution(${second.id},1)`),
  ]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  const failed=results.find(result=>result.status==='rejected');
  assert.match(String(failed.reason),/mudou|recalcule/i);
  assert.equal(Number((await sql`select count(*) count from public.deliveries where delivery_reference in ('concurrent-a','concurrent-b')`)[0].count),1);
  console.log('Concorrência local: uma aprovação gravada; a segunda foi recusada após revalidar a capacidade.');
  await act(tx=>tx`select public.set_territorial_driver_day(${driver},'2026-11-19',0,true,100,1000)`);
  await act(tx=>tx`select public.set_driver_cargo_limit(${driver},0,1000)`);
  const [financialFirst]=await act(tx=>tx`select public.prepare_distribution('2026-11-19',${tx.json(input('financial-concurrent-a'))}) id`);
  const [financialSecond]=await act(tx=>tx`select public.prepare_distribution('2026-11-19',${tx.json(input('financial-concurrent-b'))}) id`);
  const financialResults=await Promise.allSettled([
    act(tx=>tx`select public.approve_distribution(${financialFirst.id},1)`),
    act(tx=>tx`select public.approve_distribution(${financialSecond.id},1)`),
  ]);
  assert.equal(financialResults.filter(result=>result.status==='fulfilled').length,2);
  const totals=await sql`select coalesce(r.departure_id::text,'first') wave,sum(d.invoice_amount) total
    from public.deliveries d join public.routes r on r.id=d.route_id
    where d.delivery_reference in ('financial-concurrent-a','financial-concurrent-b') group by 1`;
  assert.equal(totals.length,2);
  assert.ok(totals.every(row=>Number(row.total)<=10));
  console.log('Concorrência local: duas aprovações respeitaram o limite financeiro em saídas distintas.');
} finally {await pool.end();await sql.end();}
