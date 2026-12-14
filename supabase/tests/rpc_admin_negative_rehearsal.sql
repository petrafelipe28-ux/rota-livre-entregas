-- Teste negativo de autorização das 50 assinaturas administrativas do catálogo anterior.
-- Identidades sintéticas; executar somente dentro de transação revertida.
create temp table rotas_rpc_results(signature text,sqlstate text) on commit drop;
do $test$
declare driver_id uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); stmt text; outcome text;
begin
  insert into auth.users(id,email,raw_user_meta_data,raw_app_meta_data) values
    (driver_id,'rpc-test-'||driver_id||'@example.invalid','{"name":"Motorista ensaio RPC"}','{}');
  insert into auth.sessions(id,user_id,aal,created_at,updated_at) values(sid,driver_id,'aal1',clock_timestamp(),clock_timestamp());
  perform set_config('request.jwt.claim.sub',driver_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver_id,'session_id',sid,'aal','aal1','role','authenticated','amr',jsonb_build_array(jsonb_build_object('method','password')))::text,true);
  foreach stmt in array array[
    'select public.activate_cep_driver_plan(null::uuid)',
    'select public.activate_territorial_base(null::uuid)',
    'select public.append_cep_driver_chunk(null::uuid,null::integer,null::jsonb)',
    'select public.approve_distribution(null::uuid,null::integer)',
    'select public.assign_next_day_unit(null::uuid,null::text,null::uuid[],null::jsonb)',
    'select public.begin_cep_driver_plan(null::uuid,null::text,null::text,null::text,null::integer)',
    'select public.bind_territorial_driver_name(null::text,null::uuid,null::uuid)',
    'select public.configure_route(null::uuid,null::integer,null::uuid,null::uuid,null::boolean)',
    'select public.create_next_day_selected_routes(null::uuid,null::date,null::uuid,null::uuid[],null::jsonb)',
    'select public.create_route(null::text,null::text,null::date,null::uuid,null::uuid)',
    'select public.find_cep_driver_plan(null::text,null::text,null::text,null::integer)',
    'select public.get_cep_driver_plan_progress(null::uuid)',
    'select public.get_driver_operation(null::uuid)',
    'select public.get_next_day_route_units(null::uuid[])',
    'select public.get_territorial_driver_day(null::uuid,null::date)',
    'select public.get_territorial_driver_defaults(null::uuid)',
    'select public.import_deliveries(null::uuid,null::integer,null::jsonb)',
    'select public.import_delivery_file(null::uuid,null::integer,null::jsonb)',
    'select public.inspect_territorial_cep(null::text,null::date)',
    'select public.list_cep_driver_plans()',
    'select public.list_cep_route_options(null::uuid)',
    'select public.list_operational_units()',
    'select public.list_territorial_batch_origins(null::uuid)',
    'select public.list_territorial_route_drivers(null::uuid)',
    'select public.manage_territorial_route_driver(null::uuid,null::text,null::text,null::uuid,null::integer,null::integer)',
    'select public.move_planned_delivery(null::uuid,null::uuid,null::integer,null::uuid,null::integer)',
    'select public.prepare_distribution(null::date,null::jsonb)',
    'select public.read_cep_driver_plan(null::uuid,null::integer)',
    'select public.read_cep_route_plan(null::uuid,null::integer)',
    'select public.rebind_inactive_territorial_driver_name(null::text,null::uuid)',
    'select public.recalculate_distribution(null::uuid,null::integer)',
    'select public.refresh_single_driver_territorial_plan(null::uuid)',
    'select public.release_delivery_departure(null::uuid,null::integer)',
    'select public.reserve_driver_admin_action()',
    'select public.resolve_cep_route_group(null::uuid,null::text,null::uuid)',
    'select public.resolve_cep_route_row(null::uuid,null::integer,null::text,null::uuid,null::jsonb)',
    'select public.resolve_territorial_driver_names(null::text[])',
    'select public.resolve_territorial_route_conflict(null::uuid,null::integer,null::text,null::jsonb)',
    'select public.review_delivery_departure(null::uuid,null::integer,null::boolean,null::text)',
    'select public.review_distribution_item(null::uuid,null::integer,null::uuid,null::jsonb,null::boolean,null::uuid,null::text)',
    'select public.save_delivery_coverage(null::uuid,null::integer,null::jsonb)',
    'select public.search_territorial_ceps(null::uuid,null::integer,null::text,null::text,null::uuid,null::text)',
    'select public.set_driver_active(null::uuid,null::boolean)',
    'select public.set_driver_cargo_limit(null::uuid,null::integer,null::bigint)',
    'select public.set_territorial_driver_day(null::uuid,null::date,null::integer,null::boolean,null::integer,null::numeric)',
    'select public.set_territorial_driver_defaults(null::uuid,null::integer,null::boolean,null::integer,null::numeric)',
    'select public.territorial_plan_overview(null::uuid)',
    'select public.update_cep_driver_plan_row(null::uuid,null::integer,null::text,null::uuid,null::text,null::uuid)',
    'select public.verify_address(null::uuid,null::integer,null::text,null::text,null::text,null::text,null::double precision,null::double precision)',
    'select public.verify_address(null::uuid,null::integer,null::text,null::text,null::text,null::text,null::double precision,null::double precision,null::text)'
  ] loop
    outcome:='00000';
    execute 'set local role authenticated';
    begin
      execute stmt;
    exception when others then outcome:=sqlstate;
    end;
    execute 'reset role';
    insert into rotas_rpc_results values(stmt,outcome);
  end loop;
  if public.is_manager() or public.account_admin_allowed() or public.can_access_route(gen_random_uuid()) or public.can_read_approved_distribution(gen_random_uuid(),null) then raise exception 'Controle de papel/escopo indevido'; end if;
end $test$;
select count(*) as tested,count(*) filter(where sqlstate='42501') as denied,coalesce(jsonb_agg(jsonb_build_object('signature',signature,'state',sqlstate)) filter(where sqlstate<>'42501'),'[]'::jsonb) as exceptions from rotas_rpc_results;
