-- ENSAIO por padrão: ROLLBACK. Reversão antes de qualquer uso territorial.
-- Reverter a versão web primeiro, suspender operações e obter backup/autorizações.
-- Bloqueia caso já existam dados territoriais; após uso exige recuperação incremental específica.
-- Mantém todas as tabelas e históricos, e desativa as RPCs novas. Não reaplique a migration:
-- para reativar a central, prepare uma migration corretiva/reconcilie o histórico.
begin;
set local lock_timeout='3s';
set local statement_timeout='45s';
select pg_advisory_xact_lock(20261118,5);
lock table public.profiles in share row exclusive mode;
lock table private.cep_driver_plans,private.cep_driver_plan_rows,private.territorial_active_base,private.territorial_route_drivers,
  private.territorial_driver_codes,private.territorial_driver_aliases,private.territorial_batch_items,
  private.territorial_driver_defaults, private.territorial_driver_defaults_audit, private.territorial_route_driver_exclusions, private.territorial_route_driver_audit in access exclusive mode;
do $guard$
begin
  if exists(select 1 from private.cep_driver_plans)
    or exists(select 1 from private.cep_driver_plan_rows)
    or exists(select 1 from private.territorial_active_base)
    or exists(select 1 from private.territorial_route_drivers)
    or exists(select 1 from private.territorial_driver_codes)
    or exists(select 1 from private.territorial_driver_aliases)
    or exists(select 1 from private.territorial_batch_items)
    or exists(select 1 from private.territorial_driver_defaults)
    or exists(select 1 from private.territorial_driver_defaults_audit)
    or exists(select 1 from private.territorial_route_driver_exclusions)
    or exists(select 1 from private.territorial_route_driver_audit)
    or exists(select 1 from public.distribution_batches)
    or exists(select 1 from public.deliveries)
  then raise exception 'Reversão bloqueada: dados operacionais ou territoriais existem. Preserve-os e use correção incremental.'; end if;
