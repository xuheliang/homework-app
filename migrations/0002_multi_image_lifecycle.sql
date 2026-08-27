ALTER TABLE assignments
  ADD COLUMN status TEXT NOT NULL DEFAULT 'published'
  CHECK (status IN ('published', 'withdrawn', 'archived'));

ALTER TABLE assignments
  ADD COLUMN archived_from_status TEXT
  CHECK (archived_from_status IS NULL OR archived_from_status IN ('published', 'withdrawn'));

ALTER TABLE assignments
  ADD COLUMN status_changed_at INTEGER NOT NULL DEFAULT 0;

UPDATE assignments SET status_changed_at = updated_at WHERE status_changed_at = 0;

CREATE TABLE submission_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
  created_at INTEGER NOT NULL,
  UNIQUE (submission_id, position),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

INSERT INTO submission_images
  (submission_id, object_key, content_type, file_size, position, created_at)
SELECT id, object_key, content_type, file_size, 0, submitted_at FROM submissions;

CREATE INDEX idx_submission_images_submission
  ON submission_images(submission_id, position);

CREATE TABLE image_deletion_queue (
  object_key TEXT PRIMARY KEY,
  queued_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX idx_image_deletion_queue_queued
  ON image_deletion_queue(queued_at, object_key);
