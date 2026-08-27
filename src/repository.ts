export interface StudentView {
  id: number;
  loginName: string;
  displayName: string;
  createdAt: number;
}

interface StudentRow {
  id: number;
  login_name: string;
  display_name: string;
  created_at: number;
}

export async function listStudents(db: D1Database): Promise<StudentView[]> {
  const result = await db.prepare(
    `SELECT id, login_name, display_name, created_at
       FROM students WHERE active = 1 ORDER BY login_name`,
  ).all<StudentRow>();
  return result.results.map((row) => ({
    id: row.id,
    loginName: row.login_name,
    displayName: row.display_name,
    createdAt: row.created_at,
  }));
}

export async function submissionKeysForStudent(
  db: D1Database,
  studentId?: number,
): Promise<string[]> {
  const statement = studentId === undefined
    ? db.prepare("SELECT object_key FROM submissions")
    : db.prepare("SELECT object_key FROM submissions WHERE student_id = ?").bind(studentId);
  const result = await statement.all<{ object_key: string }>();
  return result.results.map((row) => row.object_key);
}

export async function deleteStudent(db: D1Database, studentId: number): Promise<boolean> {
  const result = await db.prepare("DELETE FROM students WHERE id = ?")
    .bind(studentId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function clearStudents(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM students").run();
}

export type AssignmentStatus = "published" | "withdrawn" | "archived";
export type AssignmentScope = "current" | "archived";
export type AssignmentStateAction = "withdraw" | "publish" | "archive" | "unarchive";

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

export interface AssignmentView {
  id: number;
  content: string;
  dueAt: number;
  createdAt: number;
  updatedAt: number;
  status: AssignmentStatus;
  archivedFromStatus: Exclude<AssignmentStatus, "archived"> | null;
  statusChangedAt: number;
  total?: number;
  submitted?: number;
  missing?: number;
  submission?: {
    id: number;
    submittedAt: number;
    isLate: boolean;
    version: number;
  } | null;
}

function assignmentView(row: AssignmentRow): AssignmentView {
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
    statusChangedAt: row.status_changed_at,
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
              },
        }),
  };
}

export async function createAssignmentRecord(
  db: D1Database,
  content: string,
  dueAt: number,
  studentIds: number[],
): Promise<AssignmentView> {
  const placeholders = studentIds.map(() => "?").join(",");
  const active = await db.prepare(
    `SELECT id FROM students WHERE active = 1 AND id IN (${placeholders})`,
  )
    .bind(...studentIds)
    .all<{ id: number }>();
  if (active.results.length !== studentIds.length) {
    throw new Error("INVALID_TARGETS");
  }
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
    await db.batch(
      studentIds.map((studentId) =>
        db.prepare(
          "INSERT INTO assignment_targets (assignment_id, student_id, created_at) VALUES (?, ?, ?)",
        ).bind(inserted.id, studentId, now),
      ),
    );
  } catch (error) {
    await db.prepare("DELETE FROM assignments WHERE id = ?").bind(inserted.id).run();
    throw error;
  }
  return assignmentView(inserted);
}

async function backfillLegacyAssignmentStatusChangeTimes(db: D1Database): Promise<void> {
  // Repairs rows inserted by Workers deployed after migration 0002 but before lifecycle writes.
  await db.prepare(
    "UPDATE assignments SET status_changed_at = updated_at WHERE status_changed_at = 0",
  ).run();
}

export async function listAdminAssignments(
  db: D1Database,
  scope: AssignmentScope = "current",
): Promise<AssignmentView[]> {
  await backfillLegacyAssignmentStatusChangeTimes(db);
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
  return result.results.map(assignmentView);
}

export async function listStudentAssignments(
  db: D1Database,
  studentId: number,
): Promise<AssignmentView[]> {
  await backfillLegacyAssignmentStatusChangeTimes(db);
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
  return result.results.map(assignmentView);
}

interface StatusRow {
  id: number;
  display_name: string;
  submission_id: number | null;
  submitted_at: number | null;
  is_late: number | null;
  version: number | null;
}

