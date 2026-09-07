import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/index";
import type { HomeworkEnvironment, HomeworkImageStore } from "../src/platform";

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
    body: JSON.stringify({ names: ["zhangsan", "lisi"] }),
  });
  const students = (await added.json<{ students: Array<{ id: number; loginName: string }> }>()).students;
  const created = await api("/api/admin/assignments", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({
      content: "图片作业",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [students.find((student) => student.loginName === "zhangsan")!.id],
    }),
  });
  const assignmentId = (await created.json<{ assignment: { id: number } }>()).assignment.id;
  const ownerCookie = await login("zhangsan", "1234");
  const otherCookie = await login("lisi", "1234");
  const form = new FormData();
  form.append("images", new File(["original"], "work.png", { type: "image/png" }));
  form.append("thumbnails", new File(["thumbnail"], "work.jpg", { type: "image/jpeg" }));
  const submitted = await api(`/api/assignments/${assignmentId}/submission`, {
    method: "POST", headers: { cookie: ownerCookie }, body: form,
  });
  const submission = (await submitted.json<{
    submission: { id: number; images: Array<Record<string, unknown>> };
  }>()).submission;
  return { adminCookie, ownerCookie, otherCookie, assignmentId, submission };
}

describe("on-demand private image links", () => {
  it("keeps assignment lists URL-free and returns protected fallback links on demand", async () => {
    const { ownerCookie, otherCookie, assignmentId, submission } = await fixture();
    expect(submission.images[0]).toEqual({
      id: expect.any(Number), position: 0, thumbnailAvailable: true,
    });
    const assignments = await api("/api/assignments", { headers: { cookie: ownerCookie } });
    const listed = (await assignments.json<{
      assignments: Array<{ id: number; submission: { images: Array<Record<string, unknown>> } }>;
    }>()).assignments.find((assignment) => assignment.id === assignmentId)!;
    expect(listed.submission.images[0]).not.toHaveProperty("url");

    const thumbnails = await api(
      `/api/submissions/${submission.id}/image-links?kind=thumbnail`,
      { headers: { cookie: ownerCookie } },
    );
    expect(await thumbnails.json()).toEqual({ images: [{
      imageId: expect.any(Number),
      position: 0,
      url: expect.stringMatching(/^\/api\/submission-images\/\d+\/thumbnail$/),
    }] });
    const originals = await api(
      `/api/submissions/${submission.id}/image-links?kind=original`,
      { headers: { cookie: ownerCookie } },
    );
    expect(await originals.json()).toEqual({ images: [{
      imageId: expect.any(Number),
      position: 0,
      url: expect.stringMatching(/^\/api\/submission-images\/\d+$/),
    }] });
    expect((await api(
      `/api/submissions/${submission.id}/image-links?kind=thumbnail`,
      { headers: { cookie: otherCookie } },
    )).status).toBe(403);
  });

  it("uses 600-second HTTPS signed URLs when the store supports them", async () => {
    const { ownerCookie, submission } = await fixture();
    const signedUrls = vi.fn(async (keys: string[], expires: number) => new Map(
      keys.map((key) => [key, `https://signed.example/${encodeURIComponent(key)}?expires=${expires}`]),
    ));
    const store: HomeworkImageStore = {
      put: vi.fn(), get: vi.fn(), delete: vi.fn(), signedUrls,
    };
    const response = await handleRequest(new Request(
      `${baseUrl}/api/submissions/${submission.id}/image-links?kind=thumbnail`,
      { headers: { cookie: ownerCookie } },
    ), { ...(env as unknown as HomeworkEnvironment), SUBMISSIONS: store });
    const body = await response.json<{ images: Array<{ url: string }> }>();

    expect(response.status).toBe(200);
    expect(signedUrls).toHaveBeenCalledWith([expect.stringContaining(".thumb.jpg")], 600);
    expect(body.images[0].url).toMatch(/^https:\/\/signed\.example\//);
  });

  it("falls back to protected image routes when signed URL generation fails", async () => {
    const { ownerCookie, submission } = await fixture();
    const store: HomeworkImageStore = {
      put: vi.fn(),
      get: vi.fn(),
      delete: vi.fn(),
      signedUrls: vi.fn(async () => {
        throw new Error("signed URL service unavailable");
      }),
    };
    const response = await handleRequest(new Request(
      `${baseUrl}/api/submissions/${submission.id}/image-links?kind=thumbnail`,
      { headers: { cookie: ownerCookie } },
    ), { ...(env as unknown as HomeworkEnvironment), SUBMISSIONS: store });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ images: [{
      imageId: submission.images[0].id,
      position: 0,
      url: `/api/submission-images/${submission.images[0].id}/thumbnail`,
    }] });
  });
});
