import { describe, expect, it } from "vitest";
import {
  buildAnswerPayload,
  feedbackLabel,
  galleryLinkRequest,
  reminderReadRequest,
  sortReminders,
} from "../public/submission-ui.js";

describe("submission UI helpers", () => {
  it("builds validated Unicode-aware answers in question order", () => {
    const questions = [
      { id: 2, prompt: "必答", required: true, maxChars: 3 },
      { id: 3, prompt: "选答", required: false, maxChars: 5 },
    ];
    expect(buildAnswerPayload(questions, { 2: "数学😀", 3: " " })).toEqual([
      { questionId: 2, answer: "数学😀" },
      { questionId: 3, answer: "" },
    ]);
    expect(() => buildAnswerPayload(questions, { 2: "" })).toThrow("请回答必答题");
  });

  it("labels stale feedback and builds exact reminder/link requests", () => {
    expect(feedbackLabel({ reviewedVersion: 1 }, { version: 2 })).toBe("针对上一次提交");
    expect(feedbackLabel({ reviewedVersion: 2 }, { version: 2 })).toBe("老师已批注");
    expect(reminderReadRequest({ assignmentId: 4, kind: "due_soon", sourceVersion: "v2" }))
      .toEqual({ assignmentId: 4, kind: "due_soon", sourceVersion: "v2" });
    expect(galleryLinkRequest(7, "thumbnail")).toBe("/api/submissions/7/image-links?kind=thumbnail");
  });

  it("sorts unread and urgent reminders first without mutating input", () => {
    const input = [
      { kind: "new_assignment", unread: false, assignmentId: 1 },
      { kind: "overdue", unread: true, assignmentId: 2 },
      { kind: "due_soon", unread: true, assignmentId: 3 },
    ];
    expect(sortReminders(input).map((item) => item.assignmentId)).toEqual([2, 3, 1]);
    expect(input.map((item) => item.assignmentId)).toEqual([1, 2, 3]);
  });
});
