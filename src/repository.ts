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
  // Keep compatibility with rows written by older workers where the legacy key
  // may no longer match position zero in submission_images.
  const queueLegacyKeys = db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
     SELECT s.object_key, ? FROM submissions s ${filter}`,
  ).bind(now, ...(studentId === undefined ? [] : [studentId]));
  const deleteStudents = studentId === undefined
    ? db.prepare("DELETE FROM students")
    : db.prepare("DELETE FROM students WHERE id = ?").bind(studentId);
  const results = await db.batch([queueImages, queueLegacyKeys, deleteStudents]);
  return results[2].meta.changes ?? 0;
}

export async function deleteStudent(db: D1Database, studentId: number): Promise<boolean> {
  return (await queueImagesAndDeleteStudents(db, studentId)) > 0;
}

export async function clearStudents(db: D1Database): Promise<void> {
  await queueImagesAndDeleteStudents(db);
}

export async function queuedImageKeys(db: D1Database, limit = 50): Promise<string[]> {
  const result = await db.prepare(
    `SELECT object_key FROM image_deletion_queue
      ORDER BY queued_at, object_key LIMIT ?`,
  ).bind(limit).all<{ object_key: string }>();
  return result.results.map((row) => row.object_key);
}

export async function discardReferencedQueuedImageKeys(
  db: D1Database,
  keys: string[],
): Promise<string[]> {
  if (keys.length === 0) return [];
  const placeholders = keys.map(() => "?").join(",");
  const referenced = `(
    EXISTS (SELECT 1 FROM submissions s WHERE s.object_key = image_deletion_queue.object_key)
    OR EXISTS (SELECT 1 FROM submission_images i WHERE i.object_key = image_deletion_queue.object_key)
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
        ORDER BY q.queued_at, q.object_key`,
    ).bind(...keys),
  ]);
  return unreferenced.results.map((row) => row.object_key);
}

export async function queueImageDeletionKeys(db: D1Database, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const queuedAt = Date.now();
  await db.batch(keys.map((key) => db.prepare(
    `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)`,
  ).bind(key, queuedAt)));
}

export async function markImageDeletesSucceeded(db: D1Database, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.batch(keys.map((key) => db.prepare(
    "DELETE FROM image_deletion_queue WHERE object_key = ?",
  ).bind(key)));
}

export async function markImageDeletesFailed(db: D1Database, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.batch(keys.map((key) => db.prepare(
    `UPDATE image_deletion_queue
        SET attempts = attempts + 1, last_error = 'KV_DELETE_FAILED'
      WHERE object_key = ?`,
  ).bind(key)));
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
    images: SubmissionImageView[];
  } | null;
}

function assignmentView(
  row: AssignmentRow,
  imagesBySubmission = new Map<number, SubmissionImageView[]>(),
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

export async function listAdminAssignments(
  db: D1Database,
  scope: AssignmentScope = "current",
): Promise<AssignmentView[]> {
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
  return result.results.map((row) => assignmentView(row));
}

export async function listStudentAssignments(
  db: D1Database,
  studentId: number,
): Promise<AssignmentView[]> {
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
  return result.results.map((row) => assignmentView(row, images));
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
  const images = await loadSubmissionImages(
    db,
    rows.results.flatMap((row) => row.submission_id == null ? [] : [row.submission_id]),
  );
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
            images: images.get(row.submission_id) ?? [],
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

export type DeleteArchivedAssignmentResult = "NOT_FOUND" | "INVALID_STATE" | "DELETED";

export async function deleteArchivedAssignment(
  db: D1Database,
  assignmentId: number,
): Promise<DeleteArchivedAssignmentResult> {
  const now = Date.now();
  const [, , deleted] = await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT i.object_key, ?
         FROM submission_images i
         JOIN submissions s ON s.id = i.submission_id
         JOIN assignments a ON a.id = s.assignment_id
        WHERE a.id = ? AND a.status = 'archived'`,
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
}

export interface SubmissionImageView {
  id: number;
  submissionId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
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
  position: number;
  created_at: number;
}

