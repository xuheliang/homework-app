ALTER TABLE students ADD COLUMN IF NOT EXISTS security_question INTEGER
  CHECK (security_question IN (1, 2));

ALTER TABLE students ADD COLUMN IF NOT EXISTS security_answer_hash TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'students_security_answer_pair'
  ) THEN
    ALTER TABLE students ADD CONSTRAINT students_security_answer_pair
      CHECK ((security_question IS NULL) = (security_answer_hash IS NULL));
  END IF;
END $$;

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
        'passwordHash', s.password_hash,
        'securityQuestion', s.security_question,
        'securityAnswerHash', s.security_answer_hash
      ) INTO v_result
      FROM students s
      WHERE s.login_name = p_payload->>'loginName' AND s.active;
      RETURN v_result;

    WHEN 'student_credentials_by_id' THEN
      SELECT jsonb_build_object(
        'id', s.id,
        'displayName', s.display_name,
        'passwordHash', s.password_hash,
        'securityQuestion', s.security_question,
        'securityAnswerHash', s.security_answer_hash
      ) INTO v_result
      FROM students s
      WHERE s.id = (p_payload->>'studentId')::BIGINT AND s.active;
      RETURN v_result;

    WHEN 'change_student_password' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      UPDATE students s
      SET password_hash = p_payload->>'nextHash',
          security_question = COALESCE(
            (p_payload->>'securityQuestionId')::INTEGER, s.security_question),
          security_answer_hash = COALESCE(
            p_payload->>'securityAnswerHash', s.security_answer_hash)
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

    WHEN 'student_security_question_by_login' THEN
      SELECT jsonb_build_object(
        'studentId', s.id,
        'securityQuestion', s.security_question,
        'securityAnswerHash', s.security_answer_hash
      ) INTO v_result
      FROM students s
      WHERE s.login_name = p_payload->>'loginName' AND s.active
        AND s.security_question IS NOT NULL
        AND s.security_answer_hash IS NOT NULL;
      RETURN v_result;

    WHEN 'reset_student_password_by_answer' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      UPDATE students s
      SET password_hash = NULL
      WHERE s.id = v_student_id
        AND s.active
        AND s.security_answer_hash IS NOT DISTINCT FROM (p_payload->>'expectedAnswerHash');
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
    'reset_student_password',
    'student_security_question_by_login',
    'reset_student_password_by_answer'
  ) THEN
    v_result := public.homework_password_operation(p_operation, p_payload);
  ELSIF p_operation IN (
    'create_or_resume_submission_draft',
    'submission_draft_by_id',
    'add_submission_draft_image',
    'remove_submission_draft_image',
    'abandon_submission_draft',
    'complete_submission_draft',
    'expire_submission_drafts'
  ) THEN
    v_result := public.homework_submission_draft_operation(p_operation, p_payload);
  ELSIF p_operation IN (
    'list_classes',
    'delete_student',
    'clear_students',
    'discard_referenced_queued_image_keys',
    'delete_archived_assignment',
    'preview_monthly_cleanup',
    'delete_monthly_assignments',
    'create_class',
    'rename_class',
    'delete_class',
    'move_student_to_class',
    'search_students',
    'resolve_assignment_targets',
    'create_assignment',
    'assignment_status',
    'target_assignment',
    'save_submission_with_images',
    'save_submission_feedback',
    'list_reminder_inputs',
    'list_reminder_reads',
    'mark_reminder_read',
    'save_student_import_preview',
    'student_import_preview',
    'consume_student_import_preview',
    'delete_expired_student_import_previews'
  ) THEN
    v_result := public.homework_classroom_operation(p_operation, p_payload);
  ELSE
    v_result := public.homework_operation(p_operation, p_payload);
  END IF;

  RETURN jsonb_build_object('__homework_rpc_result', v_result);
END;
$$;

REVOKE ALL ON FUNCTION homework_operation(TEXT, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION homework_operation(TEXT, JSONB, TEXT) TO PUBLIC;
