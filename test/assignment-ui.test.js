import { describe, expect, it } from "vitest";
import {
  assignmentActionConfirmation,
  assignmentActionLabel,
  assignmentPresentation,
  deleteConfirmations,
  shouldApplyAdminScopeResponse,
} from "../public/assignment-ui.js";
import appSource from "../public/app.js?raw";
import indexSource from "../public/index.html?raw";

describe("assignment lifecycle presentation", () => {
  it.each([
    ["published", "已发布", ["view", "withdraw", "archive"]],
    ["withdrawn", "已撤销", ["view", "publish", "archive"]],
    ["archived", "已归档", ["view", "unarchive", "delete"]],
  ])("maps %s to its label and allowed actions", (status, label, actions) => {
    expect(assignmentPresentation(status)).toEqual({ label, actions });
  });

  it("fails closed for an unknown status", () => {
    expect(assignmentPresentation("draft")).toEqual({ label: "状态未知", actions: ["view"] });
    expect(assignmentPresentation(null)).toEqual({ label: "状态未知", actions: ["view"] });
  });

  it("names all teacher actions", () => {
    expect(assignmentActionLabel("view")).toBe("查看提交");
    expect(assignmentActionLabel("withdraw")).toBe("撤销任务");
    expect(assignmentActionLabel("publish")).toBe("恢复发布");
    expect(assignmentActionLabel("archive")).toBe("归档");
    expect(assignmentActionLabel("unarchive")).toBe("取消归档");
    expect(assignmentActionLabel("delete")).toBe("永久删除");
    expect(assignmentActionLabel("unknown")).toBe("未知操作");
  });
});

describe("assignment lifecycle confirmations", () => {
  it("has exact confirmations for state changes", () => {
    expect(assignmentActionConfirmation("withdraw")).toBe("撤销后学生将看不到这项任务，确定撤销吗？");
    expect(assignmentActionConfirmation("publish")).toBe("恢复后目标学生可以继续查看和提交，确定恢复吗？");
    expect(assignmentActionConfirmation("archive")).toBe("归档后任务会移入历史，学生将看不到它，确定归档吗？");
  });

  it("explains whether unarchiving republishes or restores withdrawal", () => {
    expect(assignmentActionConfirmation("unarchive", { archivedFromStatus: "published" }))
      .toContain("重新对学生可见");
    expect(assignmentActionConfirmation("unarchive", { archivedFromStatus: "withdrawn" }))
      .toContain("恢复为已撤销");
    expect(assignmentActionConfirmation("unknown")).toBeNull();
  });

  it("requires two distinct permanent-delete prompts", () => {
    const prompts = deleteConfirmations();
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toBe(prompts[1]);
    expect(prompts[1]).toContain("任务、提交记录和所有图片将被永久删除且无法恢复");
  });
});

describe("admin scope response guard", () => {
  it("only allows the latest matching session, load, and scope response", () => {
    expect(shouldApplyAdminScopeResponse({ authEpoch: 2, loadEpoch: 7, scope: "archived" }, {
      authEpoch: 2, loadEpoch: 7, scope: "archived", activeRole: "admin", selectedScope: "archived",
    })).toBe(true);
    expect(shouldApplyAdminScopeResponse({ authEpoch: 1, loadEpoch: 7, scope: "archived" }, {
      authEpoch: 2, loadEpoch: 7, scope: "archived", activeRole: "admin", selectedScope: "archived",
    })).toBe(false);
    expect(shouldApplyAdminScopeResponse({ authEpoch: 2, loadEpoch: 6, scope: "archived" }, {
      authEpoch: 2, loadEpoch: 7, scope: "archived", activeRole: "admin", selectedScope: "archived",
    })).toBe(false);
    expect(shouldApplyAdminScopeResponse({ authEpoch: 2, loadEpoch: 7, scope: "current" }, {
      authEpoch: 2, loadEpoch: 7, scope: "archived", activeRole: "admin", selectedScope: "archived",
    })).toBe(false);
  });
});

describe("teacher assignment integration", () => {
  it("imports the policy and exposes an accessible current/archive control", () => {
    expect(appSource).toContain('from "./assignment-ui.js"');
    expect(indexSource).toContain('role="group" aria-label="任务范围"');
    expect(indexSource).toContain('data-scope="current"');
    expect(indexSource).toContain('data-scope="archived"');
    expect(appSource).toContain('"/api/assignments?scope=archived"');
    expect(appSource).toContain("shouldApplyAdminScopeResponse");
  });

  it("renders policy-backed actions and confirms the exact permanent-delete payload", () => {
    expect(appSource).toContain("assignmentPresentation(assignment.status)");
    expect(appSource).toContain('data-action="${action}"');
    expect(appSource).toContain('JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" })');
    expect(appSource).toContain("deleteConfirmations()");
    expect(appSource).toContain("assignment.status === \"archived\" ? \"\"");
  });

  it("shows every ordered submission image in the teacher dialog", () => {
    expect(appSource).toContain("student.submission?.images");
    expect(appSource).toContain(".sort((first, second) => first.position - second.position)");
    expect(appSource).toContain('target="_blank" rel="noopener"');
    expect(appSource).toContain("第 ${position} 张提交图片");
    expect(appSource).toContain("safeImageUrl(image.url)");
  });
});
