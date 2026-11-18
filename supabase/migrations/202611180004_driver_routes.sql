-- Executar depois da migration 003. Registros antigos conservam campos nulos.
alter table public.deliveries
  add column district text check (length(district) <= 150),
  add column invoice_amount numeric check (
    invoice_amount between 0 and 9999999999999.99
    and invoice_amount = trunc(invoice_amount, 2)
  ),
  add column order_amount numeric check (
    order_amount between 0 and 9999999999999.99
    and order_amount = trunc(order_amount, 2)
  );

create or replace function public.import_deliveries(p_route uuid, p_version integer, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r public.routes;
  item jsonb;
  pos integer;
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode = '42501';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Importação deve ter entre 1 e 1000 entregas';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 1000
      or octet_length(p_rows::text) > 2 * 1024 * 1024 then
    raise exception 'O lote excede o limite de entregas ou dados';
  end if;
  select * into r from public.routes where id = p_route for update;
  if r.id is null then raise exception 'Rota inexistente'; end if;
  if r.version is distinct from p_version then
    raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  if r.state <> 'planned' then raise exception 'Importe antes de iniciar a rota'; end if;
  select coalesce(max(position), 0) into pos from public.deliveries where route_id = p_route;
  for item in select * from jsonb_array_elements(p_rows) loop
    pos := pos + 1;
    if jsonb_typeof(item) <> 'object' then raise exception 'Linha de importação inválida'; end if;
    if coalesce(item->>'postal_code', '') !~ '^[0-9]{8}$' then raise exception 'CEP inválido'; end if;
    insert into public.deliveries(
      route_id, position, customer, address, postal_code, city, state,
      order_number, invoice_number, invoice_series, nfe_key, delivery_reference,
      district, invoice_amount, order_amount,
      volumes, weight, phone, lat, lng, address_note, scheduled_date
    ) values (
      p_route, pos, btrim(item->>'customer'), btrim(item->>'address'), item->>'postal_code',
      btrim(item->>'city'), upper(item->>'state'), btrim(coalesce(item->>'order_number','')),
      btrim(coalesce(item->>'invoice_number','')), btrim(coalesce(item->>'invoice_series','')),
      coalesce(item->>'nfe_key',''), btrim(coalesce(item->>'delivery_reference','')),
      nullif(btrim(item->>'district'), ''), nullif(item->>'invoice_amount', '')::numeric,
      nullif(item->>'order_amount', '')::numeric,
      nullif(item->>'volumes','')::integer, nullif(item->>'weight','')::numeric,
      coalesce(item->>'phone',''), nullif(item->>'lat','')::double precision,
      nullif(item->>'lng','')::double precision,
      coalesce(item->>'address_note','Endereço importado; conferir antes de validar coordenadas.'),
      nullif(item->>'scheduled_date','')::date
    );
  end loop;
  update public.routes set version = version + 1 where id = p_route;
  insert into public.events(route_id, actor_id, kind, data)
    values (p_route, auth.uid(), 'deliveries_imported', jsonb_build_object('count', jsonb_array_length(p_rows)));
  return r.version + 1;
end $$;

-- Preserva a assinatura original usada por clientes anteriores.
create function public.verify_address(
  p_delivery uuid, p_version integer, p_address text, p_city text, p_state text,
  p_postal_code text, p_lat double precision, p_lng double precision, p_district text
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  new_version integer;
begin
  new_version := public.verify_address(
    p_delivery, p_version, p_address, p_city, p_state, p_postal_code, p_lat, p_lng
  );
  update public.deliveries set district = nullif(btrim(p_district), '') where id = p_delivery;
  return new_version;
end $$;

create function public.move_planned_delivery(
  p_delivery uuid, p_source uuid, p_source_version integer,
  p_target uuid, p_target_version integer
) returns void language plpgsql security definer set search_path = '' as $$
declare
  source public.routes;
  target public.routes;
  stop public.deliveries;
  target_position integer;
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode = '42501';
  end if;
  if p_source is not distinct from p_target then raise exception 'Escolha outra rota'; end if;
  -- Toda alteração de sequência ou status também trava a linha da rota.
  perform id from public.routes where id in (p_source, p_target) order by id for update;
  select * into source from public.routes where id = p_source;
  select * into target from public.routes where id = p_target;
  if source.id is null or target.id is null then raise exception 'Rota inexistente'; end if;
  if source.version is distinct from p_source_version or target.version is distinct from p_target_version then
    raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  if source.state <> 'planned' or target.state <> 'planned'
     or source.driver_id <> target.driver_id or source.planned_date <> target.planned_date then
    raise exception 'Escolha rotas planejadas do mesmo motorista e da mesma data';
  end if;
  select * into stop from public.deliveries where id = p_delivery and route_id = source.id;
  if stop.id is null or stop.status <> 'pending' then raise exception 'Escolha uma entrega pendente da rota'; end if;
  select coalesce(max(position), 0) + 1 into target_position from public.deliveries where route_id = target.id;

  update public.deliveries set route_id = target.id, position = target_position, updated_at = now() where id = stop.id;
  update public.deliveries set position = position - 1 where route_id = source.id and position > stop.position;
  update public.routes set version = version + 1 where id in (source.id, target.id);
  insert into public.events(route_id, delivery_id, actor_id, kind) values
    (source.id, stop.id, auth.uid(), 'delivery_moved_out'),
    (target.id, stop.id, auth.uid(), 'delivery_moved_in');
end $$;

revoke execute on function public.verify_address(uuid,integer,text,text,text,text,double precision,double precision,text),
  public.move_planned_delivery(uuid,uuid,integer,uuid,integer) from public, anon, authenticated;
grant execute on function public.verify_address(uuid,integer,text,text,text,text,double precision,double precision,text),
  public.move_planned_delivery(uuid,uuid,integer,uuid,integer) to authenticated;
