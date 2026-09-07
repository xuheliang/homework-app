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

  it("validates and submits an optional student password change", async () => {
    const api = { request: vi.fn().mockResolvedValue(null) };
    const page = registerPage("profile/profile.js", {
      globalData: { api, session: { user: () => ({ name: "张三" }), clear: vi.fn() } },
    });
    page.setData({ currentPassword: "1234", newPassword: "abc#12", confirmation: "abc#12" });

    await page.changePassword();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/me/password",
      method: "PATCH",
      data: { currentPassword: "1234", newPassword: "abc#12" },
    }));
    expect(page.data.currentPassword).toBe("");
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
    expect(page.data.error).toBe("最多选择 12 张图片");
    page.setData({ images: [{ status: "uploading" }], submitting: false });
    expect(page.canSubmit()).toBe(false);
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
});