interface SubmissionImageJoinRow {
  id: number | null;
  submission_id: number;
  object_key: string | null;
  content_type: string | null;
  file_size: number | null;
  position: number | null;
  created_at: number | null;
  legacy_object_key: string;
  legacy_content_type: string;
  legacy_file_size: number;
  legacy_submitted_at: number;
  legacy_version: number;
}

export interface LegacySubmissionImageSnapshot {
  submissionId: number;
  objectKey: string;
  version: number;
  needsRepair: boolean;
}

function submissionView(row: SubmissionRow, images: SubmissionImageView[] = []): SubmissionView {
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
  };
}

function submissionImageView(row: SubmissionImageRow): SubmissionImageView {
  return {
    id: row.id,
    submissionId: row.submission_id,
    objectKey: row.object_key,
    contentType: row.content_type,
    fileSize: row.file_size,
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
    `SELECT i.id, s.id AS submission_id, i.object_key, i.content_type, i.file_size, i.position, i.created_at,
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
  db: D1Database,
  assignmentId: number,
  studentId: number,
): Promise<{ dueAt: number; status: AssignmentStatus } | null> {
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
  return row ? { dueAt: row.due_at, status: row.status } : null;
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
  if (!row) return null;
  await reconcileLegacySubmissionImages(db, row.id);
  const images = await loadSubmissionImages(db, [row.id]);
  return submissionView(row, images.get(row.id) ?? []);
}

export class SubmissionNotEligibleError extends Error {
  constructor() {
    super("SUBMISSION_NOT_ELIGIBLE");
  }
}

export async function saveSubmissionWithImages(
  db: D1Database,
  values: {
    assignmentId: number;
    studentId: number;
    images: Array<{ objectKey: string; contentType: string; fileSize: number }>;
    submittedAt: number;
  },
): Promise<SubmissionView & { obsoleteObjectKeys: string[] }> {
  const prior = await db.prepare(
    `SELECT object_key FROM submissions WHERE assignment_id = ? AND student_id = ?
     UNION
     SELECT i.object_key FROM submission_images i
     JOIN submissions s ON s.id = i.submission_id
     WHERE s.assignment_id = ? AND s.student_id = ?`,
  ).bind(
    values.assignmentId,
    values.studentId,
    values.assignmentId,
    values.studentId,
  ).all<{ object_key: string }>();
  const firstImage = values.images[0];
  if (!firstImage || values.images.length > 5) throw new Error("INVALID_SUBMISSION_IMAGES");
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
    submission,
    db.prepare(`DELETE FROM submission_images
                 WHERE submission_id = ${submissionId} AND ${eligible}`)
      .bind(values.assignmentId, values.studentId, values.assignmentId, values.studentId),
    ...values.images.map((image, position) => db.prepare(
      `INSERT INTO submission_images
        (submission_id, object_key, content_type, file_size, position, created_at)
       SELECT ${submissionId}, ?, ?, ?, ?, ? WHERE ${eligible}
       RETURNING id, submission_id, object_key, content_type, file_size, position, created_at`,
    ).bind(
      values.assignmentId,
      values.studentId,
      image.objectKey,
      image.contentType,
      image.fileSize,
      position,
      values.submittedAt,
      values.assignmentId,
      values.studentId,
    )),
  ];
  const results = await db.batch<SubmissionRow | SubmissionImageRow>(statements);
  const row = results[2].results[0] as SubmissionRow | undefined;
  if (!row) throw new SubmissionNotEligibleError();
  const imageResults = results.slice(4).map((result) => result.results[0] as SubmissionImageRow);
  return {
    ...submissionView(row, imageResults.map(submissionImageView)),
    obsoleteObjectKeys: prior.results.map((image) => image.object_key),
  };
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
  if (!row) return null;
  await reconcileLegacySubmissionImages(db, row.id);
  const images = await loadSubmissionImages(db, [row.id]);
  return submissionView(row, images.get(row.id) ?? []);
}

export async function submissionImageById(
  db: D1Database,
  imageId: number,
): Promise<(SubmissionImageView & { studentId: number }) | null> {
  const statement = db.prepare(
    `SELECT i.id, i.submission_id, i.object_key, i.content_type, i.file_size, i.position, i.created_at,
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
