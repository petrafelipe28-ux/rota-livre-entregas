-- Projeto independente. Aplicar somente em uma instância Supabase nova.
create type public.user_role as enum ('manager','driver');
create type public.delivery_status as enum ('pending','in_progress','delivered','failed','rescheduled');
create table public.profiles (
 id uuid primary key references auth.users(id) on delete cascade,
 name text not null check (length(name) between 1 and 150),
 role public.user_role not null default 'driver', active boolean not null default true,
 created_at timestamptz not null default now()
);
create function public.new_user_profile() returns trigger language plpgsql security definer set search_path=public as $$
begin insert into profiles(id,name) values(new.id,left(coalesce(nullif(new.raw_user_meta_data->>'name',''),split_part(new.email,'@',1),'Motorista'),150)); return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.new_user_profile();
create function public.is_manager() returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and active and role='manager')
$$;
create table public.vehicles (
 id uuid primary key default gen_random_uuid(), plate text not null unique check(length(plate) between 7 and 10),
 name text not null check(length(name) between 1 and 150), created_at timestamptz not null default now()
);
create table public.routes (
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 150),
 region text not null default '', planned_date date not null,
 driver_id uuid not null references profiles(id), vehicle_id uuid references vehicles(id),
 released boolean not null default false, state text not null default 'planned' check(state in ('planned','in_progress','completed')),
 version integer not null default 1, created_at timestamptz not null default now(), started_at timestamptz, completed_at timestamptz
);
create unique index one_active_route_per_driver on routes(driver_id) where state='in_progress';
create index routes_driver_date on routes(driver_id,planned_date);
create function public.can_access_route(target uuid) returns boolean language sql stable security definer set search_path=public as $$
 select is_manager() or exists(select 1 from routes r join profiles p on p.id=auth.uid() where r.id=target and r.driver_id=p.id and p.active and r.released)
$$;
create table public.deliveries (
 id uuid primary key default gen_random_uuid(), route_id uuid not null references routes(id) on delete restrict,
 position integer not null check(position>0), customer text not null check(length(customer) between 1 and 250),
 address text not null check(length(address) between 5 and 500), postal_code text not null default '', city text not null check(length(trim(city)) between 1 and 150), state text not null check(state in ('AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO')),
 order_number text not null default '', invoice_number text not null default '', invoice_series text not null default '', nfe_key text not null default '' check(nfe_key='' or nfe_key ~ '^[0-9]{44}$'),
 volumes integer check(volumes between 0 and 1000000), weight numeric check(weight between 0 and 100000000), phone text not null default '',
 lat double precision check(lat between -90 and 90), lng double precision check(lng between -180 and 180),
 address_verified boolean not null default false, address_note text not null default '',
 status delivery_status not null default 'pending', notes text not null default '', scheduled_date date,
 updated_at timestamptz not null default now(), constraint position_unique unique(route_id,position) deferrable initially deferred,
 check((lat is null)=(lng is null)), check(not address_verified or lat is not null),
 check(order_number<>'' or invoice_number<>'' or nfe_key<>'')
);
create index deliveries_route on deliveries(route_id);
create unique index unique_nfe on deliveries(nfe_key) where nfe_key<>'';
create unique index unique_order on deliveries(order_number) where order_number<>'';
create unique index unique_invoice on deliveries(invoice_number,invoice_series,lower(customer)) where invoice_number<>'';
create table public.events (
 id uuid primary key default gen_random_uuid(), route_id uuid not null references routes(id), delivery_id uuid references deliveries(id),
 actor_id uuid not null references profiles(id), kind text not null, data jsonb not null default '{}', created_at timestamptz not null default now()
);
create index events_route on events(route_id,created_at desc);
-- Futuras evidências têm metadados separados; nenhuma captura/localização automática.
create table public.documents (
 id uuid primary key default gen_random_uuid(), delivery_id uuid not null references deliveries(id), object_path text not null unique,
 kind text not null check(kind in ('invoice','photo','signature','receipt')), created_by uuid not null references profiles(id), created_at timestamptz default now()
);
alter table profiles enable row level security;
alter table vehicles enable row level security;
alter table routes enable row level security;
alter table deliveries enable row level security;
alter table events enable row level security;
alter table documents enable row level security;
create policy profiles_read on profiles for select to authenticated using (id=auth.uid() or is_manager());
create policy vehicles_read on vehicles for select to authenticated using(is_manager() or exists(select 1 from routes where vehicle_id=vehicles.id and can_access_route(id)));
create policy vehicles_insert on vehicles for insert to authenticated with check(is_manager());
create policy vehicles_update on vehicles for update to authenticated using(is_manager()) with check(is_manager());
create policy routes_read on routes for select to authenticated using(can_access_route(id));
create policy deliveries_read on deliveries for select to authenticated using(can_access_route(route_id));
create policy events_read on events for select to authenticated using(can_access_route(route_id));
create policy documents_read on documents for select to authenticated using(exists(select 1 from deliveries d where d.id=delivery_id and can_access_route(d.route_id)));
grant select on profiles,vehicles,routes,deliveries,events,documents to authenticated;
grant insert,update on vehicles to authenticated;
-- Escritas nas rotas/entregas somente pelas funções transacionais abaixo.
revoke insert,update,delete on profiles,routes,deliveries,events,documents from authenticated,anon;

