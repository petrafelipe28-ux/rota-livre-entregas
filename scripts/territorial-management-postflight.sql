-- Somente leitura; tabelas privadas devem ter RLS e nenhum acesso direto.
select c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') as anon_access,
  has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') as authenticated_access
from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='private' and c.relname in ('territorial_driver_defaults','territorial_driver_defaults_audit','territorial_route_driver_exclusions','territorial_route_driver_audit') order by c.relname;
-- Deve retornar oito funções novas existentes, sem EXECUTE de anon e com EXECUTE de authenticated.
select name, to_regprocedure(name) is not null as installed,
  has_function_privilege('anon',to_regprocedure(name),'EXECUTE') as anon_execute,
  has_function_privilege('authenticated',to_regprocedure(name),'EXECUTE') as authenticated_execute
from unnest(array['public.manage_territorial_route_driver(uuid,text,text,uuid,integer,integer)',
'public.rebind_inactive_territorial_driver_name(text,uuid)',
'public.get_territorial_driver_defaults(uuid)',
'public.set_territorial_driver_defaults(uuid,integer,boolean,integer,numeric)',
'public.territorial_plan_overview(uuid)',
'public.search_territorial_ceps(uuid,integer,text,text,uuid,text)',
'public.list_territorial_batch_origins(uuid)',
'public.resolve_territorial_route_conflict(uuid,integer,text,jsonb)']) as name;
select position('impediments' in pg_get_functiondef('private.territorial_batch_decisions(uuid)'::regprocedure))>0 as diagnostic_engine,
  to_regprocedure('private.import_with_departure_capacity(uuid,integer,jsonb)') is not null as finance_preserved;
