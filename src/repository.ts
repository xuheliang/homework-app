import { isCloudBaseDatabase, type HomeworkDatabase } from "./platform";
import type { RosterPreview, RosterRow } from "./roster-import";
import { MAX_IMAGES } from "./classroom-domain";
import type { QuestionInput } from "./classroom-domain";
import type { ReminderKind, ReminderRead, ReminderSource } from "./reminders";

export interface StudentView {
  id: number;
  loginName: string;
  displayName: string;
  createdAt: number;
  classId: number | null;
  className: string | null;
}

interface StudentRow {
  id: number;
  login_name: string;
  display_name: string;
  created_at: number;
  class_id: number | null;
  class_name: string | null;
}

export interface ClassView {
  id: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  studentCount: number;
}

interface ClassRow {
  id: number;
  name: string;
  created_at: number;
  updated_at: number;
  student_count: number;
}

export interface ActiveStudent {
  id: number;
  displayName: string;
}

export interface StudentCredentials extends ActiveStudent {
  passwordHash: string | null;
  securityQuestion: number | null;
  securityAnswerHash: string | null;
}

function credentialsFromRow(
  row: {
    id: number;
    display_name: string;
    password_hash: string | null;
    security_question: number | null;
    security_answer_hash: string | null;
  },
): StudentCredentials {
  return {
    id: row.id,
    displayName: row.display_name,
    passwordHash: row.password_hash,
    securityQuestion: row.security_question,
    securityAnswerHash: row.security_answer_hash,
  };
}

export async function studentCredentialsByLogin(
  db: HomeworkDatabase,
  loginName: string,
): Promise<StudentCredentials | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<StudentCredentials | null>("student_credentials_by_login", { loginName });
  }
  const row = await db.prepare(
    `SELECT id, display_name, password_hash, security_question, security_answer_hash
       FROM students WHERE login_name = ? AND active = 1`,
  ).bind(loginName).first<{
    id: number;
    display_name: string;
    password_hash: string | null;
    security_question: number | null;
    security_answer_hash: string | null;
  }>();
  return row ? credentialsFromRow(row) : null;
}

export async function studentCredentialsById(
  db: HomeworkDatabase,
  studentId: number,
): Promise<StudentCredentials | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<StudentCredentials | null>("student_credentials_by_id", { studentId });
  }
  const row = await db.prepare(
    `SELECT id, display_name, password_hash, security_question, security_answer_hash
       FROM students WHERE id = ? AND active = 1`,
  ).bind(studentId).first<{
    id: number;
    display_name: string;
    password_hash: string | null;
    security_question: number | null;
    security_answer_hash: string | null;
  }>();
  return row ? credentialsFromRow(row) : null;
}

export async function changeStudentPassword(
  db: HomeworkDatabase,
  studentId: number,
  expectedHash: string | null,
  nextHash: string,
  currentTokenHash: string,
  security?: { questionId: number; answerHash: string } | null,
): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("change_student_password", {
      studentId,
      expectedHash,
      nextHash,
      currentTokenHash,
      securityQuestionId: security?.questionId ?? null,
      securityAnswerHash: security?.answerHash ?? null,
    });
  }
  const [updated] = await db.batch([
    db.prepare(
      `UPDATE students
          SET password_hash = ?,
              security_question = COALESCE(?, security_question),
              security_answer_hash = COALESCE(?, security_answer_hash)
        WHERE id = ? AND active = 1 AND password_hash IS ?`,
    ).bind(
      nextHash,
      security?.questionId ?? null,
      security?.answerHash ?? null,
      studentId,
      expectedHash,
    ),
    db.prepare(
      `DELETE FROM sessions
        WHERE student_id = ? AND token_hash <> ?
          AND EXISTS (
            SELECT 1 FROM students
            WHERE id = ? AND active = 1 AND password_hash = ?
          )`,
    ).bind(studentId, currentTokenHash, studentId, nextHash),
  ]);
  return (updated.meta.changes ?? 0) > 0;
}

export async function resetStudentPassword(
  db: HomeworkDatabase,
  studentId: number,
): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("reset_student_password", { studentId });
  }
  const [updated] = await db.batch([
    db.prepare(
      "UPDATE students SET password_hash = NULL WHERE id = ? AND active = 1",
    ).bind(studentId),
    db.prepare(
      `DELETE FROM sessions
        WHERE student_id = ?
          AND EXISTS (SELECT 1 FROM students WHERE id = ? AND active = 1)`,
    ).bind(studentId, studentId),
  ]);
  return (updated.meta.changes ?? 0) > 0;
}

export async function adminPasswordHash(
  db: HomeworkDatabase,
): Promise<string | null> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<{ passwordHash: string } | null>("admin_password_hash", {});
    return result?.passwordHash ?? null;
  }
  const row = await db.prepare(
    "SELECT password_hash FROM admin_credentials WHERE id = 1",
  ).first<{ password_hash: string }>();
  return row?.password_hash ?? null;
}

export async function changeAdminPassword(
  db: HomeworkDatabase,
  expectedHash: string | null,
  nextHash: string,
  currentTokenHash: string,
  updatedAt: number,
): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("change_admin_password", {
      expectedHash,
      nextHash,
      currentTokenHash,
      updatedAt,
    });
  }
  const write = expectedHash === null
    ? db.prepare(
      `INSERT INTO admin_credentials (id, password_hash, updated_at)
       VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING`,
    ).bind(nextHash, updatedAt)
    : db.prepare(
      `UPDATE admin_credentials SET password_hash = ?, updated_at = ?
        WHERE id = 1 AND password_hash = ?`,
    ).bind(nextHash, updatedAt, expectedHash);
  const [written] = await db.batch([write]);
  if ((written.meta.changes ?? 0) === 0) return false;
  await db.prepare(
    "DELETE FROM sessions WHERE role = 'admin' AND token_hash <> ?",
  ).bind(currentTokenHash).run();
  return true;
}

export interface StudentSecurityQuestion {
  studentId: number;
  securityQuestion: number;
  securityAnswerHash: string;
}

export async function studentSecurityQuestionByLogin(
  db: HomeworkDatabase,
  loginName: string,
): Promise<StudentSecurityQuestion | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<StudentSecurityQuestion | null>(
      "student_security_question_by_login",
      { loginName },
    );
  }
  const row = await db.prepare(
    `SELECT id, security_question, security_answer_hash
       FROM students
      WHERE login_name = ? AND active = 1
        AND security_question IS NOT NULL
        AND security_answer_hash IS NOT NULL`,
  ).bind(loginName).first<{
    id: number;
    security_question: number;
    security_answer_hash: string;
  }>();
  return row
    ? { studentId: row.id, securityQuestion: row.security_question, securityAnswerHash: row.security_answer_hash }
    : null;
}

export async function resetStudentPasswordByAnswer(
  db: HomeworkDatabase,
  studentId: number,
  expectedAnswerHash: string,
): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("reset_student_password_by_answer", {
      studentId,
      expectedAnswerHash,
    });
  }
  const [updated] = await db.batch([
    db.prepare(
      `UPDATE students SET password_hash = NULL
        WHERE id = ? AND active = 1 AND security_answer_hash IS ?`,
    ).bind(studentId, expectedAnswerHash),
    db.prepare(
      `DELETE FROM sessions
        WHERE student_id = ?
          AND EXISTS (
            SELECT 1 FROM students
            WHERE id = ? AND active = 1
              AND password_hash IS NULL AND security_answer_hash IS ?
          )`,
    ).bind(studentId, studentId, expectedAnswerHash),
  ]);
  return (updated.meta.changes ?? 0) > 0;
}

export interface SessionRecord {
  tokenHash: string;
  role: "admin" | "student";
  name: string;
  studentId: number | null;
  expiresAt: number;
}

export async function findActiveStudent(
  db: HomeworkDatabase,
  loginName: string,
): Promise<ActiveStudent | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<ActiveStudent | null>("find_active_student", { loginName });
  }
  const row = await db.prepare(
    "SELECT id, display_name FROM students WHERE login_name = ? AND active = 1",
  ).bind(loginName).first<{ id: number; display_name: string }>();
  return row ? { id: row.id, displayName: row.display_name } : null;
}

export async function insertStudents(
  db: HomeworkDatabase,
  students: Array<{ loginName: string; displayName: string }>,
  createdAt: number,
): Promise<void> {
  if (students.length === 0) return;
  if (isCloudBaseDatabase(db)) {
    await db.call("insert_students", { students, createdAt });
    return;
  }
  await db.batch(students.map(({ loginName, displayName }) => db.prepare(
    "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
  ).bind(loginName, displayName, createdAt)));
}

function classView(row: ClassRow): ClassView {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    studentCount: row.student_count,
  };
}

function studentView(row: StudentRow): StudentView {
  return {
    id: row.id,
    loginName: row.login_name,
    displayName: row.display_name,
    createdAt: row.created_at,
    classId: row.class_id,
    className: row.class_name,
  };
}

export async function listClasses(db: HomeworkDatabase): Promise<ClassView[]> {
  if (isCloudBaseDatabase(db)) return db.call<ClassView[]>("list_classes");
  const result = await db.prepare(
    `SELECT c.id, c.name, c.created_at, c.updated_at,
            COUNT(CASE WHEN s.active = 1 THEN 1 END) AS student_count
       FROM classes c
       LEFT JOIN students s ON s.class_id = c.id
      GROUP BY c.id
      ORDER BY c.created_at, c.id`,
  ).all<ClassRow>();
  return result.results.map(classView);
}

export async function createClass(
  db: HomeworkDatabase,
  name: string,
  now = Date.now(),
): Promise<ClassView> {
  if (isCloudBaseDatabase(db)) return db.call<ClassView>("create_class", { name, now });
  const row = await db.prepare(
    `INSERT INTO classes (name, created_at, updated_at)
     VALUES (?, ?, ?)
     RETURNING id, name, created_at, updated_at, 0 AS student_count`,
  ).bind(name, now, now).first<ClassRow>();
  if (!row) throw new Error("CLASS_INSERT_FAILED");
  return classView(row);
}

export async function renameClass(
  db: HomeworkDatabase,
  classId: number,
  name: string,
  now = Date.now(),
): Promise<ClassView | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<ClassView | null>("rename_class", { classId, name, now });
  }
  const row = await db.prepare(
    `UPDATE classes SET name = ?, updated_at = ? WHERE id = ?
     RETURNING id, name, created_at, updated_at,
       (SELECT COUNT(*) FROM students s WHERE s.class_id = classes.id AND s.active = 1)
       AS student_count`,
  ).bind(name, now, classId).first<ClassRow>();
  return row ? classView(row) : null;
}

export async function deleteClass(db: HomeworkDatabase, classId: number): Promise<boolean> {
  if (isCloudBaseDatabase(db)) return db.call<boolean>("delete_class", { classId });
  const result = await db.prepare("DELETE FROM classes WHERE id = ?").bind(classId).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function moveStudentToClass(
  db: HomeworkDatabase,
  studentId: number,
  classId: number | null,
): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("move_student_to_class", { studentId, classId });
  }
  const result = await db.prepare(
    `UPDATE students SET class_id = ?
      WHERE id = ? AND active = 1
        AND (? IS NULL OR EXISTS (SELECT 1 FROM classes WHERE id = ?))`,
  ).bind(classId, studentId, classId, classId).run();
  return (result.meta.changes ?? 0) > 0;
}

export async function searchStudents(
  db: HomeworkDatabase,
  options: { classId?: number | null; query?: string; limit: number },
): Promise<StudentView[]> {
  if (isCloudBaseDatabase(db)) return db.call<StudentView[]>("search_students", options);
  const clauses = ["s.active = 1"];
  const bindings: Array<string | number> = [];
  if (Object.prototype.hasOwnProperty.call(options, "classId")) {
    if (options.classId === null) clauses.push("s.class_id IS NULL");
    else {
      clauses.push("s.class_id = ?");
      bindings.push(options.classId!);
    }
  }
  const query = options.query?.trim();
  if (query) {
    clauses.push("(s.login_name LIKE ? OR s.display_name LIKE ?)");
    bindings.push(`%${query}%`, `%${query}%`);
  }
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit)));
  bindings.push(limit);
  const result = await db.prepare(
    `SELECT s.id, s.login_name, s.display_name, s.created_at,
            s.class_id, c.name AS class_name
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY s.login_name, s.id
      LIMIT ?`,
  ).bind(...bindings).all<StudentRow>();
  return result.results.map(studentView);
}

