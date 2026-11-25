-- Coleta manual somente de metadados no projeto previamente confirmado.
begin transaction read only;

select n.nspname as schema, c.relname, c.relrowsecurity, c.relforcerowsecurity,
       r.role, has_schema_privilege(r.role,n.oid,'USAGE') as schema_usage,
       has_table_privilege(r.role,c.oid,'SELECT') as can_read,
       has_table_privilege(r.role,c.oid,'INSERT') as can_insert,
       has_table_privilege(r.role,c.oid,'UPDATE') as can_update,
       has_table_privilege(r.role,c.oid,'DELETE') as can_delete
from pg_class c join pg_namespace n on n.oid=c.relnamespace
cross join (values ('anon'),('authenticated'),('service_role')) r(role)
where n.nspname in ('public','private','storage') and c.relkind in ('r','p')
order by 1,2,5;

select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as arguments,
       pg_get_userbyid(p.proowner) as owner, p.prosecdef, p.proconfig,
       has_function_privilege('anon',p.oid,'execute') as anon_execute,
       has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
       has_function_privilege('service_role',p.oid,'execute') as service_execute,
       pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where p.prokind='f' and (n.nspname='private' or (n.nspname='public' and p.proname in
  ('get_departure_financial_summaries','set_driver_cargo_limit','move_delivery_to_next_departure',
   'import_deliveries','import_delivery_file','approve_distribution','configure_route','get_driver_operation')))
order by 1,2,3;

select tgrelid::regclass, tgname, tgenabled, pg_get_triggerdef(oid)
from pg_trigger where not tgisinternal and tgrelid in
(select oid from pg_class where relnamespace='public'::regnamespace);
select conrelid::regclass, conname, pg_get_constraintdef(oid)
from pg_constraint where connamespace in ('public'::regnamespace,'private'::regnamespace);
select schemaname,tablename,policyname,roles,cmd,qual,with_check
from pg_policies where schemaname in ('public','private','storage');
select defaclrole::regrole,defaclnamespace,defaclobjtype,defaclacl from pg_default_acl;
select id,public,file_size_limit,allowed_mime_types from storage.buckets where id='delivery-documents';
rollback;
