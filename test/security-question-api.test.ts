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

function miniRequest(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("x-client", "wechat-miniprogram");
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

async function createStudent(name = "zhangsan"): Promise<number> {
  const row = await env.DB.prepare(
    "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?) RETURNING id",
  ).bind(name, name, Date.now()).first<{ id: number }>();
  return row!.id;
}

async function sessionCookieOf(response: Response): Promise<string> {
  return response.headers.get("set-cookie")!.split(";")[0];
}

async function giveStudentQuestion(
  name: string,
  answer: string,
  questionId = 1,
): Promise<string> {
  const login = await api("/api/login", { method: "POST", ...jsonBody({ name, password: "1234" }) });
  const cookie = await sessionCookieOf(login);
  const changed = await api("/api/me/password", {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({
      currentPassword: "1234",
      newPassword: "abc123",
      securityQuestion: { questionId, answer },
    }),
  });
  expect(changed.status).toBe(204);
  return cookie;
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

describe("security question setup during password change", () => {
  it("requires a question when the student has none yet", async () => {
    await createStudent();
    const cookie = await sessionCookieOf(await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    }));

    const rejected = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "1234", newPassword: "abc123" }),
    });
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toEqual({ error: "请先设置密保问题和答案" });
    expect((await api("/api/me", { headers: { cookie } })).status).toBe(200);

    const changed = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "1234",
        newPassword: "abc123",
        securityQuestion: { questionId: 2, answer: " 王美丽 " },
      }),
    });
    expect(changed.status).toBe(204);
    await expect(api("/api/me", { headers: { cookie } }).then((r) => r.json())).resolves.toEqual({
      user: {
        role: "student",
        name: "zhangsan",
        securityQuestion: { id: 2, label: "妈妈的名字" },
      },
    });
    expect((await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "abc123" }),
    })).status).toBe(200);
    expect((await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    })).status).toBe(401);
  });

  it("keeps the stored question when omitted and allows replacement", async () => {
    await createStudent();
    const cookie = await giveStudentQuestion("zhangsan", "王大锤", 1);

    const kept = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "abc123", newPassword: "def456" }),
    });
    expect(kept.status).toBe(204);
    await expect(api("/api/me", { headers: { cookie } }).then((r) => r.json())).resolves.toEqual({
      user: {
        role: "student",
        name: "zhangsan",
        securityQuestion: { id: 1, label: "爸爸的名字" },
      },
    });

    const replaced = await api("/api/me/password", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "def456",
        newPassword: "ghi789",
        securityQuestion: { questionId: 2, answer: "李四娘" },
      }),
    });
    expect(replaced.status).toBe(204);
    expect(await env.DB.prepare(
      "SELECT security_question FROM students WHERE login_name = 'zhangsan'",
    ).first<{ security_question: number }>()).toEqual({ security_question: 2 });
  });

  it("rejects invalid question choices or answers with explicit messages", async () => {
    await createStudent();
    const cookie = await sessionCookieOf(await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    }));
    const patch = (securityQuestion: unknown) => api("/api/me/password", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "1234", newPassword: "abc123", securityQuestion }),
    });

    await expect(patch({ questionId: 3, answer: "王美丽" }).then((r) => r.json()))
      .resolves.toEqual({ error: "请选择有效的密保问题" });
    await expect(patch({ questionId: "1", answer: "王美丽" }).then((r) => r.status)).resolves.toBe(400);
    await expect(patch({ questionId: 1, answer: "   " }).then((r) => r.json()))
      .resolves.toEqual({ error: "请填写密保答案" });
    await expect(patch({ questionId: 1, answer: "一".repeat(21) }).then((r) => r.json()))
      .resolves.toEqual({ error: "密保答案应为 1 至 20 个字符" });
    await expect(patch("王美丽").then((r) => r.json()))
      .resolves.toEqual({ error: "请选择有效的密保问题" });
  });

  it("stores an answer hash that never matches the password hash", async () => {
    await createStudent();
    await giveStudentQuestion("zhangsan", "王美丽");
    const row = await env.DB.prepare(
      "SELECT password_hash, security_answer_hash FROM students WHERE login_name = 'zhangsan'",
    ).first<{ password_hash: string; security_answer_hash: string }>();
    expect(row!.password_hash).toMatch(/^pbkdf2-sha256\$/);
    expect(row!.security_answer_hash).toMatch(/^pbkdf2-sha256\$/);
    expect(row!.security_answer_hash).not.toBe(row!.password_hash);
  });
});

