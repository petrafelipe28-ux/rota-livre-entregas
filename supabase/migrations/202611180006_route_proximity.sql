-- A migration 005 mantém o fluxo base. Esta versão permite desempate por percurso comprovado.
create or replace function private.distribution_decision(p_payload jsonb, p_date date, p_manual uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  cep_value text := coalesce(p_payload->>'postal_code', '');
  uf text := upper(coalesce(p_payload->>'state', ''));
  city_value text := private.distribution_normalize(p_payload->>'city');
  address_value text := private.distribution_normalize(p_payload->>'address');
  district_value text := nullif(private.distribution_normalize(p_payload->>'district'), '');
  day date := coalesce(nullif(p_payload->>'scheduled_date','')::date,p_date);
  trusted record;
  matches jsonb;
  matched jsonb;
begin
  if cep_value !~ '^[0-9]{8}$' or cep_value = '00000000' then
    return jsonb_build_object('reason','invalid_cep');
  end if;
  if length(coalesce(city_value,'')) not between 1 and 150
     or length(coalesce(address_value,'')) not between 5 and 500 then
    return jsonb_build_object('reason','unverified_address');
  end if;
  select a.district,a.lat,a.lng into trusted
  from private.distribution_addresses a
  where a.cep=cep_value and a.state=uf and a.city=city_value and a.address=address_value;
  if not found then
    -- Endereços já conferidos pelo gestor podem servir de evidência. Registros
    -- discordantes não servem de referência para um novo pedido.
    select min(s.district) as district, min(s.lat) as lat, min(s.lng) as lng into trusted
    from (
      select distinct nullif(private.distribution_normalize(d.district),'') as district,d.lat,d.lng
      from public.deliveries d
      where d.address_verified and d.postal_code=cep_value and d.state=uf
        and private.distribution_normalize(d.city)=city_value
        and private.distribution_normalize(d.address)=address_value
      limit 2
    ) s having count(*)=1;
    if not found then return jsonb_build_object('reason','unverified_address'); end if;
  end if;
  if district_value is not null and district_value is distinct from trusted.district then
    return jsonb_build_object('reason','address_conflict');
  end if;
  if p_manual is not null then
    if exists(select 1 from public.profiles p where p.id=p_manual and p.active and p.role='driver') then
      return jsonb_build_object('reason','manual','driver_id',p_manual,'date',day,
        'lat',trusted.lat,'lng',trusted.lng,'district',trusted.district);
    end if;
    return jsonb_build_object('reason','inactive_driver');
  end if;
  select jsonb_agg(candidate order by candidate.id) into matches
  from (
    select c.id,c.name,c.driver_id,c.first_cep,c.last_cep,c.city,c.state,c.district,c.version,
      (p.active and p.role='driver') as available,
      ((c.district is null or trusted.district is not null)
       and (c.min_lat is null or trusted.lat is not null)) as enough_evidence
    from public.delivery_coverages c join public.profiles p on p.id=c.driver_id
    where c.active and c.state=uf and private.distribution_normalize(c.city)=city_value
      and cep_value between c.first_cep and c.last_cep
      and day >= c.valid_from and (c.valid_until is null or day <= c.valid_until)
      and (c.district is null or trusted.district is null or private.distribution_normalize(c.district)=trusted.district)
      and (c.min_lat is null or trusted.lat is null
        or (trusted.lat between c.min_lat and c.max_lat and trusted.lng between c.min_lng and c.max_lng))
    order by c.id
  ) candidate;
  if matches is null then return jsonb_build_object('reason','no_coverage'); end if;
  if jsonb_array_length(matches)>1 then return jsonb_build_object('reason','ambiguous','rules',matches,'date',day,'lat',trusted.lat,'lng',trusted.lng,'district',trusted.district); end if;
  matched := matches->0;
  if not (matched->>'enough_evidence')::boolean then return jsonb_build_object('reason','unverified_area'); end if;
  if not (matched->>'available')::boolean then return jsonb_build_object('reason','inactive_driver'); end if;
  return jsonb_build_object('reason','automatic','driver_id',matched->'driver_id','date',day,
    'rule',matched,'lat',trusted.lat,'lng',trusted.lng,'district',trusted.district);
end $$;

create function private.distribution_proximity_plan(p_item public.distribution_items, p_date date)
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
      and r.state='planned' and not r.released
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

create function private.distribution_proximity_hash(p_plan jsonb)
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_plan::text,'UTF8')),'hex')
$$;

