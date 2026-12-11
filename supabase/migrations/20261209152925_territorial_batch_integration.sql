-- Integração territorial por lote. Instalar apenas após revisão e autorização.
begin;
create table private.territorial_batch_items (
  item_id uuid primary key references public.distribution_items(id),
  plan_id uuid not null references private.cep_driver_plans(id),
  automatic boolean not null,
  driver_id uuid references public.profiles(id)
);
alter table private.territorial_batch_items enable row level security;
revoke all on private.territorial_batch_items from public,anon,authenticated;

-- Um único cálculo percorre o lote em ordem determinística; o estado local é
-- reconstruído igualmente na preparação e na revalidação da aprovação.
create function private.territorial_batch_decisions(p_batch uuid)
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

create function private.apply_territorial_batch(p_batch uuid) returns void language plpgsql security definer set search_path='' as $$
declare computed record; previous public.distribution_items;
begin
  for computed in select * from private.territorial_batch_decisions(p_batch) loop
    if computed.territorial then
      select * into previous from public.distribution_items where id=computed.item_id for update;
      update public.distribution_items set decision=computed.decision,manual_driver_id=computed.manual_driver where id=computed.item_id;
      insert into private.territorial_batch_items(item_id,plan_id,automatic,driver_id)
        values(computed.item_id,computed.plan_id,computed.automatic,computed.manual_driver)
      on conflict(item_id) do update set plan_id=excluded.plan_id,automatic=excluded.automatic,driver_id=excluded.driver_id;
      if previous.decision is distinct from computed.decision or previous.manual_driver_id is distinct from computed.manual_driver then
        insert into public.distribution_audit(batch_id,item_id,actor_id,kind,previous_driver_id,new_driver_id,data)
          values(p_batch,computed.item_id,auth.uid(),'territorial_suggested',nullif(previous.decision->>'driver_id','')::uuid,
            computed.manual_driver,jsonb_build_object('plan_id',computed.plan_id,'automatic',computed.automatic,'before',previous.decision,'after',computed.decision));
      end if;
    elsif exists(select 1 from private.territorial_batch_items where item_id=computed.item_id) then
      update public.distribution_items set decision=computed.decision,manual_driver_id=computed.manual_driver where id=computed.item_id;
      delete from private.territorial_batch_items where item_id=computed.item_id;
    end if;
  end loop;
end $$;
revoke all on function private.apply_territorial_batch(uuid) from public,anon,authenticated;

alter function public.prepare_distribution(date,jsonb) set schema private;
alter function private.prepare_distribution(date,jsonb) rename to prepare_distribution_before_territorial;
revoke all on function private.prepare_distribution_before_territorial(date,jsonb) from public,anon,authenticated;
create function public.prepare_distribution(p_date date,p_rows jsonb) returns uuid language plpgsql security definer set search_path='' as $$
declare result uuid;
begin
  perform pg_advisory_xact_lock(20261118,5);
  result:=private.prepare_distribution_before_territorial(p_date,p_rows);
  perform private.apply_territorial_batch(result);
  return result;
end $$;
revoke all on function public.prepare_distribution(date,jsonb) from public,anon,authenticated;
grant execute on function public.prepare_distribution(date,jsonb) to authenticated;

alter function public.recalculate_distribution(uuid,integer) set schema private;
alter function private.recalculate_distribution(uuid,integer) rename to recalculate_distribution_before_territorial;
revoke all on function private.recalculate_distribution_before_territorial(uuid,integer) from public,anon,authenticated;
create function public.recalculate_distribution(p_batch uuid,p_version integer) returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261118,5);
  perform private.recalculate_distribution_before_territorial(p_batch,p_version);
  perform private.apply_territorial_batch(p_batch);
end $$;
revoke all on function public.recalculate_distribution(uuid,integer) from public,anon,authenticated;
grant execute on function public.recalculate_distribution(uuid,integer) to authenticated;

alter function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) set schema private;
alter function private.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) rename to review_distribution_item_before_territorial;
revoke all on function private.review_distribution_item_before_territorial(uuid,integer,uuid,jsonb,boolean,uuid,text) from public,anon,authenticated;
create function public.review_distribution_item(p_batch uuid,p_version integer,p_item uuid,p_address jsonb,p_verify boolean,p_driver uuid,p_reason text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261118,5);
  perform private.lock_distribution(p_batch,p_version);
  delete from private.territorial_batch_items where item_id=p_item;
  perform private.review_distribution_item_before_territorial(p_batch,p_version,p_item,p_address,p_verify,p_driver,p_reason);
  perform private.apply_territorial_batch(p_batch);
  if p_driver is not null and exists(select 1 from private.territorial_batch_items where item_id=p_item and driver_id is distinct from p_driver) then
    raise exception 'Motorista não elegível para o CEP ou capacidade';
  end if;
end $$;
revoke all on function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) from public,anon,authenticated;
grant execute on function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) to authenticated;

alter function public.approve_distribution(uuid,integer) set schema private;
alter function private.approve_distribution(uuid,integer) rename to approve_distribution_before_territorial;
revoke all on function private.approve_distribution_before_territorial(uuid,integer) from public,anon,authenticated;
create function public.approve_distribution(p_batch uuid,p_version integer) returns integer language plpgsql security definer set search_path='' as $$
declare computed record; stored public.distribution_items; marker private.territorial_batch_items;
begin
  perform pg_advisory_xact_lock(20261118,5);
  perform private.lock_distribution(p_batch,p_version);
  -- Include inactive/ambiguous matches and prevent concurrent profile creation,
  -- renaming or reactivation from changing the candidate set mid-approval.
  lock table public.profiles in share mode;
  -- Trava todos os candidatos, não apenas os escolhidos, até o fim do commit.
  perform p.id from public.profiles p where p.id in (
    select a.profile_id from private.territorial_active_base b join private.territorial_route_drivers r on r.plan_id=b.plan_id
    cross join lateral public.resolve_territorial_driver_names(array[r.original_name]) a where a.profile_id is not null
  ) order by p.id for share;
  for computed in select * from private.territorial_batch_decisions(p_batch) loop
    select * into stored from public.distribution_items where id=computed.item_id;
    select * into marker from private.territorial_batch_items where item_id=computed.item_id;
    if computed.territorial or marker.item_id is not null then
      if not computed.territorial or marker.item_id is null or marker.plan_id is distinct from computed.plan_id
        or stored.decision is distinct from computed.decision or stored.manual_driver_id is distinct from computed.manual_driver then
        raise exception 'A base territorial, disponibilidade ou carga mudou. Recalcule o lote antes de aprovar' using errcode='40001';
      end if;
    end if;
  end loop;
  return private.approve_distribution_before_territorial(p_batch,p_version);
end $$;
revoke all on function public.approve_distribution(uuid,integer) from public,anon,authenticated;
grant execute on function public.approve_distribution(uuid,integer) to authenticated;
commit;
