// Runs ONLY against the disposable PostgreSQL service in CI.
// Guarded against external hosts or non-test databases.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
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
// Production v2's preflight pins exact owner/function hashes. The HML
// branch is historically different. Keep that installation guard intact;
// execute ONLY the financial implementation from its checksum-verified v2
// file in this disposable PostgreSQL for functional integration testing.
const implStart=approved.indexOf('create function private.departure_invoice_values(');
const implEnd=approved.lastIndexOf('\nDO $check$\n');
check(implStart>0 && implEnd>implStart,'Invalid approved financial implementation bounds');
const implementation='/tmp/next-workday-financial-v2-implementation.sql';
writeFileSync(implementation,approved.slice(implStart,implEnd));
runFile(implementation);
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
  "'"+target+"',1,'Cliente destino','Rua Exemplo, 456','01001000','São Paulo','SP','DEST','DEST',100,'')");
command("UPDATE public.deliveries SET scheduled_date='2026-11-27' WHERE route_id='"+source+"'");
actorQuery(manager,"SELECT public.save_driver_work_calendar('"+source+"',ARRAY[1,2,3,4,5]::smallint[],'[]'::jsonb)");
actorQuery(manager,"SELECT public.set_driver_cargo_limit('"+driver+"',0,70000)");
const list="ARRAY["+ids.map(id=>"'"+id+"'::uuid").join(',')+"]";
const preview=JSON.parse(actorQuery(manager,
  "SELECT public.preview_next_workday_transfer('"+source+"',1,"+list+",'"+target+"')"));
assert.equal(preview.projected_cents,'85000');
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
assert.equal(command("SELECT count(*) FROM public.deliveries WHERE id=ANY("+list+") AND scheduled_date='2026-11-30'"),'3');
assert.equal(command("SELECT count(*) FROM public.events WHERE kind='next_workday_moved_out' AND data->>'previous_scheduled_date'='2026-11-27'"),'3');
assert.equal(command("SELECT count(*) FROM public.events WHERE kind IN ('next_workday_moved_in','next_workday_moved_out')"),'6');
// The operation must also accept a pending delivery from the 2nd departure
// and place it into the 1st departure of the next working day.
const waveId=command("INSERT INTO public.delivery_departures(driver_id,planned_date,number) VALUES('"+
  driver+"','2026-11-27',2) RETURNING id");
const secondRoute=command(
  "INSERT INTO public.routes(name,region,planned_date,driver_id,departure_id,origin_route_id) VALUES("+
  "'Segunda saida','Centro','2026-11-27','"+driver+"','"+waveId+"','"+source+"') RETURNING id");
const secondStop=randomUUID();
command("INSERT INTO public.deliveries(id,route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_amount,nfe_key,scheduled_date) VALUES("+
  "'"+secondStop+"','"+secondRoute+"',1,'Segunda saida','Rua Exemplo, 789','01001000','São Paulo','SP','ORD-SECOND','INV-SECOND',100,'','2026-11-27')");
const secondList="ARRAY['"+secondStop+"'::uuid]";
const secondPreview=JSON.parse(actorQuery(manager,
  "SELECT public.preview_next_workday_transfer('"+secondRoute+"',1,"+secondList+",'"+target+"')"));
assert.equal(secondPreview.projected_cents,'95000');
const secondMoved=JSON.parse(actorQuery(manager,
  "SELECT public.transfer_deliveries_next_workday('"+secondRoute+"',1,"+secondList+",'"+target+"',2,false,'operational')"));
assert.equal(secondMoved.count,1);
assert.equal(command("SELECT count(*) FROM public.deliveries WHERE id='"+secondStop+
  "' AND route_id='"+target+"' AND scheduled_date='2026-11-30'"),'1');
assert.equal(command("SELECT count(*) FROM public.events WHERE kind IN ('next_workday_moved_in','next_workday_moved_out')"),'8');
// Confirm parity with the local draft: that draft used Sunday=0, while
// the canonical ISO schedule intentionally uses Sunday=7.
actorQuery(manager,"SELECT public.save_driver_work_calendar('"+source+"',ARRAY[7]::smallint[],'[]'::jsonb)");
assert.equal(command("SELECT private.next_driver_workday('"+driver+"','2026-11-27'::date)::text"),'2026-11-29');
const exceptions='[{"date":"2026-11-29","kind":"holiday","working":false,"reason":"Feriado"},'+
  '{"date":"2026-11-30","kind":"working","working":true,"reason":"Plantao extraordinario"}]';
