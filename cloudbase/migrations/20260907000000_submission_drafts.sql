CREATE TABLE submission_drafts (
  id TEXT PRIMARY KEY,
  student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  assignment_id BIGINT NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'completed', 'abandoned')),
  completion_key TEXT,
  completed_submission_id BIGINT REFERENCES submissions(id) ON DELETE SET NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL
);

CREATE UNIQUE INDEX idx_submission_drafts_active_assignment
  ON submission_drafts(student_id, assignment_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX idx_submission_drafts_completion_key
  ON submission_drafts(student_id, completion_key)
  WHERE completion_key IS NOT NULL;

CREATE INDEX idx_submission_drafts_expires
  ON submission_drafts(status, expires_at);

CREATE TABLE submission_draft_images (
  id BIGSERIAL PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES submission_drafts(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 11),
  upload_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size BIGINT NOT NULL CHECK (file_size > 0),
  thumbnail_key TEXT NOT NULL UNIQUE,
  thumbnail_size BIGINT NOT NULL CHECK (thumbnail_size > 0),
  created_at BIGINT NOT NULL
);

CREATE UNIQUE INDEX idx_submission_draft_images_position
  ON submission_draft_images(draft_id, position);

CREATE UNIQUE INDEX idx_submission_draft_images_upload_key
  ON submission_draft_images(draft_id, upload_key);

CREATE OR REPLACE FUNCTION homework_submission_draft_image_json(p_image_id BIGINT)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', i.id,
    'position', i.position,
    'uploadKey', i.upload_key,
    'objectKey', i.object_key,
    'contentType', i.content_type,
    'fileSize', i.file_size,
    'thumbnailObjectKey', i.thumbnail_key,
    'thumbnailSize', i.thumbnail_size,
    'createdAt', i.created_at
  )
  FROM submission_draft_images i
  WHERE i.id = p_image_id;
$$;

CREATE OR REPLACE FUNCTION homework_submission_draft_json(p_draft_id TEXT)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', d.id,
    'studentId', d.student_id,
    'assignmentId', d.assignment_id,
    'status', d.status,
    'completionKey', d.completion_key,
    'completedSubmissionId', d.completed_submission_id,
    'createdAt', d.created_at,
    'updatedAt', d.updated_at,
    'expiresAt', d.expires_at,
    'images', COALESCE((
      SELECT jsonb_agg(homework_submission_draft_image_json(i.id) ORDER BY i.position, i.id)
      FROM submission_draft_images i
      WHERE i.draft_id = d.id
    ), '[]'::jsonb)
  )
  FROM submission_drafts d
  WHERE d.id = p_draft_id;
$$;

