BEGIN;

-- O total por saída soma uma vez cada chave NF-e, pelo maior valor informado.
-- Sem chave válida, cada registro com valor informado é contado separadamente.
create function private.departure_invoice_values(p_driver uuid,p_date date,p_wave uuid)
returns table(invoice_key text,amount numeric) language sql stable security definer set search_path='' as $$
  select case when btrim(d.nfe_key) ~ '^[0-9]{44}$' then btrim(d.nfe_key) else d.id::text end, max(d.invoice_amount)
  from public.deliveries d join public.routes r on r.id=d.route_id
  where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from p_wave
    and d.invoice_amount is not null
  group by 1
$$;

create function private.departure_has_capacity(p_driver uuid,p_date date,p_wave uuid,p_cap bigint,p_key text,p_amount numeric)
returns boolean language sql stable security definer set search_path='' as $$
  select p_cap is null or (coalesce(sum(i.amount),0) +
    greatest(coalesce(p_amount,0)-coalesce(max(i.amount) filter (where i.invoice_key=btrim(p_key) and btrim(p_key) ~ '^[0-9]{44}$'),0),0))*100 <= p_cap
  from private.departure_invoice_values(p_driver,p_date,p_wave) i
$$;

create function private.choose_import_departure(p_source public.routes,p_key text,p_amount numeric)
returns public.routes language plpgsql security definer set search_path='' as $$
declare
  cap bigint;
  wave public.delivery_departures;
  target public.routes;
  wave_number integer;
begin
  select limit_cents into cap from private.driver_cargo_limits where driver_id=p_source.driver_id;
  if cap is null or private.departure_has_capacity(p_source.driver_id,p_source.planned_date,null,cap,p_key,p_amount) then
    return p_source;
  end if;
  if coalesce(p_amount,0)*100>cap then
    raise exception 'O valor da NF excede o limite financeiro de uma saída';
  end if;
  for wave_number in 2..99 loop
    select * into wave from public.delivery_departures
      where driver_id=p_source.driver_id and planned_date=p_source.planned_date and number=wave_number for update;
    if wave.released_at is not null then continue; end if;
    if wave.id is not null then
      if exists(select 1 from public.routes r where r.departure_id=wave.id
        and (r.state<>'planned' or r.released or r.started_at is not null or r.completed_at is not null))
        or not private.departure_has_capacity(p_source.driver_id,p_source.planned_date,wave.id,cap,p_key,p_amount) then
        continue;
      end if;
    else
      insert into public.delivery_departures(driver_id,planned_date,number)
        values(p_source.driver_id,p_source.planned_date,wave_number) returning * into wave;
    end if;
    select * into target from public.routes where departure_id=wave.id and origin_route_id=p_source.id for update;
    if target.id is null then
      insert into public.routes(name,region,planned_date,driver_id,vehicle_id,departure_id,origin_route_id)
        values(p_source.name,p_source.region,p_source.planned_date,p_source.driver_id,p_source.vehicle_id,wave.id,p_source.id)
        returning * into target;
    end if;
    return target;
  end loop;
  raise exception 'Nenhuma próxima saída tem capacidade financeira e está disponível';
end $$;

-- O novo importador seleciona a rota antes do INSERT e devolve os IDs na
-- ordem original para que origem do arquivo e dados de cobertura sejam preservados.
drop trigger guard_departure_import on public.deliveries;

create function private.guard_departure_capacity()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  target public.routes;
  cap bigint;
begin
  if tg_op='UPDATE' then
    if new.route_id=old.route_id or exists(
      select 1 from public.routes a join public.routes b on a.driver_id=b.driver_id and a.planned_date=b.planned_date
        and a.departure_id is not distinct from b.departure_id
      where a.id=old.route_id and b.id=new.route_id
    ) then return new; end if;
  end if;
  select * into target from public.routes where id=new.route_id;
  select limit_cents into cap from private.driver_cargo_limits where driver_id=target.driver_id;
  if cap is not null and not private.departure_has_capacity(target.driver_id,target.planned_date,target.departure_id,
      cap,new.nfe_key,new.invoice_amount) then
    raise exception 'A saída de destino não tem saldo financeiro para esta entrega';
  end if;
  return new;
