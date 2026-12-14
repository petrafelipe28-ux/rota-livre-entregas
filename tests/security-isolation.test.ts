import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

// Database is disposable, and every identity and operational record is synthetic.
// The production-pinned installers must not be run here: load the exact relevant
// statements from their versioned source, over the real base RLS migrations.
test('hardening: isolamento de dois motoristas, documentos, MFA e sessões de recuperação', async () => {
  const pg = new PGlite();
  const read = (path:string)=>readFile(new URL('../supabase/'+path,import.meta.url),'utf8');
  const a=randomUUID(),b=randomUUID(),manager=randomUUID();
  const sa=randomUUID(),sb=randomUUID(),sm=randomUUID(),fresh=randomUUID();
  const ra=randomUUID(),rb=randomUUID(),da=randomUUID(),db=randomUUID();
  try {
    await pg.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create schema storage; create schema private;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',raw_app_meta_data jsonb default '{}',encrypted_password text);
      create table auth.sessions(id uuid primary key,user_id uuid not null,aal text not null,created_at timestamptz not null,not_after timestamptz);
      create table auth.mfa_factors(id uuid primary key,user_id uuid not null,status text not null);
      create table auth.audit_log_entries(id uuid default gen_random_uuid(),payload json,created_at timestamptz not null default now());
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
      grant usage on schema public,auth,storage to authenticated,anon;
      grant execute on function auth.uid(),auth.jwt() to authenticated,anon;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text);
      alter table storage.objects enable row level security;
      grant select on storage.objects to authenticated;`);
    for (const file of ['202611160001_initial.sql','202611160002_storage.sql','202611160003_security.sql'])
      await pg.exec(await read('migrations/'+file));
    const mfa=await read('proposals/manager_mfa_hardening.sql');
    const rev=await read('proposals/session_revocation_hardening.sql');
    const segment=(sql:string,start:string,end:string)=>{
      const i=sql.indexOf(start), j=sql.indexOf(end,i);
      assert.ok(i>=0&&j>i,'Limites do SQL de teste');
      return sql.slice(i,j);
    };
    await pg.exec(segment(mfa,'create table private.manager_mfa_policy','-- As duas exceções'));
    await pg.exec(segment(rev,'create table private.account_session_cutoffs','-- Defesa em profundidade'));
    for (const table of ['profiles','routes','deliveries','events','documents','vehicles']) {
      const policy=rev.split('\n').find(line=>line.startsWith('create policy rotas_valid_session on public.'+table+' '));
      assert.ok(policy,'Política ausente: '+table);
      await pg.exec(policy);
    }
    for(const name of ['is_manager','can_access_route']){
      const start=rev.indexOf('CREATE OR REPLACE FUNCTION public.'+name+'(');
      assert.ok(start>=0);
      const end=rev.indexOf('$function$;',rev.indexOf('AS $function$',start)+14);
      assert.ok(end>start);
      await pg.exec(rev.slice(start,end+'$function$;'.length));
    }
    const accounts=await read('proposals/account_administration.sql');
    await pg.exec(segment(accounts,'create table private.account_admin_audit','-- Apenas app_metadata'));
    await pg.exec(await read('proposals/security_center_audit.sql'));
    await pg.exec(await read('proposals/security_center_health.sql'));
    await pg.exec(`insert into auth.audit_log_entries(payload,created_at) values
      ('{"action":"login","email":"not-exposed@example.invalid"}',now()),
      ('{"action":"verification_attempted"}',now()),
      ('{"action":"user_recovery_requested"}',now()-interval '2 days');`);
    await pg.query("insert into auth.users(id,email) values($1,'a@example.invalid'),($2,'b@example.invalid'),($3,'manager@example.invalid')",[a,b,manager]);
    await pg.query("update public.profiles set role='manager' where id=$1",[manager]);
    await pg.query("insert into auth.sessions values($1,$2,'aal1',clock_timestamp(),null),($3,$4,'aal1',clock_timestamp(),null),($5,$6,'aal1',clock_timestamp(),null)",[sa,a,sb,b,sm,manager]);
    await pg.query("insert into public.routes(id,name,planned_date,driver_id,released) values($1,'Rota A',current_date,$2,true),($3,'Rota B',current_date,$4,true)",[ra,a,rb,b]);
    await pg.query("insert into public.deliveries(id,route_id,position,customer,address,city,state,order_number) values($1,$2,1,'Cliente A','Rua fictícia A','São Paulo','SP','TEST-A'),($3,$4,1,'Cliente B','Rua fictícia B','São Paulo','SP','TEST-B')",[da,ra,db,rb]);
    await pg.query("insert into public.documents(delivery_id,object_path,kind,created_by) values($1,'test/a.xml','invoice',$3),($2,'test/b.xml','invoice',$3)",[da,db,manager]);
    await pg.query("insert into storage.objects(bucket_id,name) values('delivery-documents','test/a.xml'),('delivery-documents','test/b.xml')");
    await pg.query("insert into public.events(route_id,actor_id,kind) values($1,$2,'test_a'),($3,$4,'test_b')",[ra,a,rb,b]);
    await pg.query("insert into private.account_admin_audit(actor_id,target_id,action,changed_fields) values($1,$2,'create',array['name','email','password']),($1,$3,'edit',array['email','unrecognized-field'])",[manager,a,b]);
    async function as<T extends Record<string,unknown>>(actor:string,sid:string,sql:string,values:unknown[]=[],method='password',aal='aal1'){
      await pg.exec('set role authenticated');
      try{
        await pg.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",[actor,JSON.stringify({sub:actor,session_id:sid,aal,amr:[{method}]})]);
        return (await pg.query<T>(sql,values)).rows;
      }finally{await pg.exec('reset role');}
    }
    for(const [actor,sid,route,delivery,key] of [[a,sa,ra,da,'test/a.xml'],[b,sb,rb,db,'test/b.xml']]){
      assert.deepEqual(await as(actor,sid,'select id from public.routes'),[{id:route}]);
      assert.deepEqual(await as(actor,sid,'select id from public.deliveries'),[{id:delivery}]);
      assert.deepEqual(await as(actor,sid,'select route_id from public.events'),[{route_id:route}]);
      assert.deepEqual(await as(actor,sid,'select object_path from public.documents'),[{object_path:key}]);
      assert.deepEqual(await as(actor,sid,'select name from storage.objects'),[{name:key}]);
      assert.deepEqual(await as(actor,sid,'select id from public.profiles'),[{id:actor}]);
    }
    await assert.rejects(as(a,sa,'select public.start_route($1,1)',[rb]),{code:'42501'});
    await assert.rejects(as(a,sa,'select public.reorder_deliveries($1,1,$2::uuid[])',[rb,[db]]),{code:'42501'});
    await assert.rejects(as(a,sa,"select public.set_delivery_status($1,1,'delivered','',null)",[db]),{code:'42501'});
    assert.equal((await as(a,sa,'select public.start_route($1,1) as version',[ra]))[0].version,2);
    assert.deepEqual(await as(b,sb,'select state from public.routes'),[{state:'planned'}]);
    assert.deepEqual(await as(a,sa,'select id from public.routes',[],'recovery'),[]);
    await assert.rejects(as(a,sa,'select public.reorder_deliveries($1,2,$2::uuid[])',[ra,[da]],'recovery'),{code:'42501'});
    assert.deepEqual(await as(a,randomUUID(),'select id from public.routes'),[]);
    assert.equal((await as(manager,sm,'select count(*)::int as n from public.routes'))[0].n,2);
    await pg.query("insert into auth.mfa_factors values($1,$2,'verified')",[randomUUID(),manager]);
    assert.deepEqual(await as(manager,sm,'select id from public.routes'),[]);
    await assert.rejects(as(manager,sm,'select public.security_center_events(null,20)'),{code:'42501'});
    await assert.rejects(as(a,sa,'select public.security_center_events(null,20)'),{code:'42501'});
    await assert.rejects(as(a,sa,'select public.security_center_health()'),{code:'42501'});
    await assert.rejects(as(manager,sm,'select public.security_center_health()'),{code:'42501'});
    assert.deepEqual(await as(manager,sm,'select id from public.routes',[],'password','aal2'),[]);
    await pg.query("update auth.sessions set aal='aal2' where id=$1",[sm]);
    assert.equal((await as(manager,sm,'select count(*)::int as n from public.routes',[],'password','aal2'))[0].n,2);
    const health=(await as<{v:Record<string,unknown>}>(manager,sm,'select public.security_center_health() v',[],'password','aal2'))[0].v;
    assert.equal(health.auth_records_24h,2);
    assert.equal(health.login_records_24h,1);
    assert.equal(health.mfa_verification_records_24h,1);
    assert.equal(health.recovery_records_24h,0);
    assert.equal(health.account_changes_24h,2);
    assert.equal(health.session_records,3);
    assert.doesNotMatch(JSON.stringify(health),/not-exposed|example.invalid|payload/);
    assert.equal((await pg.query<{allowed:boolean}>("select has_function_privilege('anon','public.security_center_health()','EXECUTE') allowed")).rows[0].allowed,false);
    type Page={items:{id:string;action:string;changed_fields:string[]}[];next_before:string|null};
    const first=(await as<{page:Page}>(manager,sm,'select public.security_center_events(null,1) page',[],'password','aal2'))[0].page;
    assert.equal(first.items.length,1);
    assert.equal(first.items[0].action,'edit');
    assert.deepEqual(first.items[0].changed_fields,['email']);
    assert.equal(first.next_before,first.items[0].id);
    const second=(await as<{page:Page}>(manager,sm,'select public.security_center_events($1,1) page',[first.next_before],'password','aal2'))[0].page;
    assert.equal(second.items[0].action,'create');
    assert.equal(second.next_before,null);
    assert.deepEqual(second.items[0].changed_fields,['name','email','password']);
    await assert.rejects(as(manager,sm,"select public.security_center_events('9999999999999999999',20)",[],'password','aal2'),{code:'22023'});
    assert.equal((await pg.query<{allowed:boolean}>("select has_function_privilege('anon','public.security_center_events(text,integer)','EXECUTE') allowed")).rows[0].allowed,false);
    await pg.query("update auth.users set email='a-new@example.invalid',raw_app_meta_data=$2 where id=$1",[a,JSON.stringify({rotas_admin_action:{action:'edit',nonce:randomUUID()}})]);
    assert.deepEqual(await as(a,sa,'select id from public.deliveries'),[]);
    assert.deepEqual(await as(a,sa,'select name from storage.objects'),[]);
    const afterCutoff=(await as<{v:Record<string,unknown>}>(manager,sm,'select public.security_center_health() v',[],'password','aal2'))[0].v;
    assert.equal(afterCutoff.cutoff_session_records,1);
    await pg.query("insert into auth.sessions values($1,$2,'aal1',clock_timestamp(),null)",[fresh,a]);
    assert.deepEqual(await as(a,fresh,'select id from public.deliveries'),[{id:da}]);
    await pg.query("update public.profiles set active=false where id=$1",[a]);
    await pg.query("update public.profiles set active=true where id=$1",[a]);
    assert.deepEqual(await as(a,fresh,'select id from public.deliveries'),[]);
    assert.deepEqual(await as(b,sb,'select id from public.deliveries'),[{id:db}]);
  }finally{await pg.close();}
});
