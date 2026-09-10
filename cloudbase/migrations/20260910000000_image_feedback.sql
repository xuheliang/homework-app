-- 图片批注：新增 submission_image_feedback 表（整组照片一条批注），
-- 并扩展 homework_submission_json / homework_classroom_operation：
-- 保存批注接收 imageComment，反馈读取与提醒 UNION 纳入新表。
CREATE TABLE submission_image_feedback (
  submission_id BIGINT PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
  comment TEXT NOT NULL CHECK (char_length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at BIGINT NOT NULL
);

CREATE INDEX idx_image_feedback_updated
  ON submission_image_feedback(updated_at, submission_id);

CREATE OR REPLACE FUNCTION homework_submission_json(p_submission_id BIGINT)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', s.id,
    'assignmentId', s.assignment_id,
    'studentId', s.student_id,
    'objectKey', s.object_key,
    'contentType', s.content_type,
    'fileSize', s.file_size,
    'version', s.version,
    'submittedAt', s.submitted_at,
    'isLate', s.is_late,
    'images', COALESCE((
      SELECT jsonb_agg(homework_image_json(i.id) ORDER BY i.position)
      FROM submission_images i
      WHERE i.submission_id = s.id
    ), '[]'::jsonb),
    'answers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'questionId', a.question_id,
        'answer', a.answer,
        'updatedAt', a.updated_at
      ) ORDER BY q.position)
      FROM submission_answers a
      JOIN assignment_questions q ON q.id = a.question_id
      WHERE a.submission_id = s.id
    ), '[]'::jsonb),
    'feedback', CASE WHEN
      EXISTS (SELECT 1 FROM submission_feedback f WHERE f.submission_id = s.id)
      OR EXISTS (SELECT 1 FROM submission_answer_feedback f WHERE f.submission_id = s.id)
      OR EXISTS (SELECT 1 FROM submission_image_feedback f WHERE f.submission_id = s.id)
    THEN jsonb_build_object(
      'overallComment', COALESCE((
        SELECT f.comment FROM submission_feedback f WHERE f.submission_id = s.id
      ), ''),
      'imageComment', COALESCE((
        SELECT f.comment FROM submission_image_feedback f WHERE f.submission_id = s.id
      ), ''),
      'questionComments', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'questionId', f.question_id,
          'comment', f.comment,
          'reviewedVersion', f.reviewed_version,
          'updatedAt', f.updated_at
        ) ORDER BY q.position)
        FROM submission_answer_feedback f
        JOIN assignment_questions q ON q.id = f.question_id
        WHERE f.submission_id = s.id
      ), '[]'::jsonb),
      'reviewedVersion', COALESCE(
        (SELECT f.reviewed_version FROM submission_feedback f WHERE f.submission_id = s.id),
        (SELECT f.reviewed_version FROM submission_answer_feedback f
          WHERE f.submission_id = s.id ORDER BY f.updated_at DESC LIMIT 1),
        (SELECT f.reviewed_version FROM submission_image_feedback f
          WHERE f.submission_id = s.id)
      ),
      'updatedAt', GREATEST(
        COALESCE((SELECT f.updated_at FROM submission_feedback f WHERE f.submission_id = s.id), 0),
        COALESCE((SELECT max(f.updated_at) FROM submission_answer_feedback f
          WHERE f.submission_id = s.id), 0),
        COALESCE((SELECT max(f.updated_at) FROM submission_image_feedback f
          WHERE f.submission_id = s.id), 0)
      ),
      'isStale', COALESCE(
        (SELECT f.reviewed_version FROM submission_feedback f WHERE f.submission_id = s.id),
        (SELECT f.reviewed_version FROM submission_answer_feedback f
          WHERE f.submission_id = s.id ORDER BY f.updated_at DESC LIMIT 1),
        (SELECT f.reviewed_version FROM submission_image_feedback f
          WHERE f.submission_id = s.id)
      ) < s.version
    ) ELSE NULL END
  )
  FROM submissions s
  WHERE s.id = p_submission_id;
$$;

