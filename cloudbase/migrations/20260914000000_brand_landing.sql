-- 登录页品牌落地页配置(小程序端):控制品牌名是否可点击,及点击后展示的文案与图片。
CREATE TABLE brand_landing (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  text TEXT NOT NULL DEFAULT '' CHECK (char_length(text) <= 500),
  image_key TEXT,
  updated_at BIGINT NOT NULL
);

INSERT INTO brand_landing (id, enabled, text, image_key, updated_at)
VALUES (1, FALSE, '', NULL, 0)
ON CONFLICT (id) DO NOTHING;

REVOKE ALL ON brand_landing FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON brand_landing TO service_role;

CREATE OR REPLACE FUNCTION homework_brand_operation(
  p_operation TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row brand_landing%ROWTYPE;
  v_previous_key TEXT;
BEGIN
  CASE p_operation
    WHEN 'get_brand_landing' THEN
      SELECT * INTO v_row FROM brand_landing WHERE id = 1;
      IF NOT FOUND THEN
        RETURN jsonb_build_object('enabled', false, 'text', '', 'imageKey', NULL, 'updatedAt', 0);
      END IF;
      RETURN jsonb_build_object(
        'enabled', v_row.enabled,
        'text', v_row.text,
        'imageKey', v_row.image_key,
        'updatedAt', v_row.updated_at
      );

    WHEN 'set_brand_landing' THEN
      INSERT INTO brand_landing (id, enabled, text, image_key, updated_at)
      VALUES (
        1,
        COALESCE((p_payload->>'enabled')::BOOLEAN, false),
        COALESCE(p_payload->>'text', ''),
        NULL,
        (p_payload->>'now')::BIGINT
      )
      ON CONFLICT (id) DO UPDATE SET
        enabled = COALESCE((p_payload->>'enabled')::BOOLEAN, brand_landing.enabled),
        text = COALESCE(p_payload->>'text', brand_landing.text),
        updated_at = (p_payload->>'now')::BIGINT;
      SELECT * INTO v_row FROM brand_landing WHERE id = 1;
      RETURN jsonb_build_object(
        'enabled', v_row.enabled,
        'text', v_row.text,
        'imageKey', v_row.image_key,
        'updatedAt', v_row.updated_at
      );

    WHEN 'set_brand_image' THEN
      SELECT image_key INTO v_previous_key FROM brand_landing WHERE id = 1;
      UPDATE brand_landing
      SET image_key = p_payload->>'imageKey', updated_at = (p_payload->>'now')::BIGINT
      WHERE id = 1;
      RETURN to_jsonb(v_previous_key);

    WHEN 'clear_brand_image' THEN
      SELECT image_key INTO v_previous_key FROM brand_landing WHERE id = 1;
      UPDATE brand_landing
      SET image_key = NULL, updated_at = (p_payload->>'now')::BIGINT
      WHERE id = 1;
      RETURN to_jsonb(v_previous_key);

    ELSE RAISE EXCEPTION 'Unsupported homework brand operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_brand_operation(TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_brand_operation(TEXT, JSONB) TO service_role;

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
  ELSE
    v_result := public.homework_operation(p_operation, p_payload);
  END IF;

  RETURN jsonb_build_object('__homework_rpc_result', v_result);
END;
$$;

REVOKE ALL ON FUNCTION homework_operation(TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_operation(TEXT, JSONB, TEXT) TO service_role;
