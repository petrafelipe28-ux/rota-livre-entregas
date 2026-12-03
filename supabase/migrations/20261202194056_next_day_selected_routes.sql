-- Migration de rotas selecionadas para o próximo dia.
-- Validar em homologação e conferir o catálogo antes de qualquer instalação.
-- Uma reserva específica protege a rota gerada, sem proibir as múltiplas
-- rotas iniciais anteriormente permitidas em outras datas.
begin;

do $$
begin
  if to_regprocedure('public.create_route(text,text,date,uuid,uuid)') is null
    or to_regprocedure('private.departure_invoice_values(uuid,date,uuid)') is null
    or to_regprocedure('private.guard_departure_capacity()') is null
    or to_regprocedure('private.lock_departure_financial_write()') is null
    or to_regclass('private.driver_cargo_limits') is null then
    raise exception 'Pré-requisitos financeiros ausentes';
  end if;
  if md5(replace(pg_get_functiondef('public.create_route(text,text,date,uuid,uuid)'::regprocedure),chr(13),''))
      <> '61760cbef80c0c548a2d63f224182ac7' then
    raise exception 'Definição de create_route diverge do catálogo revisado';
  end if;
end $$;

create table private.operational_units (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 150),
  active boolean not null default true
);
create table private.route_operational_units (
  route_id uuid primary key references public.routes(id),
  unit_id uuid not null references private.operational_units(id),
  assigned_by uuid not null references public.profiles(id),
  assigned_at timestamptz not null default now()
);
revoke all on private.operational_units,private.route_operational_units from public,anon,authenticated;

-- Reservas aplicam-se somente às rotas criadas por este fluxo, preservando
-- a possibilidade histórica de várias rotas iniciais em outros dias.
create table private.next_day_route_reservations (
  driver_id uuid not null references public.profiles(id), planned_date date not null,
  route_id uuid not null unique references public.routes(id),
  primary key(driver_id,planned_date)
);
revoke all on private.next_day_route_reservations from public,anon,authenticated;

