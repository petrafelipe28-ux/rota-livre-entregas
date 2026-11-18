-- Executar após 001 e 002. As permissões abaixo valem para o projeto Rota Livre.
revoke create on schema public from public, anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges revoke execute on functions from public;

revoke all on public.profiles, public.vehicles, public.routes, public.deliveries,
  public.events, public.documents from public, anon, authenticated;
grant select on public.profiles, public.vehicles, public.routes, public.deliveries,
  public.events, public.documents to authenticated;
grant insert (plate, name), update (plate, name) on public.vehicles to authenticated;
-- A chave privilegiada também é usada pelo script opcional de homologação.
grant select, update on public.profiles to service_role;
grant select, delete on public.routes, public.deliveries, public.events to service_role;
revoke execute on function public.new_user_profile() from authenticated;

alter function public.new_user_profile() set search_path = pg_catalog, public, pg_temp;
alter function public.is_manager() set search_path = pg_catalog, public, pg_temp;
alter function public.create_route(text,text,date,uuid,uuid) set search_path = pg_catalog, public, pg_temp;
alter function public.configure_route(uuid,integer,uuid,uuid,boolean) set search_path = pg_catalog, public, pg_temp;
alter function public.reorder_deliveries(uuid,integer,uuid[]) set search_path = pg_catalog, public, pg_temp;
alter function public.start_route(uuid,integer) set search_path = pg_catalog, public, pg_temp;
alter function public.set_delivery_status(uuid,integer,public.delivery_status,text,date) set search_path = pg_catalog, public, pg_temp;

