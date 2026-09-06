import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") headers.set("origin", baseUrl);
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

async function login(name: string, password: string): Promise<string> {
  const response = await api("/api/login", { method: "POST", ...jsonBody({ name, password }) });
  expect(response.status).toBe(200);
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

async function createClass(cookie: string, name: string): Promise<number> {
  const response = await api("/api/admin/classes", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return (await response.json<{ class: { id: number } }>()).class.id;
}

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

describe("assignment questions", () => {
  it("publishes a locked combined target set with ordered questions", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const firstClassId = await createClass(adminCookie, "一班");
    const secondClassId = await createClass(adminCookie, "二班");
    const add = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["zhangsan", "lisi", "wangwu"] }),
    });
    const students = (await add.json<{
      students: Array<{ id: number; loginName: string }>;
    }>()).students;
    const byName = new Map(students.map((student) => [student.loginName, student]));
    for (const name of ["zhangsan", "lisi"]) {
      await api(`/api/admin/students/${byName.get(name)!.id}/class`, {
        method: "PATCH",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ classId: firstClassId }),
      });
    }

    const response = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "完成练习并说明方法",
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        classIds: [firstClassId],
        includeStudentIds: [byName.get("wangwu")!.id],
        excludeStudentIds: [byName.get("lisi")!.id],
        questions: [
          { prompt: "使用了什么方法？", required: true, maxChars: 80 },
          { prompt: "哪里不理解？", required: false, maxChars: 200 },
        ],
      }),
    });
    expect(response.status).toBe(201);
    const assignment = (await response.json<{
      assignment: { id: number; questions: Array<{ id: number; prompt: string; position: number }> };
    }>()).assignment;
    expect(assignment.questions.map((question) => ({
      prompt: question.prompt,
      position: question.position,
    }))).toEqual([
      { prompt: "使用了什么方法？", position: 0 },
      { prompt: "哪里不理解？", position: 1 },
    ]);

    await api(`/api/admin/students/${byName.get("zhangsan")!.id}/class`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ classId: secondClassId }),
    });
    const status = await api(`/api/admin/assignments/${assignment.id}/status`, {
      headers: { cookie: adminCookie },
    });
    const statusBody = await status.json<{
      assignment: { questions: Array<{ prompt: string }> };
      students: Array<{ id: number; classId: number | null }>;
    }>();
    expect(statusBody.assignment.questions).toHaveLength(2);
    expect(statusBody.students.map((student) => student.id).sort((a, b) => a - b)).toEqual([
      byName.get("zhangsan")!.id,
      byName.get("wangwu")!.id,
    ].sort((a, b) => a - b));
    expect(statusBody.students.find((student) => student.id === byName.get("zhangsan")!.id)?.classId)
      .toBe(firstClassId);

    const studentCookie = await login("zhangsan", "1234");
    const studentAssignments = await api("/api/assignments", { headers: { cookie: studentCookie } });
    expect(await studentAssignments.json()).toMatchObject({
      assignments: [{ questions: [
        { prompt: "使用了什么方法？", required: true, maxChars: 80 },
        { prompt: "哪里不理解？", required: false, maxChars: 200 },
      ] }],
    });
  });

  it("rejects invalid target classes, empty targets, excessive questions, and question edits", async () => {
    const cookie = await login("zouzou", "test-admin-secret");
    const base = {
      content: "练习",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    const missingClass = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...base, classIds: [999999] }),
    });
    expect(missingClass.status).toBe(400);
    expect(await missingClass.json()).toMatchObject({ error: "选中的班级不存在" });
    const empty = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...base, classIds: [], includeStudentIds: [] }),
    });
    expect(empty.status).toBe(400);
    const excessive = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        ...base,
        includeStudentIds: [1],
        questions: Array.from({ length: 21 }, (_, index) => ({
          prompt: `第 ${index + 1} 题`, required: true, maxChars: 80,
        })),
      }),
    });
    expect(excessive.status).toBe(400);
    expect(await excessive.json()).toMatchObject({ error: "简答题不能超过 20 道" });

    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES ('one', 'one', 1, ?)",
    ).bind(Date.now()).run();
    const student = await env.DB.prepare("SELECT id FROM students WHERE login_name = 'one'")
      .first<{ id: number }>();
    const created = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ...base, studentIds: [student!.id], questions: [] }),
    });
    const assignmentId = (await created.json<{ assignment: { id: number } }>()).assignment.id;
    const edit = await api(`/api/admin/assignments/${assignmentId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ questions: [{ prompt: "新题", required: true, maxChars: 20 }] }),
    });
    expect(edit.status).toBe(409);
    expect(await edit.json()).toMatchObject({ error: "简答题发布后不能修改" });
  });
});