export async function resolveAssignmentTargets(
  db: HomeworkDatabase,
  input: { classIds: number[]; includeStudentIds: number[]; excludeStudentIds: number[] },
): Promise<number[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<number[]>("resolve_assignment_targets", input);
  }
  if (input.classIds.length === 0 && input.includeStudentIds.length === 0) return [];
  const sources: string[] = [];
  const bindings: number[] = [];
  if (input.classIds.length > 0) {
    sources.push(`class_id IN (${input.classIds.map(() => "?").join(",")})`);
    bindings.push(...input.classIds);
  }
  if (input.includeStudentIds.length > 0) {
    sources.push(`id IN (${input.includeStudentIds.map(() => "?").join(",")})`);
    bindings.push(...input.includeStudentIds);
  }
  let exclusion = "";
  if (input.excludeStudentIds.length > 0) {
    exclusion = ` AND id NOT IN (${input.excludeStudentIds.map(() => "?").join(",")})`;
    bindings.push(...input.excludeStudentIds);
  }
  const result = await db.prepare(
    `SELECT id FROM students
      WHERE active = 1 AND (${sources.join(" OR ")})${exclusion}
      ORDER BY login_name, id`,
  ).bind(...bindings).all<{ id: number }>();
  return result.results.map((row) => row.id);
}

export interface StudentImportPreviewRecord {
  classId: number;
  fileSha256: string;
  preview: RosterPreview;
  createdAt: number;
  expiresAt: number;
}

interface StudentImportPreviewRow {
  class_id: number;
  file_sha256: string;
  preview: string;
  created_at: number;
  expires_at: number;
}

export async function saveStudentImportPreview(
  db: HomeworkDatabase,
  input: StudentImportPreviewRecord & { tokenHash: string; ownerSessionHash: string },
): Promise<void> {
  if (isCloudBaseDatabase(db)) {
    await db.call("save_student_import_preview", { ...input });
    return;
  }
  await db.prepare(
    `INSERT INTO student_import_previews
      (token_hash, owner_session_hash, class_id, file_sha256, preview, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    input.tokenHash,
    input.ownerSessionHash,
    input.classId,
    input.fileSha256,
    JSON.stringify(input.preview),
    input.createdAt,
    input.expiresAt,
  ).run();
}

export async function studentImportPreview(
  db: HomeworkDatabase,
  tokenHash: string,
  ownerSessionHash: string,
  now = Date.now(),
): Promise<StudentImportPreviewRecord | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<StudentImportPreviewRecord | null>("student_import_preview", {
      tokenHash,
      ownerSessionHash,
      now,
    });
  }
  const row = await db.prepare(
    `SELECT class_id, file_sha256, preview, created_at, expires_at
       FROM student_import_previews
      WHERE token_hash = ? AND owner_session_hash = ? AND expires_at > ?`,
  ).bind(tokenHash, ownerSessionHash, now).first<StudentImportPreviewRow>();
  return row ? {
    classId: row.class_id,
    fileSha256: row.file_sha256,
    preview: JSON.parse(row.preview) as RosterPreview,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  } : null;
}

export async function consumeStudentImportPreview(
  db: HomeworkDatabase,
  tokenHash: string,
  ownerSessionHash: string,
  now = Date.now(),
): Promise<{ added: number; skipped: number } | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<{ added: number; skipped: number } | null>("consume_student_import_preview", {
      tokenHash,
      ownerSessionHash,
      now,
    });
  }
  const stored = await studentImportPreview(db, tokenHash, ownerSessionHash, now);
  if (!stored) return null;
  const importable = stored.preview.importable as RosterRow[];
  const inserts = importable.map((student) => db.prepare(
    `INSERT OR IGNORE INTO students
      (login_name, display_name, active, created_at, class_id)
     SELECT ?, ?, 1, ?, ?
      WHERE (SELECT COUNT(*) FROM students WHERE active = 1) < 500
        AND EXISTS (
          SELECT 1 FROM student_import_previews
          WHERE token_hash = ? AND owner_session_hash = ? AND expires_at > ?
        )`,
  ).bind(
    student.loginName,
    student.displayName,
    now,
    stored.classId,
    tokenHash,
    ownerSessionHash,
    now,
  ));
  const results = await db.batch([
    ...inserts,
    db.prepare(
      `DELETE FROM student_import_previews
        WHERE token_hash = ? AND owner_session_hash = ? AND expires_at > ?`,
    ).bind(tokenHash, ownerSessionHash, now),
  ]);
  const added = results.slice(0, inserts.length)
    .reduce((total, result) => total + (result.meta.changes ?? 0), 0);
  return { added, skipped: importable.length - added };
}

export async function deleteExpiredStudentImportPreviews(
  db: HomeworkDatabase,
  now = Date.now(),
  limit = 50,
): Promise<number> {
  if (isCloudBaseDatabase(db)) {
    return db.call<number>("delete_expired_student_import_previews", { now, limit });
  }
  const result = await db.prepare(
    `DELETE FROM student_import_previews
      WHERE token_hash IN (
        SELECT token_hash FROM student_import_previews
        WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
      )`,
  ).bind(now, Math.max(1, Math.min(500, Math.trunc(limit)))).run();
  return result.meta.changes ?? 0;
}

interface ReminderSourceRow {
  assignment_id: number;
  created_at: number;
  due_at: number;
  submission_version: number | null;
  feedback_updated_at: number | null;
  feedback_reviewed_version: number | null;
}

export async function listReminderInputs(
  db: HomeworkDatabase,
  studentId: number,
): Promise<ReminderSource[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<ReminderSource[]>("list_reminder_inputs", { studentId });
  }
  const result = await db.prepare(
    `SELECT a.id AS assignment_id, a.created_at, a.due_at,
            s.version AS submission_version,
            (
              SELECT updated_at FROM (
                SELECT f.updated_at FROM submission_feedback f WHERE f.submission_id = s.id
                UNION ALL
                SELECT f.updated_at FROM submission_answer_feedback f WHERE f.submission_id = s.id
                UNION ALL
                SELECT f.updated_at FROM submission_image_feedback f WHERE f.submission_id = s.id
              ) ORDER BY updated_at DESC LIMIT 1
            ) AS feedback_updated_at,
            (
              SELECT reviewed_version FROM (
                SELECT f.reviewed_version, f.updated_at
                  FROM submission_feedback f WHERE f.submission_id = s.id
                UNION ALL
                SELECT f.reviewed_version, f.updated_at
                  FROM submission_answer_feedback f WHERE f.submission_id = s.id
                UNION ALL
                SELECT f.reviewed_version, f.updated_at
                  FROM submission_image_feedback f WHERE f.submission_id = s.id
              ) ORDER BY updated_at DESC LIMIT 1
            ) AS feedback_reviewed_version
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
       LEFT JOIN submissions s
         ON s.assignment_id = a.id AND s.student_id = t.student_id
      WHERE t.student_id = ? AND a.status = 'published'
      ORDER BY a.created_at DESC, a.id DESC`,
  ).bind(studentId).all<ReminderSourceRow>();
  return result.results.map((row) => ({
    assignmentId: row.assignment_id,
    createdAt: row.created_at,
    dueAt: row.due_at,
    submissionVersion: row.submission_version,
    feedbackUpdatedAt: row.feedback_updated_at,
    feedbackReviewedVersion: row.feedback_reviewed_version,
  }));
}

export async function listReminderReads(
  db: HomeworkDatabase,
  studentId: number,
): Promise<ReminderRead[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<ReminderRead[]>("list_reminder_reads", { studentId });
  }
  const result = await db.prepare(
    `SELECT assignment_id, kind, source_version
       FROM student_reminder_reads WHERE student_id = ?`,
  ).bind(studentId).all<{
    assignment_id: number;
    kind: ReminderKind;
    source_version: string;
  }>();
  return result.results.map((row) => ({
    assignmentId: row.assignment_id,
    kind: row.kind,
    sourceVersion: row.source_version,
  }));
}

export async function markReminderRead(
  db: HomeworkDatabase,
  input: ReminderRead & { studentId: number; readAt: number },
): Promise<void> {
  if (isCloudBaseDatabase(db)) {
    await db.call("mark_reminder_read", { ...input });
    return;
  }
  await db.prepare(
    `INSERT INTO student_reminder_reads
      (student_id, assignment_id, kind, source_version, read_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(student_id, assignment_id, kind) DO UPDATE SET
       source_version = excluded.source_version,
       read_at = excluded.read_at`,
  ).bind(
    input.studentId,
    input.assignmentId,
    input.kind,
    input.sourceVersion,
    input.readAt,
  ).run();
}

export async function createSessionRecord(
  db: HomeworkDatabase,
  session: SessionRecord,
  createdAt: number,
): Promise<void> {
  if (isCloudBaseDatabase(db)) {
    await db.call("create_session", { ...session, createdAt });
    return;
  }
  await db.prepare(
    `INSERT INTO sessions
      (token_hash, role, subject_name, student_id, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(
    session.tokenHash,
    session.role,
    session.name,
    session.studentId,
    createdAt,
    session.expiresAt,
  ).run();
}

export async function getSessionRecord(
  db: HomeworkDatabase,
  tokenHash: string,
): Promise<SessionRecord | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<SessionRecord | null>("get_session", { tokenHash });
  }
  const row = await db.prepare(
    `SELECT token_hash, role, subject_name, student_id, expires_at
       FROM sessions WHERE token_hash = ?`,
  ).bind(tokenHash).first<{
    token_hash: string;
    role: "admin" | "student";
    subject_name: string;
    student_id: number | null;
    expires_at: number;
  }>();
  return row ? {
    tokenHash: row.token_hash,
    role: row.role,
    name: row.subject_name,
    studentId: row.student_id,
    expiresAt: row.expires_at,
  } : null;
}

export async function deleteSessionRecord(
  db: HomeworkDatabase,
  tokenHash: string,
): Promise<void> {
  if (isCloudBaseDatabase(db)) {
    await db.call("delete_session", { tokenHash });
    return;
  }
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
}

export async function listStudents(db: HomeworkDatabase): Promise<StudentView[]> {
  return searchStudents(db, { limit: 500 });
}

async function queueImagesAndDeleteStudents(
  db: D1Database,
  studentId?: number,
): Promise<number> {
  const now = Date.now();
  const filter = studentId === undefined ? "" : "WHERE s.student_id = ?";
  const queueImages = db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
     SELECT i.object_key, ?
       FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id
       ${filter}`,
  ).bind(now, ...(studentId === undefined ? [] : [studentId]));
  const queueThumbnails = db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
     SELECT i.thumbnail_key, ?
       FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id
       ${filter} ${filter ? "AND" : "WHERE"} i.thumbnail_key IS NOT NULL`,
  ).bind(now, ...(studentId === undefined ? [] : [studentId]));
  // Keep compatibility with rows written by older workers where the legacy key
  // may no longer match position zero in submission_images.
  const queueLegacyKeys = db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
     SELECT s.object_key, ? FROM submissions s ${filter}`,
  ).bind(now, ...(studentId === undefined ? [] : [studentId]));
  const deleteStudents = studentId === undefined
    ? db.prepare("DELETE FROM students")
    : db.prepare("DELETE FROM students WHERE id = ?").bind(studentId);
  const results = await db.batch([queueImages, queueThumbnails, queueLegacyKeys, deleteStudents]);
  return results[3].meta.changes ?? 0;
}

export async function deleteStudent(db: HomeworkDatabase, studentId: number): Promise<boolean> {
  if (isCloudBaseDatabase(db)) {
    return db.call<boolean>("delete_student", { studentId, now: Date.now() });
  }
  return (await queueImagesAndDeleteStudents(db, studentId)) > 0;
}

export async function clearStudents(db: HomeworkDatabase): Promise<void> {
  if (isCloudBaseDatabase(db)) {
    await db.call("clear_students", { now: Date.now() });
    return;
  }
  await queueImagesAndDeleteStudents(db);
}

export async function queuedImageKeys(db: HomeworkDatabase, limit = 50): Promise<string[]> {
  if (isCloudBaseDatabase(db)) return db.call<string[]>("queued_image_keys", { limit });
  const result = await db.prepare(
    `SELECT object_key FROM image_deletion_queue
      ORDER BY queued_at, object_key LIMIT ?`,
  ).bind(limit).all<{ object_key: string }>();
  return result.results.map((row) => row.object_key);
}

export async function discardReferencedQueuedImageKeys(
  db: HomeworkDatabase,
  keys: string[],
): Promise<string[]> {
  if (keys.length === 0) return [];
  if (isCloudBaseDatabase(db)) {
    return db.call<string[]>("discard_referenced_queued_image_keys", { keys });
  }
  const placeholders = keys.map(() => "?").join(",");
  const referenced = `(
    EXISTS (SELECT 1 FROM submissions s WHERE s.object_key = image_deletion_queue.object_key)
    OR EXISTS (SELECT 1 FROM submission_images i WHERE i.object_key = image_deletion_queue.object_key)
    OR EXISTS (SELECT 1 FROM submission_images i WHERE i.thumbnail_key = image_deletion_queue.object_key)
  )`;
  const [_, unreferenced] = await db.batch<{ object_key: string }>([
    db.prepare(
      `DELETE FROM image_deletion_queue
        WHERE object_key IN (${placeholders}) AND ${referenced}`,
    ).bind(...keys),
    db.prepare(
      `SELECT q.object_key FROM image_deletion_queue q
        WHERE q.object_key IN (${placeholders})
          AND NOT EXISTS (SELECT 1 FROM submissions s WHERE s.object_key = q.object_key)
          AND NOT EXISTS (SELECT 1 FROM submission_images i WHERE i.object_key = q.object_key)
          AND NOT EXISTS (SELECT 1 FROM submission_images i WHERE i.thumbnail_key = q.object_key)
        ORDER BY q.queued_at, q.object_key`,
    ).bind(...keys),
  ]);
  return unreferenced.results.map((row) => row.object_key);
}

export async function queueImageDeletionKeys(db: HomeworkDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (isCloudBaseDatabase(db)) {
    await db.call("queue_image_deletion_keys", { keys, queuedAt: Date.now() });
    return;
  }
  const queuedAt = Date.now();
  await db.batch(keys.map((key) => db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)`,
  ).bind(key, queuedAt)));
}

