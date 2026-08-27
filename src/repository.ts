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
