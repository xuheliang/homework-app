import { describe, expect, it } from "vitest";
import {
  answerLength,
  beijingMonthBounds,
  MAX_ANSWER_CHARS,
  MAX_IMAGES,
  MAX_QUESTIONS,
  MAX_STUDENTS,
  monthlyConfirmText,
  parseClassName,
  parseQuestions,
  parseTargetSelection,
  validateAnswers,
} from "../src/classroom-domain";

describe("classroom domain validation", () => {
  it("exposes the classroom capacity limits", () => {
    expect({ MAX_STUDENTS, MAX_QUESTIONS, MAX_IMAGES, MAX_ANSWER_CHARS }).toEqual({
      MAX_STUDENTS: 500,
      MAX_QUESTIONS: 20,
      MAX_IMAGES: 100,
      MAX_ANSWER_CHARS: 2000,
    });
  });

  it("normalizes valid class names and rejects invalid ones", () => {
    expect(parseClassName("  一年级 1 班  ")).toBe("一年级 1 班");
    expect(() => parseClassName(" ")).toThrow("班级名称应为 1 至 50 个字符");
    expect(() => parseClassName("一".repeat(51))).toThrow("班级名称应为 1 至 50 个字符");
  });

  it("normalizes ordered question definitions", () => {
    expect(parseQuestions([
      { prompt: "  使用了什么方法？ ", required: true, maxChars: 80 },
      { prompt: "哪里不理解？", required: false, maxChars: 200 },
    ])).toEqual([
      { prompt: "使用了什么方法？", required: true, maxChars: 80 },
      { prompt: "哪里不理解？", required: false, maxChars: 200 },
    ]);
    expect(parseQuestions(undefined)).toEqual([]);
  });

  it("rejects malformed or excessive question definitions", () => {
    expect(() => parseQuestions(Array.from({ length: 21 }, (_, index) => ({
      prompt: `题目 ${index + 1}`,
      required: true,
      maxChars: 80,
    })))).toThrow("简答题不能超过 20 道");
    expect(() => parseQuestions([{ prompt: "题目", required: "yes", maxChars: 80 }]))
      .toThrow("简答题设置无效");
    expect(() => parseQuestions([{ prompt: "题目", required: true, maxChars: 0 }]))
      .toThrow("答案字数上限应为 1 至 2000");
  });

  it("deduplicates positive target IDs and optionally permits an empty selection", () => {
    expect(parseTargetSelection([1, "2", 1])).toEqual([1, 2]);
    expect(parseTargetSelection([], true)).toEqual([]);
    expect(() => parseTargetSelection([])).toThrow("至少选择一名学生");
    expect(() => parseTargetSelection([0])).toThrow("学生编号无效");
  });

  it("counts Unicode code points and validates required and optional answers", () => {
    const questions = [
      { id: 10, prompt: "方法？", required: true, maxChars: 3 },
      { id: 11, prompt: "补充？", required: false, maxChars: 5 },
    ];
    expect(answerLength("数学😀")).toBe(3);
    expect(validateAnswers(questions, [
      { questionId: 10, answer: " 数学😀 " },
      { questionId: 11, answer: "   " },
    ])).toEqual([
      { questionId: 10, answer: "数学😀" },
      { questionId: 11, answer: "" },
    ]);
    expect(() => validateAnswers(questions, [])).toThrow("请回答必答题：方法？");
    expect(() => validateAnswers(questions, [{ questionId: 10, answer: "超过三个字" }]))
      .toThrow("第 1 题答案不能超过 3 个字符");
    expect(() => validateAnswers(questions, [
      { questionId: 10, answer: "方法" },
      { questionId: 99, answer: "未知" },
    ])).toThrow("简答题答案无效");
  });

  it("calculates exact Beijing natural-month boundaries", () => {
    expect(beijingMonthBounds("2026-08")).toEqual({
      start: Date.parse("2026-07-31T16:00:00.000Z"),
      end: Date.parse("2026-08-31T16:00:00.000Z"),
    });
    expect(beijingMonthBounds("2024-02")).toEqual({
      start: Date.parse("2024-01-31T16:00:00.000Z"),
      end: Date.parse("2024-02-29T16:00:00.000Z"),
    });
    expect(monthlyConfirmText("2026-08")).toBe("删除 2026-08");
    expect(() => beijingMonthBounds("2026-13")).toThrow("月份格式无效");
  });
});