export async function markImageDeletesSucceeded(db: HomeworkDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (isCloudBaseDatabase(db)) {
    await db.call("mark_image_deletes_succeeded", { keys });
    return;
  }
  await db.batch(keys.map((key) => db.prepare(
    "DELETE FROM image_deletion_queue WHERE object_key = ?",
  ).bind(key)));
}

export async function markImageDeletesFailed(db: HomeworkDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  if (isCloudBaseDatabase(db)) {
    await db.call("mark_image_deletes_failed", { keys });
    return;
  }
  await db.batch(keys.map((key) => db.prepare(
    `UPDATE image_deletion_queue
        SET attempts = attempts + 1, last_error = 'KV_DELETE_FAILED'
      WHERE object_key = ?`,
  ).bind(key)));
}

export type AssignmentStatus = "published" | "withdrawn" | "archived";
export type AssignmentScope = "current" | "archived";
export type AssignmentStateAction = "withdraw" | "publish" | "archive" | "unarchive";

export interface AssignmentQuestionView extends QuestionInput {
  id: number;
  position: number;
}

interface AssignmentQuestionRow {
  id: number;
  assignment_id: number;
  position: number;
  prompt: string;
  required: number;
  max_chars: number;
}

interface AssignmentRow {
  id: number;
  content: string;
  due_at: number;
  created_at: number;
  updated_at: number;
  status: AssignmentStatus;
  archived_from_status: Exclude<AssignmentStatus, "archived"> | null;
  status_changed_at: number;
  total?: number;
  submitted?: number;
  submission_id?: number | null;
  submitted_at?: number | null;
  is_late?: number | null;
  version?: number | null;
}

export interface AssignmentAttachmentView {
  id: number;
  fileName: string;
  contentType: string;
  fileSize: number;
}

export interface AssignmentView {
  id: number;
  content: string;
  dueAt: number;
  createdAt: number;
  updatedAt: number;
  status: AssignmentStatus;
  archivedFromStatus: Exclude<AssignmentStatus, "archived"> | null;
  statusChangedAt: number;
  questions: AssignmentQuestionView[];
  attachments: AssignmentAttachmentView[];
  total?: number;
  submitted?: number;
  missing?: number;
  submission?: {
    id: number;
    submittedAt: number;
    isLate: boolean;
    version: number;
    images: SubmissionImageView[];
    answers: SubmissionAnswerView[];
    feedback: SubmissionFeedbackView | null;
  } | null;
}

function assignmentView(
  row: AssignmentRow,
  imagesBySubmission = new Map<number, SubmissionImageView[]>(),
  questionsByAssignment = new Map<number, AssignmentQuestionView[]>(),
  answersBySubmission = new Map<number, SubmissionAnswerView[]>(),
  feedbackBySubmission = new Map<number, SubmissionFeedbackView>(),
  attachmentsByAssignment = new Map<number, AssignmentAttachmentView[]>(),
): AssignmentView {
  const total = row.total;
  const submitted = row.submitted;
  return {
    id: row.id,
    content: row.content,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    status: row.status,
    archivedFromStatus: row.archived_from_status,
    statusChangedAt: row.status_changed_at === 0 ? row.updated_at : row.status_changed_at,
    questions: questionsByAssignment.get(row.id) ?? [],
    attachments: attachmentsByAssignment.get(row.id) ?? [],
    ...(total === undefined ? {} : { total }),
    ...(submitted === undefined ? {} : { submitted, missing: total! - submitted }),
    ...(row.submission_id === undefined
      ? {}
      : {
          submission: row.submission_id === null
            ? null
            : {
                id: row.submission_id,
                submittedAt: row.submitted_at!,
                isLate: row.is_late === 1,
                version: row.version!,
                images: imagesBySubmission.get(row.submission_id) ?? [],
                answers: answersBySubmission.get(row.submission_id) ?? [],
                feedback: feedbackBySubmission.get(row.submission_id) ?? null,
              },
        }),
  };
}

async function loadAssignmentQuestions(
  db: D1Database,
  assignmentIds: number[],
): Promise<Map<number, AssignmentQuestionView[]>> {
  const uniqueIds = [...new Set(assignmentIds)];
  const result = new Map<number, AssignmentQuestionView[]>();
  if (uniqueIds.length === 0) return result;
  const placeholders = uniqueIds.map(() => "?").join(",");
  const rows = await db.prepare(
    `SELECT id, assignment_id, position, prompt, required, max_chars
       FROM assignment_questions
      WHERE assignment_id IN (${placeholders})
      ORDER BY assignment_id, position`,
  ).bind(...uniqueIds).all<AssignmentQuestionRow>();
  for (const row of rows.results) {
    const question = {
      id: row.id,
      position: row.position,
      prompt: row.prompt,
      required: row.required === 1,
      maxChars: row.max_chars,
    };
    const current = result.get(row.assignment_id) ?? [];
    current.push(question);
    result.set(row.assignment_id, current);
  }
  return result;
}

export const MAX_ATTACHMENTS_PER_ASSIGNMENT = 9;
export const MAX_ATTACHMENT_TOTAL_BYTES = 40 * 1024 * 1024;
export const ATTACHMENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

interface AssignmentAttachmentRow {
  id: number;
  assignment_id: number | null;
  upload_key: string;
  object_key: string;
  file_name: string;
  content_type: string;
  file_size: number;
  position: number;
}

export interface AttachmentUploadView {
  uploadKey: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  fileSize: number;
  claimed: boolean;
}

function attachmentUploadView(row: AssignmentAttachmentRow): AttachmentUploadView {
  return {
    uploadKey: row.upload_key,
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type,
    fileSize: row.file_size,
    claimed: row.assignment_id !== null,
  };
}

export interface AttachmentDownloadView {
  attachmentId: number;
  assignmentId: number;
  objectKey: string;
  fileName: string;
  contentType: string;
  fileSize: number;
}

// 暂存附件：上传字节前先登记元数据（uploadKey 幂等，重试返回原对象键），
// 发布后由 createAssignmentRecord 认领；24h 未认领的行由定时任务清扫。
export async function stageAttachmentUpload(
  db: HomeworkDatabase,
  input: {
    uploadKey: string;
    objectKey: string;
    fileName: string;
    contentType: string;
    fileSize: number;
    now: number;
    expiresAt: number;
  },
): Promise<AttachmentUploadView | "CLAIMED"> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<AssignmentAttachmentRow | "CLAIMED">("stage_attachment", input);
    return result === "CLAIMED" ? "CLAIMED" : attachmentUploadView(result);
  }
  await db.prepare(
    `INSERT INTO assignment_attachments
      (assignment_id, upload_key, object_key, file_name, content_type, file_size, position, created_at, expires_at)
     VALUES (NULL, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (upload_key) DO NOTHING`,
  ).bind(
    input.uploadKey,
    input.objectKey,
    input.fileName,
    input.contentType,
    input.fileSize,
    input.now,
    input.expiresAt,
  ).run();
  const row = await db.prepare(
    `SELECT id, assignment_id, upload_key, object_key, file_name, content_type, file_size, position
       FROM assignment_attachments WHERE upload_key = ?`,
  ).bind(input.uploadKey).first<AssignmentAttachmentRow>();
  if (!row) throw new Error("ATTACHMENT_STAGE_FAILED");
  if (row.assignment_id !== null) return "CLAIMED";
  // 幂等重试：返回已登记的对象键，调用方直接复用（覆盖写同 key 字节即可）。
  return attachmentUploadView(row);
}

export async function discardAttachmentUpload(
  db: HomeworkDatabase,
  uploadKey: string,
): Promise<string | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<string | null>("discard_attachment", { uploadKey });
  }
  const deleted = await db.prepare(
    `DELETE FROM assignment_attachments
      WHERE upload_key = ? AND assignment_id IS NULL
      RETURNING object_key`,
  ).bind(uploadKey).first<{ object_key: string }>();
  return deleted ? deleted.object_key : null;
}

export async function sweepExpiredAttachments(
  db: HomeworkDatabase,
  now: number,
): Promise<string[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<string[]>("sweep_expired_attachments", { now });
  }
  const deleted = await db.prepare(
    `DELETE FROM assignment_attachments
      WHERE assignment_id IS NULL AND expires_at <= ?
      RETURNING object_key`,
  ).bind(now).all<{ object_key: string }>();
  return deleted.results.map((row) => row.object_key);
}

async function loadAssignmentAttachments(
  db: D1Database,
  assignmentIds: number[],
): Promise<Map<number, AssignmentAttachmentView[]>> {
  const uniqueIds = [...new Set(assignmentIds)];
  const result = new Map<number, AssignmentAttachmentView[]>();
  if (uniqueIds.length === 0) return result;
  const placeholders = uniqueIds.map(() => "?").join(",");
  const rows = await db.prepare(
    `SELECT id, assignment_id, file_name, content_type, file_size
       FROM assignment_attachments
      WHERE assignment_id IN (${placeholders})
      ORDER BY assignment_id, position`,
  ).bind(...uniqueIds).all<AssignmentAttachmentRow>();
  for (const row of rows.results) {
    const attachment = {
      id: row.id,
      fileName: row.file_name,
      contentType: row.content_type,
      fileSize: row.file_size,
    };
    const current = result.get(row.assignment_id!) ?? [];
    current.push(attachment);
    result.set(row.assignment_id!, current);
  }
  return result;
}

// 附件下载/链接授权：管理员始终允许；学生必须是该作业 targets 成员。
// 未认领的暂存附件仅管理员可读（教师自查刚传的文件）。
export async function loadAttachmentForSession(
  db: HomeworkDatabase,
  attachmentId: number,
  session: { role: string; studentId: number | null },
): Promise<AttachmentDownloadView | "NOT_FOUND" | "FORBIDDEN"> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AttachmentDownloadView | "NOT_FOUND" | "FORBIDDEN">("attachment_for_session", {
      attachmentId,
      studentId: session.studentId,
      isAdmin: session.role === "admin",
    });
  }
  const row = await db.prepare(
    `SELECT id, assignment_id, object_key, file_name, content_type, file_size
       FROM assignment_attachments WHERE id = ?`,
  ).bind(attachmentId).first<AssignmentAttachmentRow>();
  if (!row) return "NOT_FOUND";
  if (session.role !== "admin") {
    if (row.assignment_id === null || session.studentId === null) return "FORBIDDEN";
    const targeted = await db.prepare(
      "SELECT 1 AS ok FROM assignment_targets WHERE assignment_id = ? AND student_id = ?",
    ).bind(row.assignment_id, session.studentId).first<{ ok: number }>();
    if (!targeted) return "FORBIDDEN";
  }
  return {
    attachmentId: row.id,
    assignmentId: row.assignment_id ?? 0,
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type,
    fileSize: row.file_size,
  };
}

