import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Disposable in-memory PostgreSQL: no access to the connected Supabase project.
test('manager-only CEP-driver staging saves atomically with RLS', async () => {
  const pg = new PGlite();
  try {
    await pg.exec([
      'CREATE ROLE anon; CREATE ROLE authenticated;',
      'CREATE SCHEMA auth;',
      "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub',true),'')::uuid $$;",
      "CREATE TABLE public.profiles(id uuid PRIMARY KEY,name text NOT NULL,role text NOT NULL CHECK(role IN ('manager','driver')),active boolean NOT NULL DEFAULT true);",
      "CREATE FUNCTION public.is_manager() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$ SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='manager' AND active) $$;",
      'GRANT USAGE ON SCHEMA public,auth TO authenticated,anon;',
      'GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;',
      'GRANT SELECT ON public.profiles TO authenticated;',
    ].join('\n'));
    const ddl=await readFile(new URL(
      '../supabase/proposals/cep_driver_import_staging.sql',import.meta.url),'utf8');
    await pg.exec(ddl);
    const [manager,driver,inactive,outsider]=Array.from({length:4},()=>randomUUID());
    await pg.query(
      "INSERT INTO public.profiles(id,name,role,active) VALUES "+
      "($1,'Marina','manager',true),($2,'Ana Lima','driver',true),"+
      "($3,'Inactive','driver',false),($4,'Other','driver',true)",
      [manager,driver,inactive,outsider],
    );
    async function as<T extends Record<string,unknown>>(
      actor:string,sql:string,values:unknown[]=[],
    ) {
      await pg.exec('SET ROLE authenticated');
      try {
        await pg.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[actor]);
        return await pg.query<T>(sql,values);
      } finally { await pg.exec('RESET ROLE'); }
    }
    const rows=[
      {cep:'01001000',driver_id:driver},
      {cep:'01310930',driver_id:driver},
    ];
    const result=await as<{id:string}>(manager,
      "SELECT public.save_cep_driver_import($1::text,$2::jsonb) id",
      ['rotas.csv',JSON.stringify(rows)]);
    const id=result.rows[0].id;
    assert.match(id,/^[a-f0-9-]{36}$/i);
    const saved=await as<{cep:string;driver_name:string}>(manager,
      "SELECT cep,driver_name FROM public.cep_driver_import_rows "+
      "WHERE batch_id=$1 ORDER BY line_number",[id]);
    assert.deepEqual(saved.rows,[
      {cep:'01001000',driver_name:'Ana Lima'},
      {cep:'01310930',driver_name:'Ana Lima'},
    ]);
    const count=await pg.query<{total:number}>(
      'SELECT count(*)::int total FROM public.cep_driver_import_batches');
    assert.equal(count.rows[0].total,1);
    await assert.rejects(as(manager,
      "SELECT public.save_cep_driver_import($1::text,$2::jsonb)",
      ['invalid.csv',JSON.stringify([rows[0],{cep:'1234',driver_id:driver}])]),/CEP inválido/);
    await assert.rejects(as(manager,
      "SELECT public.save_cep_driver_import($1::text,$2::jsonb)",
      ['inactive.csv',JSON.stringify([{cep:'01001000',driver_id:inactive}])]),/Motorista não cadastrado ou inativo/);
    await assert.rejects(as(outsider,
      "SELECT public.save_cep_driver_import($1::text,$2::jsonb)",
      ['driver.csv',JSON.stringify(rows)]),/gestor/);
    const remaining=await pg.query<{total:number}>(
      'SELECT count(*)::int total FROM public.cep_driver_import_batches');
    assert.equal(remaining.rows[0].total,1);
    const privileges=await pg.query<{anon_select:boolean;anon_execute:boolean}>(
      "SELECT has_table_privilege('anon','public.cep_driver_import_rows','SELECT') anon_select,"+
      "has_function_privilege('anon','public.save_cep_driver_import(text,jsonb)','EXECUTE') anon_execute");
    assert.equal(privileges.rows[0].anon_select,false);
    assert.equal(privileges.rows[0].anon_execute,false);
  } finally { await pg.close(); }
});
