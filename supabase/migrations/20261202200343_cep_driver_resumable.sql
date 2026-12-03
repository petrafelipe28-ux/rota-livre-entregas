-- Candidate for isolated testing. Do not apply to a shared database until reviewed.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('public.is_manager()') IS NULL
    OR to_regprocedure('private.distribution_decision(jsonb,date,uuid)') IS NULL
    OR to_regprocedure('public.approve_distribution(uuid,integer)') IS NULL
    OR to_regprocedure('private.distribution_decision_before_cep_driver(jsonb,date,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Catálogo incompatível com a integração de CEP';
  END IF;
  IF position('pg_advisory_xact_lock(20261118,5)' IN
      pg_get_functiondef('public.approve_distribution(uuid,integer)'::regprocedure))=0 THEN
    RAISE EXCEPTION 'A aprovação não possui a trava financeira esperada';
  END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS private;
CREATE TABLE private.cep_driver_plans (
  id uuid PRIMARY KEY,
  filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  source_hash text NOT NULL CHECK (source_hash ~ '^[0-9a-f]{64}$'),
  sheet text NOT NULL CHECK (length(sheet) <= 255),
  total integer NOT NULL CHECK (total BETWEEN 1 AND 50000),
  actor uuid NOT NULL REFERENCES public.profiles(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.cep_driver_chunks (
  plan_id uuid NOT NULL REFERENCES private.cep_driver_plans(id),
  chunk integer NOT NULL CHECK (chunk BETWEEN 0 AND 49),
  payload jsonb NOT NULL,
  PRIMARY KEY(plan_id,chunk)
);
CREATE TABLE private.cep_driver_plan_rows (
  plan_id uuid NOT NULL REFERENCES private.cep_driver_plans(id),
  line_number integer NOT NULL CHECK (line_number BETWEEN 1 AND 50000),
  cep text NOT NULL CHECK (cep ~ '^[0-9]{8}$' AND cep <> '00000000'),
  driver_id uuid NOT NULL REFERENCES public.profiles(id),
  PRIMARY KEY(plan_id,line_number),
  UNIQUE(plan_id,cep)
);
CREATE TABLE private.cep_driver_plan_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES private.cep_driver_plans(id),
  line_number integer NOT NULL,
  old_cep text NOT NULL, new_cep text NOT NULL,
  old_driver uuid NOT NULL REFERENCES public.profiles(id), new_driver uuid NOT NULL REFERENCES public.profiles(id),
  actor uuid NOT NULL REFERENCES public.profiles(id), changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.cep_driver_active_plan (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  plan_id uuid NOT NULL REFERENCES private.cep_driver_plans(id),
  actor uuid NOT NULL REFERENCES public.profiles(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE private.cep_driver_activation_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES private.cep_driver_plans(id),
  actor uuid NOT NULL REFERENCES public.profiles(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.cep_driver_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cep_driver_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cep_driver_plan_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cep_driver_plan_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cep_driver_active_plan ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.cep_driver_activation_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.cep_driver_plans,private.cep_driver_chunks,private.cep_driver_plan_rows,private.cep_driver_plan_changes,private.cep_driver_active_plan,private.cep_driver_activation_history FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.begin_cep_driver_plan(p_id uuid,p_filename text,p_hash text,p_sheet text,p_total integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE existing private.cep_driver_plans;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  IF p_id IS NULL OR p_filename IS NULL OR length(btrim(p_filename)) NOT BETWEEN 1 AND 255 OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
    OR p_sheet IS NULL OR length(p_sheet)>255 OR p_total IS NULL OR p_total NOT BETWEEN 1 AND 50000 THEN RAISE EXCEPTION 'Importação inválida'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cep-driver-source:'||auth.uid()::text||':'||p_hash||':'||btrim(p_filename)||':'||p_sheet||':'||p_total::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  SELECT * INTO existing FROM private.cep_driver_plans WHERE id=p_id;
  IF FOUND THEN
    IF existing.actor<>auth.uid() OR existing.filename<>btrim(p_filename) OR existing.source_hash<>p_hash OR existing.sheet<>p_sheet OR existing.total<>p_total THEN
      RAISE EXCEPTION 'Identificador já utilizado com outros dados';
    END IF;
  ELSE
    SELECT * INTO existing FROM private.cep_driver_plans WHERE actor=auth.uid() AND filename=btrim(p_filename)
      AND source_hash=p_hash AND sheet=p_sheet AND total=p_total ORDER BY created_at DESC,id DESC LIMIT 1;
    IF FOUND THEN RETURN existing.id; END IF;
    INSERT INTO private.cep_driver_plans(id,filename,source_hash,sheet,total,actor) VALUES(p_id,btrim(p_filename),p_hash,p_sheet,p_total,auth.uid());
  END IF;
  RETURN p_id;
END $$;
CREATE FUNCTION public.activate_cep_driver_plan(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE plan private.cep_driver_plans;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(20261118,5);
  PERFORM pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  SELECT * INTO plan FROM private.cep_driver_plans WHERE id=p_id;
  IF NOT FOUND OR plan.actor<>auth.uid() THEN RAISE EXCEPTION 'Importação não encontrada' USING ERRCODE='42501'; END IF;
  IF (SELECT count(*) FROM private.cep_driver_plan_rows WHERE plan_id=p_id)<>plan.total THEN RAISE EXCEPTION 'Aguarde a conclusão da importação'; END IF;
  IF EXISTS(SELECT 1 FROM private.cep_driver_plan_rows r JOIN public.profiles p ON p.id=r.driver_id WHERE r.plan_id=p_id AND (NOT p.active OR p.role<>'driver')) THEN
    RAISE EXCEPTION 'Há motorista inativo no planejamento';
  END IF;
  INSERT INTO private.cep_driver_active_plan(singleton,plan_id,actor) VALUES(true,p_id,auth.uid())
    ON CONFLICT(singleton) DO UPDATE SET plan_id=excluded.plan_id,actor=excluded.actor,changed_at=now();
  INSERT INTO private.cep_driver_activation_history(plan_id,actor) VALUES(p_id,auth.uid());
END $$;

-- Preserve all address, coverage, financial and manual decisions. An imported
-- CEP can flag a disagreement; it cannot create address evidence or a delivery.
ALTER FUNCTION private.distribution_decision(jsonb,date,uuid) RENAME TO distribution_decision_before_cep_driver;
CREATE FUNCTION private.distribution_decision(p_payload jsonb,p_date date,p_manual uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path='' AS $$
DECLARE result jsonb; proposed uuid; valid_driver boolean; matched_plan uuid; matched_line integer;
BEGIN
  result:=private.distribution_decision_before_cep_driver(p_payload,p_date,p_manual);
  IF p_manual IS NOT NULL OR coalesce(result->>'reason','') NOT IN ('automatic','ambiguous') THEN RETURN result; END IF;
  SELECT r.driver_id,p.active AND p.role='driver',r.plan_id,r.line_number INTO proposed,valid_driver,matched_plan,matched_line
    FROM private.cep_driver_active_plan a JOIN private.cep_driver_plan_rows r ON r.plan_id=a.plan_id
    JOIN public.profiles p ON p.id=r.driver_id WHERE r.cep=p_payload->>'postal_code';
  IF proposed IS NOT NULL AND (result->>'reason'='ambiguous' OR NOT valid_driver OR (result->>'driver_id')::uuid IS DISTINCT FROM proposed) THEN
    RETURN jsonb_build_object('reason','cep_driver_review','coverage',result,'planned_driver_id',proposed,
      'cep_driver_plan_id',matched_plan,'cep_driver_line',matched_line);
  END IF;
  IF proposed IS NOT NULL THEN
    RETURN result || jsonb_build_object('cep_driver_plan_id',matched_plan,'cep_driver_line',matched_line,'cep_driver_id',proposed);
  END IF;
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION private.distribution_decision(jsonb,date,uuid),private.distribution_decision_before_cep_driver(jsonb,date,uuid) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.append_cep_driver_chunk(p_id uuid,p_chunk integer,p_rows jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE plan private.cep_driver_plans; previous jsonb; amount integer; confirmed integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  SELECT * INTO plan FROM private.cep_driver_plans WHERE id=p_id;
  IF NOT FOUND OR plan.actor<>auth.uid() THEN RAISE EXCEPTION 'Importação não encontrada' USING ERRCODE='42501'; END IF;
  IF p_chunk IS NULL OR p_chunk NOT BETWEEN 0 AND 49 OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Lote inválido'; END IF;
  amount:=jsonb_array_length(p_rows);
  IF amount<>least(1000,plan.total-p_chunk*1000) OR amount<1 OR octet_length(p_rows::text)>524288 THEN RAISE EXCEPTION 'Tamanho de lote inválido'; END IF;
  SELECT payload INTO previous FROM private.cep_driver_chunks WHERE plan_id=p_id AND chunk=p_chunk;
  IF FOUND THEN
    IF previous IS DISTINCT FROM p_rows THEN RAISE EXCEPTION 'Lote já confirmado com outros dados'; END IF;
  ELSE
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x WHERE coalesce(x->>'cep','') !~ '^[0-9]{8}$' OR x->>'cep'='00000000'
      OR coalesce(x->>'driver_id','') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') THEN
      RAISE EXCEPTION 'Dados inválidos no lote';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) x LEFT JOIN public.profiles p ON p.id=(x->>'driver_id')::uuid AND p.active AND p.role='driver' WHERE p.id IS NULL) THEN
      RAISE EXCEPTION 'Motorista não cadastrado ou inativo';
    END IF;
    INSERT INTO private.cep_driver_plan_rows(plan_id,line_number,cep,driver_id)
      SELECT p_id,p_chunk*1000+ord::integer,x->>'cep',(x->>'driver_id')::uuid FROM jsonb_array_elements(p_rows) WITH ORDINALITY AS items(x,ord);
    INSERT INTO private.cep_driver_chunks(plan_id,chunk,payload) VALUES(p_id,p_chunk,p_rows);
  END IF;
  SELECT count(*)::integer INTO confirmed FROM private.cep_driver_plan_rows WHERE plan_id=p_id;
  RETURN confirmed;
END $$;

CREATE FUNCTION public.get_cep_driver_plan_progress(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE plan private.cep_driver_plans;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  SELECT * INTO plan FROM private.cep_driver_plans WHERE id=p_id;
  IF NOT FOUND OR plan.actor<>auth.uid() THEN RAISE EXCEPTION 'Importação não encontrada' USING ERRCODE='42501'; END IF;
  RETURN jsonb_build_object('total',plan.total,'confirmed',(SELECT count(*) FROM private.cep_driver_plan_rows WHERE plan_id=p_id),
    'chunks',(SELECT coalesce(jsonb_agg(chunk ORDER BY chunk),'[]'::jsonb) FROM private.cep_driver_chunks WHERE plan_id=p_id));
END $$;
CREATE FUNCTION public.find_cep_driver_plan(p_filename text,p_hash text,p_sheet text,p_total integer)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE found_id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  SELECT id INTO found_id FROM private.cep_driver_plans WHERE actor=auth.uid() AND filename=btrim(p_filename)
    AND source_hash=p_hash AND sheet=p_sheet AND total=p_total ORDER BY created_at DESC,id DESC LIMIT 1;
  RETURN found_id;
END $$;
CREATE FUNCTION public.list_cep_driver_plans()
RETURNS TABLE(id uuid,filename text,total integer,confirmed bigint,created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  RETURN QUERY SELECT p.id,p.filename,p.total,(SELECT count(*) FROM private.cep_driver_plan_rows r WHERE r.plan_id=p.id),p.created_at
    FROM private.cep_driver_plans p WHERE p.actor=auth.uid() ORDER BY p.created_at DESC,p.id DESC LIMIT 100;
END $$;
CREATE FUNCTION public.read_cep_driver_plan(p_id uuid,p_offset integer)
RETURNS TABLE(line_number integer,cep text,driver_id uuid,driver_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM private.cep_driver_plans p WHERE p.id=p_id AND p.actor=auth.uid()) THEN RAISE EXCEPTION 'Importação não encontrada' USING ERRCODE='42501'; END IF;
  IF p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 50000 THEN RAISE EXCEPTION 'Página inválida'; END IF;
  RETURN QUERY SELECT r.line_number,r.cep,r.driver_id,p.name FROM private.cep_driver_plan_rows r JOIN public.profiles p ON p.id=r.driver_id
    WHERE r.plan_id=p_id ORDER BY r.line_number OFFSET p_offset LIMIT 50;
END $$;
CREATE FUNCTION public.update_cep_driver_plan_row(p_id uuid,p_line integer,p_old_cep text,p_old_driver uuid,p_new_cep text,p_new_driver uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE plan private.cep_driver_plans; current_row private.cep_driver_plan_rows;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(20261118,5);
  PERFORM pg_advisory_xact_lock(hashtextextended('cep-driver:'||p_id::text,0));
  SELECT * INTO plan FROM private.cep_driver_plans WHERE id=p_id;
  IF NOT FOUND OR plan.actor<>auth.uid() THEN RAISE EXCEPTION 'Importação não encontrada' USING ERRCODE='42501'; END IF;
  IF (SELECT count(*) FROM private.cep_driver_plan_rows WHERE plan_id=p_id)<>plan.total THEN RAISE EXCEPTION 'Aguarde a conclusão da importação'; END IF;
  SELECT * INTO current_row FROM private.cep_driver_plan_rows WHERE plan_id=p_id AND line_number=p_line FOR UPDATE;
  IF NOT FOUND OR current_row.cep IS DISTINCT FROM p_old_cep OR current_row.driver_id IS DISTINCT FROM p_old_driver THEN
    RAISE EXCEPTION 'Registro alterado; atualize antes de salvar' USING ERRCODE='40001';
  END IF;
  IF coalesce(p_new_cep,'') !~ '^[0-9]{8}$' OR p_new_cep='00000000' OR NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=p_new_driver AND p.role='driver' AND p.active) THEN
    RAISE EXCEPTION 'CEP ou motorista inválido';
  END IF;
  UPDATE private.cep_driver_plan_rows SET cep=p_new_cep,driver_id=p_new_driver WHERE plan_id=p_id AND line_number=p_line;
  INSERT INTO private.cep_driver_plan_changes(plan_id,line_number,old_cep,new_cep,old_driver,new_driver,actor)
    VALUES(p_id,p_line,current_row.cep,p_new_cep,current_row.driver_id,p_new_driver,auth.uid());
END $$;
REVOKE ALL ON FUNCTION public.begin_cep_driver_plan(uuid,text,text,text,integer),public.append_cep_driver_chunk(uuid,integer,jsonb),public.get_cep_driver_plan_progress(uuid),public.find_cep_driver_plan(text,text,text,integer),public.list_cep_driver_plans(),public.read_cep_driver_plan(uuid,integer),public.update_cep_driver_plan_row(uuid,integer,text,uuid,text,uuid),public.activate_cep_driver_plan(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_cep_driver_plan(uuid,text,text,text,integer),public.append_cep_driver_chunk(uuid,integer,jsonb),public.get_cep_driver_plan_progress(uuid),public.find_cep_driver_plan(text,text,text,integer),public.list_cep_driver_plans(),public.read_cep_driver_plan(uuid,integer),public.update_cep_driver_plan_row(uuid,integer,text,uuid,text,uuid),public.activate_cep_driver_plan(uuid) TO authenticated;
COMMIT;
