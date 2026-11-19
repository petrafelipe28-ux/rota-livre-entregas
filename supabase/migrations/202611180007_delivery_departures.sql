-- MIGRATION 007 REVISADA para instalar DEPOIS das migrations 005 e 006.
-- Revisão: limita leitura de saídas ao próprio motorista e impede transferência de rota já liberada.
-- Execute somente UMA VEZ, na base correta, com backup recuperável.
BEGIN;
DO $preflight$
BEGIN
  IF to_regclass('public.delivery_coverages') IS NULL
     OR to_regclass('public.distribution_batches') IS NULL THEN
    RAISE EXCEPTION 'A migration 005 precisa estar instalada antes da 007';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname='private' AND p.proname='distribution_proximity_plan'
  ) THEN
    RAISE EXCEPTION 'A migration 006 precisa estar instalada antes da 007';
  END IF;
  IF to_regclass('public.delivery_departures') IS NOT NULL THEN
    RAISE EXCEPTION 'A migration 007 já foi iniciada ou instalada: não execute novamente';
  END IF;
END;
$preflight$;

-- Uma saída futura reúne trechos operacionais das rotas de origem do mesmo motorista e data.
create table public.delivery_departures (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles(id),
  planned_date date not null,
  number smallint not null check (number between 2 and 99),
  released_at timestamptz,
  released_by uuid references public.profiles(id),
  version integer not null default 1,
  unique (driver_id,planned_date,number)
);

alter table public.routes
  add column departure_id uuid references public.delivery_departures(id),
  add column origin_route_id uuid references public.routes(id),
  add constraint departure_route_origin check (
    (departure_id is null and origin_route_id is null)
    or (departure_id is not null and origin_route_id is not null and origin_route_id<>id)
  );
create unique index departure_origin_route on public.routes(departure_id,origin_route_id) where departure_id is not null;
create index route_departure_origin on public.routes(origin_route_id) where origin_route_id is not null;

create table public.delivery_departure_requests (
  id uuid primary key default gen_random_uuid(),
  delivery_id uuid not null references public.deliveries(id),
  driver_id uuid not null references public.profiles(id),
  source_route_id uuid not null references public.routes(id),
  target_departure_id uuid references public.delivery_departures(id),
  target_number smallint not null check (target_number between 2 and 99),
  planned_date date not null,
  reason text not null check (length(btrim(reason)) between 5 and 1000),
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  version integer not null default 1,
  requested_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  review_note text,
  check ((target_departure_id is not null)=(status='approved'))
);
create unique index one_pending_departure_request on public.delivery_departure_requests(delivery_id) where status='pending';
create index departure_requests_driver on public.delivery_departure_requests(driver_id,created_at);

alter table public.delivery_departures enable row level security;
alter table public.delivery_departure_requests enable row level security;
revoke all on public.delivery_departures,public.delivery_departure_requests from public,anon,authenticated;
grant select on public.delivery_departures,public.delivery_departure_requests to authenticated;
create policy departures_read on public.delivery_departures for select to authenticated using (
  public.is_manager() or (driver_id=auth.uid() and exists(
    select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='driver'
  ))
);
create policy departure_requests_read on public.delivery_departure_requests for select to authenticated using (
  public.is_manager() or (driver_id=auth.uid() and exists(
    select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='driver'
  ))
);
-- Leitura do planejamento aprovado. As RPCs de execução continuam exigindo uma rota liberada.
create policy future_routes_read on public.routes for select to authenticated using (
  departure_id is not null and driver_id=auth.uid() and exists(
    select 1 from public.profiles p where p.id=auth.uid() and p.active and p.role='driver'
  )
);
create policy future_deliveries_read on public.deliveries for select to authenticated using (
  exists (
    select 1 from public.routes r
    where r.id = route_id and r.departure_id is not null
      and r.driver_id = auth.uid()
      and exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.active and p.role = 'driver'
      )
  )
);

