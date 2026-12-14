-- PROPOSTA dependente de manager_mfa_hardening.sql. Não instalar automaticamente.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$ begin
  if to_regclass('private.manager_mfa_policy') is null then raise exception 'Instale e valide primeiro a autorização MFA'; end if;
  if md5(pg_get_functiondef('public.is_manager()'::regprocedure)) is distinct from '8e97707e6eea7fa00dc8a3bd5c788fe3' then raise exception 'Catálogo divergente: is_manager'; end if;
  if md5(pg_get_functiondef('public.move_delivery_to_next_departure(uuid,uuid,integer,text)'::regprocedure)) is distinct from 'ca87bce9d282e458b8eb55b7257f1472' then raise exception 'Catálogo divergente: move_delivery_to_next_departure'; end if;
  if md5(pg_get_functiondef('public.can_access_route(uuid)'::regprocedure)) is distinct from 'ed730e33aff0ef709d1451a3c77cbee3' then raise exception 'Catálogo divergente: can_access_route'; end if;
  if md5(pg_get_functiondef('public.can_read_approved_distribution(uuid,uuid)'::regprocedure)) is distinct from '92a84b608928aa465a01ce1f2159a389' then raise exception 'Catálogo divergente: can_read_approved_distribution'; end if;
  if md5(pg_get_functiondef('public.get_departure_orders()'::regprocedure)) is distinct from '36b6b904b5560a916747d52dcc89d470' then raise exception 'Catálogo divergente: get_departure_orders'; end if;
  if md5(pg_get_functiondef('public.get_departure_financial_summaries(uuid,date)'::regprocedure)) is distinct from '58b082db256d72a91689ca76e97fde27' then raise exception 'Catálogo divergente: get_departure_financial_summaries'; end if;
  if md5(pg_get_functiondef('public.save_departure_order(date,uuid,jsonb,uuid[])'::regprocedure)) is distinct from 'e3e577af480aadd2ff188395a87d7c01' then raise exception 'Catálogo divergente: save_departure_order'; end if;
end $preflight$;

-- Revogação lógica dos tokens de sessões anteriores a uma ação administrativa.
-- Não manipula diretamente refresh tokens nem depende de conhecer senhas.
create table private.account_session_cutoffs (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  not_before timestamptz not null
);
alter table private.account_session_cutoffs enable row level security;
revoke all on private.account_session_cutoffs from public,anon,authenticated;

create function public.operation_session_valid() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from auth.sessions s
    left join private.account_session_cutoffs c on c.profile_id=s.user_id
    where s.user_id=auth.uid() and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now())
      and (c.profile_id is null or s.created_at>c.not_before)
      and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='password')
      and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='recovery'));
$$;
revoke all on function public.operation_session_valid() from public,anon,authenticated;
grant execute on function public.operation_session_valid() to authenticated;

create function private.record_admin_credential_cutoff() returns trigger
language plpgsql security definer set search_path='' as $$
declare marker jsonb:=new.raw_app_meta_data->'rotas_admin_action';
begin
  if marker->>'action'='edit' and marker is distinct from old.raw_app_meta_data->'rotas_admin_action'
    and (new.email is distinct from old.email or new.encrypted_password is distinct from old.encrypted_password) then
    insert into private.account_session_cutoffs(profile_id,not_before) values(new.id,clock_timestamp())
    on conflict(profile_id) do update set not_before=greatest(private.account_session_cutoffs.not_before,excluded.not_before);
  end if;
  return new;
end $$;
revoke all on function private.record_admin_credential_cutoff() from public,anon,authenticated;
create trigger rotas_admin_credential_cutoff after update of raw_app_meta_data on auth.users
for each row execute function private.record_admin_credential_cutoff();

create function private.record_profile_access_cutoff() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (old.active and not new.active) or old.role is distinct from new.role then
    insert into private.account_session_cutoffs(profile_id,not_before) values(new.id,clock_timestamp())
    on conflict(profile_id) do update set not_before=greatest(private.account_session_cutoffs.not_before,excluded.not_before);
  end if;
  return new;
end $$;
revoke all on function private.record_profile_access_cutoff() from public,anon,authenticated;
create trigger rotas_profile_access_cutoff after update of active,role on public.profiles
for each row execute function private.record_profile_access_cutoff();

-- Defesa em profundidade nas 15 tabelas públicas atuais: não substitui as políticas existentes.
create policy rotas_valid_session on public.cep_driver_import_batches as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.cep_driver_import_rows as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.deliveries as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.delivery_coverages as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.delivery_departure_requests as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.delivery_departures as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.delivery_import_sources as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.distribution_audit as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.distribution_batches as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.distribution_items as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.documents as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.events as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.profiles as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.routes as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));
create policy rotas_valid_session on public.vehicles as restrictive for all to authenticated using ((select public.operation_session_valid())) with check ((select public.operation_session_valid()));

