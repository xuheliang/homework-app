ALTER TABLE students ADD COLUMN IF NOT EXISTS password_hash TEXT;

CREATE OR REPLACE FUNCTION homework_password_operation(
  p_operation TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_student_id BIGINT;
  v_count INTEGER;
  v_result JSONB;
BEGIN
  CASE p_operation
    WHEN 'student_credentials_by_login' THEN
      SELECT jsonb_build_object(
        'id', s.id,
        'displayName', s.display_name,
        'passwordHash', s.password_hash
      ) INTO v_result
      FROM students s
      WHERE s.login_name = p_payload->>'loginName' AND s.active;
      RETURN v_result;

    WHEN 'student_credentials_by_id' THEN
      SELECT jsonb_build_object(
        'id', s.id,
        'displayName', s.display_name,
        'passwordHash', s.password_hash
      ) INTO v_result
      FROM students s
      WHERE s.id = (p_payload->>'studentId')::BIGINT AND s.active;
      RETURN v_result;

    WHEN 'change_student_password' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      UPDATE students s
      SET password_hash = p_payload->>'nextHash'
      WHERE s.id = v_student_id
        AND s.active
        AND s.password_hash IS NOT DISTINCT FROM (p_payload->>'expectedHash');
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count = 0 THEN RETURN 'false'::jsonb; END IF;
      DELETE FROM sessions
      WHERE student_id = v_student_id
        AND token_hash <> p_payload->>'currentTokenHash';
      RETURN 'true'::jsonb;

    WHEN 'reset_student_password' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      UPDATE students s
      SET password_hash = NULL
      WHERE s.id = v_student_id AND s.active;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      IF v_count = 0 THEN RETURN 'false'::jsonb; END IF;
      DELETE FROM sessions WHERE student_id = v_student_id;
      RETURN 'true'::jsonb;

    ELSE RAISE EXCEPTION 'Unsupported homework password operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_password_operation(TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_password_operation(TEXT, JSONB) TO service_role;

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
  v_result JSONB;
BEGIN
  SELECT rpc_secret INTO v_expected_secret
  FROM homework_runtime_config
  WHERE id = 1;

  IF v_expected_secret IS NULL
     OR char_length(v_expected_secret) < 32
     OR p_secret IS DISTINCT FROM v_expected_secret THEN
    RAISE EXCEPTION 'INVALID_RPC_SECRET' USING ERRCODE = '42501';
  END IF;

  IF p_operation IN (
    'student_credentials_by_login',
    'student_credentials_by_id',
    'change_student_password',
    'reset_student_password'
  ) THEN
    v_result := public.homework_password_operation(p_operation, p_payload);
  ELSE
    v_result := public.homework_operation(p_operation, p_payload);
  END IF;

  RETURN jsonb_build_object('__homework_rpc_result', v_result);
END;
$$;

REVOKE ALL ON FUNCTION homework_operation(TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION homework_operation(TEXT, JSONB, TEXT) TO PUBLIC;
