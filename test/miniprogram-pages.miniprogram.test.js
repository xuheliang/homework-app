import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);

function registerPage(relativePath, app, wxOverrides = {}) {
  let definition;
  globalThis.Page = (value) => { definition = value; };
  globalThis.getApp = () => app;
  globalThis.wx = {
    switchTab: vi.fn(),
    navigateTo: vi.fn(),
    navigateBack: vi.fn(),
    reLaunch: vi.fn(),
    showToast: vi.fn(),
    stopPullDownRefresh: vi.fn(),
    chooseMedia: vi.fn(),
    previewImage: vi.fn(),
    ...wxOverrides,
  };
  const path = require.resolve(`../miniprogram/pages/${relativePath}`);
  delete require.cache[path];
  require(path);
  const page = {
    ...definition,
    data: JSON.parse(JSON.stringify(definition.data)),
    setData(value) { this.data = { ...this.data, ...value }; },
  };
  return page;
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("student mini program page controllers", () => {
  it("logs in with a trimmed name, stores the bearer session, and opens homework", async () => {
    const save = vi.fn();
    const api = { request: vi.fn().mockResolvedValue({
      sessionToken: "t".repeat(43), user: { role: "student", name: "张三" },
    }) };
    const page = registerPage("login/login.js", { globalData: { api, session: { save, token: () => "" } } });
    page.setData({ name: "  zhangsan  ", password: "1234" });

    await page.submit();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/login",
      method: "POST",
      data: { name: "zhangsan", password: "1234" },
      auth: false,
    }));
    expect(save).toHaveBeenCalled();
    expect(wx.switchTab).toHaveBeenCalledWith({ url: "/pages/assignments/assignments" });
  });

  it("loads and filters pending, submitted, and overdue assignments", async () => {
    const api = { request: vi.fn(async ({ path }) => path === "/api/assignments"
      ? { assignments: [
          { id: 1, dueAt: Date.now() + 1000, submission: null },
          { id: 2, dueAt: Date.now() - 1000, submission: null },
          { id: 3, dueAt: Date.now(), submission: { submittedAt: Date.now(), version: 1 } },
        ] }
      : { unreadCount: 2 }) };
    const page = registerPage("assignments/assignments.js", {
      globalData: { api, session: { user: () => ({ name: "张三" }) } },
    });

    await page.load(true);
    expect(page.data.visibleAssignments.map((item) => item.id)).toEqual([1]);
    page.changeFilter({ currentTarget: { dataset: { filter: "overdue" } } });
    expect(page.data.visibleAssignments.map((item) => item.id)).toEqual([2]);
    expect(page.data.unreadCount).toBe(2);
  });

  it("marks a reminder read before navigating to its homework", async () => {
    const reminder = { assignmentId: 7, kind: "new_assignment", sourceVersion: "v1", unread: true };
    const api = { request: vi.fn().mockResolvedValue({ reminders: [], unreadCount: 0 }) };
    const page = registerPage("reminders/reminders.js", { globalData: { api } });
    page.setData({ reminders: [reminder] });

    await page.openReminder({ currentTarget: { dataset: { index: 0 } } });

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/reminders/read",
      data: { assignmentId: 7, kind: "new_assignment", sourceVersion: "v1" },
    }));
    expect(wx.navigateTo).toHaveBeenCalledWith({ url: "/pages/assignment-detail/assignment-detail?id=7" });
  });

  it("requires a security question on the first password change and submits it", async () => {
    const api = { request: vi.fn().mockResolvedValue(null) };
    const page = registerPage("profile/profile.js", {
      globalData: { api, session: { user: () => ({ name: "张三" }), clear: vi.fn() } },
    });
    page.setData({ currentPassword: "1234", newPassword: "abc#12", confirmation: "abc#12" });

    await page.changePassword();

    expect(page.data.error).toBe("请填写密保答案");
    expect(api.request).not.toHaveBeenCalled();

    page.setData({ securityAnswer: " 王美丽 " });
    await page.changePassword();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/me/password",
      method: "PATCH",
      data: {
        currentPassword: "1234",
        newPassword: "abc#12",
        securityQuestion: { questionId: 1, answer: "王美丽" },
      },
    }));
    expect(page.data.currentPassword).toBe("");
    expect(page.data.securityQuestion).toEqual({ id: 1, label: "爸爸的名字" });
  });

  it("keeps an existing security question unless the student replaces it", async () => {
    const api = { request: vi.fn().mockResolvedValue(null) };
    const page = registerPage("profile/profile.js", {
      globalData: { api, session: { user: () => null } },
    });
    page.applyUser({ name: "张三", securityQuestion: { id: 2, label: "妈妈的名字" } });
    page.setData({ currentPassword: "1234", newPassword: "abc#12", confirmation: "abc#12" });

    await page.changePassword();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      data: { currentPassword: "1234", newPassword: "abc#12" },
    }));

    page.setData({ currentPassword: "abc#12", newPassword: "def456", confirmation: "def456", questionIndex: 2, securityAnswer: "新答案" });
    await page.changePassword();

    expect(api.request).toHaveBeenLastCalledWith(expect.objectContaining({
      data: {
        currentPassword: "abc#12",
        newPassword: "def456",
        securityQuestion: { questionId: 2, answer: "新答案" },
      },
    }));
  });

  it("keeps the detail submit button locked during upload and rejects more than twelve images", async () => {
    const api = { request: vi.fn() };
    const chooseMedia = vi.fn(({ success }) => success({
      tempFiles: [{ tempFilePath: "extra.jpg" }],
    }));
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    }, { chooseMedia });
    page.setData({
      images: Array.from({ length: 12 }, (_, index) => ({ tempFilePath: `${index}.jpg`, status: "success" })),
    });

    await page.chooseImages();
    expect(chooseMedia).toHaveBeenCalledWith(expect.objectContaining({ sizeType: ["compressed"] }));
    expect(page.data.error).toBe("最多选择 12 张图片");
    page.setData({ images: [{ status: "uploading" }], submitting: false });
    expect(page.canSubmit()).toBe(false);
  });

  it("replaces an unrendered draft with images before starting a new upload", async () => {
    const api = {
      request: vi.fn()
        .mockResolvedValueOnce({ draft: { id: "old_draft", images: [{ id: 1 }] } })
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ draft: { id: "fresh_draft", images: [] } }),
    };
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    });
    page.setData({ assignmentId: 7 });

    await expect(page.ensureDraft()).resolves.toBe("fresh_draft");

    expect(api.request).toHaveBeenNthCalledWith(1, expect.objectContaining({
      path: "/api/submission-drafts", method: "POST", data: { assignmentId: 7 },
    }));
    expect(api.request).toHaveBeenNthCalledWith(2, {
      path: "/api/submission-drafts/old_draft", method: "DELETE",
    });
    expect(api.request).toHaveBeenNthCalledWith(3, expect.objectContaining({
      path: "/api/submission-drafts", method: "POST", data: { assignmentId: 7 },
    }));
    expect(page.data.draftId).toBe("fresh_draft");
  });

  it("keeps the server upload error on the failed image for the retry UI", async () => {
    const api = { request: vi.fn().mockResolvedValue({ draft: { id: "draft_123" } }) };
    const readFile = vi.fn(({ success }) => success({ data: new Uint8Array([1, 2, 3]).buffer }));
    const compressImage = vi.fn(({ src, success }) => success({ tempFilePath: `${src}.compressed` }));
    const request = vi.fn(({ success }) => success({
      statusCode: 500,
      data: { error: "服务器暂时不可用" },
    }));
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: {
        api,
        apiBaseUrl: "https://api.example.com",
        session: { authorizationHeader: () => ({ authorization: "Bearer token" }) },
      },
    }, {
      compressImage,
      request,
      getFileSystemManager: () => ({ readFile }),
    });
    page.setData({ images: [{ tempFilePath: "work.jpg", uploadKey: "upload_123", status: "waiting" }] });

    await page.startUploads();

    expect(page.data.images[0]).toEqual(expect.objectContaining({
      status: "error",
      error: "服务器暂时不可用",
    }));
  });

  it("runs the two-step password reset and lands on the success state", async () => {
    const api = { request: vi.fn().mockResolvedValue({
      hasSecurityQuestion: true,
      question: { id: 1, label: "爸爸的名字" },
    }) };
    const page = registerPage("reset-password/reset-password.js", { globalData: { api } });
    page.setData({ name: " zhangsan " });

    await page.lookupQuestion();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/password-reset/question",
      method: "POST",
      data: { name: "zhangsan" },
      auth: false,
    }));
    expect(page.data.step).toBe(2);
    expect(page.data.questionLabel).toBe("爸爸的名字");

    page.setData({ answer: " 王大锤 " });
    await page.confirmReset();

    expect(api.request).toHaveBeenLastCalledWith(expect.objectContaining({
      path: "/api/password-reset/confirm",
      method: "POST",
      data: { name: "zhangsan", answer: "王大锤" },
      auth: false,
    }));
    expect(page.data.step).toBe(3);
    expect(wx.navigateBack).not.toHaveBeenCalled();
    page.backToLogin();
    expect(wx.navigateBack).toHaveBeenCalled();
  });

  it("closes the reset flow when the student has no security question", async () => {
    const api = { request: vi.fn().mockResolvedValue({ hasSecurityQuestion: false }) };
    const page = registerPage("reset-password/reset-password.js", { globalData: { api } });
    page.setData({ name: "zhangsan" });

    await page.lookupQuestion();

    expect(page.data.step).toBe(1);
    expect(page.data.error).toBe("未设置密保问题，请联系老师重置");
  });

  it("materializes protected submitted thumbnails before rendering them", async () => {
    const api = {
      request: vi.fn().mockResolvedValue({
        images: [{ imageId: 9, position: 0, url: "/api/submission-images/9/thumbnail" }],
      }),
      downloadImage: vi.fn().mockResolvedValue("wxfile://usr/submission-7-9-thumbnail.jpg"),
    };
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    });

    await page.loadSubmittedThumbnails(7);

    expect(api.downloadImage).toHaveBeenCalledWith({
      path: "/api/submission-images/9/thumbnail",
      cacheKey: "submission-7-9-thumbnail",
    });
    expect(page.data.submittedImages).toEqual([{
      imageId: 9,
      position: 0,
      url: "wxfile://usr/submission-7-9-thumbnail.jpg",
    }]);
  });

  it("previews image attachments and opens PDFs in the document viewer", async () => {
    const api = {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/assignments") {
          return { assignments: [{
            id: 7,
            dueAt: Date.UTC(2026, 8, 12, 12),
            content: "看图做题",
            questions: [],
            submission: null,
            attachments: [
              { id: 71, fileName: "题目.png", contentType: "image/png", fileSize: 100 },
              { id: 72, fileName: "材料.pdf", contentType: "application/pdf", fileSize: 200 },
            ],
          }] };
        }
        if (path === "/api/assignments/7/attachment-links") {
          return { attachments: [
            { attachmentId: 71, url: "/api/attachments/71" },
            { attachmentId: 72, url: "/api/attachments/72" },
          ] };
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
      downloadImage: vi.fn().mockResolvedValue("wxfile://usr/attachment-71.png"),
      downloadFile: vi.fn().mockResolvedValue("wxfile://usr/attachment-72.pdf"),
    };
    const openDocument = vi.fn(({ success }) => success());
    const previewImage = vi.fn(({ success }) => success());
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    }, { openDocument, previewImage });
    page.setData({ assignmentId: 7 });

    await page.load();
    await vi.waitFor(() => expect(page.data.attachments).toHaveLength(2));
    expect(page.data.attachments[0]).toEqual(expect.objectContaining({
      fileName: "题目.png", isPdf: false, url: "/api/attachments/71",
    }));
    expect(page.data.attachments[1]).toEqual(expect.objectContaining({
      fileName: "材料.pdf", isPdf: true, sizeText: expect.any(String),
    }));

    await page.openAttachment({ currentTarget: { dataset: { index: 0 } } });
    expect(api.downloadImage).toHaveBeenCalledWith({
      path: "/api/attachments/71",
      cacheKey: "attachment-71",
    });
    expect(previewImage).toHaveBeenCalledWith(expect.objectContaining({
      urls: ["wxfile://usr/attachment-71.png"],
    }));

    await page.openAttachment({ currentTarget: { dataset: { index: 1 } } });
    expect(api.downloadFile).toHaveBeenCalledWith({
      path: "/api/attachments/72",
      cacheKey: "attachment-72",
      fileName: "材料.pdf",
    });
    expect(openDocument).toHaveBeenCalledWith(expect.objectContaining({
      filePath: "wxfile://usr/attachment-72.pdf",
      fileType: "pdf",
      showMenu: true,
    }));
  });

  it("keeps the attachment list visible with empty urls when link fetch fails", async () => {
    const api = {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/assignments") {
          return { assignments: [{
            id: 7, dueAt: Date.UTC(2026, 8, 12, 12), content: "看图做题",
            questions: [], submission: null,
            attachments: [{ id: 71, fileName: "材料.pdf", contentType: "application/pdf", fileSize: 200 }],
          }] };
        }
        if (path === "/api/assignments/7/attachment-links") throw new Error("offline");
        throw new Error(`Unexpected request: ${path}`);
      }),
    };
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    });
    page.setData({ assignmentId: 7 });

    await page.load();
    await vi.waitFor(() => expect(page.data.attachments).toHaveLength(1));
    expect(page.data.attachments[0].url).toBe("");

    await page.openAttachment({ currentTarget: { dataset: { index: 0 } } });
    expect(wx.showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "附件链接失效，请重新进入",
    }));
  });

  it("clears stale attachment rows when a reloaded assignment has no attachments", async () => {
    const api = {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/assignments") {
          return { assignments: [{
            id: 7,
            dueAt: Date.UTC(2026, 8, 12, 12),
            content: "看图做题",
            questions: [],
            submission: null,
            attachments: [],
          }] };
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
    };
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    });
    page.setData({
      assignmentId: 7,
      attachments: [{ attachmentId: 71, fileName: "旧附件.pdf", isPdf: true, url: "/api/attachments/71" }],
    });

    await page.load();

    expect(page.data.attachments).toEqual([]);
  });

  it("maps the photo comment, overall comment, and per-question comments onto the detail page", async () => {
    const api = { request: vi.fn(async ({ path }) => {
      if (path === "/api/assignments") {
        return { assignments: [{
          id: 7,
          dueAt: Date.UTC(2026, 8, 12, 12),
          content: "朗读并拍照",
          questions: [
            { id: 31, prompt: "读后感？", required: true, maxChars: 200 },
            { id: 32, prompt: "最喜欢的角色？", required: false, maxChars: 100 },
          ],
          submission: {
            id: 3, submittedAt: Date.UTC(2026, 8, 11, 4), isLate: false, version: 2,
            answers: [{ questionId: 31, answer: "很有感染力" }],
            feedback: {
              overallComment: "整体完成认真",
              imageComment: "第 1 张拍得清楚",
              questionComments: [{ questionId: 31, comment: "感受写得很具体" }],
              isStale: true,
            },
          },
        }] };
      }
      if (path === "/api/submissions/3/image-links?kind=thumbnail") return { images: [] };
      throw new Error(`Unexpected request: ${path}`);
    }) };
    const page = registerPage("assignment-detail/assignment-detail.js", {
      globalData: { api, session: {} },
    });
    page.setData({ assignmentId: 7 });

    await page.load();

    expect(page.data.hasFeedback).toBe(true);
    expect(page.data.feedbackStale).toBe(true);
    expect(page.data.imageComment).toBe("第 1 张拍得清楚");
    expect(page.data.overallComment).toBe("整体完成认真");
    expect(page.data.answers).toEqual({ 31: "很有感染力" });
    expect(page.data.assignment.questions.map((question) => question.feedbackComment))
      .toEqual(["感受写得很具体", ""]);
  });
});