create function public.create_route(p_name text,p_region text,p_date date,p_driver uuid,p_vehicle uuid default null) returns uuid
language plpgsql security definer set search_path=public as $$
declare result uuid;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 if not exists(select 1 from profiles where id=p_driver and role='driver' and active) then raise exception 'Motorista inválido'; end if;
 insert into routes(name,region,planned_date,driver_id,vehicle_id) values(trim(p_name),p_region,p_date,p_driver,p_vehicle) returning id into result;
 insert into events(route_id,actor_id,kind) values(result,auth.uid(),'route_created'); return result;
end $$;

create function public.configure_route(p_route uuid,p_version integer,p_driver uuid,p_vehicle uuid,p_released boolean) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 select * into r from routes where id=p_route for update;
 if r.id is null then raise exception 'Rota inexistente'; end if;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if r.state<>'planned' then raise exception 'Somente rotas planejadas podem ser redistribuídas'; end if;
 if not exists(select 1 from profiles where id=p_driver and role='driver' and active) then raise exception 'Motorista inválido'; end if;
 update routes set driver_id=p_driver,vehicle_id=p_vehicle,released=p_released,version=version+1 where id=p_route;
 insert into events(route_id,actor_id,kind,data) values(p_route,auth.uid(),'route_configured',jsonb_build_object('driver',p_driver,'released',p_released)); return r.version+1;
end $$;

create function public.import_deliveries(p_route uuid,p_version integer,p_rows jsonb) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes; item jsonb; pos integer;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 select * into r from routes where id=p_route for update;
 if r.id is null then raise exception 'Rota inexistente'; end if;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if r.state<>'planned' then raise exception 'Importe antes de iniciar a rota'; end if;
 if p_rows is null or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 1000 then raise exception 'Importação deve ter entre 1 e 1000 entregas'; end if;
 select coalesce(max(position),0) into pos from deliveries where route_id=p_route;
 for item in select * from jsonb_array_elements(p_rows) loop
 pos:=pos+1;
 if coalesce(item->>'city','')='' or coalesce(item->>'address','')='' then raise exception 'Cidade e endereço são obrigatórios'; end if;
 if coalesce(item->>'postal_code','') !~ '^[0-9]{8}$' then raise exception 'CEP inválido'; end if;
 insert into deliveries(route_id,position,customer,address,postal_code,city,state,order_number,invoice_number,invoice_series,nfe_key,volumes,weight,phone,lat,lng,address_verified,address_note,scheduled_date)
 values(p_route,pos,item->>'customer',item->>'address',coalesce(item->>'postal_code',''),item->>'city',upper(item->>'state'),coalesce(item->>'order_number',''),coalesce(item->>'invoice_number',''),coalesce(item->>'invoice_series',''),coalesce(item->>'nfe_key',''),nullif(item->>'volumes','')::integer,nullif(item->>'weight','')::numeric,coalesce(item->>'phone',''),nullif(item->>'lat','')::double precision,nullif(item->>'lng','')::double precision,false,coalesce(item->>'address_note','Endereço importado; conferir antes de validar coordenadas.'),nullif(item->>'scheduled_date','')::date);
 end loop;
 update routes set version=version+1 where id=p_route;
 insert into events(route_id,actor_id,kind,data) values(p_route,auth.uid(),'deliveries_imported',jsonb_build_object('count',jsonb_array_length(p_rows))); return r.version+1;
end $$;

create function public.reorder_deliveries(p_route uuid,p_version integer,p_ids uuid[]) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes; total integer;
begin
 select * into r from routes where id=p_route for update;
 if r.id is null or not can_access_route(p_route) then raise exception 'Rota não autorizada' using errcode='42501'; end if;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if r.state='completed' then raise exception 'Rota já concluída'; end if;
 select count(*) into total from deliveries where route_id=p_route;
 if p_ids is null or cardinality(p_ids)<>total or (select count(distinct x) from unnest(p_ids) x)<>total or exists(select 1 from unnest(p_ids) x where x is null or not exists(select 1 from deliveries where id=x and route_id=p_route)) then raise exception 'A sequência deve conter todas as entregas exatamente uma vez'; end if;
 if exists(select 1 from deliveries d where d.route_id=p_route and d.status='delivered' and p_ids[d.position] is distinct from d.id) then raise exception 'Entregas concluídas não podem mudar de posição'; end if;
 update deliveries d set position=o.pos from unnest(p_ids) with ordinality as o(id,pos) where d.id=o.id and d.route_id=p_route;
 update routes set version=version+1 where id=p_route;
 insert into events(route_id,actor_id,kind,data) values(p_route,auth.uid(),'sequence_changed',jsonb_build_object('sequence',p_ids)); return r.version+1;
