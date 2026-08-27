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
});
