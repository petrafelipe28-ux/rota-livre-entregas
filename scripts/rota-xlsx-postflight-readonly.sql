-- SOMENTE LEITURA. Execute apenas após a instalação manual autorizada.
select signature, to_regprocedure(signature) as existing_function
from (values ('public.append_cep_driver_chunk(uuid,integer,jsonb)'),
  ('public.append_cep_driver_chunk_legacy(uuid,integer,jsonb)'),
  ('public.read_cep_route_plan(uuid,integer)'),
  ('public.list_cep_route_options(uuid)'),
  ('public.resolve_cep_route_row(uuid,integer,text,uuid,jsonb)'),
  ('public.resolve_cep_route_group(uuid,text,uuid)'),
  ('private.distribution_decision(jsonb,date,uuid)'),
  ('private.distribution_decision_before_route_workbook(jsonb,date,uuid)')) functions(signature);

select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
  p.prosecdef,has_function_privilege('anon',p.oid,'execute') as anon_execute,
  has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('append_cep_driver_chunk','append_cep_driver_chunk_legacy','read_cep_route_plan','list_cep_route_options','resolve_cep_route_row','resolve_cep_route_group'))
   or (n.nspname='private' and p.proname in ('distribution_decision','distribution_decision_before_route_workbook'))
order by n.nspname,p.proname,arguments;

select n.nspname,c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'select') as anon_select,
  has_table_privilege('authenticated',c.oid,'select') as authenticated_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='private' and c.relname in ('cep_driver_plans','cep_driver_chunks','cep_driver_plan_rows','cep_driver_active_plan','cep_driver_route_changes')
order by c.relname;

select a.attname,format_type(a.atttypid,a.atttypmod) as data_type,a.attnotnull
from pg_attribute a where a.attrelid=to_regclass('private.cep_driver_plan_rows')
  and a.attname in ('driver_id','route_metadata') and not a.attisdropped order by a.attnum;
