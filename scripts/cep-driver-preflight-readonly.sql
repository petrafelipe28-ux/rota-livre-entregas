-- Somente leitura: execute no projeto de homologação correto antes da instalação.
BEGIN READ ONLY;
SELECT current_database() AS database_name,
  to_regclass('public.profiles') AS profiles,
  to_regclass('public.delivery_coverages') AS coverages,
  to_regclass('public.distribution_items') AS distribution_items,
  to_regclass('public.distribution_audit') AS distribution_audit,
  to_regclass('private.cep_driver_plans') AS new_plan_table,
  to_regprocedure('public.is_manager()') AS manager_check,
  to_regprocedure('private.distribution_decision(jsonb,date,uuid)') AS current_decision,
  to_regprocedure('private.distribution_decision_before_cep_driver(jsonb,date,uuid)') AS previous_decision,
  to_regprocedure('public.approve_distribution(uuid,integer)') AS approval;

SELECT n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS security_definer,md5(pg_get_functiondef(p.oid)) AS definition_md5,
  p.proconfig AS settings
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE (n.nspname='private' AND p.proname IN ('distribution_decision','distribution_proximity_plan'))
   OR (n.nspname='public' AND p.proname IN ('approve_distribution','is_manager','save_cep_driver_import'))
ORDER BY n.nspname,p.proname;

SELECT n.nspname,c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_select,
  has_table_privilege('authenticated',c.oid,'SELECT') AS authenticated_select
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','private') AND c.relkind='r'
  AND c.relname IN ('profiles','delivery_coverages','distribution_batches','distribution_items',
    'distribution_audit','cep_driver_import_batches','cep_driver_import_rows','cep_driver_plans')
ORDER BY n.nspname,c.relname;

SELECT schemaname,tablename,policyname,roles,cmd,qual,with_check
FROM pg_policies WHERE schemaname IN ('public','private') AND tablename IN
  ('profiles','delivery_coverages','distribution_batches','distribution_items','distribution_audit',
   'cep_driver_import_batches','cep_driver_import_rows','cep_driver_plans')
ORDER BY schemaname,tablename,policyname;

SELECT n.nspname,c.relname,t.tgname,pg_get_triggerdef(t.oid) AS definition
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname IN ('public','private') AND c.relname IN
  ('profiles','delivery_coverages','distribution_batches','distribution_items','distribution_audit',
   'cep_driver_import_batches','cep_driver_import_rows')
ORDER BY n.nspname,c.relname,t.tgname;
COMMIT;
