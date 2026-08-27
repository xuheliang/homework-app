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

export function assignmentPresentation(status) {
  const presentation = presentations[status];
  return presentation
    ? { label: presentation.label, actions: [...presentation.actions] }
    : { label: "状态未知", actions: ["view"] };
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
      ? "取消归档后任务会重新对学生可见，确定恢复吗？"
      : "取消归档后任务将恢复为已撤销，学生仍看不到它，确定恢复吗？";
  }
  return null;
}

export function deleteConfirmations() {
  return [
    "确定永久删除这项已归档作业吗？",
    "请再次确认：任务、提交记录和所有图片将被永久删除且无法恢复。",
  ];
}

export function shouldApplyAdminScopeResponse(request, current) {
  return request.authEpoch === current.authEpoch
    && request.loadEpoch === current.loadEpoch
    && request.scope === current.scope
    && current.activeRole === "admin"
    && current.selectedScope === request.scope;
}