CREATE OR REPLACE FUNCTION homework_submission_draft_operation(
  p_operation TEXT,
  p_payload JSONB DEFAULT '{}'::jsonb
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now BIGINT;
  v_draft_id TEXT;
  v_student_id BIGINT;
  v_assignment_id BIGINT;
  v_submission_id BIGINT;
  v_image_id BIGINT;
  v_due_at BIGINT;
  v_status TEXT;
  v_completion_key TEXT;
  v_completed_submission_id BIGINT;
  v_expires_at BIGINT;
  v_image_count INTEGER;
  v_min_position INTEGER;
  v_max_position INTEGER;
  v_prior JSONB;
  v_first JSONB;
BEGIN
  v_draft_id := p_payload->>'draftId';
  v_student_id := NULLIF(p_payload->>'studentId', '')::BIGINT;

  CASE p_operation
    WHEN 'create_or_resume_submission_draft' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      v_now := (p_payload->>'createdAt')::BIGINT;

      SELECT d.id, d.expires_at INTO v_draft_id, v_expires_at
      FROM submission_drafts d
      WHERE d.student_id = v_student_id
        AND d.assignment_id = v_assignment_id
        AND d.status = 'active'
      FOR UPDATE;

      IF FOUND AND v_expires_at > v_now THEN
        RETURN homework_submission_draft_json(v_draft_id);
      END IF;

      IF FOUND THEN
        INSERT INTO image_deletion_queue (object_key, queued_at)
        SELECT key, v_now
        FROM (
          SELECT i.object_key AS key FROM submission_draft_images i WHERE i.draft_id = v_draft_id
          UNION
          SELECT i.thumbnail_key AS key FROM submission_draft_images i WHERE i.draft_id = v_draft_id
        ) keys
        ON CONFLICT (object_key) DO NOTHING;
        UPDATE submission_drafts
        SET status = 'abandoned', updated_at = v_now
        WHERE id = v_draft_id AND status = 'active';
        DELETE FROM submission_draft_images WHERE draft_id = v_draft_id;
      END IF;

      IF NOT EXISTS (
        SELECT 1
        FROM assignments a
        JOIN assignment_targets t ON t.assignment_id = a.id
        WHERE a.id = v_assignment_id
          AND t.student_id = v_student_id
          AND a.status = 'published'
      ) THEN
        RETURN to_jsonb('SUBMISSION_NOT_ELIGIBLE'::TEXT);
      END IF;

      v_draft_id := p_payload->>'id';
      INSERT INTO submission_drafts (
        id, student_id, assignment_id, status, created_at, updated_at, expires_at
      ) VALUES (
        v_draft_id, v_student_id, v_assignment_id, 'active', v_now, v_now,
        (p_payload->>'expiresAt')::BIGINT
      )
      ON CONFLICT (student_id, assignment_id) WHERE status = 'active'
      DO UPDATE SET updated_at = submission_drafts.updated_at
      RETURNING id INTO v_draft_id;
      RETURN homework_submission_draft_json(v_draft_id);

    WHEN 'submission_draft_by_id' THEN
      IF NOT EXISTS (
        SELECT 1 FROM submission_drafts d
        WHERE d.id = v_draft_id AND d.student_id = v_student_id AND d.status = 'active'
      ) THEN
        RETURN NULL;
      END IF;
      RETURN homework_submission_draft_json(v_draft_id);

    WHEN 'add_submission_draft_image' THEN
      v_now := (p_payload->>'createdAt')::BIGINT;
      PERFORM d.id FROM submission_drafts d
      WHERE d.id = v_draft_id
        AND d.student_id = v_student_id
        AND d.status = 'active'
        AND d.expires_at > v_now
      FOR UPDATE;
      IF NOT FOUND THEN RETURN to_jsonb('DRAFT_NOT_FOUND'::TEXT); END IF;

      INSERT INTO submission_draft_images (
        draft_id, position, upload_key, object_key, content_type, file_size,
        thumbnail_key, thumbnail_size, created_at
      ) VALUES (
        v_draft_id,
        (p_payload->>'position')::INTEGER,
        p_payload->>'uploadKey',
        p_payload->>'objectKey',
        p_payload->>'contentType',
        (p_payload->>'fileSize')::BIGINT,
        p_payload->>'thumbnailObjectKey',
        (p_payload->>'thumbnailSize')::BIGINT,
        v_now
      )
      ON CONFLICT (draft_id, upload_key) DO UPDATE
      SET upload_key = EXCLUDED.upload_key
      RETURNING id INTO v_image_id;
      UPDATE submission_drafts SET updated_at = v_now WHERE id = v_draft_id;
      RETURN homework_submission_draft_image_json(v_image_id);

    WHEN 'remove_submission_draft_image' THEN
      v_now := (p_payload->>'removedAt')::BIGINT;
      SELECT jsonb_build_array(i.object_key, i.thumbnail_key) INTO v_prior
      FROM submission_draft_images i
      JOIN submission_drafts d ON d.id = i.draft_id
      WHERE i.id = (p_payload->>'imageId')::BIGINT
        AND i.draft_id = v_draft_id
        AND d.student_id = v_student_id
        AND d.status = 'active'
      FOR UPDATE OF d;
      IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
      DELETE FROM submission_draft_images
      WHERE id = (p_payload->>'imageId')::BIGINT AND draft_id = v_draft_id;
      UPDATE submission_drafts SET updated_at = v_now WHERE id = v_draft_id;
      RETURN v_prior;

    WHEN 'abandon_submission_draft' THEN
      v_now := (p_payload->>'abandonedAt')::BIGINT;
      PERFORM d.id FROM submission_drafts d
      WHERE d.id = v_draft_id AND d.student_id = v_student_id AND d.status = 'active'
      FOR UPDATE;
      IF NOT FOUND THEN RETURN '[]'::jsonb; END IF;
      SELECT COALESCE(jsonb_agg(key ORDER BY key), '[]'::jsonb) INTO v_prior
      FROM (
        SELECT i.object_key AS key FROM submission_draft_images i WHERE i.draft_id = v_draft_id
        UNION
        SELECT i.thumbnail_key AS key FROM submission_draft_images i WHERE i.draft_id = v_draft_id
      ) keys;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT value, v_now FROM jsonb_array_elements_text(v_prior)
      ON CONFLICT (object_key) DO NOTHING;
      UPDATE submission_drafts
      SET status = 'abandoned', updated_at = v_now
      WHERE id = v_draft_id AND status = 'active';
      DELETE FROM submission_draft_images WHERE draft_id = v_draft_id;
      RETURN v_prior;

    WHEN 'complete_submission_draft' THEN
      v_now := (p_payload->>'submittedAt')::BIGINT;
      SELECT d.assignment_id, d.status, d.completion_key,
             d.completed_submission_id, d.expires_at
      INTO v_assignment_id, v_status, v_completion_key,
           v_completed_submission_id, v_expires_at
      FROM submission_drafts d
      WHERE d.id = v_draft_id AND d.student_id = v_student_id
      FOR UPDATE;
      IF NOT FOUND THEN RETURN to_jsonb('DRAFT_NOT_FOUND'::TEXT); END IF;

      IF v_status = 'completed' THEN
        IF v_completion_key IS DISTINCT FROM p_payload->>'completionKey'
           OR v_completed_submission_id IS NULL THEN
          RETURN to_jsonb('DRAFT_COMPLETION_CONFLICT'::TEXT);
        END IF;
        RETURN homework_submission_json(v_completed_submission_id)
          || jsonb_build_object('obsoleteObjectKeys', '[]'::jsonb);
      END IF;
      IF v_status <> 'active' THEN RETURN to_jsonb('DRAFT_NOT_FOUND'::TEXT); END IF;
      IF v_expires_at <= v_now THEN RETURN to_jsonb('DRAFT_EXPIRED'::TEXT); END IF;

      SELECT count(*)::INTEGER, min(i.position), max(i.position)
      INTO v_image_count, v_min_position, v_max_position
      FROM submission_draft_images i WHERE i.draft_id = v_draft_id;
      IF v_image_count NOT BETWEEN 1 AND 12
         OR v_min_position <> 0
         OR v_max_position <> v_image_count - 1 THEN
        RETURN to_jsonb('DRAFT_IMAGES_INVALID'::TEXT);
      END IF;

      SELECT a.due_at INTO v_due_at
      FROM assignments a
      JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = v_assignment_id
        AND t.student_id = v_student_id
        AND a.status = 'published'
      FOR UPDATE OF a;
      IF NOT FOUND THEN RETURN to_jsonb('SUBMISSION_NOT_ELIGIBLE'::TEXT); END IF;

      IF jsonb_typeof(COALESCE(p_payload->'answers', '[]'::jsonb)) <> 'array'
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(COALESCE(p_payload->'answers', '[]'::jsonb)) entry
           LEFT JOIN assignment_questions q ON q.id = (entry->>'questionId')::BIGINT
           WHERE q.id IS NULL OR q.assignment_id <> v_assignment_id
         ) THEN
        RAISE EXCEPTION 'INVALID_SUBMISSION_ANSWERS';
      END IF;

      SELECT COALESCE(jsonb_agg(object_key), '[]'::jsonb) INTO v_prior
      FROM (
        SELECT s.object_key
        FROM submissions s
        WHERE s.assignment_id = v_assignment_id AND s.student_id = v_student_id
        UNION
        SELECT i.object_key
        FROM submission_images i
        JOIN submissions s ON s.id = i.submission_id
        WHERE s.assignment_id = v_assignment_id AND s.student_id = v_student_id
        UNION
        SELECT i.thumbnail_key AS object_key
        FROM submission_images i
        JOIN submissions s ON s.id = i.submission_id
        WHERE s.assignment_id = v_assignment_id AND s.student_id = v_student_id
          AND i.thumbnail_key IS NOT NULL
      ) prior;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT value, v_now FROM jsonb_array_elements_text(v_prior)
      ON CONFLICT (object_key) DO NOTHING;

      SELECT jsonb_build_object(
        'objectKey', i.object_key,
        'contentType', i.content_type,
        'fileSize', i.file_size
      ) INTO v_first
      FROM submission_draft_images i
      WHERE i.draft_id = v_draft_id
      ORDER BY i.position LIMIT 1;

      INSERT INTO submissions (
        assignment_id, student_id, object_key, content_type, file_size,
        version, submitted_at, is_late
      ) VALUES (
        v_assignment_id, v_student_id, v_first->>'objectKey',
        v_first->>'contentType', (v_first->>'fileSize')::BIGINT,
        1, v_now, v_now > v_due_at
      )
      ON CONFLICT (assignment_id, student_id) DO UPDATE SET
        object_key = EXCLUDED.object_key,
        content_type = EXCLUDED.content_type,
        file_size = EXCLUDED.file_size,
        version = submissions.version + 1,
        submitted_at = EXCLUDED.submitted_at,
        is_late = EXCLUDED.is_late
      RETURNING id INTO v_submission_id;

      DELETE FROM submission_images WHERE submission_id = v_submission_id;
      INSERT INTO submission_images (
        submission_id, object_key, content_type, file_size,
        thumbnail_key, thumbnail_size, position, created_at
      )
      SELECT v_submission_id, i.object_key, i.content_type, i.file_size,
             i.thumbnail_key, i.thumbnail_size, i.position, v_now
      FROM submission_draft_images i
      WHERE i.draft_id = v_draft_id
      ORDER BY i.position;

      DELETE FROM submission_answers WHERE submission_id = v_submission_id;
      INSERT INTO submission_answers (submission_id, question_id, answer, updated_at)
      SELECT v_submission_id, (entry->>'questionId')::BIGINT, entry->>'answer', v_now
      FROM jsonb_array_elements(COALESCE(p_payload->'answers', '[]'::jsonb)) entry;

      UPDATE submission_drafts
      SET status = 'completed',
          completion_key = p_payload->>'completionKey',
          completed_submission_id = v_submission_id,
          updated_at = v_now
      WHERE id = v_draft_id AND student_id = v_student_id AND status = 'active';
      DELETE FROM submission_draft_images WHERE draft_id = v_draft_id;
      RETURN homework_submission_json(v_submission_id)
        || jsonb_build_object('obsoleteObjectKeys', v_prior);

    WHEN 'expire_submission_drafts' THEN
      v_now := (p_payload->>'now')::BIGINT;
      WITH expired AS (
        SELECT d.id
        FROM submission_drafts d
        WHERE d.status = 'active' AND d.expires_at <= v_now
        ORDER BY d.expires_at, d.id
        LIMIT LEAST(GREATEST(COALESCE((p_payload->>'limit')::INTEGER, 20), 1), 500)
        FOR UPDATE SKIP LOCKED
      ), keys AS (
        SELECT i.object_key AS key
        FROM submission_draft_images i JOIN expired e ON e.id = i.draft_id
        UNION
        SELECT i.thumbnail_key AS key
        FROM submission_draft_images i JOIN expired e ON e.id = i.draft_id
      )
      SELECT COALESCE(jsonb_agg(key ORDER BY key), '[]'::jsonb) INTO v_prior FROM keys;

      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT value, v_now FROM jsonb_array_elements_text(v_prior)
      ON CONFLICT (object_key) DO NOTHING;
      UPDATE submission_drafts
      SET status = 'abandoned', updated_at = v_now
      WHERE status = 'active' AND expires_at <= v_now
        AND id IN (
          SELECT d.id FROM submission_drafts d
          WHERE d.status = 'active' AND d.expires_at <= v_now
          ORDER BY d.expires_at, d.id
          LIMIT LEAST(GREATEST(COALESCE((p_payload->>'limit')::INTEGER, 20), 1), 500)
        );
      DELETE FROM submission_draft_images i
      WHERE i.draft_id IN (
        SELECT d.id FROM submission_drafts d
        WHERE d.status = 'abandoned' AND d.updated_at = v_now
      );
      RETURN v_prior;

    ELSE
      RAISE EXCEPTION 'Unsupported homework submission draft operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_submission_draft_operation(TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_submission_draft_operation(TEXT, JSONB) TO service_role;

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
