// Runs ONLY against the disposable PostgreSQL service in CI.
// Guarded against external hosts or non-test databases.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const env = {
  ...process.env,
  PGHOST: '127.0.0.1', PGPORT: '5432', PGDATABASE: 'postgres',
  PGUSER: 'postgres', PGPASSWORD: 'ci-only-postgres',
  PGSSLMODE: 'disable',
};
if (process.env.CI !== 'true' || process.env.NEXT_WORKDAY_TEST_PG !== 'disposable') {
  throw new Error('Never run this integration outside the disposable CI PostgreSQL service');
}
const psql = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
function command(sql) {
  return execFileSync('psql', [...psql, '-c', sql], { encoding:'utf8', env, timeout:120000 }).trim();
}
function runFile(path) {
  execFileSync('psql', [...psql, '-f', path], { encoding:'utf8', env, timeout:120000, stdio:['ignore','ignore','pipe'] });
}
function check(condition,message) { assert.ok(condition,message); }
function actorQuery(actor,sql) {
  return command("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub = '"+actor+"'; "+sql+"; COMMIT;");
}
function asyncSql(sql) {
  return new Promise((resolvePromise) => {
    const child = spawn('psql', [...psql, '-c', sql], { env, stdio:['ignore','pipe','pipe'] });
    let out = '', err = '';
    child.stdout.on('data',(b)=>{out+=b.toString();});
    child.stderr.on('data',(b)=>{err+=b.toString();});
    child.on('close',(code)=>resolvePromise({code,out,err}));
  });
}

command([
  'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;',
  'CREATE SCHEMA auth; CREATE SCHEMA storage;',
  'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;',
  'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;',
  "CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');",
  "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;",
  'GRANT USAGE ON SCHEMA public,auth,storage TO authenticated,anon;',
  'GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated,anon;',
  'CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);',
  'CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);',
  'ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;',
  'GRANT SELECT ON storage.objects TO authenticated;',
].join('\n'));
const migrations = [
  '202611160001_initial.sql','202611160002_storage.sql','202611160003_security.sql',
  '202611180004_driver_routes.sql','202611180005_distribution.sql',
  '202611180006_route_proximity.sql','202611180007_delivery_departures.sql',
  '202611180008_departure_sequences.sql','202611180009_driver_operation.sql',
  '202611230010_direct_departure_moves.sql','202611230011_optional_departure_reason.sql',
];
for (const migration of migrations) runFile(resolve('supabase/migrations',migration));
const fixture=resolve('tests/fixtures/012_013_v2_test_only.sql');
const approved=readFileSync(fixture,'utf8');
assert.equal(createHash('sha256').update(approved).digest('hex'),
  'c664aff41bc2eac850edd268da3df2d1a592b0fe97bb1f63272f574ee9eb77d9');
const pinned = [
  ['driver_ref','public.get_driver_operation(uuid)'],
  ['move_ref','public.move_planned_delivery(uuid,uuid,integer,uuid,integer)'],
  ['ref_approve_distribution','public.approve_distribution(uuid,integer)'],
  ['ref_import_deliveries','public.import_deliveries(uuid,integer,jsonb)'],
  ['ref_import_delivery_file','public.import_delivery_file(uuid,integer,jsonb)'],
];
for (const [tag,signature] of pinned) {
  const marker='$'+tag+'$';
  const body=approved.split(marker)[1];
  check(body,'Missing approved reference: '+tag);
  const before=command("SELECT pg_get_functiondef('"+signature+"'::regprocedure)");
  const quote=before.match(/AS\s+([$][A-Za-z0-9_]*[$])/i)?.[1];
  check(quote,'Unable to extract function SQL: '+signature);
  const start=before.indexOf(quote),end=before.indexOf(quote,start+quote.length);
  check(end>start,'Unclosed SQL body: '+signature);
  command(before.slice(0,start+quote.length)+body+before.slice(end));
  command("ALTER FUNCTION "+signature+" SECURITY DEFINER; "+
    "ALTER FUNCTION "+signature+" SET search_path = ''; "+
    "REVOKE ALL ON FUNCTION "+signature+" FROM PUBLIC,anon,authenticated,service_role; "+
    "GRANT EXECUTE ON FUNCTION "+signature+" TO postgres,authenticated;");
}
for (const [,signature] of pinned) {
  console.log('FIXTURE CHECK',signature,command(
    "SELECT pg_get_userbyid(p.proowner)||'|definer='||p.prosecdef::text||'|config='||coalesce(array_to_string(p.proconfig,','),'NULL')||'|acl='||coalesce(array_to_string(ARRAY(SELECT x::text FROM unnest(coalesce(p.proacl,acldefault('f',p.proowner))) x ORDER BY x::text),','),'NULL') FROM pg_proc p WHERE p.oid='"+signature+"'::regprocedure"
  ));
}
runFile(fixture);
runFile(resolve('supabase/proposals/next_workday_transfer_review.sql'));