// 链接端点专用：带对象键（服务端内部使用，不下发给客户端）。
export async function listAssignmentAttachmentsForSession(
  db: HomeworkDatabase,
  assignmentId: number,
  session: { role: string; studentId: number | null },
): Promise<AttachmentDownloadView[] | "FORBIDDEN"> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AttachmentDownloadView[] | "FORBIDDEN">("assignment_attachment_list", {
      assignmentId,
      studentId: session.studentId,
      isAdmin: session.role === "admin",
    });
  }
  if (session.role !== "admin") {
    if (session.studentId === null) return "FORBIDDEN";
    const targeted = await db.prepare(
      "SELECT 1 AS ok FROM assignment_targets WHERE assignment_id = ? AND student_id = ?",
    ).bind(assignmentId, session.studentId).first<{ ok: number }>();
    if (!targeted) return "FORBIDDEN";
  }
  const rows = await db.prepare(
    `SELECT id, assignment_id, object_key, file_name, content_type, file_size
       FROM assignment_attachments WHERE assignment_id = ? ORDER BY position`,
  ).bind(assignmentId).all<AssignmentAttachmentRow>();
  return rows.results.map((row) => ({
    attachmentId: row.id,
    assignmentId: row.assignment_id!,
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type,
    fileSize: row.file_size,
  }));
}

export async function createAssignmentRecord(
  db: HomeworkDatabase,
  content: string,
  dueAt: number,
  studentIds: number[],
  questions: QuestionInput[] = [],
  attachmentUploadKeys: string[] = [],
): Promise<AssignmentView> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AssignmentView>("create_assignment", {
      content,
      dueAt,
      studentIds,
      questions,
      attachmentUploadKeys,
      now: Date.now(),
    });
  }
  const placeholders = studentIds.map(() => "?").join(",");
  const active = await db.prepare(
    `SELECT id, class_id FROM students WHERE active = 1 AND id IN (${placeholders})`,
  )
    .bind(...studentIds)
    .all<{ id: number; class_id: number | null }>();
  if (active.results.length !== studentIds.length) {
    throw new Error("INVALID_TARGETS");
  }
  const classByStudent = new Map(active.results.map((row) => [row.id, row.class_id]));
  const now = Date.now();
  const inserted = await db.prepare(
    `INSERT INTO assignments (content, due_at, created_at, updated_at, status_changed_at)
     VALUES (?, ?, ?, ?, ?) RETURNING id, content, due_at, created_at, updated_at,
                                 status, archived_from_status, status_changed_at`,
  )
    .bind(content, dueAt, now, now, now)
    .first<AssignmentRow>();
  if (!inserted) throw new Error("ASSIGNMENT_INSERT_FAILED");
  try {
    await db.batch([
      ...studentIds.map((studentId) =>
        db.prepare(
          `INSERT INTO assignment_targets
            (assignment_id, student_id, created_at, class_id_at_publish)
           VALUES (?, ?, ?, ?)`,
        ).bind(inserted.id, studentId, now, classByStudent.get(studentId) ?? null),
      ),
      ...questions.map((question, position) => db.prepare(
        `INSERT INTO assignment_questions
          (assignment_id, position, prompt, required, max_chars)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(
        inserted.id,
        position,
        question.prompt,
        question.required ? 1 : 0,
        question.maxChars,
      )),
      // 认领暂存附件：只认未认领且未过期的行，position 按客户端给出的顺序。
      ...attachmentUploadKeys.map((uploadKey, position) => db.prepare(
        `UPDATE assignment_attachments
            SET assignment_id = ?, position = ?, expires_at = 0
          WHERE upload_key = ? AND assignment_id IS NULL AND expires_at > ?`,
      ).bind(inserted.id, position, uploadKey, now)),
    ]);
  } catch (error) {
    await db.prepare("DELETE FROM assignments WHERE id = ?").bind(inserted.id).run();
    throw error;
  }
  if (attachmentUploadKeys.length > 0) {
    const claimed = await db.prepare(
      `SELECT count(*) AS count, COALESCE(sum(file_size), 0) AS bytes
         FROM assignment_attachments WHERE assignment_id = ?`,
    ).bind(inserted.id).first<{ count: number; bytes: number }>();
    const valid = claimed && claimed.count === attachmentUploadKeys.length;
    const withinBudget = valid && claimed.bytes <= MAX_ATTACHMENT_TOTAL_BYTES;
    if (!valid || !withinBudget) {
      // 回滚认领（保留暂存行供教师重试发布），再删除作业。
      await db.prepare(
        "UPDATE assignment_attachments SET assignment_id = NULL, position = 0 WHERE assignment_id = ?",
      ).bind(inserted.id).run();
      await db.prepare("DELETE FROM assignments WHERE id = ?").bind(inserted.id).run();
      throw new Error(valid ? "ATTACHMENTS_TOO_LARGE" : "INVALID_ATTACHMENTS");
    }
  }
  const questionMap = await loadAssignmentQuestions(db, [inserted.id]);
  const attachmentMap = await loadAssignmentAttachments(db, [inserted.id]);
  return assignmentView(inserted, undefined, questionMap, undefined, undefined, attachmentMap);
}

export async function listAdminAssignments(
  db: HomeworkDatabase,
  scope: AssignmentScope = "current",
): Promise<AssignmentView[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AssignmentView[]>("list_admin_assignments", { scope });
  }
  const statusFilter = scope === "archived"
    ? "a.status = 'archived'"
    : "a.status IN ('published', 'withdrawn')";
  const result = await db.prepare(
    `SELECT a.id, a.content, a.due_at, a.created_at, a.updated_at,
            a.status, a.archived_from_status, a.status_changed_at,
            COUNT(t.student_id) AS total, COUNT(s.id) AS submitted
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
       LEFT JOIN submissions s
         ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
      WHERE ${statusFilter}
      GROUP BY a.id
      ORDER BY a.created_at DESC, a.id DESC`,
  ).all<AssignmentRow>();
  const questions = await loadAssignmentQuestions(db, result.results.map((row) => row.id));
  const attachments = await loadAssignmentAttachments(db, result.results.map((row) => row.id));
  return result.results.map((row) => (
    assignmentView(row, undefined, questions, undefined, undefined, attachments)
  ));
}

export async function listStudentAssignments(
  db: HomeworkDatabase,
  studentId: number,
): Promise<AssignmentView[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AssignmentView[]>("list_student_assignments", { studentId });
  }
  const result = await db.prepare(
    `SELECT a.id, a.content, a.due_at, a.created_at, a.updated_at,
            a.status, a.archived_from_status, a.status_changed_at,
            s.id AS submission_id, s.submitted_at, s.is_late, s.version
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
       LEFT JOIN submissions s
         ON s.assignment_id = a.id AND s.student_id = t.student_id
      WHERE t.student_id = ? AND a.status = 'published'
      ORDER BY a.due_at DESC, a.id DESC`,
  )
    .bind(studentId)
    .all<AssignmentRow>();
  const images = await loadSubmissionImages(
    db,
    result.results.flatMap((row) => row.submission_id == null ? [] : [row.submission_id]),
  );
  const questions = await loadAssignmentQuestions(db, result.results.map((row) => row.id));
  const answers = await loadSubmissionAnswers(
    db,
    result.results.flatMap((row) => row.submission_id == null ? [] : [row.submission_id]),
  );
  const feedback = await loadSubmissionFeedback(
    db,
    result.results.flatMap((row) => row.submission_id == null
      ? []
      : [{ id: row.submission_id, version: row.version! }]),
  );
  const attachments = await loadAssignmentAttachments(db, result.results.map((row) => row.id));
  return result.results.map((row) => (
    assignmentView(row, images, questions, answers, feedback, attachments)
  ));
}

interface StatusRow {
  id: number;
  display_name: string;
  class_id_at_publish: number | null;
  class_name_at_publish: string | null;
  submission_id: number | null;
  submitted_at: number | null;
  is_late: number | null;
  version: number | null;
}

export async function assignmentStatus(db: HomeworkDatabase, assignmentId: number) {
  if (isCloudBaseDatabase(db)) {
    return db.call<{
      assignment: AssignmentView;
      summary: { total: number; submitted: number; missing: number };
      students: Array<{
        id: number;
        name: string;
        status: string;
        submission?: NonNullable<AssignmentView["submission"]>;
      }>;
    } | null>("assignment_status", { assignmentId });
  }
  const assignment = await db.prepare(
    `SELECT id, content, due_at, created_at, updated_at,
            status, archived_from_status, status_changed_at
       FROM assignments WHERE id = ?`,
  )
    .bind(assignmentId)
    .first<AssignmentRow>();
  if (!assignment) return null;
  const rows = await db.prepare(
    `SELECT st.id, st.display_name, t.class_id_at_publish,
            c.name AS class_name_at_publish, s.id AS submission_id,
            s.submitted_at, s.is_late, s.version
       FROM assignment_targets t
       JOIN students st ON st.id = t.student_id
       LEFT JOIN classes c ON c.id = t.class_id_at_publish
       LEFT JOIN submissions s
         ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
      WHERE t.assignment_id = ?
      ORDER BY st.login_name`,
  )
    .bind(assignmentId)
    .all<StatusRow>();
  const images = await loadSubmissionImages(
    db,
    rows.results.flatMap((row) => row.submission_id == null ? [] : [row.submission_id]),
  );
  const questions = await loadAssignmentQuestions(db, [assignmentId]);
  const answers = await loadSubmissionAnswers(
    db,
    rows.results.flatMap((row) => row.submission_id == null ? [] : [row.submission_id]),
  );
  const feedback = await loadSubmissionFeedback(
    db,
    rows.results.flatMap((row) => row.submission_id == null
      ? []
      : [{ id: row.submission_id, version: row.version! }]),
  );
  const students = rows.results.map((row) => ({
    id: row.id,
    name: row.display_name,
    classId: row.class_id_at_publish,
    className: row.class_name_at_publish,
    status: row.submission_id === null ? "missing" : "submitted",
    ...(row.submission_id === null
      ? {}
      : {
          submission: {
            id: row.submission_id,
            submittedAt: row.submitted_at!,
            isLate: row.is_late === 1,
            version: row.version!,
            images: images.get(row.submission_id) ?? [],
            answers: answers.get(row.submission_id) ?? [],
            feedback: feedback.get(row.submission_id) ?? null,
          },
        }),
  }));
  const submitted = students.filter((student) => student.status === "submitted").length;
  const attachments = await loadAssignmentAttachments(db, [assignmentId]);
  return {
    assignment: assignmentView(assignment, undefined, questions, undefined, undefined, attachments),
    summary: { total: students.length, submitted, missing: students.length - submitted },
    students,
  };
}

export type AssignmentUpdateResult = "NOT_FOUND" | "INVALID_STATE" | AssignmentView;

export async function updateAssignmentRecord(
  db: HomeworkDatabase,
  assignmentId: number,
  values: { content?: string; dueAt?: number },
): Promise<AssignmentUpdateResult> {
  if (isCloudBaseDatabase(db)) {
    return db.call<AssignmentUpdateResult>("update_assignment", {
      assignmentId,
      ...values,
      updatedAt: Date.now(),
    });
  }
  const updatedAt = Date.now();
  const fields = ["updated_at = ?"];
  const bindings: Array<string | number> = [updatedAt];
  if (values.content !== undefined) {
    fields.unshift("content = ?");
    bindings.unshift(values.content);
  }
  if (values.dueAt !== undefined) {
    fields.unshift("due_at = ?");
    bindings.unshift(values.dueAt);
  }
  bindings.push(assignmentId);

  const [assignmentUpdate] = await db.batch<AssignmentRow>([
    db.prepare(
      `UPDATE assignments
        SET ${fields.join(", ")}
      WHERE id = ? AND status IN ('published', 'withdrawn')
      RETURNING id, content, due_at, created_at, updated_at,
                status, archived_from_status, status_changed_at`,
    ).bind(...bindings),
    db.prepare(
      `UPDATE submissions
          SET is_late = CASE WHEN submitted_at > (
            SELECT due_at FROM assignments WHERE id = ?
          ) THEN 1 ELSE 0 END
        WHERE assignment_id = ?
          AND EXISTS (
            SELECT 1 FROM assignments
             WHERE id = ? AND status IN ('published', 'withdrawn')
          )`,
    ).bind(assignmentId, assignmentId, assignmentId),
  ]);
  const updated = assignmentUpdate.results[0];
  if (!updated) {
    const existing = await db.prepare("SELECT id FROM assignments WHERE id = ?")
      .bind(assignmentId)
      .first<{ id: number }>();
    return existing ? "INVALID_STATE" : "NOT_FOUND";
  }
  const questions = await loadAssignmentQuestions(db, [assignmentId]);
  const attachments = await loadAssignmentAttachments(db, [assignmentId]);
  return assignmentView(updated, undefined, questions, undefined, undefined, attachments);
}

export async function transitionAssignment(
  db: HomeworkDatabase,
  assignmentId: number,
  action: AssignmentStateAction,
): Promise<"NOT_FOUND" | "INVALID_STATE" | AssignmentView> {
  if (isCloudBaseDatabase(db)) {
    return db.call<"NOT_FOUND" | "INVALID_STATE" | AssignmentView>("transition_assignment", {
      assignmentId,
      action,
      now: Date.now(),
    });
  }
  const current = await db.prepare(
    `SELECT id, content, due_at, created_at, updated_at,
            status, archived_from_status, status_changed_at
       FROM assignments WHERE id = ?`,
  )
    .bind(assignmentId)
    .first<AssignmentRow>();
  if (!current) return "NOT_FOUND";

  let status: AssignmentStatus;
  let archivedFromStatus: Exclude<AssignmentStatus, "archived"> | null;
  if (action === "withdraw" && current.status === "published") {
    status = "withdrawn";
    archivedFromStatus = null;
  } else if (action === "publish" && current.status === "withdrawn") {
    status = "published";
    archivedFromStatus = null;
  } else if (action === "archive" && (current.status === "published" || current.status === "withdrawn")) {
    status = "archived";
    archivedFromStatus = current.status;
  } else if (action === "unarchive" && current.status === "archived" && current.archived_from_status) {
    status = current.archived_from_status;
    archivedFromStatus = null;
  } else {
    return "INVALID_STATE";
  }

  const now = Date.now();
  const updated = await db.prepare(
    `UPDATE assignments
        SET status = ?, archived_from_status = ?, status_changed_at = ?, updated_at = ?
      WHERE id = ? AND status = ?
      RETURNING id, content, due_at, created_at, updated_at,
                status, archived_from_status, status_changed_at`,
  )
    .bind(status, archivedFromStatus, now, now, assignmentId, current.status)
    .first<AssignmentRow>();
  if (!updated) return "INVALID_STATE";
  const questions = await loadAssignmentQuestions(db, [assignmentId]);
  const attachments = await loadAssignmentAttachments(db, [assignmentId]);
  return assignmentView(updated, undefined, questions, undefined, undefined, attachments);
}

export type DeleteArchivedAssignmentResult = "NOT_FOUND" | "INVALID_STATE" | "DELETED";

export async function deleteArchivedAssignment(
  db: HomeworkDatabase,
  assignmentId: number,
): Promise<DeleteArchivedAssignmentResult> {
  if (isCloudBaseDatabase(db)) {
    return db.call<DeleteArchivedAssignmentResult>("delete_archived_assignment", {
      assignmentId,
      now: Date.now(),
    });
  }
  const now = Date.now();
  const [, , , , deleted] = await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT i.object_key, ?
         FROM submission_images i
         JOIN submissions s ON s.id = i.submission_id
         JOIN assignments a ON a.id = s.assignment_id
        WHERE a.id = ? AND a.status = 'archived'`,
    ).bind(now, assignmentId),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT i.thumbnail_key, ?
         FROM submission_images i
         JOIN submissions s ON s.id = i.submission_id
         JOIN assignments a ON a.id = s.assignment_id
        WHERE a.id = ? AND a.status = 'archived' AND i.thumbnail_key IS NOT NULL`,
    ).bind(now, assignmentId),
    // A pre-multi-image worker can leave this legacy key different from image
    // metadata. Queue it too so deletion cannot leak that object.
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT s.object_key, ?
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
        WHERE a.id = ? AND a.status = 'archived'`,
    ).bind(now, assignmentId),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT att.object_key, ?
         FROM assignment_attachments att
         JOIN assignments a ON a.id = att.assignment_id
        WHERE a.id = ? AND a.status = 'archived'`,
    ).bind(now, assignmentId),
    // This predicate is deliberately repeated on DELETE to close the
    // status-check/delete race while the batch stays atomic with queueing.
    db.prepare(
      "DELETE FROM assignments WHERE id = ? AND status = 'archived' RETURNING id",
    ).bind(assignmentId),
  ]);
  if (deleted.results[0]) return "DELETED";
  const existing = await db.prepare("SELECT id FROM assignments WHERE id = ?")
    .bind(assignmentId)
    .first<{ id: number }>();
  return existing ? "INVALID_STATE" : "NOT_FOUND";
}

export interface MonthBounds {
  month: string;
  start: number;
  end: number;
}

export interface MonthlyCleanupPreview {
  month: string;
  assignments: number;
  targets: number;
  submissions: number;
  originals: number;
  thumbnails: number;
  attachments: number;
  bytes: number;
}

interface MonthlyCleanupRow {
  assignments: number;
  targets: number;
  submissions: number;
  originals: number;
  thumbnails: number;
  attachments: number;
  bytes: number;
}

const monthlyCleanupMetricsSql = `
  SELECT
    (SELECT count(*) FROM assignments a WHERE a.due_at >= ? AND a.due_at < ?) AS assignments,
    (SELECT count(*) FROM assignment_targets t JOIN assignments a ON a.id = t.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?) AS targets,
    (SELECT count(*) FROM submissions s JOIN assignments a ON a.id = s.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?) AS submissions,
    (SELECT count(*) FROM submission_images i
      JOIN submissions s ON s.id = i.submission_id JOIN assignments a ON a.id = s.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?) AS originals,
    (SELECT count(*) FROM submission_images i
      JOIN submissions s ON s.id = i.submission_id JOIN assignments a ON a.id = s.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ? AND i.thumbnail_key IS NOT NULL) AS thumbnails,
    (SELECT count(*) FROM assignment_attachments att
      JOIN assignments a ON a.id = att.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?) AS attachments,
    (SELECT COALESCE(sum(i.file_size + COALESCE(i.thumbnail_size, 0)), 0) FROM submission_images i
      JOIN submissions s ON s.id = i.submission_id JOIN assignments a ON a.id = s.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?)
    + (SELECT COALESCE(sum(att.file_size), 0) FROM assignment_attachments att
      JOIN assignments a ON a.id = att.assignment_id
      WHERE a.due_at >= ? AND a.due_at < ?) AS bytes`;

function monthlyCleanupMetricBindings(bounds: MonthBounds): number[] {
  return Array.from({ length: 8 }, () => [bounds.start, bounds.end]).flat();
}

function monthlyCleanupGuard(expected: MonthlyCleanupPreview): { sql: string; values: number[] } {
  const fields: Array<keyof MonthlyCleanupRow> = [
    "assignments", "targets", "submissions", "originals", "thumbnails", "attachments", "bytes",
  ];
  return {
    sql: fields.map((field) => `(summary.${field} = ?)`).join(" AND "),
    values: fields.map((field) => expected[field]),
  };
}

export async function previewMonthlyCleanup(
  db: HomeworkDatabase,
  bounds: MonthBounds,
): Promise<MonthlyCleanupPreview> {
  if (isCloudBaseDatabase(db)) {
    return db.call<MonthlyCleanupPreview>("preview_monthly_cleanup", { ...bounds });
  }
  const row = await db.prepare(monthlyCleanupMetricsSql)
    .bind(...monthlyCleanupMetricBindings(bounds))
    .first<MonthlyCleanupRow>();
  if (!row) throw new Error("MONTHLY_CLEANUP_PREVIEW_FAILED");
  return { month: bounds.month, ...row };
}

export async function deleteMonthlyAssignments(
  db: HomeworkDatabase,
  bounds: MonthBounds,
  expected: MonthlyCleanupPreview,
  now = Date.now(),
): Promise<MonthlyCleanupPreview | "PREVIEW_CHANGED"> {
  if (isCloudBaseDatabase(db)) {
    return db.call<MonthlyCleanupPreview | "PREVIEW_CHANGED">("delete_monthly_assignments", {
      ...bounds,
      expected,
      now,
    });
  }
  const guard = monthlyCleanupGuard(expected);
  const guardedSummary = `EXISTS (
    SELECT 1 FROM (${monthlyCleanupMetricsSql}) summary WHERE ${guard.sql}
  )`;
  const summaryBindings = [...monthlyCleanupMetricBindings(bounds), ...guard.values];
  const [matched] = await db.batch<{ matches: number }>([
    db.prepare(
      `SELECT CASE WHEN ${guardedSummary} THEN 1 ELSE 0 END AS matches`,
    ).bind(...summaryBindings),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT keys.object_key, ?
       FROM (
         SELECT i.object_key
         FROM submission_images i
         JOIN submissions s ON s.id = i.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         WHERE a.due_at >= ? AND a.due_at < ?
         UNION
         SELECT i.thumbnail_key AS object_key
         FROM submission_images i
         JOIN submissions s ON s.id = i.submission_id
         JOIN assignments a ON a.id = s.assignment_id
         WHERE a.due_at >= ? AND a.due_at < ? AND i.thumbnail_key IS NOT NULL
         UNION
         SELECT s.object_key
         FROM submissions s JOIN assignments a ON a.id = s.assignment_id
         WHERE a.due_at >= ? AND a.due_at < ?
         UNION
         SELECT att.object_key
         FROM assignment_attachments att JOIN assignments a ON a.id = att.assignment_id
         WHERE a.due_at >= ? AND a.due_at < ?
       ) keys
       WHERE ${guardedSummary}`,
    ).bind(
      now,
      bounds.start, bounds.end,
      bounds.start, bounds.end,
      bounds.start, bounds.end,
      bounds.start, bounds.end,
      ...summaryBindings,
    ),
    db.prepare(
      `DELETE FROM assignments
       WHERE due_at >= ? AND due_at < ? AND ${guardedSummary}`,
    ).bind(bounds.start, bounds.end, ...summaryBindings),
  ]);
  if (matched.results[0]?.matches !== 1) return "PREVIEW_CHANGED";
  return expected;
}

