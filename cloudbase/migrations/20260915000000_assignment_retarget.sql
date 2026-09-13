-- 历史作业补发：允许管理员把后加入的学生追加到既有作业目标名单。
CREATE OR REPLACE FUNCTION homework_assignment_target_operation(
  p_operation TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_assignment_id BIGINT;
  v_now BIGINT;
  v_status TEXT;
  v_expected INTEGER;
  v_valid INTEGER;
  v_added INTEGER;
BEGIN
  CASE p_operation
    WHEN 'add_assignment_targets' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      v_now := (p_payload->>'now')::BIGINT;
      v_expected := jsonb_array_length(COALESCE(p_payload->'studentIds', '[]'::jsonb));
      IF v_expected < 1 THEN
        RETURN to_jsonb('INVALID_TARGETS'::TEXT);
      END IF;

      SELECT status INTO v_status
      FROM assignments
      WHERE id = v_assignment_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RETURN to_jsonb('NOT_FOUND'::TEXT);
      END IF;
      IF v_status = 'archived' THEN
        RETURN to_jsonb('INVALID_STATE'::TEXT);
      END IF;

      SELECT count(DISTINCT s.id)::INTEGER INTO v_valid
      FROM students s
      WHERE s.active
        AND s.id IN (
          SELECT value::BIGINT
          FROM jsonb_array_elements_text(p_payload->'studentIds')
        );
      IF v_valid <> v_expected THEN
        RETURN to_jsonb('INVALID_TARGETS'::TEXT);
      END IF;

      WITH inserted AS (
        INSERT INTO assignment_targets (
          assignment_id, student_id, created_at, class_id_at_publish
        )
        SELECT v_assignment_id, s.id, v_now, s.class_id
        FROM students s
        WHERE s.id IN (
          SELECT value::BIGINT
          FROM jsonb_array_elements_text(p_payload->'studentIds')
        )
        ON CONFLICT (assignment_id, student_id) DO NOTHING
        RETURNING student_id
      )
      SELECT count(*)::INTEGER INTO v_added FROM inserted;

      RETURN jsonb_build_object('added', v_added);

    ELSE RAISE EXCEPTION 'Unsupported homework assignment target operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_assignment_target_operation(TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_assignment_target_operation(TEXT, JSONB) TO service_role;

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
    'reset_student_password_by_answer',
    'admin_password_hash',
    'change_admin_password'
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
  ELSIF p_operation IN (
    'stage_attachment',
    'discard_attachment',
    'sweep_expired_attachments',
    'attachment_for_session',
    'assignment_attachment_list'
  ) THEN
    v_result := public.homework_attachment_operation(p_operation, p_payload);
  ELSIF p_operation IN (
    'get_brand_landing',
    'set_brand_landing',
    'set_brand_image',
    'clear_brand_image'
  ) THEN
    v_result := public.homework_brand_operation(p_operation, p_payload);
  ELSIF p_operation IN (
    'add_assignment_targets'
  ) THEN
    v_result := public.homework_assignment_target_operation(p_operation, p_payload);
  ELSE
    v_result := public.homework_operation(p_operation, p_payload);
  END IF;

  RETURN jsonb_build_object('__homework_rpc_result', v_result);
END;
$$;

REVOKE ALL ON FUNCTION homework_operation(TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_operation(TEXT, JSONB, TEXT) TO service_role;
