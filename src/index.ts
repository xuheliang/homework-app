import {
  createSession,
  expiredSessionCookie,
  getSession,
  isAllowedLoginName,
  normalizeLoginName,
  passwordMatches,
  requireSession,
  sessionCookie,
} from "./auth";
import {
  ApiError,
  errorResponse,
  json,
  readJsonObject,
  requireSameOrigin,
} from "./http";

async function login(request: Request, env: Env): Promise<Response> {
  requireSameOrigin(request);
  const body = await readJsonObject(request);
  const loginName = normalizeLoginName(body.name);
  if (!isAllowedLoginName(loginName)) throw new ApiError(400, "姓名格式无效");

  if (loginName === "zouzou") {
    if (!(await passwordMatches(body.password, env.ADMIN_PASSWORD))) {
      throw new ApiError(401, "姓名或密码错误");
    }
    const { token } = await createSession(env, "admin", "zouzou", null);
    return json(
      { user: { role: "admin", name: "zouzou" } },
      200,
      { "set-cookie": sessionCookie(token) },
    );
  }

  const student = await env.DB.prepare(
    "SELECT id, display_name FROM students WHERE login_name = ? AND active = 1",
  )
    .bind(loginName)
    .first<{ id: number; display_name: string }>();
  if (!student) throw new ApiError(401, "姓名不在学生名单中");
  const { token } = await createSession(env, "student", student.display_name, student.id);
  return json(
    { user: { role: "student", name: student.display_name } },
    200,
    { "set-cookie": sessionCookie(token) },
  );
}

async function logout(request: Request, env: Env): Promise<Response> {
  requireSameOrigin(request);
  const session = await getSession(request, env);
  if (session) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?")
      .bind(session.tokenHash)
      .run();
  }
  return new Response(null, {
    status: 204,
    headers: { "set-cookie": expiredSessionCookie(), "cache-control": "no-store" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/health") {
        return json({ ok: true });
      }
      if (request.method === "POST" && url.pathname === "/api/login") {
        return await login(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/logout") {
        return await logout(request, env);
      }
      if (request.method === "GET" && url.pathname === "/api/me") {
        const session = requireSession(await getSession(request, env));
        return json({ user: { role: session.role, name: session.name } });
      }
      if (url.pathname.startsWith("/api/")) {
        throw new ApiError(404, "接口不存在");
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      return errorResponse(error);
    }
  },
} satisfies ExportedHandler<Env>;
