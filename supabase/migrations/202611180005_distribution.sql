-- Aplicar após 004. Fluxos existentes de importação e liberação permanecem válidos.
create table public.delivery_coverages (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.profiles(id),
  name text not null check (length(btrim(name)) between 2 and 100),
  state text not null check (state in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')),
  city text not null check (length(btrim(city)) between 1 and 150),
  district text check (length(btrim(district)) between 1 and 150),
  first_cep text not null check (first_cep ~ '^[0-9]{8}$'),
  last_cep text not null check (last_cep ~ '^[0-9]{8}$' and last_cep >= first_cep),
  valid_from date not null,
  valid_until date check (valid_until >= valid_from),
  active boolean not null default true,
  min_lat double precision, max_lat double precision,
  min_lng double precision, max_lng double precision,
  check (
    num_nonnulls(min_lat,max_lat,min_lng,max_lng) = 0 or (
      num_nonnulls(min_lat,max_lat,min_lng,max_lng) = 4
      and min_lat between -90 and 90 and max_lat between -90 and 90 and min_lat < max_lat
      and min_lng between -180 and 180 and max_lng between -180 and 180 and min_lng < max_lng
    )
  ),
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
create index active_delivery_coverages on public.delivery_coverages(state,first_cep,last_cep) where active;

create table public.distribution_batches (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  fallback_date date not null,
  total integer not null check (total between 1 and 1000),
  fingerprint text not null unique,
  version integer not null default 1,
  approved_by uuid references public.profiles(id),
  approved_at timestamptz
);
create index distribution_batches_recent on public.distribution_batches(created_at desc);
create table public.distribution_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.distribution_batches(id),
  line integer not null check (line > 0),
  source jsonb not null,
  payload jsonb not null,
  decision jsonb not null,
  manual_driver_id uuid references public.profiles(id),
  delivery_id uuid unique references public.deliveries(id),
  unique(batch_id,line)
);
create table public.distribution_audit (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references public.distribution_batches(id),
  item_id uuid references public.distribution_items(id),
  actor_id uuid not null references public.profiles(id),
  kind text not null,
  previous_driver_id uuid references public.profiles(id),
  new_driver_id uuid references public.profiles(id),
  reason text,
  data jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index distribution_audit_batch on public.distribution_audit(batch_id,created_at);
alter table public.deliveries add column coverage_region text;
create index distribution_verified_postal_code on public.deliveries(postal_code) where address_verified;
create table public.delivery_import_sources (
  delivery_id uuid primary key references public.deliveries(id) on delete cascade,
  actor_id uuid not null references public.profiles(id),
  source jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.delivery_import_sources enable row level security;
revoke all on public.delivery_import_sources from public,anon,authenticated;
grant select on public.delivery_import_sources to authenticated;
create policy delivery_import_sources_manager on public.delivery_import_sources for select to authenticated using (public.is_manager());

create table private.distribution_addresses (
  cep text not null,
  state text not null,
  city text not null,
  address text not null,
  district text,
  lat double precision,
  lng double precision,
  primary key(cep,state,city,address)
);
create table private.distribution_routes (
  driver_id uuid not null references public.profiles(id),
  planned_date date not null,
  route_id uuid not null references public.routes(id),
  primary key(driver_id,planned_date)
);
alter table private.distribution_addresses enable row level security;
alter table private.distribution_routes enable row level security;
alter table public.delivery_coverages enable row level security;
alter table public.distribution_batches enable row level security;
alter table public.distribution_items enable row level security;
alter table public.distribution_audit enable row level security;
revoke all on public.delivery_coverages,public.distribution_batches,public.distribution_items,public.distribution_audit from public,anon,authenticated;
grant select on public.delivery_coverages,public.distribution_batches,public.distribution_items,public.distribution_audit to authenticated;
create policy coverages_manager on public.delivery_coverages for select to authenticated using (public.is_manager());
create policy distribution_batches_manager on public.distribution_batches for select to authenticated using (public.is_manager());
create policy distribution_items_manager on public.distribution_items for select to authenticated using (public.is_manager());
create policy distribution_audit_manager on public.distribution_audit for select to authenticated using (public.is_manager());

create function private.distribution_manager_lock() returns void language plpgsql set search_path = '' as $$
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(20261118, 5);
end $$;

create function private.distribution_normalize(text) returns text language sql immutable set search_path = '' as $$
  select lower(btrim(regexp_replace($1, '[[:space:]]+', ' ', 'g')))
$$;

create function private.distribution_decision(p_payload jsonb, p_date date, p_manual uuid)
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
    order by c.id limit 2
  ) candidate;
  if matches is null then return jsonb_build_object('reason','no_coverage'); end if;
  if jsonb_array_length(matches)>1 then return jsonb_build_object('reason','ambiguous','rules',matches); end if;
  matched := matches->0;
  if not (matched->>'enough_evidence')::boolean then return jsonb_build_object('reason','unverified_area'); end if;
  if not (matched->>'available')::boolean then return jsonb_build_object('reason','inactive_driver'); end if;
  return jsonb_build_object('reason','automatic','driver_id',matched->'driver_id','date',day,
    'rule',matched,'lat',trusted.lat,'lng',trusted.lng,'district',trusted.district);
end $$;

create function public.save_delivery_coverage(p_id uuid,p_version integer,p_rule jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  saved uuid;
  input public.delivery_coverages;
begin
  perform private.distribution_manager_lock();
  input := jsonb_populate_record(null::public.delivery_coverages,p_rule);
  if not exists(select 1 from public.profiles where id=input.driver_id and role='driver') then
    raise exception 'Escolha um motorista cadastrado';
  end if;
  if p_id is null then
    insert into public.delivery_coverages(driver_id,name,state,city,district,first_cep,last_cep,
      valid_from,valid_until,active,min_lat,max_lat,min_lng,max_lng)
    values(input.driver_id,input.name,input.state,input.city,nullif(btrim(input.district),''),
      input.first_cep,input.last_cep,input.valid_from,input.valid_until,input.active,
      input.min_lat,input.max_lat,input.min_lng,input.max_lng) returning id into saved;
  else
    update public.delivery_coverages set driver_id=input.driver_id,name=input.name,state=input.state,
      city=input.city,district=nullif(btrim(input.district),''),first_cep=input.first_cep,last_cep=input.last_cep,
      valid_from=input.valid_from,valid_until=input.valid_until,active=input.active,
      min_lat=input.min_lat,max_lat=input.max_lat,min_lng=input.min_lng,max_lng=input.max_lng,
      version=version+1,updated_at=now()
    where id=p_id and version=p_version returning id into saved;
    if saved is null then raise exception 'Cobertura alterada. Atualize os dados.' using errcode='40001'; end if;
  end if;
  insert into public.distribution_audit(actor_id,kind,new_driver_id,data)
  values(auth.uid(),'coverage_saved',input.driver_id,jsonb_build_object('coverage_id',saved));
  return saved;
end $$;

create function public.prepare_distribution(p_date date,p_rows jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  batch uuid;
  item jsonb;
  row_data jsonb;
  counter integer := 0;
begin
  perform private.distribution_manager_lock();
  if p_date is null or p_rows is null or jsonb_typeof(p_rows)<>'array' then
    raise exception 'Informe a data e um lote válido';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 1000 or octet_length(p_rows::text)>5*1024*1024 then
    raise exception 'O lote deve ter até 1.000 entregas e 5 MiB de dados';
  end if;
  insert into public.distribution_batches(created_by,fallback_date,total,fingerprint)
  select auth.uid(),p_date,jsonb_array_length(p_rows),
    encode(sha256(convert_to(jsonb_agg(value->'row' order by (value->'row')::text)::text,'UTF8')),'hex')
  from jsonb_array_elements(p_rows)
  on conflict(fingerprint) do nothing returning id into batch;
  if batch is null then raise exception 'Este conjunto de entregas já foi enviado para análise'; end if;
  for item in select * from jsonb_array_elements(p_rows) loop
    counter := counter+1;
    row_data := item->'row';
    if jsonb_typeof(row_data) is distinct from 'object' or jsonb_typeof(item->'source') is distinct from 'object' then
      raise exception 'Linha de importação inválida';
    end if;
    if jsonb_typeof(row_data->'customer') is distinct from 'string'
      or length(btrim(row_data->>'customer')) not between 1 and 250
      or exists (select 1 from jsonb_each(row_data) f where
        (f.key in ('order_number','invoice_number','invoice_series','nfe_key','address','city','district','state',
          'postal_code','scheduled_date','notes','phone','delivery_reference','address_note') and jsonb_typeof(f.value) not in ('string','null'))
        or (f.key in ('invoice_amount','order_amount','volumes','weight') and jsonb_typeof(f.value) not in ('number','null'))) then
      raise exception 'Cliente ou campos da linha de importação inválidos';
    end if;
    if exists(select 1 from jsonb_each_text(row_data) f where f.key in ('invoice_amount','order_amount')
      and f.value !~ '^[0-9]{1,13}(\.[0-9]{1,2})?$') then
      raise exception 'Valor da NF ou do pedido inválido';
    end if;
    -- Coordenadas da planilha nunca autenticam o endereço.
    row_data := row_data - 'lat' - 'lng';
    insert into public.distribution_items(batch_id,line,source,payload,decision)
    values(batch,counter,item->'source',row_data,private.distribution_decision(row_data,p_date,null));
  end loop;
  insert into public.distribution_audit(batch_id,actor_id,kind) values(batch,auth.uid(),'prepared');
  return batch;
end $$;

create function private.lock_distribution(p_batch uuid,p_version integer)
returns public.distribution_batches language plpgsql set search_path = '' as $$
declare batch public.distribution_batches;
begin
  perform private.distribution_manager_lock();
  select * into batch from public.distribution_batches where id=p_batch for update;
  if batch.id is null then raise exception 'Lote inexistente'; end if;
  if batch.approved_at is not null then raise exception 'Este lote já foi aprovado'; end if;
  if batch.version is distinct from p_version then
    raise exception 'Lote alterado. Atualize os dados.' using errcode='40001';
  end if;
  return batch;
end $$;

create function public.recalculate_distribution(p_batch uuid,p_version integer)
returns void language plpgsql security definer set search_path = '' as $$
declare batch public.distribution_batches;
begin
  batch := private.lock_distribution(p_batch,p_version);
  update public.distribution_items set decision=private.distribution_decision(payload,batch.fallback_date,manual_driver_id)
  where batch_id=batch.id;
  update public.distribution_batches set version=version+1 where id=batch.id;
  insert into public.distribution_audit(batch_id,actor_id,kind) values(batch.id,auth.uid(),'recalculated');
end $$;

create function public.review_distribution_item(
  p_batch uuid,p_version integer,p_item uuid,p_address jsonb,p_verify boolean,p_driver uuid,p_reason text
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  batch public.distribution_batches;
  item public.distribution_items;
  updated jsonb;
  outcome jsonb;
  lat_value double precision;
  lng_value double precision;
begin
  batch := private.lock_distribution(p_batch,p_version);
  if length(btrim(coalesce(p_reason,''))) not between 5 and 1000 then
    raise exception 'Informe a justificativa da revisão';
  end if;
  select * into item from public.distribution_items where id=p_item and batch_id=batch.id;
  if item.id is null then raise exception 'Entrega inexistente no lote'; end if;
  if p_address is null or jsonb_typeof(p_address)<>'object' then raise exception 'Endereço inválido'; end if;
  updated := item.payload || jsonb_build_object(
    'postal_code', btrim(p_address->>'postal_code'),'address',btrim(p_address->>'address'),
    'city',btrim(p_address->>'city'),'state',upper(btrim(p_address->>'state')),
    'district',nullif(btrim(p_address->>'district'),'')
  );
  if p_verify then
    if coalesce(updated->>'postal_code','') !~ '^[0-9]{8}$' or updated->>'postal_code'='00000000'
       or length(coalesce(updated->>'address','')) not between 5 and 500
       or length(coalesce(updated->>'city','')) not between 1 and 150
       or coalesce(updated->>'state','') not in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')
       or length(coalesce(updated->>'district',''))>150 then
      raise exception 'Confira CEP, endereço, cidade, UF e bairro antes de validar';
    end if;
    lat_value := nullif(p_address->>'lat','')::double precision;
    lng_value := nullif(p_address->>'lng','')::double precision;
    if (lat_value is null) <> (lng_value is null) or lat_value not between -90 and 90 or lng_value not between -180 and 180 then
      raise exception 'Informe um par de coordenadas válido';
    end if;
    insert into private.distribution_addresses(cep,state,city,address,district,lat,lng)
    values(updated->>'postal_code',updated->>'state',private.distribution_normalize(updated->>'city'),
      private.distribution_normalize(updated->>'address'),private.distribution_normalize(updated->>'district'),lat_value,lng_value)
    on conflict(cep,state,city,address) do update set district=excluded.district,lat=excluded.lat,lng=excluded.lng;
  end if;
  outcome := private.distribution_decision(updated,batch.fallback_date,p_driver);
  if p_driver is not null and outcome->>'reason'<>'manual' then
    raise exception 'A atribuição manual exige endereço conferido e motorista ativo';
  end if;
  update public.distribution_items set payload=updated,decision=outcome,manual_driver_id=p_driver where id=item.id;
  update public.distribution_batches set version=version+1 where id=batch.id;
  insert into public.distribution_audit(batch_id,item_id,actor_id,kind,previous_driver_id,new_driver_id,reason,data)
  values(batch.id,item.id,auth.uid(),'reviewed',(item.decision->>'driver_id')::uuid,
    (outcome->>'driver_id')::uuid,btrim(p_reason),
    jsonb_build_object('address_verified',coalesce(p_verify,false),'before',item.decision,'after',outcome,
      'previous_address',jsonb_build_object('postal_code',item.payload->>'postal_code','address',item.payload->>'address',
        'city',item.payload->>'city','state',item.payload->>'state','district',item.payload->>'district'),
      'reviewed_address',jsonb_build_object('postal_code',updated->>'postal_code','address',updated->>'address',
        'city',updated->>'city','state',updated->>'state','district',updated->>'district')));
end $$;

create function public.approve_distribution(p_batch uuid,p_version integer)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  batch public.distribution_batches;
  group_data record;
  target public.routes;
  route_id_value uuid;
  last_position integer;
  item public.distribution_items;
  imported uuid;
begin
  batch := private.lock_distribution(p_batch,p_version);
  -- Uma desativação concorrente do motorista não pode passar entre a análise e a gravação.
  perform p.id from public.profiles p
  where p.id in (select (i.decision->>'driver_id')::uuid from public.distribution_items i where i.batch_id=batch.id)
  order by p.id for share;
  if exists(select 1 from public.distribution_items i where i.batch_id=batch.id and i.decision->>'driver_id' is null) then
    raise exception 'Resolva todas as pendências antes de aprovar';
  end if;
  if exists(select 1 from public.distribution_items i where i.batch_id=batch.id
    and i.decision is distinct from private.distribution_decision(i.payload,batch.fallback_date,i.manual_driver_id)) then
    raise exception 'As coberturas ou endereços mudaram. Recalcule o lote antes de aprovar';
  end if;
  for group_data in
    select (i.decision->>'driver_id')::uuid as driver,(i.decision->>'date')::date as day,
      jsonb_agg(i.payload || jsonb_build_object('scheduled_date', i.decision->'date') order by i.line) as rows
    from public.distribution_items i where i.batch_id=batch.id group by 1,2 order by 1,2
  loop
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
    select coalesce(max(d.position),0) into last_position from public.deliveries d where d.route_id=target.id;
    perform public.import_deliveries(target.id,target.version,group_data.rows);
    for item in
      select i.* from public.distribution_items i where i.batch_id=batch.id
      and (i.decision->>'driver_id')::uuid=group_data.driver and (i.decision->>'date')::date=group_data.day order by i.line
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
    insert into public.events(route_id,actor_id,kind,data)
    values(target.id,auth.uid(),'distribution_approved',jsonb_build_object('count',jsonb_array_length(group_data.rows)));
  end loop;
  update public.distribution_batches set approved_at=now(),approved_by=auth.uid(),version=version+1 where id=batch.id;
  insert into public.distribution_audit(batch_id,actor_id,kind) values(batch.id,auth.uid(),'approved');
  return batch.total;
end $$;

-- Entrada para a importação manual da nova interface. A RPC 004 continua
-- disponível para os clientes existentes e valida a gravação do lote.
create function public.import_delivery_file(p_route uuid,p_version integer,p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  last_position integer;
  revision integer;
  imported uuid;
  item jsonb;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' then raise exception 'Lote inválido'; end if;
  if jsonb_array_length(p_rows) not between 1 and 1000 or octet_length(p_rows::text)>5*1024*1024 then
    raise exception 'O lote deve ter até 1.000 entregas e 5 MiB de dados';
  end if;
  if exists(select 1 from jsonb_array_elements(p_rows) i where
    jsonb_typeof(i->'row') is distinct from 'object' or jsonb_typeof(i->'source') is distinct from 'object') then
    raise exception 'Linha de importação inválida';
  end if;
  perform id from public.routes where id=p_route for update;
  select coalesce(max(position),0) into last_position from public.deliveries where route_id=p_route;
  revision := public.import_deliveries(p_route,p_version,
    (select jsonb_agg(value->'row' order by ordinality) from jsonb_array_elements(p_rows) with ordinality));
  for item in select value from jsonb_array_elements(p_rows) loop
    last_position:=last_position+1;
    update public.deliveries set notes=coalesce(item->'row'->>'notes','')
      where route_id=p_route and position=last_position returning id into imported;
    insert into public.delivery_import_sources(delivery_id,actor_id,source) values(imported,auth.uid(),item->'source');
  end loop;
  return revision;
end $$;

revoke execute on function public.save_delivery_coverage(uuid,integer,jsonb), public.prepare_distribution(date,jsonb),
  public.recalculate_distribution(uuid,integer),public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text),
  public.approve_distribution(uuid,integer),public.import_delivery_file(uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.save_delivery_coverage(uuid,integer,jsonb), public.prepare_distribution(date,jsonb),
  public.recalculate_distribution(uuid,integer),public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text),
  public.approve_distribution(uuid,integer),public.import_delivery_file(uuid,integer,jsonb) to authenticated;
