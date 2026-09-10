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

function submissionForm(questionId: number, answer: string): FormData {
  const form = new FormData();
  form.set("images", new File(["image"], "work.png", { type: "image/png" }));
  form.set("thumbnails", new File(["thumbnail"], "work.jpg", { type: "image/jpeg" }));
  form.set("answers", JSON.stringify([{ questionId, answer }]));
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

describe("teacher feedback", () => {
  it("saves versioned overall and per-question feedback and marks it stale after resubmission", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const added = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["zhangsan"] }),
    });
    const student = (await added.json<{
      students: Array<{ id: number }>;
    }>()).students[0];
    const created = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "图文作业",
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        studentIds: [student.id],
        questions: [{ prompt: "方法？", required: true, maxChars: 20 }],
      }),
    });
    const assignment = (await created.json<{
      assignment: { id: number; questions: Array<{ id: number }> };
    }>()).assignment;
    const questionId = assignment.questions[0].id;
    const studentCookie = await login("zhangsan", "1234");
    const submitted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie }, body: submissionForm(questionId, "列方程"),
    });
    const submissionId = (await submitted.json<{ submission: { id: number } }>()).submission.id;

    const studentDenied = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: studentCookie, "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, overallComment: "好", questionComments: [] }),
    });
    expect(studentDenied.status).toBe(403);
    const saved = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "整体很好",
        imageComment: "字迹工整，第 2 张拍得清楚",
        questionComments: [{ questionId, comment: "请补充符号变化" }],
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ feedback: {
      overallComment: "整体很好",
      imageComment: "字迹工整，第 2 张拍得清楚",
      reviewedVersion: 1,
      isStale: false,
      questionComments: [{ questionId, comment: "请补充符号变化" }],
    } });

    const listed = await api("/api/assignments", { headers: { cookie: studentCookie } });
    expect(await listed.json()).toMatchObject({ assignments: [{ submission: { feedback: {
      overallComment: "整体很好",
      imageComment: "字迹工整，第 2 张拍得清楚",
      isStale: false,
    } } }] });

    const resubmitted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie }, body: submissionForm(questionId, "新方法"),
    });
    expect(await resubmitted.json()).toMatchObject({ submission: { version: 2, feedback: {
      overallComment: "整体很好", reviewedVersion: 1, isStale: true,
    } } });

    const conflict = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, overallComment: "旧版本", questionComments: [] }),
    });
    expect(conflict.status).toBe(409);
    const cleared = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 2,
        overallComment: "   ",
        imageComment: "   ",
        questionComments: [{ questionId, comment: "" }],
      }),
    });
    expect(await cleared.json()).toEqual({ feedback: null });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submission_feedback").first("count"))
      .toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submission_answer_feedback").first("count"))
      .toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submission_image_feedback").first("count"))
      .toBe(0);
  });

  it("saves a photo-only comment and reads it back without an overall comment", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const added = await api("/api/admin/students", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ names: ["lisi"] }),
    });
    const student = (await added.json<{
      students: Array<{ id: number }>;
    }>()).students[0];
    const created = await api("/api/admin/assignments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        content: "口算练习",
        dueAt: new Date(Date.now() + 86_400_000).toISOString(),
        studentIds: [student.id],
        questions: [{ prompt: "检查了吗？", required: false, maxChars: 20 }],
      }),
    });
    const assignment = (await created.json<{
      assignment: { id: number; questions: Array<{ id: number }> };
    }>()).assignment;
    const studentCookie = await login("lisi", "1234");
    const submitted = await api(`/api/assignments/${assignment.id}/submission`, {
      method: "POST", headers: { cookie: studentCookie },
      body: submissionForm(assignment.questions[0].id, "检查了"),
    });
    const submissionId = (await submitted.json<{ submission: { id: number } }>()).submission.id;

    const saved = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "",
        imageComment: "照片清晰，注意第 3 题竖式对齐",
        questionComments: [],
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ feedback: {
      overallComment: "",
      imageComment: "照片清晰，注意第 3 题竖式对齐",
      questionComments: [],
      reviewedVersion: 1,
      isStale: false,
    } });

    const listed = await api("/api/assignments", { headers: { cookie: studentCookie } });
    expect(await listed.json()).toMatchObject({ assignments: [{ submission: { feedback: {
      overallComment: "",
      imageComment: "照片清晰，注意第 3 题竖式对齐",
    } } }] });
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submission_feedback").first("count"))
      .toBe(0);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM submission_image_feedback").first("count"))
      .toBe(1);
  });

  it("rejects invalid feedback text and questions from another assignment", async () => {
    const adminCookie = await login("zouzou", "test-admin-secret");
    const student = await env.DB.prepare(
      "INSERT INTO students (login_name, display_name, active, created_at) VALUES ('one', 'one', 1, ?) RETURNING id",
    ).bind(Date.now()).first<{ id: number }>();
    async function assignment(prompt: string) {
      const response = await api("/api/admin/assignments", {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({
          content: prompt,
          dueAt: new Date(Date.now() + 86_400_000).toISOString(),
          studentIds: [student!.id],
          questions: [{ prompt, required: true, maxChars: 20 }],
        }),
      });
      return (await response.json<{
        assignment: { id: number; questions: Array<{ id: number }> };
      }>()).assignment;
    }
    const first = await assignment("第一题");
    const second = await assignment("第二题");
    const studentCookie = await login("one", "1234");
    const upload = await api(`/api/assignments/${first.id}/submission`, {
      method: "POST",
      headers: { cookie: studentCookie },
      body: submissionForm(first.questions[0].id, "答案"),
    });
    const submissionId = (await upload.json<{ submission: { id: number } }>()).submission.id;

    const tooLong = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, overallComment: "评".repeat(2001), questionComments: [] }),
    });
    expect(tooLong.status).toBe(400);
    const imageTooLong = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "",
        imageComment: "图".repeat(2001),
        questionComments: [],
      }),
    });
    expect(imageTooLong.status).toBe(400);
    const imageWrongType = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "",
        imageComment: 12,
        questionComments: [],
      }),
    });
    expect(imageWrongType.status).toBe(400);
    expect(await imageWrongType.json()).toMatchObject({ error: "图片批注格式无效" });
    const wrongQuestion = await api(`/api/admin/submissions/${submissionId}/feedback`, {
      method: "PUT",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 1,
        overallComment: "",
        questionComments: [{ questionId: second.questions[0].id, comment: "不属于本作业" }],
      }),
    });
    expect(wrongQuestion.status).toBe(400);
    expect(await wrongQuestion.json()).toMatchObject({ error: "批注题目无效" });
  });
});
