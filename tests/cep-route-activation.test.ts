import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

test('ativação recusa linhas pendentes, conflitantes ou RISCO e conserva o plano ativo', async () => {
  const pg = new PGlite();
  try {
    await pg.exec(`create role anon; create role authenticated; create schema auth; create schema private;
      create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
      create function public.is_manager() returns boolean language sql as $$ select auth.uid() is not null $$;
      create table private.cep_driver_plan_rows(plan_id uuid, driver_id uuid, route_metadata jsonb);
      create table private.cep_driver_active_plan(plan_id uuid);
      create function private.activate_cep_driver_plan_before_route_workbook(p_id uuid) returns void language plpgsql as $$
      begin delete from private.cep_driver_active_plan; insert into private.cep_driver_active_plan values (p_id); end $$;`);
    // Install only the activation function into this isolated in-memory fixture;
    // never execute the migration against a database in this test.
    const migration = await readFile(new URL('../supabase/migrations/20261204192646_cep_driver_route_workbook.sql', import.meta.url), 'utf8');
    const definition = migration.match(/create function public\.activate_cep_driver_plan\(p_id uuid\)[\s\S]*?end \$\$;/i)?.[0];
    assert.ok(definition);
    await pg.exec(definition);
    const actor=randomUUID(), previous=randomUUID(), plan=randomUUID(), driver=randomUUID();
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
    await pg.query('insert into private.cep_driver_active_plan values ($1)',[previous]);
    for (const [driverId, metadata] of [
      [null,{risk:false,selectedRoute:'1'}],
      [driver,{risk:false}],
      [driver,{risk:true,selectedRoute:'RISCO'}],
    ] as const) {
      await pg.query('delete from private.cep_driver_plan_rows');
      await pg.query('insert into private.cep_driver_plan_rows values ($1,$2,$3)',[plan,driverId,JSON.stringify(metadata)]);
      await assert.rejects(pg.query('select public.activate_cep_driver_plan($1)',[plan]),/pendentes|conflitantes|RISCO/i);
      assert.equal((await pg.query<{plan_id:string}>('select plan_id from private.cep_driver_active_plan')).rows[0].plan_id,previous);
    }
    await pg.query('update private.cep_driver_plan_rows set route_metadata=$1',[JSON.stringify({risk:false,selectedRoute:'1'})]);
    await pg.query('select public.activate_cep_driver_plan($1)',[plan]);
    assert.equal((await pg.query<{plan_id:string}>('select plan_id from private.cep_driver_active_plan')).rows[0].plan_id,plan);
  } finally { await pg.close(); }
});
