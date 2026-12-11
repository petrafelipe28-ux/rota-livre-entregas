-- Somente leitura. Confirme os resultados após a instalação autorizada.
select to_regclass('private.territorial_active_base') as active_base,
  to_regclass('private.territorial_route_drivers') as route_drivers,
  to_regclass('private.territorial_driver_day_settings') as day_settings,
  to_regclass('private.territorial_batch_items') as batch_markers,
  to_regprocedure('private.territorial_batch_decisions(uuid)') as batch_calculation,
  to_regprocedure('private.approve_distribution_before_territorial(uuid,integer)') as original_approval,
  to_regprocedure('private.choose_import_departure(public.routes,text,numeric)') as choose_departure,
  to_regprocedure('private.import_with_departure_capacity(uuid,integer,jsonb)') as capacity_import;

select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
  has_function_privilege('anon',p.oid,'execute') as anon_execute,
  has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
  p.prosecdef as security_definer,p.proconfig as settings
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and p.proname in ('prepare_distribution','recalculate_distribution','review_distribution_item','approve_distribution','activate_territorial_base','inspect_territorial_cep'))
   or (n.nspname='private' and p.proname in ('territorial_batch_decisions','apply_territorial_batch','approve_distribution_before_territorial'))
order by n.nspname,p.proname,arguments;

select c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'select') as anon_select,
  has_table_privilege('authenticated',c.oid,'select') as authenticated_select
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='private' and c.relname in ('territorial_active_base','territorial_route_drivers','territorial_driver_day_settings','territorial_batch_items')
order by c.relname;
