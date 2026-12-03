-- Revisar e executar apenas se a migration CEP estiver instalada e após backup.
-- Desativa a influência do planejamento sem remover dados ou alterar finanças.
BEGIN;
DO $$
BEGIN
  IF to_regprocedure('private.distribution_decision_before_cep_driver(jsonb,date,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Função anterior não encontrada; interrompendo reversão';
  END IF;
END $$;
CREATE OR REPLACE FUNCTION private.distribution_decision(p_payload jsonb,p_date date,p_manual uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT private.distribution_decision_before_cep_driver(p_payload,p_date,p_manual)
$$;
REVOKE ALL ON FUNCTION private.distribution_decision(jsonb,date,uuid) FROM PUBLIC,anon,authenticated;
COMMIT;