actorQuery(manager,"SELECT public.save_driver_work_calendar('"+source+"',ARRAY[7]::smallint[],'"+
  exceptions+"'::jsonb)");
assert.equal(command("SELECT private.next_driver_workday('"+driver+"','2026-11-27'::date)::text"),'2026-11-30');
assert.equal(command("SELECT kind FROM private.driver_work_exceptions WHERE driver_id='"+driver+"' AND work_date='2026-11-29'"),'holiday');
assert.equal(command("SELECT count(*) FROM private.driver_work_exceptions WHERE driver_id='"+driver+"' AND updated_by='"+manager+"'"),'2');
const currentCalendarRevision=Number(command(
  "SELECT version FROM private.driver_work_schedules WHERE driver_id='"+driver+"'"));
check(currentCalendarRevision>=3,'Calendar revisions should increase on each save');
const staleCalendarUpdate=await asyncSql(
  "BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+manager+
  "'; SELECT public.save_driver_work_calendar('"+source+"',ARRAY[1,2]::smallint[],'[]'::jsonb,1); COMMIT;"
);
check(staleCalendarUpdate.code!==0,'Stale calendar revision must reject edits');
check(/Agenda alterada/.test(staleCalendarUpdate.err),
  'Expected optimistic calendar revision error');
assert.equal(Number(command(
  "SELECT version FROM private.driver_work_schedules WHERE driver_id='"+driver+"'")),
  currentCalendarRevision);
actorQuery(manager,"SELECT public.save_driver_work_calendar('"+source+
  "',ARRAY[6,7]::smallint[],'[]'::jsonb,"+currentCalendarRevision+")");
assert.equal(Number(command(
  "SELECT version FROM private.driver_work_schedules WHERE driver_id='"+driver+"'")),
  currentCalendarRevision+1);
// Creating a next-day first departure is an independent manager action,
// requiring no delivery selection and no financial reassignment.
const createSource=actorQuery(manager,
  "SELECT public.create_route('Preparar dia seguinte','Centro','2026-12-01'::date,'"+
  driver+"',NULL::uuid)");
const routeCreatePreview=JSON.parse(actorQuery(manager,
  "SELECT public.preview_next_workday_first_departure('"+createSource+"',1)"));
assert.equal(routeCreatePreview.can_create,true);
assert.equal(routeCreatePreview.destination_date,'2026-12-05');
const wrongDate=await asyncSql("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+
  manager+"'; SELECT public.create_next_workday_first_departure('"+createSource+
  "',1,'2026-12-06'::date); COMMIT;");
check(wrongDate.code!==0,'Mismatched date must not create a route');
const firstCreated=JSON.parse(actorQuery(manager,
  "SELECT public.create_next_workday_first_departure('"+createSource+
  "',1,'2026-12-05'::date)"));
assert.equal(firstCreated.destination_date,'2026-12-05');
assert.equal(command("SELECT count(*) FROM public.routes WHERE id='"+firstCreated.target+
  "' AND driver_id='"+driver+"' AND planned_date='2026-12-05' AND departure_id IS NULL AND NOT released AND state='planned'"),'1');
assert.equal(command("SELECT count(*) FROM public.deliveries WHERE route_id='"+firstCreated.target+"'"),'0');
assert.equal(command("SELECT count(*) FROM public.events WHERE route_id='"+firstCreated.target+
  "' AND kind='next_workday_first_departure_created'"),'1');
const noDuplicate=JSON.parse(actorQuery(manager,
  "SELECT public.preview_next_workday_first_departure('"+createSource+"',1)"));
assert.equal(noDuplicate.can_create,false);
const duplicate=await asyncSql("BEGIN; SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+
  manager+"'; SELECT public.create_next_workday_first_departure('"+createSource+
  "',1,'2026-12-05'::date); COMMIT;");
check(duplicate.code!==0,'A duplicate first-departure create must fail');
assert.equal(command("SELECT count(*) FROM public.routes WHERE driver_id='"+driver+
  "' AND planned_date='2026-12-05' AND departure_id IS NULL"),'1');
console.log('OK: financial rollback, concurrent batch, 2nd departure transfer, audit, ISO Sunday, calendar conflicts and standalone next-day first-departure creation.');
