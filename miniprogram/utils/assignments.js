function beijingDate(value) {
  return new Date(Number(value) + 8 * 60 * 60 * 1000);
}

function two(value) {
  return String(value).padStart(2, "0");
}

function formatBeijingTime(value) {
  const date = beijingDate(value);
  return `${two(date.getUTCMonth() + 1)}月${two(date.getUTCDate())}日 ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`;
}

function assignmentKind(assignment, now = Date.now()) {
  if (assignment.submission) return "submitted";
  return assignment.dueAt < now ? "overdue" : "pending";
}

function groupAssignments(assignments, now = Date.now()) {
  const groups = { pending: [], submitted: [], overdue: [] };
  for (const assignment of assignments || []) {
    groups[assignmentKind(assignment, now)].push({
      ...assignment,
      dueText: formatBeijingTime(assignment.dueAt),
      feedbackStale: Boolean(
        assignment.submission
        && assignment.submission.feedback
        && assignment.submission.feedback.isStale,
      ),
    });
  }
  groups.pending.sort((a, b) => a.dueAt - b.dueAt || a.id - b.id);
  groups.overdue.sort((a, b) => b.dueAt - a.dueAt || b.id - a.id);
  groups.submitted.sort((a, b) => b.submission.submittedAt - a.submission.submittedAt || b.id - a.id);
  return groups;
}

module.exports = { formatBeijingTime, assignmentKind, groupAssignments };
