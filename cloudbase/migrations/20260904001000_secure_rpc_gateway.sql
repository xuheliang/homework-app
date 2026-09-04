CREATE TABLE homework_runtime_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  rpc_secret TEXT CHECK (rpc_secret IS NULL OR char_length(rpc_secret) >= 32)
);

INSERT INTO homework_runtime_config (id, rpc_secret) VALUES (1, NULL);

REVOKE ALL ON homework_runtime_config FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON homework_runtime_config TO service_role;

CREATE OR REPLACE FUNCTION homework_operation(
  p_operation TEXT,
  p_payload JSONB,
  p_secret TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_expected_secret TEXT;
BEGIN
  SELECT rpc_secret INTO v_expected_secret
  FROM homework_runtime_config
  WHERE id = 1;

  IF v_expected_secret IS NULL
     OR char_length(v_expected_secret) < 32
     OR p_secret IS DISTINCT FROM v_expected_secret THEN
    RAISE EXCEPTION 'INVALID_RPC_SECRET' USING ERRCODE = '42501';
  END IF;

  RETURN public.homework_operation(p_operation, p_payload);
END;
$$;

REVOKE ALL ON FUNCTION homework_operation(TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION homework_operation(TEXT, JSONB, TEXT) TO PUBLIC;
