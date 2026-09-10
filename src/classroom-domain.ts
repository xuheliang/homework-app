import { ApiError } from "./http";

export const MAX_STUDENTS = 500;
export const MAX_QUESTIONS = 20;
export const MAX_IMAGES = 100;
export const MAX_ANSWER_CHARS = 2000;
export const MAX_FEEDBACK_CHARS = 2000;

export interface QuestionInput {
  prompt: string;
  required: boolean;
  maxChars: number;
}

export interface StoredQuestion extends QuestionInput {
  id: number;
}

export interface AnswerInput {
  questionId: number;
  answer: string;
}

export function answerLength(value: string): number {
  return Array.from(value).length;
}

export function parseClassName(value: unknown): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "班级名称应为 1 至 50 个字符");
  }
  const name = value.trim();
  if (answerLength(name) < 1 || answerLength(name) > 50) {
    throw new ApiError(400, "班级名称应为 1 至 50 个字符");
  }
  return name;
}

export function parseQuestions(value: unknown): QuestionInput[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new ApiError(400, "简答题设置无效");
  }
  if (value.length > MAX_QUESTIONS) {
    throw new ApiError(400, `简答题不能超过 ${MAX_QUESTIONS} 道`);
  }

  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ApiError(400, "简答题设置无效");
    }
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.prompt !== "string" || typeof candidate.required !== "boolean") {
      throw new ApiError(400, "简答题设置无效");
    }
    const prompt = candidate.prompt.trim();
    if (answerLength(prompt) < 1 || answerLength(prompt) > 500) {
      throw new ApiError(400, "简答题设置无效");
    }
    if (!Number.isInteger(candidate.maxChars)
      || Number(candidate.maxChars) < 1
      || Number(candidate.maxChars) > MAX_ANSWER_CHARS) {
      throw new ApiError(400, `答案字数上限应为 1 至 ${MAX_ANSWER_CHARS}`);
    }
    return {
      prompt,
      required: candidate.required,
      maxChars: Number(candidate.maxChars),
    };
  });
}

export function parseTargetSelection(value: unknown, allowEmpty = false): number[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "学生名单无效");
  }
  const targets: number[] = [];
  const seen = new Set<number>();
  for (const rawId of value) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      throw new ApiError(400, "学生编号无效");
    }
    if (!seen.has(id)) {
      seen.add(id);
      targets.push(id);
    }
  }
  if (targets.length > MAX_STUDENTS) {
    throw new ApiError(400, `学生人数不能超过 ${MAX_STUDENTS} 人`);
  }
  if (!allowEmpty && targets.length === 0) {
    throw new ApiError(400, "至少选择一名学生");
  }
  return targets;
}

export function validateAnswers(
  questions: StoredQuestion[],
  value: unknown,
): AnswerInput[] {
  if (!Array.isArray(value)) {
    throw new ApiError(400, "简答题答案无效");
  }

  const validIds = new Set(questions.map((question) => question.id));
  const answers = new Map<number, string>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ApiError(400, "简答题答案无效");
    }
    const candidate = item as Record<string, unknown>;
    const questionId = Number(candidate.questionId);
    if (!Number.isInteger(questionId)
      || !validIds.has(questionId)
      || answers.has(questionId)
      || typeof candidate.answer !== "string") {
      throw new ApiError(400, "简答题答案无效");
    }
    answers.set(questionId, candidate.answer.trim());
  }

  return questions.map((question, index) => {
    const answer = answers.get(question.id) ?? "";
    if (question.required && !answer) {
      throw new ApiError(400, `请回答必答题：${question.prompt}`);
    }
    if (answerLength(answer) > question.maxChars) {
      throw new ApiError(400, `第 ${index + 1} 题答案不能超过 ${question.maxChars} 个字符`);
    }
    return { questionId: question.id, answer };
  });
}

export function beijingMonthBounds(month: string): { start: number; end: number } {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!match) {
    throw new ApiError(400, "月份格式无效");
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const beijingOffsetMs = 8 * 60 * 60 * 1000;
  return {
    start: Date.UTC(year, monthIndex, 1) - beijingOffsetMs,
    end: Date.UTC(year, monthIndex + 1, 1) - beijingOffsetMs,
  };
}

export function monthlyConfirmText(month: string): string {
  beijingMonthBounds(month);
  return `删除 ${month}`;
}
