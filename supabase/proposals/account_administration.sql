-- Instalação incremental da administração de contas. Não modifica contas existentes.
begin;
create table private.account_admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid not null,
  target_id uuid not null,
  action text not null check(action in ('create','edit')),
  changed_fields text[] not null,
  happened_at timestamptz not null default now()
);
alter table private.account_admin_audit enable row level security;
revoke all on private.account_admin_audit from public,anon,authenticated;

-- Exige gestor ativo, sessão existente e autenticação por senha (não só recuperação).
create function public.account_admin_allowed() returns boolean
language sql stable security definer set search_path='' as $$
  select public.is_manager()
    and exists(select 1 from auth.sessions s where s.user_id=auth.uid()
      and s.id::text=auth.jwt()->>'session_id'
      and (s.not_after is null or s.not_after>now()))
    and exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='password')
    and not exists(select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt()->'amr')='array' then auth.jwt()->'amr' else '[]'::jsonb end) m where m->>'method'='recovery');
$$;
revoke all on function public.account_admin_allowed() from public,anon,authenticated;
grant execute on function public.account_admin_allowed() to authenticated;

-- Apenas app_metadata, que não pode ser alterado pelo usuário comum, autoriza
-- a criação administrativa. O cadastro antigo permanece motorista por padrão.
create or replace function public.new_user_profile() returns trigger
language plpgsql security definer set search_path='pg_catalog','public','pg_temp' as $$
declare marker jsonb:=new.raw_app_meta_data->'rotas_admin_action'; actor uuid; account_role public.profiles.role%type;
begin
  if marker is null then
    insert into public.profiles(id,name) values(new.id,left(coalesce(nullif(new.raw_user_meta_data->>'name',''),split_part(new.email,'@',1),'Motorista'),150));
    return new;
  end if;
  if marker->>'action' is distinct from 'create' or marker->>'role' not in ('driver','manager') or marker->>'role' is null
    or marker->>'nonce' is null or marker->>'name' is null or length(trim(marker->>'name')) not between 2 and 150 then
    raise exception 'Cadastro administrativo inválido' using errcode='42501';
  end if;
  actor:=(marker->>'actor')::uuid;
  perform 1 from public.profiles where id=actor and active and role='manager' for share;
  if not found then raise exception 'Gestor inativo ou inválido' using errcode='42501'; end if;
  account_role:=marker->>'role';
  insert into public.profiles(id,name,role,active) values(new.id,trim(marker->>'name'),account_role,true);
  insert into private.account_admin_audit(actor_id,target_id,action,changed_fields) values(actor,new.id,'create',array['name','email','password','role']);
  return new;
end $$;

-- A atualização de nome acompanha a atualização Auth na mesma transação.
-- Não altera UUID, papel, códigos territoriais nem outros vínculos existentes.
create function private.apply_account_admin_edit() returns trigger
language plpgsql security definer set search_path='' as $$
declare marker jsonb:=new.raw_app_meta_data->'rotas_admin_action'; actor uuid; fields text[]:=array[]::text[];
begin
  if marker is null or marker is not distinct from old.raw_app_meta_data->'rotas_admin_action' then return new; end if;
  if marker->>'action' is distinct from 'edit' or marker->>'nonce' is null then raise exception 'Edição administrativa inválida' using errcode='42501'; end if;
  actor:=(marker->>'actor')::uuid;
  perform 1 from public.profiles where id=actor and active and role='manager' for share;
  if not found then raise exception 'Gestor inativo ou inválido' using errcode='42501'; end if;
  if not exists(select 1 from public.profiles where id=new.id and role in ('driver','manager')) then raise exception 'Conta fora da operação' using errcode='42501'; end if;
  if marker ? 'name' then
    if marker->>'name' is null or length(trim(marker->>'name')) not between 2 and 150 then raise exception 'Nome inválido'; end if;
    update public.profiles set name=trim(marker->>'name') where id=new.id;
    fields:=array_append(fields,'name');
  end if;
  if new.email is distinct from old.email then fields:=array_append(fields,'email'); end if;
  if new.encrypted_password is distinct from old.encrypted_password then fields:=array_append(fields,'password'); end if;
  insert into private.account_admin_audit(actor_id,target_id,action,changed_fields) values(actor,new.id,'edit',fields);
  return new;
end $$;
revoke all on function private.apply_account_admin_edit() from public,anon,authenticated;
create trigger rotas_account_admin_edit after update of raw_app_meta_data on auth.users
for each row execute function private.apply_account_admin_edit();
commit;