end $$;

create trigger guard_departure_capacity before insert or update of route_id on public.deliveries
for each row execute function private.guard_departure_capacity();

create function private.guard_route_financial_assignment()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  cap bigint;
  projected numeric;
begin
  if new.driver_id is not distinct from old.driver_id and new.planned_date is not distinct from old.planned_date then
    return new;
  end if;
  if not exists(select 1 from public.deliveries where route_id=old.id) then return new; end if;
  select limit_cents into cap from private.driver_cargo_limits where driver_id=new.driver_id;
  if cap is null then return new; end if;
  select coalesce(sum(amount),0)*100 into projected from (
    select max(rows.amount) as amount from (
      select invoice_key,amount from private.departure_invoice_values(new.driver_id,new.planned_date,new.departure_id)
      union all
      select case when btrim(d.nfe_key) ~ '^[0-9]{44}$' then btrim(d.nfe_key) else d.id::text end,d.invoice_amount
      from public.deliveries d where d.route_id=old.id
    ) rows group by rows.invoice_key
  ) invoices;
  if projected>cap then raise exception 'A atribuição desta rota ultrapassa o limite financeiro da saída'; end if;
  return new;
end $$;

create trigger guard_route_financial_assignment before update of driver_id,planned_date on public.routes
for each row execute function private.guard_route_financial_assignment();

create function private.import_with_departure_capacity(p_route uuid, p_version integer, p_rows jsonb)
returns table(revision integer, delivery_ids uuid[]) language plpgsql security definer set search_path = '' as $$
declare
  r public.routes;
  item jsonb;
  pos integer;
  destination public.routes;
  amount numeric;
  imported uuid;
begin
  perform pg_advisory_xact_lock(20261118,5);
  delivery_ids := '{}';
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Importação deve ter entre 1 e 1000 entregas';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 1000
      or octet_length(p_rows::text) > 2 * 1024 * 1024 then
    raise exception 'O lote excede o limite de entregas ou dados';
  end if;
  select * into r from public.routes where id = p_route for update;
  if r.id is null then raise exception 'Rota inexistente'; end if;
  if r.version is distinct from p_version then
    raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  if r.departure_id is not null then raise exception 'Importe na saída inicial. Use uma solicitação para transferir a entrega'; end if;
  if r.state <> 'planned' then raise exception 'Importe antes de iniciar a rota'; end if;
  for item in select * from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(item) <> 'object' then raise exception 'Linha de importação inválida'; end if;
    if coalesce(item->>'postal_code', '') !~ '^[0-9]{8}$' then raise exception 'CEP inválido'; end if;
    amount := nullif(item->>'invoice_amount', '')::numeric;
    select * into destination from private.choose_import_departure(r,coalesce(item->>'nfe_key',''),amount);
    select coalesce(max(d.position),0)+1 into pos from public.deliveries d where d.route_id=destination.id;
    insert into public.deliveries(
      route_id, position, customer, address, postal_code, city, state,
      order_number, invoice_number, invoice_series, nfe_key, delivery_reference,
      district, invoice_amount, order_amount,
      volumes, weight, phone, lat, lng, address_note, scheduled_date
    ) values (
      destination.id, pos, btrim(item->>'customer'), btrim(item->>'address'), item->>'postal_code',
      btrim(item->>'city'), upper(item->>'state'), btrim(coalesce(item->>'order_number','')),
      btrim(coalesce(item->>'invoice_number','')), btrim(coalesce(item->>'invoice_series','')),
      coalesce(item->>'nfe_key',''), btrim(coalesce(item->>'delivery_reference','')),
      nullif(btrim(item->>'district'), ''), amount,
      nullif(item->>'order_amount', '')::numeric,
      nullif(item->>'volumes','')::integer, nullif(item->>'weight','')::numeric,
      coalesce(item->>'phone',''), nullif(item->>'lat','')::double precision,
      nullif(item->>'lng','')::double precision,
      coalesce(item->>'address_note','Endereço importado; conferir antes de validar coordenadas.'),
      nullif(item->>'scheduled_date','')::date
    ) returning id into imported;
    delivery_ids:=array_append(delivery_ids,imported);
    if destination.id<>r.id then
      update public.routes set version=version+1 where id=destination.id;
      update public.delivery_departures set version=version+1 where id=destination.departure_id;
      insert into public.events(route_id,delivery_id,actor_id,kind,data)
        values(destination.id,imported,auth.uid(),'departure_limit_redirected',jsonb_build_object('source_route',r.id));
    end if;
  end loop;
  update public.routes set version = version + 1 where id = p_route;
  insert into public.events(route_id, actor_id, kind, data)
    values (p_route, auth.uid(), 'deliveries_imported', jsonb_build_object('count', jsonb_array_length(p_rows)));
  revision:=r.version+1;
  return next;
