import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

// 全程不携带 origin 头：管理员小程序会话只靠 Bearer 令牌完成所有读写。
function api(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${baseUrl}${path}`, init));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

async function login(name: string, password: string): Promise<string> {
  const response = await api("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
    body: JSON.stringify({ name, password }),
  });
  expect(response.status).toBe(200);
  return (await response.json<{ sessionToken: string }>()).sessionToken;
}

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

function jsonAuth(token: string, value: unknown): Pick<RequestInit, "headers" | "body"> {
  return {
    headers: { ...bearer(token), "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

function rosterForm(contents: string, classId: number): FormData {
  const form = new FormData();
  form.set("classId", String(classId));
  form.set("file", new File([contents], "students.csv", { type: "text/csv" }));
  return form;
}

function submissionForm(questionId: number, answer: string): FormData {
  const form = new FormData();
  form.set("images", new File(["image"], "work.png", { type: "image/png" }));
  form.set("thumbnails", new File(["thumbnail"], "work.jpg", { type: "image/jpeg" }));
  form.set("answers", JSON.stringify([{ questionId, answer }]));
  return form;
}

async function createClass(token: string, name: string) {
  const response = await api("/api/admin/classes", { method: "POST", ...jsonAuth(token, { name }) });
  expect(response.status).toBe(201);
  return (await response.json<{ class: { id: number; name: string } }>()).class;
}

async function addStudents(token: string, names: string[]) {
  const response = await api("/api/admin/students", { method: "POST", ...jsonAuth(token, { names }) });
  expect(response.status).toBe(201);
  return (await response.json<{
    added: number;
    duplicates: string[];
    students: Array<{ id: number; loginName: string }>;
  }>()).students;
}

async function createAssignment(token: string, body: Record<string, unknown>) {
  const response = await api("/api/admin/assignments", { method: "POST", ...jsonAuth(token, body) });
  expect(response.status).toBe(201);
  return (await response.json<{
    assignment: { id: number; questions: Array<{ id: number }> };
  }>()).assignment;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM student_import_previews"),
    env.DB.prepare("DELETE FROM admin_credentials"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM image_deletion_queue"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
    env.DB.prepare("DELETE FROM classes"),
  ]);
  const objects = await env.SUBMISSIONS.list();
  await Promise.all(objects.keys.map((object) => env.SUBMISSIONS.delete(object.name)));
});

describe("mini program admin bearer journey", () => {
  it("manages classes and students end to end without an origin header", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const created = await createClass(token, "一年级 1 班");

    const duplicate = await api("/api/admin/classes", {
      method: "POST", ...jsonAuth(token, { name: "一年级 1 班" }),
    });
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toEqual({ error: "班级名称已存在" });

    const renamed = await api(`/api/admin/classes/${created.id}`, {
      method: "PATCH", ...jsonAuth(token, { name: "一年级实验班" }),
    });
    expect(renamed.status).toBe(200);
    await expect(renamed.json()).resolves.toMatchObject({ class: { name: "一年级实验班" } });

    const students = await addStudents(token, ["zhangsan", "lisi", "zhangsan"]);
    expect(students).toHaveLength(2);
    const zhangsan = students.find((student) => student.loginName === "zhangsan")!;
    const lisi = students.find((student) => student.loginName === "lisi")!;

    const moved = await api(`/api/admin/students/${zhangsan.id}/class`, {
      method: "PATCH", ...jsonAuth(token, { classId: created.id }),
    });
    expect(moved.status).toBe(204);
    const search = await api(`/api/admin/students?query=zhang&limit=20`, { headers: bearer(token) });
    await expect(search.json()).resolves.toMatchObject({
      students: [{ id: zhangsan.id, classId: created.id, className: "一年级实验班" }],
    });

    const unconfirmed = await api(`/api/admin/students/${lisi.id}/reset-password`, {
      method: "POST", ...jsonAuth(token, { confirm: "WRONG" }),
    });
    expect(unconfirmed.status).toBe(400);
    const reset = await api(`/api/admin/students/${lisi.id}/reset-password`, {
      method: "POST", ...jsonAuth(token, { confirm: "RESET_STUDENT_PASSWORD" }),
    });
    expect(reset.status).toBe(204);

    const removedStudent = await api(`/api/admin/students/${lisi.id}`, {
      method: "DELETE", headers: bearer(token),
    });
    expect(removedStudent.status).toBe(204);

    const cleared = await api("/api/admin/students", {
      method: "DELETE", ...jsonAuth(token, { confirm: "CLEAR_ALL" }),
    });
    expect(cleared.status).toBe(204);
    const remaining = await api("/api/admin/students", { headers: bearer(token) });
    await expect(remaining.json()).resolves.toEqual({ students: [] });
  });

  it("previews and commits a roster import bound to the admin session", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const classroom = await createClass(token, "二年级 1 班");
    await addStudents(token, ["lisi"]);

    const preview = await api("/api/admin/student-imports/preview", {
      method: "POST",
      headers: bearer(token),
      body: rosterForm("学生姓名\n张三\nlisi\n", classroom.id),
    });
    expect(preview.status).toBe(200);
    const previewBody = await preview.json<{
      token: string;
      expiresAt: number;
      preview: { totalRows: number; importable: Array<{ displayName: string }>; existing: unknown[] };
    }>();
    expect(previewBody.preview.totalRows).toBe(2);
    expect(previewBody.preview.importable).toEqual([expect.objectContaining({ displayName: "张三" })]);
    expect(previewBody.preview.existing).toHaveLength(1);

    const committed = await api("/api/admin/student-imports/commit", {
      method: "POST", ...jsonAuth(token, { token: previewBody.token }),
    });
    expect(committed.status).toBe(200);
    await expect(committed.json()).resolves.toEqual({ added: 1, skipped: 0 });

    const replay = await api("/api/admin/student-imports/commit", {
      method: "POST", ...jsonAuth(token, { token: previewBody.token }),
    });
    expect(replay.status).toBe(404);
    await expect(replay.json()).resolves.toMatchObject({ error: expect.stringContaining("导入预览") });

    const secondPreview = await api("/api/admin/student-imports/preview", {
      method: "POST",
      headers: bearer(token),
      body: rosterForm("学生姓名\n王五\n", classroom.id),
    });
    const secondBody = await secondPreview.json<{ token: string }>();
    const otherSession = await login("zouzou", "test-admin-secret");
    const foreignCommit = await api("/api/admin/student-imports/commit", {
      method: "POST", ...jsonAuth(otherSession, { token: secondBody.token }),
    });
    expect(foreignCommit.status).toBe(404);
  });

  it("composes an assignment with class and include/exclude targets and reviews status", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const classroom = await createClass(token, "三年级 1 班");
    const students = await addStudents(token, ["zhangsan", "lisi", "wangwu"]);
    const zhangsan = students.find((student) => student.loginName === "zhangsan")!;
    const lisi = students.find((student) => student.loginName === "lisi")!;
    const wangwu = students.find((student) => student.loginName === "wangwu")!;
    for (const student of [zhangsan, lisi]) {
      await api(`/api/admin/students/${student.id}/class`, {
        method: "PATCH", ...jsonAuth(token, { classId: classroom.id }),
      });
    }

    const assignment = await createAssignment(token, {
      content: "完成练习册第 12 页",
      dueAt: "2026-09-20T12:00:00.000Z",
      classIds: [classroom.id],
      includeStudentIds: [wangwu.id],
      excludeStudentIds: [lisi.id],
      questions: [{ prompt: "怎么想的？", required: true, maxChars: 200 }],
    });

    const status = await api(`/api/admin/assignments/${assignment.id}/status`, {
      headers: bearer(token),
    });
    expect(status.status).toBe(200);
    const statusBody = await status.json<{
      summary: { total: number; submitted: number; missing: number };
      students: Array<{ id: number; status: string }>;
    }>();
    expect(statusBody.summary).toEqual({ total: 2, submitted: 0, missing: 2 });
    expect(statusBody.students.map((student) => student.id).sort())
      .toEqual([zhangsan.id, wangwu.id].sort());

    const badPrompt = await api("/api/admin/assignments", {
      method: "POST",
      ...jsonAuth(token, {
        content: "无效作业",
        dueAt: "2026-09-20T12:00:00.000Z",
        studentIds: [zhangsan.id],
        questions: [{ prompt: "   ", required: true, maxChars: 200 }],
      }),
    });
    expect(badPrompt.status).toBe(400);
    await expect(badPrompt.json()).resolves.toEqual({ error: "简答题设置无效" });

    const badMaxChars = await api("/api/admin/assignments", {
      method: "POST",
      ...jsonAuth(token, {
        content: "无效作业",
        dueAt: "2026-09-20T12:00:00.000Z",
        studentIds: [zhangsan.id],
        questions: [{ prompt: "怎么想的？", required: true, maxChars: 0 }],
      }),
    });
    expect(badMaxChars.status).toBe(400);
    await expect(badMaxChars.json()).resolves.toEqual({ error: "答案字数上限应为 1 至 2000" });

    const archived = await api("/api/assignments?scope=archived", { headers: bearer(token) });
    await expect(archived.json()).resolves.toEqual({ assignments: [] });
  });

  it("grades a submission and enforces optimistic versioning", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const [zhangsan] = await addStudents(token, ["zhangsan"]);
    const assignment = await createAssignment(token, {
      content: "图文作业",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [zhangsan.id],
      questions: [{ prompt: "方法？", required: true, maxChars: 20 }],
    });
    const questionId = assignment.questions[0].id;

    const studentToken = await login("zhangsan", "1234");
    const submitted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: bearer(studentToken),
      body: submissionForm(questionId, "列方程"),
    });
    expect(submitted.status).toBe(201);
    const { submission } = await submitted.json<{ submission: { id: number; version: number } }>();

    const saved = await api(`/api/admin/submissions/${submission.id}/feedback`, {
      method: "PUT",
      ...jsonAuth(token, {
        expectedVersion: 1,
        overallComment: "整体很好",
        imageComment: "字迹工整",
        questionComments: [{ questionId, comment: "请写清步骤" }],
      }),
    });
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toMatchObject({
      feedback: { overallComment: "整体很好", imageComment: "字迹工整" },
    });

    const resubmitted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: bearer(studentToken),
      body: submissionForm(questionId, "列方程并验算"),
    });
    expect(resubmitted.status).toBe(200);

    const stale = await api(`/api/admin/submissions/${submission.id}/feedback`, {
      method: "PUT",
      ...jsonAuth(token, {
        expectedVersion: 1,
        overallComment: "过期批注",
        questionComments: [],
      }),
    });
    expect(stale.status).toBe(409);
    await expect(stale.json()).resolves.toMatchObject({ error: expect.stringContaining("重新提交") });

    const tooManyComments = await api(`/api/admin/submissions/${submission.id}/feedback`, {
      method: "PUT",
      ...jsonAuth(token, {
        expectedVersion: 2,
        overallComment: "",
        questionComments: Array.from({ length: 21 }, () => ({ questionId, comment: "重复" })),
      }),
    });
    expect(tooManyComments.status).toBe(400);

    const refreshed = await api(`/api/admin/submissions/${submission.id}/feedback`, {
      method: "PUT",
      ...jsonAuth(token, {
        expectedVersion: 2,
        overallComment: "验算认真",
        questionComments: [{ questionId, comment: "步骤完整" }],
      }),
    });
    expect(refreshed.status).toBe(200);
  });

  it("runs assignment state transitions and deletes only archived work", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const [zhangsan] = await addStudents(token, ["zhangsan"]);
    const assignment = await createAssignment(token, {
      content: "状态流转作业",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [zhangsan.id],
    });

    const withdrawn = await api(`/api/admin/assignments/${assignment.id}/state`, {
      method: "PATCH", ...jsonAuth(token, { action: "withdraw" }),
    });
    expect(withdrawn.status).toBe(200);
    await expect(withdrawn.json()).resolves.toMatchObject({ assignment: { status: "withdrawn" } });

    const archived = await api(`/api/admin/assignments/${assignment.id}/state`, {
      method: "PATCH", ...jsonAuth(token, { action: "archive" }),
    });
    expect(archived.status).toBe(200);
    await expect(archived.json()).resolves.toMatchObject({ assignment: { status: "archived" } });

    const unconfirmed = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", ...jsonAuth(token, { confirm: "WRONG" }),
    });
    expect(unconfirmed.status).toBe(400);

    const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", ...jsonAuth(token, { confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(deleted.status).toBe(204);

    const live = await createAssignment(token, {
      content: "未归档作业",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [zhangsan.id],
    });
    const refused = await api(`/api/admin/assignments/${live.id}`, {
      method: "DELETE", ...jsonAuth(token, { confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(refused.status).toBe(409);
    await expect(refused.json()).resolves.toEqual({ error: "仅可永久删除已归档作业" });
  });

  it("cleans a past Beijing month behind a typed confirmation", async () => {
    const token = await login("zouzou", "test-admin-secret");
    const [zhangsan] = await addStudents(token, ["zhangsan"]);
    await createAssignment(token, {
      content: "八月作业",
      dueAt: "2026-08-31T15:59:59.999Z",
      studentIds: [zhangsan.id],
    });

    const preview = await api("/api/admin/cleanup/monthly-preview?month=2026-08", {
      headers: bearer(token),
    });
    expect(preview.status).toBe(200);
    const expected = await preview.json<{
      month: string;
      assignments: number;
      targets: number;
      submissions: number;
      originals: number;
      thumbnails: number;
      bytes: number;
    }>();
    expect(expected).toMatchObject({ month: "2026-08", assignments: 1, targets: 1 });

    const future = await api("/api/admin/cleanup/monthly-preview?month=2099-01", {
      headers: bearer(token),
    });
    expect(future.status).toBe(400);
    await expect(future.json()).resolves.toMatchObject({ error: expect.stringContaining("已结束") });

    const tampered = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      ...jsonAuth(token, {
        month: "2026-08",
        confirm: "删除 2026-08",
        expected: { ...expected, assignments: expected.assignments + 1 },
      }),
    });
    expect(tampered.status).toBe(409);
    await expect(tampered.json()).resolves.toMatchObject({ error: expect.stringContaining("数据已变化") });

    const wrongConfirm = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      ...jsonAuth(token, { ...expected, confirm: "删除 2026-09" }),
    });
    expect(wrongConfirm.status).toBe(400);

    const cleaned = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      ...jsonAuth(token, { month: "2026-08", confirm: "删除 2026-08", expected }),
    });
    expect(cleaned.status).toBe(200);
    await expect(cleaned.json()).resolves.toMatchObject({ deleted: { assignments: 1 } });

    const current = await api("/api/assignments", { headers: bearer(token) });
    await expect(current.json()).resolves.toEqual({ assignments: [] });
  });

  it("logs the administrator out of the bearer session", async () => {
    const token = await login("zouzou", "test-admin-secret");

    const logout = await api("/api/logout", { method: "POST", headers: bearer(token) });
    expect(logout.status).toBe(204);

    const me = await api("/api/me", { headers: bearer(token) });
    expect(me.status).toBe(401);
  });

  it("lets the admin change their own password and revokes other sessions", async () => {
    const token = await login("zouzou", "test-admin-secret");

    const weak = await api("/api/me/password", {
      method: "PATCH", ...jsonAuth(token, { currentPassword: "test-admin-secret", newPassword: "abc" }),
    });
    expect(weak.status).toBe(400);

    const wrongCurrent = await api("/api/me/password", {
      method: "PATCH", ...jsonAuth(token, { currentPassword: "not-the-password", newPassword: "abc#12" }),
    });
    expect(wrongCurrent.status).toBe(401);

    const changed = await api("/api/me/password", {
      method: "PATCH", ...jsonAuth(token, { currentPassword: "test-admin-secret", newPassword: "abc#12" }),
    });
    expect(changed.status).toBe(204);

    // 本会话保持有效；环境变量旧口令失效，新口令可登录。
    const me = await api("/api/me", { headers: bearer(token) });
    expect(me.status).toBe(200);
    const oldLogin = await api("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
      body: JSON.stringify({ name: "zouzou", password: "test-admin-secret" }),
    });
    expect(oldLogin.status).toBe(401);
    const newToken = await login("zouzou", "abc#12");

    // 再次改密后，另一会话被吊销，当前会话保留。
    const changedAgain = await api("/api/me/password", {
      method: "PATCH", ...jsonAuth(newToken, { currentPassword: "abc#12", newPassword: "zz#999" }),
    });
    expect(changedAgain.status).toBe(204);
    const revoked = await api("/api/me", { headers: bearer(token) });
    expect(revoked.status).toBe(401);
    const stillValid = await api("/api/me", { headers: bearer(newToken) });
    expect(stillValid.status).toBe(200);

    // 清理数据库口令，避免影响共享库中其他用例的环境口令登录。
    await env.DB.prepare("DELETE FROM admin_credentials").run();
  });
});