end $$;

create function public.start_route(p_route uuid,p_version integer) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes;
begin
 select * into r from routes where id=p_route for update;
 if r.id is null or not can_access_route(p_route) then raise exception 'Rota não autorizada' using errcode='42501'; end if;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if not r.released or r.state<>'planned' or not exists(select 1 from deliveries where route_id=p_route) then raise exception 'A rota precisa estar liberada, planejada e conter entregas'; end if;
 update routes set state='in_progress',started_at=now(),version=version+1 where id=p_route;
 insert into events(route_id,actor_id,kind) values(p_route,auth.uid(),'route_started'); return r.version+1;
end $$;

create function public.set_delivery_status(p_delivery uuid,p_version integer,p_status delivery_status,p_notes text,p_scheduled_date date default null) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes; d deliveries;
begin
 select r0.* into r from routes r0 join deliveries d0 on d0.route_id=r0.id where d0.id=p_delivery for update of r0;
 if r.id is null or not can_access_route(r.id) then raise exception 'Entrega não autorizada' using errcode='42501'; end if;
 select * into d from deliveries where id=p_delivery;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if r.state<>'in_progress' then raise exception 'Inicie a rota antes de atualizar uma entrega'; end if;
 if d.status='delivered' then raise exception 'Entrega concluída é imutável'; end if;
 if p_status in ('failed','rescheduled') and length(trim(coalesce(p_notes,'')))<3 then raise exception 'Descreva a ocorrência'; end if;
 if p_status='rescheduled' and p_scheduled_date is null then raise exception 'Informe a nova data'; end if;
 if length(p_notes)>2000 then raise exception 'Observação muito longa'; end if;
 update deliveries set status=p_status,notes=coalesce(p_notes,''),scheduled_date=coalesce(p_scheduled_date,scheduled_date),updated_at=now() where id=p_delivery;
 update routes set version=version+1,state=case when not exists(select 1 from deliveries where route_id=r.id and status in ('pending','in_progress')) then 'completed' else state end,completed_at=case when not exists(select 1 from deliveries where route_id=r.id and status in ('pending','in_progress')) then now() else null end where id=r.id;
 insert into events(route_id,delivery_id,actor_id,kind,data) values(r.id,p_delivery,auth.uid(),'status_changed',jsonb_build_object('from',d.status,'to',p_status,'notes',p_notes,'scheduled_date',p_scheduled_date)); return r.version+1;
end $$;

create function public.verify_address(p_delivery uuid,p_version integer,p_address text,p_city text,p_state text,p_postal_code text,p_lat double precision,p_lng double precision) returns integer
language plpgsql security definer set search_path=public as $$
declare r routes;
begin
 if not is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
 select r0.* into r from routes r0 join deliveries d on d.route_id=r0.id where d.id=p_delivery for update of r0;
 if r.id is null then raise exception 'Entrega inexistente'; end if;
 if r.version is distinct from p_version then raise exception 'Rota alterada. Recarregue antes de continuar.' using errcode='40001'; end if;
 if r.state='completed' then raise exception 'Rota concluída'; end if;
 if p_lat is null or p_lng is null or trim(p_city)='' or p_postal_code !~ '^[0-9]{8}$' then raise exception 'Informe cidade, CEP e coordenadas válidas'; end if;
 update deliveries set address=p_address,city=p_city,state=upper(p_state),postal_code=p_postal_code,lat=p_lat,lng=p_lng,address_verified=true,address_note='Conferido manualmente pelo gestor',updated_at=now() where id=p_delivery;
 update routes set version=version+1 where id=r.id;
 insert into events(route_id,delivery_id,actor_id,kind) values(r.id,p_delivery,auth.uid(),'address_verified'); return r.version+1;
end $$;
-- Funções não ficam expostas a visitantes anônimos.
revoke execute on all functions in schema public from public,anon;
grant execute on function public.is_manager(),public.can_access_route(uuid),public.create_route(text,text,date,uuid,uuid),public.configure_route(uuid,integer,uuid,uuid,boolean),public.import_deliveries(uuid,integer,jsonb),public.reorder_deliveries(uuid,integer,uuid[]),public.start_route(uuid,integer),public.set_delivery_status(uuid,integer,delivery_status,text,date),public.verify_address(uuid,integer,text,text,text,text,double precision,double precision) to authenticated;
