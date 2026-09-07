import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  return exports.default.fetch(new Request(`${baseUrl}${path}`, init));
}

function browserApi(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") headers.set("origin", baseUrl);
  return api(path, { ...init, headers });
}

function jsonBody(value: unknown) {
  return {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

function cookie(response: Response): string {
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

async function setup() {
  const adminLogin = await browserApi("/api/login", {
    method: "POST",
    ...jsonBody({ name: "zouzou", password: "test-admin-secret" }),
  });
  const adminCookie = cookie(adminLogin);
  const added = await browserApi("/api/admin/students", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ names: ["zhangsan", "lisi"] }),
  });
  const students = (await added.json<{
    students: Array<{ id: number; loginName: string }>;
  }>()).students;
  const student = students.find((entry) => entry.loginName === "zhangsan")!;
  const assignmentResponse = await browserApi("/api/admin/assignments", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({
      content: "完成练习并说明方法",
      dueAt: new Date(Date.now() + 3_600_000).toISOString(),
      studentIds: [student.id],
      questions: [{ prompt: "写出方法", required: true, maxChars: 80 }],
    }),
  });
  const assignment = (await assignmentResponse.json<{
    assignment: { id: number; questions: Array<{ id: number }> };
  }>()).assignment;
  const login = await api("/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
    body: JSON.stringify({ name: "zhangsan", password: "1234" }),
  });
  const { sessionToken } = await login.json<{ sessionToken: string }>();
  return {
    adminCookie,
    assignment,
    authorization: `Bearer ${sessionToken}`,
  };
}

function uploadForm(uploadKey: string, position = 0): FormData {
  const form = new FormData();
  form.set("image", new File(["original"], "work.png", { type: "image/png" }));
  form.set("thumbnail", new File(["thumb"], "work.jpg", { type: "image/jpeg" }));
  form.set("uploadKey", uploadKey);
  form.set("position", String(position));
  return form;
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM image_deletion_queue"),
    env.DB.prepare("DELETE FROM submission_draft_images"),
    env.DB.prepare("DELETE FROM submission_drafts"),
    env.DB.prepare("DELETE FROM submissions"),
    env.DB.prepare("DELETE FROM assignment_targets"),
    env.DB.prepare("DELETE FROM assignments"),
    env.DB.prepare("DELETE FROM students"),
  ]);
  const objects = await env.SUBMISSIONS.list();
  await Promise.all(objects.keys.map((object) => env.SUBMISSIONS.delete(object.name)));
});

describe("mini program submission draft API", () => {
  it("creates, resumes, and reads an owner-scoped draft without exposing storage keys", async () => {
    const { assignment, authorization } = await setup();
    const first = await api("/api/submission-drafts", {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const firstBody = await first.json<{ draft: { id: string; assignmentId: number; images: unknown[] } }>();
    const resumed = await api("/api/submission-drafts", {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const read = await api(`/api/submission-drafts/${firstBody.draft.id}`, {
      headers: { authorization },
    });

    expect(first.status).toBe(201);
    expect(firstBody.draft).toMatchObject({ assignmentId: assignment.id, images: [] });
    expect((await resumed.json<{ draft: { id: string } }>()).draft.id).toBe(firstBody.draft.id);
    expect(await read.json()).toEqual({ draft: firstBody.draft });
    expect(JSON.stringify(firstBody)).not.toContain("objectKey");
  });

  it("uploads one original and thumbnail idempotently", async () => {
    const { assignment, authorization } = await setup();
    const created = await api("/api/submission-drafts", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const { draft } = await created.json<{ draft: { id: string } }>();
    const uploadKey = `upload_${"a".repeat(24)}`;
    const first = await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(uploadKey),
    });
    const repeated = await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(uploadKey),
    });

    expect(first.status).toBe(201);
    expect(await repeated.json()).toEqual(await first.clone().json());
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(2);
    expect(JSON.stringify(await first.json())).not.toContain("drafts/");
  });

  it("validates answers and completes exactly once for completion retries", async () => {
    const { assignment, authorization } = await setup();
    const created = await api("/api/submission-drafts", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const { draft } = await created.json<{ draft: { id: string } }>();
    await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(`upload_${"b".repeat(24)}`),
    });
    const completionKey = `complete_${"c".repeat(24)}`;
    const missing = await api(`/api/submission-drafts/${draft.id}/complete`, {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ completionKey, answers: [] }),
    });
    const body = {
      completionKey,
      answers: [{ questionId: assignment.questions[0].id, answer: "先观察再计算" }],
    };
    const first = await api(`/api/submission-drafts/${draft.id}/complete`, {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const repeated = await api(`/api/submission-drafts/${draft.id}/complete`, {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });

    expect(missing.status).toBe(400);
    expect(first.status).toBe(201);
    expect(await repeated.json()).toEqual(await first.clone().json());
    expect((await first.json<{ submission: { version: number } }>()).submission.version).toBe(1);
  });

  it("removes and abandons draft images and their stored objects", async () => {
    const { assignment, authorization } = await setup();
    const created = await api("/api/submission-drafts", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const { draft } = await created.json<{ draft: { id: string } }>();
    const upload = await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(`upload_${"d".repeat(24)}`),
    });
    const image = (await upload.json<{ image: { id: number } }>()).image;
    const removed = await api(`/api/submission-drafts/${draft.id}/images/${image.id}`, {
      method: "DELETE", headers: { authorization },
    });
    await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(`upload_${"e".repeat(24)}`),
    });
    const abandoned = await api(`/api/submission-drafts/${draft.id}`, {
      method: "DELETE", headers: { authorization },
    });

    expect(removed.status).toBe(204);
    expect(abandoned.status).toBe(204);
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
  });

  it("rejects withdrawn assignments and expired drafts", async () => {
    const { assignment, authorization, adminCookie } = await setup();
    const created = await api("/api/submission-drafts", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });
    const { draft } = await created.json<{ draft: { id: string } }>();
    await env.DB.prepare("UPDATE submission_drafts SET expires_at = ? WHERE id = ?")
      .bind(Date.now() - 1, draft.id).run();
    const expired = await api(`/api/submission-drafts/${draft.id}/images`, {
      method: "POST", headers: { authorization }, body: uploadForm(`upload_${"f".repeat(24)}`),
    });
    await browserApi(`/api/admin/assignments/${assignment.id}/state`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "withdraw" }),
    });
    const withdrawn = await api("/api/submission-drafts", {
      method: "POST", headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ assignmentId: assignment.id }),
    });

    expect(expired.status).toBe(409);
    expect(withdrawn.status).toBe(409);
  });
});
