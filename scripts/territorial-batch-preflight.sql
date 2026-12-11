-- Somente leitura. Execute no projeto correto antes de qualquer instalação autorizada.
select current_database() as database_name,
  to_regclass('private.cep_driver_plans') as plans,
  to_regclass('private.cep_driver_plan_rows') as plan_rows,
  to_regclass('private.driver_cargo_limits') as financial_limits,
  to_regprocedure('public.prepare_distribution(date,jsonb)') as prepare,
  to_regprocedure('public.recalculate_distribution(uuid,integer)') as recalculate,
  to_regprocedure('public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text)') as review,
  to_regprocedure('public.approve_distribution(uuid,integer)') as approve,
  to_regprocedure('private.choose_import_departure(public.routes,text,numeric)') as choose_departure,
  to_regprocedure('private.import_with_departure_capacity(uuid,integer,jsonb)') as capacity_import,
  to_regclass('private.territorial_batch_items') as existing_batch_marker;

select column_name,is_nullable,data_type from information_schema.columns
where table_schema='private' and table_name='cep_driver_plan_rows'
  and column_name in ('driver_id','route_metadata') order by column_name;

select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
  md5(replace(pg_get_functiondef(p.oid),chr(13),'')) as definition_hash
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('prepare_distribution','recalculate_distribution','review_distribution_item','approve_distribution'))
   or (n.nspname='private' and p.proname in ('distribution_decision','choose_import_departure','import_with_departure_capacity','departure_has_capacity'))
order by n.nspname,p.proname,arguments;
