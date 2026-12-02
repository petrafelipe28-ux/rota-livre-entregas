-- REVIEW PROPOSAL ONLY. DO NOT APPLY TO PRODUCTION.
-- Requires the financial objects installed by the approved 012/013 v2 candidate.
-- This file is intentionally outside supabase/migrations until the migration
-- history is reconciled and a disposable-PostgreSQL integration run succeeds.
BEGIN;

DO $preflight$
BEGIN
  IF to_regprocedure('private.departure_invoice_values(uuid,date,uuid)') IS NULL
     OR to_regclass('private.driver_cargo_limits') IS NULL
     OR to_regprocedure('public.is_manager()') IS NULL
     OR to_regclass('public.delivery_departures') IS NULL
     OR to_regclass('public.events') IS NULL
     OR to_regprocedure('private.lock_departure_financial_write()') IS NULL
     OR to_regprocedure('private.guard_invoice_edit_capacity()') IS NULL
  THEN RAISE EXCEPTION 'Missing financial 012/013 prerequisites'; END IF;
  -- Do not silently replace the earlier local calendar draft. Its weekday
  -- numbering uses Sunday=0; this proposal uses ISO Monday=1..Sunday=7.
  IF to_regclass('private.driver_work_calendars') IS NOT NULL
     OR to_regclass('private.driver_work_calendar_days') IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy draft calendar found. Review data mapping; do not install a second calendar';
  END IF;
  IF to_regclass('private.driver_work_schedules') IS NOT NULL
     OR to_regclass('private.driver_work_exceptions') IS NOT NULL
     OR to_regprocedure('public.transfer_deliveries_next_workday(uuid,integer,uuid[],uuid,integer,boolean,text)') IS NOT NULL
  THEN RAISE EXCEPTION 'Work-calendar or transfer objects already exist; review catalogue first'; END IF;
END $preflight$;

