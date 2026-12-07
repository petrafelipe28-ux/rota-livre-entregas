-- CANDIDATA PARA REVISÃO E TESTES ISOLADOS. Não instalar sem backup e autorização.
begin;
do $$ begin
  if to_regclass('private.cep_driver_plan_rows') is null
     or to_regprocedure('public.append_cep_driver_chunk(uuid,integer,jsonb)') is null
     or to_regprocedure('private.distribution_decision(jsonb,date,uuid)') is null then
    raise exception 'Instale e valide previamente a infraestrutura de CEP em lotes';
  end if;
end $$;

alter table private.cep_driver_plan_rows alter column driver_id drop not null;
alter table private.cep_driver_plan_rows add column route_metadata jsonb;
alter table private.cep_driver_plan_rows add constraint cep_route_metadata_object
  check (route_metadata is null or jsonb_typeof(route_metadata)='object');

create table private.cep_driver_route_changes (
  id bigint generated always as identity primary key,
  plan_id uuid not null references private.cep_driver_plans(id),
  line_number integer not null,
  actor uuid not null references public.profiles(id),
  old_metadata jsonb not null, new_metadata jsonb not null,
  old_driver uuid references public.profiles(id), new_driver uuid references public.profiles(id),
  changed_at timestamptz not null default now()
);
alter table private.cep_driver_route_changes enable row level security;
revoke all on private.cep_driver_route_changes from public,anon,authenticated;

alter function public.append_cep_driver_chunk(uuid,integer,jsonb) rename to append_cep_driver_chunk_legacy;
revoke all on function public.append_cep_driver_chunk_legacy(uuid,integer,jsonb) from public,anon,authenticated;
create function public.append_cep_driver_chunk(p_id uuid,p_chunk integer,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare plan private.cep_driver_plans; previous jsonb; amount integer; confirmed integer;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)=0 then raise exception 'Lote inválido'; end if;
  if not ((p_rows->0) ? 'route_metadata') then
    return public.append_cep_driver_chunk_legacy(p_id,p_chunk,p_rows);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  select * into plan from private.cep_driver_plans where id=p_id;
  if not found or plan.actor<>auth.uid() then raise exception 'Importação não encontrada' using errcode='42501'; end if;
  if p_chunk is null or p_chunk not between 0 and 49 then raise exception 'Lote inválido'; end if;
  amount:=jsonb_array_length(p_rows);
  if amount<>least(1000,plan.total-p_chunk*1000) or amount<1 or octet_length(p_rows::text)>2097152 then
    raise exception 'Tamanho de lote inválido';
  end if;
  select payload into previous from private.cep_driver_chunks where plan_id=p_id and chunk=p_chunk;
  if found then
    if previous is distinct from p_rows then raise exception 'Lote já confirmado com outros dados'; end if;
  else
    if exists(select 1 from jsonb_array_elements(p_rows) x where
      coalesce(x->>'cep','') !~ '^[0-9]{8}$' or x->>'cep'='00000000'
      or jsonb_typeof(x->'route_metadata') is distinct from 'object'
      or jsonb_typeof(x->'route_metadata'->'routes') is distinct from 'array'
      or jsonb_typeof(x->'route_metadata'->'routeDrivers') is distinct from 'object'
      or jsonb_typeof(x->'route_metadata'->'lines') is distinct from 'array'
      or jsonb_typeof(x->'route_metadata'->'risk') is distinct from 'boolean'
      or jsonb_array_length(x->'route_metadata'->'routes')<1
      or coalesce(x->>'driver_id','') <> '') then raise exception 'Dados da rota inválidos'; end if;
    insert into private.cep_driver_plan_rows(plan_id,line_number,cep,driver_id,route_metadata)
      select p_id,p_chunk*1000+ord::integer,x->>'cep',null,x->'route_metadata'
      from jsonb_array_elements(p_rows) with ordinality items(x,ord);
    insert into private.cep_driver_chunks(plan_id,chunk,payload) values(p_id,p_chunk,p_rows);
  end if;
  select count(*)::integer into confirmed from private.cep_driver_plan_rows where plan_id=p_id;
  return confirmed;
