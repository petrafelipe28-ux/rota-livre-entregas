// This script refuses to run outside its temporary local cluster.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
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
    for(const file of (await readdir(folder)).filter(name=>/^(?:\d{12}|\d{14})_(?!.*revisada).+\.sql$/.test(name)).sort()) {
      if(file==='202611230012_first_departure_invoice_limit.sql') {
        // Production has the reviewed 012/013 financial implementation. This
        // checksum-pinned fixture is for this disposable cluster only.
        const fixture=await readFile(new URL('../tests/fixtures/012_013_v2_test_only.sql',import.meta.url),'utf8');
        assert.equal(createHash('sha256').update(fixture).digest('hex'),'c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9');
        const start=fixture.indexOf('create function private.departure_invoice_values('),end=fixture.lastIndexOf('\nDO $check$\n');
        assert.ok(start>0 && end>start);
        await full.unsafe(fixture.slice(start,end)).simple();
        continue;
      }
      const agenda=file==='20261202194056_next_day_selected_routes.sql';
      const cep=file==='20261202200343_cep_driver_resumable.sql';
      const rota=file==='20261204192646_cep_driver_route_workbook.sql';
      if(agenda) {
        const versions=await full`SELECT n.nspname,p.proname,md5(replace(pg_get_functiondef(p.oid),chr(13),'')) hash
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE
          (n.nspname='private' AND p.proname IN ('departure_invoice_values','guard_departure_capacity','lock_departure_financial_write','distribution_decision')) OR
          (n.nspname='public' AND p.proname IN ('create_route','approve_distribution','move_delivery_to_next_departure','move_planned_delivery','is_manager')) ORDER BY 1,2`;
        console.log('Hashes do catálogo local antes das migrations novas:',JSON.stringify(versions));
      }
      if(agenda || cep) {
        const name=agenda?'agenda-v2-preflight-readonly.sql':'cep-driver-preflight-readonly.sql';
        await full.unsafe(await readFile(new URL('./'+name,import.meta.url),'utf8')).simple();
      }
      if(rota) {
        const hashes=await full`SELECT n.nspname,p.proname,md5(replace(pg_get_functiondef(p.oid),chr(13),'')) hash FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE (n.nspname='public' AND p.proname IN ('append_cep_driver_chunk','activate_cep_driver_plan','begin_cep_driver_plan','get_cep_driver_plan_progress','find_cep_driver_plan')) OR (n.nspname='private' AND p.proname IN ('distribution_decision','distribution_decision_before_cep_driver')) ORDER BY n.nspname,p.proname`;
        console.log('Hashes locais antes da extensão ROTA:',JSON.stringify(hashes));
        await full.unsafe(await readFile(new URL('./rota-xlsx-preflight-readonly.sql',import.meta.url),'utf8')).simple();
      }
      const ddl=await readFile(new URL(file,folder),'utf8');
      await full.unsafe(ddl).simple();
      if(cep) {
        const catalog=await full.unsafe(await readFile(new URL('./reconciliacao-agenda-cep-readonly.sql',import.meta.url),'utf8'));
        console.log('CATALOGO_RECONCILIACAO='+JSON.stringify(catalog[0].catalog));
      }
      if(rota) await full.unsafe(await readFile(new URL('./rota-xlsx-postflight-readonly.sql',import.meta.url),'utf8')).simple();
      if(agenda || cep) {
        const name=agenda?'agenda-v2-postflight-readonly.sql':'cep-driver-postflight-readonly.sql';
        await full.unsafe(await readFile(new URL('./'+name,import.meta.url),'utf8')).simple();
      }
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
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    const [created]=await full`SELECT public.create_route('Teste local','Centro','2026-12-10'::date,${fullDriver},NULL) id`;
    const [unit]=await full`SELECT public.assign_next_day_unit(NULL,'Unidade local',ARRAY[${created.id}::uuid],${full.json({[created.id]:1})}) id`;
    await full.unsafe('RESET ROLE');
    const stop=randomUUID();
    await full`INSERT INTO public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount)
      VALUES(${stop},${created.id},1,'Teste local','Rua local','01001000','São Paulo','SP','local-1','local-1',10)`;
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullDriver},false)`;
    await assert.rejects(full`SELECT public.create_next_day_selected_routes(${fullDriver},'2026-12-10'::date,${unit.id},ARRAY[${stop}::uuid],${full.json({[created.id]:2})})`,/gestor/i);
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    const [moved]=await full`SELECT public.create_next_day_selected_routes(${fullDriver},'2026-12-10'::date,${unit.id},ARRAY[${stop}::uuid],${full.json({[created.id]:2})}) result`;
    assert.equal(moved.result.count,1);
    await assert.rejects(full`SELECT public.create_next_day_selected_routes(${fullDriver},'2026-12-10'::date,${unit.id},ARRAY[${stop}::uuid],${full.json({[created.id]:2})})`);
    await full.unsafe('RESET ROLE');
    const [movedRow]=await full`SELECT d.id,r.planned_date::text AS planned_day,r.driver_id FROM public.deliveries d JOIN public.routes r ON r.id=d.route_id WHERE d.id=${stop}`;
    assert.equal(movedRow.id,stop);assert.equal(movedRow.planned_day,'2026-12-11');assert.equal(movedRow.driver_id,fullDriver);
    console.log('PostgreSQL local: transferência da Agenda V2 preserva entrega e recusa repetição e motorista não autorizado.');
    const routePlan=randomUUID();
    const metadata={routes:['1','2'],routeDrivers:{'1':['Nome não cadastrado','Outro motorista'],'2':['Segundo']},driverNames:['Nome não cadastrado','Outro motorista','Segundo'],lines:[2,3],risk:false,errors:['conflito']};
    const risk={routes:['RISCO'],routeDrivers:{},driverNames:[],lines:[4],risk:true,errors:[]};
    const oneRoute={routes:['1'],routeDrivers:{'1':['Nome não cadastrado','Outro motorista']},driverNames:['Nome não cadastrado','Outro motorista'],lines:[5],risk:false,errors:[]};
    const routeRows=[{cep:'07000001',driver_id:null,route_metadata:metadata},{cep:'07000002',driver_id:null,route_metadata:risk},{cep:'07000003',driver_id:null,route_metadata:oneRoute}];
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    await full`SELECT public.begin_cep_driver_plan(${routePlan},'rotas-originais.xlsx',${'e'.repeat(64)},'ROTA',3)`;
    assert.equal((await full`SELECT public.append_cep_driver_chunk(${routePlan},0,${full.json(routeRows)}) confirmed`)[0].confirmed,3);
    assert.equal((await full`SELECT public.append_cep_driver_chunk(${routePlan},0,${full.json(routeRows)}) confirmed`)[0].confirmed,3);
    const listed=await full`SELECT * FROM public.read_cep_route_plan(${routePlan},0)`;
    assert.equal(listed[0].driver_id,null);assert.deepEqual(listed[0].route_metadata.routeDrivers['1'],['Nome não cadastrado','Outro motorista']);
    await assert.rejects(full`SELECT public.activate_cep_driver_plan(${routePlan})`,/pendentes|conflitantes|RISCO/i);
    await full`SELECT set_config('request.jwt.claim.sub',${fullDriver},false)`;
    await assert.rejects(full`SELECT public.resolve_cep_route_row(${routePlan},1,'1',${fullDriver},${full.json(metadata)})`,/gestor/i);
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    await assert.rejects(full`SELECT public.resolve_cep_route_row(${routePlan},2,'RISCO',${fullDriver},${full.json(risk)})`,/RISCO/i);
    assert.equal((await full`SELECT public.resolve_cep_route_group(${routePlan},'1',${fullDriver}) count`)[0].count,1);
    assert.equal((await full`SELECT public.resolve_cep_route_group(${routePlan},'1',${fullDriver}) count`)[0].count,0);
    await assert.rejects(full`SELECT public.activate_cep_driver_plan(${routePlan})`,/pendentes|conflitantes|RISCO/i);
    await full`SELECT public.resolve_cep_route_row(${routePlan},1,'1',${fullDriver},${full.json(metadata)})`;
    await assert.rejects(full`SELECT public.resolve_cep_route_row(${routePlan},1,'1',${fullDriver},${full.json(metadata)})`,/alterado/i);
    const reviewed=(await full`SELECT route_metadata FROM public.read_cep_route_plan(${routePlan},0) WHERE line_number=1`)[0].route_metadata;
    await full`SELECT public.resolve_cep_route_row(${routePlan},1,'1',${fullDriver},${full.json(reviewed)})`;
    await assert.rejects(full`SELECT public.resolve_cep_route_row(${routePlan},1,'1',${fullDriver},${full.json(reviewed)})`,/alterado/i);
    // RISCO remains pending even after the other rows are reviewed.
    await assert.rejects(full`SELECT public.activate_cep_driver_plan(${routePlan})`,/pendentes|conflitantes|RISCO/i);
    await full.unsafe('RESET ROLE');
    assert.equal((await full`SELECT plan_id FROM private.cep_driver_active_plan`)[0].plan_id,fullPlan);
    assert.equal(Number((await full`SELECT count(*) count FROM private.cep_driver_route_changes WHERE plan_id=${routePlan}`)[0].count),3);
    console.log('PostgreSQL local: rotas pendentes, repetição idempotente, risco, autorização e auditoria conferidos.');
    const largeRoutePlan=randomUUID();
    const singleRoute={routes:['1'],routeDrivers:{'1':['Motorista não cadastrado']},driverNames:['Motorista não cadastrado'],lines:[2],risk:false,errors:[]};
    await full.unsafe('SET ROLE authenticated');
    await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
    await full`SELECT public.begin_cep_driver_plan(${largeRoutePlan},'rotas-50000.xlsx',${'f'.repeat(64)},'ROTA',50000)`;
    for(let chunk=0;chunk<50;chunk++) {
      const data=Array.from({length:1000},(_,i)=>({cep:String(7000000+chunk*1000+i).padStart(8,'0'),driver_id:null,route_metadata:singleRoute}));
      assert.equal((await full`SELECT public.append_cep_driver_chunk(${largeRoutePlan},${chunk},${full.json(data)}) confirmed`)[0].confirmed,(chunk+1)*1000);
    }
    const progress=(await full`SELECT public.get_cep_driver_plan_progress(${largeRoutePlan}) progress`)[0].progress;
    assert.equal(progress.confirmed,50000);assert.equal(progress.chunks.length,50);
    await full.unsafe('RESET ROLE');
    console.log('PostgreSQL local: 50.000 CEPs com rotas pendentes gravados e confirmados em 50 lotes.');
    if(process.env.ROTAS_ORIGINAL_WORKBOOK) {
      const {default:Excel}=await import('exceljs');
      const importedModule=await import('../src/lib/cep-driver-import.ts');
      const readRouteWorkbook=importedModule.readRouteWorkbook ?? importedModule.default.readRouteWorkbook;
      const original=await readFile(process.env.ROTAS_ORIGINAL_WORKBOOK), digest=createHash('sha256').update(original).digest('hex');
      const workbook=new Excel.Workbook();await workbook.xlsx.load(original);
      const imported=readRouteWorkbook(workbook);assert.ok(imported);
      const rows=imported.map(({cep,...route_metadata})=>({cep,driver_id:null,route_metadata}));
      assert.equal(rows.length,9050);assert.equal(imported.reduce((sum,row)=>sum+row.lines.length,0),9054);
      const originalPlan=randomUUID(),sourceHash=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
      await full.unsafe('SET ROLE authenticated');
      await full`SELECT set_config('request.jwt.claim.sub',${fullManager},false)`;
      await full`SELECT public.begin_cep_driver_plan(${originalPlan},'ROTA.xlsx',${sourceHash},'ROTA',${rows.length})`;
      for(let start=0;start<rows.length;start+=1000) {
        const data=rows.slice(start,start+1000);
        assert.equal((await full`SELECT public.append_cep_driver_chunk(${originalPlan},${start/1000},${full.json(data)}) confirmed`)[0].confirmed,start+data.length);
      }
      const progress=(await full`SELECT public.get_cep_driver_plan_progress(${originalPlan}) progress`)[0].progress;
      assert.equal(progress.confirmed,9050);assert.equal(progress.chunks.length,10);
      await full.unsafe('RESET ROLE');
      assert.equal(Number((await full`SELECT count(*) count FROM private.cep_driver_plan_rows WHERE plan_id=${originalPlan} AND driver_id IS NULL`)[0].count),9050);
      assert.equal(Number((await full`SELECT count(*) count FROM private.cep_driver_plan_rows WHERE plan_id=${originalPlan} AND (route_metadata->>'risk')::boolean`)[0].count),1);
      assert.equal(createHash('sha256').update(await readFile(process.env.ROTAS_ORIGINAL_WORKBOOK)).digest('hex'),digest);
      console.log('PostgreSQL local: ROTA.xlsx original gravada em 10 lotes, com 9.050 CEPs pendentes e um RISCO; arquivo preservado.');
    }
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