-- Canonical calendar: ISO weekdays 1=Monday ... 7=Sunday.
-- The discarded local draft used extract(dow) (0=Sunday ... 6=Saturday).
-- Never install both schemas; see docs/CALENDARIO_CONCILIACAO.md.
CREATE TABLE private.driver_work_schedules (
  driver_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  iso_weekdays smallint[] NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK(version > 0),
  updated_by uuid NOT NULL REFERENCES public.profiles(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT valid_iso_weekdays CHECK (
    cardinality(iso_weekdays) BETWEEN 1 AND 7
    AND array_position(iso_weekdays, NULL) IS NULL
    AND iso_weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[]
  )
);
CREATE TABLE private.driver_work_exceptions (
  driver_id uuid NOT NULL REFERENCES private.driver_work_schedules(driver_id) ON DELETE CASCADE,
  work_date date NOT NULL,
  is_working boolean NOT NULL,
  kind text NOT NULL CHECK(kind IN ('off','holiday','working')),
  reason text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NOT NULL REFERENCES public.profiles(id),
  PRIMARY KEY(driver_id,work_date),
  CONSTRAINT work_kind_consistent CHECK(is_working = (kind='working')),
  CONSTRAINT exception_reason_length CHECK(length(reason)<=200)
);
CREATE INDEX driver_work_exceptions_date_idx ON private.driver_work_exceptions(work_date);
ALTER TABLE private.driver_work_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.driver_work_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.driver_work_schedules, private.driver_work_exceptions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION private.next_driver_workday(p_driver uuid, p_after date)
RETURNS date LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  week smallint[];
  candidate date;
  override_day boolean;
  i integer;
BEGIN
  IF p_driver IS NULL OR p_after IS NULL THEN RETURN NULL; END IF;
  SELECT iso_weekdays INTO week FROM private.driver_work_schedules WHERE driver_id=p_driver;
  IF NOT FOUND THEN RETURN NULL; END IF;
  FOR i IN 1..366 LOOP
    candidate := p_after + i;
    SELECT is_working INTO override_day FROM private.driver_work_exceptions
      WHERE driver_id=p_driver AND work_date=candidate;
    IF FOUND THEN
      IF override_day THEN RETURN candidate; END IF;
    ELSIF extract(isodow FROM candidate)::smallint = ANY(week) THEN
      RETURN candidate;
    END IF;
  END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION public.get_driver_work_calendar(p_driver uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE week smallint[];
        current_version integer;
BEGIN
  IF NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  SELECT iso_weekdays, version INTO week, current_version
    FROM private.driver_work_schedules WHERE driver_id=p_driver;
  RETURN jsonb_build_object(
    'version', coalesce(current_version,0),
    'weekdays',coalesce(to_jsonb(week),'[]'::jsonb),
    'exceptions',coalesce((
      SELECT jsonb_agg(jsonb_build_object('date',work_date,'working',is_working,'kind',kind,'reason',reason) ORDER BY work_date)
      FROM private.driver_work_exceptions WHERE driver_id=p_driver
    ),'[]'::jsonb)
  );
END $$;

CREATE FUNCTION public.save_driver_work_calendar(
  p_route uuid, p_weekdays smallint[], p_exceptions jsonb,
  p_expected_version integer DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  source public.routes;
  item jsonb;
  day_date date;
  day_work boolean;
  day_kind text;
  day_reason text;
  current_version integer;
BEGIN
  IF NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(20261118,5);
  SELECT * INTO source FROM public.routes WHERE id=p_route FOR UPDATE;
  IF source.id IS NULL OR NOT EXISTS(
    SELECT 1 FROM public.profiles WHERE id=source.driver_id AND active AND role='driver'
  ) THEN RAISE EXCEPTION 'Motorista ou rota inválido'; END IF;
  IF p_weekdays IS NULL OR cardinality(p_weekdays) NOT BETWEEN 1 AND 7
     OR array_position(p_weekdays,NULL) IS NOT NULL
     OR NOT (p_weekdays <@ ARRAY[1,2,3,4,5,6,7]::smallint[])
     OR (SELECT count(DISTINCT x) FROM unnest(p_weekdays) x) <> cardinality(p_weekdays)
  THEN RAISE EXCEPTION 'Informe dias da semana válidos e sem repetição'; END IF;
  IF p_exceptions IS NULL OR jsonb_typeof(p_exceptions)<>'array'
     OR jsonb_array_length(p_exceptions)>128
     OR octet_length(p_exceptions::text)>32768
  THEN RAISE EXCEPTION 'Lista de exceções inválida ou grande demais'; END IF;
  -- Serialize schedule updates under the shared financial lock and detect
  -- stale manager forms. Existing three-argument callers are still accepted.
  SELECT version INTO current_version FROM private.driver_work_schedules
    WHERE driver_id=source.driver_id FOR UPDATE;
  IF p_expected_version IS NOT NULL AND
     p_expected_version IS DISTINCT FROM coalesce(current_version,0) THEN
    RAISE EXCEPTION 'Agenda alterada por outro gestor. Recarregue antes de salvar'
      USING ERRCODE='40001';
  END IF;
  INSERT INTO private.driver_work_schedules(driver_id,iso_weekdays,updated_by,updated_at)
    VALUES(source.driver_id,p_weekdays,auth.uid(),now())
    ON CONFLICT(driver_id) DO UPDATE SET iso_weekdays=excluded.iso_weekdays,
      updated_by=excluded.updated_by,updated_at=now(),
      version=private.driver_work_schedules.version+1;
  DELETE FROM private.driver_work_exceptions WHERE driver_id=source.driver_id;
  FOR item IN SELECT value FROM jsonb_array_elements(p_exceptions) LOOP
    IF jsonb_typeof(item)<>'object'
       OR coalesce(item->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
       OR jsonb_typeof(item->'working') IS DISTINCT FROM 'boolean'
    THEN RAISE EXCEPTION 'Exceção de calendário inválida'; END IF;
    day_date := (item->>'date')::date;
    day_work := (item->>'working')::boolean;
    day_kind := coalesce(item->>'kind', CASE WHEN day_work THEN 'working' ELSE 'off' END);
    IF day_kind NOT IN ('off','holiday','working')
       OR day_work IS DISTINCT FROM (day_kind='working') THEN
      RAISE EXCEPTION 'Tipo da exceção incompatível com a agenda';
    END IF;
    day_reason := coalesce(item->>'reason','');
    IF length(day_reason)>200 THEN RAISE EXCEPTION 'Motivo da exceção muito longo'; END IF;
    INSERT INTO private.driver_work_exceptions(
      driver_id,work_date,is_working,kind,reason,updated_by)
      VALUES(source.driver_id,day_date,day_work,day_kind,day_reason,auth.uid());
  END LOOP;
  INSERT INTO public.events(route_id,actor_id,kind,data)
    VALUES(source.id,auth.uid(),'driver_calendar_saved',
      jsonb_build_object('driver',source.driver_id,'weekdays',p_weekdays,
        'exceptions',jsonb_array_length(p_exceptions),
        'version',(SELECT version FROM private.driver_work_schedules
          WHERE driver_id=source.driver_id)));
END $$;

-- Single source of truth for preview and confirmation. The caller of the
-- confirmation acquires the financial advisory lock and row locks before
-- calling this routine again.
CREATE FUNCTION private.next_workday_transfer_check(
  p_source uuid, p_source_version integer, p_ids uuid[], p_target uuid
) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  source public.routes;
  target public.routes;
  destination_date date;
  cap_value bigint;
  selected_cents numeric;
  existing_cents numeric;
  projected_cents numeric;
  option_count integer;
  options jsonb;
BEGIN
  IF NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 100
     OR array_position(p_ids,NULL) IS NOT NULL
     OR (SELECT count(DISTINCT v) FROM unnest(p_ids) v) <> cardinality(p_ids)
  THEN RAISE EXCEPTION 'Selecione de 1 a 100 entregas diferentes'; END IF;
  SELECT * INTO source FROM public.routes WHERE id=p_source;
  IF source.id IS NULL OR source.version IS DISTINCT FROM p_source_version THEN
    RAISE EXCEPTION 'Rota alterada. Recarregue antes de continuar.' USING ERRCODE='40001';
  END IF;
  IF source.state<>'planned' OR source.released OR source.started_at IS NOT NULL
     OR source.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'A origem precisa estar planejada e não liberada';
  END IF;
  IF (SELECT count(*) FROM public.deliveries d
      WHERE d.id=ANY(p_ids) AND d.route_id=p_source AND d.status='pending')
      <> cardinality(p_ids)
  THEN RAISE EXCEPTION 'Selecione apenas entregas pendentes da rota original'; END IF;
  IF source.departure_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.delivery_departures w
      WHERE w.id=source.departure_id AND w.released_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'A saída de origem já foi liberada'; END IF;
  destination_date := private.next_driver_workday(source.driver_id,source.planned_date);
  IF destination_date IS NULL THEN RAISE EXCEPTION 'Configure a agenda do motorista antes de transferir'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.routes r
    WHERE r.driver_id=source.driver_id AND r.planned_date=destination_date
      AND r.departure_id IS NULL
      AND (r.state<>'planned' OR r.released
        OR r.started_at IS NOT NULL OR r.completed_at IS NOT NULL)
  ) THEN RAISE EXCEPTION 'A primeira saída do destino já está liberada ou iniciada'; END IF;
  SELECT count(*),
    coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'version',version) ORDER BY name,id),'[]'::jsonb)
    INTO option_count,options FROM public.routes
    WHERE driver_id=source.driver_id AND planned_date=destination_date AND departure_id IS NULL
      AND state='planned' AND NOT released AND started_at IS NULL AND completed_at IS NULL;
  IF p_target IS NOT NULL THEN
    SELECT * INTO target FROM public.routes WHERE id=p_target;
    IF target.id IS NULL OR target.driver_id IS DISTINCT FROM source.driver_id
       OR target.planned_date IS DISTINCT FROM destination_date
       OR target.departure_id IS NOT NULL
       OR target.state<>'planned' OR target.released OR target.started_at IS NOT NULL
       OR target.completed_at IS NOT NULL
    THEN RAISE EXCEPTION 'Destino não é a primeira saída planejada do próximo dia de trabalho'; END IF;
  END IF;
  SELECT limits.limit_cents INTO cap_value FROM private.driver_cargo_limits limits
    WHERE limits.driver_id=source.driver_id;
  SELECT coalesce(sum(amount),0)*100 INTO selected_cents FROM (
    SELECT max(invoice_amount) amount FROM public.deliveries
    WHERE id=ANY(p_ids) AND invoice_amount IS NOT NULL
    GROUP BY CASE WHEN btrim(nfe_key) ~ '^[0-9]{44}$' THEN btrim(nfe_key) ELSE id::text END
  ) invoices;
  SELECT coalesce(sum(amount),0)*100 INTO existing_cents
    FROM private.departure_invoice_values(source.driver_id,destination_date,NULL);
  -- Re-group *all* invoice keys so a duplicate between the selected and
  -- existing destination invoices contributes only the maximum invoice value.
  SELECT coalesce(sum(amount),0)*100 INTO projected_cents FROM (
    SELECT max(t.amount) amount FROM (
      SELECT invoice_key,amount
        FROM private.departure_invoice_values(source.driver_id,destination_date,NULL)
      UNION ALL
      SELECT CASE WHEN btrim(nfe_key) ~ '^[0-9]{44}$' THEN btrim(nfe_key) ELSE id::text END,
             invoice_amount
        FROM public.deliveries WHERE id=ANY(p_ids) AND invoice_amount IS NOT NULL
    ) t GROUP BY t.invoice_key
  ) invoices;
  RETURN jsonb_build_object(
    'source',source.id,'source_version',source.version,'driver',source.driver_id,
    'source_date',source.planned_date,'destination_date',destination_date,
    'targets',options,'target',target.id,'target_version',target.version,
    'can_create',NOT EXISTS(SELECT 1 FROM public.routes r
       WHERE r.driver_id=source.driver_id AND r.planned_date=destination_date
         AND r.departure_id IS NULL),'count',cardinality(p_ids),
    'selected_cents',selected_cents::text,'existing_cents',existing_cents::text,
    'projected_cents',projected_cents::text,'limit_cents',cap_value::text,
    'balance_cents',CASE WHEN cap_value IS NULL THEN NULL ELSE (cap_value-projected_cents)::text END,
    'capacity_ok',cap_value IS NULL OR projected_cents<=cap_value
  );
