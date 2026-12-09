-- REVERSÃO DE EMERGÊNCIA ANTES DO PRIMEIRO USO, específica do banco Petra em 2026-12-09.
-- Executar somente após backup, interromper operação e restaurar versão compatível do aplicativo.
-- Nunca executar após cadastro/vínculo/importação/distribuição territorial: o guard bloqueia dados.
-- O padrão ROLLBACK é ensaio; COMMIT exige aprovação explícita. Não reconcilia o histórico de migrations.
-- Sem CASCADE, sem exclusão de perfis, entregas, rotas ou registros históricos.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='45s';
do $lock$ begin perform pg_advisory_xact_lock(20261118,5); end $lock$;
lock table public.profiles in share row exclusive mode;
lock table private.territorial_batch_items, private.territorial_driver_codes, private.territorial_driver_aliases, private.territorial_route_drivers, private.territorial_driver_day_settings, private.territorial_driver_day_audit, private.territorial_active_base, private.territorial_base_audit, private.territorial_driver_alias_audit in access exclusive mode;
do $guard$
begin
  if exists(select 1 from private.territorial_batch_items)
    or exists(select 1 from private.territorial_driver_codes)
    or exists(select 1 from private.territorial_driver_aliases)
    or exists(select 1 from private.territorial_route_drivers)
    or exists(select 1 from private.territorial_driver_day_settings)
    or exists(select 1 from private.territorial_driver_day_audit)
    or exists(select 1 from private.territorial_active_base)
    or exists(select 1 from private.territorial_base_audit)
    or exists(select 1 from private.territorial_driver_alias_audit)
    or exists(select 1 from public.distribution_audit where kind='territorial_suggested')
  then
    raise exception 'Reversão bloqueada: existem dados territoriais. Preserve os registros e prepare uma correção específica.';
  end if;
end $guard$;

drop function public.prepare_distribution(date,jsonb);
alter function private.prepare_distribution_before_territorial(date,jsonb) rename to prepare_distribution;
alter function private.prepare_distribution(date,jsonb) set schema public;
revoke all on function public.prepare_distribution(date,jsonb) from public,anon,authenticated;
grant execute on function public.prepare_distribution(date,jsonb) to authenticated;

drop function public.recalculate_distribution(uuid,integer);
alter function private.recalculate_distribution_before_territorial(uuid,integer) rename to recalculate_distribution;
alter function private.recalculate_distribution(uuid,integer) set schema public;
revoke all on function public.recalculate_distribution(uuid,integer) from public,anon,authenticated;
grant execute on function public.recalculate_distribution(uuid,integer) to authenticated;

drop function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text);
alter function private.review_distribution_item_before_territorial(uuid,integer,uuid,jsonb,boolean,uuid,text) rename to review_distribution_item;
alter function private.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) set schema public;
revoke all on function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) from public,anon,authenticated;
grant execute on function public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text) to authenticated;

drop function public.approve_distribution(uuid,integer);
alter function private.approve_distribution_before_territorial(uuid,integer) rename to approve_distribution;
alter function private.approve_distribution(uuid,integer) set schema public;
revoke all on function public.approve_distribution(uuid,integer) from public,anon,authenticated;
grant execute on function public.approve_distribution(uuid,integer) to authenticated;

drop function private.apply_territorial_batch(uuid);
drop function private.territorial_batch_decisions(uuid);
drop function public.inspect_territorial_cep(text,date);
drop function public.activate_territorial_base(uuid);
drop function public.get_territorial_driver_day(uuid,date);
drop function public.set_territorial_driver_day(uuid,date,integer,boolean,integer,numeric);
drop function public.list_territorial_route_drivers(uuid);
drop function public.refresh_single_driver_territorial_plan(uuid);
drop function public.resolve_territorial_driver_names(text[]);
drop function public.bind_territorial_driver_name(text,uuid,uuid);
drop trigger territorial_driver_code_after_profile on public.profiles;
drop function private.ensure_territorial_driver_code();
drop function private.territorial_name(text);
drop table private.territorial_batch_items;
drop table private.territorial_driver_codes;
drop table private.territorial_driver_aliases;
drop table private.territorial_route_drivers;
drop table private.territorial_driver_day_settings;
drop table private.territorial_driver_day_audit;
drop table private.territorial_active_base;
drop table private.territorial_base_audit;
drop table private.territorial_driver_alias_audit;
drop sequence private.territorial_driver_code_seq;
do $verify$
begin
  if md5(replace(pg_get_functiondef('public.prepare_distribution(date,jsonb)'::regprocedure),chr(13),'')) is distinct from 'bd12f7c3b3e70ea2e114adc27d84b216'
    or not has_function_privilege('authenticated','public.prepare_distribution(date,jsonb)','execute')
    or has_function_privilege('anon','public.prepare_distribution(date,jsonb)','execute')
  then raise exception 'Definição ou permissões inesperadas: prepare_distribution'; end if;
  if md5(replace(pg_get_functiondef('public.recalculate_distribution(uuid,integer)'::regprocedure),chr(13),'')) is distinct from '1b080ec0b218b5c580aba0dc73acdef5'
    or not has_function_privilege('authenticated','public.recalculate_distribution(uuid,integer)','execute')
    or has_function_privilege('anon','public.recalculate_distribution(uuid,integer)','execute')
  then raise exception 'Definição ou permissões inesperadas: recalculate_distribution'; end if;
  if md5(replace(pg_get_functiondef('public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text)'::regprocedure),chr(13),'')) is distinct from '29bc07cf1a36fb8e8ab0fe1a514ac685'
    or not has_function_privilege('authenticated','public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text)','execute')
    or has_function_privilege('anon','public.review_distribution_item(uuid,integer,uuid,jsonb,boolean,uuid,text)','execute')
  then raise exception 'Definição ou permissões inesperadas: review_distribution_item'; end if;
  if md5(replace(pg_get_functiondef('public.approve_distribution(uuid,integer)'::regprocedure),chr(13),'')) is distinct from 'fdbb540217023e988693430951cf3f75'
    or not has_function_privilege('authenticated','public.approve_distribution(uuid,integer)','execute')
    or has_function_privilege('anon','public.approve_distribution(uuid,integer)','execute')
  then raise exception 'Definição ou permissões inesperadas: approve_distribution'; end if;
  if to_regclass('private.territorial_batch_items') is not null then raise exception 'Tabela residual: territorial_batch_items'; end if;
  if to_regclass('private.territorial_driver_codes') is not null then raise exception 'Tabela residual: territorial_driver_codes'; end if;
  if to_regclass('private.territorial_driver_aliases') is not null then raise exception 'Tabela residual: territorial_driver_aliases'; end if;
  if to_regclass('private.territorial_route_drivers') is not null then raise exception 'Tabela residual: territorial_route_drivers'; end if;
  if to_regclass('private.territorial_driver_day_settings') is not null then raise exception 'Tabela residual: territorial_driver_day_settings'; end if;
  if to_regclass('private.territorial_driver_day_audit') is not null then raise exception 'Tabela residual: territorial_driver_day_audit'; end if;
  if to_regclass('private.territorial_active_base') is not null then raise exception 'Tabela residual: territorial_active_base'; end if;
  if to_regclass('private.territorial_base_audit') is not null then raise exception 'Tabela residual: territorial_base_audit'; end if;
  if to_regclass('private.territorial_driver_alias_audit') is not null then raise exception 'Tabela residual: territorial_driver_alias_audit'; end if;
end $verify$;
select true as reversal_verified;
ROLLBACK;