-- As RPCs SECURITY DEFINER ignoram RLS; por isso os pontos de acesso direto também verificam a sessão.
CREATE OR REPLACE FUNCTION public.is_manager()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.operation_session_valid() and exists(
    select 1 from public.profiles p join auth.sessions s on s.user_id=p.id
    where p.id=auth.uid() and p.active and p.role='manager'
      and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now())
      and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='password')
      and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='recovery')
      and (
        (not coalesce((select require_all from private.manager_mfa_policy where singleton),true)
         and not exists(select 1 from auth.mfa_factors f where f.user_id=p.id and f.status='verified'))
        or ((auth.jwt()->>'aal')='aal2' and s.aal::text='aal2'
          and exists(select 1 from auth.mfa_factors f where f.user_id=p.id and f.status='verified'))
      )
  );
$function$;

CREATE OR REPLACE FUNCTION public.move_delivery_to_next_departure(p_delivery uuid, p_source uuid, p_version integer, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  actor_role public.profiles.role%type;
  source public.routes;
  next_number integer;
  reason text := btrim(coalesce(p_reason,''));
  request_id uuid;
begin
  if not public.operation_session_valid() then raise exception 'Sessão inválida ou revogada' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  select role into actor_role from public.profiles where id=actor and active for share;
  if actor_role is null then raise exception 'Entrega não autorizada' using errcode='42501'; end if;
  if actor_role='manager' and not public.is_manager() then raise exception 'Verificação de segurança necessária' using errcode='42501'; end if;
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
end $function$;

CREATE OR REPLACE FUNCTION public.can_access_route(target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.operation_session_valid() and (public.is_manager() or exists (
    select 1 from public.routes r join public.profiles p on p.id = auth.uid()
    where r.id = target and r.driver_id = p.id and r.released
      and p.active and p.role = 'driver'
  ))
$function$;

CREATE OR REPLACE FUNCTION public.can_read_approved_distribution(p_route uuid, p_delivery uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.operation_session_valid() and exists(
    select 1 from public.routes r join public.profiles p on p.id=r.driver_id
    join public.deliveries d on d.route_id=r.id
    join public.distribution_items i on i.delivery_id=d.id
    join public.distribution_batches b on b.id=i.batch_id
    where r.id=p_route and r.departure_id is null and p.id=auth.uid() and p.active and p.role='driver'
      and (p_delivery is null or d.id=p_delivery) and b.approved_at is not null
  )
$function$;

CREATE OR REPLACE FUNCTION public.get_departure_orders()
 RETURNS TABLE(planned_date date, departure_id uuid, delivery_ids uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select o.planned_date,o.departure_id,array(
    select saved.id from unnest(o.delivery_ids) with ordinality saved(id,n)
    join private.departure_members(o.driver_id,o.planned_date,o.departure_id) m on m.delivery_id=saved.id
    order by saved.n
  )
  from private.departure_orders o join public.profiles p on p.id=o.driver_id
  where public.operation_session_valid() and o.driver_id=auth.uid() and p.role='driver' and p.active
$function$;

CREATE OR REPLACE FUNCTION public.get_departure_financial_summaries(p_driver uuid, p_date date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  cap bigint;
begin
  if not public.operation_session_valid() then raise exception 'Sessão inválida ou revogada' using errcode='42501'; end if;
  if not public.is_manager() and (auth.uid() is distinct from p_driver or not exists(
    select 1 from public.profiles where id=p_driver and active and role='driver'
  )) then raise exception 'Consulta exclusiva do gestor ou motorista responsável' using errcode='42501'; end if;
  select limit_cents into cap from private.driver_cargo_limits where driver_id=p_driver;
  return (
    select jsonb_agg(jsonb_build_object('number',wave.number,'limit_cents',cap::text,
      'invoice_cents',trunc(coalesce((select sum(amount) from private.departure_invoice_values(p_driver,p_date,wave.id)),0)*100)::text,
      'delivery_count',(select count(*) from public.deliveries d join public.routes r on r.id=d.route_id
        where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from wave.id),
      'redirected_count',(select count(*) from public.events e join public.routes r on r.id=e.route_id
        where r.driver_id=p_driver and r.planned_date=p_date and r.departure_id is not distinct from wave.id
          and e.kind='departure_limit_redirected')
    ) order by wave.number)
    from (select null::uuid as id,1 as number union all
      select w.id,w.number::integer from public.delivery_departures w where w.driver_id=p_driver and w.planned_date=p_date) wave
  );
end $function$;

CREATE OR REPLACE FUNCTION public.save_departure_order(p_date date, p_departure uuid, p_versions jsonb, p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  previous_ids uuid[];
  current_ids uuid[];
  actual_versions jsonb;
  editable_routes uuid[];
begin
  if not public.operation_session_valid() then raise exception 'Sessão inválida ou revogada' using errcode='42501'; end if;
 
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
end $function$;
commit;
