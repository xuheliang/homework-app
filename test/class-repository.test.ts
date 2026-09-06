import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  assignmentStatus,
  createAssignmentRecord,
  createClass,
  deleteClass,
  insertStudents,
  listClasses,
  moveStudentToClass,
  renameClass,
  resolveAssignmentTargets,
  searchStudents,
} from "../src/repository";

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
    env.DB.prepare("DELETE FROM classes"),
  ]);
});

describe("class repository", () => {
  it("supports class CRUD, membership filters, and global search", async () => {
    const now = 1_788_700_000_000;
    const first = await createClass(env.DB, "一年级 1 班", now);
    const second = await createClass(env.DB, "一年级 2 班", now + 1);
    expect(await listClasses(env.DB)).toEqual([
      { ...first, studentCount: 0 },
      { ...second, studentCount: 0 },
    ]);

    await insertStudents(env.DB, [
      { loginName: "zhangsan", displayName: "张三" },
      { loginName: "lisi", displayName: "李四" },
    ], now + 2);
    const students = await searchStudents(env.DB, { query: "", limit: 20 });
    const zhangsan = students.find((student) => student.loginName === "zhangsan")!;
    const lisi = students.find((student) => student.loginName === "lisi")!;

    await expect(moveStudentToClass(env.DB, zhangsan.id, first.id)).resolves.toBe(true);
    await expect(moveStudentToClass(env.DB, lisi.id, second.id)).resolves.toBe(true);
    expect(await searchStudents(env.DB, { classId: first.id, limit: 20 })).toEqual([
      expect.objectContaining({ id: zhangsan.id, classId: first.id, className: "一年级 1 班" }),
    ]);
    expect(await searchStudents(env.DB, { query: "张三", limit: 20 })).toEqual([
      expect.objectContaining({ id: zhangsan.id, loginName: "zhangsan" }),
    ]);

    const renamed = await renameClass(env.DB, first.id, "一年级实验班", now + 3);
    expect(renamed).toMatchObject({ id: first.id, name: "一年级实验班" });
    expect(await listClasses(env.DB)).toEqual([
      expect.objectContaining({ id: first.id, name: "一年级实验班", studentCount: 1 }),
      expect.objectContaining({ id: second.id, studentCount: 1 }),
    ]);

    await expect(deleteClass(env.DB, second.id)).resolves.toBe(true);
    expect(await searchStudents(env.DB, { classId: null, limit: 20 })).toEqual([
      expect.objectContaining({ id: lisi.id, classId: null, className: null }),
    ]);
  });

  it("resolves combined class targets with include and exclude overrides", async () => {
    const now = 1_788_700_000_000;
    const classView = await createClass(env.DB, "二年级 1 班", now);
    await insertStudents(env.DB, [
      { loginName: "a", displayName: "A" },
      { loginName: "b", displayName: "B" },
      { loginName: "c", displayName: "C" },
    ], now);
    const students = await searchStudents(env.DB, { limit: 20 });
    const [a, b, c] = ["a", "b", "c"].map(
      (loginName) => students.find((student) => student.loginName === loginName)!,
    );
    await moveStudentToClass(env.DB, a.id, classView.id);
    await moveStudentToClass(env.DB, b.id, classView.id);

    await expect(resolveAssignmentTargets(env.DB, {
      classIds: [classView.id],
      includeStudentIds: [c.id],
      excludeStudentIds: [b.id],
    })).resolves.toEqual([a.id, c.id]);
  });

  it("locks the student's class snapshot when an assignment is published", async () => {
    const now = 1_788_700_000_000;
    const first = await createClass(env.DB, "三年级 1 班", now);
    const second = await createClass(env.DB, "三年级 2 班", now);
    await insertStudents(env.DB, [{ loginName: "student", displayName: "学生" }], now);
    const [student] = await searchStudents(env.DB, { query: "student", limit: 20 });
    await moveStudentToClass(env.DB, student.id, first.id);

    const assignment = await createAssignmentRecord(
      env.DB,
      "完成练习",
      now + 86_400_000,
      [student.id],
    );
    await moveStudentToClass(env.DB, student.id, second.id);

    const status = await assignmentStatus(env.DB, assignment.id);
    expect(status?.students[0]).toMatchObject({
      id: student.id,
      classId: first.id,
    });
    expect((await searchStudents(env.DB, { query: "student", limit: 20 }))[0]).toMatchObject({
      classId: second.id,
    });
  });
});
