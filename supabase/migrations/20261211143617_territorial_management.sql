begin;

-- Padrões são opt-in; sem cadastro não existe disponibilidade implícita.
create table private.territorial_driver_defaults (
  profile_id uuid primary key references public.profiles(id),
  available boolean not null,
  max_volumes integer check (max_volumes between 0 and 1000000),
  max_weight numeric check (max_weight between 0 and 100000000 and max_weight <> 'NaN'::numeric),
  revision integer not null check (revision > 0),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now()
);
create table private.territorial_driver_defaults_audit (
  id bigint generated always as identity primary key,
  profile_id uuid not null references public.profiles(id),
  previous jsonb, current jsonb not null,
  actor uuid not null references public.profiles(id), created_at timestamptz not null default now()
);
alter table private.territorial_driver_defaults enable row level security;
alter table private.territorial_driver_defaults_audit enable row level security;
revoke all on private.territorial_driver_defaults, private.territorial_driver_defaults_audit from public, anon, authenticated;

create table private.territorial_route_driver_exclusions (
  plan_id uuid not null references private.cep_driver_plans(id), route_number text not null,
  normalized_name text not null, primary key(plan_id,route_number,normalized_name)
);
create table private.territorial_route_driver_audit (
  id bigint generated always as identity primary key, plan_id uuid not null references private.cep_driver_plans(id),
  route_number text not null, normalized_name text not null, actor uuid not null references public.profiles(id),
  previous jsonb, current jsonb, created_at timestamptz not null default now()
);
alter table private.territorial_route_driver_exclusions enable row level security;
alter table private.territorial_route_driver_audit enable row level security;
revoke all on private.territorial_route_driver_exclusions,private.territorial_route_driver_audit from public,anon,authenticated;

