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