export async function assignmentStatus(db: D1Database, assignmentId: number) {
  const assignment = await db.prepare(
    `SELECT id, content, due_at, created_at, updated_at,
            status, archived_from_status, status_changed_at
       FROM assignments WHERE id = ?`,
  )
    .bind(assignmentId)
    .first<AssignmentRow>();
  if (!assignment) return null;
  const rows = await db.prepare(
    `SELECT st.id, st.display_name, s.id AS submission_id,
            s.submitted_at, s.is_late, s.version
       FROM assignment_targets t
       JOIN students st ON st.id = t.student_id
       LEFT JOIN submissions s
         ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
      WHERE t.assignment_id = ?
      ORDER BY st.login_name`,
  )
    .bind(assignmentId)
    .all<StatusRow>();
  const students = rows.results.map((row) => ({
    id: row.id,
    name: row.display_name,
    status: row.submission_id === null ? "missing" : "submitted",
    ...(row.submission_id === null
      ? {}
      : {
          submission: {
            id: row.submission_id,
            submittedAt: row.submitted_at!,
            isLate: row.is_late === 1,
            version: row.version!,
          },
        }),
  }));
  const submitted = students.filter((student) => student.status === "submitted").length;
  return {
    assignment: assignmentView(assignment),
    summary: { total: students.length, submitted, missing: students.length - submitted },
    students,
  };
}

export type AssignmentUpdateResult = "NOT_FOUND" | "INVALID_STATE" | AssignmentView;

export async function updateAssignmentRecord(
  db: D1Database,
  assignmentId: number,
  values: { content?: string; dueAt?: number },
): Promise<AssignmentUpdateResult> {
  const current = await db.prepare(
    `SELECT id, content, due_at, created_at, updated_at,
            status, archived_from_status, status_changed_at
       FROM assignments WHERE id = ?`,
  )
    .bind(assignmentId)
    .first<AssignmentRow>();
  if (!current) return "NOT_FOUND";
  if (current.status === "archived") return "INVALID_STATE";
  const content = values.content ?? current.content;
  const dueAt = values.dueAt ?? current.due_at;
  const updatedAt = Date.now();
  const updated = await db.prepare(
    `UPDATE assignments
        SET content = ?, due_at = ?, updated_at = ?
      WHERE id = ? AND status IN ('published', 'withdrawn')
      RETURNING id, content, due_at, created_at, updated_at,
                status, archived_from_status, status_changed_at`,
  )
    .bind(content, dueAt, updatedAt, assignmentId)
    .first<AssignmentRow>();
  if (!updated) {
    const existing = await db.prepare("SELECT id FROM assignments WHERE id = ?")
      .bind(assignmentId)
      .first<{ id: number }>();
    return existing ? "INVALID_STATE" : "NOT_FOUND";
  }
  await db.prepare(
    "UPDATE submissions SET is_late = CASE WHEN submitted_at > ? THEN 1 ELSE 0 END WHERE assignment_id = ?",
  ).bind(updated.due_at, assignmentId).run();
  return assignmentView(updated);
}

export async function transitionAssignment(
  db: D1Database,
  assignmentId: number,
  action: AssignmentStateAction,
): Promise<"NOT_FOUND" | "INVALID_STATE" | AssignmentView> {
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
  return updated ? assignmentView(updated) : "INVALID_STATE";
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

function submissionView(row: SubmissionRow): SubmissionView {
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
  };
}

export async function targetDeadline(
  db: D1Database,
  assignmentId: number,
  studentId: number,
): Promise<number | null> {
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
  return row?.due_at ?? null;
}

export async function existingSubmission(
  db: D1Database,
  assignmentId: number,
  studentId: number,
): Promise<SubmissionView | null> {
  const row = await db.prepare(
    `SELECT id, assignment_id, student_id, object_key, content_type,
            file_size, version, submitted_at, is_late
       FROM submissions WHERE assignment_id = ? AND student_id = ?`,
  )
    .bind(assignmentId, studentId)
    .first<SubmissionRow>();
  return row ? submissionView(row) : null;
}

export async function saveSubmission(
  db: D1Database,
  values: {
    assignmentId: number;
    studentId: number;
    objectKey: string;
    contentType: string;
    fileSize: number;
    submittedAt: number;
    isLate: boolean;
  },
): Promise<SubmissionView> {
  const row = await db.prepare(
    `INSERT INTO submissions
      (assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?)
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
      values.objectKey,
      values.contentType,
      values.fileSize,
      values.submittedAt,
      values.isLate ? 1 : 0,
    )
    .first<SubmissionRow>();
  if (!row) throw new Error("SUBMISSION_SAVE_FAILED");
  return submissionView(row);
}

export async function submissionById(
  db: D1Database,
  submissionId: number,
): Promise<SubmissionView | null> {
  const row = await db.prepare(
    `SELECT id, assignment_id, student_id, object_key, content_type,
            file_size, version, submitted_at, is_late
       FROM submissions WHERE id = ?`,
  )
    .bind(submissionId)
    .first<SubmissionRow>();
  return row ? submissionView(row) : null;
}
