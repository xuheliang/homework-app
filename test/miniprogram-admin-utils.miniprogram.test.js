import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveAssignmentTargets,
  resolvedStudentCount,
  validateQuestionDrafts,
} from "../miniprogram/utils/admin-assignments.js";
import {
  beijingParts,
  tomorrowEveningBeijing,
  pickerToIso,
  pastBeijingMonths,
  cleanupConfirmText,
} from "../miniprogram/utils/admin-datetime.js";
import {
  formatBytes,
  summarizeRosterPreview,
  countdownText,
} from "../miniprogram/utils/admin-format.js";

const require = createRequire(import.meta.url);

function guardWx() {
  return { reLaunch: vi.fn(), switchTab: vi.fn() };
}

const STUDENTS = [
  { id: 1, classId: 10 },
  { id: 2, classId: 10 },
  { id: 3, classId: null },
  { id: 4, classId: 20 },
];

afterEach(() => {
  delete globalThis.wx;
});

describe("admin guard utils", () => {
  it("routes missing, student, and admin sessions to their homes", () => {
    const wx = guardWx();
    globalThis.wx = wx;
    const guard = require("../miniprogram/utils/admin-guard.js");
    expect(guard.ensureAdminSession({ token: () => null, user: () => null })).toBe(false);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/login/login" });

    expect(guard.ensureAdminSession({
      token: () => "t",
      user: () => ({ role: "student", name: "张三" }),
    })).toBe(false);
    expect(wx.switchTab).toHaveBeenCalledWith({ url: "/pages/assignments/assignments" });

    expect(guard.ensureAdminSession({
      token: () => "t",
      user: () => ({ role: "admin", name: "zouzou" }),
    })).toBe(true);
    expect(wx.reLaunch).toHaveBeenCalledTimes(1);

    expect(guard.ensureStudentSession({
      token: () => "t",
      user: () => ({ role: "admin", name: "zouzou" }),
    })).toBe(false);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/admin/home/home" });

    expect(guard.ensureStudentSession({
      token: () => "t",
      user: () => ({ role: "student", name: "张三" }),
    })).toBe(true);

    expect(guard.ensureStudentSession({ token: () => null, user: () => null })).toBe(false);
    expect(wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/login/login" });
  });

  it("treats a session without a cached user as non-admin", () => {
    const wx = guardWx();
    globalThis.wx = wx;
    const guard = require("../miniprogram/utils/admin-guard.js");
    expect(guard.ensureAdminSession({ token: () => "t", user: () => null })).toBe(false);
    expect(wx.switchTab).toHaveBeenCalledWith({ url: "/pages/assignments/assignments" });
  });
});

describe("assignment target resolution", () => {
  it("moves checked unassigned students to include and unchecked class members to exclude", () => {
    expect(resolveAssignmentTargets(STUDENTS, [10], [1, 3])).toEqual({
      classIds: [10],
      includeStudentIds: [3],
      excludeStudentIds: [2],
    });
    expect(resolvedStudentCount(STUDENTS, [10], [1, 3])).toBe(2);
  });

  it("never double counts a checked student who already sits in a selected class", () => {
    expect(resolveAssignmentTargets(STUDENTS, [20], [1])).toEqual({
      classIds: [20],
      includeStudentIds: [1],
      excludeStudentIds: [4],
    });
    expect(resolvedStudentCount(STUDENTS, [20], [1])).toBe(1);
  });

  it("treats students as plain includes when no class is selected", () => {
    expect(resolveAssignmentTargets(STUDENTS, [], [1, 2])).toEqual({
      classIds: [],
      includeStudentIds: [1, 2],
      excludeStudentIds: [],
    });
    expect(resolvedStudentCount(STUDENTS, [], [1, 2])).toBe(2);
  });

  it("deduplicates class ids and ignores unchecked students outside selected classes", () => {
    expect(resolveAssignmentTargets(STUDENTS, [10, 10], [])).toEqual({
      classIds: [10],
      includeStudentIds: [],
      excludeStudentIds: [1, 2],
    });
  });
});

describe("question draft validation", () => {
  it("accepts empty or valid drafts", () => {
    expect(validateQuestionDrafts([])).toEqual({ valid: true, message: "" });
    expect(validateQuestionDrafts([{ prompt: "怎么想的？", required: true, maxChars: 200 }]))
      .toEqual({ valid: true, message: "" });
  });

  it("rejects blank or oversized prompts with the web copy", () => {
    expect(validateQuestionDrafts([{ prompt: "   ", required: true, maxChars: 200 }]))
      .toEqual({ valid: false, message: "第 1 道题的题目需为 1–500 个字符" });
    expect(validateQuestionDrafts([{ prompt: "题".repeat(501), required: true, maxChars: 200 }]))
      .toEqual({ valid: false, message: "第 1 道题的题目需为 1–500 个字符" });
  });

  it("rejects out-of-range or fractional answer limits", () => {
    for (const maxChars of [0, 2001, 1.5]) {
      expect(validateQuestionDrafts([{ prompt: "题目", required: true, maxChars }]))
        .toEqual({ valid: false, message: "第 1 道题的答案上限需为 1–2000" });
    }
  });

  it("caps the draft list at twenty questions", () => {
    const drafts = Array.from({ length: 21 }, () => ({ prompt: "题", required: true, maxChars: 10 }));
    expect(validateQuestionDrafts(drafts)).toEqual({ valid: false, message: "简答题不能超过 20 道" });
  });
});

describe("admin datetime helpers", () => {
  it("splits a timestamp into Beijing date and time parts", () => {
    expect(beijingParts(Date.UTC(2026, 8, 10, 4, 5))).toEqual({ date: "2026-09-10", time: "12:05" });
  });

  it("defaults the due time to tomorrow 20:00 Beijing across month and year bounds", () => {
    expect(tomorrowEveningBeijing(Date.UTC(2026, 8, 10, 4))).toEqual({ date: "2026-09-11", time: "20:00" });
    expect(tomorrowEveningBeijing(Date.UTC(2026, 8, 30, 16))).toEqual({ date: "2026-10-02", time: "20:00" });
    expect(tomorrowEveningBeijing(Date.UTC(2026, 11, 31, 16))).toEqual({ date: "2027-01-02", time: "20:00" });
  });

  it("reads picker values as Beijing wall time and emits ISO", () => {
    expect(pickerToIso("2026-09-11", "20:00")).toBe("2026-09-11T12:00:00.000Z");
    expect(pickerToIso("2026-01-01", "00:00")).toBe("2025-12-31T16:00:00.000Z");
    expect(pickerToIso("2026-09-11")).toBe("2026-09-11T12:00:00.000Z");
  });

  it("lists fully past Beijing months without the current one", () => {
    const months = pastBeijingMonths(Date.UTC(2026, 8, 10, 12));
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2026-08");
    expect(months[11]).toBe("2025-09");
    expect(pastBeijingMonths(Date.UTC(2026, 8, 0, 16)) [0]).toBe("2026-08");
    expect(pastBeijingMonths(Date.UTC(2026, 8, 30, 15, 59)) [0]).toBe("2026-08");
    expect(pastBeijingMonths(Date.UTC(2026, 8, 30, 16)) [0]).toBe("2026-09");
    expect(cleanupConfirmText("2026-08")).toBe("删除 2026-08");
  });
});

describe("admin formatting helpers", () => {
  it("formats bytes like the web client", () => {
    expect(formatBytes(0)).toBe("1 KB");
    expect(formatBytes(512)).toBe("1 KB");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(1536 * 1024)).toBe("1.5 MB");
  });

  it("summarizes a roster preview with sorted issues", () => {
    const summary = summarizeRosterPreview({
      totalRows: 5,
      importable: [{ rowNumber: 1 }, { rowNumber: 4 }],
      fileDuplicates: [{ rowNumber: 3, displayName: "王五", reason: "文件内重复" }],
      existing: [{ rowNumber: 2, displayName: "lisi", reason: "账号已存在" }],
      invalid: [{ rowNumber: 5, displayName: "=cmd", reason: "姓名格式无效" }],
    });
    expect(summary).toEqual({
      totalRows: 5,
      importableCount: 2,
      skippedCount: 2,
      errorCount: 1,
      issues: [
        { rowNumber: 2, displayName: "lisi", reason: "账号已存在" },
        { rowNumber: 3, displayName: "王五", reason: "文件内重复" },
        { rowNumber: 5, displayName: "=cmd", reason: "姓名格式无效" },
      ],
      canCommit: true,
    });
    expect(summarizeRosterPreview({ totalRows: 1, importable: [] }).canCommit).toBe(false);
  });

  it("renders the preview countdown", () => {
    const now = Date.UTC(2026, 8, 10, 4);
    expect(countdownText(now + 14 * 60000 + 30000, now)).toBe("14 分钟内有效");
    expect(countdownText(now + 30 * 1000, now)).toBe("已过期");
    expect(countdownText(now - 1000, now)).toBe("已过期");
  });
});
