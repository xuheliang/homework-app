function uniquePositiveIds(values) {
  return [...new Set((values ?? []).map(Number).filter((value) => Number.isInteger(value) && value > 0))];
}

export function buildAssignmentTargets({ classStudentIds = [], included = [], excluded = [] } = {}) {
  const denied = new Set(uniquePositiveIds(excluded));
  return uniquePositiveIds([...classStudentIds, ...included]).filter((id) => !denied.has(id));
}

export function questionDraftStatus(questions) {
  if (!Array.isArray(questions)) return { valid: false, message: "简答题设置无效" };
  if (questions.length > 20) return { valid: false, message: "简答题不能超过 20 道" };
  for (const [index, question] of questions.entries()) {
    const prompt = typeof question?.prompt === "string" ? question.prompt.trim() : "";
    if (!prompt || Array.from(prompt).length > 500) {
      return { valid: false, message: `第 ${index + 1} 道题的题目需为 1–500 个字符` };
    }
    if (!Number.isInteger(Number(question.maxChars))
      || Number(question.maxChars) < 1
      || Number(question.maxChars) > 2000) {
      return { valid: false, message: `第 ${index + 1} 道题的答案上限需为 1–2000` };
    }
  }
  return { valid: true };
}

export function importPreviewPresentation(preview) {
  const total = Number(preview?.totalRows ?? 0);
  const valid = Number(preview?.validRows ?? 0);
  const skipped = Number(preview?.skippedRows ?? 0);
  const errors = Number(preview?.errorRows ?? 0);
  return {
    summary: `${total} 行：可导入 ${valid}，跳过 ${skipped}，错误 ${errors}`,
    canCommit: valid > 0,
  };
}

export function findStudentMatch(students, query) {
  const normalized = String(query ?? "").trim().toLowerCase();
  if (!normalized) return null;
  return (students ?? []).find((student) =>
    String(student.loginName ?? "").toLowerCase() === normalized
    || String(student.displayName ?? "").toLowerCase() === normalized) ?? null;
}

export function cleanupConfirmationState(preview, enteredText) {
  const requiredText = `删除 ${preview?.month ?? ""}`;
  return { requiredText, canDelete: enteredText === requiredText };
}