end $$;
revoke all on function public.append_cep_driver_chunk(uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.append_cep_driver_chunk(uuid,integer,jsonb) to authenticated;

-- A ausência de vínculo, conflitos e RISCO nunca herdam uma decisão automática.
alter function private.distribution_decision(jsonb,date,uuid) rename to distribution_decision_before_route_workbook;
create function private.distribution_decision(p_payload jsonb,p_date date,p_manual uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare found_row private.cep_driver_plan_rows;
begin
  if p_manual is null then
    select r.* into found_row from private.cep_driver_active_plan a
      join private.cep_driver_plan_rows r on r.plan_id=a.plan_id
      where r.cep=p_payload->>'postal_code' and r.route_metadata is not null;
    if found and (found_row.driver_id is null or coalesce((found_row.route_metadata->>'risk')::boolean,false)
      or coalesce(found_row.route_metadata->>'selectedRoute','')='') then
      return jsonb_build_object('reason','cep_driver_review','cep_driver_plan_id',found_row.plan_id,'cep_driver_line',found_row.line_number);
    end if;
  end if;
  return private.distribution_decision_before_route_workbook(p_payload,p_date,p_manual);
end $$;
revoke all on function private.distribution_decision(jsonb,date,uuid),private.distribution_decision_before_route_workbook(jsonb,date,uuid) from public,anon,authenticated;

create function public.read_cep_route_plan(p_id uuid,p_offset integer)
returns table(line_number integer,cep text,driver_id uuid,driver_name text,route_metadata jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()) then raise exception 'Importação não encontrada' using errcode='42501'; end if;
  if p_offset is null or p_offset not between 0 and 50000 then raise exception 'Página inválida'; end if;
  return query select r.line_number,r.cep,r.driver_id,p.name,r.route_metadata from private.cep_driver_plan_rows r
    left join public.profiles p on p.id=r.driver_id where r.plan_id=p_id order by r.line_number offset p_offset limit 50;
end $$;
revoke all on function public.read_cep_route_plan(uuid,integer) from public,anon,authenticated;
grant execute on function public.read_cep_route_plan(uuid,integer) to authenticated;

create function public.resolve_cep_route_row(p_id uuid,p_line integer,p_route text,p_driver uuid,p_old jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare row_value private.cep_driver_plan_rows; new_metadata jsonb;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then
    raise exception 'Planejamento indisponível ou incompleto';
  end if;
  select * into row_value from private.cep_driver_plan_rows where plan_id=p_id and line_number=p_line for update;
  if not found or row_value.route_metadata is null or row_value.route_metadata is distinct from p_old then
    raise exception 'Registro alterado; atualize antes de salvar' using errcode='40001';
  end if;
  if not (row_value.route_metadata->'routes' ? p_route) then raise exception 'Rota não consta na planilha'; end if;
  if lower(btrim(p_route))='risco' and p_driver is not null then raise exception 'RISCO não admite motorista automático'; end if;
  if p_driver is not null and not exists(select 1 from public.profiles where id=p_driver and active and role='driver') then
    raise exception 'Motorista inválido ou inativo';
  end if;
  new_metadata:=row_value.route_metadata || jsonb_build_object('selectedRoute',p_route,'risk',lower(btrim(p_route))='risco','reviewRevision',gen_random_uuid());
  update private.cep_driver_plan_rows set driver_id=p_driver,route_metadata=new_metadata where plan_id=p_id and line_number=p_line;
  insert into private.cep_driver_route_changes(plan_id,line_number,actor,old_metadata,new_metadata,old_driver,new_driver)
    values(p_id,p_line,auth.uid(),row_value.route_metadata,new_metadata,row_value.driver_id,p_driver);
end $$;
revoke all on function public.resolve_cep_route_row(uuid,integer,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.resolve_cep_route_row(uuid,integer,text,uuid,jsonb) to authenticated;

create function public.list_cep_route_options(p_id uuid)
returns table(route text) language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()) then raise exception 'Importação não encontrada' using errcode='42501'; end if;
  return query select distinct value from private.cep_driver_plan_rows r
    cross join lateral jsonb_array_elements_text(r.route_metadata->'routes') as item(value)
    where r.plan_id=p_id and r.route_metadata is not null order by value;
end $$;
revoke all on function public.list_cep_route_options(uuid) from public,anon,authenticated;
grant execute on function public.list_cep_route_options(uuid) to authenticated;

-- Aplicação por rota somente para CEPs sem conflito; os demais exigem revisão individual.
create function public.resolve_cep_route_group(p_id uuid,p_route text,p_driver uuid)
returns integer language plpgsql security definer set search_path='' as $$
declare changed integer;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_route is null or lower(btrim(p_route))='risco' or p_driver is null then raise exception 'Rota ou motorista inválido'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if not exists(select 1 from private.cep_driver_plans p where p.id=p_id and p.actor=auth.uid()
    and p.total=(select count(*) from private.cep_driver_plan_rows r where r.plan_id=p_id)) then raise exception 'Planejamento indisponível ou incompleto'; end if;
  perform 1 from public.profiles where id=p_driver and active and role='driver' for share;
  if not found then raise exception 'Motorista inválido ou inativo'; end if;
  with original as materialized (
    select r.line_number,r.driver_id,r.route_metadata from private.cep_driver_plan_rows r
    where r.plan_id=p_id and r.route_metadata->'routes'=jsonb_build_array(p_route)
      and r.driver_id is null
    order by r.line_number for update
  ), updated as (
    update private.cep_driver_plan_rows r set driver_id=p_driver,
      route_metadata=r.route_metadata || jsonb_build_object('selectedRoute',p_route,'risk',false,'reviewRevision',gen_random_uuid())
    from original o where r.plan_id=p_id and r.line_number=o.line_number
    returning r.line_number,o.driver_id as old_driver,o.route_metadata as old_metadata,r.route_metadata as new_metadata
  )
  insert into private.cep_driver_route_changes(plan_id,line_number,actor,old_metadata,new_metadata,old_driver,new_driver)
    select p_id,line_number,auth.uid(),old_metadata,new_metadata,old_driver,p_driver from updated;
  get diagnostics changed = row_count;
  return changed;
end $$;
revoke all on function public.resolve_cep_route_group(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.resolve_cep_route_group(uuid,text,uuid) to authenticated;

-- A complete import may still contain unresolved route assignments. Serialize
-- activation with edits and reject the whole plan until every row is reviewed.
alter function public.activate_cep_driver_plan(uuid) set schema private;
alter function private.activate_cep_driver_plan(uuid) rename to activate_cep_driver_plan_before_route_workbook;
revoke all on function private.activate_cep_driver_plan_before_route_workbook(uuid) from public,anon,authenticated;
create function public.activate_cep_driver_plan(p_id uuid)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  if exists(select 1 from private.cep_driver_plan_rows r where r.plan_id=p_id and
    (r.driver_id is null or (r.route_metadata is not null and
      (coalesce((r.route_metadata->>'risk')::boolean,false) or coalesce(r.route_metadata->>'selectedRoute','')='')))) then
    raise exception 'Planejamento possui CEPs pendentes, conflitantes ou RISCO';
  end if;
  perform private.activate_cep_driver_plan_before_route_workbook(p_id);
end $$;
revoke all on function public.activate_cep_driver_plan(uuid) from public,anon,authenticated;
grant execute on function public.activate_cep_driver_plan(uuid) to authenticated;
commit;