export interface SubmissionView {
  id: number;
  assignmentId: number;
  studentId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
  version: number;
  submittedAt: number;
  isLate: boolean;
  images: SubmissionImageView[];
  answers: SubmissionAnswerView[];
  feedback: SubmissionFeedbackView | null;
}

export interface SubmissionAnswerView {
  questionId: number;
  answer: string;
  updatedAt: number;
}

export interface SubmissionQuestionFeedbackView {
  questionId: number;
  comment: string;
  reviewedVersion: number;
  updatedAt: number;
}

export interface SubmissionFeedbackView {
  overallComment: string;
  imageComment: string;
  questionComments: SubmissionQuestionFeedbackView[];
  reviewedVersion: number;
  updatedAt: number;
  isStale: boolean;
}

export interface SubmissionImageView {
  id: number;
  submissionId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
  thumbnailObjectKey: string | null;
  thumbnailSize: number | null;
  position: number;
  createdAt: number;
}

interface SubmissionRow {
  id: number;
  assignment_id: number;
  student_id: number;
  object_key: string;
  content_type: string;
  file_size: number;
  version: number;
  submitted_at: number;
  is_late: number;
}

interface SubmissionImageRow {
  id: number;
  submission_id: number;
  object_key: string;
  content_type: string;
  file_size: number;
  thumbnail_key: string | null;
  thumbnail_size: number | null;
  position: number;
  created_at: number;
}

interface SubmissionImageJoinRow {
  id: number | null;
  submission_id: number;
  object_key: string | null;
  content_type: string | null;
  file_size: number | null;
  thumbnail_key: string | null;
  thumbnail_size: number | null;
  position: number | null;
  created_at: number | null;
  legacy_object_key: string;
  legacy_content_type: string;
  legacy_file_size: number;
  legacy_submitted_at: number;
  legacy_version: number;
}

interface SubmissionAnswerRow {
  submission_id: number;
  question_id: number;
  answer: string;
  updated_at: number;
}

interface SubmissionFeedbackRow {
  submission_id: number;
  comment: string;
  reviewed_version: number;
  updated_at: number;
}

interface SubmissionQuestionFeedbackRow extends SubmissionFeedbackRow {
  question_id: number;
  position: number;
}

export interface LegacySubmissionImageSnapshot {
  submissionId: number;
  objectKey: string;
  version: number;
  needsRepair: boolean;
}

function submissionView(
  row: SubmissionRow,
  images: SubmissionImageView[] = [],
  answers: SubmissionAnswerView[] = [],
  feedback: SubmissionFeedbackView | null = null,
): SubmissionView {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    studentId: row.student_id,
    objectKey: row.object_key,
    contentType: row.content_type,
    fileSize: row.file_size,
    version: row.version,
    submittedAt: row.submitted_at,
    isLate: row.is_late === 1,
    images,
    answers,
    feedback,
  };
}

