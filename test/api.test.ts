import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  legacySubmissionImageSnapshot,
  markImageDeletesFailed,
  queuedImageKeys,
  repairLegacySubmissionImagesFromSnapshot,
  saveSubmissionWithImages,
  targetAssignment,
} from "../src/repository";
import worker, { flushImageDeletionQueue } from "../src/index";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") {
    headers.set("origin", baseUrl);
  }
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

async function runScheduledCleanup(scheduledEnv: Env = env): Promise<void> {
  let scheduledWork: Promise<unknown> | undefined;
  const handler = worker as unknown as {
    scheduled: (controller: ScheduledController, runtimeEnv: Env, ctx: ExecutionContext) => void;
  };

  handler.scheduled({} as ScheduledController, scheduledEnv, {
    waitUntil(promise) {
      scheduledWork = promise;
    },
    passThroughOnException() {},
  });

  expect(scheduledWork).toBeDefined();
  await scheduledWork;
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

function imageFile(bytes: number[] | string, contentType = "image/png"): File {
  return new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], "work.png", {
    type: contentType,
  });
}

function uploadImages(images: File[]): FormData {
  const form = new FormData();
  for (const image of images) {
    form.append("images", image);
    form.append("thumbnails", imageFile("thumbnail", "image/jpeg"));
  }
  return form;
}

function sessionCookie(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  expect(cookie).toBeTruthy();
  return cookie!.split(";", 1)[0];
}

async function loginAdmin(): Promise<string> {
  const response = await api("/api/login", {
    method: "POST",
    ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
  });
  expect(response.status).toBe(200);
  return sessionCookie(response);
}

async function addTestStudents(cookie: string, names = ["zhangsan", "lisi"]) {
  const response = await api("/api/admin/students", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ names }),
  });
  expect(response.status).toBe(201);
  return (await response.json<{
    students: Array<{ id: number; loginName: string; displayName: string }>;
  }>()).students;
}

async function loginStudent(name: string, password = "1234"): Promise<string> {
  const response = await api("/api/login", {
    method: "POST",
    ...jsonBody({ name, password }),
  });
  expect(response.status).toBe(200);
  return sessionCookie(response);
}

async function createAssignment(
  cookie: string,
  studentIds: number[],
  dueAt = new Date(Date.now() + 3_600_000).toISOString(),
) {
  const response = await api("/api/admin/assignments", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ content: "完成第 1 页练习", dueAt, studentIds }),
  });
  expect(response.status).toBe(201);
  return (await response.json<{
    assignment: { id: number; dueAt: number; createdAt: number; updatedAt: number; statusChangedAt: number };
  }>()).assignment;
}

async function transitionAssignment(cookie: string, assignmentId: number, action: string) {
  return api(`/api/admin/assignments/${assignmentId}/state`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ action }),
  });
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM image_deletion_queue"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
  const objects = await env.SUBMISSIONS.list();
  await Promise.all(objects.keys.map((object) => env.SUBMISSIONS.delete(object.name)));
});

