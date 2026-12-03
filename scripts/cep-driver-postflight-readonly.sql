-- Somente leitura: execute após a instalação no banco de homologação isolado.
BEGIN READ ONLY;
SELECT n.nspname,c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_select,
  has_table_privilege('authenticated',c.oid,'SELECT') AS authenticated_direct_select
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='private' AND c.relkind='r' AND c.relname IN
  ('cep_driver_plans','cep_driver_chunks','cep_driver_plan_rows','cep_driver_plan_changes',
   'cep_driver_active_plan','cep_driver_activation_history')
ORDER BY c.relname;

SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,p.prosecdef,p.proconfig,
  has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN
  ('begin_cep_driver_plan','append_cep_driver_chunk','get_cep_driver_plan_progress',
   'find_cep_driver_plan','list_cep_driver_plans','read_cep_driver_plan',
   'update_cep_driver_plan_row','activate_cep_driver_plan')
ORDER BY p.proname;

SELECT to_regprocedure('private.distribution_decision(jsonb,date,uuid)') AS installed_decision,
  to_regprocedure('private.distribution_decision_before_cep_driver(jsonb,date,uuid)') AS previous_decision,
  position('pg_advisory_xact_lock(20261118,5)' IN
    pg_get_functiondef('public.approve_distribution(uuid,integer)'::regprocedure))>0 AS approval_lock_present;
COMMIT;
