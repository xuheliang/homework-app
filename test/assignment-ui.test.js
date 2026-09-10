import { describe, expect, it } from "vitest";
import * as assignmentUi from "../public/assignment-ui.js";
import appSource from "../public/app.js?raw";
import indexSource from "../public/index.html?raw";

const {
  assignmentActionConfirmation,
  assignmentActionLabel,
  assignmentActionRequest,
  assignmentPresentation,
  actionsForStatus,
  createAdminScopeController,
  createAdminAssignmentScopeState,
  createAdminMutationCoordinator,
  createAssignmentActionLock,
  createControlOperationTokens,
  deleteConfirmations,
  runTicketedAdminMutation,
  shouldApplyAdminActionEffect,
  stateLabel,
} = assignmentUi;

describe("assignment lifecycle presentation", () => {
  it.each([
    ["published", "已发布", ["view", "withdraw", "archive"]],
    ["withdrawn", "已撤销", ["view", "publish", "archive"]],
    ["archived", "已归档", ["view", "unarchive", "delete"]],
  ])("maps %s to its label and allowed actions", (status, label, actions) => {
    expect(assignmentPresentation(status)).toEqual({ label, actions });
  });

  it("fails closed for an unknown status", () => {
    expect(stateLabel).toBeTypeOf("function");
    expect(actionsForStatus).toBeTypeOf("function");
    expect(stateLabel("draft")).toBe("未知状态");
    expect(actionsForStatus("draft")).toEqual([]);
    expect(assignmentPresentation("draft")).toEqual({ label: "未知状态", actions: [] });
    expect(assignmentPresentation(null)).toEqual({ label: "未知状态", actions: [] });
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
      .toBe("取消归档后任务会重新对学生可见，确定继续吗？");
    expect(assignmentActionConfirmation("unarchive", { archivedFromStatus: "withdrawn" }))
      .toBe("取消归档后任务会恢复为已撤销状态，确定继续吗？");
    expect(assignmentActionConfirmation("unknown")).toBeNull();
  });

  it("requires two distinct permanent-delete prompts", () => {
    const prompts = deleteConfirmations();
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).not.toBe(prompts[1]);
    expect(prompts).toEqual([
      "确定永久删除这项归档任务吗？",
      "任务、提交记录和全部图片都会永久删除，无法恢复。请再次确认。",
    ]);
  });
});

describe("admin scope controller", () => {
  it("uses the correct endpoint and rejects an older rapid-switch ticket", () => {
    expect(createAdminScopeController).toBeTypeOf("function");
    const controller = createAdminScopeController();
    const current = controller.beginLoad();
    const archived = controller.select("archived");

    expect(current.endpoint).toBe("/api/assignments");
    expect(archived.endpoint).toBe("/api/assignments?scope=archived");
    expect(controller.scope).toBe("archived");
    expect(controller.isCurrent(current)).toBe(false);
    expect(controller.isCurrent(archived)).toBe(true);
  });

  it("resets to current and invalidates old tickets", () => {
    const controller = createAdminScopeController("archived");
    const archived = controller.beginLoad();
    controller.reset();

    expect(controller.scope).toBe("current");
    expect(controller.isCurrent(archived)).toBe(false);
  });

  it("rejects late action success and failure after a same-scope refresh", () => {
    expect(shouldApplyAdminActionEffect).toBeTypeOf("function");
    const controller = createAdminScopeController();
    const actionTicket = controller.beginLoad();
    const refreshTicket = controller.beginLoad();

    expect(shouldApplyAdminActionEffect(controller, actionTicket)).toBe(false);
    expect(shouldApplyAdminActionEffect(controller, refreshTicket)).toBe(true);
  });

  it("clears prior cards into a scoped error when a scope switch fails", () => {
    expect(createAdminAssignmentScopeState).toBeTypeOf("function");
    const view = createAdminAssignmentScopeState();
    view.begin("current");
    view.succeed("current", [{ id: 1, status: "published" }]);
    view.begin("archived");
    view.fail("archived", new Error("归档加载失败"));

    expect(view.snapshot()).toMatchObject({
      scope: "archived",
      phase: "error",
      assignments: [],
      error: "归档加载失败",
    });
  });
});

