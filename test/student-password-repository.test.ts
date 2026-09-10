import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import * as repository from "../src/repository";

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM students"),
  ]);
});

describe("student password repository", () => {
  it("migrates existing students with a nullable password hash", async () => {
    await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?)",
    ).bind("zhangsan", "zhangsan", Date.now()).run();

    const columns = await env.DB.prepare("PRAGMA table_info(students)").all<{ name: string }>();
    const student = await env.DB.prepare(
      "SELECT password_hash FROM students WHERE login_name = ?",
    ).bind("zhangsan").first<{ password_hash: string | null }>();

    expect(columns.results.map((column) => column.name)).toContain("password_hash");
    expect(student?.password_hash).toBeNull();
  });

  it("changes with compare-and-set and preserves only the current session", async () => {
    expect(repository.studentCredentialsByLogin).toBeTypeOf("function");
    expect(repository.studentCredentialsById).toBeTypeOf("function");
    expect(repository.changeStudentPassword).toBeTypeOf("function");
    const student = await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES (?, ?, 1, ?) RETURNING id",
    ).bind("zhangsan", "张三", Date.now()).first<{ id: number }>();
    await env.DB.batch(["current", "other"].map((tokenHash) => env.DB.prepare(
      `INSERT INTO sessions (token_hash, role, subject_name, student_id, created_at, expires_at)
       VALUES (?, 'student', '张三', ?, ?, ?)`,
    ).bind(tokenHash, student!.id, Date.now(), Date.now() + 60_000)));

    await expect(repository.studentCredentialsByLogin(env.DB, "zhangsan")).resolves.toEqual({
      id: student!.id,
      displayName: "张三",
      passwordHash: null,
      securityQuestion: null,
      securityAnswerHash: null,
    });
    await expect(repository.changeStudentPassword(
      env.DB, student!.id, "stale", "next-hash", "current",
    )).resolves.toBe(false);
    await expect(repository.changeStudentPassword(
      env.DB, student!.id, null, "next-hash", "current",
    )).resolves.toBe(true);
    await expect(repository.studentCredentialsById(env.DB, student!.id)).resolves.toMatchObject({
      passwordHash: "next-hash",
    });
    const sessions = await env.DB.prepare(
      "SELECT token_hash FROM sessions ORDER BY token_hash",
    ).all<{ token_hash: string }>();
    expect(sessions.results).toEqual([{ token_hash: "current" }]);
  });

  it("resets to the default-password state and revokes every session", async () => {
    expect(repository.resetStudentPassword).toBeTypeOf("function");
    const student = await env.DB.prepare(
      `INSERT INTO students (login_name, display_name, active, created_at, password_hash)
       VALUES (?, ?, 1, ?, ?) RETURNING id`,
    ).bind("lisi", "李四", Date.now(), "custom-hash").first<{ id: number }>();
    await env.DB.prepare(
      `INSERT INTO sessions (token_hash, role, subject_name, student_id, created_at, expires_at)
       VALUES ('student-session', 'student', '李四', ?, ?, ?)`,
    ).bind(student!.id, Date.now(), Date.now() + 60_000).run();

    await expect(repository.resetStudentPassword(env.DB, student!.id)).resolves.toBe(true);
    await expect(repository.studentCredentialsById(env.DB, student!.id)).resolves.toMatchObject({
      passwordHash: null,
    });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sessions WHERE student_id = ?",
    ).bind(student!.id).first("count")).toBe(0);
    await expect(repository.resetStudentPassword(env.DB, 999999)).resolves.toBe(false);
  });

  it("writes the security question together with the password change", async () => {
    const student = await env.DB.prepare(
      `INSERT INTO students (login_name, display_name, active, created_at, password_hash)
       VALUES ('wangwu', '王五', 1, ?, 'pw-hash') RETURNING id`,
    ).bind(Date.now()).first<{ id: number }>();

    await expect(repository.studentSecurityQuestionByLogin(env.DB, "wangwu")).resolves.toBeNull();
    await expect(repository.changeStudentPassword(
      env.DB, student!.id, "pw-hash", "next-hash", "current",
      { questionId: 2, answerHash: "answer-hash" },
    )).resolves.toBe(true);
    await expect(repository.studentSecurityQuestionByLogin(env.DB, "wangwu")).resolves.toMatchObject({
      studentId: student!.id,
      securityQuestion: 2,
      securityAnswerHash: "answer-hash",
    });

    await expect(repository.changeStudentPassword(
      env.DB, student!.id, "next-hash", "later-hash", "current", null,
    )).resolves.toBe(true);
    await expect(repository.studentCredentialsById(env.DB, student!.id)).resolves.toMatchObject({
      securityQuestion: 2,
      securityAnswerHash: "answer-hash",
    });
  });

  it("resets the password by answer hash and closes the verification race", async () => {
    expect(repository.studentSecurityQuestionByLogin).toBeTypeOf("function");
    expect(repository.resetStudentPasswordByAnswer).toBeTypeOf("function");
    const student = await env.DB.prepare(
      `INSERT INTO students (login_name, display_name, active, created_at, password_hash,
         security_question, security_answer_hash)
       VALUES ('zhaoliu', '赵六', 1, ?, 'pw-hash', 1, 'answer-hash') RETURNING id`,
    ).bind(Date.now()).first<{ id: number }>();
    await env.DB.batch(["current", "other"].map((tokenHash) => env.DB.prepare(
      `INSERT INTO sessions (token_hash, role, subject_name, student_id, created_at, expires_at)
       VALUES (?, 'student', '赵六', ?, ?, ?)`,
    ).bind(tokenHash, student!.id, Date.now(), Date.now() + 60_000)));

    await expect(repository.resetStudentPasswordByAnswer(
      env.DB, student!.id, "stale-answer-hash",
    )).resolves.toBe(false);
    const sessions = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sessions WHERE student_id = ?",
    ).bind(student!.id).first("count");
    expect(sessions).toBe(2);

    await expect(repository.resetStudentPasswordByAnswer(
      env.DB, student!.id, "answer-hash",
    )).resolves.toBe(true);
    await expect(repository.studentCredentialsById(env.DB, student!.id)).resolves.toMatchObject({
      passwordHash: null,
      securityQuestion: 1,
      securityAnswerHash: "answer-hash",
    });
    expect(await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM sessions WHERE student_id = ?",
    ).bind(student!.id).first("count")).toBe(0);
  });
});
