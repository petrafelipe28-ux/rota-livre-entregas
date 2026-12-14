-- PROPOSTA: instalação somente após homologação e aprovação. Não executar sobre catálogo divergente.
-- Altera a autorização de gestores sem exigir cadastro de TOTP dos gestores ainda não inscritos.
-- A exigência geral começa DESLIGADA. A ativação é uma janela separada.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$ begin
  if to_regprocedure('public.account_admin_allowed()') is null or to_regclass('private.account_admin_audit') is null then raise exception 'Administração de contas ainda não instalada'; end if;
  if md5(pg_get_functiondef('public.is_manager()'::regprocedure)) is distinct from '0f946e7b7e88f19a7e219a03fa141971' then raise exception 'Catálogo divergente: is_manager'; end if;
  if md5(pg_get_functiondef('public.move_delivery_to_next_departure(uuid,uuid,integer,text)'::regprocedure)) is distinct from '8e3c637fffe6b3c48257cbd1fd2927a9' then raise exception 'Catálogo divergente: move_delivery_to_next_departure'; end if;
  if md5(pg_get_functiondef('public.set_driver_cargo_limit(uuid,integer,bigint)'::regprocedure)) is distinct from 'e8a3d504f96d3c443c0f46a0189607a1' then raise exception 'Catálogo divergente: set_driver_cargo_limit'; end if;
end $preflight$;

create table private.manager_mfa_policy (
  singleton boolean primary key default true check(singleton),
  require_all boolean not null default false,
  changed_at timestamptz not null default now()
);
alter table private.manager_mfa_policy enable row level security;
revoke all on private.manager_mfa_policy from public,anon,authenticated;
insert into private.manager_mfa_policy(singleton,require_all) values(true,false);

-- O JWT sozinho não basta. Verifica a sessão real e o papel atual.
-- Em fase de inscrição, usuários sem fator verificado conservam acesso por senha.
-- Quando há fator verificado ou política global, exige AAL2 no JWT E na sessão.
create or replace function public.is_manager() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(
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
$$;
revoke all on function public.is_manager() from public,anon,authenticated;
grant execute on function public.is_manager() to authenticated;

-- As duas exceções abaixo utilizavam verificação direta do papel.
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
CREATE OR REPLACE FUNCTION public.set_driver_cargo_limit(p_driver uuid, p_version integer, p_limit_cents bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not public.is_manager() then raise exception 'Verificação de segurança necessária' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(20261118,5);
  perform private.set_driver_cargo_limit(p_driver,p_version,p_limit_cents);
end $function$;

create function public.security_center_summary() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.account_admin_allowed() then raise exception 'Acesso exclusivo do gestor verificado' using errcode='42501'; end if;
  return jsonb_build_object(
    'managers',(select count(*) from public.profiles where role='manager' and active),
    'managers_mfa',(select count(*) from public.profiles p where p.role='manager' and p.active and exists(select 1 from auth.mfa_factors f where f.user_id=p.id and f.status='verified')),
    'drivers',(select count(*) from public.profiles where role='driver' and active),
    'inactive',(select count(*) from public.profiles where not active),
    'audit_events',(select count(*) from private.account_admin_audit),
    'required',coalesce((select require_all from private.manager_mfa_policy where singleton),true)
  );
end $$;
revoke all on function public.security_center_summary() from public,anon,authenticated;
grant execute on function public.security_center_summary() to authenticated;
commit;