describe("pre-login password reset lookup", () => {
  it("answers lookups uniformly without leaking whether the account or question exists", async () => {
    await createStudent();

    const unknown = await api("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "nobody" }),
    });
    const unset = await api("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "zhangsan" }),
    });
    const admin = await api("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "zouzou" }),
    });

    expect([unknown.status, unset.status, admin.status]).toEqual([200, 200, 200]);
    expect(await unknown.json()).toEqual({ hasSecurityQuestion: false });
    expect(await unset.json()).toEqual({ hasSecurityQuestion: false });
    expect(await admin.json()).toEqual({ hasSecurityQuestion: false });

    await expect(api("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "不行!!" }),
    }).then((r) => r.json())).resolves.toEqual({ error: "姓名格式无效" });

    await giveStudentQuestion("zhangsan", "王大锤", 1);
    const found = await api("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "  ZHANGSAN  " }),
    });
    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toEqual({
      hasSecurityQuestion: true,
      question: { id: 1, label: "爸爸的名字" },
    });
  });

  it("requires same-origin for browser clients but not for the mini program", async () => {
    await createStudent();
    await giveStudentQuestion("zhangsan", "王大锤");

    const noOrigin = await exports.default.fetch(new Request(
      `${baseUrl}/api/password-reset/question`,
      { method: "POST", ...jsonBody({ name: "zhangsan" }) },
    ));
    expect(noOrigin.status).toBe(403);

    const mini = await miniRequest("/api/password-reset/question", {
      method: "POST",
      ...jsonBody({ name: "zhangsan" }),
    });
    expect(mini.status).toBe(200);
    await expect(mini.json()).resolves.toEqual({
      hasSecurityQuestion: true,
      question: { id: 1, label: "爸爸的名字" },
    });
  });
});

describe("self-service password reset by answer", () => {
  it("resets to the default password and revokes every session", async () => {
    await createStudent();
    const firstCookie = await giveStudentQuestion("zhangsan", "Wang Mei Li", 2);
    const secondLogin = await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "abc123" }),
    });
    const secondCookie = await sessionCookieOf(secondLogin);

    const wrong = await api("/api/password-reset/confirm", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", answer: "wrong answer" }),
    });
    expect(wrong.status).toBe(400);
    await expect(wrong.json()).resolves.toEqual({ error: "密保答案不正确" });
    expect((await api("/api/me", { headers: { cookie: firstCookie } })).status).toBe(200);
    expect((await api("/api/me", { headers: { cookie: secondCookie } })).status).toBe(200);

    const confirmed = await api("/api/password-reset/confirm", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", answer: "  WANG  mei  li " }),
    });
    expect(confirmed.status).toBe(204);
    expect((await api("/api/me", { headers: { cookie: firstCookie } })).status).toBe(401);
    expect((await api("/api/me", { headers: { cookie: secondCookie } })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "abc123" }),
    })).status).toBe(401);
    expect((await api("/api/login", {
      method: "POST",
      ...jsonBody({ name: "zhangsan", password: "1234" }),
    })).status).toBe(200);

    const row = await env.DB.prepare(
      "SELECT password_hash, security_question, security_answer_hash FROM students WHERE login_name = 'zhangsan'",
    ).first<{ password_hash: string | null; security_question: number; security_answer_hash: string }>();
    expect(row!.password_hash).toBeNull();
    expect(row!.security_question).toBe(2);
    expect(row!.security_answer_hash).not.toBeNull();
  });

  it("closes the confirm endpoint for unset questions and malformed answers", async () => {
    await createStudent();

    const confirm = async (name: string, answer: unknown) => api("/api/password-reset/confirm", {
      method: "POST",
      ...jsonBody({ name, answer }),
    });

    for (const [name, answer] of [
      ["nobody", "whatever"],
      ["zhangsan", "whatever"],
      ["zouzou", "whatever"],
    ] as const) {
      const response = await confirm(name, answer);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "未设置密保问题，请联系老师重置" });
    }

    // 格式检查在不存在的记录上一并返回“密保答案不正确”，避免暴露账号是否存在。
    for (const [name, answer] of [
      ["nobody", ""],
      ["nobody", "一".repeat(21)],
    ] as const) {
      const response = await confirm(name, answer);
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "密保答案不正确" });
    }

    await expect(confirm("不行!!", "whatever").then((r) => r.json()))
      .resolves.toEqual({ error: "姓名格式无效" });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM students").first("count")).toBe(1);
  });
});