-- A aprovação do lote autoriza a leitura dos seus pedidos. A liberação é
-- obrigatória para iniciar a rota e atualizar suas entregas.
create function public.can_read_approved_distribution(p_route uuid,p_delivery uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.routes r join public.profiles p on p.id=r.driver_id
    join public.deliveries d on d.route_id=r.id
    join public.distribution_items i on i.delivery_id=d.id
    join public.distribution_batches b on b.id=i.batch_id
    where r.id=p_route and r.departure_id is null and p.id=auth.uid() and p.active and p.role='driver'
      and (p_delivery is null or d.id=p_delivery) and b.approved_at is not null
  )
$$;
revoke execute on function public.can_read_approved_distribution(uuid,uuid) from public,anon,authenticated;
grant execute on function public.can_read_approved_distribution(uuid,uuid) to authenticated;
create policy approved_routes_read on public.routes for select to authenticated using (
  public.can_read_approved_distribution(id,null)
);
create policy approved_deliveries_read on public.deliveries for select to authenticated using (
  public.can_read_approved_distribution(route_id,id)
);

create function private.guard_departure_route()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  wave public.delivery_departures;
  origin public.routes;
begin
  if tg_op='UPDATE' and (new.departure_id is distinct from old.departure_id
    or new.origin_route_id is distinct from old.origin_route_id) then
    raise exception 'A origem e a saída da rota são fixas';
  end if;
  if new.departure_id is not null then
    select * into wave from public.delivery_departures where id=new.departure_id;
    select * into origin from public.routes where id=new.origin_route_id;
    if origin.id is null or origin.departure_id is not null or wave.id is null
      or new.driver_id is distinct from wave.driver_id or new.planned_date is distinct from wave.planned_date
      or (tg_op='INSERT' and (new.planned_date is distinct from origin.planned_date or new.region is distinct from origin.region))
      or (tg_op='UPDATE' and new.region is distinct from old.region) then
      raise exception 'A saída deve manter o motorista, a data e a região da rota de origem';
    end if;
    if new.released is distinct from (wave.released_at is not null) then
      raise exception 'Libere a saída inteira na área Saídas e solicitações';
    end if;
  end if;
  return new;
end $$;
create trigger guard_departure_route before insert or update of departure_id,origin_route_id,driver_id,planned_date,region,released
on public.routes for each row execute function private.guard_departure_route();

create function private.guard_departure_import()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from public.routes r where r.id=new.route_id and r.departure_id is not null) then
    raise exception 'Importe na saída inicial. Use uma solicitação para transferir a entrega';
  end if;
  return new;
end $$;
create trigger guard_departure_import before insert on public.deliveries
for each row execute function private.guard_departure_import();

