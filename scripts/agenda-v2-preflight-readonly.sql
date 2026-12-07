-- Somente leitura. Confirme o identificador do projeto no painel antes de executar.
BEGIN READ ONLY;
SELECT current_database() AS banco,
  to_regprocedure('public.create_route(text,text,date,uuid,uuid)') AS create_route,
  to_regprocedure('private.departure_invoice_values(uuid,date,uuid)') AS valores_financeiros,
  to_regprocedure('private.guard_departure_capacity()') AS limite_financeiro,
  to_regprocedure('private.lock_departure_financial_write()') AS trava_financeira,
  to_regclass('private.driver_cargo_limits') AS limites_motorista,
  to_regclass('private.operational_units') AS unidades_existentes,
  to_regclass('private.route_operational_units') AS vinculos_existentes,
  to_regclass('private.next_day_route_reservations') AS reservas_existentes;

SELECT md5(replace(pg_get_functiondef('public.create_route(text,text,date,uuid,uuid)'::regprocedure),chr(13),'')) AS create_route_md5,
  position('pg_advisory_xact_lock(20261118,5)' IN pg_get_functiondef('public.approve_distribution(uuid,integer)'::regprocedure))>0 AS aprovacao_tem_trava;

SELECT n.nspname,c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_select,
  has_table_privilege('authenticated',c.oid,'SELECT') AS authenticated_select
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE c.relkind='r' AND n.nspname IN ('public','private') AND c.relname IN
  ('profiles','routes','deliveries','events','delivery_departures','delivery_departure_requests','driver_cargo_limits')
ORDER BY n.nspname,c.relname;

SELECT schemaname,tablename,policyname,roles,cmd,qual,with_check FROM pg_policies
WHERE schemaname IN ('public','private') AND tablename IN
  ('profiles','routes','deliveries','events','delivery_departures','delivery_departure_requests','driver_cargo_limits')
ORDER BY schemaname,tablename,policyname;
COMMIT;
