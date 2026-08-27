import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") {
    headers.set("origin", baseUrl);
  }
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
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

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
});

describe("worker", () => {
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
      ...jsonBody({ name: "  ZHANGSAN  " }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      user: { role: "student", name: "ZhangSan" },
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
      ...jsonBody({ name: "nobody" }),
    });
    const inactive = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "lisi" }),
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
      user: { role: "admin", name: "zouzou" },
    });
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
      ...jsonBody({ name: "lisi" }),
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
      ...jsonBody({ name: "lisi" }),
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
});
