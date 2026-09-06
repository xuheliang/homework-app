import { describe, expect, it } from "vitest";
import {
  buildAssignmentTargets,
  cleanupConfirmationState,
  findStudentMatch,
  importPreviewPresentation,
  questionDraftStatus,
} from "../public/classroom-ui.js";

describe("classroom UI helpers", () => {
  it("builds stable class targets with manual includes and excludes", () => {
    expect(buildAssignmentTargets({
      classStudentIds: [1, 2, 2], included: [3, 1], excluded: [2],
    })).toEqual([1, 3]);
  });

  it("validates a teacher's question draft", () => {
    expect(questionDraftStatus([
      { prompt: "方法？", required: true, maxChars: 80 },
    ])).toEqual({ valid: true });
    expect(questionDraftStatus(Array.from({ length: 21 }, (_, index) => ({
      prompt: `题目 ${index + 1}`, required: false, maxChars: 80,
    })))).toMatchObject({ valid: false, message: "简答题不能超过 20 道" });
    expect(questionDraftStatus([{ prompt: " ", required: true, maxChars: 80 }]))
      .toMatchObject({ valid: false });
  });

  it("presents imports, search matches, and exact cleanup confirmation", () => {
    expect(importPreviewPresentation({ totalRows: 8, validRows: 6, skippedRows: 1, errorRows: 1 }))
      .toEqual({ summary: "8 行：可导入 6，跳过 1，错误 1", canCommit: true });
    expect(findStudentMatch([
      { id: 1, loginName: "zhangsan", displayName: "张三" },
      { id: 2, loginName: "lisi", displayName: "李四" },
    ], "LI SI")).toBeNull();
    expect(findStudentMatch([
      { id: 2, loginName: "lisi", displayName: "李四" },
    ], " liSI ")).toMatchObject({ id: 2 });
    expect(cleanupConfirmationState({ month: "2026-08", assignments: 2 }, "删除 2026-08"))
      .toEqual({ requiredText: "删除 2026-08", canDelete: true });
  });
});
