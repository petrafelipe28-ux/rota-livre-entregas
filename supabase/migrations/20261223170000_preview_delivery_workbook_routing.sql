-- Conferência somente leitura: pedidos B.D x CEP/rota da base territorial.
-- Nunca ativa bases nem cria entregas ou altera dados financeiros.
create or replace function public.preview_delivery_workbook_routing(p_workbook uuid)
returns jsonb language plpgsql security definer set search_path = '' as $func$
declare
  result jsonb;
  plan uuid;
  active_plan uuid;
begin
  if auth.uid() is null or not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode='42501';
  end if;
  if not exists(select 1 from public.delivery_workbook_imports where id=p_workbook and removed_at is null) then
    raise exception 'Planilha não encontrada';
  end if;
  select id into plan from private.cep_driver_plans order by created_at desc limit 1;
  select plan_id into active_plan from private.territorial_active_base where singleton=true;

  with orders as (
    select (item.value->>'line')::integer as line,
      regexp_replace(coalesce(item.value->>'cep',''),'[^0-9]','','g') as cep,
      coalesce(nullif(ltrim(trim(item.value->>'rota'),'0'),''),'0') as route
    from public.delivery_workbook_imports w
    cross join lateral jsonb_array_elements(w.rows) item
    where w.id=p_workbook and w.removed_at is null
  ), matched as (
    select o.*,
      (select count(*) from private.cep_driver_plan_rows c where c.plan_id=plan and c.cep=o.cep) as cep_count,
      (select count(*) from private.cep_driver_plan_rows c where c.plan_id=plan and c.cep=o.cep and c.route_metadata->'routes' ? o.route) as route_count,
      (select count(distinct c.driver_id) from private.cep_driver_plan_rows c where c.plan_id=plan and c.cep=o.cep and c.route_metadata->'routes' ? o.route and c.driver_id is not null) as driver_count,
      (select c.driver_id from private.cep_driver_plan_rows c where c.plan_id=plan and c.cep=o.cep and c.route_metadata->'routes' ? o.route and c.driver_id is not null limit 1) as driver_id,
      (select coalesce((c.route_metadata->>'risk')::boolean,false) from private.cep_driver_plan_rows c where c.plan_id=plan and c.cep=o.cep limit 1) as risk
    from orders o
  ), evaluated as (
    select m.*,
      p.name as driver_name,
      case
        when plan is null then 'no_territorial_base'
        when m.cep_count=0 then 'cep_not_found'
        when m.route_count=0 then 'route_mismatch'
        when m.risk then 'risk'
        when m.driver_count=0 then 'driver_pending'
        when m.driver_count>1 then 'driver_ambiguous'
        when p.id is null or p.role::text<>'driver' or not p.active then 'driver_inactive'
        else 'matched'
      end as status
    from matched m
    left join public.profiles p on p.id=m.driver_id
  )
  select jsonb_build_object(
    'territorial_active',plan is not null and active_plan=plan,
    'plan_id',plan,
    'total',count(*),
    'matched',count(*) filter(where status='matched'),
    'pending',count(*) filter(where status<>'matched'),
    'items',coalesce(jsonb_agg(jsonb_build_object(
      'line',line,'status',status,'driver_id',case when status='matched' then driver_id else null end,
      'driver_name',case when status='matched' then driver_name else null end
    ) order by line),'[]'::jsonb)
  ) into result from evaluated;
  return result;
end
$func$;
revoke all on function public.preview_delivery_workbook_routing(uuid) from public,anon,authenticated;
grant execute on function public.preview_delivery_workbook_routing(uuid) to authenticated;
