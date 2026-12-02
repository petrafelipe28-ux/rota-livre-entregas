-- SOMENTE DIAGNÓSTICO: consultas de leitura, sem BEGIN/COMMIT, DDL, DML ou RPC.
-- Não instala nem altera tabelas, políticas, triggers, funções ou histórico.
-- Executar em ambiente autorizado para comparar o catálogo real com a proposta,
-- antes de qualquer tentativa de aplicação de migrations.

SELECT 'migrations_history' AS item,
       COALESCE(to_regclass('supabase_migrations.schema_migrations')::text, 'não visível') AS status
UNION ALL
SELECT 'finance_012_invoice_values',
       COALESCE(to_regprocedure('private.departure_invoice_values(uuid,date,uuid)')::text, 'ausente')
UNION ALL
SELECT 'finance_013_invoice_guard',
       COALESCE(to_regprocedure('private.guard_invoice_edit_capacity()')::text, 'ausente')
UNION ALL
SELECT 'finance_public_summary',
       COALESCE(to_regprocedure('public.get_departure_financial_summaries(uuid,date)')::text, 'ausente')
UNION ALL
SELECT 'current_manager_check',
       COALESCE(to_regprocedure('public.is_manager()')::text, 'ausente')
UNION ALL
SELECT 'existing_calendar_table',
       COALESCE(to_regclass('private.driver_work_schedules')::text, 'ausente')
UNION ALL
SELECT 'existing_calendar_exceptions',
       COALESCE(to_regclass('private.driver_work_exceptions')::text, 'ausente')
UNION ALL
SELECT 'legacy_draft_calendar',
       COALESCE(to_regclass('private.driver_work_calendars')::text, 'ausente')
UNION ALL
SELECT 'legacy_draft_calendar_days',
       COALESCE(to_regclass('private.driver_work_calendar_days')::text, 'ausente')
UNION ALL
SELECT 'existing_transfer_rpc',
       COALESCE(to_regprocedure('public.transfer_deliveries_next_workday(uuid,integer,uuid[],uuid,integer,boolean,text)')::text, 'ausente');

SELECT
  n.nspname AS esquema,
  p.proname AS funcao,
  pg_get_function_identity_arguments(p.oid) AS argumentos,
  pg_get_userbyid(p.proowner) AS proprietario,
  p.prosecdef AS security_definer,
  p.proconfig AS configuracao,
  p.proacl AS permissoes_explicitas
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE (n.nspname='private' AND p.proname IN (
  'departure_invoice_values','guard_invoice_edit_capacity',
  'lock_departure_financial_write','next_driver_workday',
  'next_workday_transfer_check'
)) OR (n.nspname='public' AND p.proname IN (
  'get_departure_financial_summaries','is_manager',
  'get_driver_work_calendar','save_driver_work_calendar',
  'preview_next_workday_transfer','transfer_deliveries_next_workday'
))
ORDER BY n.nspname, p.proname;

SELECT
  n.nspname AS esquema,
  c.relname AS tabela,
  t.tgname AS trigger,
  t.tgenabled AS habilitado,
  pg_get_triggerdef(t.oid) AS definicao
FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE NOT t.tgisinternal AND
  ((n.nspname='public' AND c.relname IN ('deliveries','routes'))
    OR (n.nspname='private' AND c.relname='driver_cargo_limits'))
ORDER BY n.nspname,c.relname,t.tgname;

SELECT
  n.nspname AS esquema,
  c.relname AS tabela,
  c.relrowsecurity AS rls_ativo,
  c.relforcerowsecurity AS rls_forcado
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE (n.nspname='private' AND c.relname IN (
  'driver_cargo_limits','driver_work_schedules','driver_work_exceptions',
  'driver_work_calendars','driver_work_calendar_days'
)) OR (n.nspname='public' AND c.relname IN (
  'routes','deliveries','delivery_departures'
))
ORDER BY n.nspname,c.relname;
