
begin;

alter table public.routes add column origin_number bigint;
create sequence private.route_origin_numbers;

with numbered as (
  select id,row_number() over(order by created_at,id) as number
  from public.routes where origin_route_id is null
)
update public.routes r set origin_number=n.number from numbered n where r.id=n.id;
update public.routes child set origin_number=origin.origin_number
from public.routes origin where child.origin_route_id=origin.id;
select setval('private.route_origin_numbers',coalesce(max(origin_number),1),count(*)>0) from public.routes;
alter table public.routes alter column origin_number set not null;
create unique index unique_original_route_number on public.routes(origin_number) where origin_route_id is null;

create function private.assign_route_origin_number()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.origin_route_id is null then
    new.origin_number:=nextval('private.route_origin_numbers');
  else
    select origin_number into new.origin_number from public.routes where id=new.origin_route_id;
  end if;
  return new;
end $$;
create trigger assign_route_origin_number before insert on public.routes
  for each row execute function private.assign_route_origin_number();

create table private.departure_orders (
  driver_id uuid not null references public.profiles(id),
  planned_date date not null,
  departure_id uuid references public.delivery_departures(id),
  delivery_ids uuid[] not null,
  updated_at timestamptz not null default now(),
  unique nulls not distinct (driver_id,planned_date,departure_id)
);
alter table private.departure_orders enable row level security;
revoke all on private.departure_orders from public,anon,authenticated;

create function private.departure_members(p_driver uuid,p_date date,p_departure uuid)
returns table(delivery_id uuid,route_id uuid,route_version integer,route_number bigint,route_position integer,movable boolean)
language sql stable set search_path='' as $$
  select d.id,r.id,r.version,r.origin_number,d.position,
    r.released and r.state='planned' and not exists(
      select 1 from public.deliveries stop where stop.route_id=r.id and stop.status<>'pending'
    )
  from public.routes r join public.deliveries d on d.route_id=r.id
  where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from p_departure
    and (r.released or r.departure_id is not null or public.can_read_approved_distribution(r.id,d.id))
$$;


create function private.effective_departure_order(p_driver uuid,p_date date,p_departure uuid,p_saved uuid[])
returns uuid[] language sql stable set search_path='' as $$
  with members as materialized (
    select * from private.departure_members(p_driver,p_date,p_departure)
  ), slots as (
    select m.route_id,s.ordinality,row_number() over(partition by m.route_id order by s.ordinality) as slot
    from unnest(p_saved) with ordinality s(id,ordinality) join members m on m.delivery_id=s.id
  ), local_order as (
    select m.*,row_number() over(partition by m.route_id order by m.route_position,m.delivery_id) as slot
    from members m
  )
  select coalesce(array_agg(m.delivery_id order by s.ordinality nulls last,m.route_number,m.route_id,m.route_position,m.delivery_id),'{}'::uuid[])
  from local_order m left join slots s on s.route_id=m.route_id and s.slot=m.slot
$$;

create function public.get_departure_orders()
returns table(planned_date date,departure_id uuid,delivery_ids uuid[])
language sql stable security definer set search_path='' as $$
  select o.planned_date,o.departure_id,array(
    select saved.id from unnest(o.delivery_ids) with ordinality saved(id,n)
    join private.departure_members(o.driver_id,o.planned_date,o.departure_id) m on m.delivery_id=saved.id
    order by saved.n
  )
  from private.departure_orders o join public.profiles p on p.id=o.driver_id
  where o.driver_id=auth.uid() and p.role='driver' and p.active
$$;

create function public.save_departure_order(p_date date,p_departure uuid,p_versions jsonb,p_ids uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  previous_ids uuid[];
  current_ids uuid[];
  actual_versions jsonb;
  editable_routes uuid[];
begin
 
  perform pg_advisory_xact_lock(20261118,5);
  perform p.id from public.profiles p where p.id=actor and p.active and p.role='driver' for share;
  if not found then raise exception 'Operação exclusiva do motorista responsável' using errcode='42501'; end if;
  perform r.id from public.routes r where r.driver_id=actor and r.planned_date=p_date
    and r.departure_id is not distinct from p_departure order by r.id for update;
  select jsonb_object_agg(m.route_id,m.route_version),array_agg(distinct m.route_id) filter (where m.movable)
    into actual_versions,editable_routes from private.departure_members(actor,p_date,p_departure) m;
  if actual_versions is null then raise exception 'Saída não autorizada ou sem entregas' using errcode='42501'; end if;
  if actual_versions is distinct from p_versions then
    raise exception 'A saída foi alterada. Atualize antes de salvar a ordem' using errcode='40001';
  end if;
  select o.delivery_ids into previous_ids from private.departure_orders o
    where o.driver_id=actor and o.planned_date=p_date and o.departure_id is not distinct from p_departure;
  current_ids:=private.effective_departure_order(actor,p_date,p_departure,previous_ids);
  if p_ids is null or array_ndims(p_ids) is distinct from 1 or array_lower(p_ids,1) is distinct from 1
    or cardinality(p_ids)<>cardinality(current_ids) or not (current_ids <@ p_ids) then
    raise exception 'Envie a sequência completa da saída, sem entregas repetidas';
  end if;
  if exists(
    select 1 from private.departure_members(actor,p_date,p_departure) m
    where not m.movable and array_position(current_ids,m.delivery_id)<>array_position(p_ids,m.delivery_id)
  ) then
    raise exception 'Entregas de rotas iniciadas, retidas ou encerradas mantêm a posição';
  end if;
  if p_ids=current_ids then return; end if;
  with ordered as (
    select d.id,row_number() over(partition by d.route_id order by item.n)::integer as new_position
    from unnest(p_ids) with ordinality item(id,n) join public.deliveries d on d.id=item.id
    where d.route_id=any(editable_routes)
  )
  update public.deliveries d set position=o.new_position from ordered o
    where d.id=o.id and d.position<>o.new_position;
  insert into private.departure_orders(driver_id,planned_date,departure_id,delivery_ids)
    values(actor,p_date,p_departure,p_ids)
    on conflict(driver_id,planned_date,departure_id) do update set delivery_ids=excluded.delivery_ids,updated_at=now();
  update public.routes r set version=version+1 where r.id=any(editable_routes);
  insert into public.events(route_id,actor_id,kind,data)
    select d.route_id,actor,'departure_sequence_saved',jsonb_build_object(
      'sequence',jsonb_agg(d.id order by item.n),'departure_id',p_departure
    )
    from unnest(p_ids) with ordinality item(id,n) join public.deliveries d on d.id=item.id
    where d.route_id=any(editable_routes) group by d.route_id;
end $$;

revoke execute on function public.get_departure_orders(),public.save_departure_order(date,uuid,jsonb,uuid[])
  from public,anon,authenticated;
grant execute on function public.get_departure_orders(),public.save_departure_order(date,uuid,jsonb,uuid[])
  to authenticated;

commit;