end $guard$;
revoke all on function public.manage_territorial_route_driver(uuid,text,text,uuid,integer,integer) from public,anon,authenticated;
revoke all on function public.rebind_inactive_territorial_driver_name(text,uuid) from public,anon,authenticated;
revoke all on function public.get_territorial_driver_defaults(uuid) from public,anon,authenticated;
revoke all on function public.set_territorial_driver_defaults(uuid,integer,boolean,integer,numeric) from public,anon,authenticated;
revoke all on function public.territorial_plan_overview(uuid) from public,anon,authenticated;
revoke all on function public.search_territorial_ceps(uuid,integer,text,text,uuid,text) from public,anon,authenticated;
revoke all on function public.list_territorial_batch_origins(uuid) from public,anon,authenticated;
revoke all on function public.resolve_territorial_route_conflict(uuid,integer,text,jsonb) from public,anon,authenticated;
-- Restore os wrappers de inspeção/refresh preservados pela migration.
drop function public.refresh_single_driver_territorial_plan(uuid);
alter function private.refresh_territorial_before_route_management(uuid) rename to refresh_single_driver_territorial_plan;
alter function private.refresh_single_driver_territorial_plan(uuid) set schema public;
revoke all on function public.refresh_single_driver_territorial_plan(uuid) from public,anon,authenticated;
grant execute on function public.refresh_single_driver_territorial_plan(uuid) to authenticated;
drop function public.inspect_territorial_cep(text,date);
alter function private.inspect_territorial_cep_before_defaults(text,date) rename to inspect_territorial_cep;
alter function private.inspect_territorial_cep(text,date) set schema public;
revoke all on function public.inspect_territorial_cep(text,date) from public,anon,authenticated;
grant execute on function public.inspect_territorial_cep(text,date) to authenticated;
create or replace function private.territorial_batch_decisions(p_batch uuid)
returns table(item_id uuid,decision jsonb,manual_driver uuid,territorial boolean,automatic boolean,plan_id uuid)
language plpgsql security definer set search_path='' as $$
declare
  batch public.distribution_batches; item public.distribution_items; marker private.territorial_batch_items;
  inspection jsonb; candidate jsonb; proposed jsonb; chosen jsonb; workday date;
  driver uuid; requested uuid; code text; key text; state jsonb:='{}'::jsonb; entry jsonb;
  current_count integer; current_volumes numeric; current_weight numeric; current_null_volumes integer; current_null_weight integer;
  incoming_volumes numeric; incoming_weight numeric; amount numeric; financial_limit bigint;
  best_count integer; best_priority integer; priority integer; active_plan uuid;
  result_decision jsonb; result_manual uuid; is_territorial boolean; is_automatic boolean;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  select * into batch from public.distribution_batches where id=p_batch;
  if batch.id is null then raise exception 'Lote inexistente'; end if;
  select b.plan_id into active_plan from private.territorial_active_base b where b.singleton;
  -- Reserve a carga das decisões legadas antes de alocar pedidos territoriais.
  -- A ordem da planilha não pode permitir ultrapassar a capacidade diária
  -- quando uma entrega legada aparece depois de uma territorial.
  for item in
    select i.* from public.distribution_items i where i.batch_id=p_batch
    order by exists(
      select 1 from private.cep_driver_plan_rows r
      where r.plan_id=active_plan and r.cep=i.payload->>'postal_code'
    ), i.line, i.id
  loop
    select * into marker from private.territorial_batch_items m where m.item_id=item.id;
    requested:=case when marker.item_id is not null and marker.automatic and marker.driver_id is not distinct from item.manual_driver_id then null else item.manual_driver_id end;
    result_decision:=private.distribution_decision(item.payload,batch.fallback_date,requested);
    result_manual:=requested; is_territorial:=false; is_automatic:=false;
    workday:=coalesce(nullif(item.payload->>'scheduled_date','')::date,batch.fallback_date);
    incoming_volumes:=nullif(item.payload->>'volumes','')::numeric;
    incoming_weight:=nullif(item.payload->>'weight','')::numeric;
    amount:=nullif(item.payload->>'invoice_amount','')::numeric;
    if incoming_volumes<0 or incoming_volumes>1000000 or incoming_volumes<>trunc(incoming_volumes)
      or incoming_weight<0 or incoming_weight>100000000 or incoming_weight='NaN'::numeric then
      raise exception 'Peso ou volumes inválidos';
    end if;
    if active_plan is not null and coalesce(item.payload->>'postal_code','') ~ '^[0-9]{8}$' then
      inspection:=public.inspect_territorial_cep(item.payload->>'postal_code',workday);
      if inspection->>'status'<>'no_coverage' then
        is_territorial:=true; is_automatic:=requested is null; chosen:=null; best_count:=null; best_priority:=null;
        if inspection->>'status'='ok' then
          for candidate in select value from jsonb_array_elements(inspection->'candidates') loop
            if candidate->>'profile_id' is null or candidate->>'available' is distinct from 'true' then continue; end if;
            driver:=(candidate->>'profile_id')::uuid;
            if requested is not null and driver<>requested then continue; end if;
            proposed:=private.distribution_decision(item.payload,batch.fallback_date,driver);
            if proposed->>'reason'<>'manual' then continue; end if;
            key:=driver::text||':'||workday::text; entry:=state->key;
            if entry is null then
              select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
                count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
              into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
              from public.deliveries d join public.routes r on r.id=d.route_id
              where r.driver_id=driver and r.planned_date=workday;
              entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
                'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
            end if;
            if candidate->>'max_volumes' is not null and (incoming_volumes is null or (entry->>'unknown_volumes')::integer>0
              or (entry->>'volumes')::numeric+incoming_volumes>(candidate->>'max_volumes')::numeric) then continue; end if;
            if candidate->>'max_weight' is not null and (incoming_weight is null or (entry->>'unknown_weight')::integer>0
              or (entry->>'weight')::numeric+incoming_weight>(candidate->>'max_weight')::numeric) then continue; end if;
            select limit_cents into financial_limit from private.driver_cargo_limits where driver_id=driver;
            -- O limite é por saída. A seleção exata e os valores acumulados por
            -- saída continuam a cargo de choose_import_departure na aprovação.
            if financial_limit is not null and (amount is null or amount*100>financial_limit) then continue; end if;
            priority:=(candidate->>'priority')::integer;
            if best_count is null or (entry->>'count')::integer<best_count or
              ((entry->>'count')::integer=best_count and priority<best_priority) then
              chosen:=jsonb_build_object('driver',driver,'decision',proposed,'key',key,'entry',entry);
              best_count:=(entry->>'count')::integer;best_priority:=priority;
            end if;
          end loop;
        end if;
        if chosen is null then
          result_decision:=jsonb_build_object('reason','cep_driver_review');result_manual:=null;
        else
          result_manual:=(chosen->>'driver')::uuid; result_decision:=chosen->'decision';
        end if;
      end if;
    end if;
    -- Uma decisão legada de proximidade já revisada deve continuar intacta e
    -- participar da carga, mesmo quando não tem equivalente em decision().
    if not is_territorial and marker.item_id is null then
      result_decision:=item.decision;result_manual:=item.manual_driver_id;
    end if;
    -- Acumula as decisões legadas reservadas primeiro e as territoriais anteriores.
    if result_decision->>'driver_id' is not null then
      driver:=(result_decision->>'driver_id')::uuid; key:=driver::text||':'||workday::text; entry:=state->key;
      if entry is null then
        select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
          count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
        into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
        from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=driver and r.planned_date=workday;
        entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
          'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
      end if;
      entry:=jsonb_build_object('count',(entry->>'count')::integer+1,
        'volumes',(entry->>'volumes')::numeric+coalesce(incoming_volumes,0),
        'weight',(entry->>'weight')::numeric+coalesce(incoming_weight,0),
        'unknown_volumes',(entry->>'unknown_volumes')::integer+case when incoming_volumes is null then 1 else 0 end,
        'unknown_weight',(entry->>'unknown_weight')::integer+case when incoming_weight is null then 1 else 0 end);
      state:=jsonb_set(state,array[key],entry,true);
    end if;
    item_id:=item.id;decision:=result_decision;manual_driver:=result_manual;
    territorial:=is_territorial;automatic:=is_automatic;plan_id:=case when is_territorial then active_plan else null end;
    return next;
  end loop;
