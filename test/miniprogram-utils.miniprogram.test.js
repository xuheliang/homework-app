import { describe, expect, it, vi } from "vitest";
import { createSessionStore } from "../miniprogram/utils/session.js";
import { createApiClient, normalizeApiError } from "../miniprogram/utils/request.js";
import { formatBeijingTime, groupAssignments } from "../miniprogram/utils/assignments.js";
import {
  answerLength,
  normalizeSecurityAnswer,
  validateAnswers,
  validatePasswordChange,
  validateSecurityAnswer,
} from "../miniprogram/utils/forms.js";
import {
  addImages,
  buildMultipart,
  mapWithConcurrency,
  MAX_IMAGES,
} from "../miniprogram/utils/images.js";
import {
  buildCreateAssignmentPayload,
  buildEditAssignmentPayload,
  normalizePublishedAttachments,
} from "../miniprogram/utils/admin-compose.js";

function fakeWx(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    env: { USER_DATA_PATH: "wxfile://usr" },
    getStorageSync: vi.fn((key) => values.get(key)),
    setStorageSync: vi.fn((key, value) => values.set(key, value)),
    removeStorageSync: vi.fn((key) => values.delete(key)),
    request: vi.fn(),
    reLaunch: vi.fn(),
  };
}

describe("mini program session and request utilities", () => {
  it("persists only the token and display user and creates a Bearer header", () => {
    const runtime = fakeWx();
    const session = createSessionStore(runtime);

    session.save({ sessionToken: "t".repeat(43), user: { role: "student", name: "张三" } });

    expect(session.authorizationHeader()).toEqual({ authorization: `Bearer ${"t".repeat(43)}` });
    expect(session.user()).toEqual({ role: "student", name: "张三" });
  });

  it("clears a rejected session and returns a normalized API error", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    runtime.request.mockImplementation(({ fail }) => fail({ errMsg: "request:fail offline" }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    await expect(client.request({ path: "/api/me" })).rejects.toMatchObject({
      message: "网络连接失败，请稍后重试",
    });
    expect(normalizeApiError({ statusCode: 400, data: { error: "内容无效" } }).message)
      .toBe("内容无效");

    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 401,
      data: { error: "请先登录" },
      header: {},
    }));
    await expect(client.request({ path: "/api/me" })).rejects.toMatchObject({ status: 401 });
    expect(runtime.removeStorageSync).toHaveBeenCalledWith("homework_session_token");
    expect(runtime.reLaunch).toHaveBeenCalledWith({ url: "/pages/login/login" });
  });

  it("downloads protected images with the bearer token into a local file", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([1, 2, 3]).buffer,
      header: { "content-type": "image/jpeg" },
    }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    const filePath = await client.downloadImage({
      path: "/api/submission-images/9/thumbnail",
      cacheKey: "submission-9-thumbnail",
    });

    expect(filePath).toBe("wxfile://usr/submission-9-thumbnail.jpg");
    expect(runtime.request).toHaveBeenCalledWith(expect.objectContaining({
      url: "https://api.example.com/api/submission-images/9/thumbnail",
      responseType: "arraybuffer",
      header: { authorization: `Bearer ${"t".repeat(43)}` },
    }));
    expect(writeFile).toHaveBeenCalledWith(expect.objectContaining({
      filePath,
      data: expect.any(ArrayBuffer),
    }));
  });

  it("serves a previously downloaded image from the local cache without a request", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    const accessSync = vi.fn();
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile, accessSync }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([1, 2, 3]).buffer,
      header: { "content-type": "image/jpeg" },
    }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    const first = await client.downloadImage({
      path: "/api/submission-images/9/thumbnail",
      cacheKey: "submission-9-thumbnail",
    });
    const second = await client.downloadImage({
      path: "/api/submission-images/9/thumbnail",
      cacheKey: "submission-9-thumbnail",
    });

    expect(second).toBe(first);
    expect(runtime.request).toHaveBeenCalledTimes(1);
    expect(accessSync).toHaveBeenCalledWith(first);
  });

  it("downloads attachments with the filename extension and caches them", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    const accessSync = vi.fn();
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile, accessSync }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([1, 2]).buffer,
      header: { "content-type": "application/pdf" },
    }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    const first = await client.downloadFile({
      path: "/api/attachments/72",
      cacheKey: "attachment-72",
      fileName: "材料.pdf",
    });
    const second = await client.downloadFile({
      path: "/api/attachments/72",
      cacheKey: "attachment-72",
      fileName: "材料.pdf",
    });

    expect(first).toBe("wxfile://usr/attachment-72.pdf");
    expect(second).toBe(first);
    expect(runtime.request).toHaveBeenCalledTimes(1);
    expect(accessSync).toHaveBeenCalledWith(first);
  });

  it("re-downloads when the cached file was purged from disk", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    const accessSync = vi.fn(() => { throw new Error("gone"); });
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile, accessSync }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([4]).buffer,
      header: { "content-type": "image/png" },
    }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    await client.downloadImage({ path: "/api/submission-images/9/thumbnail", cacheKey: "k1" });
    const again = await client.downloadImage({ path: "/api/submission-images/9/thumbnail", cacheKey: "k1" });

    expect(runtime.request).toHaveBeenCalledTimes(2);
    expect(again).toBe("wxfile://usr/k1.png");
  });

  it("re-downloads when a 0-byte bad cache is detected via statSync", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    const accessSync = vi.fn();
    const statSync = vi.fn(() => ({ size: 0 }));
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile, accessSync, statSync }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([5, 5]).buffer,
      header: { "content-type": "image/png" },
    }));
    runtime.setStorageSync("imgcache_bad", "wxfile://usr/bad.png");
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    const result = await client.downloadImage({ path: "/api/submission-images/9/thumbnail", cacheKey: "bad" });

    expect(statSync).toHaveBeenCalledWith("wxfile://usr/bad.png");
    // 坏缓存清掉后会重新请求一次。
    expect(runtime.request).toHaveBeenCalledTimes(1);
    expect(result).toBe("wxfile://usr/bad.png");
  });

  it("rejects an empty download response and does not cache it", async () => {
    const runtime = fakeWx({ homework_session_token: "t".repeat(43) });
    const writeFile = vi.fn(({ success }) => success());
    runtime.getFileSystemManager = vi.fn(() => ({ writeFile, accessSync: vi.fn(), statSync: vi.fn() }));
    runtime.request.mockImplementation(({ success }) => success({
      statusCode: 200,
      data: new Uint8Array([]).buffer,
      header: { "content-type": "application/pdf" },
    }));
    const session = createSessionStore(runtime);
    const client = createApiClient({ wx: runtime, baseUrl: "https://api.example.com", session });

    await expect(client.downloadFile({
      path: "/api/attachments/6",
      cacheKey: "attachment-6",
      fileName: "材料.pdf",
    })).rejects.toBeDefined();
    expect(runtime.setStorageSync).not.toHaveBeenCalled();
  });
});

