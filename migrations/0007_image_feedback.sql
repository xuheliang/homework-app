CREATE TABLE submission_image_feedback (
  submission_id INTEGER PRIMARY KEY,
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

CREATE INDEX idx_image_feedback_updated
  ON submission_image_feedback(updated_at, submission_id);