async function loadSubmissionFeedback(
  db: D1Database,
  submissions: Array<{ id: number; version: number }>,
): Promise<Map<number, SubmissionFeedbackView>> {
  const versions = new Map(submissions.map((submission) => [submission.id, submission.version]));
  const ids = [...versions.keys()];
  const result = new Map<number, SubmissionFeedbackView>();
  if (ids.length === 0) return result;
  const placeholders = ids.map(() => "?").join(",");
  const [overallRows, questionRows, imageRows] = await db.batch<
    SubmissionFeedbackRow | SubmissionQuestionFeedbackRow
  >([
    db.prepare(
      `SELECT submission_id, comment, reviewed_version, updated_at
         FROM submission_feedback WHERE submission_id IN (${placeholders})`,
    ).bind(...ids),
    db.prepare(
      `SELECT f.submission_id, f.question_id, f.comment,
              f.reviewed_version, f.updated_at, q.position
         FROM submission_answer_feedback f
         JOIN assignment_questions q ON q.id = f.question_id
        WHERE f.submission_id IN (${placeholders})
        ORDER BY f.submission_id, q.position`,
    ).bind(...ids),
    db.prepare(
      `SELECT submission_id, comment, reviewed_version, updated_at
         FROM submission_image_feedback WHERE submission_id IN (${placeholders})`,
    ).bind(...ids),
  ]);
  const overall = new Map(
    (overallRows.results as SubmissionFeedbackRow[]).map((row) => [row.submission_id, row]),
  );
  const image = new Map(
    (imageRows.results as SubmissionFeedbackRow[]).map((row) => [row.submission_id, row]),
  );
  const perQuestion = new Map<number, SubmissionQuestionFeedbackRow[]>();
  for (const row of questionRows.results as SubmissionQuestionFeedbackRow[]) {
    const entries = perQuestion.get(row.submission_id) ?? [];
    entries.push(row);
    perQuestion.set(row.submission_id, entries);
  }
  for (const id of ids) {
    const overallRow = overall.get(id);
    const imageRow = image.get(id);
    const questionEntries = perQuestion.get(id) ?? [];
    const reviewedVersion = overallRow?.reviewed_version
      ?? questionEntries[0]?.reviewed_version
      ?? imageRow?.reviewed_version;
    if (reviewedVersion === undefined) continue;
    const updatedAt = Math.max(
      overallRow?.updated_at ?? 0,
      ...questionEntries.map((entry) => entry.updated_at),
      imageRow?.updated_at ?? 0,
    );
    result.set(id, {
      overallComment: overallRow?.comment ?? "",
      imageComment: imageRow?.comment ?? "",
      questionComments: questionEntries.map((entry) => ({
        questionId: entry.question_id,
        comment: entry.comment,
        reviewedVersion: entry.reviewed_version,
        updatedAt: entry.updated_at,
      })),
      reviewedVersion,
      updatedAt,
      isStale: reviewedVersion < (versions.get(id) ?? reviewedVersion),
    });
  }
  return result;
}

async function loadSubmissionAnswers(
  db: D1Database,
  submissionIds: number[],
): Promise<Map<number, SubmissionAnswerView[]>> {
  const uniqueIds = [...new Set(submissionIds)];
  const answers = new Map<number, SubmissionAnswerView[]>();
  if (uniqueIds.length === 0) return answers;
  const placeholders = uniqueIds.map(() => "?").join(",");
  const result = await db.prepare(
    `SELECT a.submission_id, a.question_id, a.answer, a.updated_at
       FROM submission_answers a
       JOIN assignment_questions q ON q.id = a.question_id
      WHERE a.submission_id IN (${placeholders})
      ORDER BY a.submission_id, q.position`,
  ).bind(...uniqueIds).all<SubmissionAnswerRow>();
  for (const row of result.results) {
    const entries = answers.get(row.submission_id) ?? [];
    entries.push({ questionId: row.question_id, answer: row.answer, updatedAt: row.updated_at });
    answers.set(row.submission_id, entries);
  }
  return answers;
}

function submissionImageView(row: SubmissionImageRow): SubmissionImageView {
  return {
    id: row.id,
    submissionId: row.submission_id,
    objectKey: row.object_key,
    contentType: row.content_type,
    fileSize: row.file_size,
    thumbnailObjectKey: row.thumbnail_key,
    thumbnailSize: row.thumbnail_size,
    position: row.position,
    createdAt: row.created_at,
  };
}

export async function legacySubmissionImageSnapshot(
  db: D1Database,
  submissionId: number,
): Promise<LegacySubmissionImageSnapshot | null> {
  const row = await db.prepare(
    `SELECT s.id, s.object_key, s.version,
            (SELECT i.object_key FROM submission_images i
              WHERE i.submission_id = s.id ORDER BY i.position LIMIT 1) AS first_image_key
       FROM submissions s WHERE s.id = ?`,
  ).bind(submissionId).first<{
    id: number;
    object_key: string;
    version: number;
    first_image_key: string | null;
  }>();
  return row ? {
    submissionId: row.id,
    objectKey: row.object_key,
    version: row.version,
    needsRepair: row.first_image_key !== row.object_key,
  } : null;
}

async function repairLegacySubmissionImageSnapshots(
  db: D1Database,
  snapshots: LegacySubmissionImageSnapshot[],
): Promise<Set<number>> {
  if (snapshots.length === 0) return new Set();
  const now = Date.now();
  const statements = snapshots.flatMap((snapshot) => {
    const matchesSnapshot = `EXISTS (
      SELECT 1 FROM submissions s
       WHERE s.id = ? AND s.object_key = ? AND s.version = ?
    )`;
    return [
      db.prepare(
        `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
         SELECT i.object_key, ? FROM submission_images i
          WHERE i.submission_id = ? AND i.object_key <> ? AND ${matchesSnapshot}`,
      ).bind(
        now,
        snapshot.submissionId,
        snapshot.objectKey,
        snapshot.submissionId,
        snapshot.objectKey,
        snapshot.version,
      ),
      db.prepare(
        `DELETE FROM submission_images
          WHERE submission_id = ? AND ${matchesSnapshot}`,
      ).bind(
        snapshot.submissionId,
        snapshot.submissionId,
        snapshot.objectKey,
        snapshot.version,
      ),
      db.prepare(
        `INSERT INTO submission_images
          (submission_id, object_key, content_type, file_size, position, created_at)
         SELECT s.id, s.object_key, s.content_type, s.file_size, 0, s.submitted_at
           FROM submissions s
          WHERE s.id = ? AND s.object_key = ? AND s.version = ?`,
      ).bind(snapshot.submissionId, snapshot.objectKey, snapshot.version),
    ];
  });
  const results = await db.batch(statements);
  return new Set(snapshots.flatMap((snapshot, index) =>
    (results[index * 3 + 2].meta.changes ?? 0) > 0 ? [snapshot.submissionId] : [],
  ));
}

export async function repairLegacySubmissionImagesFromSnapshot(
  db: D1Database,
  snapshot: LegacySubmissionImageSnapshot,
): Promise<boolean> {
  return (await repairLegacySubmissionImageSnapshots(db, [snapshot])).has(snapshot.submissionId);
}

export async function reconcileLegacySubmissionImages(
  db: D1Database,
  submissionId: number,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const snapshot = await legacySubmissionImageSnapshot(db, submissionId);
    if (!snapshot || !snapshot.needsRepair) return;
    if (await repairLegacySubmissionImagesFromSnapshot(db, snapshot)) return;
  }
}

async function loadSubmissionImages(
  db: D1Database,
  submissionIds: number[],
  remainingRepairAttempts = 2,
): Promise<Map<number, SubmissionImageView[]>> {
  const images = new Map<number, SubmissionImageView[]>();
  if (submissionIds.length === 0) return images;
  const placeholders = submissionIds.map(() => "?").join(",");
  const result = await db.prepare(
    `SELECT i.id, s.id AS submission_id, i.object_key, i.content_type, i.file_size,
            i.thumbnail_key, i.thumbnail_size, i.position, i.created_at,
            s.object_key AS legacy_object_key, s.content_type AS legacy_content_type,
            s.file_size AS legacy_file_size, s.submitted_at AS legacy_submitted_at,
            s.version AS legacy_version
       FROM submissions s
       LEFT JOIN submission_images i ON i.submission_id = s.id
      WHERE s.id IN (${placeholders})
      ORDER BY s.id, i.position`,
  ).bind(...submissionIds).all<SubmissionImageJoinRow>();
  const staleGroups = new Map<number, SubmissionImageJoinRow[]>();
  for (const row of result.results) {
    const group = staleGroups.get(row.submission_id) ?? [];
    group.push(row);
    staleGroups.set(row.submission_id, group);
    if (row.id === null) continue;
    const entries = images.get(row.submission_id) ?? [];
    entries.push(submissionImageView(row as SubmissionImageRow));
    images.set(row.submission_id, entries);
  }
  const outdated = [...staleGroups.entries()].filter(([, rows]) =>
    rows[0].object_key !== rows[0].legacy_object_key,
  );
  if (outdated.length > 0) {
    if (remainingRepairAttempts === 0) return images;
    await repairLegacySubmissionImageSnapshots(db, outdated.map(([submissionId, rows]) => ({
      submissionId,
      objectKey: rows[0].legacy_object_key,
      version: rows[0].legacy_version,
      needsRepair: true,
    })));
    return loadSubmissionImages(db, submissionIds, remainingRepairAttempts - 1);
  }
  return images;
}

export async function targetAssignment(
  db: HomeworkDatabase,
  assignmentId: number,
  studentId: number,
): Promise<{
  dueAt: number;
  status: AssignmentStatus;
  questions: AssignmentQuestionView[];
} | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<{
      dueAt: number;
      status: AssignmentStatus;
      questions: AssignmentQuestionView[];
    } | null>("target_assignment", {
      assignmentId,
      studentId,
    });
  }
  const row = await db.prepare(
    `SELECT a.due_at, a.status, a.archived_from_status, a.status_changed_at
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = ? AND t.student_id = ?`,
  )
    .bind(assignmentId, studentId)
    .first<{
      due_at: number;
      status: AssignmentStatus;
      archived_from_status: Exclude<AssignmentStatus, "archived"> | null;
      status_changed_at: number;
    }>();
  if (!row) return null;
  const questions = await loadAssignmentQuestions(db, [assignmentId]);
  return { dueAt: row.due_at, status: row.status, questions: questions.get(assignmentId) ?? [] };
}

export async function existingSubmission(
  db: HomeworkDatabase,
  assignmentId: number,
  studentId: number,
): Promise<SubmissionView | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<SubmissionView | null>("existing_submission", { assignmentId, studentId });
  }
  const row = await db.prepare(
    `SELECT id, assignment_id, student_id, object_key, content_type,
            file_size, version, submitted_at, is_late
       FROM submissions WHERE assignment_id = ? AND student_id = ?`,
  )
    .bind(assignmentId, studentId)
    .first<SubmissionRow>();
  if (!row) return null;
  await reconcileLegacySubmissionImages(db, row.id);
  const images = await loadSubmissionImages(db, [row.id]);
  const answers = await loadSubmissionAnswers(db, [row.id]);
  const feedback = await loadSubmissionFeedback(db, [{ id: row.id, version: row.version }]);
  return submissionView(
    row,
    images.get(row.id) ?? [],
    answers.get(row.id) ?? [],
    feedback.get(row.id) ?? null,
  );
}

export class SubmissionNotEligibleError extends Error {
  constructor() {
    super("SUBMISSION_NOT_ELIGIBLE");
  }
}

export class SubmissionVersionConflictError extends Error {
  constructor() {
    super("SUBMISSION_VERSION_CONFLICT");
  }
}

export class SubmissionFeedbackTargetError extends Error {
  constructor(message: "SUBMISSION_NOT_FOUND" | "INVALID_FEEDBACK_QUESTIONS") {
    super(message);
  }
}