create or replace function public.can_access_route(target uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_manager() or exists (
    select 1 from public.routes r join public.profiles p on p.id = auth.uid()
    where r.id = target and r.driver_id = p.id and r.released
      and p.active and p.role = 'driver'
  )
$$;

-- A leitura exige vínculo com a entrega. Políticas restritivas protegem o
-- bucket contra permissões genéricas acrescentadas ao Storage posteriormente.
update storage.buckets set public = false where id = 'delivery-documents';
alter policy authorized_document_read on storage.objects using (
  bucket_id = 'delivery-documents' and exists (
    select 1 from public.documents d join public.deliveries x on x.id = d.delivery_id
    where d.object_path = objects.name and public.can_access_route(x.route_id)
  )
);
create policy delivery_documents_read_guard on storage.objects as restrictive for select to authenticated
using (
  bucket_id <> 'delivery-documents' or exists (
    select 1 from public.documents d join public.deliveries x on x.id = d.delivery_id
    where d.object_path = objects.name and public.can_access_route(x.route_id)
  )
);
-- O anônimo não tem acesso às tabelas de vínculo, portanto a política própria
-- usa somente o identificador do bucket.
create policy delivery_documents_anon_guard on storage.objects as restrictive for select to anon
using (bucket_id <> 'delivery-documents');
create policy delivery_documents_no_insert on storage.objects as restrictive for insert to anon, authenticated
with check (bucket_id <> 'delivery-documents');
create policy delivery_documents_no_update on storage.objects as restrictive for update to anon, authenticated
using (bucket_id <> 'delivery-documents') with check (bucket_id <> 'delivery-documents');
create policy delivery_documents_no_delete on storage.objects as restrictive for delete to anon, authenticated
using (bucket_id <> 'delivery-documents');

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table private.driver_admin_limits (
  actor_id uuid primary key references public.profiles(id) on delete cascade,
  window_started timestamptz not null,
  attempts integer not null check (attempts between 1 and 12)
);
alter table private.driver_admin_limits enable row level security;

create function public.reserve_driver_admin_action()
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  action_time timestamptz := clock_timestamp();
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode = '42501';
  end if;
  insert into private.driver_admin_limits as limits(actor_id, window_started, attempts)
    values (actor, action_time, 1)
  on conflict (actor_id) do update
    set attempts = case when limits.window_started <= action_time - interval '1 minute'
      then 1 else limits.attempts + 1 end,
      window_started = case when limits.window_started <= action_time - interval '1 minute'
      then action_time else limits.window_started end
    where limits.window_started <= action_time - interval '1 minute' or limits.attempts < 12;
  return found;
end $$;

create function public.set_driver_active(p_driver uuid, p_active boolean)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if not public.reserve_driver_admin_action() then return 'rate_limited'; end if;
  update public.profiles set active = p_active where id = p_driver and role = 'driver';
  return case when found then 'ok' else 'not_found' end;
end $$;

revoke execute on function public.reserve_driver_admin_action(), public.set_driver_active(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.reserve_driver_admin_action(), public.set_driver_active(uuid, boolean)
  to authenticated;

alter table public.routes add constraint route_region_length check (length(region) <= 200);
alter table public.deliveries add column delivery_reference text not null default '';
alter table public.deliveries add constraint delivery_import_fields check (
  delivery_reference ~ '^[A-Za-z0-9._-]{0,100}$'
  and length(order_number) <= 150 and length(invoice_number) <= 100
  and length(invoice_series) <= 30 and length(phone) <= 50
  and length(address_note) <= 500 and length(notes) <= 2000
  and length(btrim(customer)) >= 1
  and (btrim(order_number) <> '' or btrim(invoice_number) <> '' or nfe_key <> '')
) not valid;

drop index public.unique_nfe;
drop index public.unique_order;
drop index public.unique_invoice;
-- Um ID da operação identifica uma entrega. Para arquivos sem ID, conserva-se
-- a conferência fiscal e de pedido, com pedido limitado ao mesmo cliente.
create unique index unique_delivery_reference on public.deliveries(lower(delivery_reference)) where delivery_reference <> '';
create unique index unique_nfe on public.deliveries(nfe_key) where nfe_key <> '' and delivery_reference = '';
create unique index unique_order on public.deliveries(btrim(order_number), lower(btrim(customer)))
  where btrim(order_number) <> '' and delivery_reference = '';
create unique index unique_invoice on public.deliveries(btrim(invoice_number), btrim(invoice_series), lower(btrim(customer)))
  where btrim(invoice_number) <> '' and delivery_reference = '';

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
      volumes, weight, phone, lat, lng, address_note, scheduled_date
    ) values (
      p_route, pos, btrim(item->>'customer'), btrim(item->>'address'), item->>'postal_code',
      btrim(item->>'city'), upper(item->>'state'), btrim(coalesce(item->>'order_number','')),
      btrim(coalesce(item->>'invoice_number','')), btrim(coalesce(item->>'invoice_series','')),
      coalesce(item->>'nfe_key',''), btrim(coalesce(item->>'delivery_reference','')),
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

create or replace function public.verify_address(
  p_delivery uuid, p_version integer, p_address text, p_city text, p_state text,
  p_postal_code text, p_lat double precision, p_lng double precision
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  r public.routes;
begin
  if not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode = '42501'; end if;
  select r0.* into r from public.routes r0 join public.deliveries d on d.route_id = r0.id
    where d.id = p_delivery for update of r0;
  if r.id is null then raise exception 'Entrega inexistente'; end if;
  if r.version is distinct from p_version then
    raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode = '40001';
  end if;
  if r.state = 'completed' or exists (
    select 1 from public.deliveries where id = p_delivery and status = 'delivered'
  ) then raise exception 'Entrega concluída é imutável'; end if;
  if p_lat is null or p_lng is null or coalesce(btrim(p_city),'') = ''
      or coalesce(p_postal_code,'') !~ '^[0-9]{8}$'
  then raise exception 'Informe cidade, CEP e coordenadas válidas'; end if;
  update public.deliveries set address = btrim(p_address), city = btrim(p_city),
    state = upper(p_state), postal_code = p_postal_code, lat = p_lat, lng = p_lng,
    address_verified = true, address_note = 'Conferido manualmente pelo gestor', updated_at = now()
    where id = p_delivery;
  update public.routes set version = version + 1 where id = r.id;
  insert into public.events(route_id, delivery_id, actor_id, kind)
    values (r.id, p_delivery, auth.uid(), 'address_verified');
  return r.version + 1;
end $$;
