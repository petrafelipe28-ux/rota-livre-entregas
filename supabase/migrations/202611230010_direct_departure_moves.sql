BEGIN;

DO $$
BEGIN
  IF to_regclass('public.delivery_departure_requests') IS NULL
    OR to_regprocedure('public.request_delivery_departure(uuid,integer,integer,text)') IS NULL
    OR to_regprocedure('public.review_delivery_departure(uuid,integer,boolean,text)') IS NULL
    OR to_regprocedure('public.release_delivery_departure(uuid,integer)') IS NULL
    OR to_regprocedure('public.save_departure_order(date,uuid,jsonb,uuid[])') IS NULL
    OR to_regprocedure('public.get_driver_operation(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Instale as migrations 007, 008 e 009 antes da 010';
  END IF;
END $$;

-- Compartilha a execução da mudança entre solicitações antigas e mudanças diretas.
create function private.apply_delivery_departure_review(
  p_request uuid,p_version integer,p_approve boolean,p_note text,p_direct boolean
)
returns void language plpgsql security definer set search_path='' as $$
declare
  req public.delivery_departure_requests;
  source public.routes;
  stop public.deliveries;
  wave public.delivery_departures;
  source_number integer;
  root_id uuid;
  destination uuid;
  next_position integer;
begin
  perform pg_advisory_xact_lock(20261118,5);
  select * into req from public.delivery_departure_requests where id=p_request for update;
  if req.id is null or req.status<>'pending' or req.version is distinct from p_version then
    raise exception 'Solicitação alterada. Atualize antes de continuar' using errcode='40001';
  end if;
  if p_approve is null or length(coalesce(p_note,''))>1000 or (not p_approve and length(btrim(coalesce(p_note,'')))<5) then
    raise exception 'Informe o motivo da rejeição';
  end if;
  if p_approve then
    -- start_route, configure_route e set_delivery_status bloqueiam a mesma rota.
    select * into source from public.routes where id=req.source_route_id for update;
    select * into stop from public.deliveries where id=req.delivery_id and route_id=source.id;
    -- Solicitações legadas mantêm a regra de aprovação da migration 007.
    if stop.id is null or stop.status<>'pending' or source.state<>'planned' or (not p_direct and source.released)
      or source.started_at is not null or source.completed_at is not null
      or source.driver_id<>req.driver_id or source.planned_date<>req.planned_date then
      raise exception 'A entrega ou a rota foi alterada. Rejeite a solicitação e revise a entrega';
    end if;
    source_number := coalesce((select number from public.delivery_departures where id=source.departure_id),1);
    if req.target_number<=source_number then raise exception 'Escolha uma saída futura disponível'; end if;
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
    if exists(select 1 from public.routes where id=destination
      and (state<>'planned' or released or started_at is not null or completed_at is not null)) then
      raise exception 'A rota de destino já foi liberada ou iniciada';
    end if;
    select coalesce(max(position),0)+1 into next_position from public.deliveries where route_id=destination;
    update public.deliveries set route_id=destination,position=next_position,updated_at=now() where id=stop.id;
    update public.deliveries set position=position-1 where route_id=source.id and position>stop.position;
    update public.routes set version=version+1 where id in (source.id,destination);
    update public.delivery_departures set version=version+1 where id in (wave.id,source.departure_id);
    if p_direct then
      insert into public.events(route_id,delivery_id,actor_id,kind,data)
        values(destination,stop.id,auth.uid(),'departure_moved',jsonb_build_object(
          'request',req.id,'source_route',source.id,'destination_route',destination,
          'source_number',source_number,
          'destination_number',wave.number,'reason',req.reason,
          'actor_role',(select role from public.profiles where id=auth.uid())));
    else
      insert into public.events(route_id,delivery_id,actor_id,kind,data)
        values(destination,stop.id,auth.uid(),'departure_received',jsonb_build_object('request',req.id,'source_route',source.id,'number',wave.number));
    end if;
  end if;
  update public.delivery_departure_requests set status=case when p_approve then 'approved' else 'rejected' end,
    target_departure_id=wave.id,reviewed_by=auth.uid(),reviewed_at=now(),review_note=nullif(btrim(p_note),''),version=version+1
    where id=req.id;
  if p_direct then return; end if;
  insert into public.events(route_id,delivery_id,actor_id,kind,data)
    values(req.source_route_id,req.delivery_id,auth.uid(),case when p_approve then 'departure_approved' else 'departure_rejected' end,
      jsonb_build_object('request',req.id,'number',req.target_number,'destination_route',destination));
end $$;


revoke execute on function private.apply_delivery_departure_review(uuid,integer,boolean,text,boolean)
  from public,anon,authenticated;

create or replace function public.review_delivery_departure(p_request uuid,p_version integer,p_approve boolean,p_note text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform private.apply_delivery_departure_review(p_request,p_version,p_approve,p_note,false);
end $$;

create function public.move_delivery_to_next_departure(p_delivery uuid,p_source uuid,p_version integer,p_reason text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  actor_role public.profiles.role%type;
  source public.routes;
  next_number integer;
  reason text := btrim(coalesce(p_reason,''));
  request_id uuid;
begin
  perform pg_advisory_xact_lock(20261118,5);
  select role into actor_role from public.profiles where id=actor and active for share;
  if actor_role is null then raise exception 'Entrega não autorizada' using errcode='42501'; end if;
  select * into source from public.routes where id=p_source for update;
  if source.id is null or (actor_role <> 'manager' and (
    source.driver_id <> actor or not (
      source.departure_id is not null or public.can_read_approved_distribution(source.id,p_delivery)
      or public.can_access_route(source.id)
    )
  )) then raise exception 'Entrega não autorizada' using errcode='42501'; end if;
  if source.version is distinct from p_version then
    raise exception 'Rota alterada. Atualize antes de continuar' using errcode='40001';
  end if;
  if source.state <> 'planned' or source.started_at is not null or source.completed_at is not null or not exists (
    select 1 from public.deliveries where id=p_delivery and route_id=source.id and status='pending'
  ) then raise exception 'Somente entregas pendentes de rotas planejadas que ainda não foram iniciadas podem mudar de saída'; end if;
  next_number := coalesce((select number from public.delivery_departures where id=source.departure_id),1)+1;
  if next_number > 99 then
    raise exception 'Não há uma próxima saída disponível';
  end if;
  if length(reason) not between 5 and 1000 then raise exception 'Informe o motivo da mudança de saída'; end if;
  insert into public.delivery_departure_requests(delivery_id,driver_id,source_route_id,target_number,planned_date,reason,requested_by)
    values(p_delivery,source.driver_id,source.id,next_number,source.planned_date,reason,actor)
    on conflict (delivery_id) where status='pending' do nothing returning id into request_id;
  if request_id is null then raise exception 'Já existe uma solicitação pendente para esta entrega'; end if;
  perform private.apply_delivery_departure_review(request_id,1,true,null,true);
  return request_id;
end $$;

revoke execute on function public.move_delivery_to_next_departure(uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.move_delivery_to_next_departure(uuid,uuid,integer,text) to authenticated;

create policy departure_moves_read on public.events for select to authenticated using (
  kind='departure_moved' and exists (
    select 1 from public.deliveries d join public.routes r on r.id=d.route_id
    join public.profiles p on p.id=r.driver_id
    where d.id=events.delivery_id and p.id=auth.uid() and p.role='driver' and p.active
  )
);

COMMIT;
