-- INCOMPLETA: não instalar em produção. Falta integrar a base territorial e a distribuição transacional.
-- Identificação territorial de motoristas já cadastrados para ensaios locais.
begin;
create sequence private.territorial_driver_code_seq as bigint;
create table private.territorial_driver_codes (
  profile_id uuid primary key references public.profiles(id),
  code_number bigint not null unique default nextval('private.territorial_driver_code_seq'),
  created_at timestamptz not null default now()
);
create table private.territorial_driver_aliases (
  normalized_name text primary key,
  original_name text not null,
  profile_id uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  check (length(normalized_name) between 1 and 150)
);
create index territorial_driver_aliases_profile on private.territorial_driver_aliases(profile_id);
-- As responsabilidades pertencem à rota territorial, não a cada CEP.
-- O nome de origem é preservado e resolvido contra o cadastro quando consultado.
create table private.territorial_route_drivers (
  plan_id uuid not null references private.cep_driver_plans(id),
  route_number text not null check (route_number ~ '^[1-9][0-9]{0,8}$'),
  normalized_name text not null,
  original_name text not null,
  priority integer not null check (priority > 0),
  primary key(plan_id,route_number,normalized_name)
);
create table private.territorial_driver_day_settings (
  profile_id uuid not null references public.profiles(id),
  service_date date not null,
  available boolean not null,
  max_volumes integer check(max_volumes between 0 and 1000000),
  max_weight numeric check(max_weight between 0 and 100000000),
  revision integer not null check(revision > 0),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  primary key(profile_id,service_date)
);
create table private.territorial_driver_day_audit (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles(id),
  service_date date not null,
  previous jsonb,
  current jsonb not null,
  actor uuid not null references public.profiles(id),
  changed_at timestamptz not null default now()
);
create table private.territorial_active_base (
  singleton boolean primary key default true check(singleton),
  plan_id uuid not null references private.cep_driver_plans(id),
  actor uuid not null references public.profiles(id),
  changed_at timestamptz not null default now()
);
create table private.territorial_base_audit (
  id bigint generated always as identity primary key,
  old_plan_id uuid references private.cep_driver_plans(id),
  new_plan_id uuid not null references private.cep_driver_plans(id),
  actor uuid not null references public.profiles(id),
  changed_at timestamptz not null default now()
);
create table private.territorial_driver_alias_audit (
  id bigint generated always as identity primary key,
  normalized_name text not null,
  previous_profile_id uuid references public.profiles(id),
  new_profile_id uuid not null references public.profiles(id),
  actor uuid not null references public.profiles(id),
  changed_at timestamptz not null default now()
);
alter table private.territorial_driver_codes enable row level security;
alter table private.territorial_driver_aliases enable row level security;
alter table private.territorial_route_drivers enable row level security;
alter table private.territorial_driver_day_settings enable row level security;
alter table private.territorial_driver_day_audit enable row level security;
alter table private.territorial_active_base enable row level security;
alter table private.territorial_base_audit enable row level security;
alter table private.territorial_driver_alias_audit enable row level security;
revoke all on private.territorial_driver_codes,private.territorial_driver_aliases,private.territorial_driver_alias_audit,private.territorial_route_drivers,private.territorial_driver_day_settings,private.territorial_driver_day_audit,private.territorial_active_base,private.territorial_base_audit from public,anon,authenticated;
revoke all on sequence private.territorial_driver_code_seq from public,anon,authenticated;

create function private.territorial_name(p_name text) returns text
language sql immutable strict set search_path='' as $$
  select btrim(regexp_replace(translate(lower(p_name),
    'áàâãäéèêëíìîïóòôõöúùûüçñ',
    'aaaaaeeeeiiiiooooouuuucn'), '[[:space:]]+', ' ', 'g'))
$$;
revoke all on function private.territorial_name(text) from public,anon,authenticated;