END $$;

CREATE FUNCTION public.preview_next_workday_transfer(
  p_source uuid,p_source_version integer,p_ids uuid[],p_target uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT private.next_workday_transfer_check(p_source,p_source_version,p_ids,p_target)
$$;

CREATE FUNCTION public.transfer_deliveries_next_workday(
  p_source uuid,p_source_version integer,p_ids uuid[],
  p_target uuid,p_target_version integer,p_create_target boolean,p_reason text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  source public.routes;
  target public.routes;
  verdict jsonb;
  destination_date date;
  next_pos integer;
  operation_id uuid := gen_random_uuid();
  stop record;
  moved integer := 0;
  previous_schedule jsonb;
BEGIN
  IF NOT public.is_manager() THEN RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501'; END IF;
  IF p_reason NOT IN ('limit','operational','manager') OR p_reason IS NULL
  THEN RAISE EXCEPTION 'Informe um motivo válido'; END IF;
  IF coalesce(p_create_target,false) AND p_target IS NOT NULL
  THEN RAISE EXCEPTION 'Escolha criar destino OU selecionar rota existente'; END IF;
  IF NOT coalesce(p_create_target,false) AND p_target IS NULL
  THEN RAISE EXCEPTION 'Informe a rota de destino ou autorize sua criação'; END IF;
  -- Use the same lock as the financial statement triggers and import RPC.
  PERFORM pg_advisory_xact_lock(20261118,5);
  -- Deterministic ordering prevents inversion when different source/target pairs race.
  PERFORM id FROM public.routes
    WHERE id=p_source OR id=p_target ORDER BY id FOR UPDATE;
  SELECT * INTO source FROM public.routes WHERE id=p_source;
  IF p_target IS NOT NULL THEN SELECT * INTO target FROM public.routes WHERE id=p_target; END IF;
  -- The checker must run again under locks; preview values cannot be trusted.
  verdict := private.next_workday_transfer_check(p_source,p_source_version,p_ids,p_target);
  IF NOT (verdict->>'capacity_ok')::boolean
  THEN RAISE EXCEPTION 'A primeira saída não possui saldo financeiro suficiente'; END IF;
  destination_date := (verdict->>'destination_date')::date;
  IF coalesce(p_create_target,false) THEN
    IF NOT (verdict->>'can_create')::boolean
    THEN RAISE EXCEPTION 'Já existe rota inicial; escolha uma rota de destino'; END IF;
    INSERT INTO public.routes(name,region,planned_date,driver_id,vehicle_id)
      VALUES(left(source.name||' - proximo dia',150),source.region,destination_date,
        source.driver_id,source.vehicle_id) RETURNING * INTO target;
    INSERT INTO public.events(route_id,actor_id,kind,data)
      VALUES(target.id,auth.uid(),'route_created',
        jsonb_build_object('reason','next_workday_transfer','source',p_source));
  ELSIF target.version IS DISTINCT FROM p_target_version THEN
    RAISE EXCEPTION 'Rota de destino alterada. Recarregue.' USING ERRCODE='40001';
  END IF;
  -- Source route, destination route and all deliveries are stable while
  -- this lock is held. Keep this batch in one PostgreSQL transaction.
  PERFORM id FROM public.deliveries WHERE id=ANY(p_ids) ORDER BY id FOR UPDATE;
  SELECT coalesce(jsonb_object_agg(d.id::text, to_jsonb(d.scheduled_date)),'{}'::jsonb)
    INTO previous_schedule
    FROM public.deliveries d WHERE d.id=ANY(p_ids) AND d.route_id=p_source;
  SELECT coalesce(max(position),0) INTO next_pos FROM public.deliveries WHERE route_id=target.id;
  WITH ordered AS (
    SELECT d.id, row_number() OVER(ORDER BY d.position,d.id) AS rn
    FROM public.deliveries d WHERE d.id=ANY(p_ids) AND d.route_id=p_source
  )
  UPDATE public.deliveries d SET route_id=target.id,
      position=next_pos+o.rn, scheduled_date=destination_date, updated_at=now()
    FROM ordered o WHERE d.id=o.id;
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved IS DISTINCT FROM cardinality(p_ids)
  THEN RAISE EXCEPTION 'O lote foi alterado. Nenhuma entrega foi movida'; END IF;
  WITH compact AS (
    SELECT id, row_number() OVER(ORDER BY position,id) AS rn
    FROM public.deliveries WHERE route_id=p_source
  )
  UPDATE public.deliveries d SET position=c.rn FROM compact c
    WHERE d.id=c.id AND d.position IS DISTINCT FROM c.rn;
  UPDATE public.routes SET version=version+1 WHERE id IN (source.id,target.id);
  FOR stop IN SELECT id FROM public.deliveries WHERE id=ANY(p_ids) ORDER BY id LOOP
    INSERT INTO public.events(route_id,delivery_id,actor_id,kind,data) VALUES
      (source.id,stop.id,auth.uid(),'next_workday_moved_out',
        jsonb_build_object('operation',operation_id,'target',target.id,
          'source_date',source.planned_date,'destination_date',destination_date,
          'previous_scheduled_date',previous_schedule->(stop.id::text),'reason',p_reason)),
      (target.id,stop.id,auth.uid(),'next_workday_moved_in',
        jsonb_build_object('operation',operation_id,'source',source.id,
          'source_date',source.planned_date,'destination_date',destination_date,
          'previous_scheduled_date',previous_schedule->(stop.id::text),'reason',p_reason));
  END LOOP;
  RETURN jsonb_build_object('operation',operation_id,'count',moved,
    'source',source.id,'target',target.id,'destination_date',destination_date);
END $$;

-- A separate manager action: create the FIRST planned departure of the next
-- working day without requiring any delivery to be moved. It cannot silently
-- create a duplicate or override an existing first departure.
CREATE FUNCTION public.preview_next_workday_first_departure(
  p_source uuid,p_source_version integer
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  source public.routes;
  target_date date;
  existing_routes jsonb;
  exists_first boolean;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501';
  END IF;
  SELECT * INTO source FROM public.routes WHERE id=p_source;
  IF source.id IS NULL THEN RAISE EXCEPTION 'Rota de referência inexistente'; END IF;
  IF source.version IS DISTINCT FROM p_source_version THEN
    RAISE EXCEPTION 'Rota alterada. Recarregue antes de continuar' USING ERRCODE='40001';
  END IF;
  target_date := private.next_driver_workday(source.driver_id,source.planned_date);
  IF target_date IS NULL THEN RAISE EXCEPTION 'Configure a agenda do motorista antes de criar a saída'; END IF;
  SELECT EXISTS(
    SELECT 1 FROM public.routes r
    WHERE r.driver_id=source.driver_id AND r.planned_date=target_date
      AND r.departure_id IS NULL
  ) INTO exists_first;
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id',r.id,'name',r.name,'state',r.state,'released',r.released) ORDER BY r.name),'[]'::jsonb)
    INTO existing_routes FROM public.routes r
    WHERE r.driver_id=source.driver_id AND r.planned_date=target_date
      AND r.departure_id IS NULL;
  RETURN jsonb_build_object(
    'source',source.id,'driver',source.driver_id,
    'source_date',source.planned_date,'destination_date',target_date,
    'can_create',NOT exists_first,'existing',existing_routes
  );
END $$;

CREATE FUNCTION public.create_next_workday_first_departure(
  p_source uuid,p_source_version integer,p_expected_date date
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  source public.routes;
  target public.routes;
  target_date date;
BEGIN
  IF NOT public.is_manager() THEN
    RAISE EXCEPTION 'Acesso exclusivo do gestor' USING ERRCODE='42501';
  END IF;
  IF p_expected_date IS NULL THEN
    RAISE EXCEPTION 'Consulte a data de destino antes de confirmar';
  END IF;
  -- Keep the financial/route lock order, serialize other creates for the
  -- same driver/day and recheck the calendar after acquiring it.
  PERFORM pg_advisory_xact_lock(20261118,5);
  SELECT * INTO source FROM public.routes WHERE id=p_source FOR UPDATE;
  IF source.id IS NULL THEN RAISE EXCEPTION 'Rota de referência inexistente'; END IF;
  IF source.version IS DISTINCT FROM p_source_version THEN
    RAISE EXCEPTION 'Rota alterada. Recarregue antes de continuar' USING ERRCODE='40001';
  END IF;
  target_date := private.next_driver_workday(source.driver_id,source.planned_date);
  IF target_date IS NULL OR target_date IS DISTINCT FROM p_expected_date THEN
    RAISE EXCEPTION 'A agenda foi alterada. Consulte novamente a data de destino'
      USING ERRCODE='40001';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.routes r
    WHERE r.driver_id=source.driver_id AND r.planned_date=target_date
      AND r.departure_id IS NULL
  ) THEN
    RAISE EXCEPTION 'A 1ª saída deste motorista já existe nesta data; abra a rota existente';
  END IF;
  INSERT INTO public.routes(name,region,planned_date,driver_id,vehicle_id)
    VALUES(left(source.name||' - próximo dia',150),source.region,target_date,
      source.driver_id,source.vehicle_id) RETURNING * INTO target;
  INSERT INTO public.events(route_id,actor_id,kind,data)
    VALUES(target.id,auth.uid(),'next_workday_first_departure_created',
      jsonb_build_object('source',source.id,'source_date',source.planned_date,
        'destination_date',target_date,'driver',source.driver_id));
  RETURN jsonb_build_object(
    'target',target.id,'destination_date',target_date,'source',source.id);
END $$;

REVOKE ALL ON FUNCTION private.next_driver_workday(uuid,date),
  private.next_workday_transfer_check(uuid,integer,uuid[],uuid)
  FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.get_driver_work_calendar(uuid),
  public.save_driver_work_calendar(uuid,smallint[],jsonb,integer),
  public.preview_next_workday_first_departure(uuid,integer),
  public.create_next_workday_first_departure(uuid,integer,date),
  public.preview_next_workday_transfer(uuid,integer,uuid[],uuid),
  public.transfer_deliveries_next_workday(uuid,integer,uuid[],uuid,integer,boolean,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.get_driver_work_calendar(uuid),
  public.save_driver_work_calendar(uuid,smallint[],jsonb,integer),
  public.preview_next_workday_first_departure(uuid,integer),
  public.create_next_workday_first_departure(uuid,integer,date),
  public.preview_next_workday_transfer(uuid,integer,uuid[],uuid),
  public.transfer_deliveries_next_workday(uuid,integer,uuid[],uuid,integer,boolean,text)
  TO authenticated;
COMMIT;
