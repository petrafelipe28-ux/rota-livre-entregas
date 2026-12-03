-- Reversão SOMENTE antes de haver dados: não remove rotas, entregas ou histórico.
-- Após uso, restaure backup comprovado ou crie uma migração de recuperação específica.
begin;
set local lock_timeout='5s';
do $$
begin
  perform pg_advisory_xact_lock(20261118,5);
  if exists(select 1 from private.next_day_route_reservations)
    or exists(select 1 from private.route_operational_units)
    or exists(select 1 from private.operational_units) then
    raise exception 'Reversão bloqueada: existem unidades, vínculos ou rotas reservadas; prepare recuperação específica';
  end if;
end $$;
drop trigger guard_next_day_reserved_scope on public.routes;
drop function private.guard_next_day_reserved_scope();
drop function public.get_next_day_route_units(uuid[]);
drop function public.list_operational_units();
drop function public.assign_next_day_unit(uuid,text,uuid[],jsonb);
drop function public.create_next_day_selected_routes(uuid,date,uuid,uuid[],jsonb);
create or replace function public.create_route(p_name text,p_region text,p_date date,p_driver uuid,p_vehicle uuid default null)
returns uuid language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare result uuid;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 if not exists(select 1 from profiles where id=p_driver and role='driver' and active) then raise exception 'Motorista inválido'; end if;
 insert into routes(name,region,planned_date,driver_id,vehicle_id) values(trim(p_name),p_region,p_date,p_driver,p_vehicle) returning id into result;
 insert into events(route_id,actor_id,kind) values(result,auth.uid(),'route_created'); return result;
end $$;
drop table private.next_day_route_reservations;
drop table private.route_operational_units;
drop table private.operational_units;
commit;
