import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { sweepExpiredAttachments } from "../src/repository";

const baseUrl = "https://example.com";

function callApi(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (init?.method && init.method !== "GET") headers.set("origin", baseUrl);
  return exports.default.fetch(new Request(`${baseUrl}${path}`, { ...init, headers }));
}

function jsonBody(value: unknown): Pick<RequestInit, "headers" | "body"> {
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(value) };
}

async function login(name: string, password: string): Promise<string> {
  const response = await callApi("/api/login", { method: "POST", ...jsonBody({ name, password }) });
  return response.headers.get("set-cookie")!.split(";", 1)[0];
}

let keyCounter = 0;
function uploadKey(): string {
  keyCounter += 1;
  return `attach-key-${Date.now()}-${keyCounter}`.padEnd(20, "0");
}

function attachmentForm(file: File, key: string): FormData {
  const form = new FormData();
  form.append("uploadKey", key);
  form.append("file", file);
  return form;
}

async function stageAttachment(
  adminCookie: string,
  file: File,
  key = uploadKey(),
): Promise<Response> {
  return callApi("/api/admin/attachment-uploads", {
    method: "POST",
    headers: { cookie: adminCookie },
    body: attachmentForm(file, key),
  });
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions"),
    env.DB.prepare("DELETE FROM assignment_attachments"),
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
  const added = await callApi("/api/admin/students", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ names: ["zhangsan", "lisi"] }),
  });
  const students = (await added.json<{ students: Array<{ id: number; loginName: string }> }>()).students;
  const zhangsan = students.find((student) => student.loginName === "zhangsan")!;
  const ownerCookie = await login("zhangsan", "1234");
  const otherCookie = await login("lisi", "1234");
  return { adminCookie, zhangsan, ownerCookie, otherCookie };
}

async function publishWithAttachments(
  adminCookie: string,
  studentId: number,
  keys: string[],
): Promise<{ status: number; assignmentId?: number }> {
  const response = await callApi("/api/admin/assignments", {
    method: "POST",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({
      content: "带附件的作业",
      dueAt: new Date(Date.now() + 86_400_000).toISOString(),
      studentIds: [studentId],
      attachmentUploadKeys: keys,
    }),
  });
  if (response.status !== 201) return { status: response.status };
  const body = await response.json<{ assignment: { id: number } }>();
  return { status: 201, assignmentId: body.assignment.id };
}

