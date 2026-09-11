CREATE TABLE assignment_attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER,
  upload_key TEXT NOT NULL UNIQUE,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 120),
  content_type TEXT NOT NULL CHECK (content_type IN
    ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf')),
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  position INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE
);

CREATE INDEX idx_attachments_assignment
  ON assignment_attachments(assignment_id, position);

CREATE INDEX idx_attachments_expiry
  ON assignment_attachments(expires_at) WHERE assignment_id IS NULL;