create function public.request_delivery_departure(p_delivery uuid,p_version integer,p_number integer,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  manager boolean := public.is_manager();
  source public.routes;
  stop public.deliveries;
  current_number smallint;
  request_id uuid;
begin
  perform pg_advisory_xact_lock(20261118,5);
  select r.* into source from public.routes r join public.deliveries d on d.route_id=r.id
    where d.id=p_delivery for update of r;
  if source.id is null or (not manager and not public.can_access_route(source.id)
    and not public.can_read_approved_distribution(source.id,p_delivery)) then
    raise exception 'Entrega não autorizada' using errcode='42501';
  end if;
  if source.version is distinct from p_version then
    raise exception 'Rota alterada. Atualize antes de solicitar' using errcode='40001';
  end if;
  select * into stop from public.deliveries where id=p_delivery and route_id=source.id;
  if stop.id is null or stop.status<>'pending' or source.state<>'planned' or source.released then
    raise exception 'Somente entregas pendentes de rotas planejadas podem mudar de saída';
  end if;
  select number into current_number from public.delivery_departures where id=source.departure_id and released_at is null;
  if (source.departure_id is not null and current_number is null)
    or p_number is null or p_number not between 2 and 99 or p_number<=coalesce(current_number,1)
    or (not manager and (p_number<>2 or source.departure_id is not null)) then
    raise exception 'Escolha uma saída futura disponível';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 5 and 1000 then
    raise exception 'Informe o motivo da mudança de saída';
  end if;
  if exists(select 1 from public.delivery_departures w where w.driver_id=source.driver_id
    and w.planned_date=source.planned_date and w.number=p_number and w.released_at is not null) then
    raise exception 'A saída de destino já foi liberada';
  end if;
  insert into public.delivery_departure_requests(delivery_id,driver_id,source_route_id,target_number,planned_date,reason,requested_by)
  values(stop.id,source.driver_id,source.id,p_number,source.planned_date,btrim(p_reason),actor)
  on conflict (delivery_id) where status='pending' do nothing returning id into request_id;
  if request_id is null then raise exception 'Já existe uma solicitação pendente para esta entrega'; end if;
  insert into public.events(route_id,delivery_id,actor_id,kind,data)
    values(source.id,stop.id,actor,'departure_requested',jsonb_build_object('request',request_id,'number',p_number));
  return request_id;
end $$;

create function public.review_delivery_departure(p_request uuid,p_version integer,p_approve boolean,p_note text)
returns void language plpgsql security definer set search_path='' as $$
declare
  req public.delivery_departure_requests;
  source public.routes;
  stop public.deliveries;
  wave public.delivery_departures;
  root_id uuid;
  destination uuid;
  next_position integer;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  select * into req from public.delivery_departure_requests where id=p_request for update;
  if req.id is null or req.status<>'pending' or req.version is distinct from p_version then
    raise exception 'Solicitação alterada. Atualize antes de continuar' using errcode='40001';
  end if;
  if p_approve is null or length(coalesce(p_note,''))>1000 or (not p_approve and length(btrim(coalesce(p_note,'')))<5) then
    raise exception 'Informe o motivo da rejeição';
  end if;
  if p_approve then
    select * into source from public.routes where id=req.source_route_id for update;
    select * into stop from public.deliveries where id=req.delivery_id and route_id=source.id;
    if stop.id is null or stop.status<>'pending' or source.state<>'planned' or source.released
      or source.driver_id<>req.driver_id or source.planned_date<>req.planned_date
      or (source.departure_id is not null and source.released) then
      raise exception 'A entrega ou a rota foi alterada. Rejeite a solicitação e revise a entrega';
    end if;
    perform id from public.profiles where id=req.driver_id and role='driver' and active for share;
    if not found then raise exception 'Motorista inativo'; end if;
    insert into public.delivery_departures(driver_id,planned_date,number)
      values(req.driver_id,req.planned_date,req.target_number)
      on conflict(driver_id,planned_date,number) do nothing;
    select * into wave from public.delivery_departures w
      where w.driver_id=req.driver_id and w.planned_date=req.planned_date and w.number=req.target_number for update;
    if wave.released_at is not null then raise exception 'A saída de destino já foi liberada'; end if;
    root_id := coalesce(source.origin_route_id,source.id);
    select id into destination from public.routes where departure_id=wave.id and origin_route_id=root_id for update;
    if destination is null then
      insert into public.routes(name,region,planned_date,driver_id,vehicle_id,departure_id,origin_route_id)
        values(source.name,source.region,source.planned_date,source.driver_id,source.vehicle_id,wave.id,root_id)
        returning id into destination;
    end if;
    select coalesce(max(position),0)+1 into next_position from public.deliveries where route_id=destination;
    update public.deliveries set route_id=destination,position=next_position,updated_at=now() where id=stop.id;
    update public.deliveries set position=position-1 where route_id=source.id and position>stop.position;
    update public.routes set version=version+1 where id in (source.id,destination);
    update public.delivery_departures set version=version+1 where id in (wave.id,source.departure_id);
    insert into public.events(route_id,delivery_id,actor_id,kind,data)
      values(destination,stop.id,auth.uid(),'departure_received',jsonb_build_object('request',req.id,'source_route',source.id,'number',wave.number));
  end if;
  update public.delivery_departure_requests set status=case when p_approve then 'approved' else 'rejected' end,
    target_departure_id=wave.id,reviewed_by=auth.uid(),reviewed_at=now(),review_note=nullif(btrim(p_note),''),version=version+1
    where id=req.id;
  insert into public.events(route_id,delivery_id,actor_id,kind,data)
    values(req.source_route_id,req.delivery_id,auth.uid(),case when p_approve then 'departure_approved' else 'departure_rejected' end,
      jsonb_build_object('request',req.id,'number',req.target_number,'destination_route',destination));
end $$;

create function public.release_delivery_departure(p_departure uuid,p_version integer)
returns void language plpgsql security definer set search_path='' as $$
declare
  wave public.delivery_departures;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  select * into wave from public.delivery_departures where id=p_departure for update;
  if wave.id is null or wave.version is distinct from p_version or wave.released_at is not null then
    raise exception 'Saída alterada. Atualize antes de continuar' using errcode='40001';
  end if;
  perform id from public.profiles where id=wave.driver_id and role='driver' and active for share;
  if not found then raise exception 'Motorista inativo'; end if;
  perform id from public.routes where departure_id=wave.id order by id for update;
  if not exists(select 1 from public.routes r join public.deliveries d on d.route_id=r.id where r.departure_id=wave.id) then
    raise exception 'A saída está sem entregas';
  end if;
  update public.delivery_departures set released_at=now(),released_by=auth.uid(),version=version+1 where id=wave.id;
  update public.routes set released=true,version=version+1 where departure_id=wave.id;
  insert into public.events(route_id,actor_id,kind,data)
    select id,auth.uid(),'departure_released',jsonb_build_object('departure',wave.id,'number',wave.number)
    from public.routes where departure_id=wave.id;
end $$;

revoke execute on function public.request_delivery_departure(uuid,integer,integer,text),
  public.review_delivery_departure(uuid,integer,boolean,text),public.release_delivery_departure(uuid,integer)
  from public,anon,authenticated;
grant execute on function public.request_delivery_departure(uuid,integer,integer,text),
  public.review_delivery_departure(uuid,integer,boolean,text),public.release_delivery_departure(uuid,integer)
  to authenticated;

-- Mantém as entradas anteriores e restringe a importação e a distribuição à primeira saída.
create or replace function public.move_planned_delivery(
  p_delivery uuid, p_source uuid, p_source_version integer,
  p_target uuid, p_target_version integer
) returns void language plpgsql security definer set search_path = '' as $$
declare
  source public.routes;
  target public.routes;
  stop public.deliveries;
  target_position integer;
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode = '42501';
  end if;
  if p_source is not distinct from p_target then raise exception 'Escolha outra rota'; end if;
  if exists(select 1 from public.routes r where r.id in (p_source,p_target) and r.departure_id is not null) then
    raise exception 'Use uma solicitação para mudar a saída';
  end if;
  -- Toda alteração de sequência ou status também trava a linha da rota.
  perform id from public.routes where id in (p_source, p_target) order by id for update;
  select * into source from public.routes where id = p_source;
  select * into target from public.routes where id = p_target;
  if source.id is null or target.id is null then raise exception 'Rota inexistente'; end if;
  if source.version is distinct from p_source_version or target.version is distinct from p_target_version then
    raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  if source.state <> 'planned' or target.state <> 'planned'
     or source.driver_id <> target.driver_id or source.planned_date <> target.planned_date then
    raise exception 'Escolha rotas planejadas do mesmo motorista e da mesma data';
  end if;
  select * into stop from public.deliveries where id = p_delivery and route_id = source.id;
  if stop.id is null or stop.status <> 'pending' then raise exception 'Escolha uma entrega pendente da rota'; end if;
  select coalesce(max(position), 0) + 1 into target_position from public.deliveries where route_id = target.id;

  update public.deliveries set route_id = target.id, position = target_position, updated_at = now() where id = stop.id;
  update public.deliveries set position = position - 1 where route_id = source.id and position > stop.position;
  update public.routes set version = version + 1 where id in (source.id, target.id);
  insert into public.events(route_id, delivery_id, actor_id, kind) values
    (source.id, stop.id, auth.uid(), 'delivery_moved_out'),
    (target.id, stop.id, auth.uid(), 'delivery_moved_in');
end $$;

create or replace function private.distribution_proximity_plan(p_item public.distribution_items, p_date date)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  decision jsonb := private.distribution_decision(p_item.payload,p_date,p_item.manual_driver_id);
  drivers uuid[];
  routes jsonb;
  ready boolean;
begin
  if decision->>'reason'<>'ambiguous' or decision->>'lat' is null or decision->>'lng' is null then return null; end if;
  select array_agg(distinct (c->>'driver_id')::uuid order by (c->>'driver_id')::uuid),
    bool_and((c->>'enough_evidence')::boolean)
  into drivers,ready from jsonb_array_elements(decision->'rules') c where (c->>'available')::boolean;
  if coalesce(cardinality(drivers),0)<2 or not ready then return null; end if;

  with planned as (
    select r.id,r.version,r.driver_id from public.routes r
    where r.planned_date=(decision->>'date')::date and r.driver_id=any(drivers)
      and r.departure_id is null and r.state='planned' and not r.released
      and exists(select 1 from public.deliveries d where d.route_id=r.id)
    order by r.id limit 9
  ), verified as (
    select r.id,r.version,r.driver_id,
      jsonb_agg(jsonb_build_object('id',d.id,'lat',d.lat,'lng',d.lng) order by d.position) as stops,
      count(*) between 2 and 80 and bool_and(d.address_verified and d.status='pending') as complete
    from planned r join public.deliveries d on d.route_id=r.id
    group by r.id,r.version,r.driver_id
  )
  select jsonb_agg(jsonb_build_object('id',id,'driver_id',driver_id,'version',version,'stops',stops) order by id),
    count(*) between 2 and 8 and count(distinct driver_id)=cardinality(drivers) and bool_and(complete)
  into routes,ready from verified;
  if not ready then return null; end if;
  return jsonb_build_object('decision',decision,'routes',routes);
end $$;

create or replace function public.approve_distribution(p_batch uuid,p_version integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  batch public.distribution_batches;
  group_data record;
  target public.routes;
  route_id_value uuid;
  last_position integer;
  item public.distribution_items;
  imported uuid;
  sequence uuid[];
begin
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
    select coalesce(max(d.position),0) into last_position from public.deliveries d where d.route_id=target.id;
    perform public.import_deliveries(target.id,target.version,group_data.rows);
    for item in
      select i.* from public.distribution_items i where i.batch_id=batch.id
      and (i.decision->>'driver_id')::uuid=group_data.driver and (i.decision->>'date')::date=group_data.day
      and (i.decision->>'route_id')::uuid is not distinct from group_data.matched_route order by i.line
    loop
      last_position:=last_position+1;
      update public.deliveries set notes=coalesce(item.payload->>'notes',''),
        district=coalesce(district,item.decision->>'district'),
        coverage_region=item.decision#>>'{rule,name}',
        lat=(item.decision->>'lat')::double precision,lng=(item.decision->>'lng')::double precision,
        address_verified=item.decision->>'lat' is not null,
        address_note=case when item.decision->>'lat' is null then 'Endereço conferido. Coordenadas pendentes.'
          else 'Endereço e coordenadas conferidos na distribuição.' end
      where route_id=target.id and position=last_position returning id into imported;
      update public.distribution_items set delivery_id=imported where id=item.id;
    end loop;
    if group_data.matched_route is not null then
      select array_agg(d.id order by coalesce(anchor.position,d.position),case when anchor.id is null then 0 else 1 end,i.line)
      into sequence from public.deliveries d
      left join public.distribution_items i on i.delivery_id=d.id and i.batch_id=batch.id and i.decision->>'reason'='route_proximity'
      left join public.deliveries anchor on anchor.id=(i.decision->>'after_stop_id')::uuid and anchor.route_id=target.id
      where d.route_id=target.id;
      perform public.reorder_deliveries(target.id,target.version+1,sequence);
    end if;
    insert into public.events(route_id,actor_id,kind,data)
    values(target.id,auth.uid(),'distribution_approved',jsonb_build_object('count',jsonb_array_length(group_data.rows)));
  end loop;
  update public.distribution_batches set approved_at=now(),approved_by=auth.uid(),version=version+1 where id=batch.id;
  insert into public.distribution_audit(batch_id,actor_id,kind) values(batch.id,auth.uid(),'approved');
  return batch.total;
end $$;

COMMIT;
