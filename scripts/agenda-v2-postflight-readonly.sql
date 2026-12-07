-- Somente leitura. Aplicável depois da instalação autorizada e confirmada.
BEGIN READ ONLY;
SELECT n.nspname,c.relname,c.relrowsecurity,
  has_table_privilege('anon',c.oid,'SELECT') AS anon_select,
  has_table_privilege('authenticated',c.oid,'SELECT') AS authenticated_direct_select
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='private' AND c.relkind='r' AND c.relname IN
  ('operational_units','route_operational_units','next_day_route_reservations')
ORDER BY c.relname;

SELECT p.proname,pg_get_function_identity_arguments(p.oid) AS argumentos,p.prosecdef,p.proconfig,
  has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname IN
  ('get_next_day_route_units','list_operational_units','assign_next_day_unit','create_next_day_selected_routes')
ORDER BY p.proname;

SELECT t.tgname,pg_get_triggerdef(t.oid) AS definicao FROM pg_trigger t
WHERE t.tgrelid='public.routes'::regclass AND t.tgname='guard_next_day_reserved_scope' AND NOT t.tgisinternal;
COMMIT;
