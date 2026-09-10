import { describe, expect, it } from "vitest";
import * as auth from "../src/auth";

describe("student password records", () => {
  it("accepts only 6 to 8 visible ASCII characters", () => {
    expect(auth.isAllowedStudentPassword).toBeTypeOf("function");
    expect(auth.isAllowedStudentPassword("abc123")).toBe(true);
    expect(auth.isAllowedStudentPassword("a!2#3$4%")).toBe(true);
    expect(auth.isAllowedStudentPassword("12345")).toBe(false);
    expect(auth.isAllowedStudentPassword("123456789")).toBe(false);
    expect(auth.isAllowedStudentPassword("abc 123")).toBe(false);
    expect(auth.isAllowedStudentPassword("密码1234")).toBe(false);
  });

  it("salts PBKDF2 records and verifies without exposing plaintext", async () => {
    expect(auth.hashStudentPassword).toBeTypeOf("function");
    expect(auth.studentPasswordMatches).toBeTypeOf("function");

    const first = await auth.hashStudentPassword("abc123!");
    const second = await auth.hashStudentPassword("abc123!");

    expect(first).not.toBe(second);
    expect(first).toMatch(/^pbkdf2-sha256\$600000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(first).not.toContain("abc123!");
    await expect(auth.studentPasswordMatches("abc123!", first)).resolves.toBe(true);
    await expect(auth.studentPasswordMatches("wrong12", first)).resolves.toBe(false);
  });

  it.each([
    "",
    "plain-text",
    "pbkdf2-sha256$1$bad$bad",
    "pbkdf2-sha256$600000$bad space$bad",
    "pbkdf2-sha256$600000$YQ$Yg",
  ])("rejects malformed stored record %j", async (record) => {
    await expect(auth.studentPasswordMatches("abc123!", record)).resolves.toBe(false);
  });
});

describe("security answer records", () => {
  it("labels only the two supported security questions", () => {
    expect(auth.SECURITY_QUESTIONS.map((question) => question.label))
      .toEqual(["爸爸的名字", "妈妈的名字"]);
    expect(auth.securityQuestionView(1)).toEqual({ id: 1, label: "爸爸的名字" });
    expect(auth.securityQuestionView(2)).toEqual({ id: 2, label: "妈妈的名字" });
    expect(auth.securityQuestionView(null)).toBeNull();
    expect(auth.securityQuestionView(9)).toBeNull();
  });

  it("normalizes answers and bounds their length", () => {
    expect(auth.normalizeSecurityAnswer("  Wang  San ")).toBe("wang san");
    expect(auth.isAllowedSecurityAnswer("王美丽")).toBe(true);
    expect(auth.isAllowedSecurityAnswer("")).toBe(false);
    expect(auth.isAllowedSecurityAnswer("一".repeat(20))).toBe(true);
    expect(auth.isAllowedSecurityAnswer("一".repeat(21))).toBe(false);
  });

  it("hashes answers with the shared PBKDF2 record format", async () => {
    expect(auth.hashSecurityAnswer).toBeTypeOf("function");
    expect(auth.securityAnswerMatches).toBeTypeOf("function");

    const record = await auth.hashSecurityAnswer("王美丽");
    expect(record).toMatch(/^pbkdf2-sha256\$600000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(record).not.toContain("王美丽");
    await expect(auth.securityAnswerMatches("王美丽", record)).resolves.toBe(true);
    await expect(auth.securityAnswerMatches("王二美", record)).resolves.toBe(false);
    await expect(auth.securityAnswerMatches("王美丽", "plain-text")).resolves.toBe(false);
  });
});
