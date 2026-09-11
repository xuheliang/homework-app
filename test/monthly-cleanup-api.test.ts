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

async function createAssignment(cookie: string, studentId: number, dueAt: string) {
  const response = await api("/api/admin/assignments", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ content: `作业 ${dueAt}`, dueAt, studentIds: [studentId] }),
  });
  return (await response.json<{ assignment: { id: number } }>()).assignment;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM image_deletion_queue"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
  const objects = await env.SUBMISSIONS.list();
  await Promise.all(objects.keys.map((object) => env.SUBMISSIONS.delete(object.name)));
});

async function fixture() {
  const adminCookie = await login("zouzou", "test-admin-secret");
  const added = await api("/api/admin/students", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ names: ["zhangsan"] }),
  });
  const student = (await added.json<{ students: Array<{ id: number }> }>()).students[0];
  await createAssignment(adminCookie, student.id, "2026-07-31T15:59:59.999Z");
  const inside = await createAssignment(adminCookie, student.id, "2026-07-31T16:00:00.000Z");
  const archived = await createAssignment(adminCookie, student.id, "2026-08-31T15:59:59.999Z");
  await createAssignment(adminCookie, student.id, "2026-08-31T16:00:00.000Z");
  const studentCookie = await login("zhangsan", "1234");
  const form = new FormData();
  for (const value of ["one", "two"]) {
    form.append("images", new File([value], `${value}.png`, { type: "image/png" }));
    form.append("thumbnails", new File(["thumbnail"], `${value}.jpg`, { type: "image/jpeg" }));
  }
  expect((await api(`/api/assignments/${inside.id}/submission`, {
    method: "POST", headers: { cookie: studentCookie }, body: form,
  })).status).toBe(201);
  for (const action of ["archive"] as const) {
    expect((await api(`/api/admin/assignments/${archived.id}/state`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ action }),
    })).status).toBe(200);
  }
  return { adminCookie, inside, archived, student };
}

describe("manual Beijing-month cleanup", () => {
  it("previews all statuses, deletes the exact preview, and safely repeats at zero", async () => {
    const { adminCookie, inside, archived } = await fixture();
    const response = await api("/api/admin/cleanup/monthly-preview?month=2026-08", {
      headers: { cookie: adminCookie },
    });
    const expected = await response.json<{
      month: string; assignments: number; targets: number; submissions: number;
      originals: number; thumbnails: number; attachments: number; bytes: number;
    }>();

    expect(response.status).toBe(200);
    expect(expected).toEqual({
      month: "2026-08",
      assignments: 2,
      targets: 2,
      submissions: 1,
      originals: 2,
      thumbnails: 2,
      attachments: 0,
      bytes: 24,
    });
    const removed = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-08", confirm: "删除 2026-08", expected }),
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ deleted: expected });
    expect(await env.DB.prepare("SELECT id FROM assignments WHERE id IN (?, ?)")
      .bind(inside.id, archived.id).all()).toMatchObject({ results: [] });
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);

    const emptyPreview = await api("/api/admin/cleanup/monthly-preview?month=2026-08", {
      headers: { cookie: adminCookie },
    });
    const empty = await emptyPreview.json();
    const repeated = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-08", confirm: "删除 2026-08", expected: empty }),
    });
    expect(repeated.status).toBe(200);
  });

  it("rejects invalid input, non-admins, and a preview that changed", async () => {
    const { adminCookie, student } = await fixture();
    const studentCookie = await login("zhangsan", "1234");
    expect((await api("/api/admin/cleanup/monthly-preview?month=bad", {
      headers: { cookie: adminCookie },
    })).status).toBe(400);
    expect((await api("/api/admin/cleanup/monthly-preview?month=2026-08", {
      headers: { cookie: studentCookie },
    })).status).toBe(403);

    const previewResponse = await api("/api/admin/cleanup/monthly-preview?month=2026-08", {
      headers: { cookie: adminCookie },
    });
    const expected = await previewResponse.json();
    await createAssignment(adminCookie, student.id, "2026-08-15T00:00:00.000Z");
    const wrongPhrase = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-08", confirm: "删除", expected }),
    });
    expect(wrongPhrase.status).toBe(400);
    const stale = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ month: "2026-08", confirm: "删除 2026-08", expected }),
    });
    expect(stale.status).toBe(409);
    expect(await env.DB.prepare(
      "SELECT count(*) AS count FROM assignments WHERE due_at >= ? AND due_at < ?",
    ).bind(Date.parse("2026-07-31T16:00:00Z"), Date.parse("2026-08-31T16:00:00Z"))
      .first("count")).toBe(3);
  });
});