const manager=randomUUID(),driver=randomUUID();
command("INSERT INTO auth.users(id,email) VALUES('"+manager+"','manager@example.invalid'),('"+driver+"','driver@example.invalid')");
command("UPDATE public.profiles SET role='manager' WHERE id='"+manager+"'");
const source=actorQuery(manager,
  "SELECT public.create_route('Origem','Centro','2026-11-27'::date,'"+driver+"',NULL::uuid)");
const target=actorQuery(manager,
  "SELECT public.create_route('Destino','Centro','2026-11-30'::date,'"+driver+"',NULL::uuid)");
check(/^[a-f0-9-]{36}$/.test(source),'Invalid source ID');
check(/^[a-f0-9-]{36}$/.test(target),'Invalid target ID');
const ids=[randomUUID(),randomUUID(),randomUUID()];
const nfeKey='8'.repeat(44);
for (let i=0;i<3;i++) {
  command("INSERT INTO public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) VALUES("+
    "'"+ids[i]+"','"+source+"',"+(i+1)+",'Cliente "+i+"','Rua Exemplo, 123','01001000','São Paulo','SP','ORD"+i+"','INV"+i+"',"+[250,180,320][i]+",'"+(i===0?nfeKey:'')+"')");
}
command("INSERT INTO public.deliveries(route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key) VALUES("+
  "'"+target+"',1,'Cliente destino','Rua Exemplo, 456','01001000','São Paulo','SP','DEST','DEST',100,'"+nfeKey+"')");
actorQuery(manager,"SELECT public.save_driver_work_calendar('"+source+"',ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)");
actorQuery(manager,"SELECT public.set_driver_cargo_limit('"+driver+"',0,70000)");
const list="ARRAY["+ids.map(id=>"'"+id+"'::uuid").join(',')+"]";
const preview=JSON.parse(actorQuery(manager,
  "SELECT public.preview_next_workday_transfer('"+source+"',1,"+list+",'"+target+"')"));
assert.equal(preview.projected_cents,'75000');
assert.equal(preview.capacity_ok,false);
const rejected=await asyncSql("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+manager+
  "'; SELECT public.transfer_deliveries_next_workday('"+source+"',1,"+list+",'"+target+"',1,false,'limit'); COMMIT;");
check(rejected.code!==0,'Transfer must reject financial overflow');
assert.equal(command("SELECT count(*) FROM public.deliveries WHERE id=ANY("+list+") AND route_id='"+source+"'"),'3');
actorQuery(manager,"SELECT public.set_driver_cargo_limit('"+driver+"',1,100000)");

const request="SELECT public.transfer_deliveries_next_workday('"+source+"',1,"+
  list+",'"+target+"',1,false,'operational')";
const first=asyncSql("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+manager+
  "'; "+request+"; SELECT pg_sleep(2); COMMIT;");
await new Promise(r=>setTimeout(r,350));
const second=asyncSql("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+manager+
  "'; "+request+"; COMMIT;");
const [one,two]=await Promise.all([first,second]);
check(one.code===0,'First concurrent transfer failed: '+one.err);
check(two.code!==0,'Concurrent replay should fail after first commit');
check(/alterada|Rota alterada/i.test(two.err),'Expected stale-version protection: '+two.err);
assert.equal(command("SELECT count(*) FROM public.deliveries WHERE id=ANY("+list+") AND route_id='"+target+"'"),'3');
assert.equal(command("SELECT count(*) FROM public.events WHERE kind IN ('next_workday_moved_in','next_workday_moved_out')"),'6');
console.log('OK: approved v2 catalogue, NFe dedup, financial rejection/rollback, 3-stop atomic transfer, concurrent replay blocked and audit.');