describe("admin mutation coordinator", () => {
  it("does not send a queued old-session mutation while a fresh coordinator starts independently", async () => {
    const old = createAdminMutationCoordinator();
    let release;
    const first = old.enqueue({ mutate: () => new Promise((resolve) => { release = resolve; }), isCurrent: () => true, finalize: () => {}, refresh: async () => {} });
    let oldCurrent = false;
    const queued = old.enqueue({ mutate: async () => { throw new Error("must not run"); }, isCurrent: () => oldCurrent, finalize: () => {}, refresh: async () => {} });
    const fresh = createAdminMutationCoordinator();
    let freshRan = false;
    const next = fresh.enqueue({ mutate: async () => { freshRan = true; }, isCurrent: () => true, finalize: () => {}, refresh: async () => {} });
    await next;
    release();
    expect((await queued).kind).toBe("stale");
    await first;
    expect(freshRan).toBe(true);
  });
  it("serializes delayed mutations so the last successful mutation is refreshed", async () => {
    expect(createAdminMutationCoordinator).toBeTypeOf("function");
    const coordinator = createAdminMutationCoordinator();
    const events = [];
    let releaseA;
    let releaseB;
    const first = coordinator.enqueue({
      mutate: () => new Promise((resolve) => { releaseA = resolve; }),
      isCurrent: () => true,
      finalize: () => events.push("A:settle"),
      refresh: async () => { events.push("A:refresh"); },
    });
    const second = coordinator.enqueue({
      mutate: () => new Promise((resolve) => { releaseB = resolve; }),
      isCurrent: () => true,
      finalize: () => events.push("B:settle"),
      refresh: async () => { events.push("B:refresh"); },
    });

    await Promise.resolve();
    releaseA();
    await first;
    expect(events).toEqual(["A:settle", "A:refresh"]);
    await Promise.resolve();
    expect(releaseB).toBeTypeOf("function");
    releaseB();
    await second;

    expect(events).toEqual(["A:settle", "A:refresh", "B:settle", "B:refresh"]);
  });

  it("refreshes the current scope after a mutation even when its original scope changed", async () => {
    const coordinator = createAdminMutationCoordinator();
    const controller = createAdminScopeController();
    controller.beginLoad();
    const refreshedScopes = [];
    const result = await coordinator.enqueue({
      mutate: async () => { controller.select("archived"); },
      isCurrent: () => true,
      finalize: () => undefined,
      refresh: async () => { refreshedScopes.push(controller.scope); },
    });

    expect(result.kind).toBe("success");
    expect(refreshedScopes).toEqual(["archived"]);
  });
});

describe("assignment action requests", () => {
  it("isolates a new control operation from an old session finalizer", () => {
    const tokens = createControlOperationTokens();
    const control = {};
    const oldToken = tokens.begin(control);
    tokens.reset([control]);
    const newToken = tokens.begin(control);
    expect(tokens.isCurrent(control, oldToken)).toBe(false);
    expect(tokens.isCurrent(control, newToken)).toBe(true);
    tokens.clear(control, oldToken);
    expect(tokens.isCurrent(control, newToken)).toBe(true);
    tokens.clear(control, newToken);
    expect(tokens.isCurrent(control, newToken)).toBe(false);
  });
  it("builds the lifecycle PATCH request actually sent by the UI", () => {
    expect(assignmentActionRequest).toBeTypeOf("function");
    expect(assignmentActionRequest(41, "withdraw")).toEqual({
      path: "/api/admin/assignments/41/state",
      options: {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "withdraw" }),
      },
    });
  });

  it("builds the exact guarded permanent-delete request", () => {
    expect(assignmentActionRequest(41, "delete")).toEqual({
      path: "/api/admin/assignments/41",
      options: {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
      },
    });
    expect(assignmentActionRequest(41, "unknown")).toBeNull();
  });

  it("locks duplicate lifecycle requests for the same assignment", () => {
    expect(createAssignmentActionLock).toBeTypeOf("function");
    const lock = createAssignmentActionLock();
    expect(lock.acquire(41)).toBe(true);
    expect(lock.acquire(41)).toBe(false);
    lock.release(41);
    expect(lock.acquire(41)).toBe(true);
  });

  it("keeps a new-session assignment lock independent from an old release", () => {
    const oldLock = createAssignmentActionLock();
    expect(oldLock.acquire(9)).toBe(true);
    const newLock = createAssignmentActionLock();
    expect(newLock.acquire(9)).toBe(true);
    oldLock.release(9);
    expect(newLock.acquire(9)).toBe(false);
    newLock.release(9);
    expect(newLock.acquire(9)).toBe(true);
  });

  it("settles a successful mutation before surfacing a current reload error", async () => {
    expect(runTicketedAdminMutation).toBeTypeOf("function");
    const controller = createAdminScopeController();
    const actionTicket = controller.beginLoad();
    const control = { busy: true, locked: true };
    const reloadError = new Error("刷新失败");

    const result = await runTicketedAdminMutation({
      controller,
      ticket: actionTicket,
      mutate: async () => undefined,
      finalize: ({ current }) => {
        if (current) control.busy = false;
        control.locked = false;
      },
      reload: async (reloadTicket) => {
        expect(controller.isCurrent(reloadTicket)).toBe(true);
        throw reloadError;
      },
    });

    expect(control).toEqual({ busy: false, locked: false });
    expect(result).toMatchObject({ kind: "reload_error", error: reloadError });
  });

  it("restores a current control after a normal mutation failure", async () => {
    const controller = createAdminScopeController();
    const actionTicket = controller.beginLoad();
    const control = { busy: true, locked: true };
    const mutationError = new Error("操作失败");

    const result = await runTicketedAdminMutation({
      controller,
      ticket: actionTicket,
      mutate: async () => { throw mutationError; },
      finalize: ({ current }) => {
        if (current) control.busy = false;
        control.locked = false;
      },
      reload: async () => undefined,
    });

    expect(control).toEqual({ busy: false, locked: false });
    expect(result).toEqual({ kind: "mutation_error", error: mutationError });
  });
});

