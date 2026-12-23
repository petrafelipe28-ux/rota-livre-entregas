-- Planilhas B.D como rascunhos: não cria entregas, rotas ou notas fiscais.
-- A exclusão elimina as linhas do rascunho, preservando um registro de auditoria.
create table public.delivery_workbook_imports (
  id uuid primary key default gen_random_uuid(),
  filename text not null check (char_length(filename) between 1 and 180),
  rows jsonb not null check (jsonb_typeof(rows) = 'array'),
  row_count integer not null check (row_count between 1 and 1000),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid
);

create index delivery_workbook_imports_current_idx
  on public.delivery_workbook_imports(created_at desc)
  where removed_at is null;

alter table public.delivery_workbook_imports enable row level security;
revoke all on public.delivery_workbook_imports from public, anon, authenticated;
grant select on public.delivery_workbook_imports to authenticated;
create policy delivery_workbook_imports_manager_select
  on public.delivery_workbook_imports for select to authenticated
  using (public.is_manager());

create table private.delivery_workbook_audit (
  id bigint generated always as identity primary key,
  workbook_id uuid not null references public.delivery_workbook_imports(id),
  actor_id uuid not null,
  action text not null check (action in ('created','removed')),
  filename text not null,
  row_count integer not null,
  contents_sha256 text not null,
  created_at timestamptz not null default now()
);
alter table private.delivery_workbook_audit enable row level security;
revoke all on private.delivery_workbook_audit from public, anon, authenticated;

create function public.save_delivery_workbook(p_filename text, p_rows jsonb)
returns uuid language plpgsql security definer set search_path = '' as $func$
declare
  new_id uuid;
  current_item jsonb;
  number_of_rows integer;
  hash text;
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode='42501';
  end if;
  if p_filename is null or char_length(p_filename) not between 1 and 180
    or p_filename !~* '\.(xlsx|csv)$' then
    raise exception 'Nome ou formato de arquivo inválido';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Envie um conjunto válido de pedidos';
  end if;
  number_of_rows := jsonb_array_length(p_rows);
  if number_of_rows not between 1 and 1000
    or octet_length(p_rows::text) > 5*1024*1024 then
    raise exception 'Limite de 1.000 pedidos e 5 MiB de dados por planilha';
  end if;
  for current_item in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(current_item) is distinct from 'object'
      or jsonb_typeof(current_item->'line') is distinct from 'number'
      or (current_item ? 'valor' and jsonb_typeof(current_item->'valor') not in ('number','null'))
      or (current_item ? 'issues' and jsonb_typeof(current_item->'issues') is distinct from 'array')
      or char_length(coalesce(current_item->>'pedido','')) > 120
      or char_length(coalesce(current_item->>'nome','')) > 300
      or char_length(coalesce(current_item->>'cep','')) > 20
      or char_length(coalesce(current_item->>'endereco_original','')) > 1500
      or char_length(coalesce(current_item->>'rota','')) > 100
      or char_length(coalesce(current_item->>'data_captacao','')) > 40 then
      raise exception 'Linha de planilha inválida';
    end if;
  end loop;
  hash := encode(sha256(convert_to(p_rows::text,'UTF8')), 'hex');
  insert into public.delivery_workbook_imports
    (filename, rows, row_count, created_by)
  values (p_filename,p_rows,number_of_rows,auth.uid())
  returning id into new_id;
  insert into private.delivery_workbook_audit
    (workbook_id,actor_id,action,filename,row_count,contents_sha256)
  values (new_id,auth.uid(),'created',p_filename,number_of_rows,hash);
  return new_id;
end
$func$;

create function public.remove_delivery_workbook(p_id uuid, p_filename text)
returns boolean language plpgsql security definer set search_path = '' as $func$
declare
  existing public.delivery_workbook_imports%rowtype;
begin
  if not public.is_manager() then
    raise exception 'Acesso exclusivo do gestor' using errcode='42501';
  end if;
  select * into existing from public.delivery_workbook_imports
    where id=p_id for update;
  if existing.id is null or existing.removed_at is not null then
    raise exception 'Planilha não encontrada ou já removida';
  end if;
  if existing.filename is distinct from p_filename then
    raise exception 'Planilha alterada. Atualize antes de remover' using errcode='40001';
  end if;
  update public.delivery_workbook_imports
    set rows='[]'::jsonb, removed_at=now(), removed_by=auth.uid()
    where id=existing.id;
  insert into private.delivery_workbook_audit
    (workbook_id,actor_id,action,filename,row_count,contents_sha256)
  values (existing.id,auth.uid(),'removed',existing.filename,existing.row_count,
    encode(sha256(convert_to(existing.rows::text,'UTF8')), 'hex'));
  return true;
end
$func$;

revoke all on function public.save_delivery_workbook(text,jsonb) from public, anon, authenticated;
revoke all on function public.remove_delivery_workbook(uuid,text) from public, anon, authenticated;
grant execute on function public.save_delivery_workbook(text,jsonb) to authenticated;
grant execute on function public.remove_delivery_workbook(uuid,text) to authenticated;