export async function saveSubmissionFeedback(
  db: HomeworkDatabase,
  values: {
    submissionId: number;
    expectedVersion: number;
    overallComment: string;
    imageComment: string;
    questionComments: Array<{ questionId: number; comment: string }>;
    updatedAt: number;
  },
): Promise<SubmissionFeedbackView | null> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<
      SubmissionFeedbackView | null | "SUBMISSION_NOT_FOUND" | "SUBMISSION_VERSION_CONFLICT"
      | "INVALID_FEEDBACK_QUESTIONS"
    >("save_submission_feedback", { ...values });
    if (result === "SUBMISSION_VERSION_CONFLICT") throw new SubmissionVersionConflictError();
    if (result === "SUBMISSION_NOT_FOUND" || result === "INVALID_FEEDBACK_QUESTIONS") {
      throw new SubmissionFeedbackTargetError(result);
    }
    return result;
  }

  const submission = await db.prepare(
    "SELECT assignment_id, version FROM submissions WHERE id = ?",
  ).bind(values.submissionId).first<{ assignment_id: number; version: number }>();
  if (!submission) throw new SubmissionFeedbackTargetError("SUBMISSION_NOT_FOUND");
  if (submission.version !== values.expectedVersion) throw new SubmissionVersionConflictError();

  const questionIds = values.questionComments.map((entry) => entry.questionId);
  if (new Set(questionIds).size !== questionIds.length) {
    throw new SubmissionFeedbackTargetError("INVALID_FEEDBACK_QUESTIONS");
  }
  if (questionIds.length > 0) {
    const placeholders = questionIds.map(() => "?").join(",");
    const count = await db.prepare(
      `SELECT COUNT(*) AS count FROM assignment_questions
        WHERE assignment_id = ? AND id IN (${placeholders})`,
    ).bind(submission.assignment_id, ...questionIds).first<number>("count");
    if (count !== questionIds.length) {
      throw new SubmissionFeedbackTargetError("INVALID_FEEDBACK_QUESTIONS");
    }
  }

  const guard = `EXISTS (
    SELECT 1 FROM submissions WHERE id = ? AND version = ?
  )`;
  const statements: D1PreparedStatement[] = [
    db.prepare("SELECT version FROM submissions WHERE id = ? AND version = ?")
      .bind(values.submissionId, values.expectedVersion),
    db.prepare(`DELETE FROM submission_feedback WHERE submission_id = ? AND ${guard}`)
      .bind(values.submissionId, values.submissionId, values.expectedVersion),
  ];
  if (values.overallComment) {
    statements.push(db.prepare(
      `INSERT INTO submission_feedback
        (submission_id, comment, reviewed_version, updated_at)
       SELECT ?, ?, ?, ? WHERE ${guard}`,
    ).bind(
      values.submissionId,
      values.overallComment,
      values.expectedVersion,
      values.updatedAt,
      values.submissionId,
      values.expectedVersion,
    ));
  }
  statements.push(
    db.prepare(`DELETE FROM submission_image_feedback WHERE submission_id = ? AND ${guard}`)
      .bind(values.submissionId, values.submissionId, values.expectedVersion),
  );
  if (values.imageComment) {
    statements.push(db.prepare(
      `INSERT INTO submission_image_feedback
        (submission_id, comment, reviewed_version, updated_at)
       SELECT ?, ?, ?, ? WHERE ${guard}`,
    ).bind(
      values.submissionId,
      values.imageComment,
      values.expectedVersion,
      values.updatedAt,
      values.submissionId,
      values.expectedVersion,
    ));
  }
  statements.push(
    db.prepare(`DELETE FROM submission_answer_feedback WHERE submission_id = ? AND ${guard}`)
      .bind(values.submissionId, values.submissionId, values.expectedVersion),
  );
  for (const entry of values.questionComments.filter((item) => item.comment)) {
    statements.push(db.prepare(
      `INSERT INTO submission_answer_feedback
        (submission_id, question_id, comment, reviewed_version, updated_at)
       SELECT ?, ?, ?, ?, ? WHERE ${guard}`,
    ).bind(
      values.submissionId,
      entry.questionId,
      entry.comment,
      values.expectedVersion,
      values.updatedAt,
      values.submissionId,
      values.expectedVersion,
    ));
  }
  const results = await db.batch<{ version: number }>(statements);
  if (!results[0].results[0]) throw new SubmissionVersionConflictError();
  const feedback = await loadSubmissionFeedback(db, [{
    id: values.submissionId,
    version: values.expectedVersion,
  }]);
  return feedback.get(values.submissionId) ?? null;
}

export async function saveSubmissionWithImages(
  db: HomeworkDatabase,
  values: {
    assignmentId: number;
    studentId: number;
    images: Array<{
      objectKey: string;
      contentType: string;
      fileSize: number;
      thumbnailObjectKey?: string;
      thumbnailSize?: number;
    }>;
    answers?: Array<{ questionId: number; answer: string }>;
    submittedAt: number;
  },
): Promise<SubmissionView & { obsoleteObjectKeys: string[] }> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<
      (SubmissionView & { obsoleteObjectKeys: string[] }) | "SUBMISSION_NOT_ELIGIBLE"
    >("save_submission_with_images", values);
    if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
    return result;
  }
  const answers = values.answers ?? [];
  const prior = await db.prepare(
    `SELECT object_key FROM submissions WHERE assignment_id = ? AND student_id = ?
     UNION
     SELECT i.object_key FROM submission_images i
     JOIN submissions s ON s.id = i.submission_id
     WHERE s.assignment_id = ? AND s.student_id = ?
     UNION
     SELECT i.thumbnail_key AS object_key FROM submission_images i
     JOIN submissions s ON s.id = i.submission_id
     WHERE s.assignment_id = ? AND s.student_id = ? AND i.thumbnail_key IS NOT NULL`,
  ).bind(
    values.assignmentId,
    values.studentId,
    values.assignmentId,
    values.studentId,
    values.assignmentId,
    values.studentId,
  ).all<{ object_key: string }>();
  const firstImage = values.images[0];
  if (!firstImage || values.images.length > MAX_IMAGES) throw new Error("INVALID_SUBMISSION_IMAGES");
  const eligible = `EXISTS (
    SELECT 1 FROM assignments a
    JOIN assignment_targets t ON t.assignment_id = a.id
    WHERE a.id = ? AND t.student_id = ? AND a.status = 'published'
  )`;
  const submission = db.prepare(
    `INSERT INTO submissions
      (assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
     SELECT ?, ?, ?, ?, ?, 1, ?, CASE WHEN ? > a.due_at THEN 1 ELSE 0 END
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = ? AND t.student_id = ? AND a.status = 'published'
     ON CONFLICT(assignment_id, student_id) DO UPDATE SET
       object_key = excluded.object_key,
       content_type = excluded.content_type,
       file_size = excluded.file_size,
       version = submissions.version + 1,
       submitted_at = excluded.submitted_at,
       is_late = excluded.is_late
     RETURNING id, assignment_id, student_id, object_key, content_type,
               file_size, version, submitted_at, is_late`,
    )
    .bind(
      values.assignmentId,
      values.studentId,
      firstImage.objectKey,
      firstImage.contentType,
      firstImage.fileSize,
      values.submittedAt,
      values.submittedAt,
      values.assignmentId,
      values.studentId,
    );
  const submissionId = "(SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?)";
  const statements: D1PreparedStatement[] = [
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT object_key, ? FROM submissions
       WHERE assignment_id = ? AND student_id = ? AND ${eligible}`,
    ).bind(
      values.submittedAt,
      values.assignmentId,
      values.studentId,
      values.assignmentId,
      values.studentId,
    ),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT i.object_key, ? FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id
       WHERE s.assignment_id = ? AND s.student_id = ? AND ${eligible}`,
    ).bind(
      values.submittedAt,
      values.assignmentId,
      values.studentId,
      values.assignmentId,
      values.studentId,
    ),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT i.thumbnail_key, ? FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id
       WHERE s.assignment_id = ? AND s.student_id = ?
         AND i.thumbnail_key IS NOT NULL AND ${eligible}`,
    ).bind(
      values.submittedAt,
      values.assignmentId,
      values.studentId,
      values.assignmentId,
      values.studentId,
    ),
    submission,
    db.prepare(`DELETE FROM submission_images
                 WHERE submission_id = ${submissionId} AND ${eligible}`)
      .bind(values.assignmentId, values.studentId, values.assignmentId, values.studentId),
    ...values.images.map((image, position) => db.prepare(
      `INSERT INTO submission_images
        (submission_id, object_key, content_type, file_size, thumbnail_key, thumbnail_size, position, created_at)
       SELECT ${submissionId}, ?, ?, ?, ?, ?, ?, ? WHERE ${eligible}
       RETURNING id, submission_id, object_key, content_type, file_size,
                 thumbnail_key, thumbnail_size, position, created_at`,
    ).bind(
      values.assignmentId,
      values.studentId,
      image.objectKey,
      image.contentType,
      image.fileSize,
      image.thumbnailObjectKey ?? null,
      image.thumbnailSize ?? null,
      position,
      values.submittedAt,
      values.assignmentId,
      values.studentId,
    )),
    db.prepare(`DELETE FROM submission_answers
                 WHERE submission_id = ${submissionId} AND ${eligible}`)
      .bind(values.assignmentId, values.studentId, values.assignmentId, values.studentId),
    ...answers.map((answer) => db.prepare(
      `INSERT INTO submission_answers (submission_id, question_id, answer, updated_at)
       SELECT ${submissionId}, ?, ?, ? WHERE ${eligible}`,
    ).bind(
      values.assignmentId,
      values.studentId,
      answer.questionId,
      answer.answer,
      values.submittedAt,
      values.assignmentId,
      values.studentId,
    )),
  ];
  const results = await db.batch<SubmissionRow | SubmissionImageRow>(statements);
  const row = results[3].results[0] as SubmissionRow | undefined;
  if (!row) throw new SubmissionNotEligibleError();
  const imageResults = results.slice(5, 5 + values.images.length)
    .map((result) => result.results[0] as SubmissionImageRow);
  const feedback = await loadSubmissionFeedback(db, [{ id: row.id, version: row.version }]);
  return {
    ...submissionView(
      row,
      imageResults.map(submissionImageView),
      answers.map((answer) => ({ ...answer, updatedAt: values.submittedAt })),
      feedback.get(row.id) ?? null,
    ),
    obsoleteObjectKeys: prior.results.map((image) => image.object_key),
  };
}

export interface SubmissionDraftImageView {
  id: number;
  position: number;
  uploadKey: string;
  objectKey: string;
  contentType: string;
  fileSize: number;
  thumbnailObjectKey: string;
  thumbnailSize: number;
  createdAt: number;
}

export interface SubmissionDraftView {
  id: string;
  studentId: number;
  assignmentId: number;
  status: "active" | "completed" | "abandoned";
  completionKey: string | null;
  completedSubmissionId: number | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  images: SubmissionDraftImageView[];
}

interface SubmissionDraftRow {
  id: string;
  student_id: number;
  assignment_id: number;
  status: "active" | "completed" | "abandoned";
  completion_key: string | null;
  completed_submission_id: number | null;
  created_at: number;
  updated_at: number;
  expires_at: number;
}

interface SubmissionDraftImageRow {
  id: number;
  draft_id: string;
  position: number;
  upload_key: string;
  object_key: string;
  content_type: string;
  file_size: number;
  thumbnail_key: string;
  thumbnail_size: number;
  created_at: number;
}

export class SubmissionDraftError extends Error {
  constructor(public readonly code:
    | "DRAFT_NOT_FOUND"
    | "DRAFT_EXPIRED"
    | "DRAFT_COMPLETION_CONFLICT"
    | "DRAFT_IMAGES_INVALID") {
    super(code);
  }
}

function submissionDraftImageView(row: SubmissionDraftImageRow): SubmissionDraftImageView {
  return {
    id: row.id,
    position: row.position,
    uploadKey: row.upload_key,
    objectKey: row.object_key,
    contentType: row.content_type,
    fileSize: row.file_size,
    thumbnailObjectKey: row.thumbnail_key,
    thumbnailSize: row.thumbnail_size,
    createdAt: row.created_at,
  };
}

function submissionDraftView(
  row: SubmissionDraftRow,
  images: SubmissionDraftImageView[],
): SubmissionDraftView {
  return {
    id: row.id,
    studentId: row.student_id,
    assignmentId: row.assignment_id,
    status: row.status,
    completionKey: row.completion_key,
    completedSubmissionId: row.completed_submission_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    expiresAt: row.expires_at,
    images,
  };
}

async function loadSubmissionDraftImages(
  db: D1Database,
  draftId: string,
): Promise<SubmissionDraftImageView[]> {
  const rows = await db.prepare(
    `SELECT id, draft_id, position, upload_key, object_key, content_type,
            file_size, thumbnail_key, thumbnail_size, created_at
       FROM submission_draft_images
      WHERE draft_id = ? ORDER BY position, id`,
  ).bind(draftId).all<SubmissionDraftImageRow>();
  return rows.results.map(submissionDraftImageView);
}

export async function submissionDraftById(
  db: HomeworkDatabase,
  draftId: string,
  studentId: number,
): Promise<SubmissionDraftView | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<SubmissionDraftView | null>("submission_draft_by_id", { draftId, studentId });
  }
  const row = await db.prepare(
    `SELECT id, student_id, assignment_id, status, completion_key,
            completed_submission_id, created_at, updated_at, expires_at
       FROM submission_drafts
      WHERE id = ? AND student_id = ? AND status = 'active'`,
  ).bind(draftId, studentId).first<SubmissionDraftRow>();
  if (!row) return null;
  return submissionDraftView(row, await loadSubmissionDraftImages(db, row.id));
}

export async function createOrResumeSubmissionDraft(
  db: HomeworkDatabase,
  input: {
    id: string;
    studentId: number;
    assignmentId: number;
    createdAt: number;
    expiresAt: number;
  },
): Promise<SubmissionDraftView> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<SubmissionDraftView | "SUBMISSION_NOT_ELIGIBLE">(
      "create_or_resume_submission_draft",
      input,
    );
    if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
    return result;
  }
  const existing = await db.prepare(
    `SELECT id, student_id, assignment_id, status, completion_key,
            completed_submission_id, created_at, updated_at, expires_at
       FROM submission_drafts
      WHERE student_id = ? AND assignment_id = ? AND status = 'active'`,
  ).bind(input.studentId, input.assignmentId).first<SubmissionDraftRow>();
  if (existing && existing.expires_at > input.createdAt) {
    return submissionDraftView(existing, await loadSubmissionDraftImages(db, existing.id));
  }
  if (existing) await expireSubmissionDrafts(db, input.createdAt, 20);
  const row = await db.prepare(
    `INSERT INTO submission_drafts
      (id, student_id, assignment_id, status, created_at, updated_at, expires_at)
     SELECT ?, ?, ?, 'active', ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM assignments a
        JOIN assignment_targets t ON t.assignment_id = a.id
        WHERE a.id = ? AND t.student_id = ? AND a.status = 'published'
      )
     RETURNING id, student_id, assignment_id, status, completion_key,
               completed_submission_id, created_at, updated_at, expires_at`,
  ).bind(
    input.id,
    input.studentId,
    input.assignmentId,
    input.createdAt,
    input.createdAt,
    input.expiresAt,
    input.assignmentId,
    input.studentId,
  ).first<SubmissionDraftRow>();
  if (!row) throw new SubmissionNotEligibleError();
  return submissionDraftView(row, []);
}

export async function addSubmissionDraftImage(
  db: HomeworkDatabase,
  input: {
    draftId: string;
    studentId: number;
    uploadKey: string;
    position: number;
    objectKey: string;
    contentType: string;
    fileSize: number;
    thumbnailObjectKey: string;
    thumbnailSize: number;
    createdAt: number;
  },
): Promise<SubmissionDraftImageView> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<SubmissionDraftImageView | "DRAFT_NOT_FOUND">(
      "add_submission_draft_image",
      input,
    );
    if (result === "DRAFT_NOT_FOUND") throw new SubmissionDraftError("DRAFT_NOT_FOUND");
    return result;
  }
  const prior = await db.prepare(
    `SELECT i.id, i.draft_id, i.position, i.upload_key, i.object_key, i.content_type,
            i.file_size, i.thumbnail_key, i.thumbnail_size, i.created_at
       FROM submission_draft_images i
       JOIN submission_drafts d ON d.id = i.draft_id
      WHERE i.draft_id = ? AND d.student_id = ? AND i.upload_key = ?`,
  ).bind(input.draftId, input.studentId, input.uploadKey).first<SubmissionDraftImageRow>();
  if (prior) return submissionDraftImageView(prior);
  const row = await db.prepare(
    `INSERT INTO submission_draft_images
      (draft_id, position, upload_key, object_key, content_type, file_size,
       thumbnail_key, thumbnail_size, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE EXISTS (
        SELECT 1 FROM submission_drafts d
        WHERE d.id = ? AND d.student_id = ? AND d.status = 'active' AND d.expires_at > ?
      )
     RETURNING id, draft_id, position, upload_key, object_key, content_type,
               file_size, thumbnail_key, thumbnail_size, created_at`,
  ).bind(
    input.draftId,
    input.position,
    input.uploadKey,
    input.objectKey,
    input.contentType,
    input.fileSize,
    input.thumbnailObjectKey,
    input.thumbnailSize,
    input.createdAt,
    input.draftId,
    input.studentId,
    input.createdAt,
  ).first<SubmissionDraftImageRow>();
  if (!row) throw new SubmissionDraftError("DRAFT_NOT_FOUND");
  await db.prepare("UPDATE submission_drafts SET updated_at = ? WHERE id = ?")
    .bind(input.createdAt, input.draftId).run();
  return submissionDraftImageView(row);
}

export async function removeSubmissionDraftImage(
  db: HomeworkDatabase,
  input: { draftId: string; studentId: number; imageId: number; removedAt: number },
): Promise<string[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<string[]>("remove_submission_draft_image", input);
  }
  const row = await db.prepare(
    `SELECT i.object_key, i.thumbnail_key
       FROM submission_draft_images i
       JOIN submission_drafts d ON d.id = i.draft_id
      WHERE i.id = ? AND i.draft_id = ? AND d.student_id = ? AND d.status = 'active'`,
  ).bind(input.imageId, input.draftId, input.studentId).first<{
    object_key: string;
    thumbnail_key: string;
  }>();
  if (!row) return [];
  await db.batch([
    db.prepare("DELETE FROM submission_draft_images WHERE id = ? AND draft_id = ?")
      .bind(input.imageId, input.draftId),
    db.prepare("UPDATE submission_drafts SET updated_at = ? WHERE id = ?")
      .bind(input.removedAt, input.draftId),
  ]);
  return [row.object_key, row.thumbnail_key];
}

export async function abandonSubmissionDraft(
  db: HomeworkDatabase,
  input: { draftId: string; studentId: number; abandonedAt: number },
): Promise<string[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<string[]>("abandon_submission_draft", input);
  }
  const images = await db.prepare(
    `SELECT i.object_key, i.thumbnail_key
       FROM submission_draft_images i
       JOIN submission_drafts d ON d.id = i.draft_id
      WHERE d.id = ? AND d.student_id = ? AND d.status = 'active'
      ORDER BY i.position`,
  ).bind(input.draftId, input.studentId).all<{ object_key: string; thumbnail_key: string }>();
  const keys = images.results.flatMap((image) => [image.object_key, image.thumbnail_key]);
  const statements: D1PreparedStatement[] = keys.map((key) => db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)`,
  ).bind(key, input.abandonedAt));
  statements.push(
    db.prepare(
      `UPDATE submission_drafts SET status = 'abandoned', updated_at = ?
        WHERE id = ? AND student_id = ? AND status = 'active'`,
    ).bind(input.abandonedAt, input.draftId, input.studentId),
    db.prepare("DELETE FROM submission_draft_images WHERE draft_id = ?").bind(input.draftId),
  );
  await db.batch(statements);
  return keys;
}

