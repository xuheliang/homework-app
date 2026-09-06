import { describe, expect, it } from "vitest";
import { deriveReminders, type ReminderDerivationInput } from "../src/reminders";

const now = Date.parse("2026-09-06T04:00:00.000Z");

function input(overrides: Partial<ReminderDerivationInput> = {}): ReminderDerivationInput {
  return {
    now,
    assignments: [],
    reads: [],
    ...overrides,
  };
}

describe("reminder derivation", () => {
  it("derives all four kinds and sorts by priority then newest occurrence", () => {
    const reminders = deriveReminders(input({
      assignments: [
        {
          assignmentId: 1,
          createdAt: now - 2_000,
          dueAt: now + 60 * 60_000,
          submissionVersion: null,
          feedbackUpdatedAt: null,
          feedbackReviewedVersion: null,
        },
        {
          assignmentId: 2,
          createdAt: now - 4_000,
          dueAt: now - 60_000,
          submissionVersion: null,
          feedbackUpdatedAt: null,
          feedbackReviewedVersion: null,
        },
        {
          assignmentId: 3,
          createdAt: now - 6_000,
          dueAt: now + 4 * 86_400_000,
          submissionVersion: 2,
          feedbackUpdatedAt: now - 1_000,
          feedbackReviewedVersion: 1,
        },
      ],
    }));

    expect(reminders.map((reminder) => reminder.kind)).toEqual([
      "feedback_updated",
      "due_soon",
      "overdue",
      "new_assignment",
      "new_assignment",
      "new_assignment",
    ]);
    expect(reminders[0]).toMatchObject({
      assignmentId: 3,
      sourceVersion: `1:${now - 1_000}`,
      unread: true,
    });
  });

  it("suppresses due reminders after submission and honors only matching read receipts", () => {
    const assignment = {
      assignmentId: 8,
      createdAt: now - 2_000,
      dueAt: now + 1_000,
      submissionVersion: 1,
      feedbackUpdatedAt: now - 500,
      feedbackReviewedVersion: 1,
    };
    const unread = deriveReminders(input({
      assignments: [assignment],
      reads: [
        { assignmentId: 8, kind: "feedback_updated", sourceVersion: "old" },
        { assignmentId: 8, kind: "new_assignment", sourceVersion: String(assignment.createdAt) },
      ],
    }));

    expect(unread.map((reminder) => reminder.kind)).toEqual(["feedback_updated", "new_assignment"]);
    expect(unread.find((reminder) => reminder.kind === "feedback_updated")?.unread).toBe(true);
    expect(unread.find((reminder) => reminder.kind === "new_assignment")?.unread).toBe(false);
  });
});
