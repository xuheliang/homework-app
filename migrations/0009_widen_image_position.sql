-- 单次提交图片上限从 12 放宽到 100:position 约束 0-11 → 0-199(存储余量,接口上限仍为 100)。
-- SQLite 无法修改 CHECK 约束,按 0004 的套路重建两张表。

CREATE TABLE submission_images_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 199),
  created_at INTEGER NOT NULL,
  thumbnail_key TEXT UNIQUE,
  thumbnail_size INTEGER CHECK (thumbnail_size IS NULL OR thumbnail_size > 0),
  UNIQUE (submission_id, position),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

INSERT INTO submission_images_next (
  id, submission_id, object_key, content_type, file_size, position, created_at,
  thumbnail_key, thumbnail_size
)
SELECT id, submission_id, object_key, content_type, file_size, position, created_at,
  thumbnail_key, thumbnail_size
FROM submission_images;

DROP TABLE submission_images;
ALTER TABLE submission_images_next RENAME TO submission_images;

CREATE INDEX idx_submission_images_submission
  ON submission_images(submission_id, position);

CREATE TABLE submission_draft_images_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  draft_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 199),
  upload_key TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  thumbnail_key TEXT NOT NULL UNIQUE,
  thumbnail_size INTEGER NOT NULL CHECK (thumbnail_size > 0),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (draft_id) REFERENCES submission_drafts(id) ON DELETE CASCADE
);

INSERT INTO submission_draft_images_next (
  id, draft_id, position, upload_key, object_key, content_type, file_size,
  thumbnail_key, thumbnail_size, created_at
)
SELECT id, draft_id, position, upload_key, object_key, content_type, file_size,
  thumbnail_key, thumbnail_size, created_at
FROM submission_draft_images;

DROP TABLE submission_draft_images;
ALTER TABLE submission_draft_images_next RENAME TO submission_draft_images;

CREATE UNIQUE INDEX idx_submission_draft_images_position
  ON submission_draft_images(draft_id, position);

CREATE UNIQUE INDEX idx_submission_draft_images_upload_key
  ON submission_draft_images(draft_id, upload_key);
