-- Rascunho para ensaio isolado e revisão. Não instalar em produção isoladamente.
begin;
create sequence private.territorial_driver_code_seq as bigint;
create table private.territorial_driver_codes (
  profile_id uuid primary key references public.profiles(id),
  code_number bigint not null unique default nextval('private.territorial_driver_code_seq'),
  created_at timestamptz not null default now()
);
create table private.territorial_driver_aliases (
  normalized_name text primary key,
  original_name text not null,
  profile_id uuid not null references public.profiles(id),
  updated_by uuid not null references public.profiles(id),
  updated_at timestamptz not null default now(),
  check (length(normalized_name) between 1 and 150)
);
create index territorial_driver_aliases_profile on private.territorial_driver_aliases(profile_id);
create table private.territorial_driver_alias_audit (
  id bigint generated always as identity primary key,
  normalized_name text not null,
  previous_profile_id uuid references public.profiles(id),
  new_profile_id uuid not null references public.profiles(id),
  actor uuid not null references public.profiles(id),
  changed_at timestamptz not null default now()
);
alter table private.territorial_driver_codes enable row level security;
alter table private.territorial_driver_aliases enable row level security;
alter table private.territorial_driver_alias_audit enable row level security;
revoke all on private.territorial_driver_codes,private.territorial_driver_aliases,private.territorial_driver_alias_audit from public,anon,authenticated;
revoke all on sequence private.territorial_driver_code_seq from public,anon,authenticated;

create function private.territorial_name(p_name text) returns text
language sql immutable strict set search_path='' as $$
  select btrim(regexp_replace(translate(lower(p_name),
    'áàâãäéèêëíìîïóòôõöúùûüçñ',
    'aaaaaeeeeiiiiooooouuuucn'), '[[:space:]]+', ' ', 'g'))
$$;
revoke all on function private.territorial_name(text) from public,anon,authenticated;

-- Generates an identifier for an existing profile; it never creates a person or an Auth account.
create function private.ensure_territorial_driver_code() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.role::text='driver' then
    insert into private.territorial_driver_codes(profile_id) values(new.id) on conflict(profile_id) do nothing;
  end if;
  return new;
end $$;
revoke all on function private.ensure_territorial_driver_code() from public,anon,authenticated;
create trigger territorial_driver_code_after_profile
after insert or update of role on public.profiles
for each row execute function private.ensure_territorial_driver_code();
insert into private.territorial_driver_codes(profile_id)
select id from public.profiles where role::text='driver' order by created_at,id
on conflict(profile_id) do nothing;

-- Explicit manager mapping, with compare-and-swap to avoid silent reassignment.
create function public.bind_territorial_driver_name(p_name text,p_profile uuid,p_expected uuid default null)
returns void language plpgsql security definer set search_path='' as $$
declare normalized text; old_profile uuid;
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  normalized:=private.territorial_name(p_name);
  if normalized is null or length(normalized) not between 1 and 150 or length(p_name)>150 then raise exception 'Nome inválido'; end if;
  perform pg_advisory_xact_lock(hashtextextended('territorial-alias:'||normalized,0));
  perform 1 from public.profiles where id=p_profile and role::text='driver' and active for share;
  if not found then raise exception 'Motorista não cadastrado ou inativo'; end if;
  select profile_id into old_profile from private.territorial_driver_aliases where normalized_name=normalized;
  if old_profile is distinct from p_expected then raise exception 'Vínculo alterado; atualize antes de salvar' using errcode='40001'; end if;
  insert into private.territorial_driver_aliases(normalized_name,original_name,profile_id,updated_by)
    values(normalized,btrim(p_name),p_profile,auth.uid())
  on conflict(normalized_name) do update set original_name=excluded.original_name,profile_id=excluded.profile_id,updated_by=excluded.updated_by,updated_at=now();
  insert into private.territorial_driver_alias_audit(normalized_name,previous_profile_id,new_profile_id,actor)
    values(normalized,old_profile,p_profile,auth.uid());
end $$;
revoke all on function public.bind_territorial_driver_name(text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.bind_territorial_driver_name(text,uuid,uuid) to authenticated;

create function public.resolve_territorial_driver_names(p_names text[])
returns table(input_name text,profile_id uuid,driver_code text,status text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_manager() then raise exception 'Acesso exclusivo do gestor' using errcode='42501'; end if;
  if p_names is null or cardinality(p_names)>1000 or exists(select 1 from unnest(p_names) n where n is null or length(n)>150 or private.territorial_name(n)='') then
    raise exception 'Lista de nomes inválida';
  end if;
  return query
  select n.name,
    case when a.profile_id is not null and ap.active and ap.role::text='driver' then a.profile_id when a.profile_id is null and m.matches=1 then m.id else null end,
    case when a.profile_id is not null and ap.active and ap.role::text='driver' then 'MOT-'||lpad(ac.code_number::text,greatest(3,length(ac.code_number::text)),'0')
      when a.profile_id is null and m.matches=1 then 'MOT-'||lpad(m.code_number::text,greatest(3,length(m.code_number::text)),'0') else null end,
    case when a.profile_id is not null and not coalesce(ap.active and ap.role::text='driver',false) then 'inactive'
      when a.profile_id is not null then 'linked' when m.matches=1 then 'matched' when m.matches>1 then 'ambiguous' else 'missing' end
  from unnest(p_names) with ordinality n(name,ord)
  left join private.territorial_driver_aliases a on a.normalized_name=private.territorial_name(n.name)
  left join public.profiles ap on ap.id=a.profile_id
  left join private.territorial_driver_codes ac on ac.profile_id=a.profile_id
  left join lateral (
    select count(*)::integer matches, (array_agg(p.id order by p.id))[1] id, (array_agg(c.code_number order by p.id))[1] code_number
    from public.profiles p join private.territorial_driver_codes c on c.profile_id=p.id
    where p.active and p.role::text='driver' and private.territorial_name(p.name)=private.territorial_name(n.name)
  ) m on true order by n.ord;
end $$;
revoke all on function public.resolve_territorial_driver_names(text[]) from public,anon,authenticated;
grant execute on function public.resolve_territorial_driver_names(text[]) to authenticated;
commit;