create function public.get_distribution_proximity(p_actor uuid,p_batch uuid,p_item uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item public.distribution_items;
  day date;
  plan jsonb;
begin
  if not exists(select 1 from public.profiles where id=p_actor and role='manager' and active) then
    raise exception 'Acesso exclusivo do gestor' using errcode='42501';
  end if;
  select * into item from public.distribution_items where id=p_item and batch_id=p_batch;
  select fallback_date into day from public.distribution_batches where id=p_batch and approved_at is null;
  if day is null or item.id is null or item.decision->>'reason'<>'ambiguous' or item.decision ? 'proximity' then return null; end if;
  plan := private.distribution_proximity_plan(item,day);
  if plan is null then return null; end if;
  return jsonb_build_object('fingerprint',private.distribution_proximity_hash(plan),
    'delivery',jsonb_build_object('lat',plan#>'{decision,lat}','lng',plan#>'{decision,lng}'),
    'routes',plan->'routes');
end $$;

create function public.store_distribution_proximity(p_actor uuid,p_batch uuid,p_item uuid,p_fingerprint text,p_comparisons jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  item public.distribution_items;
  day date;
  plan jsonb;
  entry record;
  route jsonb;
  winner record;
  tied boolean;
  new_decision jsonb;
  comparison jsonb;
begin
  perform pg_advisory_xact_lock(20261118,5);
  perform id from public.profiles where id=p_actor and role='manager' and active for share;
  if not found then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  select fallback_date into day from public.distribution_batches where id=p_batch and approved_at is null for update;
  select * into item from public.distribution_items where id=p_item and batch_id=p_batch;
  if day is null or item.id is null or item.decision->>'reason'<>'ambiguous' or item.decision ? 'proximity' then return false; end if;
  plan := private.distribution_proximity_plan(item,day);
  if plan is null or private.distribution_proximity_hash(plan) is distinct from p_fingerprint then return false; end if;
  if jsonb_typeof(p_comparisons) is distinct from 'array' then raise exception 'Comparação inválida'; end if;
  if jsonb_array_length(p_comparisons)<>jsonb_array_length(plan->'routes') then raise exception 'Comparação incompleta'; end if;
  for entry in select * from jsonb_to_recordset(p_comparisons) as c(
    route_id uuid, after_stop_id uuid, before_stop_id uuid, base_meters integer, detour_meters integer
  ) loop
    select r into route from jsonb_array_elements(plan->'routes') r where r->>'id'=entry.route_id::text;
    if route is null or entry.base_meters is null or entry.detour_meters is null or entry.base_meters<0 or entry.detour_meters<0
      or not exists (select 1 from jsonb_array_elements(route->'stops') with ordinality s(value,n)
        where s.value->>'id'=entry.after_stop_id::text and route->'stops'->(s.n::integer)->>'id'=entry.before_stop_id::text) then
      raise exception 'Percurso ou distância inválidos';
    end if;
  end loop;
  if (select count(distinct c->>'route_id') from jsonb_array_elements(p_comparisons) c)<>jsonb_array_length(p_comparisons) then
    raise exception 'Comparação repetida';
  end if;
  with compared as (
    select c.*, (r->>'driver_id')::uuid as driver_id
    from jsonb_to_recordset(p_comparisons) as c(route_id uuid,after_stop_id uuid,before_stop_id uuid,base_meters integer,detour_meters integer)
    join jsonb_array_elements(plan->'routes') r on r->>'id'=c.route_id::text
  ), ranked as (
    select *,dense_rank() over(order by detour_meters) as rank from compared
  )
  select (select jsonb_agg(to_jsonb(c) order by c.detour_meters,c.route_id) from compared c),
    (select count(distinct driver_id)>1 from ranked where rank=1)
  into comparison,tied;
  select * into winner from jsonb_to_recordset(comparison) as c(
    route_id uuid,driver_id uuid,after_stop_id uuid,before_stop_id uuid,base_meters integer,detour_meters integer
  ) order by detour_meters,route_id limit 1;
  new_decision := plan->'decision' || jsonb_build_object('proximity',jsonb_build_object(
    'provider','OSRM','fingerprint',p_fingerprint,'comparisons',comparison,
    'outcome',case when tied then 'tie' else 'assigned' end,'calculated_at',now()));
  if not tied then
    new_decision := new_decision || jsonb_build_object('reason','route_proximity','driver_id',winner.driver_id,
      'route_id',winner.route_id,'after_stop_id',winner.after_stop_id,'before_stop_id',winner.before_stop_id,
      'rule',(select jsonb_agg(c)->0 from jsonb_array_elements(new_decision->'rules') c
        where c->>'driver_id'=winner.driver_id::text and (c->>'enough_evidence')::boolean and (c->>'available')::boolean
        having count(*)=1));
  end if;
  update public.distribution_items set decision=new_decision where id=item.id;
  update public.distribution_batches set version=version+1 where id=p_batch;
  insert into public.distribution_audit(batch_id,item_id,actor_id,kind,new_driver_id,data)
  values(p_batch,item.id,p_actor,'route_proximity',(new_decision->>'driver_id')::uuid,
    (new_decision->'proximity') || jsonb_build_object('route_id',new_decision->'route_id'));
  return true;
end $$;

revoke execute on function public.get_distribution_proximity(uuid,uuid,uuid),
  public.store_distribution_proximity(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.get_distribution_proximity(uuid,uuid,uuid),
  public.store_distribution_proximity(uuid,uuid,uuid,text,jsonb) to service_role;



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
        and planned_date=group_data.day and state='planned' and not released for update;
      if target.id is null then raise exception 'A rota mudou. Recalcule o lote antes de aprovar'; end if;
    else
      select r.* into target from private.distribution_routes t
      join public.routes r on r.id=t.route_id where t.driver_id=group_data.driver and t.planned_date=group_data.day
      for update of r;
      if target.id is null or target.released or target.state<>'planned'
        or target.driver_id<>group_data.driver or target.planned_date<>group_data.day then
        -- Reutiliza um único planejamento compatível. Se houver vários, cria
        -- um rascunho próprio em vez de escolher entre rotas do gestor.
        select r.* into target from public.routes r
        where r.id=(
          select (array_agg(candidate.id))[1] from (
            select id from public.routes where driver_id=group_data.driver and planned_date=group_data.day
            and state='planned' and not released limit 2
          ) candidate having count(*)=1
        ) and r.driver_id=group_data.driver and r.planned_date=group_data.day and r.state='planned' and not r.released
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
