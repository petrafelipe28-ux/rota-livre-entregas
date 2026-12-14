-- Proposta aditiva: histórico mínimo e paginado, após as duas propostas de hardening.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$ begin
  if to_regclass('private.account_admin_audit') is null
    or to_regclass('private.manager_mfa_policy') is null
    or to_regclass('private.account_session_cutoffs') is null
    or to_regprocedure('public.operation_session_valid()') is null then
    raise exception 'Pré-requisitos de segurança não instalados';
  end if;
end $preflight$;
create function public.security_center_events(p_before text default null,p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare cursor_id bigint; items jsonb; next_id text;
begin
  if not public.account_admin_allowed() or not public.operation_session_valid() then
    raise exception 'Acesso exclusivo do gestor verificado' using errcode='42501';
  end if;
  if p_limit is null or p_limit not between 1 and 50 then
    raise exception 'Limite inválido' using errcode='22023';
  end if;
  if p_before is not null then
    if p_before !~ '^[1-9][0-9]{0,18}$' or length(p_before)>19 then raise exception 'Cursor inválido' using errcode='22023'; end if;
    if p_before::numeric>9223372036854775807 then raise exception 'Cursor inválido' using errcode='22023'; end if;
    cursor_id:=p_before::bigint;
  end if;
  with page as (
    select a.id,a.happened_at,a.action,
      coalesce(actor.name,'Conta não encontrada') actor_name,
      coalesce(target.name,'Conta não encontrada') target_name,
      array(select f from unnest(a.changed_fields) f where f in ('name','email','password','role','active')) changed_fields
    from private.account_admin_audit a
      left join public.profiles actor on actor.id=a.actor_id
      left join public.profiles target on target.id=a.target_id
    where cursor_id is null or a.id<cursor_id
    order by a.id desc limit (p_limit+1)
  ), visible as (select * from page order by id desc limit p_limit)
  select coalesce((select jsonb_agg(jsonb_build_object('id',v.id::text,'happened_at',v.happened_at,'action',v.action,
    'actor_name',v.actor_name,'target_name',v.target_name,'changed_fields',v.changed_fields) order by v.id desc) from visible v),'[]'::jsonb),
    case when (select count(*) from page)>p_limit then (select min(id)::text from visible) end
  into items,next_id;
  return jsonb_build_object('items',items,'next_before',next_id);
end $$;
revoke all on function public.security_center_events(text,integer) from public,anon,authenticated;
grant execute on function public.security_center_events(text,integer) to authenticated;
commit;