describe("mini program assignment and form utilities", () => {
  it("formats Beijing time and sorts pending work before submitted work", () => {
    expect(formatBeijingTime(Date.UTC(2026, 8, 7, 4, 30))).toBe("09月07日 12:30");
    const grouped = groupAssignments([
      { id: 2, dueAt: 300, submission: { version: 1 } },
      { id: 1, dueAt: 200, submission: null },
      { id: 3, dueAt: 100, submission: null },
    ], 150);
    expect(grouped.pending.map((item) => item.id)).toEqual([1]);
    expect(grouped.overdue.map((item) => item.id)).toEqual([3]);
    expect(grouped.submitted.map((item) => item.id)).toEqual([2]);
  });

  it("counts Unicode characters and validates required answers and passwords", () => {
    expect(answerLength("A🙂中")).toBe(3);
    expect(() => validateAnswers([{ id: 1, required: true, maxChars: 3 }], { 1: "" }))
      .toThrow("请填写必答题");
    expect(validateAnswers([{ id: 1, required: true, maxChars: 3 }], { 1: "好🙂" }))
      .toEqual([{ questionId: 1, answer: "好🙂" }]);
    expect(validatePasswordChange("1234", "abc#12", "abc#12")).toEqual({
      currentPassword: "1234",
      newPassword: "abc#12",
    });
    expect(() => validatePasswordChange("1234", "abc#12", "abc#13"))
      .toThrow("两次输入的新密码不一致");
  });

  it("normalizes and validates security answers", () => {
    expect(normalizeSecurityAnswer("  Wang  San ")).toBe("wang san");
    expect(validateSecurityAnswer(" 王美丽 ")).toBe("王美丽");
    expect(validateSecurityAnswer("A🙂中")).toBe("a🙂中");
    expect(() => validateSecurityAnswer("   ")).toThrow("请填写密保答案");
    expect(() => validateSecurityAnswer("一二三四五六七八九十一二三四五六七八九十一"))
      .toThrow("密保答案应为 1 至 20 个字符");
  });
});

