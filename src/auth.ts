import { ApiError, getCookie } from "./http";

export type Role = "admin" | "student";

export interface Session {
  tokenHash: string;
  role: Role;
  name: string;
  studentId: number | null;
  expiresAt: number;
}

const SESSION_COOKIE = "hw_session";
const SESSION_SECONDS = 7 * 24 * 60 * 60;

export function normalizeLoginName(value: unknown): string {
  return typeof value === "string" ? value.trim().toLocaleLowerCase("en-US") : "";
}

export function isAllowedLoginName(value: string): boolean {
  return /^[\p{L}\p{N}_-]{1,30}$/u.test(value);
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hashToken(token: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function createSession(
  env: Env,
  role: Role,
  name: string,
  studentId: number | null,
): Promise<{ token: string; session: Session }> {
  const token = randomToken();
  const tokenHash = await hashToken(token);
  const createdAt = Date.now();
  const expiresAt = createdAt + SESSION_SECONDS * 1000;
  await env.DB.prepare(
    `INSERT INTO sessions
      (token_hash, role, subject_name, student_id, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(tokenHash, role, name, studentId, createdAt, expiresAt)
    .run();
  return {
    token,
    session: { tokenHash, role, name, studentId, expiresAt },
  };
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; Secure; SameSite=Lax`;
}

export function expiredSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export async function getSession(request: Request, env: Env): Promise<Session | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const row = await env.DB.prepare(
    `SELECT token_hash, role, subject_name, student_id, expires_at
       FROM sessions WHERE token_hash = ?`,
  )
    .bind(tokenHash)
    .first<{
      token_hash: string;
      role: Role;
      subject_name: string;
      student_id: number | null;
      expires_at: number;
    }>();
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return null;
  }
  return {
    tokenHash: row.token_hash,
    role: row.role,
    name: row.subject_name,
    studentId: row.student_id,
    expiresAt: row.expires_at,
  };
}

export function requireSession(session: Session | null): Session {
  if (!session) throw new ApiError(401, "请先登录");
  return session;
}

export function requireRole(session: Session | null, role: Role): Session {
  const current = requireSession(session);
  if (current.role !== role) throw new ApiError(403, "没有访问权限");
  return current;
}

export async function passwordMatches(actual: unknown, expected: string): Promise<boolean> {
  if (typeof actual !== "string") return false;
  const [actualHash, expectedHash] = await Promise.all([hashToken(actual), hashToken(expected)]);
  let difference = actualHash.length ^ expectedHash.length;
  const length = Math.max(actualHash.length, expectedHash.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (actualHash.charCodeAt(index) || 0) ^ (expectedHash.charCodeAt(index) || 0);
  }
  return difference === 0;
}