describe("teacher assignment integration", () => {
  it("imports the policy and exposes an accessible current/archive control", () => {
    expect(appSource).toContain('from "./assignment-ui.js"');
    expect(indexSource).toContain('role="group" aria-label="任务范围"');
    expect(indexSource).toContain('data-scope="current"');
    expect(indexSource).toContain('data-scope="archived"');
    expect(appSource).toContain("createAdminScopeController");
    expect(appSource).toContain("adminScopeController");
    expect(appSource).toContain("createAdminAssignmentScopeState");
    expect(appSource).toContain("beginAdminAssignmentLoad(scope)");
    expect(appSource).toContain("failAdminAssignmentLoad(scope, error)");
    expect(appSource).toContain("createAdminMutationCoordinator");
    expect(appSource).toContain("assignmentActionLock = createAssignmentActionLock()");
    expect(appSource).toContain("const actionLock = assignmentActionLock");
  });

  it("renders policy-backed actions and confirms the exact permanent-delete payload", () => {
    expect(appSource).toContain("assignmentPresentation(assignment.status)");
    expect(appSource).toContain('data-action="${action}"');
    expect(appSource).toContain("assignmentActionRequest");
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

  it("puts the photo picker before the questions and the overall comment last", () => {
    const templateStart = appSource.indexOf('const container = $("#student-assignment-list")');
    const templateEnd = appSource.indexOf(").join(\"\");", templateStart);
    const template = appSource.slice(templateStart, templateEnd);
    expect(template.indexOf("upload-panel")).toBeGreaterThan(-1);
    expect(template.indexOf("upload-panel")).toBeLessThan(template.indexOf("renderQuestionAnswers(assignment)"));
    expect(template.indexOf("renderQuestionAnswers(assignment)")).toBeLessThan(template.indexOf("submit-row"));
    expect(template.indexOf("submit-row")).toBeLessThan(template.indexOf("renderStudentFeedback(assignment)"));
    expect(template.indexOf("renderSubmittedPanel(assignment)")).toBeLessThan(template.indexOf("<form"));
  });

  it("collects the photo comment in the teacher dialog payload", () => {
    expect(appSource).toContain('name="imageComment"');
    expect(appSource).toContain("feedback?.imageComment ?? \"\"");
    expect(appSource).toContain("submission.images?.length ? `<label>图片批注");
    expect(appSource).toContain("imageComment: form.elements.imageComment?.value ?? \"\"");
  });

  it("wires the status dialog through the existing modal controls", () => {
    expect(indexSource).toContain('id="status-dialog"');
    expect(indexSource).toContain('id="dialog-content"');
    expect(indexSource).toContain('aria-labelledby="dialog-title"');
    expect(appSource).toContain('const dialog = $("#status-dialog")');
  });
});