describe("worker", () => {
  it("deletes queued images from the scheduled cleanup and removes successful queue rows", async () => {
    const key = "scheduled/delete-me.png";
    await env.SUBMISSIONS.put(key, "image");
    await env.DB.prepare(
      "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)",
    ).bind(key, Date.now()).run();

    await runScheduledCleanup();

    expect(await env.SUBMISSIONS.get(key)).toBeNull();
    expect(await queuedImageKeys(env.DB)).toEqual([]);
  });

  it("discards queued keys that are still referenced without deleting their KV objects", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);
    const upload = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: uploadImages([imageFile("first"), imageFile("second")]),
    });
    expect(upload.status).toBe(201);
    const keys = (await env.DB.prepare(
      "SELECT object_key FROM submission_images ORDER BY position",
    ).all<{ object_key: string }>()).results.map((row) => row.object_key);
    await env.DB.batch(keys.map((key) => env.DB.prepare(
      "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)",
    ).bind(key, Date.now())));
    const deleted: string[] = [];
    const store = env.SUBMISSIONS as unknown as { delete: KVNamespace["delete"] };
    const originalDelete = store.delete.bind(env.SUBMISSIONS);
    store.delete = async (key) => { deleted.push(key); };

    try {
      await runScheduledCleanup();
    } finally {
      store.delete = originalDelete;
    }

    expect(deleted).toEqual([]);
    expect(await queuedImageKeys(env.DB)).toEqual([]);
    for (const key of keys) expect(await env.SUBMISSIONS.get(key)).not.toBeNull();
  });

  it("keeps a scheduled KV deletion failure queued and records another attempt", async () => {
    const key = "scheduled/retry-me.png";
    await env.DB.prepare(
      "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)",
    ).bind(key, Date.now()).run();
    const store = env.SUBMISSIONS as unknown as { delete: KVNamespace["delete"] };
    const originalDelete = store.delete.bind(env.SUBMISSIONS);
    store.delete = async () => { throw new Error("KV unavailable"); };

    try {
      await runScheduledCleanup();
    } finally {
      store.delete = originalDelete;
    }

    expect(await env.DB.prepare(
      "SELECT attempts, last_error FROM image_deletion_queue WHERE object_key = ?",
    ).bind(key).first()).toEqual({ attempts: 1, last_error: "KV_DELETE_FAILED" });
  });

  it("processes no more than 50 queued image deletions per scheduled run", async () => {
    const now = Date.now();
    await env.DB.batch(Array.from({ length: 51 }, (_, index) => env.DB.prepare(
      "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)",
    ).bind(`scheduled/bounded-${String(index).padStart(2, "0")}.png`, now)));

    await runScheduledCleanup();

    expect(await queuedImageKeys(env.DB, 100)).toEqual(["scheduled/bounded-50.png"]);
  });

  it("lets a scheduled D1 queue failure reject its background work for platform retry", async () => {
    const unavailableEnv = {
      ...env,
      DB: {
        prepare() {
          throw new Error("D1 unavailable");
        },
      },
    } as unknown as Env;

    await expect(runScheduledCleanup(unavailableEnv)).rejects.toThrow("D1 unavailable");
  });

  it("returns a health response", async () => {
    const response = await api("/api/health");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("logs in the administrator only with the configured secret", async () => {
    const denied = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zouzou", password: "wrong" }),
    });
    expect(denied.status).toBe(401);

    const accepted = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
    });
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({
      user: { role: "admin", name: "zouzou" },
    });
    expect(accepted.headers.get("set-cookie")).toContain("HttpOnly");
    expect(accepted.headers.get("set-cookie")).toContain("Secure");
    expect(accepted.headers.get("set-cookie")).toContain("SameSite=Lax");
  });

  it("logs in an active student by normalized name", async () => {
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
    )
      .bind("zhangsan", "ZhangSan", Date.now())
      .run();

    const response = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "  ZHANGSAN  ", password: "1234" }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { role: "student", name: "ZhangSan", securityQuestion: null },
    });
  });

  it("rejects unknown or inactive students", async () => {
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 0, ?)",
    )
      .bind("lisi", "lisi", Date.now())
      .run();

    const unknown = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "nobody", password: "1234" }),
    });
    const inactive = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "lisi", password: "1234" }),
    });

    expect(unknown.status).toBe(401);
    expect(inactive.status).toBe(401);
  });

  it("returns the current role from the HttpOnly session cookie", async () => {
    const login = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
    });

    const response = await api("/api/me", {
      headers: { cookie: sessionCookie(login) },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { role: "admin", name: "zouzou", securityQuestion: null },
    });
  });

  it("requires the default student password and keeps login failures generic", async () => {
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
    ).bind("zhangsan", "张三", Date.now()).run();

    const missing = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan" }),
    });
    const wrong = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "wrong" }),
    });
    const unknown = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "nobody", password: "1234" }),
    });
    const accepted = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    });

    expect([missing.status, wrong.status, unknown.status]).toEqual([401, 401, 401]);
    for (const response of [missing, wrong, unknown]) {
      await expect(response.json()).resolves.toEqual({ error: "姓名或密码错误" });
    }
    expect(accepted.status).toBe(200);
  });

  it("lets a student change password while preserving only the current session", async () => {
    const adminCookie = await loginAdmin();
    await addTestStudents(adminCookie, ["zhangsan"]);
    const currentCookie = await loginStudent("zhangsan");
    const otherCookie = await loginStudent("zhangsan");

    const noOrigin = await exports.default.fetch(new Request(`${baseUrl}/api/me/password`, {
      method: "PATCH",
      headers: { cookie: currentCookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "1234", newPassword: "abc123" }),
    }));
    const wrongCurrent = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie: currentCookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "wrong", newPassword: "abc123" }),
    });
    const invalidNew = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie: currentCookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "1234", newPassword: "short" }),
    });
    const changed = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie: currentCookie, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "1234",
        newPassword: "abc123",
        securityQuestion: { questionId: 1, answer: "王大锤" },
      }),
    });

    expect(noOrigin.status).toBe(403);
    expect(wrongCurrent.status).toBe(401);
    expect(invalidNew.status).toBe(400);
    expect(changed.status).toBe(204);
    expect((await api("/api/me", { headers: { cookie: currentCookie } })).status).toBe(200);
    expect((await api("/api/me", { headers: { cookie: otherCookie } })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST", ...jsonBody({ name: "zhangsan", password: "1234" }),
    })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST", ...jsonBody({ name: "zhangsan", password: "abc123" }),
    })).status).toBe(200);

    const same = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie: currentCookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "abc123", newPassword: "abc123" }),
    });
    expect(same.status).toBe(400);
  });

  it("allows only the administrator to reset a password without deleting homework", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["lisi"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent("lisi");
    expect((await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: uploadImages([imageFile("homework")]),
    })).status).toBe(201);
    expect((await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "1234",
        newPassword: "new!234",
        securityQuestion: { questionId: 2, answer: "李四娘" },
      }),
    })).status).toBe(204);

    const studentAttempt = await api(`/api/admin/students/${student.id}/reset-password`, {
      method: "POST",
      headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESET_STUDENT_PASSWORD" }),
    });
    const unconfirmed = await api(`/api/admin/students/${student.id}/reset-password`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "no" }),
    });
    const noOrigin = await exports.default.fetch(new Request(
      `${baseUrl}/api/admin/students/${student.id}/reset-password`,
      {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ confirm: "RESET_STUDENT_PASSWORD" }),
      },
    ));
    const reset = await api(`/api/admin/students/${student.id}/reset-password`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESET_STUDENT_PASSWORD" }),
    });

    expect(studentAttempt.status).toBe(403);
    expect(unconfirmed.status).toBe(400);
    expect(noOrigin.status).toBe(403);
    expect(reset.status).toBe(204);
    expect((await api("/api/me", { headers: { cookie: studentCookie } })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST", ...jsonBody({ name: "lisi", password: "new!234" }),
    })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST", ...jsonBody({ name: "lisi", password: "1234" }),
    })).status).toBe(200);
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM submissions WHERE assignment_id = ? AND student_id = ?",
    ).bind(assignment.id, student.id).first("count")).toBe(1);
  });

  it("invalidates the current session on logout", async () => {
    const login = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
    });
    const cookie = sessionCookie(login);

    const logout = await api("/api/logout", {
      method: "POST",
      headers: { cookie },
    });
    const current = await api("/api/me", { headers: { cookie } });

    expect(logout.status).toBe(204);
    expect(current.status).toBe(401);
  });

  it("bulk adds unique normalized student names", async () => {
    const cookie = await loginAdmin();
    const response = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ names: [" ZhangSan ", "lisi", "ZHANGSAN"] }),
    });

    expect(response.status).toBe(201);
    const body = await response.json<{
      added: number;
      duplicates: string[];
      students: Array<{ loginName: string; displayName: string }>;
    }>();
    expect(body.added).toBe(2);
    expect(body.duplicates).toEqual(["ZHANGSAN"]);
    expect(body.students.map((student) => student.loginName)).toEqual(["lisi", "zhangsan"]);
  });

  it("rejects malformed student names", async () => {
    const cookie = await loginAdmin();
    const response = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["valid", "not allowed!"] }),
    });

    expect(response.status).toBe(400);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM students").first("count")).toBe(0);
  });

  it("lists active students for the administrator", async () => {
    const cookie = await loginAdmin();
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?), (?, ?, 0, ?)",
    )
      .bind("lisi", "lisi", Date.now(), "hidden", "hidden", Date.now())
      .run();

    const response = await api("/api/admin/students", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      students: [{ loginName: "lisi", displayName: "lisi" }],
    });
  });

  it("denies roster access to students", async () => {
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
    )
      .bind("lisi", "lisi", Date.now())
      .run();
    const login = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "lisi", password: "1234" }),
    });

    const response = await api("/api/admin/students", {
      headers: { cookie: sessionCookie(login) },
    });
    expect(response.status).toBe(403);
  });

  it("deletes one student and clears that student's sessions", async () => {
    const adminCookie = await loginAdmin();
    const inserted = await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?) RETURNING id",
    )
      .bind("lisi", "lisi", Date.now())
      .first<{ id: number }>();
    const studentLogin = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "lisi", password: "1234" }),
    });
    const studentCookie = sessionCookie(studentLogin);

    const response = await api(`/api/admin/students/${inserted!.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    const current = await api("/api/me", { headers: { cookie: studentCookie } });

    expect(response.status).toBe(204);
    expect(current.status).toBe(401);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM students").first("count")).toBe(0);
  });

  it("clears all students only after explicit confirmation", async () => {
    const cookie = await loginAdmin();
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?), (?, ?, 1, ?)",
    )
      .bind("zhangsan", "zhangsan", Date.now(), "lisi", "lisi", Date.now())
      .run();

    const denied = await api("/api/admin/students", {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "no" }),
    });
    expect(denied.status).toBe(400);

    const accepted = await api("/api/admin/students", {
      method: "DELETE",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "CLEAR_ALL" }),
    });
    expect(accepted.status).toBe(204);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM students").first("count")).toBe(0);
  });

  it("creates an assignment for selected active students", async () => {
    const cookie = await loginAdmin();
    const students = await addTestStudents(cookie);
    const dueAt = new Date(Date.now() + 7_200_000).toISOString();

    const assignment = await createAssignment(cookie, [students[0].id], dueAt);
    const targets = await env.DB.prepare(
      "SELECT student_id FROM assignment_targets WHERE assignment_id = ?",
    )
      .bind(assignment.id)
      .all<{ student_id: number }>();

    expect(assignment.dueAt).toBe(Date.parse(dueAt));
    expect(assignment.statusChangedAt).toBeGreaterThan(0);
    expect(assignment.statusChangedAt).toBe(assignment.createdAt);
    expect(assignment.statusChangedAt).toBe(assignment.updatedAt);
    expect(targets.results.map((row) => row.student_id)).toEqual([students[0].id]);
  });

  it("rejects empty content and missing targets", async () => {
    const cookie = await loginAdmin();
    const response = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ content: " ", dueAt: new Date().toISOString(), studentIds: [] }),
    });
    expect(response.status).toBe(400);
  });

  it("shows students only their targeted assignments", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie);
    await createAssignment(adminCookie, [students[0].id]);
    await createAssignment(adminCookie, [students[1].id]);
    const studentCookie = await loginStudent("zhangsan");

    const response = await api("/api/assignments", { headers: { cookie: studentCookie } });
    const body = await response.json<{ assignments: Array<{ content: string }> }>();

    expect(response.status).toBe(200);
    expect(body.assignments).toHaveLength(1);
    expect(body.assignments[0].content).toBe("完成第 1 页练习");
  });

  it("withdraws a published assignment from the student list and publishes it again", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);

    const withdrawn = await transitionAssignment(adminCookie, assignment.id, "withdraw");
    const hidden = await api("/api/assignments", { headers: { cookie: studentCookie } });
    const republished = await transitionAssignment(adminCookie, assignment.id, "publish");
    const visible = await api("/api/assignments", { headers: { cookie: studentCookie } });

    expect(withdrawn.status).toBe(200);
    expect((await hidden.json<{ assignments: unknown[] }>()).assignments).toHaveLength(0);
    expect(republished.status).toBe(200);
    expect((await republished.json<{ assignment: { status: string } }>()).assignment.status)
      .toBe("published");
    expect((await visible.json<{ assignments: unknown[] }>()).assignments).toHaveLength(1);
  });

  it("unarchives an assignment back to its withdrawn status", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);

    expect((await transitionAssignment(adminCookie, assignment.id, "withdraw")).status).toBe(200);
    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);
    const unarchived = await transitionAssignment(adminCookie, assignment.id, "unarchive");

    expect(unarchived.status).toBe(200);
    expect((await unarchived.json<{ assignment: { status: string; archivedFromStatus: unknown } }>())
      .assignment).toMatchObject({ status: "withdrawn", archivedFromStatus: null });
  });

  it("unarchives an assignment back to its published status", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);

    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);
    const unarchived = await transitionAssignment(adminCookie, assignment.id, "unarchive");

    expect((await unarchived.json<{ assignment: { status: string; archivedFromStatus: unknown } }>())
      .assignment).toMatchObject({ status: "published", archivedFromStatus: null });
  });

  it("lists archived assignments separately for administrators", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);

    const current = await api("/api/assignments", { headers: { cookie: adminCookie } });
    const archived = await api("/api/assignments?scope=archived", { headers: { cookie: adminCookie } });
    const invalidScope = await api("/api/assignments?scope=all", { headers: { cookie: adminCookie } });

    expect((await current.json<{ assignments: unknown[] }>()).assignments).toHaveLength(0);
    expect((await archived.json<{ assignments: Array<{ id: number; status: string }> }>()).assignments)
      .toEqual([expect.objectContaining({ id: assignment.id, status: "archived" })]);
    expect(invalidScope.status).toBe(400);
  });

  it("permanently deletes an archived assignment only after exact admin confirmation", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);

    const nonArchived = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(nonArchived.status).toBe(409);
    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);

    const missingConfirmation = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" }, body: "{}",
    });
    const wrongConfirmation = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE" }),
    });
    const studentAttempt = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    const noOrigin = await exports.default.fetch(new Request(
      `${baseUrl}/api/admin/assignments/${assignment.id}`,
      { method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }) },
    ));

    expect(missingConfirmation.status).toBe(400);
    expect(wrongConfirmation.status).toBe(400);
    expect(studentAttempt.status).toBe(403);
    expect(noOrigin.status).toBe(403);

    const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(deleted.status).toBe(204);
    const missing = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(missing.status).toBe(404);
  });

  it("permanently deletes every archived submission image and its records", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);
    const uploaded = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie },
      body: uploadImages([1, 2, 3, 4, 5].map((value) => imageFile([value]))),
    });
    expect(uploaded.status).toBe(201);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(10);
    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);

    const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });

    expect(deleted.status).toBe(204);
    for (const table of ["assignments", "assignment_targets", "submissions", "submission_images"]) {
      expect(await env.DB.prepare(`SELECT COUNT(*) AS count FROM ${table}`).first("count")).toBe(0);
    }
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
    expect(await queuedImageKeys(env.DB)).toEqual([]);
  });

  it("permanently deletes a legacy submission key that differs from image metadata", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);
    const upload = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie }, body: uploadImages([imageFile([1])]),
    });
    const submission = (await upload.json<{ submission: { id: number } }>()).submission;
    const legacyKey = "submissions/old-worker/archive-delete.png";
    await env.SUBMISSIONS.put(legacyKey, "legacy");
    await env.DB.prepare("UPDATE submissions SET object_key = ? WHERE id = ?")
      .bind(legacyKey, submission.id)
      .run();
    await transitionAssignment(adminCookie, assignment.id, "archive");

    const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });

    expect(deleted.status).toBe(204);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
  });

  it("retains failed KV deletions in the durable queue with their retry metadata", async () => {
    await env.DB.prepare(
      "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES (?, ?)",
    ).bind("retry/me.png", Date.now()).run();

    await markImageDeletesFailed(env.DB, ["retry/me.png"]);

    expect(await env.DB.prepare(
      "SELECT attempts, last_error FROM image_deletion_queue WHERE object_key = ?",
    ).bind("retry/me.png").first()).toEqual({ attempts: 1, last_error: "KV_DELETE_FAILED" });
    expect(await queuedImageKeys(env.DB)).toEqual(["retry/me.png"]);
  });

  it("keeps failed archive-delete KV work queued and retries it later", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);
    await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie },
      body: uploadImages([imageFile([1]), imageFile([2])]),
    });
    await transitionAssignment(adminCookie, assignment.id, "archive");
    const store = env.SUBMISSIONS as unknown as { delete: KVNamespace["delete"] };
    const originalDelete = store.delete.bind(env.SUBMISSIONS);
    store.delete = async () => { throw new Error("KV unavailable"); };
    try {
      const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
        method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
      });
      expect(deleted.status).toBe(204);
      expect(await queuedImageKeys(env.DB)).toHaveLength(4);
      expect(await env.DB.prepare(
        "SELECT attempts, last_error FROM image_deletion_queue ORDER BY object_key LIMIT 1",
      ).first()).toEqual({ attempts: 1, last_error: "KV_DELETE_FAILED" });
    } finally {
      store.delete = originalDelete;
    }

    await flushImageDeletionQueue(env);
    expect(await queuedImageKeys(env.DB)).toEqual([]);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
  });

  it("queues and removes every image when deleting students singly or in bulk", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie, ["zhangsan", "lisi"]);
    const first = await createAssignment(adminCookie, [students[0].id]);
    const firstCookie = await loginStudent(students[0].loginName);
    await api(`/api/assignments/${first.id}/submission`, {
      method: "POST", headers: { cookie: firstCookie },
      body: uploadImages([imageFile([1]), imageFile([2]), imageFile([3])]),
    });

    const deleteFirst = await api(`/api/admin/students/${students[0].id}`, {
      method: "DELETE", headers: { cookie: adminCookie },
    });
    expect(deleteFirst.status).toBe(204);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);

    const second = await createAssignment(adminCookie, [students[1].id]);
    const secondCookie = await loginStudent(students[1].loginName);
    await api(`/api/assignments/${second.id}/submission`, {
      method: "POST", headers: { cookie: secondCookie },
      body: uploadImages([imageFile([4]), imageFile([5])]),
    });
    const clear = await api("/api/admin/students", {
      method: "DELETE", headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "CLEAR_ALL" }),
    });
    expect(clear.status).toBe(204);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
    expect(await queuedImageKeys(env.DB)).toEqual([]);
  });

  it("rejects invalid lifecycle transitions and editing archived assignments", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    expect((await transitionAssignment(adminCookie, assignment.id, "archive")).status).toBe(200);

    const invalidTransition = await transitionAssignment(adminCookie, assignment.id, "withdraw");
    const edit = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ content: "不能修改" }),
    });

    expect(invalidTransition.status).toBe(409);
    expect(edit.status).toBe(409);
    expect(
      await env.DB.prepare("SELECT content, due_at FROM assignments WHERE id = ?")
        .bind(assignment.id)
        .first<{ content: string; due_at: number }>(),
    ).toEqual({ content: "完成第 1 页练习", due_at: assignment.dueAt });

    const missing = await api("/api/admin/assignments/999999", {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ content: "不存在" }),
    });
    expect(missing.status).toBe(404);
  });

  it("renders zero legacy lifecycle timestamps from updatedAt without mutating the row", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const updatedAt = Date.now() - 10_000;
    const assignment = await env.DB.prepare(
      `INSERT INTO assignments (content, due_at, created_at, updated_at, status_changed_at)
       VALUES (?, ?, ?, ?, 0) RETURNING id`,
    )
      .bind("旧作业", updatedAt + 3_600_000, updatedAt - 1_000, updatedAt)
      .first<{ id: number }>();
    await env.DB.prepare(
      "INSERT INTO assignment_targets (assignment_id, student_id, created_at) VALUES (?, ?, ?)",
    )
      .bind(assignment!.id, student.id, updatedAt)
      .run();

    const response = await api("/api/assignments", { headers: { cookie: adminCookie } });
    const body = await response.json<{ assignments: Array<{ id: number; statusChangedAt: number }> }>();

    expect(response.status).toBe(200);
    expect(body.assignments).toContainEqual(
      expect.objectContaining({ id: assignment!.id, statusChangedAt: updatedAt }),
    );
    expect(
      await env.DB.prepare("SELECT status_changed_at FROM assignments WHERE id = ?")
        .bind(assignment!.id)
        .first("status_changed_at"),
    ).toBe(0);
  });

  it("updates only the supplied assignment fields", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);

    const edit = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ content: "只改内容" }),
    });

    expect(edit.status).toBe(200);
    expect(await edit.json<{ assignment: { content: string; dueAt: number } }>()).toEqual({
      assignment: expect.objectContaining({ content: "只改内容", dueAt: assignment.dueAt }),
    });
  });

  it("keeps withdrawn and archived assignments hidden from students regardless of scope", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie, ["zhangsan", "lisi"]);
    const withdrawn = await createAssignment(adminCookie, [students[0].id]);
    const archived = await createAssignment(adminCookie, [students[0].id]);
    const published = await createAssignment(adminCookie, [students[0].id]);
    expect((await transitionAssignment(adminCookie, withdrawn.id, "withdraw")).status).toBe(200);
    expect((await transitionAssignment(adminCookie, archived.id, "archive")).status).toBe(200);
    const studentCookie = await loginStudent(students[0].loginName);

    const response = await api("/api/assignments?scope=archived", { headers: { cookie: studentCookie } });

    expect(response.status).toBe(200);
    expect((await response.json<{ assignments: Array<{ id: number; status: string }> }>()).assignments)
      .toEqual([expect.objectContaining({ id: published.id, status: "published" })]);
  });

  it("requires same-origin administrator authorization and a valid state action", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);

    const missingOrigin = await exports.default.fetch(new Request(
      `${baseUrl}/api/admin/assignments/${assignment.id}/state`,
      {
        method: "PATCH",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ action: "withdraw" }),
      },
    ));
    const studentDenied = await transitionAssignment(studentCookie, assignment.id, "withdraw");
    const invalidAction = await transitionAssignment(adminCookie, assignment.id, "delete");

    expect(missingOrigin.status).toBe(403);
    expect(studentDenied.status).toBe(403);
    expect(invalidAction.status).toBe(400);
  });

  it("reports submitted and missing students to the administrator", async () => {
    const cookie = await loginAdmin();
    const students = await addTestStudents(cookie);
    const assignment = await createAssignment(cookie, students.map((student) => student.id));
    await env.DB.prepare(
      `INSERT INTO submissions
        (assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
       VALUES (?, ?, ?, ?, ?, 1, ?, 0)`,
    )
      .bind(
        assignment.id,
        students.find((student) => student.loginName === "zhangsan")!.id,
        "test/one.png",
        "image/png",
        3,
        Date.now(),
      )
      .run();

    const response = await api(`/api/admin/assignments/${assignment.id}/status`, {
      headers: { cookie },
    });
    const body = await response.json<{
      summary: { total: number; submitted: number; missing: number };
      students: Array<{ name: string; status: string; submission?: { id: number } }>;
    }>();

    expect(body.summary).toEqual({ total: 2, submitted: 1, missing: 1 });
    expect(body.students.find((student) => student.name === "zhangsan")?.status).toBe("submitted");
    expect(body.students.find((student) => student.name === "lisi")?.status).toBe("missing");
  });

  it("recalculates late flags when the deadline changes", async () => {
    const cookie = await loginAdmin();
    const students = await addTestStudents(cookie, ["zhangsan"]);
    const submittedAt = Date.now();
    const assignment = await createAssignment(
      cookie,
      [students[0].id],
      new Date(submittedAt + 3_600_000).toISOString(),
    );
    await env.DB.prepare(
      `INSERT INTO submissions
        (assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
       VALUES (?, ?, ?, ?, ?, 1, ?, 0)`,
    )
      .bind(assignment.id, students[0].id, "test/late.png", "image/png", 3, submittedAt)
      .run();

    const response = await api(`/api/admin/assignments/${assignment.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ dueAt: new Date(submittedAt - 1_000).toISOString() }),
    });

    expect(response.status).toBe(200);
    expect(
      await env.DB.prepare("SELECT is_late FROM submissions WHERE assignment_id = ?")
        .bind(assignment.id)
        .first("is_late"),
    ).toBe(1);
  });

  it("accepts a targeted student's image and marks a late submission", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(
      adminCookie,
      [students[0].id],
      new Date(Date.now() - 1_000).toISOString(),
    );
    const cookie = await loginStudent("zhangsan");
    const form = new FormData();
    form.append("images", imageFile([137, 80, 78, 71]));
    form.append("thumbnails", imageFile("thumbnail", "image/jpeg"));

    const response = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    const body = await response.json<{
      submission: {
        id: number;
        version: number;
        isLate: boolean;
        images: Array<{ id: number; position: number; thumbnailAvailable: boolean }>;
      };
    }>();

    expect(response.status).toBe(201);
    expect(body.submission).toMatchObject({ version: 1, isLate: true });
    expect(body.submission.images).toEqual([
      {
        id: expect.any(Number),
        position: 0,
        thumbnailAvailable: true,
      },
    ]);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(2);
    expect(await env.DB.prepare(
      "SELECT thumbnail_key, thumbnail_size FROM submission_images WHERE submission_id = ?",
    ).bind(body.submission.id).first()).toMatchObject({
      thumbnail_key: expect.stringContaining(".thumb.jpg"),
      thumbnail_size: 9,
    });
  });

  it("requires exactly one JPEG thumbnail for every submitted image", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    const missing = new FormData();
    missing.append("images", imageFile("image"));

    const response = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: missing,
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("缩略图") });
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
  });

  it("rejects non-images, empty or oversized images, and non-target students", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie);
    const assignment = await createAssignment(adminCookie, [students[0].id]);
    const target = students[0].loginName;
    const other = students[1].loginName;
    const targetCookie = await loginStudent(target);
    const otherCookie = await loginStudent(other);

    const textForm = new FormData();
    textForm.append("images", imageFile("hello", "text/plain"));
    textForm.append("thumbnails", imageFile("thumbnail", "image/jpeg"));
    const wrongType = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: targetCookie },
      body: textForm,
    });
    expect(wrongType.status).toBe(415);

    const emptyForm = new FormData();
    emptyForm.append("images", imageFile([]));
    emptyForm.append("thumbnails", imageFile("thumbnail", "image/jpeg"));
    const empty = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: targetCookie },
      body: emptyForm,
    });
    expect(empty.status).toBe(400);

    const largeForm = new FormData();
    largeForm.set(
      "images",
      new File([new Uint8Array(8 * 1024 * 1024 + 1)], "large.png", { type: "image/png" }),
    );
    largeForm.set("thumbnails", imageFile("thumbnail", "image/jpeg"));
    const tooLarge = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: targetCookie },
      body: largeForm,
    });
    expect(tooLarge.status).toBe(413);

    const imageForm = new FormData();
    imageForm.append("images", imageFile("image"));
    const notTargeted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: otherCookie },
      body: imageForm,
    });
    expect(notTargeted.status).toBe(403);
  });

  it("accepts exactly one hundred ordered images", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);

    const response = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: uploadImages(Array.from({ length: 100 }, (_, index) => imageFile([index + 1]))),
    });
    const body = await response.json<{
      submission: { images: Array<{ id: number; position: number; url: string }> };
    }>();

    expect(response.status).toBe(201);
    expect(body.submission.images.map((image) => image.position)).toEqual(
      Array.from({ length: 100 }, (_, index) => index),
    );
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(200);
  });

  it("rejects an image group larger than twenty-four MiB", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);

    const response = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: uploadImages([
        new File([new Uint8Array(8 * 1024 * 1024)], "one.png", { type: "image/png" }),
        new File([new Uint8Array(8 * 1024 * 1024)], "two.png", { type: "image/png" }),
        new File([new Uint8Array(8 * 1024 * 1024)], "three.png", { type: "image/png" }),
        new File([new Uint8Array(1)], "four.png", { type: "image/png" }),
      ]),
    });

    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "图片总大小不能超过 24 MiB" });
  });

  it("rejects zero and over-limit images", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);

    const zero = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie }, body: new FormData(),
    });
    const tooMany = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: uploadImages(Array.from({ length: 101 }, (_, index) => imageFile([index + 1]))),
    });

    expect(zero.status).toBe(400);
    expect(tooMany.status).toBe(400);
  });

  it("replaces the whole prior image group and increments the submission version once", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [students[0].id]);
    const cookie = await loginStudent("zhangsan");

    async function upload(images: number[][]) {
      return api(`/api/assignments/${assignment.id}/submission`, {
        method: "POST",
        headers: { cookie },
        body: uploadImages(images.map((bytes) => imageFile(bytes))),
      });
    }

    const first = await upload([[1, 2, 3], [4, 5, 6]]);
    const firstBody = await first.json<{ submission: { id: number; version: number } }>();
    const firstKey = (await env.SUBMISSIONS.list()).keys[0].name;
    const second = await upload([[7, 8, 9], [10, 11, 12], [13, 14, 15]]);
    const secondBody = await second.json<{ submission: { id: number; version: number } }>();

    expect(second.status).toBe(200);
    expect(secondBody.submission.id).toBe(firstBody.submission.id);
    expect(secondBody.submission.version).toBe(2);
    expect(await env.SUBMISSIONS.get(firstKey)).toBeNull();
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(6);
  });

  it("serves submission images only to the owner or administrator", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie);
    const owner = students[0];
    const other = students[1];
    const assignment = await createAssignment(adminCookie, [owner.id]);
    const ownerCookie = await loginStudent(owner.loginName);
    const otherCookie = await loginStudent(other.loginName);
    const form = new FormData();
    form.append("images", imageFile("private-image", "image/webp"));
    form.append("thumbnails", imageFile("thumbnail", "image/jpeg"));
    const upload = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: ownerCookie },
      body: form,
    });
    const submission = (await upload.json<{ submission: { id: number } }>()).submission;

    const ownerRead = await api(`/api/submissions/${submission.id}/image`, {
      headers: { cookie: ownerCookie },
    });
    const adminRead = await api(`/api/submissions/${submission.id}/image`, {
      headers: { cookie: adminCookie },
    });
    const denied = await api(`/api/submissions/${submission.id}/image`, {
      headers: { cookie: otherCookie },
    });

    expect(new TextDecoder().decode(await ownerRead.arrayBuffer())).toBe("private-image");
    expect(ownerRead.headers.get("content-type")).toBe("image/webp");
    expect(ownerRead.headers.get("cache-control")).toBe("private, no-store");
    expect(adminRead.status).toBe(200);
    expect(denied.status).toBe(403);
  });

  it("serves an ordered image only to the owner or administrator", async () => {
    const adminCookie = await loginAdmin();
    const students = await addTestStudents(adminCookie);
    const assignment = await createAssignment(adminCookie, [students[0].id]);
    const ownerCookie = await loginStudent(students[0].loginName);
    const otherCookie = await loginStudent(students[1].loginName);
    const upload = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: ownerCookie },
      body: uploadImages([imageFile("first"), imageFile("second", "image/webp")]),
    });
    const submission = (await upload.json<{
      submission: { id: number; images: Array<{ id: number }> };
    }>()).submission;
    const linkResponse = await api(
      `/api/submissions/${submission.id}/image-links?kind=original`,
      { headers: { cookie: ownerCookie } },
    );
    const secondUrl = (await linkResponse.json<{
      images: Array<{ url: string }>;
    }>()).images[1].url;

    const ownerRead = await api(secondUrl, { headers: { cookie: ownerCookie } });
    const adminRead = await api(secondUrl, { headers: { cookie: adminCookie } });
    const denied = await api(secondUrl, { headers: { cookie: otherCookie } });

    expect(new TextDecoder().decode(await ownerRead.arrayBuffer())).toBe("second");
    expect(ownerRead.headers.get("content-type")).toBe("image/webp");
    expect(adminRead.status).toBe(200);
    expect(denied.status).toBe(403);
  });

  it("includes ordered image collections in student and teacher submission views", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const studentCookie = await loginStudent(student.loginName);
    await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: uploadImages([imageFile([1]), imageFile([2])]),
    });

    const studentAssignments = await api("/api/assignments", { headers: { cookie: studentCookie } });
    const teacherStatus = await api(`/api/admin/assignments/${assignment.id}/status`, {
      headers: { cookie: adminCookie },
    });
    const studentBody = await studentAssignments.json<{
      assignments: Array<{ submission: { images: Array<{ position: number; url: string }> } }>;
    }>();
    const teacherBody = await teacherStatus.json<{
      students: Array<{ submission: { images: Array<{ position: number; url: string }> } }>;
    }>();

    expect(studentBody.assignments[0].submission.images.map((image) => image.position)).toEqual([0, 1]);
    expect(teacherBody.students[0].submission.images.map((image) => image.position)).toEqual([0, 1]);
  });

  it("reconciles an old worker's legacy first image with multi-image metadata", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    const uploaded = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie },
      body: uploadImages([imageFile("old")]),
    });
    const { submission } = await uploaded.json<{ submission: { id: number } }>();
    const oldKey = (await env.DB.prepare(
      "SELECT object_key FROM submission_images WHERE submission_id = ?",
    ).bind(submission.id).first("object_key")) as string;
    const legacyKey = "submissions/old-worker/current.png";
    await env.SUBMISSIONS.put(legacyKey, "current");
    await env.DB.prepare(
      `UPDATE submissions SET object_key = ?, content_type = 'image/png', file_size = 7
        WHERE id = ?`,
    ).bind(legacyKey, submission.id).run();

    const response = await api(`/api/submissions/${submission.id}/image`, { headers: { cookie } });

    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("current");
    expect(await env.DB.prepare(
      "SELECT object_key FROM submission_images WHERE submission_id = ? AND position = 0",
    ).bind(submission.id).first("object_key")).toBe(legacyKey);
    expect(await env.DB.prepare(
      "SELECT object_key FROM image_deletion_queue WHERE object_key = ?",
    ).bind(oldKey).first("object_key")).toBe(oldKey);
  });

  it("does not apply a stale legacy reconciliation snapshot after a newer group save", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const first = await saveSubmissionWithImages(env.DB, {
      assignmentId: assignment.id,
      studentId: student.id,
      images: [{ objectKey: "old/group.png", contentType: "image/png", fileSize: 1 }],
      submittedAt: Date.now(),
    });
    await env.DB.prepare(
      `UPDATE submissions
          SET object_key = 'legacy/stale.png', content_type = 'image/png', file_size = 2,
              version = version + 1
        WHERE id = ?`,
    ).bind(first.id).run();
    const staleSnapshot = await legacySubmissionImageSnapshot(env.DB, first.id);
    expect(staleSnapshot?.needsRepair).toBe(true);

    const newest = await saveSubmissionWithImages(env.DB, {
      assignmentId: assignment.id,
      studentId: student.id,
      images: [
        { objectKey: "new/group-0.png", contentType: "image/png", fileSize: 3 },
        { objectKey: "new/group-1.png", contentType: "image/png", fileSize: 4 },
      ],
      submittedAt: Date.now(),
    });
    await repairLegacySubmissionImagesFromSnapshot(env.DB, staleSnapshot!);

    expect(await env.DB.prepare("SELECT object_key, version FROM submissions WHERE id = ?")
      .bind(first.id).first()).toMatchObject({
        object_key: "new/group-0.png",
        version: newest.version,
      });
    expect((await env.DB.prepare(
      "SELECT object_key FROM submission_images WHERE submission_id = ? ORDER BY position",
    ).bind(first.id).all<{ object_key: string }>()).results.map((row) => row.object_key)).toEqual([
      "new/group-0.png",
      "new/group-1.png",
    ]);
    expect(await env.DB.prepare(
      "SELECT object_key FROM image_deletion_queue WHERE object_key = 'new/group-0.png'",
    ).first("object_key")).toBeNull();
  });

  it("rejects uploads to withdrawn assignments", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    await transitionAssignment(adminCookie, assignment.id, "withdraw");

    const response = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie }, body: uploadImages([imageFile([1])]),
    });

    expect(response.status).toBe(409);
  });

  it("does not mutate a submission when eligibility is withdrawn after preflight", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const previous = await saveSubmissionWithImages(env.DB, {
      assignmentId: assignment.id,
      studentId: student.id,
      images: [{ objectKey: "existing/key.png", contentType: "image/png", fileSize: 1 }],
      submittedAt: Date.now(),
    });
    expect(await targetAssignment(env.DB, assignment.id, student.id)).not.toBeNull();
    await env.DB.prepare("UPDATE assignments SET status = 'withdrawn' WHERE id = ?")
      .bind(assignment.id)
      .run();
    const queuedBefore = await env.DB.prepare("SELECT COUNT(*) AS count FROM image_deletion_queue")
      .first("count");

    await expect(saveSubmissionWithImages(env.DB, {
      assignmentId: assignment.id,
      studentId: student.id,
      images: [{ objectKey: "new/key.png", contentType: "image/png", fileSize: 1 }],
      submittedAt: Date.now(),
    })).rejects.toThrow("SUBMISSION_NOT_ELIGIBLE");

    expect(await env.DB.prepare("SELECT object_key, version FROM submissions WHERE id = ?")
      .bind(previous.id)
      .first()).toMatchObject({ object_key: "existing/key.png", version: 1 });
    expect(await env.DB.prepare("SELECT object_key FROM submission_images WHERE submission_id = ?")
      .bind(previous.id)
      .first("object_key")).toBe("existing/key.png");
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM image_deletion_queue")
      .first("count")).toBe(queuedBefore);
  });

  it("cleans newly written KV data and returns 409 when withdrawn during an upload", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    const store = env.SUBMISSIONS as unknown as { put: KVNamespace["put"] };
    const originalPut = store.put.bind(env.SUBMISSIONS);
    let withdrawn = false;
    store.put = async (key, value, options) => {
      await originalPut(key, value, options);
      if (!withdrawn) {
        withdrawn = true;
        await env.DB.prepare("UPDATE assignments SET status = 'withdrawn' WHERE id = ?")
          .bind(assignment.id)
          .run();
      }
    };
    try {
      const response = await api(`/api/assignments/${assignment.id}/submission`, {
        method: "POST",
        headers: { cookie },
        body: uploadImages([imageFile([1, 2, 3])]),
      });

      expect(response.status).toBe(409);
      expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
      expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submissions WHERE assignment_id = ?")
        .bind(assignment.id)
        .first("count")).toBe(0);
    } finally {
      store.put = originalPut;
    }
  });

  it("durably queues a fresh key when D1 rejection cleanup fails", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    const store = env.SUBMISSIONS as unknown as {
      put: KVNamespace["put"];
      delete: KVNamespace["delete"];
    };
    const originalPut = store.put.bind(env.SUBMISSIONS);
    const originalDelete = store.delete.bind(env.SUBMISSIONS);
    let writtenKey = "";
    store.put = async (key, value, options) => {
      writtenKey = key;
      await originalPut(key, value, options);
      await env.DB.prepare("UPDATE assignments SET status = 'withdrawn' WHERE id = ?")
        .bind(assignment.id)
        .run();
    };
    store.delete = async (key) => {
      if (key === writtenKey) throw new Error("KV delete failed");
      await originalDelete(key);
    };

    try {
      const response = await api(`/api/assignments/${assignment.id}/submission`, {
        method: "POST",
        headers: { cookie },
        body: uploadImages([imageFile([1])]),
      });

      expect(response.status).toBe(409);
      expect(await queuedImageKeys(env.DB)).toEqual([writtenKey]);
      expect(await env.SUBMISSIONS.get(writtenKey)).not.toBeNull();
    } finally {
      store.put = originalPut;
      store.delete = originalDelete;
    }
  });

  it("durably queues a fresh key when KV put rollback cleanup fails", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const assignment = await createAssignment(adminCookie, [student.id]);
    const cookie = await loginStudent(student.loginName);
    const store = env.SUBMISSIONS as unknown as {
      put: KVNamespace["put"];
      delete: KVNamespace["delete"];
    };
    const originalPut = store.put.bind(env.SUBMISSIONS);
    const originalDelete = store.delete.bind(env.SUBMISSIONS);
    let writtenKey = "";
    let puts = 0;
    store.put = async (key, value, options) => {
      puts += 1;
      if (puts === 2) throw new Error("KV put failed");
      writtenKey = key;
      await originalPut(key, value, options);
    };
    store.delete = async (key) => {
      if (key === writtenKey) throw new Error("KV delete failed");
      await originalDelete(key);
    };

    try {
      const response = await api(`/api/assignments/${assignment.id}/submission`, {
        method: "POST",
        headers: { cookie },
        body: uploadImages([imageFile([1]), imageFile([2])]),
      });

      expect(response.status).toBe(500);
      expect(await queuedImageKeys(env.DB)).toEqual([writtenKey]);
      expect(await env.SUBMISSIONS.get(writtenKey)).not.toBeNull();
    } finally {
      store.put = originalPut;
      store.delete = originalDelete;
    }
  });

  it("uses the persisted deadline when it changes after preflight", async () => {
    const adminCookie = await loginAdmin();
    const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
    const submittedAt = Date.now();
    const assignment = await createAssignment(
      adminCookie,
      [student.id],
      new Date(submittedAt + 60_000).toISOString(),
    );
    expect((await targetAssignment(env.DB, assignment.id, student.id))?.dueAt).toBeGreaterThan(submittedAt);
    await env.DB.prepare("UPDATE assignments SET due_at = ? WHERE id = ?")
      .bind(submittedAt - 1, assignment.id)
      .run();

    const submission = await saveSubmissionWithImages(env.DB, {
      assignmentId: assignment.id,
      studentId: student.id,
      images: [{ objectKey: "new/key.png", contentType: "image/png", fileSize: 1 }],
      submittedAt,
    });

    expect(submission.isLate).toBe(true);
  });
});
