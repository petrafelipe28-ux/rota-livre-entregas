// This script refuses to run outside its temporary local cluster.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
const {default:postgres}=await import(process.env.ROTAS_POSTGRES_JS);
const sql=postgres({host:'127.0.0.1',port:55481,database:'postgres',username:'postgres',password:process.env.ROTAS_LAB_PASSWORD,max:4,onnotice:()=>{}});
try {
  assert.equal((await sql`show cluster_name`)[0].cluster_name,'rotas_cep_driver_lab');
  await sql.unsafe('CREATE DATABASE rotas_full_install');
  const full=postgres({host:'127.0.0.1',port:55481,database:'rotas_full_install',username:'postgres',password:process.env.ROTAS_LAB_PASSWORD,max:1,onnotice:()=>{}});
  try {
    await full.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE SCHEMA storage;
      CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      GRANT USAGE ON SCHEMA public,auth,storage TO authenticated,anon;
      CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;`).simple();
    const folder=new URL('../supabase/migrations/',import.meta.url);
    for(const file of (await readdir(folder)).filter(name=>name.endsWith('.sql')).sort()) {
      const ddl=await readFile(new URL(file,folder),'utf8');
      await full.unsafe(ddl).simple();
    }
    assert.equal((await full`SELECT to_regprocedure('public.append_cep_driver_chunk(uuid,integer,jsonb)') IS NOT NULL installed`)[0].installed,true);
    assert.equal((await full`SELECT relrowsecurity FROM pg_class WHERE oid='private.cep_driver_plan_rows'::regclass`)[0].relrowsecurity,true);
    const security=await full`SELECT has_function_privilege('anon','public.append_cep_driver_chunk(uuid,integer,jsonb)','execute') anon_execute,
      has_function_privilege('authenticated','public.append_cep_driver_chunk(uuid,integer,jsonb)','execute') authenticated_execute,
      has_table_privilege('authenticated','private.cep_driver_plan_rows','select') direct_select`;
    assert.deepEqual({...security[0]},{anon_execute:false,authenticated_execute:true,direct_select:false});
    const fullManager=randomUUID(),fullDriver=randomUUID(),fullPlan=randomUUID();
    await full`INSERT INTO auth.users(id,email) VALUES (${fullManager},${fullManager+'@test.invalid'}),(${fullDriver},${fullDriver+'@test.invalid'})`;
    await full`UPDATE public.profiles SET role='manager' WHERE id=${fullManager}`;
    await full`INSERT INTO private.distribution_addresses(cep,state,city,address,district,lat,lng)
      VALUES ('07000001','SP','guarulhos','rua de teste, 10','centro',-23.46,-46.53)`;
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    const coverage={driver_id:fullDriver,name:'Teste isolado',city:'Guarulhos',state:'SP',district:null,
      first_cep:'07000001',last_cep:'07000001',valid_from:'2026-11-01',valid_until:'2026-11-30',active:true};
    await full`SELECT public.save_delivery_coverage(NULL,NULL,${full.json(coverage)})`;
    await full`SELECT public.begin_cep_driver_plan(${fullPlan},'real-test.xlsx',${'d'.repeat(64)},'Dados',1)`;
    await full`SELECT public.append_cep_driver_chunk(${fullPlan},0,${full.json([{cep:'07000001',driver_id:fullDriver}])})`;
    await full`SELECT public.activate_cep_driver_plan(${fullPlan})`;
    await full.unsafe('RESET ROLE');
    const payload={postal_code:'07000001',city:'Guarulhos',state:'SP',address:'Rua de Teste, 10',district:'Centro'};
    const [auto]=await full`SELECT private.distribution_decision(${full.json(payload)},'2026-11-18'::date,NULL) result`;
    assert.equal(auto.result.reason,'automatic');assert.equal(auto.result.driver_id,fullDriver);
    assert.equal(auto.result.cep_driver_plan_id,fullPlan);assert.equal(auto.result.lat,-23.46);
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    const source=[{row:{...payload,delivery_reference:'ref-local',order_number:'ref-local',customer:'Teste isolado',invoice_amount:10,order_amount:10,notes:''},source:{fields:{CEP:'07000001'}}}];
    const [prepared]=await full`SELECT public.prepare_distribution('2026-11-18'::date,${full.json(source)}) id`;
    await full`SELECT set_config('request.jwt.claim.sub',${fullDriver},false)`;
    await assert.rejects(full`SELECT public.approve_distribution(${prepared.id},1)`,/gestor|acesso/i);
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    await full`SELECT public.approve_distribution(${prepared.id},1)`;
    await full.unsafe('RESET ROLE');
    const [delivered]=await full`SELECT r.driver_id,d.postal_code,d.lat,d.lng,d.address_verified FROM public.distribution_items i
      JOIN public.deliveries d ON d.id=i.delivery_id JOIN public.routes r ON r.id=d.route_id WHERE i.batch_id=${prepared.id}`;
    assert.equal(delivered.driver_id,fullDriver);assert.equal(delivered.postal_code,'07000001');
    assert.equal(delivered.lat,-23.46);assert.equal(delivered.lng,-46.53);assert.equal(delivered.address_verified,true);
    console.log('PostgreSQL local: distribuição aprovada com motorista e coordenadas conferidas; motorista não aprova lote.');
    console.log('PostgreSQL local: sequência completa de migrations instalada com RLS.');
  } finally {await full.end();}
  await sql.unsafe(`CREATE SCHEMA auth; CREATE SCHEMA private;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY,name text,role text,active boolean);
    CREATE FUNCTION public.is_manager() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='manager' AND active) $$;
    CREATE FUNCTION private.distribution_decision(jsonb,date,uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT jsonb_build_object('reason','automatic','driver_id',$1->>'test_driver') $$;
    CREATE FUNCTION public.approve_distribution(uuid,integer) RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(20261118,5); END $$;
    GRANT USAGE ON SCHEMA public,auth TO authenticated;`).simple();
  for (const name of ['20261202200343_cep_driver_resumable.sql']) {
    const migration=await readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
    await sql.begin(tx=>tx.unsafe(migration.replace(/^BEGIN;$/m,'').replace(/^COMMIT;$/m,'')).simple());
  }
  const manager=randomUUID(),driver=randomUUID(),outsider=randomUUID();
  await sql`INSERT INTO public.profiles VALUES (${manager},'Gestor','manager',true),(${driver},'Motorista','driver',true),(${outsider},'Outro','driver',true)`;
  const act=(user,fn)=>sql.begin(async tx=>{await tx.unsafe('SET LOCAL ROLE authenticated');await tx`SELECT set_config('request.jwt.claim.sub',${user},true)`;return fn(tx);});
  const begin=id=>act(manager,async tx=>(await tx`SELECT public.begin_cep_driver_plan(${id},'concurrent.xlsx',${'c'.repeat(64)},'Dados',2000) id`)[0].id);
  const [a,b]=await Promise.all([begin(randomUUID()),begin(randomUUID())]);
  assert.equal(a,b);
  const rows=Array.from({length:1000},(_,i)=>({cep:String(7000000+i).padStart(8,'0'),driver_id:driver}));
  const send=(index,values)=>act(manager,async tx=>(await tx`SELECT public.append_cep_driver_chunk(${a},${index},${tx.json(values)}) n`)[0].n);
  assert.deepEqual(await Promise.all([send(0,rows),send(0,rows)]),[1000,1000]);
  await assert.rejects(send(0,[{...rows[0],cep:'99000000'},...rows.slice(1)]),/outros dados/);
  await assert.rejects(send(1,rows),/unique|duplicate/i);
  const progress=await act(manager,async tx=>(await tx`SELECT public.get_cep_driver_plan_progress(${a}) result`)[0].result);
  assert.equal(progress.confirmed,1000);assert.deepEqual(progress.chunks,[0]);
  const second=rows.map((row,i)=>({...row,cep:String(7001000+i).padStart(8,'0')}));
  assert.equal(await send(1,second),2000);
  // The same lock is held by the existing distribution approval. An activation
  // must wait until that transaction finishes before it can alter decisions.
  const approval=await sql.reserve(), activation=await sql.reserve();
  try {
    await approval.unsafe('BEGIN');
    await approval`SELECT pg_advisory_xact_lock(20261118,5)`;
    const [{pid:approvalPid}]=await approval`SELECT pg_backend_pid() pid`;
    const [{pid:activationPid}]=await activation`SELECT pg_backend_pid() pid`;
    await activation.unsafe('BEGIN');
    await activation.unsafe('SET LOCAL ROLE authenticated');
    await activation`SELECT set_config('request.jwt.claim.sub',${manager},true)`;
    const pending=activation`SELECT public.activate_cep_driver_plan(${a})`.then(()=>undefined);
    const started=Date.now();
    while (!(await sql`SELECT ${approvalPid}::int=ANY(pg_blocking_pids(${activationPid})) waiting`)[0].waiting) {
      if(Date.now()-started>5000) throw new Error('Ativação não esperou a aprovação.');
      await sleep(20);
    }
    await approval.unsafe('COMMIT');
    await pending;
    await activation.unsafe('COMMIT');
  } finally {
    await approval.unsafe('ROLLBACK').catch(()=>{});
    approval.release();activation.release();
  }
  await act(manager,tx=>tx`SELECT public.activate_cep_driver_plan(${a})`);
  const compatible=(await sql`SELECT private.distribution_decision(${sql.json({postal_code:rows[0].cep,test_driver:driver})},CURRENT_DATE,NULL) result`)[0].result;
  const conflicting=(await sql`SELECT private.distribution_decision(${sql.json({postal_code:rows[0].cep,test_driver:outsider})},CURRENT_DATE,NULL) result`)[0].result;
  assert.equal(compatible.reason,'automatic');assert.equal(conflicting.reason,'cep_driver_review');
  await assert.rejects(act(outsider,tx=>tx`SELECT public.get_cep_driver_plan_progress(${a})`),/gestor/);
  assert.equal((await sql`SELECT count(*)::int n FROM private.cep_driver_plan_rows WHERE plan_id=${a}`)[0].n,2000);
  for(const total of [1000,5000,10000,50000]) {
    const id=randomUUID(),hash=total.toString(16).padStart(64,'0');
    await act(manager,tx=>tx`SELECT public.begin_cep_driver_plan(${id},'volume.xlsx',${hash},'Dados',${total})`);
    for(let start=0;start<total;start+=1000) {
      const values=Array.from({length:Math.min(1000,total-start)},(_,i)=>({cep:String(7000000+start+i).padStart(8,'0'),driver_id:driver}));
      await act(manager,tx=>tx`SELECT public.append_cep_driver_chunk(${id},${start/1000},${tx.json(values)})`);
    }
    const saved=await act(manager,async tx=>(await tx`SELECT public.get_cep_driver_plan_progress(${id}) progress`)[0].progress);
    assert.equal(saved.confirmed,total);
    console.log(`PostgreSQL local: ${total} registros confirmados.`);
  }
  console.log('PostgreSQL real: criação concorrente, reenvio concorrente, divergência, rollback e autorização passaram.');
} finally {await sql.end();}
