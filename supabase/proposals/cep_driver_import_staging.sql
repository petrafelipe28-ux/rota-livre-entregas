-- Standalone migration. Stores only provisional CEP + registered-driver assignments.
-- Does not read/write routes, deliveries, NF-e, departure financial limits or 012/013.
-- Designed for the existing project; do not replay historical migrations.
BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL
     OR to_regprocedure('public.is_manager()') IS NULL THEN
    RAISE EXCEPTION 'Perfil de gestor não encontrado; confirme o projeto Supabase correto';
  END IF;
  IF to_regclass('public.cep_driver_import_batches') IS NOT NULL
     OR to_regclass('public.cep_driver_import_rows') IS NOT NULL THEN
    RAISE EXCEPTION 'A estrutura CEP + motorista já existe; não a instale novamente';
  END IF;
END $preflight$;

CREATE TABLE public.cep_driver_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 1000),
  created_by uuid NOT NULL DEFAULT auth.uid()
    REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.cep_driver_import_rows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  batch_id uuid NOT NULL
    REFERENCES public.cep_driver_import_batches(id) ON DELETE CASCADE,
  line_number integer NOT NULL CHECK (line_number BETWEEN 1 AND 1000),
  cep text NOT NULL CHECK (cep ~ '^[0-9]{8}$'),
  driver_id uuid NOT NULL REFERENCES public.profiles(id),
  driver_name text NOT NULL CHECK (length(driver_name) BETWEEN 1 AND 150),
  UNIQUE (batch_id, line_number)
);
CREATE INDEX cep_driver_import_rows_driver_idx
  ON public.cep_driver_import_rows(driver_id,batch_id);

ALTER TABLE public.cep_driver_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cep_driver_import_rows ENABLE ROW LEVEL SECURITY;

-- Existing public-schema default privileges may grant full access on creation.
REVOKE ALL ON TABLE public.cep_driver_import_batches,
  public.cep_driver_import_rows FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT ON TABLE public.cep_driver_import_batches,
  public.cep_driver_import_rows TO authenticated;

CREATE POLICY cep_driver_batches_manager_read
ON public.cep_driver_import_batches FOR SELECT TO authenticated
USING (public.is_manager());

CREATE POLICY cep_driver_batches_manager_insert
ON public.cep_driver_import_batches FOR INSERT TO authenticated
WITH CHECK (public.is_manager() AND created_by = (SELECT auth.uid()));

CREATE POLICY cep_driver_rows_manager_read
ON public.cep_driver_import_rows FOR SELECT TO authenticated
USING (public.is_manager());

CREATE POLICY cep_driver_rows_manager_insert
ON public.cep_driver_import_rows FOR INSERT TO authenticated
WITH CHECK (
  public.is_manager()
  AND EXISTS (
    SELECT 1 FROM public.cep_driver_import_batches b
    WHERE b.id = batch_id AND b.created_by = (SELECT auth.uid())
  )
  AND EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = driver_id AND p.role = 'driver' AND p.active
  )
);

-- A single RPC call is atomic. SECURITY INVOKER retains both table RLS
-- and the caller's privileges. No service-role key is used in the browser.
CREATE FUNCTION public.save_cep_driver_import(
  p_filename text,
  p_rows jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $body$
DECLARE
  batch_id uuid;
  item jsonb;
  n integer := 0;
  normalized_cep text;
  selected_driver uuid;
  registered_name text;
BEGIN
  IF NOT public.is_manager() OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Acesso exclusivo do gestor'
      USING ERRCODE = '42501';
  END IF;
  IF p_filename IS NULL OR length(btrim(p_filename)) NOT BETWEEN 1 AND 255 THEN
    RAISE EXCEPTION 'Informe o nome do arquivo';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array'
     OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Planilha inválida: selecione entre 1 e 1000 linhas';
  END IF;

  INSERT INTO public.cep_driver_import_batches(filename,row_count,created_by)
    VALUES (btrim(p_filename),jsonb_array_length(p_rows),auth.uid())
    RETURNING id INTO batch_id;

  FOR item IN SELECT value FROM jsonb_array_elements(p_rows) AS entries(value)
  LOOP
    n := n + 1;
    normalized_cep := item->>'cep';
    IF normalized_cep IS NULL OR normalized_cep !~ '^[0-9]{8}$' THEN
      RAISE EXCEPTION 'CEP inválido na linha %',n+1;
    END IF;
    IF item->>'driver_id' IS NULL THEN
      RAISE EXCEPTION 'Motorista ausente na linha %',n+1;
    END IF;
    selected_driver := (item->>'driver_id')::uuid;
    SELECT p.name INTO registered_name FROM public.profiles p
    WHERE p.id=selected_driver AND p.role='driver' AND p.active;
    IF registered_name IS NULL THEN
      RAISE EXCEPTION 'Motorista não cadastrado ou inativo na linha %',n+1;
    END IF;
    INSERT INTO public.cep_driver_import_rows(
      batch_id,line_number,cep,driver_id,driver_name
    ) VALUES (batch_id,n,normalized_cep,selected_driver,registered_name);
  END LOOP;
  RETURN batch_id;
END $body$;

REVOKE ALL ON FUNCTION public.save_cep_driver_import(text,jsonb)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.save_cep_driver_import(text,jsonb)
  TO authenticated;

COMMIT;
