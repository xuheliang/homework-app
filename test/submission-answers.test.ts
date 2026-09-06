import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";

const baseUrl = "https://example.com";

function api(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") headers.set("origin", baseUrl);
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function body(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

async function login(name: string, password: string): Promise<string> {
  const response = await api("/api/login", { method: "POST", ...body({ name, password }) });
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

function submissionForm(answers: unknown, imageCount = 1): FormData {
  const form = new FormData();
  for (let index = 0; index < imageCount; index += 1) {
    form.append("images", new File([`image-${index}`], `${index}.png`, { type: "image/png" }));
    form.append("thumbnails", new File([`thumb-${index}`], `${index}.jpg`, { type: "image/jpeg" }));
  }
  if (answers !== undefined) form.set("answers", JSON.stringify(answers));
  return form;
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

describe("submission answers", () => {
  it("validates answers and replaces images and answers in one submission version", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const added = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["zhangsan"] }),
    });
    const student = (await added.json<{
      students: Array<{ id: number; loginName: string }>;
    }>()).students[0];
    const created = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "图文作业",
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        studentIds: [student.id],
        questions: [
          { prompt: "方法？", required: true, maxChars: 3 },
          { prompt: "补充？", required: false, maxChars: 10 },
        ],
      }),
    });
    const assignment = (await created.json<{
      assignment: { id: number; questions: Array<{ id: number }> };
    }>()).assignment;
    const [required, optional] = assignment.questions;
    const studentCookie = await login("zhangsan", "1234");

    const missing = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie }, body: submissionForm([]),
    });
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: "请回答必答题：方法？" });
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);

    const tooLong = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: submissionForm([{ questionId: required.id, answer: "数学😀多" }]),
    });
    expect(tooLong.status).toBe(400);
    const unknown = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: submissionForm([
        { questionId: required.id, answer: "数学😀" },
        { questionId: 999999, answer: "未知" },
      ]),
    });
    expect(unknown.status).toBe(400);

    const first = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: submissionForm([
        { questionId: required.id, answer: "数学😀" },
        { questionId: optional.id, answer: "" },
      ]),
    });
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      submission: {
        version: 1,
        answers: [
          { questionId: required.id, answer: "数学😀" },
          { questionId: optional.id, answer: "" },
        ],
      },
    });

    const second = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: submissionForm([
        { questionId: required.id, answer: "新法" },
        { questionId: optional.id, answer: "已掌握" },
      ], 2),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      submission: { version: 2, answers: [
        { questionId: required.id, answer: "新法" },
        { questionId: optional.id, answer: "已掌握" },
      ] },
    });
    const stored = await env.DB.prepare(
      `SELECT a.question_id, a.answer
         FROM submission_answers a
         JOIN submissions s ON s.id = a.submission_id
        WHERE s.assignment_id = ? ORDER BY a.question_id`,
    ).bind(assignment.id).all<{ question_id: number; answer: string }>();
    expect(stored.results.map((row) => row.answer)).toEqual(["新法", "已掌握"]);
    expect(await env.DB.prepare(
      `SELECT COUNT(*) AS count FROM submission_images i
       JOIN submissions s ON s.id = i.submission_id WHERE s.assignment_id = ?`,
    ).bind(assignment.id).first("count")).toBe(2);

    const listed = await api("/api/assignments", { headers: { cookie: studentCookie } });
    expect(await listed.json()).toMatchObject({
      assignments: [{ submission: { version: 2, answers: [
        { questionId: required.id, answer: "新法" },
        { questionId: optional.id, answer: "已掌握" },
      ] } }],
    });
  });
});
