CREATE TABLE classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 50),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE students ADD COLUMN class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;
ALTER TABLE assignment_targets ADD COLUMN class_id_at_publish INTEGER;

CREATE INDEX idx_students_class_active_name
  ON students(class_id, active, login_name);

CREATE TABLE assignment_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 19),
  prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 500),
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  max_chars INTEGER NOT NULL CHECK (max_chars BETWEEN 1 AND 2000),
  UNIQUE (assignment_id, position),
  FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE
);

CREATE TABLE submission_answers (
  submission_id INTEGER NOT NULL,
  question_id INTEGER NOT NULL,
  answer TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (submission_id, question_id),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  FOREIGN KEY (question_id) REFERENCES assignment_questions(id) ON DELETE CASCADE
);

CREATE TABLE submission_feedback (
  submission_id INTEGER PRIMARY KEY,
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

CREATE TABLE submission_answer_feedback (
  submission_id INTEGER NOT NULL,
  question_id INTEGER NOT NULL,
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (submission_id, question_id),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  FOREIGN KEY (question_id) REFERENCES assignment_questions(id) ON DELETE CASCADE
);

CREATE TABLE student_reminder_reads (
  student_id INTEGER NOT NULL,
  assignment_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (
    kind IN ('new_assignment', 'due_soon', 'overdue', 'feedback_updated')
  ),
  source_version TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (student_id, assignment_id, kind),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
  FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE
);

CREATE TABLE student_import_previews (
  token_hash TEXT PRIMARY KEY,
  owner_session_hash TEXT NOT NULL,
  class_id INTEGER,
  file_sha256 TEXT NOT NULL,
  preview TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (class_id) REFERENCES classes(id) ON DELETE CASCADE
);

CREATE INDEX idx_assignment_questions_assignment
  ON assignment_questions(assignment_id, position);
CREATE INDEX idx_submission_answers_submission
  ON submission_answers(submission_id, question_id);
CREATE INDEX idx_feedback_updated
  ON submission_feedback(updated_at, submission_id);
CREATE INDEX idx_answer_feedback_updated
  ON submission_answer_feedback(updated_at, submission_id);
CREATE INDEX idx_student_import_previews_expires
  ON student_import_previews(expires_at);

CREATE TABLE submission_images_next (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 11),
  created_at INTEGER NOT NULL,
  thumbnail_key TEXT UNIQUE,
  thumbnail_size INTEGER CHECK (thumbnail_size IS NULL OR thumbnail_size > 0),
  UNIQUE (submission_id, position),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

INSERT INTO submission_images_next (
  id, submission_id, object_key, content_type, file_size, position, created_at
)
SELECT id, submission_id, object_key, content_type, file_size, position, created_at
FROM submission_images;

DROP TABLE submission_images;
ALTER TABLE submission_images_next RENAME TO submission_images;

CREATE INDEX idx_submission_images_submission
  ON submission_images(submission_id, position);
