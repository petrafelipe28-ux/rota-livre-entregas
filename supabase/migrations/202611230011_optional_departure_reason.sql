BEGIN;

-- A mudança direta grava uma string vazia quando não há justificativa.
-- A RPC de solicitação legada conserva sua própria validação de motivo.
alter table public.delivery_departure_requests
  drop constraint delivery_departure_requests_reason_check,
  add constraint delivery_departure_requests_reason_check check (length(btrim(reason)) <= 1000);

create or replace function public.move_delivery_to_next_departure(p_delivery uuid,p_source uuid,p_version integer,p_reason text)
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
  if length(reason) > 1000 then raise exception 'O motivo pode ter no máximo 1000 caracteres'; end if;
  insert into public.delivery_departure_requests(delivery_id,driver_id,source_route_id,target_number,planned_date,reason,requested_by)
    values(p_delivery,source.driver_id,source.id,next_number,source.planned_date,reason,actor)
    on conflict (delivery_id) where status='pending' do nothing returning id into request_id;
  if request_id is null then raise exception 'Já existe uma solicitação pendente para esta entrega'; end if;
  perform private.apply_delivery_departure_review(request_id,1,true,null,true);
  return request_id;
end $$;

COMMIT;
