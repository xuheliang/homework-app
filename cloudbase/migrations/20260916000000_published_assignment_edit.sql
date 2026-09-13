-- 已发布作业编辑：内容/截止时间、原简答题文案、附件新增删除。
-- 撤回和归档作业保持不可编辑；简答题保留 id，避免打断学生答案和老师评语。
CREATE OR REPLACE FUNCTION homework_assignment_edit_operation(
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
  v_status TEXT;
  v_now BIGINT;
  v_existing_count INTEGER;
  v_input_count INTEGER;
  v_keep_count INTEGER;
  v_claimed_count INTEGER;
  v_total_count INTEGER;
  v_total_bytes BIGINT;
BEGIN
  CASE p_operation
    WHEN 'update_assignment' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      v_now := (p_payload->>'updatedAt')::BIGINT;

      SELECT status INTO v_status
      FROM assignments
      WHERE id = v_assignment_id
      FOR UPDATE;
      IF NOT FOUND THEN RETURN to_jsonb('NOT_FOUND'::TEXT); END IF;
      IF v_status <> 'published' THEN RETURN to_jsonb('INVALID_STATE'::TEXT); END IF;

      UPDATE assignments
      SET content = CASE WHEN p_payload ? 'content' THEN p_payload->>'content' ELSE content END,
          due_at = CASE WHEN p_payload ? 'dueAt' THEN (p_payload->>'dueAt')::BIGINT ELSE due_at END,
          updated_at = v_now
      WHERE id = v_assignment_id AND status = 'published';

      IF p_payload ? 'questions' THEN
        IF jsonb_typeof(p_payload->'questions') <> 'array' THEN
          RAISE EXCEPTION 'INVALID_QUESTIONS';
        END IF;
        SELECT count(*)::INTEGER INTO v_existing_count
        FROM assignment_questions
        WHERE assignment_id = v_assignment_id;
        SELECT count(DISTINCT (entry->>'id')::BIGINT)::INTEGER INTO v_input_count
        FROM jsonb_array_elements(p_payload->'questions') entry;
        IF v_input_count <> v_existing_count
           OR jsonb_array_length(p_payload->'questions') <> v_existing_count
           OR EXISTS (
             SELECT 1
             FROM jsonb_array_elements(p_payload->'questions') entry
             LEFT JOIN assignment_questions q ON q.id = (entry->>'id')::BIGINT
             WHERE q.id IS NULL OR q.assignment_id <> v_assignment_id
           ) THEN
          RAISE EXCEPTION 'INVALID_QUESTIONS';
        END IF;

        UPDATE assignment_questions q
        SET prompt = btrim(entry->>'prompt')
        FROM jsonb_array_elements(p_payload->'questions') entry
        WHERE q.id = (entry->>'id')::BIGINT
          AND q.assignment_id = v_assignment_id;
      END IF;

      IF p_payload ? 'keepAttachmentIds' OR p_payload ? 'attachmentUploadKeys' THEN
        IF p_payload ? 'keepAttachmentIds' THEN
          IF jsonb_typeof(p_payload->'keepAttachmentIds') <> 'array' THEN
            RAISE EXCEPTION 'INVALID_ATTACHMENTS';
          END IF;
          SELECT count(DISTINCT value::BIGINT)::INTEGER INTO v_keep_count
          FROM jsonb_array_elements_text(p_payload->'keepAttachmentIds');
          IF v_keep_count <> jsonb_array_length(p_payload->'keepAttachmentIds')
             OR EXISTS (
               SELECT 1
               FROM jsonb_array_elements_text(p_payload->'keepAttachmentIds') entry(value)
               LEFT JOIN assignment_attachments att
                 ON att.id = entry.value::BIGINT
               WHERE att.id IS NULL OR att.assignment_id <> v_assignment_id
             ) THEN
            RAISE EXCEPTION 'INVALID_ATTACHMENTS';
          END IF;

          INSERT INTO image_deletion_queue (object_key, queued_at)
          SELECT att.object_key, v_now
          FROM assignment_attachments att
          WHERE att.assignment_id = v_assignment_id
            AND att.id NOT IN (
              SELECT value::BIGINT
              FROM jsonb_array_elements_text(p_payload->'keepAttachmentIds')
            )
          ON CONFLICT (object_key) DO NOTHING;

          DELETE FROM assignment_attachments att
          WHERE att.assignment_id = v_assignment_id
            AND att.id NOT IN (
              SELECT value::BIGINT
              FROM jsonb_array_elements_text(p_payload->'keepAttachmentIds')
            );

          UPDATE assignment_attachments att
          SET position = (entry.ordinality - 1)::INTEGER
          FROM jsonb_array_elements_text(p_payload->'keepAttachmentIds')
            WITH ORDINALITY AS entry(value, ordinality)
          WHERE att.id = entry.value::BIGINT
            AND att.assignment_id = v_assignment_id;
        ELSE
          SELECT count(*)::INTEGER INTO v_keep_count
          FROM assignment_attachments
          WHERE assignment_id = v_assignment_id;
        END IF;

        IF p_payload ? 'attachmentUploadKeys' THEN
          IF jsonb_typeof(p_payload->'attachmentUploadKeys') <> 'array' THEN
            RAISE EXCEPTION 'INVALID_ATTACHMENTS';
          END IF;
          WITH claimed AS (
            UPDATE assignment_attachments att
               SET assignment_id = v_assignment_id,
                   position = (v_keep_count + entry.ordinality - 1)::INTEGER,
                   expires_at = 0
              FROM jsonb_array_elements_text(p_payload->'attachmentUploadKeys')
                WITH ORDINALITY AS entry(value, ordinality)
             WHERE att.upload_key = entry.value
               AND att.assignment_id IS NULL
               AND att.expires_at > v_now
            RETURNING att.file_size
          )
          SELECT count(*)::INTEGER INTO v_claimed_count
          FROM claimed;
          IF v_claimed_count <> jsonb_array_length(p_payload->'attachmentUploadKeys') THEN
            RAISE EXCEPTION 'INVALID_ATTACHMENTS';
          END IF;
        END IF;

        SELECT count(*)::INTEGER, COALESCE(sum(file_size), 0)::BIGINT
        INTO v_total_count, v_total_bytes
        FROM assignment_attachments
        WHERE assignment_id = v_assignment_id;
        IF v_total_count > 9 THEN
          RAISE EXCEPTION 'INVALID_ATTACHMENTS';
        END IF;
        IF v_total_bytes > 41943040 THEN
          RAISE EXCEPTION 'ATTACHMENTS_TOO_LARGE';
        END IF;
      END IF;

      UPDATE submissions s
      SET is_late = s.submitted_at > a.due_at
      FROM assignments a
      WHERE s.assignment_id = a.id AND a.id = v_assignment_id;

      RETURN homework_assignment_json(v_assignment_id);

    ELSE RAISE EXCEPTION 'Unsupported homework assignment edit operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_assignment_edit_operation(TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_assignment_edit_operation(TEXT, JSONB) TO service_role;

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
     OR p_secret IS NULL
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
    'update_assignment'
  ) THEN
    v_result := public.homework_assignment_edit_operation(p_operation, p_payload);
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
