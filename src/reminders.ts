export type ReminderKind = "new_assignment" | "due_soon" | "overdue" | "feedback_updated";

export interface ReminderSource {
  assignmentId: number;
  createdAt: number;
  dueAt: number;
  submissionVersion: number | null;
  feedbackUpdatedAt: number | null;
  feedbackReviewedVersion: number | null;
}

export interface ReminderRead {
  assignmentId: number;
  kind: ReminderKind;
  sourceVersion: string;
}

export interface ReminderDerivationInput {
  now: number;
  assignments: ReminderSource[];
  reads: ReminderRead[];
}

export interface ReminderView {
  assignmentId: number;
  kind: ReminderKind;
  sourceVersion: string;
  unread: boolean;
  occurredAt: number;
}

const priorities: Record<ReminderKind, number> = {
  feedback_updated: 0,
  due_soon: 1,
  overdue: 2,
  new_assignment: 3,
};

export function deriveReminders(input: ReminderDerivationInput): ReminderView[] {
  const readKeys = new Set(input.reads.map((read) =>
    `${read.assignmentId}:${read.kind}:${read.sourceVersion}`));
  const reminders: ReminderView[] = [];
  const add = (
    assignmentId: number,
    kind: ReminderKind,
    sourceVersion: string,
    occurredAt: number,
  ) => {
    reminders.push({
      assignmentId,
      kind,
      sourceVersion,
      occurredAt,
      unread: !readKeys.has(`${assignmentId}:${kind}:${sourceVersion}`),
    });
  };

  for (const assignment of input.assignments) {
    if (
      assignment.submissionVersion !== null
      && assignment.feedbackUpdatedAt !== null
      && assignment.feedbackReviewedVersion !== null
    ) {
      add(
        assignment.assignmentId,
        "feedback_updated",
        `${assignment.feedbackReviewedVersion}:${assignment.feedbackUpdatedAt}`,
        assignment.feedbackUpdatedAt,
      );
    }
    if (assignment.submissionVersion === null) {
      if (assignment.dueAt <= input.now) {
        add(assignment.assignmentId, "overdue", String(assignment.dueAt), assignment.dueAt);
      } else if (assignment.dueAt <= input.now + 24 * 60 * 60_000) {
        add(
          assignment.assignmentId,
          "due_soon",
          String(assignment.dueAt),
          assignment.dueAt - 24 * 60 * 60_000,
        );
      }
    }
    add(
      assignment.assignmentId,
      "new_assignment",
      String(assignment.createdAt),
      assignment.createdAt,
    );
  }

  return reminders.sort((left, right) =>
    priorities[left.kind] - priorities[right.kind]
    || right.occurredAt - left.occurredAt
    || right.assignmentId - left.assignmentId);
}
