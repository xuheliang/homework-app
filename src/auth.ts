import { ApiError, getBearerToken, getCookie } from "./http";
import type { HomeworkEnvironment } from "./platform";
import { createSessionRecord, deleteSessionRecord, getSessionRecord } from "./repository";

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
const STUDENT_PASSWORD_ALGORITHM = "pbkdf2-sha256";
const STUDENT_PASSWORD_ITERATIONS = 600_000;
const STUDENT_PASSWORD_SALT_BYTES = 16;
const STUDENT_PASSWORD_HASH_BYTES = 32;
export const DEFAULT_STUDENT_PASSWORD = "1234";

export const SECURITY_QUESTIONS = [
  { id: 1, label: "爸爸的名字" },
  { id: 2, label: "妈妈的名字" },
] as const;

export const MAX_SECURITY_ANSWER_CHARS = 20;

export interface SecurityQuestionView {
  id: number;
  label: string;
}

export function securityQuestionView(
  id: number | null | undefined,
): SecurityQuestionView | null {
  const question = SECURITY_QUESTIONS.find((entry) => entry.id === id);
  return question ? { id: question.id, label: question.label } : null;
}

export function normalizeSecurityAnswer(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US")
    : "";
}

export function isAllowedSecurityAnswer(value: string): boolean {
  const length = Array.from(value).length;
  return length >= 1 && length <= MAX_SECURITY_ANSWER_CHARS;
}

export function normalizeLoginName(value: unknown): string {
  return typeof value === "string" ? value.trim().toLocaleLowerCase("en-US") : "";
}

export function isAllowedLoginName(value: string): boolean {
  return /^[\p{L}\p{N}_-]{1,30}$/u.test(value);
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + padding);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

async function deriveStudentPassword(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: Uint8Array.from(salt).buffer,
      iterations: STUDENT_PASSWORD_ITERATIONS,
    },
    key,
    STUDENT_PASSWORD_HASH_BYTES * 8,
  );
  return new Uint8Array(bits);
}

function constantTimeBytesEqual(actual: Uint8Array, expected: Uint8Array): boolean {
  let difference = actual.length ^ expected.length;
  const length = Math.max(actual.length, expected.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (actual[index] ?? 0) ^ (expected[index] ?? 0);
  }
  return difference === 0;
}

export function isAllowedStudentPassword(value: unknown): value is string {
  return typeof value === "string" && /^[\x21-\x7E]{6,8}$/.test(value);
}

export async function hashStudentPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(STUDENT_PASSWORD_SALT_BYTES));
  const derived = await deriveStudentPassword(password, salt);
  return [
    STUDENT_PASSWORD_ALGORITHM,
    String(STUDENT_PASSWORD_ITERATIONS),
    toBase64Url(salt),
    toBase64Url(derived),
  ].join("$");
}

async function pbkdf2RecordMatches(value: string, record: string): Promise<boolean> {
  const parts = record.split("$");
  if (
    parts.length !== 4
    || parts[0] !== STUDENT_PASSWORD_ALGORITHM
    || parts[1] !== String(STUDENT_PASSWORD_ITERATIONS)
  ) return false;
  const salt = fromBase64Url(parts[2]);
  const expected = fromBase64Url(parts[3]);
  if (salt?.length !== STUDENT_PASSWORD_SALT_BYTES || expected?.length !== STUDENT_PASSWORD_HASH_BYTES) {
    return false;
  }
  const actual = await deriveStudentPassword(value, salt);
  return constantTimeBytesEqual(actual, expected);
}

export async function studentPasswordMatches(password: unknown, record: unknown): Promise<boolean> {
  if (typeof password !== "string" || typeof record !== "string") return false;
  return pbkdf2RecordMatches(password, record);
}

export async function hashSecurityAnswer(answer: string): Promise<string> {
  return hashStudentPassword(answer);
}

export async function securityAnswerMatches(answer: unknown, record: unknown): Promise<boolean> {
  if (typeof answer !== "string" || typeof record !== "string") return false;
  return pbkdf2RecordMatches(answer, record);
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
  env: HomeworkEnvironment,
  role: Role,
  name: string,
  studentId: number | null,
): Promise<{ token: string; session: Session }> {
  const token = randomToken();
  const tokenHash = await hashToken(token);
  const createdAt = Date.now();
  const expiresAt = createdAt + SESSION_SECONDS * 1000;
  await createSessionRecord(env.DB, { tokenHash, role, name, studentId, expiresAt }, createdAt);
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

export async function getSession(request: Request, env: HomeworkEnvironment): Promise<Session | null> {
  const bearer = getBearerToken(request);
  const cookie = getCookie(request, SESSION_COOKIE);
  if (bearer && cookie) throw new ApiError(401, "登录凭证无效");
  const token = bearer ?? cookie;
  if (!token) return null;
  const tokenHash = await hashToken(token);
  const row = await getSessionRecord(env.DB, tokenHash);
  if (!row) return null;
  if (row.expiresAt <= Date.now()) {
    await deleteSessionRecord(env.DB, tokenHash);
    return null;
  }
  return {
    tokenHash: row.tokenHash,
    role: row.role,
    name: row.name,
    studentId: row.studentId,
    expiresAt: row.expiresAt,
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
