import { describe, expect, it } from "vitest";
import {
  DRAFT_LIFETIME_MS,
  draftExpiresAt,
  parseDraftId,
  parseIdempotencyKey,
  validateDraftImagePositions,
} from "../src/submission-drafts";

describe("submission draft rules", () => {
  it("expires drafts after exactly twenty-four hours", () => {
    expect(DRAFT_LIFETIME_MS).toBe(86_400_000);
    expect(draftExpiresAt(1_000)).toBe(86_401_000);
  });

  it("accepts opaque URL-safe draft and idempotency identifiers", () => {
    const value = "NkbYx8JQW0QqfL9tWw2bHg";
    expect(parseDraftId(value)).toBe(value);
    expect(parseIdempotencyKey(value, "上传标识")).toBe(value);
  });

  it.each(["short", "../bad-bad-bad-bad-bad", "contains spaces xxxxx", 42, null])(
    "rejects invalid draft identifier %j",
    (value) => {
      expect(() => parseDraftId(value)).toThrow("草稿编号无效");
    },
  );

  it("rejects invalid idempotency keys with the caller label", () => {
    expect(() => parseIdempotencyKey("bad", "提交标识")).toThrow("提交标识无效");
  });

  it("sorts unique image positions within the twelve-image limit", () => {
    expect(validateDraftImagePositions([11, 0, 1])).toEqual([0, 1, 11]);
  });

  it.each([[0, 0], [-1], [12], [1.5], []])("rejects image positions %j", (positions) => {
    expect(() => validateDraftImagePositions(positions)).toThrow("草稿图片无效");
  });
});
