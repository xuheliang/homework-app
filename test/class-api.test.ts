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

function sessionCookie(response: Response): string {
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

async function loginAdmin(): Promise<string> {
  const response = await api("/api/login", {
    method: "POST",
    ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
  });
  expect(response.status).toBe(200);
  return sessionCookie(response);
}

async function createClass(cookie: string, name = "一年级 1 班") {
  const response = await api("/api/admin/classes", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  });
  expect(response.status).toBe(201);
  return (await response.json<{ class: { id: number; name: string } }>()).class;
}

function rosterForm(contents: string, classId: number): FormData {
  const form = new FormData();
  form.set("classId", String(classId));
  form.set("file", new File([contents], "students.csv", { type: "text/csv" }));
  return form;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM student_import_previews"),
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
    env.DB.prepare("DELETE FROM classes"),
  ]);
});

describe("class and roster APIs", () => {
  it("manages classes, moves students, and searches globally", async () => {
    expect((await api("/api/admin/classes")).status).toBe(401);
    const cookie = await loginAdmin();
    const wrongOrigin = await exports.default.fetch(new Request(`${baseUrl}/api/admin/classes`, {
      method: "POST",
      headers: { cookie, origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ name: "攻击班" }),
    }));
    expect(wrongOrigin.status).toBe(403);

    const first = await createClass(cookie);
    const second = await createClass(cookie, "一年级 2 班");
    const add = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["zhangsan", "lisi"] }),
    });
    const students = (await add.json<{
      students: Array<{ id: number; loginName: string }>;
    }>()).students;
    const zhangsan = students.find((student) => student.loginName === "zhangsan")!;

    const moved = await api(`/api/admin/students/${zhangsan.id}/class`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ classId: first.id }),
    });
    expect(moved.status).toBe(204);
    const search = await api("/api/admin/students?query=zhang&limit=20", { headers: { cookie } });
    expect(await search.json()).toMatchObject({
      students: [{ id: zhangsan.id, classId: first.id, className: "一年级 1 班" }],
    });

    const renamed = await api(`/api/admin/classes/${first.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "一年级实验班" }),
    });
    expect(await renamed.json()).toMatchObject({ class: { name: "一年级实验班" } });
    const classes = await api("/api/admin/classes", { headers: { cookie } });
    expect(await classes.json()).toMatchObject({
      classes: [
        { id: first.id, studentCount: 1 },
        { id: second.id, studentCount: 0 },
      ],
      unassignedCount: 1,
    });

    const unconfirmed = await api(`/api/admin/classes/${first.id}`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "WRONG" }),
    });
    expect(unconfirmed.status).toBe(400);
    const removed = await api(`/api/admin/classes/${first.id}`, {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_CLASS" }),
    });
    expect(removed.status).toBe(204);
    const unassigned = await api(`/api/admin/students?classId=&limit=20`, { headers: { cookie } });
    expect((await unassigned.json<{ students: Array<{ id: number }> }>()).students.map((item) => item.id))
      .toContain(zhangsan.id);
  });

  it("previews a roster, downloads errors, and commits only valid new students", async () => {
    const cookie = await loginAdmin();
    const classView = await createClass(cookie);
    await api("/api/admin/students", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["lisi"] }),
    });

    const preview = await api("/api/admin/student-imports/preview", {
      method: "POST",
      headers: { cookie },
      body: rosterForm("学生姓名\r\nzhangsan\r\nZhangSan\r\nlisi\r\n=cmd\r\n", classView.id),
    });
    expect(preview.status).toBe(200);
    const previewBody = await preview.json<{
      token: string;
      preview: { importable: unknown[]; fileDuplicates: unknown[]; existing: unknown[]; invalid: unknown[] };
    }>();
    expect(previewBody.token).toBeTruthy();
    expect(previewBody.preview.importable).toHaveLength(1);
    expect(previewBody.preview.fileDuplicates).toHaveLength(1);
    expect(previewBody.preview.existing).toHaveLength(1);
    expect(previewBody.preview.invalid).toHaveLength(1);
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM students WHERE login_name = 'zhangsan'",
    ).first("count")).toBe(0);

    const errors = await api(`/api/admin/student-imports/${previewBody.token}/errors.csv`, {
      headers: { cookie },
    });
    expect(errors.status).toBe(200);
    expect(errors.headers.get("content-type")).toContain("text/csv");
    expect(await errors.text()).toContain("文件内重复");

    const committed = await api("/api/admin/student-imports/commit", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ token: previewBody.token }),
    });
    expect(committed.status).toBe(200);
    expect(await committed.json()).toMatchObject({ added: 1, skipped: 0 });
    const student = await env.DB.prepare(
      "SELECT class_id, password_hash FROM students WHERE login_name = 'zhangsan'",
    ).first<{ class_id: number; password_hash: string | null }>();
    expect(student).toEqual({ class_id: classView.id, password_hash: null });

    const reused = await api("/api/admin/student-imports/commit", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ token: previewBody.token }),
    });
    expect(reused.status).toBe(404);
  });

  it("binds previews to the admin session and enforces the 500-student cap", async () => {
    const cookie = await loginAdmin();
    const anotherCookie = await loginAdmin();
    const classView = await createClass(cookie);
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 499 }, (_, index) => env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
    ).bind(`existing${index}`, `existing${index}`, now)));
    const preview = await api("/api/admin/student-imports/preview", {
      method: "POST",
      headers: { cookie },
      body: rosterForm("学生姓名\nnewone\nnewtwo\n", classView.id),
    });
    const token = (await preview.json<{ token: string }>()).token;

    const denied = await api(`/api/admin/student-imports/${token}/errors.csv`, {
      headers: { cookie: anotherCookie },
    });
    expect(denied.status).toBe(404);
    const committed = await api("/api/admin/student-imports/commit", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    expect(await committed.json()).toMatchObject({ added: 1, skipped: 1 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM students").first("count")).toBe(500);
  });
});
