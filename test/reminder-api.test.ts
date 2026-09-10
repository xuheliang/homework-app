import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") headers.set("origin", baseUrl);
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

async function login(name: string, password: string): Promise<string> {
  const response = await api("/api/login", { method: "POST", ...jsonBody({ name, password }) });
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM student_reminder_reads"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
  const objects = await env.SUBMISSIONS.list();
  await Promise.all(objects.keys.map((object) => env.SUBMISSIONS.delete(object.name)));
});

describe("student reminder inbox", () => {
  it("derives reminders, saves exact read versions, and rejects stale receipts", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const added = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["zhangsan"] }),
    });
    const student = (await added.json<{ students: Array<{ id: number }> }>()).students[0];
    const created = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "即将截止",
        dueAt: new Date(Date.now() + 60 * 60_000).toISOString(),
        studentIds: [student.id],
      }),
    });
    const assignmentId = (await created.json<{ assignment: { id: number } }>()).assignment.id;
    const studentCookie = await login("zhangsan", "1234");

    expect((await api("/api/reminders", { headers: { cookie: adminCookie } })).status).toBe(403);
    const response = await api("/api/reminders", { headers: { cookie: studentCookie } });
    expect(response.status).toBe(200);
    const inbox = await response.json<{
      unreadCount: number;
      reminders: Array<{ assignmentId: number; kind: string; sourceVersion: string; unread: boolean }>;
    }>();
    expect(inbox.unreadCount).toBe(2);
    expect(inbox.reminders.map((reminder) => reminder.kind)).toEqual(["due_soon", "new_assignment"]);
    const dueSoon = inbox.reminders[0];

    const stale = await api("/api/reminders/read", {
      method: "POST",
      headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId, kind: "due_soon", sourceVersion: "stale" }),
    });
    expect(stale.status).toBe(409);
    const marked = await api("/api/reminders/read", {
      method: "POST",
      headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify(dueSoon),
    });
    expect(marked.status).toBe(200);
    expect(await marked.json()).toMatchObject({ unreadCount: 1 });
    expect(await env.DB.prepare(
      "SELECT source_version FROM student_reminder_reads WHERE student_id = ? AND assignment_id = ? AND kind = 'due_soon'",
    ).bind(student.id, assignmentId).first("source_version")).toBe(dueSoon.sourceVersion);

    const form = new FormData();
    form.set("images", new File(["image"], "work.png", { type: "image/png" }));
    form.set("thumbnails", new File(["thumbnail"], "work.jpg", { type: "image/jpeg" }));
    const submitted = await api(`/api/assignments/${assignmentId}/submission`, {
      method: "POST", headers: { cookie: studentCookie }, body: form,
    });
    const submissionId = (await submitted.json<{ submission: { id: number } }>()).submission.id;
    const afterSubmission = await api("/api/reminders", { headers: { cookie: studentCookie } });
    expect((await afterSubmission.json<{
      reminders: Array<{ kind: string }>;
    }>()).reminders.map((reminder) => reminder.kind)).toEqual(["new_assignment"]);

    await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "完成得很好",
        imageComment: "拍照角度不错",
        questionComments: [],
      }),
    });
    const afterFeedback = await api("/api/reminders", { headers: { cookie: studentCookie } });
    const feedbackInbox = await afterFeedback.json<{
      unreadCount: number;
      reminders: Array<{ kind: string; unread: boolean }>;
    }>();
    expect(feedbackInbox.reminders.map((reminder) => reminder.kind)).toEqual([
      "feedback_updated", "new_assignment",
    ]);
    expect(feedbackInbox.unreadCount).toBe(2);

    await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "",
        imageComment: "只有照片批注",
        questionComments: [],
      }),
    });
    const photoOnly = await api("/api/reminders", { headers: { cookie: studentCookie } });
    const photoOnlyInbox = await photoOnly.json<{
      unreadCount: number;
      reminders: Array<{ kind: string; unread: boolean; sourceVersion: string }>;
    }>();
    expect(photoOnlyInbox.reminders.map((reminder) => reminder.kind)).toEqual([
      "feedback_updated", "new_assignment",
    ]);
    expect(photoOnlyInbox.reminders[0].unread).toBe(true);
  });
});
