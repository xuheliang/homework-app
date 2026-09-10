ALTER TABLE students ADD COLUMN security_question INTEGER
  CHECK (security_question IS NULL OR security_question IN (1, 2));

ALTER TABLE students ADD COLUMN security_answer_hash TEXT;