create or replace function public.create_route(p_name text,p_region text,p_date date,p_driver uuid,p_vehicle uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare result uuid;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
   raise exception 'Criação de rotas exige isolamento READ COMMITTED' using errcode='25001';
 end if;
 perform pg_advisory_xact_lock(20261118,5);
 if exists(select 1 from private.next_day_route_reservations where driver_id=p_driver and planned_date=p_date)
   then raise exception 'Já existe rota do próximo dia para este motorista e data'; end if;
 if not exists(select 1 from profiles where id=p_driver and role='driver' and active) then raise exception 'Motorista inválido'; end if;
 insert into routes(name,region,planned_date,driver_id,vehicle_id) values(trim(p_name),p_region,p_date,p_driver,p_vehicle) returning id into result;
 insert into events(route_id,actor_id,kind) values(result,auth.uid(),'route_created'); return result;
end $$;

create function private.guard_next_day_reserved_scope() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if exists(select 1 from private.next_day_route_reservations x where x.route_id=old.id
   and (new.driver_id is distinct from x.driver_id or new.planned_date is distinct from x.planned_date or new.departure_id is not null)) then
   raise exception 'A rota reservada deve manter motorista, data e saída';
 end if;
 if new.departure_id is null and exists(select 1 from private.next_day_route_reservations x
   where x.driver_id=new.driver_id and x.planned_date=new.planned_date and x.route_id<>new.id) then
   raise exception 'Já existe rota do próximo dia para este motorista e data';
 end if;
 return new;
end $$;
revoke all on function private.guard_next_day_reserved_scope() from public,anon,authenticated;
create trigger guard_next_day_reserved_scope before update of driver_id,planned_date,departure_id on public.routes
for each row execute function private.guard_next_day_reserved_scope();

create function public.get_next_day_route_units(p_routes uuid[])
returns table(route_id uuid,unit_id uuid,unit_name text)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor ativo' using errcode='42501'; end if;
  return query select ru.route_id,ru.unit_id,u.name from private.route_operational_units ru
    join private.operational_units u on u.id=ru.unit_id and u.active where ru.route_id=any(p_routes);
end $$;
revoke all on function public.get_next_day_route_units(uuid[]) from public,anon,authenticated;
grant execute on function public.get_next_day_route_units(uuid[]) to authenticated;

create function public.list_operational_units() returns table(id uuid,name text)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor ativo' using errcode='42501'; end if;
  return query select u.id,u.name from private.operational_units u where u.active order by u.name,u.id;
end $$;
create function public.assign_next_day_unit(p_unit uuid,p_name text,p_routes uuid[],p_versions jsonb)
returns uuid language plpgsql security definer set search_path='' as $$
declare unit_id uuid := p_unit; r public.routes;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor ativo' using errcode='42501'; end if;
  if p_routes is null or cardinality(p_routes)=0 or array_position(p_routes,null) is not null
    or cardinality(p_routes)<>(select count(distinct x) from unnest(p_routes) x)
    or jsonb_typeof(p_versions) is distinct from 'object' then raise exception 'Seleção inválida'; end if;
  if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Criação de rotas exige isolamento READ COMMITTED' using errcode='25001';
  end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform id from public.routes where id=any(p_routes) order by id for update;
  if (select count(*) from public.routes where id=any(p_routes))<>cardinality(p_routes) then raise exception 'Rota inexistente'; end if;
  if exists(select 1 from public.routes where id=any(p_routes) and (state<>'planned' or released
    or started_at is not null or completed_at is not null or (p_versions->>id::text) is distinct from version::text))
    then raise exception 'Rota indisponível ou alterada' using errcode='40001'; end if;
  if exists(select 1 from private.route_operational_units where route_id=any(p_routes)) then raise exception 'Uma rota já possui unidade; revise antes de alterar'; end if;
  if unit_id is null then
    if length(btrim(coalesce(p_name,''))) not between 1 and 150 then raise exception 'Informe o nome da unidade'; end if;
    if exists(select 1 from private.operational_units where lower(btrim(name))=lower(btrim(p_name))) then raise exception 'Unidade já cadastrada'; end if;
    insert into private.operational_units(name) values(btrim(p_name)) returning id into unit_id;
  elsif not exists(select 1 from private.operational_units where id=unit_id and active) then raise exception 'Unidade indisponível'; end if;
  for r in select * from public.routes where id=any(p_routes) order by id loop
    insert into private.route_operational_units(route_id,unit_id,assigned_by) values(r.id,unit_id,auth.uid());
    update public.routes set version=version+1 where id=r.id;
    insert into public.events(route_id,actor_id,kind,data) values(r.id,auth.uid(),'operational_unit_assigned',jsonb_build_object('unit',unit_id));
  end loop;
  return unit_id;
end $$;
revoke all on function public.list_operational_units(),public.assign_next_day_unit(uuid,text,uuid[],jsonb) from public,anon,authenticated;
grant execute on function public.list_operational_units(),public.assign_next_day_unit(uuid,text,uuid[],jsonb) to authenticated;

create function public.create_next_day_selected_routes(
  p_driver uuid, p_source_date date, p_unit uuid, p_ids uuid[], p_versions jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  target public.routes;
  source public.routes;
  delivery_record record;
  cap bigint;
  projected numeric;
  source_ids uuid[];
  operation_id uuid := gen_random_uuid();
  target_day date := p_source_date + 1;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor ativo' using errcode='42501'; end if;
  if p_driver is null or p_source_date is null or p_unit is null or p_ids is null or cardinality(p_ids)=0
    or array_position(p_ids,null) is not null or cardinality(p_ids)<>(select count(distinct x) from unnest(p_ids) x)
    or jsonb_typeof(p_versions) is distinct from 'object'
  then raise exception 'Seleção ou versões inválidas'; end if;
  if current_setting('transaction_isolation') not in ('read committed','read uncommitted') then
    raise exception 'Criação de rotas exige isolamento READ COMMITTED' using errcode='25001';
  end if;
  perform pg_advisory_xact_lock(20261118,5);
  -- Bloqueia todas as rotas das três saídas, inclusive a terceira não
  -- selecionada, antes de conferir a completude das pendências.
  perform r.id from public.routes r where r.driver_id=p_driver and r.planned_date=p_source_date
    and (r.departure_id is null or exists(select 1 from public.delivery_departures w
      where w.id=r.departure_id and w.number in (2,3))) order by r.id for update;
  perform d.id from public.deliveries d join public.routes r on r.id=d.route_id
    where r.driver_id=p_driver and r.planned_date=p_source_date
      and (r.departure_id is null or exists(select 1 from public.delivery_departures w
        where w.id=r.departure_id and w.number in (2,3))) order by d.id for update of d;
  if (select count(*) from public.deliveries d where d.id=any(p_ids)) <> cardinality(p_ids) then
    raise exception 'Entrega inexistente ou alterada' using errcode='40001';
  end if;
  if exists(select 1 from public.delivery_departure_requests req where req.delivery_id=any(p_ids) and req.status='pending') then
    raise exception 'Resolva as solicitações de saída pendentes antes de criar a rota';
  end if;
  if exists(select 1 from public.deliveries d join public.routes r on r.id=d.route_id
    left join public.delivery_departures w on w.id=r.departure_id
    left join private.route_operational_units ru on ru.route_id=r.id
    where d.id=any(p_ids) and (d.status<>'pending' or r.driver_id<>p_driver or r.planned_date<>p_source_date
      or ru.unit_id is distinct from p_unit or r.state<>'planned' or r.released
      or r.started_at is not null or r.completed_at is not null
      or (r.departure_id is not null and (w.id is null or w.number not in (2,3) or w.released_at is not null))
      or (p_versions->>r.id::text) is distinct from r.version::text)) then
    raise exception 'Entrega, rota ou versão incompatível; atualize a prévia' using errcode='40001';
  end if;
  if exists(select 1 from public.routes r join public.deliveries d on d.route_id=r.id
    join public.delivery_departures w on w.id=r.departure_id
    join private.route_operational_units ru on ru.route_id=r.id
    where r.driver_id=p_driver and r.planned_date=p_source_date and ru.unit_id=p_unit
      and w.number=3 and d.status='pending' and not (d.id=any(p_ids))) then
    raise exception 'Inclua todas as pendências da terceira saída';
  end if;
  if exists(select 1 from public.routes r join public.deliveries d on d.route_id=r.id
    join public.delivery_departures w on w.id=r.departure_id
    left join private.route_operational_units ru on ru.route_id=r.id
    where r.driver_id=p_driver and r.planned_date=p_source_date and w.number=3
      and d.status='pending' and ru.route_id is null) then
    raise exception 'Existem rotas pendentes da terceira saída sem unidade atribuída';
  end if;
  if exists(select 1 from public.routes r where r.driver_id=p_driver and r.planned_date=target_day and r.departure_id is null) then
    raise exception 'Já existe primeira saída para esse motorista e data';
  end if;
  if not exists(select 1 from public.profiles where id=p_driver and active and role='driver') then raise exception 'Motorista inativo'; end if;
  if not exists(select 1 from private.operational_units where id=p_unit and active) then raise exception 'Unidade operacional inexistente ou inativa'; end if;
  select limit_cents into cap from private.driver_cargo_limits where driver_id=p_driver;
  select coalesce(sum(amount),0)*100 into projected from (
    select max(d.invoice_amount) amount from public.deliveries d where d.id=any(p_ids) and d.invoice_amount is not null
    group by case when btrim(d.nfe_key) ~ '^[0-9]{44}$' then btrim(d.nfe_key) else d.id::text end
  ) invoices;
  if cap is not null and projected>cap then raise exception 'A primeira saída do próximo dia não tem saldo financeiro suficiente'; end if;
  select r.* into source from public.routes r join public.deliveries d on d.route_id=r.id
    where d.id=p_ids[1];
  select array_agg(distinct d.route_id) into source_ids from public.deliveries d where d.id=any(p_ids);
  insert into public.routes(name,region,planned_date,driver_id,vehicle_id)
    values(left(source.name||' - próximo dia',150),source.region,target_day,p_driver,source.vehicle_id) returning * into target;
  insert into private.next_day_route_reservations(driver_id,planned_date,route_id) values(p_driver,target_day,target.id);
  insert into private.route_operational_units(route_id,unit_id,assigned_by) values(target.id,p_unit,auth.uid());
  for delivery_record in select d.id,d.route_id,d.scheduled_date,s.ordinality from unnest(p_ids) with ordinality s(id,ordinality)
    join public.deliveries d on d.id=s.id order by s.ordinality loop
    update public.deliveries set route_id=target.id,position=delivery_record.ordinality,
      scheduled_date=target_day,updated_at=now() where id=delivery_record.id;
    insert into public.events(route_id,delivery_id,actor_id,kind,data) values
      (delivery_record.route_id,delivery_record.id,auth.uid(),'next_workday_moved_out',
       jsonb_build_object('operation',operation_id,'target',target.id,'source_date',p_source_date,
         'destination_date',target_day,'previous_scheduled_date',delivery_record.scheduled_date)),
      (target.id,delivery_record.id,auth.uid(),'next_workday_moved_in',
       jsonb_build_object('operation',operation_id,'source',delivery_record.route_id,
         'source_date',p_source_date,'destination_date',target_day));
  end loop;
  with compact as (
    select d.id, row_number() over(partition by d.route_id order by d.position,d.id) as new_position
    from public.deliveries d where d.route_id=any(source_ids)
  ) update public.deliveries d set position=c.new_position from compact c
    where d.id=c.id and d.position is distinct from c.new_position;
  update public.routes set version=version+1 where id=any(source_ids) or id=target.id;
  update public.delivery_departures set version=version+1 where id in (
    select departure_id from public.routes where id=any(source_ids) and departure_id is not null
  );
  return jsonb_build_object('operation',operation_id,'target',target.id,'date',target_day,'count',cardinality(p_ids));
end $$;
revoke all on function public.create_next_day_selected_routes(uuid,date,uuid,uuid[],jsonb) from public,anon,authenticated;
grant execute on function public.create_next_day_selected_routes(uuid,date,uuid,uuid[],jsonb) to authenticated;
commit;
