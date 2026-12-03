import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';

test('lotes persistem, retomam e recusam reenvio diferente no banco isolado',async()=>{
  const pg=new PGlite();
  try {
    await pg.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth; CREATE SCHEMA private;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE TABLE public.profiles(id uuid PRIMARY KEY,name text,role text,active boolean);
      CREATE FUNCTION public.is_manager() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='manager' AND active) $$;
      CREATE FUNCTION private.distribution_decision(jsonb,date,uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{"reason":"no_coverage"}'::jsonb $$;
      CREATE FUNCTION public.approve_distribution(uuid,integer) RETURNS void LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(20261118,5); END $$;
      GRANT USAGE ON SCHEMA public,auth TO authenticated;`);
    await pg.exec(await readFile(new URL('../supabase/proposals/cep_driver_resumable.sql',import.meta.url),'utf8'));
    const manager=randomUUID(),driver=randomUUID(),other=randomUUID();
    await pg.query("INSERT INTO public.profiles VALUES ($1,'Gestor','manager',true),($2,'Motorista','driver',true),($3,'Outro','driver',true)",[manager,driver,other]);
    await pg.exec('SET ROLE authenticated');
    await pg.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[manager]);
    const invalidId=randomUUID();
    await pg.query('SELECT public.begin_cep_driver_plan($1,$2,$3,$4,$5)',[invalidId,'invalid.xlsx','b'.repeat(64),'Dados',2]);
    const same=await pg.query<{id:string}>('SELECT public.begin_cep_driver_plan($1,$2,$3,$4,$5) id',[randomUUID(),'invalid.xlsx','b'.repeat(64),'Dados',2]);
    assert.equal(same.rows[0].id,invalidId);
    await assert.rejects(pg.query('SELECT public.append_cep_driver_chunk($1,0,$2::jsonb)',[invalidId,JSON.stringify([
      {cep:'07000001',driver_id:driver},{cep:'07000002',driver_id:randomUUID()},
    ])]),/Motorista/);
    const empty=await pg.query<{progress:{confirmed:number}}>('SELECT public.get_cep_driver_plan_progress($1) progress',[invalidId]);
    assert.equal(empty.rows[0].progress.confirmed,0);
    for(const total of [1000,5000,10000,50000]) {
      const id=randomUUID();
      await pg.query('SELECT public.begin_cep_driver_plan($1,$2,$3,$4,$5)',[id,'teste.xlsx','a'.repeat(64),'Dados',total]);
      for(let start=0;start<total;start+=1000) {
        const rows=Array.from({length:Math.min(1000,total-start)},(_,i)=>({cep:String(start+i+7000000).padStart(8,'0'),driver_id:driver}));
        const params=[id,start/1000,JSON.stringify(rows)];
        const saved=await pg.query<{confirmed:number}>('SELECT public.append_cep_driver_chunk($1,$2,$3::jsonb) confirmed',params);
        assert.equal(saved.rows[0].confirmed,start+rows.length);
        if(start===0) {
          const replay=await pg.query<{confirmed:number}>('SELECT public.append_cep_driver_chunk($1,$2,$3::jsonb) confirmed',params);
          assert.equal(replay.rows[0].confirmed,rows.length);
          rows[0].cep='99999999';
          await assert.rejects(pg.query('SELECT public.append_cep_driver_chunk($1,$2,$3::jsonb)',[id,0,JSON.stringify(rows)]),/outros dados/);
        }
      }
      const progress=await pg.query<{progress:{confirmed:number;total:number;chunks:number[]}}>('SELECT public.get_cep_driver_plan_progress($1) progress',[id]);
      assert.equal(progress.rows[0].progress.confirmed,total);
      assert.equal(progress.rows[0].progress.chunks.length,Math.ceil(total/1000));
      const first=await pg.query<{cep:string;driver_id:string}>('SELECT cep,driver_id FROM public.read_cep_driver_plan($1,0)',[id]);
      assert.equal(first.rows[0].cep,'07000000');
      await pg.query('SELECT public.update_cep_driver_plan_row($1,1,$2,$3,$4,$3)',[id,'07000000',driver,'99000000']);
      await assert.rejects(pg.query('SELECT public.update_cep_driver_plan_row($1,1,$2,$3,$4,$3)',[id,'07000000',driver,'99000001']),/alterado/);
      const updated=await pg.query<{cep:string}>('SELECT cep FROM public.read_cep_driver_plan($1,0)',[id]);
      assert.equal(updated.rows[0].cep,'99000000');
      await pg.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[other]);
      await assert.rejects(pg.query('SELECT public.get_cep_driver_plan_progress($1)',[id]),/gestor/);
      await pg.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[manager]);
    }
  } finally {await pg.close();}
});