-- Reaplicar os nomes originais da planilha não deve desfazer exclusões do gestor.
alter function public.refresh_single_driver_territorial_plan(uuid) set schema private;
alter function private.refresh_single_driver_territorial_plan(uuid) rename to refresh_territorial_before_route_management;
revoke all on function private.refresh_territorial_before_route_management(uuid) from public,anon,authenticated;
create function public.refresh_single_driver_territorial_plan(p_id uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare changed integer;
begin
  changed:=private.refresh_territorial_before_route_management(p_id);
  delete from private.territorial_route_drivers r using private.territorial_route_driver_exclusions e
    where e.plan_id=p_id and r.plan_id=e.plan_id and r.route_number=e.route_number and r.normalized_name=e.normalized_name;
  return changed;
end $$;
revoke all on function public.refresh_single_driver_territorial_plan(uuid) from public,anon,authenticated;
grant execute on function public.refresh_single_driver_territorial_plan(uuid) to authenticated;

create function public.manage_territorial_route_driver(p_id uuid,p_route text,p_name text,p_profile uuid,p_expected integer,p_priority integer)
returns void language plpgsql security definer set search_path='' as $$
declare norm text; previous private.territorial_route_drivers; next_row private.territorial_route_drivers; resolved record;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_route is null or p_route !~ '^[1-9][0-9]{0,8}$' or p_name is null or length(p_name)>150
    or private.territorial_name(p_name)='' or (p_priority is not null and p_priority not between 1 and 1000000)
    or (p_expected is not null and p_expected<1) then raise exception 'Responsável ou prioridade inválida'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then raise exception 'Planejamento indisponível'; end if;
  if not exists(select 1 from private.cep_driver_plan_rows r cross join lateral jsonb_array_elements_text(r.route_metadata->'routes') candidate(route)
    where r.plan_id=p_id and regexp_replace(candidate.route,'^0+(?=[0-9])','')=p_route) then raise exception 'Rota territorial inexistente'; end if;
  norm:=private.territorial_name(p_name);
  select * into previous from private.territorial_route_drivers where plan_id=p_id and route_number=p_route and normalized_name=norm for update;
  if previous.priority is distinct from p_expected then raise exception 'Responsável alterado; atualize antes de salvar' using errcode='40001'; end if;
  if p_priority is null then
    if previous.plan_id is null then raise exception 'Responsável inexistente'; end if;
    insert into private.territorial_route_driver_exclusions values(p_id,p_route,norm) on conflict do nothing;
    delete from private.territorial_route_drivers where plan_id=p_id and route_number=p_route and normalized_name=norm;
  else
    select * into resolved from public.resolve_territorial_driver_names(array[p_name]);
    if resolved.profile_id is null then raise exception 'Vincule primeiro este nome a um motorista cadastrado e ativo'; end if;
    if p_profile is null or resolved.profile_id<>p_profile then raise exception 'O nome não corresponde ao motorista escolhido'; end if;
    perform 1 from public.profiles where id=p_profile and active and role::text='driver' for share;
    if not found then raise exception 'Motorista não cadastrado ou inativo'; end if;
    select * into resolved from public.resolve_territorial_driver_names(array[p_name]);
    if resolved.profile_id is distinct from p_profile then raise exception 'Vínculo alterado; atualize antes de salvar' using errcode='40001'; end if;
    if exists(select 1 from private.territorial_route_drivers r
      cross join lateral public.resolve_territorial_driver_names(array[r.original_name]) linked
      where r.plan_id=p_id and r.route_number=p_route and r.normalized_name<>norm and linked.profile_id=p_profile)
      then raise exception 'Motorista já vinculado a esta rota'; end if;
    if exists(select 1 from private.territorial_route_drivers where plan_id=p_id and route_number=p_route and priority=p_priority and normalized_name<>norm) then raise exception 'Prioridade já usada nesta rota'; end if;
    insert into private.territorial_route_drivers(plan_id,route_number,normalized_name,original_name,priority)
      values(p_id,p_route,norm,btrim(p_name),p_priority)
      on conflict(plan_id,route_number,normalized_name) do update set priority=excluded.priority returning * into next_row;
    delete from private.territorial_route_driver_exclusions where plan_id=p_id and route_number=p_route and normalized_name=norm;
  end if;
  insert into private.territorial_route_driver_audit(plan_id,route_number,normalized_name,actor,previous,current)
    values(p_id,p_route,norm,auth.uid(),case when previous.plan_id is null then null else to_jsonb(previous) end,
      case when p_priority is null then null else to_jsonb(next_row) end);
end $$;
revoke all on function public.manage_territorial_route_driver(uuid,text,text,uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.manage_territorial_route_driver(uuid,text,text,uuid,integer,integer) to authenticated;

create function public.rebind_inactive_territorial_driver_name(p_name text,p_profile uuid)
returns void language plpgsql security definer set search_path='' as $$
declare prior uuid;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  select a.profile_id into prior from private.territorial_driver_aliases a join public.profiles p on p.id=a.profile_id
    where a.normalized_name=private.territorial_name(p_name) and (not p.active or p.role::text<>'driver') for update of a for share of p;
  if prior is null then raise exception 'Vínculo alterado; atualize antes de salvar' using errcode='40001'; end if;
  perform public.bind_territorial_driver_name(p_name,p_profile,prior);
end $$;
revoke all on function public.rebind_inactive_territorial_driver_name(text,uuid) from public,anon,authenticated;
grant execute on function public.rebind_inactive_territorial_driver_name(text,uuid) to authenticated;

create function public.get_territorial_driver_defaults(p_driver uuid)
returns table(available boolean,max_volumes integer,max_weight numeric,revision integer)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  return query select d.available,d.max_volumes,d.max_weight,d.revision from private.territorial_driver_defaults d where d.profile_id=p_driver;
end $$;

create function public.set_territorial_driver_defaults(p_driver uuid,p_revision integer,p_available boolean,p_max_volumes integer,p_max_weight numeric)
returns integer language plpgsql security definer set search_path='' as $$
declare previous private.territorial_driver_defaults; current_row private.territorial_driver_defaults;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_revision is null or p_revision<0 or p_available is null or p_max_volumes<0 or p_max_volumes>1000000 or p_max_weight<0 or p_max_weight>100000000 or p_max_weight='NaN'::numeric then raise exception 'Configuração inválida'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform 1 from public.profiles where id=p_driver and active and role::text='driver' for share;
  if not found then raise exception 'Motorista não cadastrado ou inativo'; end if;
  select * into previous from private.territorial_driver_defaults where profile_id=p_driver for update;
  if coalesce(previous.revision,0)<>p_revision then raise exception 'Configuração alterada; atualize antes de salvar' using errcode='40001'; end if;
  insert into private.territorial_driver_defaults(profile_id,available,max_volumes,max_weight,revision,updated_by)
    values(p_driver,p_available,p_max_volumes,p_max_weight,p_revision+1,auth.uid())
  on conflict(profile_id) do update set available=excluded.available,max_volumes=excluded.max_volumes,max_weight=excluded.max_weight,
    revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now() returning * into current_row;
  insert into private.territorial_driver_defaults_audit(profile_id,previous,current,actor)
    values(p_driver,case when previous.profile_id is null then null else to_jsonb(previous) end,to_jsonb(current_row),auth.uid());
  return current_row.revision;
end $$;

-- Reutiliza inspeção existente; uma exceção diária completa prevalece sobre o padrão.
alter function public.inspect_territorial_cep(text,date) set schema private;
alter function private.inspect_territorial_cep(text,date) rename to inspect_territorial_cep_before_defaults;
revoke all on function private.inspect_territorial_cep_before_defaults(text,date) from public,anon,authenticated;
create function public.inspect_territorial_cep(p_cep text,p_date date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result jsonb; candidates jsonb;
begin
  result:=private.inspect_territorial_cep_before_defaults(p_cep,p_date);
  if result->>'status'<>'ok' then return result; end if;
  select coalesce(jsonb_agg(case when c.value->>'revision' is null and d.profile_id is not null
    then c.value||jsonb_build_object('available',d.available,'max_volumes',d.max_volumes,'max_weight',d.max_weight,'settings_source','default')
    else c.value||jsonb_build_object('settings_source',case when c.value->>'revision' is not null then 'day' else null end) end order by c.ordinality),'[]'::jsonb)
  into candidates from jsonb_array_elements(result->'candidates') with ordinality c(value,ordinality)
    left join private.territorial_driver_defaults d on d.profile_id=nullif(c.value->>'profile_id','')::uuid;
  return jsonb_set(result,'{candidates}',candidates);
end $$;

create function public.territorial_plan_overview(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if not exists(select 1 from private.cep_driver_plans where id=p_id and actor=auth.uid()) then raise exception 'Planejamento indisponível' using errcode='42501'; end if;
  select jsonb_build_object('active',exists(select 1 from private.territorial_active_base where singleton and plan_id=p_id),
    'total',count(*),'risk',count(*) filter(where coalesce((route_metadata->>'risk')::boolean,false)),
    'conflicts',count(*) filter(where jsonb_array_length(route_metadata->'routes')>1),
    'routes',coalesce((select jsonb_agg(jsonb_build_object('route',x.route,'count',x.amount) order by length(x.route),x.route) from (
      select regexp_replace(v.route,'^0+(?=[0-9])','') route,count(*) amount
      from private.cep_driver_plan_rows rr cross join lateral jsonb_array_elements_text(rr.route_metadata->'routes') v(route)
      where rr.plan_id=p_id and v.route ~ '^[0-9]+$' group by 1) x),'[]'::jsonb))
  into result from private.cep_driver_plan_rows where plan_id=p_id and route_metadata is not null;
  return result;
end $$;

create function public.search_territorial_ceps(p_id uuid,p_offset integer,p_cep text default '',p_route text default '',p_driver uuid default null,p_status text default '')
returns table(line_number integer,cep text,driver_id uuid,driver_name text,route_metadata jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_offset is null or p_offset not between 0 and 50000 or coalesce(p_cep,'') !~ '^[0-9]{0,8}$'
    or length(coalesce(p_route,''))>20 or coalesce(p_status,'') not in ('','risk','conflict','normal','unlinked') then raise exception 'Filtro inválido'; end if;
  if not exists(select 1 from private.cep_driver_plans where id=p_id and actor=auth.uid()) then raise exception 'Planejamento indisponível' using errcode='42501'; end if;
  return query with matched as materialized (
    select rd.route_number,resolved.profile_id from private.territorial_route_drivers rd
      cross join lateral public.resolve_territorial_driver_names(array[rd.original_name]) resolved where rd.plan_id=p_id
  ) select r.line_number,r.cep,r.driver_id,p.name,r.route_metadata
    from private.cep_driver_plan_rows r left join public.profiles p on p.id=r.driver_id
    where r.plan_id=p_id and r.route_metadata is not null and r.cep like '%'||coalesce(p_cep,'')||'%'
      and (coalesce(p_route,'')='' or r.route_metadata->'routes' ? p_route)
      and (coalesce(p_status,'')='' or case p_status
        when 'risk' then coalesce((r.route_metadata->>'risk')::boolean,false)
        when 'conflict' then jsonb_array_length(r.route_metadata->'routes')>1
        when 'normal' then not coalesce((r.route_metadata->>'risk')::boolean,false) and jsonb_array_length(r.route_metadata->'routes')=1
        when 'unlinked' then not exists(select 1 from matched rd cross join lateral jsonb_array_elements_text(r.route_metadata->'routes') candidate(route)
          where regexp_replace(candidate.route,'^0+(?=[0-9])','')=rd.route_number and rd.profile_id is not null)
        else false end)
      and (p_driver is null or exists(select 1 from matched rd cross join lateral jsonb_array_elements_text(r.route_metadata->'routes') candidate(route)
        where regexp_replace(candidate.route,'^0+(?=[0-9])','')=rd.route_number and rd.profile_id=p_driver))
    order by r.line_number offset p_offset limit 50;
end $$;

create function public.list_territorial_batch_origins(p_batch uuid)
returns table(item_id uuid,automatic boolean,route_number text,driver_code text,limit_cents text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  return query select i.id,m.automatic,
    case when jsonb_array_length(r.route_metadata->'routes')=1 then r.route_metadata->'routes'->>0 else null end,
    case when c.code_number is null then null else 'MOT-'||lpad(c.code_number::text,greatest(3,length(c.code_number::text)),'0') end,
    cap.limit_cents::text
    from public.distribution_items i join private.territorial_batch_items m on m.item_id=i.id
    left join private.cep_driver_plan_rows r on r.plan_id=m.plan_id and r.cep=i.payload->>'postal_code'
    left join private.territorial_driver_codes c on c.profile_id=nullif(i.decision->>'driver_id','')::uuid
    left join private.driver_cargo_limits cap on cap.driver_id=c.profile_id
    where i.batch_id=p_batch;
end $$;

-- Uma revisão territorial muda a lista consultada pelo motor e conserva a origem.
create function public.resolve_territorial_route_conflict(p_id uuid,p_line integer,p_route text,p_old jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare current_row private.cep_driver_plan_rows; replacement jsonb;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then raise exception 'Planejamento indisponível'; end if;
  select * into current_row from private.cep_driver_plan_rows where plan_id=p_id and line_number=p_line for update;
  if not found or current_row.route_metadata is distinct from p_old then raise exception 'Registro alterado; atualize antes de salvar' using errcode='40001'; end if;
  if coalesce((current_row.route_metadata->>'risk')::boolean,false) then raise exception 'CEP RISCO não permite atribuição automática'; end if;
  if p_route is null or jsonb_typeof(current_row.route_metadata->'routes') is distinct from 'array'
     or jsonb_array_length(current_row.route_metadata->'routes')<2 or not (current_row.route_metadata->'routes' ? p_route)
     or p_route !~ '^[0-9]+$' then raise exception 'Rota inválida para este conflito'; end if;
  replacement:=current_row.route_metadata||jsonb_build_object('originalRoutes',coalesce(current_row.route_metadata->'originalRoutes',current_row.route_metadata->'routes'),
    'routes',jsonb_build_array(p_route),'selectedRoute',p_route,'reviewRevision',gen_random_uuid());
  update private.cep_driver_plan_rows set route_metadata=replacement,driver_id=null where plan_id=p_id and line_number=p_line;
  insert into private.cep_driver_route_changes(plan_id,line_number,actor,old_metadata,new_metadata,old_driver,new_driver)
    values(p_id,p_line,auth.uid(),current_row.route_metadata,replacement,current_row.driver_id,null);
end $$;

revoke all on function public.get_territorial_driver_defaults(uuid),public.set_territorial_driver_defaults(uuid,integer,boolean,integer,numeric),public.inspect_territorial_cep(text,date),public.territorial_plan_overview(uuid) from public,anon,authenticated;
grant execute on function public.get_territorial_driver_defaults(uuid),public.set_territorial_driver_defaults(uuid,integer,boolean,integer,numeric),public.inspect_territorial_cep(text,date),public.territorial_plan_overview(uuid) to authenticated;
revoke all on function public.search_territorial_ceps(uuid,integer,text,text,uuid,text) from public,anon,authenticated;
grant execute on function public.search_territorial_ceps(uuid,integer,text,text,uuid,text) to authenticated;
revoke all on function public.list_territorial_batch_origins(uuid) from public,anon,authenticated;
grant execute on function public.list_territorial_batch_origins(uuid) to authenticated;
revoke all on function public.resolve_territorial_route_conflict(uuid,integer,text,jsonb) from public,anon,authenticated;
grant execute on function public.resolve_territorial_route_conflict(uuid,integer,text,jsonb) to authenticated;
-- Verifica o corpo anterior para não sobrescrever uma versão divergente.
do $guard$
begin
  if (select md5(replace(prosrc,chr(13),'')) from pg_proc where oid=to_regprocedure('private.territorial_batch_decisions(uuid)')) is distinct from md5(replace($expected$
declare
  batch public.distribution_batches; item public.distribution_items; marker private.territorial_batch_items;
  inspection jsonb; candidate jsonb; proposed jsonb; chosen jsonb; workday date;
  driver uuid; requested uuid; code text; key text; state jsonb:='{}'::jsonb; entry jsonb;
  current_count integer; current_volumes numeric; current_weight numeric; current_null_volumes integer; current_null_weight integer;
  incoming_volumes numeric; incoming_weight numeric; amount numeric; financial_limit bigint;
  best_count integer; best_priority integer; priority integer; active_plan uuid;
  result_decision jsonb; result_manual uuid; is_territorial boolean; is_automatic boolean;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  select * into batch from public.distribution_batches where id=p_batch;
  if batch.id is null then raise exception 'Lote inexistente'; end if;
  select b.plan_id into active_plan from private.territorial_active_base b where b.singleton;
  -- Reserve a carga das decisões legadas antes de alocar pedidos territoriais.
  -- A ordem da planilha não pode permitir ultrapassar a capacidade diária
  -- quando uma entrega legada aparece depois de uma territorial.
  for item in
    select i.* from public.distribution_items i where i.batch_id=p_batch
    order by exists(
      select 1 from private.cep_driver_plan_rows r
      where r.plan_id=active_plan and r.cep=i.payload->>'postal_code'
    ), i.line, i.id
  loop
    select * into marker from private.territorial_batch_items m where m.item_id=item.id;
    requested:=case when marker.item_id is not null and marker.automatic and marker.driver_id is not distinct from item.manual_driver_id then null else item.manual_driver_id end;
    result_decision:=private.distribution_decision(item.payload,batch.fallback_date,requested);
    result_manual:=requested; is_territorial:=false; is_automatic:=false;
    workday:=coalesce(nullif(item.payload->>'scheduled_date','')::date,batch.fallback_date);
    incoming_volumes:=nullif(item.payload->>'volumes','')::numeric;
    incoming_weight:=nullif(item.payload->>'weight','')::numeric;
    amount:=nullif(item.payload->>'invoice_amount','')::numeric;
    if incoming_volumes<0 or incoming_volumes>1000000 or incoming_volumes<>trunc(incoming_volumes)
      or incoming_weight<0 or incoming_weight>100000000 or incoming_weight='NaN'::numeric then
      raise exception 'Peso ou volumes inválidos';
    end if;
    if active_plan is not null and coalesce(item.payload->>'postal_code','') ~ '^[0-9]{8}$' then
      inspection:=public.inspect_territorial_cep(item.payload->>'postal_code',workday);
      if inspection->>'status'<>'no_coverage' then
        is_territorial:=true; is_automatic:=requested is null; chosen:=null; best_count:=null; best_priority:=null;
        if inspection->>'status'='ok' then
          for candidate in select value from jsonb_array_elements(inspection->'candidates') loop
            if candidate->>'profile_id' is null or candidate->>'available' is distinct from 'true' then continue; end if;
            driver:=(candidate->>'profile_id')::uuid;
            if requested is not null and driver<>requested then continue; end if;
            proposed:=private.distribution_decision(item.payload,batch.fallback_date,driver);
            if proposed->>'reason'<>'manual' then continue; end if;
            key:=driver::text||':'||workday::text; entry:=state->key;
            if entry is null then
              select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
                count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
              into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
              from public.deliveries d join public.routes r on r.id=d.route_id
              where r.driver_id=driver and r.planned_date=workday;
              entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
                'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
            end if;
            if candidate->>'max_volumes' is not null and (incoming_volumes is null or (entry->>'unknown_volumes')::integer>0
              or (entry->>'volumes')::numeric+incoming_volumes>(candidate->>'max_volumes')::numeric) then continue; end if;
            if candidate->>'max_weight' is not null and (incoming_weight is null or (entry->>'unknown_weight')::integer>0
              or (entry->>'weight')::numeric+incoming_weight>(candidate->>'max_weight')::numeric) then continue; end if;
            select limit_cents into financial_limit from private.driver_cargo_limits where driver_id=driver;
            -- O limite é por saída. A seleção exata e os valores acumulados por
            -- saída continuam a cargo de choose_import_departure na aprovação.
            if financial_limit is not null and (amount is null or amount*100>financial_limit) then continue; end if;
            priority:=(candidate->>'priority')::integer;
            if best_count is null or (entry->>'count')::integer<best_count or
              ((entry->>'count')::integer=best_count and priority<best_priority) then
              chosen:=jsonb_build_object('driver',driver,'decision',proposed,'key',key,'entry',entry);
              best_count:=(entry->>'count')::integer;best_priority:=priority;
            end if;
          end loop;
        end if;
        if chosen is null then
          result_decision:=jsonb_build_object('reason','cep_driver_review');result_manual:=null;
        else
          result_manual:=(chosen->>'driver')::uuid; result_decision:=chosen->'decision';
        end if;
      end if;
    end if;
    -- Uma decisão legada de proximidade já revisada deve continuar intacta e
    -- participar da carga, mesmo quando não tem equivalente em decision().
    if not is_territorial and marker.item_id is null then
      result_decision:=item.decision;result_manual:=item.manual_driver_id;
    end if;
    -- Acumula as decisões legadas reservadas primeiro e as territoriais anteriores.
    if result_decision->>'driver_id' is not null then
      driver:=(result_decision->>'driver_id')::uuid; key:=driver::text||':'||workday::text; entry:=state->key;
      if entry is null then
        select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
          count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
        into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
        from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=driver and r.planned_date=workday;
        entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
          'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
      end if;
      entry:=jsonb_build_object('count',(entry->>'count')::integer+1,
        'volumes',(entry->>'volumes')::numeric+coalesce(incoming_volumes,0),
        'weight',(entry->>'weight')::numeric+coalesce(incoming_weight,0),
        'unknown_volumes',(entry->>'unknown_volumes')::integer+case when incoming_volumes is null then 1 else 0 end,
        'unknown_weight',(entry->>'unknown_weight')::integer+case when incoming_weight is null then 1 else 0 end);
      state:=jsonb_set(state,array[key],entry,true);
    end if;
    item_id:=item.id;decision:=result_decision;manual_driver:=result_manual;
    territorial:=is_territorial;automatic:=is_automatic;plan_id:=case when is_territorial then active_plan else null end;
    return next;
  end loop;
end $expected$,chr(13),'')) then
    raise exception 'Motor territorial divergente; revise a migration antes da instalação';
  end if;
end $guard$;
-- Mantém o motivo contratual e acrescenta impedimentos reais, sem alterar a atribuição.
create or replace function private.territorial_batch_decisions(p_batch uuid)
returns table(item_id uuid,decision jsonb,manual_driver uuid,territorial boolean,automatic boolean,plan_id uuid)
language plpgsql security definer set search_path='' as $$
declare
  batch public.distribution_batches; item public.distribution_items; marker private.territorial_batch_items;
  inspection jsonb; candidate jsonb; proposed jsonb; chosen jsonb; workday date;
  driver uuid; requested uuid; code text; key text; state jsonb:='{}'::jsonb; entry jsonb;
  current_count integer; current_volumes numeric; current_weight numeric; current_null_volumes integer; current_null_weight integer;
  incoming_volumes numeric; incoming_weight numeric; amount numeric; financial_limit bigint;
  best_count integer; best_priority integer; priority integer; active_plan uuid;
  result_decision jsonb; result_manual uuid; is_territorial boolean; is_automatic boolean;
  impediments text[]; candidate_blocked boolean;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  select * into batch from public.distribution_batches where id=p_batch;
  if batch.id is null then raise exception 'Lote inexistente'; end if;
  select b.plan_id into active_plan from private.territorial_active_base b where b.singleton;
  -- Reserve a carga das decisões legadas antes de alocar pedidos territoriais.
  -- A ordem da planilha não pode permitir ultrapassar a capacidade diária
  -- quando uma entrega legada aparece depois de uma territorial.
  for item in
    select i.* from public.distribution_items i where i.batch_id=p_batch
    order by exists(
      select 1 from private.cep_driver_plan_rows r
      where r.plan_id=active_plan and r.cep=i.payload->>'postal_code'
    ), i.line, i.id
  loop
    select * into marker from private.territorial_batch_items m where m.item_id=item.id;
    requested:=case when marker.item_id is not null and marker.automatic and marker.driver_id is not distinct from item.manual_driver_id then null else item.manual_driver_id end;
    result_decision:=private.distribution_decision(item.payload,batch.fallback_date,requested);
    result_manual:=requested; is_territorial:=false; is_automatic:=false;
    workday:=coalesce(nullif(item.payload->>'scheduled_date','')::date,batch.fallback_date);
    incoming_volumes:=nullif(item.payload->>'volumes','')::numeric;
    incoming_weight:=nullif(item.payload->>'weight','')::numeric;
    amount:=nullif(item.payload->>'invoice_amount','')::numeric;
    if incoming_volumes<0 or incoming_volumes>1000000 or incoming_volumes<>trunc(incoming_volumes)
      or incoming_weight<0 or incoming_weight>100000000 or incoming_weight='NaN'::numeric then
      raise exception 'Peso ou volumes inválidos';
    end if;
    if active_plan is not null and coalesce(item.payload->>'postal_code','') ~ '^[0-9]{8}$' then
      inspection:=public.inspect_territorial_cep(item.payload->>'postal_code',workday);
      if inspection->>'status'<>'no_coverage' then
        is_territorial:=true; is_automatic:=requested is null; chosen:=null; best_count:=null; best_priority:=null; impediments:=array[]::text[];
        if inspection->>'status'='ok' then
          if jsonb_array_length(inspection->'candidates')=0 then impediments:=array_append(impediments,'no_responsible'); end if;
          for candidate in select value from jsonb_array_elements(inspection->'candidates') loop
            if candidate->>'profile_id' is null then
              impediments:=array_append(impediments,case candidate->>'match_status'
                when 'inactive' then 'inactive_driver' when 'ambiguous' then 'ambiguous_driver' else 'unlinked_driver' end);
              continue;
            end if;
            driver:=(candidate->>'profile_id')::uuid;
            if requested is not null and driver<>requested then
              impediments:=array_append(impediments,'manual_driver_not_eligible'); continue;
            end if;
            candidate_blocked:=false;
            if candidate->>'available' is distinct from 'true' then
              impediments:=array_append(impediments,case when candidate->>'available' is null then 'availability_not_configured' else 'driver_unavailable' end);
              candidate_blocked:=true;
            end if;
            proposed:=private.distribution_decision(item.payload,batch.fallback_date,driver);
            if proposed->>'reason' is distinct from 'manual' then
              impediments:=array_append(impediments,coalesce(proposed->>'reason','territorial_review'));candidate_blocked:=true;
            end if;
            key:=driver::text||':'||workday::text; entry:=state->key;
            if entry is null then
              select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
                count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
              into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
              from public.deliveries d join public.routes r on r.id=d.route_id
              where r.driver_id=driver and r.planned_date=workday;
              entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
                'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
            end if;
            if candidate->>'max_volumes' is not null and (incoming_volumes is null or (entry->>'unknown_volumes')::integer>0
              or (entry->>'volumes')::numeric+incoming_volumes>(candidate->>'max_volumes')::numeric) then
              impediments:=array_append(impediments,case when incoming_volumes is null or (entry->>'unknown_volumes')::integer>0 then 'unknown_volumes' else 'volume_capacity' end);candidate_blocked:=true;
            end if;
            if candidate->>'max_weight' is not null and (incoming_weight is null or (entry->>'unknown_weight')::integer>0
              or (entry->>'weight')::numeric+incoming_weight>(candidate->>'max_weight')::numeric) then
              impediments:=array_append(impediments,case when incoming_weight is null or (entry->>'unknown_weight')::integer>0 then 'unknown_weight' else 'weight_capacity' end);candidate_blocked:=true;
            end if;
            select limit_cents into financial_limit from private.driver_cargo_limits where driver_id=driver;
            -- O limite é por saída. A seleção exata e os valores acumulados por
            -- saída continuam a cargo de choose_import_departure na aprovação.
            if financial_limit is not null and (amount is null or amount*100>financial_limit) then
              impediments:=array_append(impediments,case when amount is null then 'unknown_invoice_amount' else 'financial_order_limit' end);candidate_blocked:=true;
            end if;
            if candidate_blocked then continue; end if;
            priority:=(candidate->>'priority')::integer;
            if best_count is null or (entry->>'count')::integer<best_count or
              ((entry->>'count')::integer=best_count and priority<best_priority) then
              chosen:=jsonb_build_object('driver',driver,'decision',proposed,'key',key,'entry',entry);
              best_count:=(entry->>'count')::integer;best_priority:=priority;
            end if;
          end loop;
        else
          impediments:=array_append(impediments,coalesce(inspection->>'status','territorial_review'));
        end if;
        if chosen is null then
          if cardinality(impediments)=0 then impediments:=array['territorial_review']; end if;
          result_decision:=jsonb_build_object('reason','cep_driver_review','impediments',to_jsonb(array(select distinct v from unnest(impediments) as v order by v)));result_manual:=null;
        else
          result_manual:=(chosen->>'driver')::uuid; result_decision:=chosen->'decision';
        end if;
      end if;
    end if;
    -- Uma decisão legada de proximidade já revisada deve continuar intacta e
    -- participar da carga, mesmo quando não tem equivalente em decision().
    if not is_territorial and marker.item_id is null then
      result_decision:=item.decision;result_manual:=item.manual_driver_id;
    end if;
    -- Acumula as decisões legadas reservadas primeiro e as territoriais anteriores.
    if result_decision->>'driver_id' is not null then
      driver:=(result_decision->>'driver_id')::uuid; key:=driver::text||':'||workday::text; entry:=state->key;
      if entry is null then
        select count(*)::integer,coalesce(sum(d.volumes),0),coalesce(sum(d.weight),0),
          count(*) filter(where d.volumes is null)::integer,count(*) filter(where d.weight is null)::integer
        into current_count,current_volumes,current_weight,current_null_volumes,current_null_weight
        from public.deliveries d join public.routes r on r.id=d.route_id where r.driver_id=driver and r.planned_date=workday;
        entry:=jsonb_build_object('count',current_count,'volumes',current_volumes,'weight',current_weight,
          'unknown_volumes',current_null_volumes,'unknown_weight',current_null_weight);
      end if;
      entry:=jsonb_build_object('count',(entry->>'count')::integer+1,
        'volumes',(entry->>'volumes')::numeric+coalesce(incoming_volumes,0),
        'weight',(entry->>'weight')::numeric+coalesce(incoming_weight,0),
        'unknown_volumes',(entry->>'unknown_volumes')::integer+case when incoming_volumes is null then 1 else 0 end,
        'unknown_weight',(entry->>'unknown_weight')::integer+case when incoming_weight is null then 1 else 0 end);
      state:=jsonb_set(state,array[key],entry,true);
    end if;
    item_id:=item.id;decision:=result_decision;manual_driver:=result_manual;
    territorial:=is_territorial;automatic:=is_automatic;plan_id:=case when is_territorial then active_plan else null end;
    return next;
  end loop;
end $$;

revoke all on function private.territorial_batch_decisions(uuid) from public,anon,authenticated;
commit;
