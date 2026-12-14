-- Proposta aditiva. Não executar automaticamente; exige revisão do catálogo e teste.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $preflight$ begin
  if to_regprocedure('public.account_admin_allowed()') is null
    or to_regprocedure('public.operation_session_valid()') is null
    or to_regclass('private.account_admin_audit') is null
    or to_regclass('private.account_session_cutoffs') is null
    or to_regclass('auth.audit_log_entries') is null then
    raise exception 'Pré-requisitos de monitoramento ausentes';
  end if;
end $preflight$;
-- Índices para consulta de documentos vinculados e janela temporal administrativa.
create index rotas_documents_delivery_idx on public.documents(delivery_id);
create index rotas_account_audit_time_idx on private.account_admin_audit(happened_at);
create function public.security_center_health() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare metrics jsonb;
begin
  if not public.account_admin_allowed() or not public.operation_session_valid() then
    raise exception 'Acesso exclusivo do gestor verificado' using errcode='42501';
  end if;
  select jsonb_build_object(
    'auth_records_24h',count(*),
    'login_records_24h',count(*) filter(where payload->>'action'='login'),
    'mfa_verification_records_24h',count(*) filter(where payload->>'action'='verification_attempted'),
    'recovery_records_24h',count(*) filter(where payload->>'action'='user_recovery_requested')
  ) into metrics from auth.audit_log_entries where created_at>=now()-interval '24 hours' and created_at<=now();
  return metrics || jsonb_build_object(
    'observed_at',now(),
    'account_changes_24h',(select count(*) from private.account_admin_audit where happened_at>=now()-interval '24 hours' and happened_at<=now()),
    'session_records',(select count(*) from auth.sessions s join public.profiles p on p.id=s.user_id where p.active and (s.not_after is null or s.not_after>now())),
    'cutoff_session_records',(select count(*) from auth.sessions s join private.account_session_cutoffs c on c.profile_id=s.user_id where s.created_at<=c.not_before and (s.not_after is null or s.not_after>now())),
    'pending_manager_factors',(select count(*) from auth.mfa_factors f join public.profiles p on p.id=f.user_id where p.active and p.role='manager' and f.status='unverified')
  );
end $$;
revoke all on function public.security_center_health() from public,anon,authenticated;
grant execute on function public.security_center_health() to authenticated;
commit;
