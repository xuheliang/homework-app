const presentations = {
  published: { label: "已发布", actions: ["view", "withdraw", "archive"] },
  withdrawn: { label: "已撤销", actions: ["view", "publish", "archive"] },
  archived: { label: "已归档", actions: ["view", "unarchive", "delete"] },
};

const actionLabels = {
  view: "查看提交",
  withdraw: "撤销任务",
  publish: "恢复发布",
  archive: "归档",
  unarchive: "取消归档",
  delete: "永久删除",
};

export function stateLabel(status) {
  return presentations[status]?.label ?? "未知状态";
}

export function actionsForStatus(status) {
  return [...(presentations[status]?.actions ?? [])];
}

export function assignmentPresentation(status) {
  return { label: stateLabel(status), actions: actionsForStatus(status) };
}

export function assignmentActionLabel(action) {
  return actionLabels[action] ?? "未知操作";
}

export function assignmentActionConfirmation(action, assignment = {}) {
  if (action === "withdraw") return "撤销后学生将看不到这项任务，确定撤销吗？";
  if (action === "publish") return "恢复后目标学生可以继续查看和提交，确定恢复吗？";
  if (action === "archive") return "归档后任务会移入历史，学生将看不到它，确定归档吗？";
  if (action === "unarchive") {
    return assignment.archivedFromStatus === "published"
      ? "取消归档后任务会重新对学生可见，确定继续吗？"
      : "取消归档后任务会恢复为已撤销状态，确定继续吗？";
  }
  return null;
}

export function deleteConfirmations() {
  return [
    "确定永久删除这项归档任务吗？",
    "任务、提交记录和全部图片都会永久删除，无法恢复。请再次确认。",
  ];
}

export function createAdminScopeController(initialScope = "current") {
  let scope = initialScope === "archived" ? "archived" : "current";
  let generation = 0;
  const makeTicket = () => ({
    scope,
    generation,
    endpoint: scope === "archived" ? "/api/assignments?scope=archived" : "/api/assignments",
  });
  return {
    get scope() {
      return scope;
    },
    beginLoad() {
      generation += 1;
      return makeTicket();
    },
    select(nextScope) {
      scope = nextScope === "archived" ? "archived" : "current";
      generation += 1;
      return makeTicket();
    },
    reset() {
      scope = "current";
      generation += 1;
    },
    current() {
      return makeTicket();
    },
    isCurrent(ticket) {
      return ticket?.scope === scope && ticket?.generation === generation;
    },
  };
}

export function createAdminAssignmentScopeState() {
  let view = { scope: null, phase: "idle", assignments: [], error: null };
  const normalizeScope = (scope) => scope === "archived" ? "archived" : "current";
  return {
    begin(scope) {
      view = { scope: normalizeScope(scope), phase: "loading", assignments: [], error: null };
      return this.snapshot();
    },
    succeed(scope, assignments) {
      if (view.scope !== normalizeScope(scope)) return this.snapshot();
      view = { scope: view.scope, phase: "ready", assignments: [...assignments], error: null };
      return this.snapshot();
    },
    fail(scope, error) {
      if (view.scope !== normalizeScope(scope)) return this.snapshot();
      view = { scope: view.scope, phase: "error", assignments: [], error: String(error?.message ?? error ?? "加载失败") };
      return this.snapshot();
    },
    snapshot() {
      return { ...view, assignments: [...view.assignments] };
    },
  };
}

export function shouldApplyAdminActionEffect(controller, ticket) {
  return controller?.isCurrent(ticket) === true;
}

export function createAdminMutationCoordinator() {
  let tail = Promise.resolve();
  return {
    enqueue({ mutate, isCurrent, finalize, onMutationSuccess, refresh }) {
      const execute = async () => {
        if (!isCurrent()) {
          finalize({ current: false });
          return { kind: "stale" };
        }
        let mutationError;
        let mutation;
        try {
          mutation = await mutate();
        } catch (error) {
          mutationError = error;
        }
        const current = isCurrent();
        finalize({ current });
        if (!current) return { kind: "stale" };
        if (mutationError) return { kind: "mutation_error", error: mutationError };
        onMutationSuccess?.(mutation);
        try {
          const refreshResult = await refresh();
          return isCurrent() ? { kind: "success", mutation, refresh: refreshResult } : { kind: "stale" };
        } catch (error) {
          return isCurrent() ? { kind: "reload_error", mutation, error } : { kind: "stale" };
        }
      };
      const scheduled = tail.then(execute, execute);
      tail = scheduled.then(() => undefined, () => undefined);
      return scheduled;
    },
  };
}

export async function runTicketedAdminMutation({ controller, ticket, mutate, finalize, reload }) {
  let mutationError;
  try {
    await mutate();
  } catch (error) {
    mutationError = error;
  }

  const mutationCurrent = shouldApplyAdminActionEffect(controller, ticket);
  finalize({ current: mutationCurrent });
  if (!mutationCurrent) return { kind: "stale" };
  if (mutationError) return { kind: "mutation_error", error: mutationError };

  const reloadTicket = controller.beginLoad();
  try {
    await reload(reloadTicket);
  } catch (error) {
    return shouldApplyAdminActionEffect(controller, reloadTicket)
      ? { kind: "reload_error", error, ticket: reloadTicket }
      : { kind: "stale" };
  }
  return shouldApplyAdminActionEffect(controller, reloadTicket)
    ? { kind: "success", ticket: reloadTicket }
    : { kind: "stale" };
}

export function assignmentActionRequest(assignmentId, action) {
  const id = Number(assignmentId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const headers = { "content-type": "application/json" };
  if (action === "delete") {
    return {
      path: `/api/admin/assignments/${id}`,
      options: { method: "DELETE", headers, body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }) },
    };
  }
  if (["withdraw", "publish", "archive", "unarchive"].includes(action)) {
    return {
      path: `/api/admin/assignments/${id}/state`,
      options: { method: "PATCH", headers, body: JSON.stringify({ action }) },
    };
  }
  return null;
}

export function createAssignmentActionLock() {
  const lockedIds = new Set();
  return {
    acquire(id) {
      if (lockedIds.has(id)) return false;
      lockedIds.add(id);
      return true;
    },
    release(id) {
      lockedIds.delete(id);
    },
  };
}

export function createControlOperationTokens() {
  const tokens = new WeakMap();
  let epoch = 0;
  return {
    begin(control) { const token = ++epoch; tokens.set(control, token); return token; },
    isCurrent(control, token) { return tokens.get(control) === token; },
    clear(control, token) { if (tokens.get(control) === token) tokens.delete(control); },
    reset(controls) { for (const control of controls) tokens.delete(control); },
  };
}