describe("mini program admin compose utilities", () => {
  it("builds create and edit payloads with separate target semantics", () => {
    const base = {
      content: " 完成练习 ",
      dueDate: "2026-09-11",
      dueTime: "20:00",
      questions: [{ id: 31, prompt: "说明思路", required: true, maxChars: 200 }],
      attachments: [
        { attachmentId: 7, uploadKey: "", status: "done" },
        { uploadKey: "attachment_new", status: "done" },
      ],
      students: [
        { id: 11, classId: 1, checked: true },
        { id: 12, classId: null, checked: true },
      ],
      selectedClassIds: [1],
    };

    expect(buildCreateAssignmentPayload({ ...base, mode: "create" })).toEqual({
      content: "完成练习",
      dueAt: "2026-09-11T12:00:00.000Z",
      questions: [{ prompt: "说明思路", required: true, maxChars: 200 }],
      attachmentUploadKeys: ["attachment_new"],
      classIds: [1],
      includeStudentIds: [12],
      excludeStudentIds: [],
    });

    expect(buildEditAssignmentPayload({ ...base, mode: "edit" })).toEqual({
      content: "完成练习",
      dueAt: "2026-09-11T12:00:00.000Z",
      questions: [{ id: 31, prompt: "说明思路" }],
      keepAttachmentIds: [7],
      attachmentUploadKeys: ["attachment_new"],
    });
  });

  it("normalizes published attachments for the compose edit list", () => {
    expect(normalizePublishedAttachments([
      { id: 72, fileName: "材料.pdf", contentType: "application/pdf", fileSize: 2048 },
    ])).toEqual([expect.objectContaining({
      key: "existing_72",
      attachmentId: 72,
      name: "材料.pdf",
      kind: "pdf",
      status: "done",
      statusText: "已发布",
    })]);
  });
});

describe("mini program image utilities", () => {
  it("enforces the image queue cap", () => {
    const full = addImages([], Array.from({ length: MAX_IMAGES }, (_, index) => ({ tempFilePath: `${index}` })));
    expect(full).toHaveLength(MAX_IMAGES);
    expect(() => addImages(full, [{ tempFilePath: "extra" }])).toThrow("最多选择 12 张图片");
  });

  it("builds one original and one thumbnail in a multipart body", () => {
    const multipart = buildMultipart({
      fields: { uploadKey: "upload_key_12345678901234567890", position: "0" },
      files: [
        { name: "image", filename: "work.png", contentType: "image/png", data: new Uint8Array([1, 2]).buffer },
        { name: "thumbnail", filename: "thumb.jpg", contentType: "image/jpeg", data: new Uint8Array([3]).buffer },
      ],
      boundary: "test-boundary",
    });
    const text = new TextDecoder().decode(multipart.body);
    expect(multipart.contentType).toBe("multipart/form-data; boundary=test-boundary");
    expect(text.match(/name="image"/g)).toHaveLength(1);
    expect(text.match(/name="thumbnail"/g)).toHaveLength(1);
    expect(text).toContain('name="uploadKey"');
    expect(text).toContain('name="position"');
  });

  it("maps with a concurrency cap and preserves order", async () => {
    let running = 0;
    let peak = 0;
    const items = Array.from({ length: 11 }, (_, index) => index);
    const results = await mapWithConcurrency(items, 3, async (value) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, value % 3));
      running -= 1;
      return value * 2;
    });

    expect(results).toEqual(items.map((value) => value * 2));
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("settles every lane even when a worker throws", async () => {
    const seen = [];
    await expect(mapWithConcurrency([1, 2, 3, 4], 2, async (value) => {
      seen.push(value);
      if (value === 2) throw new Error("boom");
      return value;
    })).rejects.toThrow("boom");
    expect(seen.length).toBeGreaterThanOrEqual(2);
  });
});
