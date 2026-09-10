function answerLength(value) {
  return Array.from(String(value || "")).length;
}

function validateAnswers(questions, values) {
  return (questions || []).flatMap((question) => {
    const answer = typeof values[question.id] === "string" ? values[question.id].trim() : "";
    if (question.required && !answer) throw new Error("请填写必答题");
    if (answerLength(answer) > question.maxChars) {
      throw new Error(`答案不能超过 ${question.maxChars} 个字符`);
    }
    return answer ? [{ questionId: question.id, answer }] : [];
  });
}

function validatePasswordChange(currentPassword, newPassword, confirmation) {
  if (!currentPassword) throw new Error("请输入当前密码");
  if (newPassword !== confirmation) throw new Error("两次输入的新密码不一致");
  if (!/^[\x21-\x7E]{6,8}$/.test(newPassword)) {
    throw new Error("新密码应为 6 至 8 个字母、数字或符号，不能包含空格");
  }
  if (newPassword === currentPassword) throw new Error("新密码不能与当前密码相同");
  return { currentPassword, newPassword };
}

function normalizeSecurityAnswer(value) {
  return String(value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
}

const MAX_SECURITY_ANSWER_CHARS = 20;

function validateSecurityAnswer(value) {
  const answer = normalizeSecurityAnswer(value);
  if (!answer) throw new Error("请填写密保答案");
  if (answerLength(answer) > MAX_SECURITY_ANSWER_CHARS) {
    throw new Error("密保答案应为 1 至 20 个字符");
  }
  return answer;
}

module.exports = {
  answerLength,
  validateAnswers,
  validatePasswordChange,
  normalizeSecurityAnswer,
  validateSecurityAnswer,
};