end $$;

revoke all on function private.territorial_batch_decisions(uuid) from public,anon,authenticated;
do $verify$
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid='private.territorial_batch_decisions(uuid)'::regprocedure) is distinct from md5(replace($expected$
declare
  batch public.distribution_batches; item public.distribution_items; marker private.territorial_batch_items;
  inspection jsonb; candidate jsonb; proposed jsonb; chosen jsonb; workday date;
  driver uuid; requested uuid; code text; key text; state jsonb:='{}'::jsonb; entry jsonb;
  current_count integer; current_volumes numeric; current_weight numeric; current_null_volumes integer; current_null_weight integer;
  incoming_volumes numeric; incoming_weight numeric; amount numeric; financial_limit bigint;
  best_count integer; best_priority integer; priority integer; active_plan uuid;
  result_decision jsonb; result_manual uuid; is_territorial boolean; is_automatic boolean;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  select * into batch from public.distribution_batches where id=p_batch;
  if batch.id is null then raise exception 'Lote inexistente'; end if;
  select b.plan_id into active_plan from private.territorial_active_base b where b.singleton;
  -- Reserve a carga das decisões legadas antes de alocar pedidos territoriais.
  -- A ordem da planilha não pode permitir ultrapassar a capacidade diária
  -- quando uma entrega legada aparece depois de uma territorial.
  for item in
    select i.* from public.distribution_items i where i.batch_id=p_batch
    order by exists(
      select 1 from private.cep_driver_plan_rows r
      where r.plan_id=active_plan and r.cep=i.payload->>'postal_code'
    ), i.line, i.id
  loop
    select * into marker from private.territorial_batch_items m where m.item_id=item.id;
    requested:=case when marker.item_id is not null and marker.automatic and marker.driver_id is not distinct from item.manual_driver_id then null else item.manual_driver_id end;
    result_decision:=private.distribution_decision(item.payload,batch.fallback_date,requested);
    result_manual:=requested; is_territorial:=false; is_automatic:=false;
    workday:=coalesce(nullif(item.payload->>'scheduled_date','')::date,batch.fallback_date);
    incoming_volumes:=nullif(item.payload->>'volumes','')::numeric;
    incoming_weight:=nullif(item.payload->>'weight','')::numeric;
    amount:=nullif(item.payload->>'invoice_amount','')::numeric;
    if incoming_volumes<0 or incoming_volumes>1000000 or incoming_volumes<>trunc(incoming_volumes)
      or incoming_weight<0 or incoming_weight>100000000 or incoming_weight='NaN'::numeric then
      raise exception 'Peso ou volumes inválidos';
    end if;
    if active_plan is not null and coalesce(item.payload->>'postal_code','') ~ '^[0-9]{8}$' then
      inspection:=public.inspect_territorial_cep(item.payload->>'postal_code',workday);
      if inspection->>'status'<>'no_coverage' then
        is_territorial:=true; is_automatic:=requested is null; chosen:=null; best_count:=null; best_priority:=null;
        if inspection->>'status'='ok' then
          for candidate in select value from jsonb_array_elements(inspection->'candidates') loop
            if candidate->>'profile_id' is null or candidate->>'available' is distinct from 'true' then continue; end if;
            driver:=(candidate->>'profile_id')::uuid;
            if requested is not null and driver<>requested then continue; end if;
            proposed:=private.distribution_decision(item.payload,batch.fallback_date,driver);
            if proposed->>'reason'<>'manual' then continue; end if;
            key:=driver::text||':'||workday::text; entry:=state->key;
            if entry is null then
              select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
                count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
              into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
              from public.deliveries d join public.routes r on r.id=d.route_id
              where r.driver_id=driver and r.planned_date=workday;
              entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
                'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
            end if;
            if candidate->>'max_volumes' is not null and (incoming_volumes is null or (entry->>'unknown_volumes')::integer>0
              or (entry->>'volumes')::numeric+incoming_volumes>(candidate->>'max_volumes')::numeric) then continue; end if;
            if candidate->>'max_weight' is not null and (incoming_weight is null or (entry->>'unknown_weight')::integer>0
              or (entry->>'weight')::numeric+incoming_weight>(candidate->>'max_weight')::numeric) then continue; end if;
            select limit_cents into financial_limit from private.driver_cargo_limits where driver_id=driver;
            -- O limite é por saída. A seleção exata e os valores acumulados por
            -- saída continuam a cargo de choose_import_departure na aprovação.
            if financial_limit is not null and (amount is null or amount*100>financial_limit) then continue; end if;
            priority:=(candidate->>'priority')::integer;
            if best_count is null or (entry->>'count')::integer<best_count or
              ((entry->>'count')::integer=best_count and priority<best_priority) then
              chosen:=jsonb_build_object('driver',driver,'decision',proposed,'key',key,'entry',entry);
              best_count:=(entry->>'count')::integer;best_priority:=priority;
            end if;
          end loop;
        end if;
        if chosen is null then
          result_decision:=jsonb_build_object('reason','cep_driver_review');result_manual:=null;
        else
          result_manual:=(chosen->>'driver')::uuid; result_decision:=chosen->'decision';
        end if;
      end if;
    end if;
    -- Uma decisão legada de proximidade já revisada deve continuar intacta e
    -- participar da carga, mesmo quando não tem equivalente em decision().
    if not is_territorial and marker.item_id is null then
      result_decision:=item.decision;result_manual:=item.manual_driver_id;
    end if;
    -- Acumula as decisões legadas reservadas primeiro e as territoriais anteriores.
    if result_decision->>'driver_id' is not null then
      driver:=(result_decision->>'driver_id')::uuid; key:=driver::text||':'||workday::text; entry:=state->key;
      if entry is null then
        select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
          count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
        into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
        from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=driver and r.planned_date=workday;
        entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
          'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
      end if;
      entry:=jsonb_build_object('count',(entry->>'count')::integer+1,
        'volumes',(entry->>'volumes')::numeric+coalesce(incoming_volumes,0),
        'weight',(entry->>'weight')::numeric+coalesce(incoming_weight,0),
        'unknown_volumes',(entry->>'unknown_volumes')::integer+case when incoming_volumes is null then 1 else 0 end,
        'unknown_weight',(entry->>'unknown_weight')::integer+case when incoming_weight is null then 1 else 0 end);
      state:=jsonb_set(state,array[key],entry,true);
    end if;
    item_id:=item.id;decision:=result_decision;manual_driver:=result_manual;
    territorial:=is_territorial;automatic:=is_automatic;plan_id:=case when is_territorial then active_plan else null end;
    return next;
  end loop;
end $expected$,chr(13),'')) then raise exception 'Motor anterior não restaurado'; end if;
end $verify$;
select true as reversal_verified;
rollback;
