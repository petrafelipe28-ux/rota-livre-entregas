-- Consulta do painel do gestor e configuração individual de limite de carga.
begin;

create table private.driver_cargo_limits (
  driver_id uuid primary key references public.profiles(id),
  limit_cents bigint check (limit_cents between 0 and 999999999999999),
  version integer not null check (version > 0),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now()
);
alter table private.driver_cargo_limits enable row level security;
revoke all on private.driver_cargo_limits from public,anon,authenticated;

create function public.get_driver_operation(p_driver uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result_limit private.driver_cargo_limits;
  routes jsonb;
  deliveries jsonb;
  visible_delivery_ids jsonb;
  departures jsonb;
  orders jsonb;
begin
  if not public.is_manager() then
    raise exception 'Consulta exclusiva do gestor' using errcode='42501';
  end if;
  if not exists(select 1 from public.profiles p where p.id=p_driver and p.role='driver') then
    raise exception 'Motorista não encontrado';
  end if;
  select * into result_limit from private.driver_cargo_limits c where c.driver_id=p_driver;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.planned_date,r.created_at,r.id),'[]') into routes
    from public.routes r where r.driver_id=p_driver;
  select coalesce(jsonb_agg(to_jsonb(d) order by d.route_id,d.position,d.id),'[]'),
    coalesce(jsonb_agg(d.id) filter (where r.released or r.departure_id is not null or exists (
      select 1 from public.distribution_items i join public.distribution_batches b on b.id=i.batch_id
      where i.delivery_id=d.id and b.approved_at is not null
    )),'[]')
    into deliveries,visible_delivery_ids
    from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=p_driver;
  select coalesce(jsonb_agg(to_jsonb(w) order by w.planned_date,w.number),'[]') into departures
    from public.delivery_departures w where w.driver_id=p_driver;
  select coalesce(jsonb_agg(jsonb_build_object(
    'planned_date',o.planned_date,'departure_id',o.departure_id,'source','manual',
    'delivery_ids',array(
      select saved.id from unnest(o.delivery_ids) with ordinality saved(id,n)
      join public.deliveries d on d.id=saved.id join public.routes r on r.id=d.route_id
      where r.driver_id=p_driver and r.planned_date=o.planned_date
        and r.departure_id is not distinct from o.departure_id
      order by saved.n
    )
  ) order by o.planned_date,o.departure_id),'[]') into orders
    from private.departure_orders o where o.driver_id=p_driver;
  return jsonb_build_object(
    'routes',routes,'deliveries',deliveries,'visible_delivery_ids',visible_delivery_ids,
    'departures',departures,'orders',orders,'limit_cents',result_limit.limit_cents,
    'limit_version',coalesce(result_limit.version,0)
  );
end $$;

create function public.set_driver_cargo_limit(p_driver uuid,p_version integer,p_limit_cents bigint)
returns void language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  current_version integer;
begin
  perform p.id from public.profiles p where p.id=actor and p.role='manager' and p.active for share;
  if not found then raise exception 'Configuração exclusiva do gestor' using errcode='42501'; end if;
  perform p.id from public.profiles p where p.id=p_driver and p.role='driver' for update;
  if not found then raise exception 'Motorista não encontrado'; end if;
  if p_limit_cents is not null and p_limit_cents not between 0 and 999999999999999 then
    raise exception 'Confira o limite financeiro' using errcode='22023';
  end if;
  select c.version into current_version from private.driver_cargo_limits c where c.driver_id=p_driver;
  if coalesce(current_version,0) is distinct from p_version then
    raise exception 'O limite foi alterado. Atualize antes de salvar' using errcode='40001';
  end if;
  insert into private.driver_cargo_limits(driver_id,limit_cents,version,updated_by)
    values(p_driver,p_limit_cents,coalesce(current_version,0)+1,actor)
    on conflict(driver_id) do update set limit_cents=excluded.limit_cents,version=excluded.version,
      updated_by=excluded.updated_by,updated_at=now();
end $$;

revoke execute on function public.get_driver_operation(uuid),public.set_driver_cargo_limit(uuid,integer,bigint)
  from public,anon,authenticated;
grant execute on function public.get_driver_operation(uuid),public.set_driver_cargo_limit(uuid,integer,bigint)
  to authenticated;

commit;