CREATE OR REPLACE FUNCTION homework_classroom_operation(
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
  v_id BIGINT;
  v_count INTEGER;
  v_submitted INTEGER;
  v_added INTEGER;
  v_version INTEGER;
  v_assignment_id BIGINT;
  v_class_id BIGINT;
  v_student_id BIGINT;
  v_submission_id BIGINT;
  v_due_at BIGINT;
  v_preview JSONB;
  v_item JSONB;
  v_first JSONB;
  v_prior JSONB;
  v_status TEXT;
BEGIN
  CASE p_operation
    WHEN 'delete_student' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT keys.object_key, v_now
      FROM (
        SELECT i.object_key
        FROM submission_images i JOIN submissions s ON s.id = i.submission_id
        WHERE s.student_id = v_student_id
        UNION
        SELECT i.thumbnail_key
        FROM submission_images i JOIN submissions s ON s.id = i.submission_id
        WHERE s.student_id = v_student_id AND i.thumbnail_key IS NOT NULL
        UNION
        SELECT s.object_key FROM submissions s WHERE s.student_id = v_student_id
      ) keys
      ON CONFLICT (object_key) DO NOTHING;
      DELETE FROM students WHERE id = v_student_id;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      RETURN to_jsonb(v_count > 0);

    WHEN 'clear_students' THEN
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT keys.object_key, v_now
      FROM (
        SELECT i.object_key FROM submission_images i
        UNION
        SELECT i.thumbnail_key FROM submission_images i WHERE i.thumbnail_key IS NOT NULL
        UNION
        SELECT s.object_key FROM submissions s
      ) keys
      ON CONFLICT (object_key) DO NOTHING;
      DELETE FROM students;
      RETURN 'true'::jsonb;

    WHEN 'discard_referenced_queued_image_keys' THEN
      DELETE FROM image_deletion_queue q
      WHERE q.object_key IN (SELECT jsonb_array_elements_text(p_payload->'keys'))
        AND (
          EXISTS (SELECT 1 FROM submissions s WHERE s.object_key = q.object_key)
          OR EXISTS (SELECT 1 FROM submission_images i WHERE i.object_key = q.object_key)
          OR EXISTS (SELECT 1 FROM submission_images i WHERE i.thumbnail_key = q.object_key)
        );
      RETURN COALESCE((
        SELECT jsonb_agg(q.object_key ORDER BY q.queued_at, q.object_key)
        FROM image_deletion_queue q
        WHERE q.object_key IN (SELECT jsonb_array_elements_text(p_payload->'keys'))
          AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.object_key = q.object_key)
          AND NOT EXISTS (SELECT 1 FROM submission_images i WHERE i.object_key = q.object_key)
          AND NOT EXISTS (SELECT 1 FROM submission_images i WHERE i.thumbnail_key = q.object_key)
      ), '[]'::jsonb);

    WHEN 'delete_archived_assignment' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      SELECT status INTO v_status FROM assignments WHERE id = v_assignment_id FOR UPDATE;
      IF NOT FOUND THEN RETURN to_jsonb('NOT_FOUND'::TEXT); END IF;
      IF v_status <> 'archived' THEN RETURN to_jsonb('INVALID_STATE'::TEXT); END IF;
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT keys.object_key, v_now
      FROM (
        SELECT i.object_key
        FROM submission_images i JOIN submissions s ON s.id = i.submission_id
        WHERE s.assignment_id = v_assignment_id
        UNION
        SELECT i.thumbnail_key
        FROM submission_images i JOIN submissions s ON s.id = i.submission_id
        WHERE s.assignment_id = v_assignment_id AND i.thumbnail_key IS NOT NULL
        UNION
        SELECT s.object_key FROM submissions s WHERE s.assignment_id = v_assignment_id
      ) keys
      ON CONFLICT (object_key) DO NOTHING;
      DELETE FROM assignments WHERE id = v_assignment_id AND status = 'archived';
      RETURN to_jsonb('DELETED'::TEXT);

    WHEN 'preview_monthly_cleanup' THEN
      RETURN jsonb_build_object(
        'month', p_payload->>'month',
        'assignments', (SELECT count(*) FROM assignments a
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT),
        'targets', (SELECT count(*) FROM assignment_targets t
          JOIN assignments a ON a.id = t.assignment_id
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT),
        'submissions', (SELECT count(*) FROM submissions s
          JOIN assignments a ON a.id = s.assignment_id
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT),
        'originals', (SELECT count(*) FROM submission_images i
          JOIN submissions s ON s.id = i.submission_id
          JOIN assignments a ON a.id = s.assignment_id
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT),
        'thumbnails', (SELECT count(*) FROM submission_images i
          JOIN submissions s ON s.id = i.submission_id
          JOIN assignments a ON a.id = s.assignment_id
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT
            AND i.thumbnail_key IS NOT NULL),
        'bytes', (SELECT COALESCE(sum(i.file_size + COALESCE(i.thumbnail_size, 0)), 0)
          FROM submission_images i
          JOIN submissions s ON s.id = i.submission_id
          JOIN assignments a ON a.id = s.assignment_id
          WHERE a.due_at >= (p_payload->>'start')::BIGINT
            AND a.due_at < (p_payload->>'end')::BIGINT)
      );

    WHEN 'delete_monthly_assignments' THEN
      v_preview := homework_classroom_operation('preview_monthly_cleanup', p_payload);
      IF v_preview IS DISTINCT FROM p_payload->'expected' THEN
        RETURN to_jsonb('PREVIEW_CHANGED'::TEXT);
      END IF;
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO image_deletion_queue (object_key, queued_at)
      SELECT keys.object_key, v_now
      FROM (
        SELECT i.object_key
        FROM submission_images i
        JOIN submissions s ON s.id = i.submission_id
        JOIN assignments a ON a.id = s.assignment_id
        WHERE a.due_at >= (p_payload->>'start')::BIGINT
          AND a.due_at < (p_payload->>'end')::BIGINT
        UNION
        SELECT i.thumbnail_key
        FROM submission_images i
        JOIN submissions s ON s.id = i.submission_id
        JOIN assignments a ON a.id = s.assignment_id
        WHERE a.due_at >= (p_payload->>'start')::BIGINT
          AND a.due_at < (p_payload->>'end')::BIGINT
          AND i.thumbnail_key IS NOT NULL
        UNION
        SELECT s.object_key
        FROM submissions s JOIN assignments a ON a.id = s.assignment_id
        WHERE a.due_at >= (p_payload->>'start')::BIGINT
          AND a.due_at < (p_payload->>'end')::BIGINT
      ) keys
      ON CONFLICT (object_key) DO NOTHING;
      DELETE FROM assignments a
      WHERE a.due_at >= (p_payload->>'start')::BIGINT
        AND a.due_at < (p_payload->>'end')::BIGINT;
      RETURN v_preview;

    WHEN 'list_classes' THEN
      RETURN COALESCE((
        SELECT jsonb_agg(homework_class_json(c.id) ORDER BY c.created_at, c.id)
        FROM classes c
      ), '[]'::jsonb);

    WHEN 'create_class' THEN
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO classes (name, created_at, updated_at)
      VALUES (p_payload->>'name', v_now, v_now)
      RETURNING id INTO v_id;
      RETURN homework_class_json(v_id);

    WHEN 'rename_class' THEN
      v_id := (p_payload->>'classId')::BIGINT;
      PERFORM id FROM classes WHERE id = v_id FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      UPDATE classes
      SET name = p_payload->>'name', updated_at = (p_payload->>'now')::BIGINT
      WHERE id = v_id;
      RETURN homework_class_json(v_id);

    WHEN 'delete_class' THEN
      v_id := (p_payload->>'classId')::BIGINT;
      PERFORM id FROM classes WHERE id = v_id FOR UPDATE;
      IF NOT FOUND THEN RETURN 'false'::jsonb; END IF;
      DELETE FROM classes WHERE id = v_id;
      RETURN 'true'::jsonb;

    WHEN 'move_student_to_class' THEN
      v_id := (p_payload->>'studentId')::BIGINT;
      v_class_id := NULLIF(p_payload->>'classId', '')::BIGINT;
      IF v_class_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM classes WHERE id = v_class_id
      ) THEN
        RETURN 'false'::jsonb;
      END IF;
      UPDATE students SET class_id = v_class_id WHERE id = v_id AND active;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      RETURN to_jsonb(v_count > 0);

    WHEN 'search_students' THEN
      RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', rows.id,
          'loginName', rows.login_name,
          'displayName', rows.display_name,
          'createdAt', rows.created_at,
          'classId', rows.class_id,
          'className', rows.class_name
        ) ORDER BY rows.login_name, rows.id)
        FROM (
          SELECT s.id, s.login_name, s.display_name, s.created_at,
                 s.class_id, c.name AS class_name
          FROM students s
          LEFT JOIN classes c ON c.id = s.class_id
          WHERE s.active
            AND (
              NOT (p_payload ? 'classId')
              OR (p_payload->'classId' = 'null'::jsonb AND s.class_id IS NULL)
              OR (p_payload->'classId' <> 'null'::jsonb
                  AND s.class_id = (p_payload->>'classId')::BIGINT)
            )
            AND (
              COALESCE(btrim(p_payload->>'query'), '') = ''
              OR s.login_name ILIKE '%' || btrim(p_payload->>'query') || '%'
              OR s.display_name ILIKE '%' || btrim(p_payload->>'query') || '%'
            )
          ORDER BY s.login_name, s.id
          LIMIT LEAST(GREATEST(COALESCE((p_payload->>'limit')::INTEGER, 20), 1), 500)
        ) rows
      ), '[]'::jsonb);

    WHEN 'resolve_assignment_targets' THEN
      RETURN COALESCE((
        SELECT jsonb_agg(s.id ORDER BY s.login_name, s.id)
        FROM students s
        WHERE s.active
          AND (
            s.class_id IN (
              SELECT value::BIGINT
              FROM jsonb_array_elements_text(COALESCE(p_payload->'classIds', '[]'::jsonb))
            )
            OR s.id IN (
              SELECT value::BIGINT
              FROM jsonb_array_elements_text(COALESCE(p_payload->'includeStudentIds', '[]'::jsonb))
            )
          )
          AND s.id NOT IN (
            SELECT value::BIGINT
            FROM jsonb_array_elements_text(COALESCE(p_payload->'excludeStudentIds', '[]'::jsonb))
          )
      ), '[]'::jsonb);

    WHEN 'create_assignment' THEN
      SELECT count(DISTINCT s.id)::INTEGER INTO v_count
      FROM students s
      WHERE s.active
        AND s.id IN (
          SELECT value::BIGINT FROM jsonb_array_elements_text(p_payload->'studentIds')
        );
      IF v_count <> jsonb_array_length(p_payload->'studentIds') THEN
        RAISE EXCEPTION 'INVALID_TARGETS';
      END IF;
      v_now := (p_payload->>'now')::BIGINT;
      INSERT INTO assignments (
        content, due_at, created_at, updated_at, status_changed_at
      ) VALUES (
        p_payload->>'content', (p_payload->>'dueAt')::BIGINT, v_now, v_now, v_now
      ) RETURNING id INTO v_assignment_id;
      INSERT INTO assignment_targets (
        assignment_id, student_id, created_at, class_id_at_publish
      )
      SELECT v_assignment_id, s.id, v_now, s.class_id
      FROM students s
      WHERE s.id IN (
        SELECT value::BIGINT FROM jsonb_array_elements_text(p_payload->'studentIds')
      );
      INSERT INTO assignment_questions (
        assignment_id, position, prompt, required, max_chars
      )
      SELECT
        v_assignment_id,
        (entry.ordinality - 1)::INTEGER,
        entry.item->>'prompt',
        (entry.item->>'required')::BOOLEAN,
        (entry.item->>'maxChars')::INTEGER
      FROM jsonb_array_elements(COALESCE(p_payload->'questions', '[]'::jsonb))
        WITH ORDINALITY AS entry(item, ordinality);
      RETURN homework_assignment_json(v_assignment_id);

    WHEN 'assignment_status' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      IF NOT EXISTS (SELECT 1 FROM assignments WHERE id = v_assignment_id) THEN
        RETURN NULL;
      END IF;
      SELECT count(*)::INTEGER, count(s.id)::INTEGER
      INTO v_count, v_submitted
      FROM assignment_targets t
      LEFT JOIN submissions s
        ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
      WHERE t.assignment_id = v_assignment_id;
      RETURN jsonb_build_object(
        'assignment', homework_assignment_json(v_assignment_id),
        'summary', jsonb_build_object(
          'total', v_count,
          'submitted', v_submitted,
          'missing', v_count - v_submitted
        ),
        'students', COALESCE((
          SELECT jsonb_agg(
            jsonb_build_object(
              'id', st.id,
              'name', st.display_name,
              'classId', t.class_id_at_publish,
              'className', c.name,
              'status', CASE WHEN s.id IS NULL THEN 'missing' ELSE 'submitted' END
            ) || CASE WHEN s.id IS NULL THEN '{}'::jsonb ELSE
              jsonb_build_object('submission', homework_submission_json(s.id)) END
            ORDER BY st.login_name
          )
          FROM assignment_targets t
          JOIN students st ON st.id = t.student_id
          LEFT JOIN classes c ON c.id = t.class_id_at_publish
          LEFT JOIN submissions s
            ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
          WHERE t.assignment_id = v_assignment_id
        ), '[]'::jsonb)
      );

    WHEN 'target_assignment' THEN
      SELECT jsonb_build_object(
        'dueAt', a.due_at,
        'status', a.status,
        'questions', homework_assignment_json(a.id)->'questions'
      ) INTO v_preview
      FROM assignments a
      JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = (p_payload->>'assignmentId')::BIGINT
        AND t.student_id = (p_payload->>'studentId')::BIGINT;
      RETURN v_preview;

    WHEN 'save_submission_with_images' THEN
      v_assignment_id := (p_payload->>'assignmentId')::BIGINT;
      v_student_id := (p_payload->>'studentId')::BIGINT;
      v_now := (p_payload->>'submittedAt')::BIGINT;
      IF jsonb_typeof(p_payload->'images') <> 'array'
         OR jsonb_array_length(p_payload->'images') NOT BETWEEN 1 AND 12 THEN
        RAISE EXCEPTION 'INVALID_SUBMISSION_IMAGES';
      END IF;
      IF jsonb_typeof(COALESCE(p_payload->'answers', '[]'::jsonb)) <> 'array'
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(COALESCE(p_payload->'answers', '[]'::jsonb)) entry
           LEFT JOIN assignment_questions q
             ON q.id = (entry->>'questionId')::BIGINT
           WHERE q.id IS NULL OR q.assignment_id <> v_assignment_id
         ) THEN
        RAISE EXCEPTION 'INVALID_SUBMISSION_ANSWERS';
      END IF;
      SELECT a.due_at INTO v_due_at
      FROM assignments a
      JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = v_assignment_id AND t.student_id = v_student_id
        AND a.status = 'published'
      FOR UPDATE OF a;
      IF NOT FOUND THEN RETURN to_jsonb('SUBMISSION_NOT_ELIGIBLE'::TEXT); END IF;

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

      v_first := (p_payload->'images')->0;
      INSERT INTO submissions (
        assignment_id, student_id, object_key, content_type, file_size,
        version, submitted_at, is_late
      ) VALUES (
        v_assignment_id,
        v_student_id,
        v_first->>'objectKey',
        v_first->>'contentType',
        (v_first->>'fileSize')::BIGINT,
        1,
        v_now,
        v_now > v_due_at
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
      SELECT
        v_submission_id,
        entry.item->>'objectKey',
        entry.item->>'contentType',
        (entry.item->>'fileSize')::BIGINT,
        entry.item->>'thumbnailObjectKey',
        (entry.item->>'thumbnailSize')::BIGINT,
        (entry.ordinality - 1)::INTEGER,
        v_now
      FROM jsonb_array_elements(p_payload->'images')
        WITH ORDINALITY AS entry(item, ordinality);
      DELETE FROM submission_answers WHERE submission_id = v_submission_id;
      INSERT INTO submission_answers (submission_id, question_id, answer, updated_at)
      SELECT
        v_submission_id,
        (entry->>'questionId')::BIGINT,
        entry->>'answer',
        v_now
      FROM jsonb_array_elements(COALESCE(p_payload->'answers', '[]'::jsonb)) entry;
      RETURN homework_submission_json(v_submission_id)
        || jsonb_build_object('obsoleteObjectKeys', v_prior);

    WHEN 'save_submission_feedback' THEN
      v_submission_id := (p_payload->>'submissionId')::BIGINT;
      SELECT s.assignment_id, s.version INTO v_assignment_id, v_version
      FROM submissions s
      WHERE s.id = v_submission_id
      FOR UPDATE;
      IF NOT FOUND THEN RETURN to_jsonb('SUBMISSION_NOT_FOUND'::TEXT); END IF;
      IF v_version <> (p_payload->>'expectedVersion')::INTEGER THEN
        RETURN to_jsonb('SUBMISSION_VERSION_CONFLICT'::TEXT);
      END IF;
      IF jsonb_typeof(COALESCE(p_payload->'questionComments', '[]'::jsonb)) <> 'array'
         OR EXISTS (
           SELECT 1
           FROM jsonb_array_elements(COALESCE(p_payload->'questionComments', '[]'::jsonb)) entry
           LEFT JOIN assignment_questions q
             ON q.id = (entry->>'questionId')::BIGINT
           WHERE q.id IS NULL OR q.assignment_id <> v_assignment_id
         ) THEN
        RETURN to_jsonb('INVALID_FEEDBACK_QUESTIONS'::TEXT);
      END IF;

      DELETE FROM submission_feedback WHERE submission_id = v_submission_id;
      IF COALESCE(btrim(p_payload->>'overallComment'), '') <> '' THEN
        INSERT INTO submission_feedback (
          submission_id, comment, reviewed_version, updated_at
        ) VALUES (
          v_submission_id,
          btrim(p_payload->>'overallComment'),
          v_version,
          (p_payload->>'updatedAt')::BIGINT
        );
      END IF;
      DELETE FROM submission_image_feedback WHERE submission_id = v_submission_id;
      IF COALESCE(btrim(p_payload->>'imageComment'), '') <> '' THEN
        INSERT INTO submission_image_feedback (
          submission_id, comment, reviewed_version, updated_at
        ) VALUES (
          v_submission_id,
          btrim(p_payload->>'imageComment'),
          v_version,
          (p_payload->>'updatedAt')::BIGINT
        );
      END IF;
      DELETE FROM submission_answer_feedback WHERE submission_id = v_submission_id;
      INSERT INTO submission_answer_feedback (
        submission_id, question_id, comment, reviewed_version, updated_at
      )
      SELECT
        v_submission_id,
        (entry->>'questionId')::BIGINT,
        btrim(entry->>'comment'),
        v_version,
        (p_payload->>'updatedAt')::BIGINT
      FROM jsonb_array_elements(COALESCE(p_payload->'questionComments', '[]'::jsonb)) entry
      WHERE COALESCE(btrim(entry->>'comment'), '') <> '';
      RETURN homework_submission_json(v_submission_id)->'feedback';

    WHEN 'list_reminder_inputs' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'assignmentId', rows.assignment_id,
          'createdAt', rows.created_at,
          'dueAt', rows.due_at,
          'submissionVersion', rows.submission_version,
          'feedbackUpdatedAt', rows.feedback_updated_at,
          'feedbackReviewedVersion', rows.feedback_reviewed_version
        ) ORDER BY rows.created_at DESC, rows.assignment_id DESC)
        FROM (
          SELECT a.id AS assignment_id, a.created_at, a.due_at,
                 s.version AS submission_version,
                 feedback.updated_at AS feedback_updated_at,
                 feedback.reviewed_version AS feedback_reviewed_version
          FROM assignments a
          JOIN assignment_targets t ON t.assignment_id = a.id
          LEFT JOIN submissions s
            ON s.assignment_id = a.id AND s.student_id = t.student_id
          LEFT JOIN LATERAL (
            SELECT entry.updated_at, entry.reviewed_version
            FROM (
              SELECT f.updated_at, f.reviewed_version
              FROM submission_feedback f WHERE f.submission_id = s.id
              UNION ALL
              SELECT f.updated_at, f.reviewed_version
              FROM submission_answer_feedback f WHERE f.submission_id = s.id
              UNION ALL
              SELECT f.updated_at, f.reviewed_version
              FROM submission_image_feedback f WHERE f.submission_id = s.id
            ) entry
            ORDER BY entry.updated_at DESC LIMIT 1
          ) feedback ON true
          WHERE t.student_id = v_student_id AND a.status = 'published'
        ) rows
      ), '[]'::jsonb);

    WHEN 'list_reminder_reads' THEN
      v_student_id := (p_payload->>'studentId')::BIGINT;
      RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'assignmentId', r.assignment_id,
          'kind', r.kind,
          'sourceVersion', r.source_version
        ))
        FROM student_reminder_reads r WHERE r.student_id = v_student_id
      ), '[]'::jsonb);

    WHEN 'mark_reminder_read' THEN
      INSERT INTO student_reminder_reads (
        student_id, assignment_id, kind, source_version, read_at
      ) VALUES (
        (p_payload->>'studentId')::BIGINT,
        (p_payload->>'assignmentId')::BIGINT,
        p_payload->>'kind',
        p_payload->>'sourceVersion',
        (p_payload->>'readAt')::BIGINT
      )
      ON CONFLICT (student_id, assignment_id, kind) DO UPDATE SET
        source_version = EXCLUDED.source_version,
        read_at = EXCLUDED.read_at;
      RETURN 'true'::jsonb;

    WHEN 'save_student_import_preview' THEN
      INSERT INTO student_import_previews (
        token_hash, owner_session_hash, class_id, file_sha256,
        preview, created_at, expires_at
      ) VALUES (
        p_payload->>'tokenHash',
        p_payload->>'ownerSessionHash',
        (p_payload->>'classId')::BIGINT,
        p_payload->>'fileSha256',
        p_payload->'preview',
        (p_payload->>'createdAt')::BIGINT,
        (p_payload->>'expiresAt')::BIGINT
      );
      RETURN 'true'::jsonb;

    WHEN 'student_import_preview' THEN
      SELECT jsonb_build_object(
        'classId', p.class_id,
        'fileSha256', p.file_sha256,
        'preview', p.preview,
        'createdAt', p.created_at,
        'expiresAt', p.expires_at
      ) INTO v_preview
      FROM student_import_previews p
      WHERE p.token_hash = p_payload->>'tokenHash'
        AND p.owner_session_hash = p_payload->>'ownerSessionHash'
        AND p.expires_at > (p_payload->>'now')::BIGINT;
      RETURN v_preview;

    WHEN 'consume_student_import_preview' THEN
      SELECT p.class_id, p.preview INTO v_class_id, v_preview
      FROM student_import_previews p
      WHERE p.token_hash = p_payload->>'tokenHash'
        AND p.owner_session_hash = p_payload->>'ownerSessionHash'
        AND p.expires_at > (p_payload->>'now')::BIGINT
      FOR UPDATE;
      IF NOT FOUND THEN RETURN NULL; END IF;
      v_added := 0;
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_preview->'importable')
      LOOP
        IF (SELECT count(*) FROM students WHERE active) < 500 THEN
          INSERT INTO students (login_name, display_name, active, created_at, class_id)
          VALUES (
            v_item->>'loginName',
            v_item->>'displayName',
            true,
            (p_payload->>'now')::BIGINT,
            v_class_id
          )
          ON CONFLICT (login_name) DO NOTHING;
          GET DIAGNOSTICS v_count = ROW_COUNT;
          v_added := v_added + v_count;
        END IF;
      END LOOP;
      DELETE FROM student_import_previews
      WHERE token_hash = p_payload->>'tokenHash';
      RETURN jsonb_build_object(
        'added', v_added,
        'skipped', jsonb_array_length(v_preview->'importable') - v_added
      );

    WHEN 'delete_expired_student_import_previews' THEN
      WITH expired AS (
        SELECT token_hash FROM student_import_previews
        WHERE expires_at <= (p_payload->>'now')::BIGINT
        ORDER BY expires_at
        LIMIT LEAST(GREATEST(COALESCE((p_payload->>'limit')::INTEGER, 50), 1), 500)
      )
      DELETE FROM student_import_previews p
      USING expired e
      WHERE p.token_hash = e.token_hash;
      GET DIAGNOSTICS v_count = ROW_COUNT;
      RETURN to_jsonb(v_count);

    ELSE RAISE EXCEPTION 'Unsupported homework classroom operation: %', p_operation;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION homework_classroom_operation(TEXT, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION homework_classroom_operation(TEXT, JSONB) TO service_role;