end $$;

create or replace function public.import_deliveries(p_route uuid,p_version integer,p_rows jsonb)
returns integer language sql security definer set search_path='' as $$
  select result.revision from private.import_with_departure_capacity(p_route,p_version,p_rows) result
$$;

create or replace function public.import_delivery_file(p_route uuid,p_version integer,p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  row_index integer := 0;
  imported_ids uuid[];
  revision integer;
  imported uuid;
  item jsonb;
begin
  perform pg_advisory_xact_lock(20261118,5);
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Lote inválido'; end if;
  if jsonb_array_length(p_rows) not between 1 and 1000 or octet_length(p_rows::text)>5*1024*1024 then
    raise exception 'O lote deve ter até 1.000 entregas e 5 MiB de dados';
  end if;
  if exists(select 1 from jsonb_array_elements(p_rows) i where
    jsonb_typeof(i->'row') is distinct from 'object' or jsonb_typeof(i->'source') is distinct from 'object') then
    raise exception 'Linha de importação inválida';
  end if;
  select result.revision,result.delivery_ids into revision,imported_ids from private.import_with_departure_capacity(p_route,p_version,
    (select jsonb_agg(value->'row' order by ordinality) from jsonb_array_elements(p_rows) with ordinality)) result;
  for item in select value from jsonb_array_elements(p_rows) loop
    row_index:=row_index+1;
    imported:=imported_ids[row_index];
    update public.deliveries set notes=coalesce(item->'row'->>'notes','')
      where id=imported;
    insert into public.delivery_import_sources(delivery_id,actor_id,source) values(imported,auth.uid(),item->'source');
  end loop;
  return revision;
end $$;

create or replace function public.approve_distribution(p_batch uuid,p_version integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  batch public.distribution_batches;
  group_data record;
  target public.routes;
  route_id_value uuid;
  row_index integer;
  imported_ids uuid[];
  item public.distribution_items;
  imported uuid;
  sequence uuid[];
begin
  perform pg_advisory_xact_lock(20261118,5);
  batch := private.lock_distribution(p_batch,p_version);
  -- Preserve também as candidatas que perderam a comparação até o fim da aprovação.
  perform p.id from public.profiles p
  where p.id in (
    select (i.decision->>'driver_id')::uuid from public.distribution_items i where i.batch_id=batch.id
    union
    select (r->>'driver_id')::uuid from public.distribution_items i
    cross join lateral jsonb_array_elements(i.decision->'rules') r
    where i.batch_id=batch.id and i.decision->>'reason'='route_proximity'
  )
  order by p.id for share;
  if exists(select 1 from public.distribution_items i where i.batch_id=batch.id and i.decision->>'driver_id' is null) then
    raise exception 'Resolva todas as pendências antes de aprovar';
  end if;
  perform r.id from public.routes r where r.id in (
    select (c->>'route_id')::uuid from public.distribution_items i
    cross join lateral jsonb_array_elements(i.decision#>'{proximity,comparisons}') c
    where i.batch_id=batch.id and i.decision->>'reason'='route_proximity'
  ) order by r.id for update;
  if exists(select 1 from public.distribution_items i where i.batch_id=batch.id
    and case when i.decision->>'reason'='route_proximity' then
      i.decision#>>'{proximity,fingerprint}' is distinct from private.distribution_proximity_hash(private.distribution_proximity_plan(i,batch.fallback_date))
    else
      i.decision is distinct from private.distribution_decision(i.payload,batch.fallback_date,i.manual_driver_id)
    end) then
    raise exception 'As coberturas, endereços ou rotas mudaram. Recalcule o lote antes de aprovar';
  end if;
  for group_data in
    select (i.decision->>'driver_id')::uuid as driver,(i.decision->>'date')::date as day,
      (i.decision->>'route_id')::uuid as matched_route,
      jsonb_agg(i.payload || jsonb_build_object('scheduled_date', i.decision->'date') order by i.line) as rows
    from public.distribution_items i where i.batch_id=batch.id group by 1,2,3 order by 1,2,3 nulls first
  loop
    if group_data.matched_route is not null then
      select * into target from public.routes where id=group_data.matched_route and driver_id=group_data.driver
        and planned_date=group_data.day and departure_id is null and state='planned' and not released for update;
      if target.id is null then raise exception 'A rota mudou. Recalcule o lote antes de aprovar'; end if;
    else
      select r.* into target from private.distribution_routes t
      join public.routes r on r.id=t.route_id where t.driver_id=group_data.driver and t.planned_date=group_data.day
      for update of r;
      if target.id is null or target.departure_id is not null or target.released or target.state<>'planned'
        or target.driver_id<>group_data.driver or target.planned_date<>group_data.day then
        -- Reutiliza um único planejamento compatível. Se houver vários, cria
        -- um rascunho próprio em vez de escolher entre rotas do gestor.
        select r.* into target from public.routes r
        where r.id=(
          select (array_agg(candidate.id))[1] from (
            select id from public.routes where driver_id=group_data.driver and planned_date=group_data.day
            and departure_id is null and state='planned' and not released limit 2
          ) candidate having count(*)=1
        ) and r.driver_id=group_data.driver and r.planned_date=group_data.day and r.departure_id is null and r.state='planned' and not r.released
        for update;
        if target.id is null then
          route_id_value := public.create_route(
            'Distribuição · ' || to_char(group_data.day,'DD/MM/YYYY'),
            'Distribuição por cobertura',group_data.day,group_data.driver,null
          );
          select * into target from public.routes where id=route_id_value;
        end if;
        insert into private.distribution_routes(driver_id,planned_date,route_id)
        values(group_data.driver,group_data.day,target.id)
        on conflict(driver_id,planned_date) do update set route_id=excluded.route_id;
      end if;
    end if;
    select result.delivery_ids into imported_ids from private.import_with_departure_capacity(target.id,target.version,group_data.rows) result;
    row_index:=0;
    for item in
      select i.* from public.distribution_items i where i.batch_id=batch.id
      and (i.decision->>'driver_id')::uuid=group_data.driver and (i.decision->>'date')::date=group_data.day
      and (i.decision->>'route_id')::uuid is not distinct from group_data.matched_route order by i.line
    loop
      row_index:=row_index+1;
      imported:=imported_ids[row_index];
      update public.deliveries set notes=coalesce(item.payload->>'notes',''),
        district=coalesce(district,item.decision->>'district'),
        coverage_region=item.decision#>>'{rule,name}',
        lat=(item.decision->>'lat')::double precision,lng=(item.decision->>'lng')::double precision,
        address_verified=item.decision->>'lat' is not null,
        address_note=case when item.decision->>'lat' is null then 'Endereço conferido. Coordenadas pendentes.'
          else 'Endereço e coordenadas conferidos na distribuição.' end
      where id=imported;
      update public.distribution_items set delivery_id=imported where id=item.id;
    end loop;
    if group_data.matched_route is not null then
      select array_agg(d.id order by coalesce(anchor.position,d.position),case when anchor.id is null then 0 else 1 end,i.line)
      into sequence from public.deliveries d
      left join public.distribution_items i on i.delivery_id=d.id and i.batch_id=batch.id and i.decision->>'reason'='route_proximity'
      left join public.deliveries anchor on anchor.id=(i.decision->>'after_stop_id')::uuid and anchor.route_id=target.id
      where d.route_id=target.id;
      if cardinality(sequence)>0 then perform public.reorder_deliveries(target.id,target.version+1,sequence); end if;
    end if;
    insert into public.events(route_id,actor_id,kind,data)
    values(target.id,auth.uid(),'distribution_approved',jsonb_build_object('count',jsonb_array_length(group_data.rows)));
  end loop;
  update public.distribution_batches set approved_at=now(),approved_by=auth.uid(),version=version+1 where id=batch.id;
  insert into public.distribution_audit(batch_id,actor_id,kind) values(batch.id,auth.uid(),'approved');
  return batch.total;
end $$;

alter function public.set_driver_cargo_limit(uuid,integer,bigint) set schema private;
revoke all on function private.set_driver_cargo_limit(uuid,integer,bigint) from public,anon,authenticated;
create function public.set_driver_cargo_limit(p_driver uuid,p_version integer,p_limit_cents bigint)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261118,5);
  perform private.set_driver_cargo_limit(p_driver,p_version,p_limit_cents);
end $$;
revoke all on function public.set_driver_cargo_limit(uuid,integer,bigint) from public,anon,authenticated;
grant execute on function public.set_driver_cargo_limit(uuid,integer,bigint) to authenticated;

alter function public.configure_route(uuid,integer,uuid,uuid,boolean) set schema private;
revoke all on function private.configure_route(uuid,integer,uuid,uuid,boolean) from public,anon,authenticated;
create function public.configure_route(p_route uuid,p_version integer,p_driver uuid,p_vehicle uuid,p_released boolean)
returns integer language plpgsql security definer set search_path='' as $$
begin
  perform pg_advisory_xact_lock(20261118,5);
  return private.configure_route(p_route,p_version,p_driver,p_vehicle,p_released);
end $$;
revoke all on function public.configure_route(uuid,integer,uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.configure_route(uuid,integer,uuid,uuid,boolean) to authenticated;

create function public.get_departure_financial_summaries(p_driver uuid,p_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  cap bigint;
begin
  if not public.is_manager() and (auth.uid() is distinct from p_driver or not exists(
    select 1 from public.profiles where id=p_driver and active and role='driver'
  )) then raise exception 'Consulta exclusiva do gestor ou motorista responsável' using errcode='42501'; end if;
  select limit_cents into cap from private.driver_cargo_limits where driver_id=p_driver;
  return (
    select jsonb_agg(jsonb_build_object('number',wave.number,'limit_cents',cap::text,
      'invoice_cents',trunc(coalesce((select sum(amount) from private.departure_invoice_values(p_driver,p_date,wave.id)),0)*100)::text,
      'delivery_count',(select count(*) from public.deliveries d join public.routes r on r.id=d.route_id
        where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from wave.id),
      'redirected_count',(select count(*) from public.events e join public.routes r on r.id=e.route_id
        where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from wave.id
          and e.kind='departure_limit_redirected')
    ) order by wave.number)
    from (select null::uuid as id,1 as number union all
      select w.id,w.number::integer from public.delivery_departures w where w.driver_id=p_driver and w.planned_date=p_date) wave
  );
end $$;

revoke all on function private.departure_invoice_values(uuid,date,uuid),
  private.departure_has_capacity(uuid,date,uuid,bigint,text,numeric),private.choose_import_departure(public.routes,text,numeric),
  private.guard_departure_capacity(),private.guard_route_financial_assignment(),
  private.import_with_departure_capacity(uuid,integer,jsonb) from public,anon,authenticated;
revoke all on function public.get_departure_financial_summaries(uuid,date) from public,anon,authenticated;
grant execute on function public.get_departure_financial_summaries(uuid,date) to authenticated;

COMMIT;
