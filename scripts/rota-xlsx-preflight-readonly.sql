-- SOMENTE LEITURA. Execute no projeto uegdwuinvypxxhszodxx, antes da migration nova.
-- Não reinstala nem altera as migrations anteriores.
select name, to_regclass(name) as existing_object
from (values ('private.cep_driver_plans'),('private.cep_driver_chunks'),
  ('private.cep_driver_plan_rows'),('private.cep_driver_active_plan'),
  ('private.cep_driver_route_changes')) objects(name);

select signature, to_regprocedure(signature) as existing_function
from (values ('public.is_manager()'),
  ('public.begin_cep_driver_plan(uuid,text,text,text,integer)'),
  ('public.append_cep_driver_chunk(uuid,integer,jsonb)'),
  ('public.get_cep_driver_plan_progress(uuid)'),
  ('public.find_cep_driver_plan(text,text,text,integer)'),
  ('public.activate_cep_driver_plan(uuid)'),
  ('private.distribution_decision(jsonb,date,uuid)'),
  ('private.distribution_decision_before_cep_driver(jsonb,date,uuid)'),
  ('private.distribution_decision_before_route_workbook(jsonb,date,uuid)'),
  ('public.append_cep_driver_chunk_legacy(uuid,integer,jsonb)'),
  ('public.read_cep_route_plan(uuid,integer)'),
  ('public.list_cep_route_options(uuid)'),
  ('public.resolve_cep_route_row(uuid,integer,text,uuid,jsonb)'),
  ('public.resolve_cep_route_group(uuid,text,uuid)')) functions(signature);

select a.attname, format_type(a.atttypid,a.atttypmod) as data_type, a.attnotnull
from pg_attribute a where a.attrelid=to_regclass('private.cep_driver_plan_rows')
  and a.attname in ('plan_id','line_number','cep','driver_id','route_metadata') and not a.attisdropped
order by a.attnum;

select n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
  has_table_privilege('anon',c.oid,'select') as anon_select,
  has_table_privilege('authenticated',c.oid,'select') as authenticated_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='private' and c.relname in ('cep_driver_plans','cep_driver_chunks','cep_driver_plan_rows','cep_driver_active_plan','cep_driver_route_changes')
order by c.relname;

select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
  p.prosecdef,md5(replace(pg_get_functiondef(p.oid),chr(13),'')) as definition_hash,
  has_function_privilege('anon',p.oid,'execute') as anon_execute,
  has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('is_manager','append_cep_driver_chunk','activate_cep_driver_plan'))
   or (n.nspname='private' and p.proname in ('distribution_decision','distribution_decision_before_cep_driver'))
order by n.nspname,p.proname,arguments;