-- Generates an identifier for an existing profile; it never creates a person or an Auth account.
create function private.ensure_territorial_driver_code() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.role::text='driver' then
    insert into private.territorial_driver_codes(profile_id) values(new.id) on conflict(profile_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function private.ensure_territorial_driver_code() from public,anon,authenticated;
create trigger territorial_driver_code_after_profile
after insert or update of role on public.profiles
for each row execute function private.ensure_territorial_driver_code();
insert into private.territorial_driver_codes(profile_id)
select id from public.profiles where role::text='driver' order by created_at,id
on conflict(profile_id) do nothing;

-- Explicit manager mapping, with compare-and-swap to avoid silent reassignment.
create function public.bind_territorial_driver_name(p_name text,p_profile uuid,p_expected uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare normalized text; old_profile uuid;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  normalized:=private.territorial_name(p_name);
  if normalized is null or length(normalized) not between 1 and 150 or length(p_name)>150 then raise exception 'Nome inválido'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('territorial-alias:'||normalized,0));
  perform 1 from public.profiles where id=p_profile and role::text='driver' and active for share;
  if not found then raise exception 'Motorista não cadastrado ou inativo'; end if;
  select profile_id into old_profile from private.territorial_driver_aliases where normalized_name=normalized;
  if old_profile is distinct from p_expected then raise exception 'Vínculo alterado; atualize antes de salvar' using errcode='40001'; end if;
  insert into private.territorial_driver_aliases(normalized_name,original_name,profile_id,updated_by)
    values(normalized,btrim(p_name),p_profile,auth.uid())
  on conflict(normalized_name) do update set original_name=excluded.original_name,profile_id=excluded.profile_id,updated_by=excluded.updated_by,updated_at=now();
  insert into private.territorial_driver_alias_audit(normalized_name,previous_profile_id,new_profile_id,actor)
    values(normalized,old_profile,p_profile,auth.uid());
end $$;
revoke all on function public.bind_territorial_driver_name(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.bind_territorial_driver_name(text,uuid,uuid) to authenticated;

create function public.resolve_territorial_driver_names(p_names text[])
returns table(input_name text,profile_id uuid,driver_code text,status text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_names is null or cardinality(p_names)>1000 or exists(select 1 from unnest(p_names) n where n is null or length(n)>150 or private.territorial_name(n)='') then
    raise exception 'Lista de nomes inválida';
  end if;
  return query
  select n.name,
    case when a.profile_id is not null and ap.active and ap.role::text='driver' then a.profile_id when a.profile_id is null and m.matches=1 then m.id else null end,
    case when a.profile_id is not null and ap.active and ap.role::text='driver' then 'MOT-'||lpad(ac.code_number::text,greatest(3,length(ac.code_number::text)),'0')
      when a.profile_id is null and m.matches=1 then 'MOT-'||lpad(m.code_number::text,greatest(3,length(m.code_number::text)),'0') else null end,
    case when a.profile_id is not null and not coalesce(ap.active and ap.role::text='driver',false) then 'inactive'
      when a.profile_id is not null then 'linked' when m.matches=1 then 'matched' when m.matches>1 then 'ambiguous' else 'missing' end
  from unnest(p_names) with ordinality n(name,ord)
  left join private.territorial_driver_aliases a on a.normalized_name=private.territorial_name(n.name)
  left join public.profiles ap on ap.id=a.profile_id
  left join private.territorial_driver_codes ac on ac.profile_id=a.profile_id
  left join lateral (
    select count(*)::integer matches, (array_agg(p.id order by p.id))[1] id, (array_agg(c.code_number order by p.id))[1] code_number
    from public.profiles p join private.territorial_driver_codes c on c.profile_id=p.id
    where p.active and p.role::text='driver' and private.territorial_name(p.name)=private.territorial_name(n.name)
  ) m on true order by n.ord;
end $$;
revoke all on function public.resolve_territorial_driver_names(text[]) from public,anon,authenticated;
grant execute on function public.resolve_territorial_driver_names(text[]) to authenticated;

-- Só completa automaticamente rotas de um único responsável reconhecido.
-- Rotas com vários nomes, conflitos e RISCO permanecem sem atribuição.
create function public.refresh_single_driver_territorial_plan(p_id uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare changed integer;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then
    raise exception 'Planejamento indisponível ou incompleto';
  end if;
  -- Materializa cada nome por rota uma única vez, inclusive os ainda não vinculados.
  -- Consultas posteriores resolvem o nome novamente, sem alterar milhares de CEPs.
  insert into private.territorial_route_drivers(plan_id,route_number,normalized_name,original_name,priority)
  select p_id,route_number,private.territorial_name(original_name),min(original_name),min(priority)::integer
  from (
    select regexp_replace(pair.key,'^0+(?=[0-9])','') route_number,n.name original_name,n.ordinality priority
    from (select distinct route_metadata->'routeDrivers' drivers from private.cep_driver_plan_rows
      where plan_id=p_id and jsonb_typeof(route_metadata->'routeDrivers')='object') source
    cross join lateral jsonb_each(source.drivers) pair
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(pair.value)='array' then pair.value else '[]'::jsonb end)
      with ordinality n(name,ordinality)
    where regexp_replace(pair.key,'^0+(?=[0-9])','') ~ '^[1-9][0-9]{0,8}$'
      and length(btrim(n.name)) between 1 and 150
  ) names group by route_number,private.territorial_name(original_name)
  on conflict(plan_id,route_number,normalized_name) do nothing;
  with candidates as materialized (
    select r.line_number,r.driver_id,r.route_metadata,r.route_metadata->'routes'->>0 route,
      r.route_metadata->'routeDrivers'->(regexp_replace(lower(btrim(r.route_metadata->'routes'->>0)),'^0+(?=[0-9])',''))->>0 driver_name
    from private.cep_driver_plan_rows r
    where r.plan_id=p_id and r.driver_id is null and r.route_metadata is not null
      and case when jsonb_typeof(r.route_metadata->'routes')='array' then jsonb_array_length(r.route_metadata->'routes')=1 else false end
      and not coalesce((r.route_metadata->>'risk')::boolean,false)
      and case when jsonb_typeof(r.route_metadata->'routeDrivers'->(regexp_replace(lower(btrim(r.route_metadata->'routes'->>0)),'^0+(?=[0-9])','')))='array'
        then jsonb_array_length(r.route_metadata->'routeDrivers'->(regexp_replace(lower(btrim(r.route_metadata->'routes'->>0)),'^0+(?=[0-9])','')))=1 else false end
      and coalesce(r.route_metadata->>'selectedRoute','')=''
    order by r.line_number for update
  ), distinct_names as materialized (
    select distinct driver_name from candidates where driver_name is not null
      and length(btrim(driver_name)) between 1 and 150
  ), resolved_names as materialized (
    select n.driver_name,resolved.profile_id from distinct_names n
    cross join lateral public.resolve_territorial_driver_names(array[n.driver_name]) resolved
    where resolved.profile_id is not null and resolved.status in ('matched','linked')
  ), matched as materialized (
    select c.*,resolved.profile_id from candidates c join resolved_names resolved on resolved.driver_name=c.driver_name
  ), updated as (
    update private.cep_driver_plan_rows r set driver_id=m.profile_id,
      route_metadata=r.route_metadata||jsonb_build_object('selectedRoute',m.route,'risk',false,'reviewRevision',gen_random_uuid())
    from matched m where r.plan_id=p_id and r.line_number=m.line_number
    returning r.line_number,m.driver_id old_driver,m.route_metadata old_metadata,r.route_metadata new_metadata,r.driver_id new_driver
  )
  insert into private.cep_driver_route_changes(plan_id,line_number,actor,old_metadata,new_metadata,old_driver,new_driver)
    select p_id,line_number,auth.uid(),old_metadata,new_metadata,old_driver,new_driver from updated;
  get diagnostics changed = row_count;
  return changed;
end $$;
revoke all on function public.refresh_single_driver_territorial_plan(uuid) from public,anon,authenticated;
grant execute on function public.refresh_single_driver_territorial_plan(uuid) to authenticated;

create function public.list_territorial_route_drivers(p_id uuid)
returns table(route_number text,route_code text,driver_name text,priority integer,profile_id uuid,driver_code text,status text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()) then
    raise exception 'Planejamento indisponível' using errcode='42501';
  end if;
  return query select r.route_number,'RT-'||lpad(r.route_number,greatest(3,length(r.route_number)),'0'),
    r.original_name,r.priority,resolved.profile_id,resolved.driver_code,resolved.status
    from private.territorial_route_drivers r
    cross join lateral public.resolve_territorial_driver_names(array[r.original_name]) resolved
    where r.plan_id=p_id order by r.route_number::integer,r.priority,r.normalized_name;
end $$;
revoke all on function public.list_territorial_route_drivers(uuid) from public,anon,authenticated;
grant execute on function public.list_territorial_route_drivers(uuid) to authenticated;

create function public.set_territorial_driver_day(p_driver uuid,p_date date,p_revision integer,p_available boolean,p_max_volumes integer,p_max_weight numeric)
returns integer language plpgsql security definer set search_path='' as $$
declare prior private.territorial_driver_day_settings; current_row private.territorial_driver_day_settings;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_date is null or p_revision is null or p_revision<0 or p_available is null or p_max_volumes<0 or p_max_weight<0
     or p_max_volumes>1000000 or p_max_weight>100000000 or p_max_weight='NaN'::numeric then raise exception 'Configuração inválida'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform 1 from public.profiles where id=p_driver and role::text='driver' and active for share;
  if not found then raise exception 'Motorista não cadastrado ou inativo'; end if;
  select * into prior from private.territorial_driver_day_settings where profile_id=p_driver and service_date=p_date for update;
  if coalesce(prior.revision,0)<>p_revision then raise exception 'Configuração alterada; atualize antes de salvar' using errcode='40001'; end if;
  insert into private.territorial_driver_day_settings(profile_id,service_date,available,max_volumes,max_weight,revision,updated_by)
    values(p_driver,p_date,p_available,p_max_volumes,p_max_weight,p_revision+1,auth.uid())
  on conflict(profile_id,service_date) do update set available=excluded.available,max_volumes=excluded.max_volumes,
    max_weight=excluded.max_weight,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now()
  returning * into current_row;
  insert into private.territorial_driver_day_audit(profile_id,service_date,previous,current,actor)
    values(p_driver,p_date,case when prior.profile_id is null then null else to_jsonb(prior) end,to_jsonb(current_row),auth.uid());
  return current_row.revision;
end $$;
revoke all on function public.set_territorial_driver_day(uuid,date,integer,boolean,integer,numeric) from public,anon,authenticated;
grant execute on function public.set_territorial_driver_day(uuid,date,integer,boolean,integer,numeric) to authenticated;

create function public.get_territorial_driver_day(p_driver uuid,p_date date)
returns table(available boolean,max_volumes integer,max_weight numeric,revision integer)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  return query select s.available,s.max_volumes,s.max_weight,s.revision from private.territorial_driver_day_settings s
    where s.profile_id=p_driver and s.service_date=p_date;
end $$;
revoke all on function public.get_territorial_driver_day(uuid,date) from public,anon,authenticated;
grant execute on function public.get_territorial_driver_day(uuid,date) to authenticated;

-- A base territorial pode conter pendências; não ativa o plano legado nem cria entregas.
create function public.activate_territorial_base(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare previous_id uuid;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then
    raise exception 'Planejamento indisponível ou incompleto';
  end if;
  if exists(select 1 from private.cep_driver_plan_rows r where r.plan_id=p_id
    and (r.route_metadata is null or jsonb_typeof(r.route_metadata->'routes') is distinct from 'array')) then
    raise exception 'O planejamento não é uma base territorial válida';
  end if;
  perform public.refresh_single_driver_territorial_plan(p_id);
  select plan_id into previous_id from private.territorial_active_base where singleton for update;
  insert into private.territorial_active_base(singleton,plan_id,actor) values(true,p_id,auth.uid())
    on conflict(singleton) do update set plan_id=excluded.plan_id,actor=excluded.actor,changed_at=now();
  insert into private.territorial_base_audit(old_plan_id,new_plan_id,actor) values(previous_id,p_id,auth.uid());
end $$;
revoke all on function public.activate_territorial_base(uuid) from public,anon,authenticated;
grant execute on function public.activate_territorial_base(uuid) to authenticated;

create function public.inspect_territorial_cep(p_cep text,p_date date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare row_value private.cep_driver_plan_rows; route text; candidates jsonb;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_cep is null or p_cep !~ '^[0-9]{8}$' or p_date is null then raise exception 'CEP ou data inválida'; end if;
  select r.* into row_value from private.territorial_active_base b
    join private.cep_driver_plan_rows r on r.plan_id=b.plan_id where b.singleton and r.cep=p_cep;
  if not found then return jsonb_build_object('status','no_coverage'); end if;
  if coalesce((row_value.route_metadata->>'risk')::boolean,false) then return jsonb_build_object('status','risk'); end if;
  if jsonb_array_length(row_value.route_metadata->'routes')<>1 then return jsonb_build_object('status','route_conflict'); end if;
  route:=regexp_replace(row_value.route_metadata->'routes'->>0,'^0+(?=[0-9])','');
  if route !~ '^[1-9][0-9]{0,8}$' then return jsonb_build_object('status','invalid_route'); end if;
  select coalesce(jsonb_agg(jsonb_build_object('name',r.original_name,'priority',r.priority,
    'profile_id',resolved.profile_id,'driver_code',resolved.driver_code,'match_status',resolved.status,
    'available',day.available,'max_volumes',day.max_volumes,'max_weight',day.max_weight,'revision',day.revision)
    order by r.priority,r.normalized_name),'[]'::jsonb) into candidates
  from private.territorial_route_drivers r
  cross join lateral public.resolve_territorial_driver_names(array[r.original_name]) resolved
  left join private.territorial_driver_day_settings day on day.profile_id=resolved.profile_id and day.service_date=p_date
  where r.plan_id=row_value.plan_id and r.route_number=route;
  return jsonb_build_object('status','ok','plan_id',row_value.plan_id,'route_number',route,
    'route_code','RT-'||lpad(route,greatest(3,length(route)),'0'),'candidates',candidates);
end $$;
revoke all on function public.inspect_territorial_cep(text,date) from public,anon,authenticated;
grant execute on function public.inspect_territorial_cep(text,date) to authenticated;
commit;