export async function completeSubmissionDraft(
  db: HomeworkDatabase,
  input: {
    draftId: string;
    studentId: number;
    completionKey: string;
    answers: Array<{ questionId: number; answer: string }>;
    submittedAt: number;
  },
): Promise<SubmissionView & { obsoleteObjectKeys: string[] }> {
  if (isCloudBaseDatabase(db)) {
    const result = await db.call<
      (SubmissionView & { obsoleteObjectKeys: string[] })
      | "SUBMISSION_NOT_ELIGIBLE"
      | "DRAFT_NOT_FOUND"
      | "DRAFT_EXPIRED"
      | "DRAFT_COMPLETION_CONFLICT"
      | "DRAFT_IMAGES_INVALID"
    >("complete_submission_draft", input);
    if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
    if (typeof result === "string") throw new SubmissionDraftError(result);
    return result;
  }
  const raw = await db.prepare(
    `SELECT id, student_id, assignment_id, status, completion_key,
            completed_submission_id, created_at, updated_at, expires_at
       FROM submission_drafts WHERE id = ? AND student_id = ?`,
  ).bind(input.draftId, input.studentId).first<SubmissionDraftRow>();
  if (!raw) throw new SubmissionDraftError("DRAFT_NOT_FOUND");
  if (raw.status === "completed") {
    if (raw.completion_key !== input.completionKey || raw.completed_submission_id === null) {
      throw new SubmissionDraftError("DRAFT_COMPLETION_CONFLICT");
    }
    const prior = await submissionById(db, raw.completed_submission_id);
    if (!prior) throw new SubmissionDraftError("DRAFT_NOT_FOUND");
    return { ...prior, obsoleteObjectKeys: [] };
  }
  if (raw.status !== "active") throw new SubmissionDraftError("DRAFT_NOT_FOUND");
  if (raw.expires_at <= input.submittedAt) throw new SubmissionDraftError("DRAFT_EXPIRED");
  const images = await loadSubmissionDraftImages(db, raw.id);
  if (
    images.length < 1
    || images.length > MAX_IMAGES
    || images.some((image, index) => image.position !== index)
  ) throw new SubmissionDraftError("DRAFT_IMAGES_INVALID");
  const submission = await saveSubmissionWithImages(db, {
    assignmentId: raw.assignment_id,
    studentId: input.studentId,
    images: images.map((image) => ({
      objectKey: image.objectKey,
      contentType: image.contentType,
      fileSize: image.fileSize,
      thumbnailObjectKey: image.thumbnailObjectKey,
      thumbnailSize: image.thumbnailSize,
    })),
    answers: input.answers,
    submittedAt: input.submittedAt,
  });
  await db.batch([
    db.prepare(
      `UPDATE submission_drafts
          SET status = 'completed', completion_key = ?, completed_submission_id = ?, updated_at = ?
        WHERE id = ? AND student_id = ? AND status = 'active'`,
    ).bind(input.completionKey, submission.id, input.submittedAt, raw.id, input.studentId),
    db.prepare("DELETE FROM submission_draft_images WHERE draft_id = ?").bind(raw.id),
  ]);
  return submission;
}

export async function expireSubmissionDrafts(
  db: HomeworkDatabase,
  now: number,
  limit: number,
): Promise<string[]> {
  if (isCloudBaseDatabase(db)) {
    return db.call<string[]>("expire_submission_drafts", { now, limit });
  }
  const drafts = await db.prepare(
    `SELECT id FROM submission_drafts
      WHERE status = 'active' AND expires_at <= ?
      ORDER BY expires_at, id LIMIT ?`,
  ).bind(now, limit).all<{ id: string }>();
  const keys: string[] = [];
  for (const draft of drafts.results) {
    const images = await db.prepare(
      `SELECT object_key, thumbnail_key FROM submission_draft_images
        WHERE draft_id = ? ORDER BY position`,
    ).bind(draft.id).all<{ object_key: string; thumbnail_key: string }>();
    keys.push(...images.results.flatMap((image) => [image.object_key, image.thumbnail_key]));
  }
  const statements: D1PreparedStatement[] = keys.map((key) => db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)`,
  ).bind(key, now));
  for (const draft of drafts.results) {
    statements.push(
      db.prepare(
        `UPDATE submission_drafts SET status = 'abandoned', updated_at = ?
          WHERE id = ? AND status = 'active' AND expires_at <= ?`,
      ).bind(now, draft.id, now),
      db.prepare("DELETE FROM submission_draft_images WHERE draft_id = ?").bind(draft.id),
    );
  }
  if (statements.length > 0) await db.batch(statements);
  return keys;
}

export async function submissionById(
  db: HomeworkDatabase,
  submissionId: number,
): Promise<SubmissionView | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<SubmissionView | null>("submission_by_id", { submissionId });
  }
  const row = await db.prepare(
    `SELECT id, assignment_id, student_id, object_key, content_type,
            file_size, version, submitted_at, is_late
       FROM submissions WHERE id = ?`,
  )
    .bind(submissionId)
    .first<SubmissionRow>();
  if (!row) return null;
  await reconcileLegacySubmissionImages(db, row.id);
  const images = await loadSubmissionImages(db, [row.id]);
  const answers = await loadSubmissionAnswers(db, [row.id]);
  const feedback = await loadSubmissionFeedback(db, [{ id: row.id, version: row.version }]);
  return submissionView(
    row,
    images.get(row.id) ?? [],
    answers.get(row.id) ?? [],
    feedback.get(row.id) ?? null,
  );
}

export async function submissionImageById(
  db: HomeworkDatabase,
  imageId: number,
): Promise<(SubmissionImageView & { studentId: number }) | null> {
  if (isCloudBaseDatabase(db)) {
    return db.call<(SubmissionImageView & { studentId: number }) | null>(
      "submission_image_by_id",
      { imageId },
    );
  }
  const statement = db.prepare(
    `SELECT i.id, i.submission_id, i.object_key, i.content_type, i.file_size,
            i.thumbnail_key, i.thumbnail_size, i.position, i.created_at,
            s.student_id
       FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id
      WHERE i.id = ?`,
  ).bind(imageId);
  const row = await statement.first<SubmissionImageRow & { student_id: number }>();
  if (!row) return null;
  await reconcileLegacySubmissionImages(db, row.submission_id);
  const reconciled = await statement.first<SubmissionImageRow & { student_id: number }>();
  return reconciled ? { ...submissionImageView(reconciled), studentId: reconciled.student_id } : null;
}