describe("assignment attachments", () => {
  it("runs the full stage-publish-read-download chain with authz", async () => {
    const { adminCookie, zhangsan, ownerCookie, otherCookie } = await fixture();

    const png = await stageAttachment(
      adminCookie, new File(["png-bytes"], "题目照片.png", { type: "image/png" }),
    );
    expect(png.status).toBe(201);
    const pngKey = (await png.json<{ attachment: { uploadKey: string } }>()).attachment.uploadKey;
    const pdf = await stageAttachment(
      adminCookie, new File(["%PDF-1.4 fake"], "阅读材料.pdf", { type: "application/pdf" }),
    );
    expect(pdf.status).toBe(201);
    const pdfKey = (await pdf.json<{ attachment: { uploadKey: string } }>()).attachment.uploadKey;

    const published = await publishWithAttachments(adminCookie, zhangsan.id, [pngKey, pdfKey]);
    expect(published.status).toBe(201);

    // 学生列表含附件元数据（不含 url）
    const list = await callApi("/api/assignments", { headers: { cookie: ownerCookie } });
    const assignments = (await list.json<{ assignments: Array<{ attachments: unknown[] }> }>())
      .assignments;
    expect(assignments[0].attachments).toEqual([
      expect.objectContaining({
        fileName: "题目照片.png", contentType: "image/png", fileSize: 9,
      }),
      expect.objectContaining({
        fileName: "阅读材料.pdf", contentType: "application/pdf", fileSize: 13,
      }),
    ]);
    expect(JSON.stringify(assignments[0].attachments)).not.toContain("objectKey");
    expect(JSON.stringify(assignments[0].attachments[0])).not.toContain("url");

    // 附件链接：目标学生 200，非目标学生 403
    const links = await callApi(
      `/api/assignments/${published.assignmentId}/attachment-links`,
      { headers: { cookie: ownerCookie } },
    );
    expect(links.status).toBe(200);
    const attachments = (await links.json<{
      attachments: Array<{ attachmentId: number; fileName: string; url: string }>;
    }>()).attachments;
    expect(attachments).toHaveLength(2);
    expect(attachments[0].url).toBe(`/api/attachments/${attachments[0].attachmentId}`);

    const forbidden = await callApi(
      `/api/assignments/${published.assignmentId}/attachment-links`,
      { headers: { cookie: otherCookie } },
    );
    expect(forbidden.status).toBe(403);

    // 代理下载：图片 inline，PDF attachment + RFC5987 文件名
    const imageId = attachments[0].attachmentId;
    const image = await callApi(`/api/attachments/${imageId}`, { headers: { cookie: ownerCookie } });
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-disposition")).toBe("inline");
    expect(await image.text()).toBe("png-bytes");

    const pdfId = attachments[1].attachmentId;
    const pdfDownload = await callApi(`/api/attachments/${pdfId}`, {
      headers: { cookie: ownerCookie },
    });
    expect(pdfDownload.status).toBe(200);
    expect(pdfDownload.headers.get("content-type")).toBe("application/pdf");
    expect(pdfDownload.headers.get("content-disposition")).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent("阅读材料.pdf")}`,
    );
    expect(await pdfDownload.text()).toBe("%PDF-1.4 fake");

    const denied = await callApi(`/api/attachments/${imageId}`, { headers: { cookie: otherCookie } });
    expect(denied.status).toBe(403);
    const missing = await callApi("/api/attachments/99999", { headers: { cookie: adminCookie } });
    expect(missing.status).toBe(404);
  });

  it("enforces count, type, and size limits", async () => {
    const { adminCookie, zhangsan } = await fixture();

    const script = await stageAttachment(
      adminCookie, new File(["alert(1)"], "x.txt", { type: "text/plain" }),
    );
    expect(script.status).toBe(415);

    const bigPdf = await stageAttachment(
      adminCookie,
      new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.pdf", { type: "application/pdf" }),
    );
    expect(bigPdf.status).toBe(413);

    const tooMany = await publishWithAttachments(
      adminCookie, zhangsan.id, Array.from({ length: 10 }, () => uploadKey()),
    );
    expect(tooMany.status).toBe(400);
  });

  it("rejects idempotency-key reuse across different files and double publish", async () => {
    const { adminCookie, zhangsan } = await fixture();
    const key = uploadKey();
    const first = await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    expect(first.status).toBe(201);

    // 完全相同的重试 → 幂等成功
    const retry = await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    expect(retry.status).toBe(201);

    // 同 key 不同文件 → 409
    const conflict = await stageAttachment(
      adminCookie, new File(["other-bytes"], "b.png", { type: "image/png" }), key,
    );
    expect(conflict.status).toBe(409);

    // 发布后同 key 再传 → 409
    const published = await publishWithAttachments(adminCookie, zhangsan.id, [key]);
    expect(published.status).toBe(201);
    const reused = await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    expect(reused.status).toBe(409);

    // 已认领的 key 不能再用于另一份作业
    const second = await publishWithAttachments(adminCookie, zhangsan.id, [key]);
    expect(second.status).toBe(400);
  });

  it("rejects expired upload keys at publish time", async () => {
    const { adminCookie, zhangsan } = await fixture();
    const key = uploadKey();
    const staged = await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    expect(staged.status).toBe(201);
    // 直接把暂存行改成已过期
    await env.DB.prepare(
      "UPDATE assignment_attachments SET expires_at = ? WHERE upload_key = ?",
    ).bind(Date.now() - 1, key).run();
    const published = await publishWithAttachments(adminCookie, zhangsan.id, [key]);
    expect(published.status).toBe(400);
    // 回滚后暂存行仍未被认领，可恢复后重新发布
    const row = await env.DB.prepare(
      "SELECT assignment_id FROM assignment_attachments WHERE upload_key = ?",
    ).bind(key).first<{ assignment_id: number | null }>();
    expect(row?.assignment_id).toBeNull();
  });

  it("discards a staged upload and deletes the object", async () => {
    const { adminCookie } = await fixture();
    const key = uploadKey();
    await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(1);

    const discarded = await callApi(`/api/admin/attachment-uploads/${key}`, {
      method: "DELETE", headers: { cookie: adminCookie },
    });
    expect(discarded.status).toBe(204);
    const row = await env.DB.prepare(
      "SELECT id FROM assignment_attachments WHERE upload_key = ?",
    ).bind(key).first();
    expect(row).toBeNull();
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);

    // 已认领的附件不能通过该端点删除
    const claimedKey = uploadKey();
    await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), claimedKey,
    );
    const { zhangsan } = await fixture();
    const published = await publishWithAttachments(adminCookie, zhangsan.id, [claimedKey]);
    expect(published.status).toBe(201);
    const deleteClaimed = await callApi(`/api/admin/attachment-uploads/${claimedKey}`, {
      method: "DELETE", headers: { cookie: adminCookie },
    });
    expect(deleteClaimed.status).toBe(204);
    const claimedRow = await env.DB.prepare(
      "SELECT assignment_id FROM assignment_attachments WHERE upload_key = ?",
    ).bind(claimedKey).first<{ assignment_id: number | null }>();
    expect(claimedRow?.assignment_id).toBe(published.assignmentId);
  });

  it("sweeps expired staged rows and reports their object keys", async () => {
    const { adminCookie } = await fixture();
    const liveKey = uploadKey();
    await stageAttachment(
      adminCookie, new File(["live"], "live.png", { type: "image/png" }), liveKey,
    );
    const staleKey = uploadKey();
    await stageAttachment(
      adminCookie, new File(["stale"], "stale.png", { type: "image/png" }), staleKey,
    );
    await env.DB.prepare(
      "UPDATE assignment_attachments SET expires_at = ? WHERE upload_key = ?",
    ).bind(Date.now() - 1, staleKey).run();

    const swept = await sweepExpiredAttachments(env.DB, Date.now());
    expect(swept).toHaveLength(1);
    const remaining = await env.DB.prepare(
      "SELECT upload_key FROM assignment_attachments",
    ).all<{ upload_key: string }>();
    expect(remaining.results.map((row) => row.upload_key)).toEqual([liveKey]);
  });

  it("counts attachments in monthly cleanup and queues keys on archived delete", async () => {
    const { adminCookie, zhangsan } = await fixture();
    const key = uploadKey();
    await stageAttachment(
      adminCookie, new File(["png-bytes"], "a.png", { type: "image/png" }), key,
    );
    const published = await publishWithAttachments(adminCookie, zhangsan.id, [key]);
    expect(published.status).toBe(201);

    // 归档后永久删除：附件 key 进入删除队列
    await callApi(`/api/admin/assignments/${published.assignmentId}/state`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ action: "archive" }),
    });
    const removed = await callApi(`/api/admin/assignments/${published.assignmentId}`, {
      method: "DELETE",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    expect(removed.status).toBe(204);
    // 删除后 best-effort 冲刷队列：附件对象应从存储中消失
    expect((await env.SUBMISSIONS.list()).keys).toHaveLength(0);
  });
});
