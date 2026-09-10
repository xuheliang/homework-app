const { answerLength } = require("./forms");

// 与网页端 public/app.js 的目标解析一致：
// 勾选且不在选中班级里的学生 → include；选中班级里未勾选的学生 → exclude。
function resolveAssignmentTargets(students, classIds, studentIds) {
  const selectedClasses = new Set(classIds || []);
  const selectedStudents = new Set(studentIds || []);
  const includeStudentIds = [];
  const excludeStudentIds = [];
  for (const student of students || []) {
    const checked = selectedStudents.has(student.id);
    const inSelectedClass = student.classId !== null && student.classId !== undefined
      && selectedClasses.has(student.classId);
    if (checked && !inSelectedClass) includeStudentIds.push(student.id);
    if (!checked && inSelectedClass) excludeStudentIds.push(student.id);
  }
  return { classIds: [...selectedClasses], includeStudentIds, excludeStudentIds };
}

// 选中班级成员 ∪ 勾选学生 − exclude，用于「将布置给 N 名学生」实时提示。
function resolvedStudentCount(students, classIds, studentIds) {
  const { includeStudentIds, excludeStudentIds } = resolveAssignmentTargets(students, classIds, studentIds);
  const selectedClasses = new Set(classIds || []);
  const included = new Set(includeStudentIds);
  const excluded = new Set(excludeStudentIds);
  let count = 0;
  for (const student of students || []) {
    if (excluded.has(student.id)) continue;
    if (included.has(student.id)
      || (student.classId !== null && student.classId !== undefined && selectedClasses.has(student.classId))) {
      count += 1;
    }
  }
  return count;
}

// 校验镜像服务端 src/classroom-domain.ts 的 parseQuestions，报错文案与网页端一致。
function validateQuestionDrafts(questions) {
  const drafts = questions || [];
  if (drafts.length > 20) return { valid: false, message: "简答题不能超过 20 道" };
  for (let index = 0; index < drafts.length; index += 1) {
    const draft = drafts[index];
    const prompt = typeof draft.prompt === "string" ? draft.prompt.trim() : "";
    if (answerLength(prompt) < 1 || answerLength(prompt) > 500) {
      return { valid: false, message: `第 ${index + 1} 道题的题目需为 1–500 个字符` };
    }
    const maxChars = Number(draft.maxChars);
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 2000) {
      return { valid: false, message: `第 ${index + 1} 道题的答案上限需为 1–2000` };
    }
  }
  return { valid: true, message: "" };
}

module.exports = { resolveAssignmentTargets, resolvedStudentCount, validateQuestionDrafts };
