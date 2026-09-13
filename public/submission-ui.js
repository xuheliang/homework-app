function visibleLength(value) {
  return Array.from(String(value ?? "")).length;
}

export function buildAnswerPayload(questions, values = {}) {
  return (questions ?? []).map((question, index) => {
    const answer = String(values[question.id] ?? "").trim();
    if (question.required && !answer) throw new Error(`请回答必答题：${question.prompt}`);
    if (visibleLength(answer) > Number(question.maxChars)) {
      throw new Error(`第 ${index + 1} 题答案不能超过 ${question.maxChars} 个字符`);
    }
    return { questionId: Number(question.id), answer };
  });
}

export function feedbackLabel(feedback, submission) {
  if (!feedback) return "";
  return Number(feedback.reviewedVersion) < Number(submission?.version)
    ? "针对上一次提交"
    : "邹邹已批注";
}

export function reminderReadRequest(reminder) {
  return {
    assignmentId: Number(reminder.assignmentId),
    kind: reminder.kind,
    sourceVersion: String(reminder.sourceVersion),
  };
}

export function galleryLinkRequest(submissionId, kind) {
  if (kind !== "thumbnail" && kind !== "original") throw new Error("图片类型无效");
  return `/api/submissions/${Number(submissionId)}/image-links?kind=${kind}`;
}

const reminderPriority = { overdue: 0, due_soon: 1, feedback_updated: 2, new_assignment: 3 };

export function sortReminders(reminders) {
  return [...(reminders ?? [])].sort((left, right) =>
    Number(right.unread) - Number(left.unread)
    || (reminderPriority[left.kind] ?? 99) - (reminderPriority[right.kind] ?? 99)
    || Number(right.occurredAt ?? 0) - Number(left.occurredAt ?? 0));
}
