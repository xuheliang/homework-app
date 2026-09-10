import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function request(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${baseUrl}${path}`, init));
}

function jsonBody(value: unknown) {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

async function createStudent(name = "zhangsan") {
  await env.DB.prepare(
    `INSERT INTO students (login_name, display_name, active, created_at)
     VALUES (?, ?, 1, ?)`,
  ).bind(name, name, Date.now()).run();
}

async function miniLogin(name = "zhangsan", password = "1234") {
  const headers = new Headers(jsonBody({}).headers);
  headers.set("x-client", "wechat-miniprogram");
  return request("/api/login", {
    method: "POST",
    headers,
    body: JSON.stringify({ name, password }),
  });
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

describe("mini program bearer sessions", () => {
  it("logs in a student without a browser origin and returns a bearer token", async () => {
    await createStudent();

    const response = await miniLogin();

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({
      user: { role: "student", name: "zhangsan", securityQuestion: null },
      sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/),
    });
  });

  it("logs in the administrator without a browser origin and returns a bearer token", async () => {
    const denied = await miniLogin("zouzou", "wrong-password");
    expect(denied.status).toBe(401);
    await expect(denied.json()).resolves.toEqual({ error: "姓名或密码错误" });

    const response = await miniLogin("zouzou", "test-admin-secret");
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(await response.json()).toEqual({
      user: { role: "admin", name: "zouzou" },
      sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/),
    });
  });

  it("lets the administrator read and mutate with a bearer token and no origin", async () => {
    const { sessionToken } = await (await miniLogin("zouzou", "test-admin-secret"))
      .json<{ sessionToken: string }>();
    const authorization = { authorization: `Bearer ${sessionToken}` };

    const classes = await request("/api/admin/classes", { headers: authorization });
    expect(classes.status).toBe(200);
    await expect(classes.json()).resolves.toEqual({ classes: [], unassignedCount: 0 });

    const created = await request("/api/admin/classes", {
      method: "POST",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({ name: "三年二班" }),
    });
    expect(created.status).toBe(201);
    const body = await created.json<{ class: { id: number; name: string; studentCount: number } }>();
    expect(body.class).toMatchObject({ name: "三年二班", studentCount: 0 });
  });

  it("still rejects cookie sessions without a matching origin and mixed credentials", async () => {
    const login = await request("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ name: "zouzou", password: "test-admin-secret" }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.get("set-cookie")!.split(";", 1)[0];

    const crossSite = await request("/api/admin/classes", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "三年二班" }),
    });
    expect(crossSite.status).toBe(403);
    await expect(crossSite.json()).resolves.toEqual({ error: "请求来源无效" });

    const mixed = await request("/api/me", {
      headers: { cookie, authorization: `Bearer ${"a".repeat(43)}` },
    });
    expect(mixed.status).toBe(401);
    await expect(mixed.json()).resolves.toEqual({ error: "登录凭证无效" });
  });

  it("keeps admin endpoints out of reach for student bearer sessions", async () => {
    await createStudent();
    const { sessionToken } = await (await miniLogin()).json<{ sessionToken: string }>();

    const response = await request("/api/admin/classes", {
      method: "POST",
      headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "三年二班" }),
    });

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "没有访问权限" });
  });

  it("authenticates reads and password mutations with the bearer token", async () => {
    await createStudent();
    const login = await miniLogin();
    const { sessionToken } = await login.json<{ sessionToken: string }>();
    const authorization = { authorization: `Bearer ${sessionToken}` };

    const me = await request("/api/me", { headers: authorization });
    expect(me.status).toBe(200);
    await expect(me.json()).resolves.toEqual({
      user: { role: "student", name: "zhangsan", securityQuestion: null },
    });

    const changed = await request("/api/me/password", {
      method: "PATCH",
      headers: { ...authorization, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "1234",
        newPassword: "abc#12",
        securityQuestion: { questionId: 2, answer: "李四娘" },
      }),
    });
    expect(changed.status).toBe(204);

    const stillValid = await request("/api/me", { headers: authorization });
    expect(stillValid.status).toBe(200);
  });

  it("revokes the bearer session on logout", async () => {
    await createStudent();
    const { sessionToken } = await (await miniLogin()).json<{ sessionToken: string }>();
    const authorization = { authorization: `Bearer ${sessionToken}` };

    const logout = await request("/api/logout", { method: "POST", headers: authorization });
    expect(logout.status).toBe(204);

    const me = await request("/api/me", { headers: authorization });
    expect(me.status).toBe(401);
  });

  it.each([
    "Basic abc",
    "Bearer short",
    "Bearer token with spaces",
    "Bearer abc.def.ghi",
  ])("rejects malformed authorization value %s", async (authorization) => {
    const response = await request("/api/me", { headers: { authorization } });

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "登录凭证无效" });
  });

  it("keeps browser login origin, cookie, and response behavior unchanged", async () => {
    await createStudent();

    const denied = await request("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    });
    expect(denied.status).toBe(403);

    const headers = new Headers(jsonBody({}).headers);
    headers.set("origin", baseUrl);
    const accepted = await request("/api/login", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "zhangsan", password: "1234" }),
    });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("set-cookie")).toContain("hw_session=");
    expect(await accepted.json()).toEqual({
      user: { role: "student", name: "zhangsan", securityQuestion: null },
    });
  });
});
