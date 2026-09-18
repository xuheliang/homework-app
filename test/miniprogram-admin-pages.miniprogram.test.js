import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);

function registerPage(relativePath, app, wxOverrides = {}) {
  let definition;
  const storage = new Map(Object.entries(wxOverrides.__storage || {}));
  globalThis.Page = (value) => { definition = value; };
  globalThis.getApp = () => app;
  globalThis.wx = {
    switchTab: vi.fn(),
    navigateTo: vi.fn(),
    navigateBack: vi.fn(),
    reLaunch: vi.fn(),
    redirectTo: vi.fn(),
    showToast: vi.fn(),
    showModal: vi.fn(),
    stopPullDownRefresh: vi.fn(),
    chooseMedia: vi.fn(),
    previewImage: vi.fn(),
    chooseMessageFile: vi.fn(),
    getFileSystemManager: vi.fn(),
    getStorageSync: vi.fn((key) => storage.get(key)),
    setStorageSync: vi.fn((key, value) => storage.set(key, value)),
    removeStorageSync: vi.fn((key) => storage.delete(key)),
    request: vi.fn(),
    ...wxOverrides,
  };
  delete globalThis.wx.__storage;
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

function adminSession() {
  return {
    token: vi.fn(() => "t".repeat(43)),
    user: vi.fn(() => ({ role: "admin", name: "zouzou" })),
    save: vi.fn(),
    clear: vi.fn(),
    authorizationHeader: vi.fn(() => ({ authorization: `Bearer ${"t".repeat(43)}` })),
  };
}

function studentSession(name = "张三") {
  return {
    token: vi.fn(() => "t".repeat(43)),
    user: vi.fn(() => ({ role: "student", name })),
    save: vi.fn(),
    clear: vi.fn(),
    authorizationHeader: vi.fn(() => ({ authorization: `Bearer ${"t".repeat(43)}` })),
  };
}

function emptySession() {
  return {
    token: vi.fn(() => null),
    user: vi.fn(() => null),
    save: vi.fn(),
    clear: vi.fn(),
    authorizationHeader: vi.fn(() => ({})),
  };
}

function modalConfirm(content = "") {
  return vi.fn(({ success }) => success({ confirm: true, content }));
}

const modalCancel = vi.fn(({ success }) => success({ confirm: false }));

function classRouterApi(extra = {}) {
  return {
    request: vi.fn(async ({ path, method = "GET" }) => {
      if (path === "/api/admin/classes" && method === "GET") {
        return { classes: [{ id: 1, name: "一班", studentCount: 1 }], unassignedCount: 1 };
      }
      if (path === "/api/admin/students" && method === "GET") {
        return {
          students: [
            { id: 11, loginName: "zhangsan", displayName: "张三", classId: 1, className: "一班" },
            { id: 12, loginName: "lisi", displayName: "李四", classId: null, className: null },
          ],
        };
      }
      if (path in extra) return extra[path]();
      throw new Error(`Unexpected request: ${method} ${path}`);
    }),
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("admin mini program page controllers", () => {
  it("routes the administrator to the admin home after login", async () => {
    const api = { request: vi.fn().mockResolvedValue({
      user: { role: "admin", name: "zouzou" },
      sessionToken: "t".repeat(43),
    }) };
    const page = registerPage("login/login.js", {
      globalData: { api, session: emptySession() },
    });
    page.setData({ name: "zouzou", password: "1234" });

    await page.submit();

    expect(page.data.error).toBe("");
    expect(globalThis.wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/admin/home/home" });
    expect(globalThis.wx.switchTab).not.toHaveBeenCalled();
  });

  it("splits the manual roster, posts it, and reloads the directory", async () => {
    const api = classRouterApi({
      "/api/admin/students": vi.fn(async () => ({
        added: 2,
        duplicates: ["lisi"],
        students: [],
      })),
    });
    const page = registerPage("admin/students/students.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();
    page.setData({ addNames: "王五,\n赵六，lisi" });

    await page.addStudents();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students",
      method: "POST",
      data: { names: ["王五", "赵六", "lisi"] },
      header: { "content-type": "application/json" },
    }));
    expect(globalThis.wx.showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("跳过 1"),
    }));
    expect(page.data.addNames).toBe("");
  });

  it("filters the directory by class chip and by search keyword", async () => {
    const api = classRouterApi();
    const page = registerPage("admin/students/students.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();

    expect(page.data.classOptions).toEqual(["未分组", "一班"]);
    expect(page.data.visibleStudents).toEqual([
      expect.objectContaining({ id: 11, classLabel: "一班", classIndex: 1 }),
      expect.objectContaining({ id: 12, classLabel: "未分组", classIndex: 0 }),
    ]);

    page.changeFilter({ currentTarget: { dataset: { key: "1" } } });
    expect(page.data.activeClassId).toBe(1);
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([11]);

    page.changeFilter({ currentTarget: { dataset: { key: "unassigned" } } });
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([12]);

    page.changeFilter({ currentTarget: { dataset: { key: "all" } } });
    page.setData({ query: "zhang" });
    page.applyFilter();
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([11]);
  });

  it("creates, renames, and deletes classes behind confirmations", async () => {
    const api = classRouterApi({
      "/api/admin/classes": vi.fn(async () => ({ class: { id: 2, name: "二班" } })),
    });
    const page = registerPage("admin/students/students.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm("二班 ") });
    await page.load();

    page.setData({ className: "  " });
    await page.createClass();
    expect(page.data.error).toBe("请输入班级名称");

    page.setData({ className: "二班" });
    await page.createClass();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/classes",
      method: "POST",
      data: { name: "二班" },
    }));

    await page.renameClass({ currentTarget: { dataset: { id: 1, name: "一班" } } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/classes/1",
      method: "PATCH",
      data: { name: "二班" },
    }));

    await page.removeClass({ currentTarget: { dataset: { id: 1, name: "一班" } } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/classes/1",
      method: "DELETE",
      data: JSON.stringify({ confirm: "DELETE_CLASS" }),
    }));
  });

  it("keeps destructive class actions silent when the modal is cancelled", async () => {
    const api = classRouterApi();
    const page = registerPage("admin/students/students.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalCancel });
    await page.load();

    await page.removeClass({ currentTarget: { dataset: { id: 1, name: "一班" } } });
    const calls = api.request.mock.calls.filter(([options]) => options.method === "DELETE");
    expect(calls).toHaveLength(0);
  });

  it("moves students between groups and runs row actions with confirm tokens", async () => {
    const api = classRouterApi({
      "/api/admin/students/11/reset-password": vi.fn(async () => ({})),
    });
    const page = registerPage("admin/students/students.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm() });
    await page.load();

    await page.onClassPicked({ currentTarget: { dataset: { id: 11 } }, detail: { value: "0" } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students/11/class",
      method: "PATCH",
      data: { classId: null },
    }));

    await page.onClassPicked({ currentTarget: { dataset: { id: 12 } }, detail: { value: "1" } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students/12/class",
      method: "PATCH",
      data: { classId: 1 },
    }));

    await page.resetPassword({ currentTarget: { dataset: { id: 11, name: "张三" } } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students/11/reset-password",
      method: "POST",
      data: { confirm: "RESET_STUDENT_PASSWORD" },
    }));

    await page.removeStudent({ currentTarget: { dataset: { id: 11, name: "张三" } } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students/11",
      method: "DELETE",
    }));
  });

  it("accepts a roster file from chat and uploads it as a Bearer multipart preview", async () => {
    const api = { request: vi.fn(async ({ path }) => {
      if (path === "/api/admin/classes") {
        return { classes: [{ id: 3, name: "三年二班", studentCount: 0 }], unassignedCount: 0 };
      }
      throw new Error(`Unexpected request: ${path}`);
    }) };
    const previewResponse = {
      statusCode: 200,
      data: {
        token: "preview-token",
        // 过期时间留出约 1 分钟缓冲，floor 后倒计时文本稳定为 15 分钟。
        expiresAt: Date.now() + 16 * 60_000,
        preview: {
          totalRows: 2,
          importable: [{ rowNumber: 1, displayName: "王五", loginName: "王五" }],
          fileDuplicates: [],
          existing: [{ rowNumber: 2, displayName: "lisi", loginName: "lisi", reason: "账号已存在" }],
          invalid: [],
        },
      },
    };
    const wxOverrides = {
      chooseMessageFile: vi.fn(({ success }) => success({
        tempFiles: [{ path: "wxfile://roster.csv", name: "roster.csv", size: 2048 }],
      })),
      getFileSystemManager: vi.fn(() => ({
        readFile: vi.fn(({ success }) => success({ data: new ArrayBuffer(12) })),
      })),
      request: vi.fn(({ success }) => success(previewResponse)),
    };
    const page = registerPage("admin/import/import.js", {
      globalData: { api, apiBaseUrl: "https://api.test/", session: adminSession() },
    }, wxOverrides);
    await page.loadClasses();

    page.chooseFile();
    expect(page.data.file).toEqual(expect.objectContaining({ name: "roster.csv", sizeText: "2 KB" }));

    await page.uploadPreview();

    const [options] = globalThis.wx.request.mock.calls.at(-1);
    expect(options.url).toBe("https://api.test/api/admin/student-imports/preview");
    expect(options.method).toBe("POST");
    expect(options.header.authorization).toBe(`Bearer ${"t".repeat(43)}`);
    expect(options.header["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
    expect(options.data).toBeInstanceOf(ArrayBuffer);
    expect(page.data.summary).toEqual(expect.objectContaining({
      totalRows: 2,
      importableCount: 1,
      skippedCount: 1,
      errorCount: 0,
      canCommit: true,
    }));
    expect(page.data.countdown).toBe("15 分钟内有效");

    api.request.mockResolvedValueOnce({ added: 1, skipped: 0 });
    await page.commit();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/student-imports/commit",
      method: "POST",
      data: { token: "preview-token" },
    }));
    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(globalThis.wx.navigateBack).toHaveBeenCalled();
    page.onUnload();
  });

  it("rejects oversized or wrong-type roster files before reading them", async () => {
    const api = { request: vi.fn(async () => ({ classes: [], unassignedCount: 0 })) };
    const oversize = registerPage("admin/import/import.js", {
      globalData: { api, apiBaseUrl: "https://api.test", session: adminSession() },
    }, {
      chooseMessageFile: vi.fn(({ success }) => success({
        tempFiles: [{ path: "wxfile://big.xlsx", name: "big.xlsx", size: 3 * 1024 * 1024 }],
      })),
      getFileSystemManager: vi.fn(() => ({ readFile: vi.fn() })),
    });
    oversize.chooseFile();
    expect(oversize.data.error).toBe("文件超过 2MB，请拆分名单后重试");
    expect(oversize.data.file).toBe(null);

    const wrongType = registerPage("admin/import/import.js", {
      globalData: { api, apiBaseUrl: "https://api.test", session: adminSession() },
    }, {
      chooseMessageFile: vi.fn(({ success }) => success({
        tempFiles: [{ path: "wxfile://list.txt", name: "list.txt", size: 10 }],
      })),
      getFileSystemManager: vi.fn(() => ({ readFile: vi.fn() })),
    });
    wrongType.chooseFile();
    expect(wrongType.data.error).toBe("只支持 .xlsx 或 .csv 文件");
  });

  it("resets an expired preview on commit and asks for a new one", async () => {
    const api = { request: vi.fn(async ({ path }) => {
      if (path === "/api/admin/classes") {
        return { classes: [{ id: 3, name: "三年二班", studentCount: 0 }], unassignedCount: 0 };
      }
      if (path === "/api/admin/student-imports/commit") {
        const error = new Error("导入预览不存在或已过期");
        error.status = 404;
        throw error;
      }
      throw new Error(`Unexpected request: ${path}`);
    }) };
    const page = registerPage("admin/import/import.js", {
      globalData: { api, apiBaseUrl: "https://api.test", session: adminSession() },
    }, {
      chooseMessageFile: vi.fn(),
      getFileSystemManager: vi.fn(),
      request: vi.fn(),
    });
    await page.loadClasses();
    page.setData({
      file: { name: "roster.csv", path: "wxfile://roster.csv", size: 2048, sizeText: "2 KB" },
      preview: { token: "expired-token", expiresAt: Date.now() + 1000 },
      summary: { canCommit: true, totalRows: 1, importableCount: 1, skippedCount: 0, errorCount: 0, issues: [] },
    });

    await page.commit();

    expect(page.data.preview).toBe(null);
    expect(page.data.summary).toBe(null);
    expect(page.data.file).toBe(null);
    expect(page.data.error).toContain("已过期");
  });
});

describe("admin assignment pages", () => {
  function assignmentApi() {
    return {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/assignments?scope=current") {
          return { assignments: [
            {
              id: 21, content: "朗读课文", dueAt: Date.UTC(2026, 8, 12, 12),
              status: "published", total: 3, submitted: 1, missing: 2,
            },
            {
              id: 22, content: "背单词", dueAt: Date.UTC(2026, 7, 30, 12),
              status: "archived", total: 3, submitted: 3, missing: 0,
            },
          ] };
        }
        if (path === "/api/assignments?scope=archived") return { assignments: [] };
        if (path === "/api/admin/students") {
          return {
            students: [
              { id: 11, loginName: "zhangsan", displayName: "张三", classId: 1, className: "一班" },
              { id: 12, loginName: "lisi", displayName: "李四", classId: null, className: null },
            ],
          };
        }
        if (path === "/api/admin/assignments/21/targets") return { added: 1 };
        if (path === "/api/admin/assignments/21/state") return { assignment: {} };
        if (path === "/api/admin/assignments/21") return { assignment: {} };
        if (path === "/api/admin/assignments/22") return {};
        throw new Error(`Unexpected request: ${path}`);
      }),
    };
  }

  it("lists assignments with badges, summary, and both scopes", async () => {
    const api = assignmentApi();
    const page = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();

    expect(page.data.assignments[0]).toEqual(expect.objectContaining({
      statusLabel: "已发布",
      statusTone: "blue",
      dueText: "09月12日 20:00",
      actions: [
        { action: "edit", label: "编辑" },
        { action: "retarget", label: "补发学生" },
        { action: "withdraw", label: "撤销" },
        { action: "archive", label: "归档" },
      ],
      canEditDue: true,
    }));
    expect(page.data.assignments[1].actions).toEqual([
      { action: "unarchive", label: "取消归档" },
      { action: "delete", label: "永久删除", danger: true },
    ]);
    expect(page.data.summaryText).toBe("2 项任务 · 待收 2 份");

    page.changeScope({ currentTarget: { dataset: { scope: "archived" } } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/assignments?scope=archived",
    }));
  });

  it("collapses secondary actions by default and filters assignments by keyword", async () => {
    const api = assignmentApi();
    const page = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();

    // 默认收起：只露出「查看提交」，其余操作点「更多操作」才展开。
    expect(page.data.assignments.map((item) => item.actionsOpen)).toEqual([false, false]);
    expect(page.data.visibleAssignments).toHaveLength(2);

    page.toggleActions({ currentTarget: { dataset: { id: 21 } } });
    expect(page.data.assignments[0].actionsOpen).toBe(true);
    expect(page.data.assignments[1].actionsOpen).toBe(false);
    page.toggleActions({ currentTarget: { dataset: { id: 21 } } });
    expect(page.data.assignments[0].actionsOpen).toBe(false);

    // 任务名模糊搜索：忽略首尾空格，无匹配时给空态。
    page.onSearchInput({ detail: { value: " 朗读 " } });
    expect(page.data.visibleAssignments.map((item) => item.id)).toEqual([21]);
    page.onSearchInput({ detail: { value: "作文" } });
    expect(page.data.visibleAssignments).toEqual([]);
    page.clearSearch();
    expect(page.data.keyword).toBe("");
    expect(page.data.visibleAssignments).toHaveLength(2);

    // 搜索态下展开操作不破坏过滤结果。
    page.onSearchInput({ detail: { value: "朗读" } });
    page.toggleActions({ currentTarget: { dataset: { id: 21 } } });
    expect(page.data.visibleAssignments).toHaveLength(1);
    expect(page.data.visibleAssignments[0].actionsOpen).toBe(true);
  });

  it("asks for confirmation before state changes and edits the due time inline", async () => {
    const api = assignmentApi();
    const page = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm() });
    await page.load();

    await page.changeState({ currentTarget: { dataset: { id: 21, action: "withdraw" } } });
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments/21/state",
      method: "PATCH",
      data: { action: "withdraw" },
    }));

    page.startEditDue({ currentTarget: { dataset: { id: 21 } } });
    expect(page.data.editingId).toBe(21);
    expect(page.data.editDate).toBe("2026-09-12");
    expect(page.data.editTime).toBe("20:00");
    page.onEditDate({ detail: { value: "2026-09-15" } });
    page.onEditTime({ detail: { value: "08:30" } });
    await page.saveDue();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments/21",
      method: "PATCH",
      data: { dueAt: "2026-09-15T00:30:00.000Z" },
    }));
    expect(page.data.editingId).toBe(null);
  });

  it("retargets an existing assignment to a newly added student by name", async () => {
    const api = assignmentApi();
    const page = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm("李四") });
    await page.load();

    await page.changeState({ currentTarget: { dataset: { id: 21, action: "retarget" } } });

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students",
    }));
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments/21/targets",
      method: "POST",
      data: { studentIds: [12] },
      header: { "content-type": "application/json" },
    }));
    expect(globalThis.wx.showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "已补发 1 人",
    }));
  });

  it("deletes archived work behind two consecutive confirmations", async () => {
    const api = assignmentApi();
    const confirm = vi.fn()
      .mockImplementationOnce(({ success }) => success({ confirm: true }))
      .mockImplementationOnce(({ success }) => success({ confirm: true }));
    const page = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: confirm });
    await page.load();

    await page.changeState({ currentTarget: { dataset: { id: 22, action: "delete" } } });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments/22",
      method: "DELETE",
      data: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    }));

    const cancelled = vi.fn(({ success }) => success({ confirm: false }));
    const guarded = registerPage("admin/home/home.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: cancelled });
    await guarded.load();
    await guarded.changeState({ currentTarget: { dataset: { id: 22, action: "delete" } } });
    expect(cancelled).toHaveBeenCalledTimes(1);
    const deletions = api.request.mock.calls.filter(([options]) => options.method === "DELETE");
    expect(deletions).toHaveLength(1);
  });

  it("composes an assignment with class and student targets after validation", async () => {
    const api = classRouterApi({
      "/api/admin/assignments": vi.fn(async () => ({ assignment: { id: 99 } })),
    });
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();

    expect(page.data.dueTime).toBe("20:00");
    expect(page.data.groups).toHaveLength(2);
    expect(page.data.groups[0]).toEqual(expect.objectContaining({ label: "未分组 · 1 人" }));

    page.toggleStudent({ currentTarget: { dataset: { id: 12 } } });
    expect(page.data.targetCount).toBe(1);
    // 点选班级会自动勾选全班学生（与网页端一致），不再把整班解析为排除。
    page.toggleClass({ currentTarget: { dataset: { id: 1 } } });
    expect(page.data.students.find((student) => student.id === 11).checked).toBe(true);
    expect(page.data.targetCount).toBe(2);
    // 选中态预计算到班级数据上（WXML 无法调用 indexOf），且选中班级的名单置顶。
    expect(page.data.classes.find((item) => item.id === 1).selected).toBe(true);
    expect(page.data.groups[0]).toEqual(expect.objectContaining({ key: "1", label: "一班 · 1 人" }));
    // 手动取消班内学生 → 该生成为 exclude，其余班级成员保留。
    page.toggleStudent({ currentTarget: { dataset: { id: 11 } } });
    expect(page.data.targetCount).toBe(1);
    page.toggleStudent({ currentTarget: { dataset: { id: 11 } } });
    expect(page.data.targetCount).toBe(2);
    page.toggleStudent({ currentTarget: { dataset: { id: 11 } } });
    expect(page.data.targetCount).toBe(1);

    page.setData({ content: " 完成练习册 ", dueDate: "2026-09-11", dueTime: "" });
    await page.submit();
    expect(page.data.error).toBe("请选择完成时间");

    page.setData({ dueTime: "20:00" });
    page.addQuestion();
    page.onQuestionInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: "怎么想的？" } });
    page.onMaxCharsInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: "0" } });
    await page.submit();
    expect(page.data.error).toBe("第 1 道题的答案上限需为 1–2000");

    page.onMaxCharsInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: "200" } });
    await page.submit();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments",
      method: "POST",
      data: {
        content: "完成练习册",
        dueAt: "2026-09-11T12:00:00.000Z",
        questions: [{ prompt: "怎么想的？", required: true, maxChars: 200 }],
        attachmentUploadKeys: [],
        classIds: [1],
        includeStudentIds: [12],
        excludeStudentIds: [11],
      },
    }));
    expect(globalThis.wx.removeStorageSync).toHaveBeenCalledWith("homework_compose_draft_v1");
  });

  it("saves and restores an in-progress compose draft", async () => {
    const api = classRouterApi();
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();

    page.onContentInput({ detail: { value: "半成品作业" } });
    page.onDueDate({ detail: { value: "2026-09-18" } });
    page.onDueTime({ detail: { value: "19:30" } });
    page.addQuestion();
    page.onQuestionInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: "写一句感想" } });
    page.toggleClass({ currentTarget: { dataset: { id: 1 } } });
    page.toggleStudent({ currentTarget: { dataset: { id: 12 } } });

    expect(globalThis.wx.setStorageSync).toHaveBeenLastCalledWith(
      "homework_compose_draft_v1",
      expect.objectContaining({
        content: "半成品作业",
        dueDate: "2026-09-18",
        dueTime: "19:30",
        selectedClassIds: [1],
        checkedStudentIds: [11, 12],
        questions: [{ prompt: "写一句感想", required: true, maxChars: 200 }],
      }),
    );

    const savedDraft = globalThis.wx.getStorageSync("homework_compose_draft_v1");
    const restored = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession() },
    }, { __storage: { homework_compose_draft_v1: savedDraft } });
    await restored.load();

    expect(restored.data.content).toBe("半成品作业");
    expect(restored.data.dueDate).toBe("2026-09-18");
    expect(restored.data.dueTime).toBe("19:30");
    expect(restored.data.questions).toEqual([{ prompt: "写一句感想", required: true, maxChars: 200 }]);
    expect(restored.data.selectedClassIds).toEqual([1]);
    expect(restored.data.classes.find((item) => item.id === 1).selected).toBe(true);
    expect(restored.data.students.filter((student) => student.checked).map((student) => student.id))
      .toEqual([11, 12]);
    expect(restored.data.targetCount).toBe(2);
  });

  it("uploads attachments on pick and publishes with their upload keys", async () => {
    const api = classRouterApi({
      "/api/admin/assignments": vi.fn(async () => ({ assignment: { id: 99 } })),
    });
    const readFile = vi.fn(({ success }) => success({ data: new Uint8Array([1, 2, 3]).buffer }));
    const binaryRequest = vi.fn(({ success }) => success({ statusCode: 201, data: { attachment: {} } }));
    const chooseMedia = vi.fn(({ success }) => success({
      tempFiles: [{ tempFilePath: "wxfile://tmp/photo.jpg", size: 1000, fileType: "image" }],
    }));
    const chooseMessageFile = vi.fn(({ success }) => success({
      tempFiles: [{ name: "阅读材料.pdf", path: "wxfile://tmp/a.pdf", size: 2000 }],
    }));
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession(), apiBaseUrl: "https://api.example.com" },
    }, {
      chooseMedia,
      chooseMessageFile,
      getFileSystemManager: () => ({ readFile }),
      request: binaryRequest,
    });
    await page.load();

    page.chooseAttachmentImage();
    page.chooseAttachmentPdf();
    expect(page.data.attachments.map((item) => item.status)).toEqual(["uploading", "uploading"]);
    await vi.waitFor(() => {
      expect(page.data.attachments.map((item) => item.status)).toEqual(["done", "done"]);
    });
    expect(binaryRequest).toHaveBeenCalledTimes(2);
    expect(binaryRequest.mock.calls[0][0].url)
      .toBe("https://api.example.com/api/admin/attachment-uploads");
    expect(page.data.attachments[1]).toEqual(expect.objectContaining({
      name: "阅读材料.pdf", kind: "pdf", statusText: "已上传",
    }));

    page.setData({ content: "看图做题", dueDate: "2026-09-11", dueTime: "20:00" });
    page.toggleStudent({ currentTarget: { dataset: { id: 12 } } });
    await page.submit();

    const publishCall = api.request.mock.calls
      .find(([options]) => options.path === "/api/admin/assignments");
    expect(publishCall[0].data.attachmentUploadKeys).toHaveLength(2);
    for (const key of publishCall[0].data.attachmentUploadKeys) {
      expect(key).toMatch(/^attachment_/);
    }

    // 删除已上传附件 → 调 DELETE 暂存端点
    const firstKey = page.data.attachments[0].key;
    const firstUploadKey = page.data.attachments[0].uploadKey;
    await page.removeAttachment({ currentTarget: { dataset: { key: firstKey } } });
    expect(page.data.attachments).toHaveLength(1);
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: `/api/admin/attachment-uploads/${firstUploadKey}`,
      method: "DELETE",
    }));
  });

  it("blocks publish while an attachment is uploading or failed", async () => {
    const api = classRouterApi({
      "/api/admin/assignments": vi.fn(async () => ({ assignment: { id: 99 } })),
    });
    const readFile = vi.fn(({ success }) => success({ data: new Uint8Array([1]).buffer }));
    // 上传永不返回 → 一直处于 uploading
    const pendingRequest = vi.fn(() => {});
    const chooseMedia = vi.fn(({ success }) => success({
      tempFiles: [{ tempFilePath: "wxfile://tmp/photo.jpg", size: 1000, fileType: "image" }],
    }));
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession(), apiBaseUrl: "https://api.example.com" },
    }, {
      chooseMedia,
      getFileSystemManager: () => ({ readFile }),
      request: pendingRequest,
    });
    await page.load();
    page.setData({ content: "看图做题", dueDate: "2026-09-11", dueTime: "20:00" });
    page.toggleStudent({ currentTarget: { dataset: { id: 12 } } });

    page.chooseAttachmentImage();
    expect(page.data.attachments[0].status).toBe("uploading");
    await page.submit();
    expect(page.data.error).toBe("附件还在上传中，请稍候");
    expect(api.request.mock.calls
      .filter(([options]) => options.path === "/api/admin/assignments")).toHaveLength(0);

    // 上传失败行同样阻止发布
    page.setData({
      attachments: [{ ...page.data.attachments[0], status: "error", statusText: "上传失败" }],
    });
    await page.submit();
    expect(page.data.error).toBe("有附件上传失败，请删除后重试");
  });

  it("dedupes the same file picked repeatedly within 3 seconds", async () => {
    const api = classRouterApi({
      "/api/admin/assignments": vi.fn(async () => ({ assignment: { id: 99 } })),
    });
    const readFile = vi.fn(({ success }) => success({ data: new Uint8Array([1, 2, 3]).buffer }));
    const binaryRequest = vi.fn(({ success }) => success({ statusCode: 201, data: { attachment: {} } }));
    // 同一个 PDF（name + size 完全一致）被连续选 3 次。
    const chooseMessageFile = vi.fn(({ success }) => success({
      tempFiles: [{ name: "阅读材料.pdf", path: "wxfile://tmp/a.pdf", size: 2000 }],
    }));
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession(), apiBaseUrl: "https://api.example.com" },
    }, {
      chooseMessageFile,
      getFileSystemManager: () => ({ readFile }),
      request: binaryRequest,
    });
    await page.load();

    page.chooseAttachmentPdf();
    page.chooseAttachmentPdf();
    page.chooseAttachmentPdf();
    // 3 秒内同指纹只入队 1 行，只发起 1 次上传。
    expect(page.data.attachments).toHaveLength(1);
    await vi.waitFor(() => {
      expect(page.data.attachments[0].status).toBe("done");
    });
    expect(binaryRequest).toHaveBeenCalledTimes(1);
  });

  it("refuses to publish without any target", async () => {
    const api = classRouterApi();
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession() },
    });
    await page.load();
    page.setData({ content: "作业", dueDate: "2026-09-11", dueTime: "20:00" });

    await page.submit();

    expect(page.data.error).toBe("请至少选择一个班级或一名学生");
    const published = api.request.mock.calls
      .filter(([options]) => options.path === "/api/admin/assignments");
    expect(published).toHaveLength(0);
  });

  it("loads a published assignment for editing and patches content, original questions, and attachments", async () => {
    const api = classRouterApi({
      "/api/assignments?scope=current": vi.fn(async () => ({
        assignments: [{
          id: 21,
          content: "看图做题",
          dueAt: Date.UTC(2026, 8, 12, 12),
          status: "published",
          total: 2,
          questions: [
            { id: 31, prompt: "原题？", required: true, maxChars: 200 },
          ],
          attachments: [
            { id: 71, fileName: "题目.png", contentType: "image/png", fileSize: 1200 },
            { id: 72, fileName: "材料.pdf", contentType: "application/pdf", fileSize: 2200 },
          ],
        }],
      })),
      "/api/admin/assignments/21": vi.fn(async () => ({ assignment: { id: 21 } })),
    });
    const page = registerPage("admin/compose/compose.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ id: "21" });
    await page.load();

    expect(page.data.mode).toBe("edit");
    expect(page.data.content).toBe("看图做题");
    expect(page.data.targetCount).toBe(2);
    expect(page.data.questions).toEqual([
      { id: 31, prompt: "原题？", required: true, maxChars: 200 },
    ]);
    expect(page.data.attachments.map((item) => item.attachmentId)).toEqual([71, 72]);

    page.onContentInput({ detail: { value: " 看图做题（修订） " } });
    page.onQuestionInput({ currentTarget: { dataset: { index: 0 } }, detail: { value: "修订题？" } });
    page.setData({
      attachments: [
        page.data.attachments[1],
        {
          key: "new_1",
          uploadKey: "attachment_new",
          name: "补充.png",
          sizeText: "1 KiB",
          contentType: "image/png",
          kind: "image",
          status: "done",
          statusText: "已上传",
        },
      ],
    });
    await page.submit();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/assignments/21",
      method: "PATCH",
      data: {
        content: "看图做题（修订）",
        dueAt: "2026-09-12T12:00:00.000Z",
        questions: [{ id: 31, prompt: "修订题？" }],
        keepAttachmentIds: [72],
        attachmentUploadKeys: ["attachment_new"],
      },
      header: { "content-type": "application/json" },
    }));
    expect(globalThis.wx.showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: "作业已更新",
    }));
  });
});

describe("admin submission status and review pages", () => {
  function statusPayload() {
    return {
      assignment: {
        id: 21,
        content: "朗读课文",
        dueAt: Date.UTC(2026, 8, 12, 12),
        questions: [{ id: 31, prompt: "怎么想的？", required: true, maxChars: 200 }],
      },
      summary: { total: 3, submitted: 1, missing: 2 },
      students: [
        {
          id: 11, name: "张三", className: "一班", status: "submitted",
          submission: {
            id: 41, submittedAt: Date.UTC(2026, 8, 11, 4), isLate: true, version: 2,
            images: [{ id: 51, position: 0 }],
            answers: [{ questionId: 31, answer: "列方程" }],
            feedback: {
              overallComment: "整体很好",
              imageComment: "字迹工整",
              questionComments: [{ questionId: 31, comment: "步骤完整", reviewedVersion: 2 }],
              reviewedVersion: 2, isStale: true,
            },
          },
        },
        { id: 12, name: "李四", className: null, status: "missing" },
      ],
    };
  }

  function reviewApi(overrides = {}) {
    return {
      request: vi.fn(async ({ path, method = "GET" }) => {
        if (path === "/api/admin/assignments/21/status") return statusPayload();
        if (path === "/api/submissions/41/image-links?kind=thumbnail") {
          return {
            images: [
              { imageId: 51, position: 0, url: "/api/submission-images/51/thumbnail" },
              { imageId: 52, position: 1, url: "https://signed.example/52.jpg" },
            ],
          };
        }
        if (path === "/api/admin/submissions/41/feedback" && method === "PUT") {
          if (overrides.feedbackError) throw overrides.feedbackError();
          return { feedback: {} };
        }
        throw new Error(`Unexpected request: ${method} ${path}`);
      }),
      downloadImage: vi.fn(async ({ path }) => `wxfile://${String(path).replace(/\W/g, "")}.jpg`),
    };
  }

  it("lists submission status with tappable stat filters and only opens reviews for submissions", async () => {
    const api = reviewApi();
    const page = registerPage("admin/status/status.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ id: "21" });
    await page.load();
    await page.previewLoadPromise;

    expect(page.data.students[0]).toEqual(expect.objectContaining({
      hasSubmission: true,
      expanded: true,
      submittedText: "09月11日 12:00 · 迟交 · 第 2 次",
      classLabel: "一班",
    }));
    expect(page.data.students[0].answersDisplay).toEqual([
      { id: 31, prompt: "怎么想的？", answer: "列方程" },
    ]);
    expect(page.data.students[0].thumbnails).toEqual([
      "wxfile://apisubmissionimages51thumbnail.jpg",
      "https://signed.example/52.jpg",
    ]);
    expect(page.data.students[1]).toEqual(expect.objectContaining({
      hasSubmission: false,
      expanded: false,
      classLabel: "发布时未分班",
    }));

    await page.toggleExpand({ currentTarget: { dataset: { id: 11 } } });
    expect(page.data.students[0].expanded).toBe(false);
    await page.toggleExpand({ currentTarget: { dataset: { id: 11 } } });
    expect(page.data.students[0].expanded).toBe(true);
    await page.toggleExpand({ currentTarget: { dataset: { id: 12 } } });
    expect(page.data.students[1].expanded).toBe(false);

    page.changeFilter({ currentTarget: { dataset: { filter: "submitted" } } });
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([11]);
    page.changeFilter({ currentTarget: { dataset: { filter: "missing" } } });
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([12]);
    page.changeFilter({ currentTarget: { dataset: { filter: "all" } } });
    expect(page.data.visibleStudents.map((student) => student.id)).toEqual([11, 12]);

    page.openReview({ currentTarget: { dataset: { id: 12 } } });
    expect(globalThis.wx.navigateTo).not.toHaveBeenCalled();
    page.openReview({ currentTarget: { dataset: { id: 11 } } });
    expect(globalThis.wx.navigateTo).toHaveBeenCalledWith({
      url: "/pages/admin/review/review?assignmentId=21&studentId=11",
    });
  });

  it("assembles the review from the status payload and materializes proxy image links", async () => {
    const api = reviewApi();
    const page = registerPage("admin/review/review.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ assignmentId: "21", studentId: "11" });
    await page.load();

    expect(page.data.student).toEqual(expect.objectContaining({
      name: "张三",
      classLabel: "一班",
      stale: true,
      submittedText: "09月11日 12:00 · 迟交 · 第 2 次",
    }));
    expect(page.data.submissionId).toBe(41);
    expect(page.data.overallComment).toBe("整体很好");
    expect(page.data.imageComment).toBe("字迹工整");
    expect(page.data.questions).toEqual([
      { id: 31, prompt: "怎么想的？", required: true, answer: "列方程", comment: "步骤完整" },
    ]);
    expect(api.downloadImage).toHaveBeenCalledTimes(1);
    expect(api.downloadImage).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/submission-images/51/thumbnail",
    }));
    expect(page.data.images[1].url).toBe("https://signed.example/52.jpg");

    page.onCommentInput({ currentTarget: { dataset: { id: 31 } }, detail: { value: "请补充验算" } });
    page.onOverallInput({ detail: { value: "整体不错" } });
    page.onImageCommentInput({ detail: { value: "第 1 张拍得清楚" } });
    await page.save();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/submissions/41/feedback",
      method: "PUT",
      data: {
        expectedVersion: 2,
        overallComment: "整体不错",
        imageComment: "第 1 张拍得清楚",
        questionComments: [{ questionId: 31, comment: "请补充验算" }],
      },
    }));
  });

  it("keeps the remaining thumbnails when a single image download fails", async () => {
    const api = reviewApi();
    api.downloadImage = vi.fn(async ({ path }) => {
      if (path.includes("/51/")) throw new Error("request:fail exceed concurrency");
      return `wxfile://${String(path).replace(/\W/g, "")}.jpg`;
    });
    const payload = statusPayload();
    payload.students[0].submission.images = [
      { id: 51, position: 0 },
      { id: 53, position: 1 },
    ];
    api.request = vi.fn(async ({ path, method = "GET" }) => {
      if (path === "/api/admin/assignments/21/status") return payload;
      if (path === "/api/submissions/41/image-links?kind=thumbnail") {
        return {
          images: [
            { imageId: 51, position: 0, url: "/api/submission-images/51/thumbnail" },
            { imageId: 53, position: 1, url: "/api/submission-images/53/thumbnail" },
          ],
        };
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
    const page = registerPage("admin/status/status.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ id: "21" });
    await page.load();
    await page.previewLoadPromise;

    expect(page.data.students[0].thumbnails).toEqual(["wxfile://apisubmissionimages53thumbnail.jpg"]);
    expect(page.data.students[0].expanded).toBe(true);
  });

  it("streams thumbnails for all students with bounded concurrency", async () => {
    const payload = statusPayload();
    const imageMetasOf = (submissionId) => Array.from({ length: 6 }, (_, index) => ({
      id: submissionId * 10 + index,
      position: index,
    }));
    payload.students = [
      {
        id: 11, name: "张三", className: null, status: "submitted",
        submission: {
          id: 41,
          submittedAt: Date.UTC(2026, 8, 11, 4),
          isLate: false,
          version: 1,
          images: imageMetasOf(41),
          answers: [],
          feedback: null,
        },
      },
      {
        id: 12, name: "李四", className: null, status: "submitted",
        submission: {
          id: 42,
          submittedAt: Date.UTC(2026, 8, 11, 4),
          isLate: false,
          version: 1,
          images: imageMetasOf(42),
          answers: [],
          feedback: null,
        },
      },
    ];
    const imagesOf = (submissionId) => ({
      images: Array.from({ length: 6 }, (_, index) => ({
        imageId: submissionId * 10 + index,
        position: index,
        url: `/api/submission-images/${submissionId * 10 + index}/thumbnail`,
      })),
    });
    const api = {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/admin/assignments/21/status") return payload;
        if (path === "/api/submissions/41/image-links?kind=thumbnail") return imagesOf(41);
        if (path === "/api/submissions/42/image-links?kind=thumbnail") return imagesOf(42);
        throw new Error(`Unexpected request: ${path}`);
      }),
    };
    let running = 0;
    let peak = 0;
    api.downloadImage = vi.fn(async ({ path }) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      return `wxfile://${String(path).replace(/\W/g, "")}.jpg`;
    });
    const page = registerPage("admin/status/status.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ id: "21" });
    await page.load();
    await page.previewLoadPromise;

    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(8);
    expect(page.data.students[0].thumbnails).toHaveLength(6);
    expect(page.data.students[1].thumbnails).toHaveLength(6);
    // 完成顺序可能乱序，但展示必须按 position 还原。
    expect(page.data.students[0].thumbnails[0]).toBe("wxfile://apisubmissionimages410thumbnail.jpg");
    expect(page.data.students[0].thumbnails[5]).toBe("wxfile://apisubmissionimages415thumbnail.jpg");
  });

  it("skips preview requests for submissions without images", async () => {
    const payload = statusPayload();
    payload.students = [
      {
        id: 11, name: "张三", className: null, status: "submitted",
        submission: {
          id: 41,
          submittedAt: Date.UTC(2026, 8, 11, 4),
          isLate: false,
          version: 1,
          images: [],
          answers: [],
          feedback: null,
        },
      },
    ];
    const api = {
      request: vi.fn(async ({ path }) => {
        if (path === "/api/admin/assignments/21/status") return payload;
        throw new Error(`Unexpected request: ${path}`);
      }),
      downloadImage: vi.fn(),
    };
    const page = registerPage("admin/status/status.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ id: "21" });
    await page.load();
    await page.previewLoadPromise;

    expect(page.data.students[0]).toEqual(expect.objectContaining({
      hasSubmission: true,
      hasImages: false,
      previewsLoaded: true,
      thumbnails: [],
    }));
    expect(api.request).toHaveBeenCalledTimes(1);
    expect(api.downloadImage).not.toHaveBeenCalled();
  });

  it("reloads the review after an optimistic versioning conflict", async () => {
    const api = reviewApi({
      feedbackError: () => {
        const error = new Error("学生已重新提交，请刷新后再批注");
        error.status = 409;
        return error;
      },
    });
    const page = registerPage("admin/review/review.js", {
      globalData: { api, session: adminSession() },
    });
    page.onLoad({ assignmentId: "21", studentId: "11" });
    await page.load();

    await page.save();

    const statusCalls = api.request.mock.calls
      .filter(([options]) => options.path === "/api/admin/assignments/21/status");
    expect(statusCalls).toHaveLength(2);
    expect(page.data.saving).toBe(false);
    expect(globalThis.wx.showToast).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("重新提交"),
    }));
  });
});

describe("admin cleanup and profile pages", () => {
  function cleanupApi(overrides = {}) {
    return {
      request: vi.fn(async ({ path, method = "GET" }) => {
        if (path === "/api/admin/cleanup/monthly-preview?month=2026-08") {
          return {
            month: "2026-08", assignments: 2, targets: 5, submissions: 4,
            originals: 9, thumbnails: 9, bytes: 1536 * 1024,
          };
        }
        if (path === "/api/admin/cleanup/monthly" && method === "DELETE") {
          if (overrides.deleteError) throw overrides.deleteError();
          return { deleted: { month: "2026-08", assignments: 2 } };
        }
        if (path === "/api/me") return { user: { role: "admin", name: "zouzou" } };
        if (path === "/api/logout") return {};
        if (path === "/api/admin/students" && method === "DELETE") return {};
        throw new Error(`Unexpected request: ${method} ${path}`);
      }),
    };
  }

  it("previews a month, gates deletion behind the typed confirmation, and cleans it", async () => {
    const api = cleanupApi();
    const page = registerPage("admin/cleanup/cleanup.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm() });
    page.onShow();
    expect(page.data.month).toBe(page.data.months[0]);
    expect(page.data.confirmText).toBe(`删除 ${page.data.month}`);

    await page.previewMonth();
    expect(page.data.preview).toEqual(expect.objectContaining({ assignments: 2, originals: 9 }));
    expect(page.data.bytesText).toBe("1.5 MB");

    page.setData({ confirmInput: "删除 2026-09" });
    page.deleteMonth();
    expect(page.data.error).toContain("确认清理");
    expect(api.request.mock.calls.filter(([options]) => options.method === "DELETE")).toHaveLength(0);

    page.setData({ confirmInput: `删除 ${page.data.month}` });
    await page.deleteMonth();
    const [deleteCall] = api.request.mock.calls.filter(([options]) => options.method === "DELETE");
    expect(deleteCall[0]).toEqual(expect.objectContaining({
      path: "/api/admin/cleanup/monthly",
      method: "DELETE",
      header: { "content-type": "application/json" },
    }));
    expect(JSON.parse(deleteCall[0].data)).toEqual({
      month: page.data.month,
      confirm: `删除 ${page.data.month}`,
      expected: expect.objectContaining({ month: page.data.month, assignments: 2 }),
    });
    expect(page.data.preview).toBe(null);
  });

  it("asks for a fresh preview when the data changed underneath", async () => {
    const api = cleanupApi({
      deleteError: () => {
        const error = new Error("数据已变化，请重新预览后再清理");
        error.status = 409;
        return error;
      },
    });
    const page = registerPage("admin/cleanup/cleanup.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: modalConfirm() });
    page.onShow();
    await page.previewMonth();
    page.setData({ confirmInput: `删除 ${page.data.month}` });

    await page.deleteMonth();

    expect(page.data.preview).toBe(null);
    expect(page.data.confirmInput).toBe("");
    expect(page.data.error).toContain("重新预览");
  });

  it("clears all students behind two confirmations and logs out cleanly", async () => {
    const api = cleanupApi();
    const confirm = vi.fn()
      .mockImplementationOnce(({ success }) => success({ confirm: true }))
      .mockImplementationOnce(({ success }) => success({ confirm: true, content: "清空全部学生" }));
    const session = adminSession();
    const page = registerPage("admin/profile/profile.js", {
      globalData: { api, session },
    }, { showModal: confirm });
    page.onShow();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(page.data.dangerPanelOpen).toBe(false);
    page.toggleDangerPanel();
    expect(page.data.dangerPanelOpen).toBe(true);

    await page.clearAllStudents();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/students",
      method: "DELETE",
      data: JSON.stringify({ confirm: "CLEAR_ALL" }),
    }));

    await page.logout();
    expect(session.clear).toHaveBeenCalled();
    expect(globalThis.wx.reLaunch).toHaveBeenLastCalledWith({ url: "/pages/login/login" });
  });

  it("does not clear all students when the typed confirmation is wrong", async () => {
    const api = cleanupApi();
    const confirm = vi.fn()
      .mockImplementationOnce(({ success }) => success({ confirm: true }))
      .mockImplementationOnce(({ success }) => success({ confirm: true, content: "删除学生" }));
    const page = registerPage("admin/profile/profile.js", {
      globalData: { api, session: adminSession() },
    }, { showModal: confirm });

    await page.clearAllStudents();

    expect(page.data.error).toBe("请输入“清空全部学生”后再确认");
    expect(api.request.mock.calls.filter(([options]) => (
      options.path === "/api/admin/students" && options.method === "DELETE"
    ))).toHaveLength(0);
  });

  it("changes the admin password from the profile page", async () => {
    const api = { request: vi.fn(async ({ path }) => {
      if (path === "/api/me") return { user: { role: "admin", name: "zouzou" } };
      if (path === "/api/me/password") return null;
      throw new Error(`Unexpected request: ${path}`);
    }) };
    const page = registerPage("admin/profile/profile.js", {
      globalData: { api, session: adminSession() },
    });

    page.setData({ currentPassword: "1234", newPassword: "abc#12", confirmation: "abc#99" });
    await page.changePassword();
    expect(page.data.error).toBe("两次输入的新密码不一致");
    expect(api.request.mock.calls.filter(([options]) => options.path === "/api/me/password")).toHaveLength(0);

    page.setData({ confirmation: "abc#12" });
    await page.changePassword();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/me/password",
      method: "PATCH",
      data: { currentPassword: "1234", newPassword: "abc#12" },
    }));
    expect(page.data.currentPassword).toBe("");
    expect(page.data.error).toBe("");
    expect(globalThis.wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: "密码已修改" }));
  });
});

describe("role guards on student pages", () => {  it("sends an administrator away from the student home, reminders, and detail pages", async () => {
    const api = { request: vi.fn() };
    const app = { globalData: { api, session: adminSession() } };

    const home = registerPage("assignments/assignments.js", app);
    home.onShow();
    expect(globalThis.wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/admin/home/home" });
    expect(api.request).not.toHaveBeenCalled();

    const reminders = registerPage("reminders/reminders.js", app);
    reminders.onShow();
    expect(globalThis.wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/admin/home/home" });
    expect(api.request).not.toHaveBeenCalled();

    const detail = registerPage("assignment-detail/assignment-detail.js", app);
    detail.onLoad({ id: "7" });
    expect(globalThis.wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/admin/status/status?id=7" });
    detail.onLoad({ id: "abc" });
    expect(globalThis.wx.reLaunch).toHaveBeenLastCalledWith({ url: "/pages/admin/home/home" });
  });

  it("keeps students on their pages and redirects missing sessions to login", async () => {
    const api = { request: vi.fn() };
    const studentApp = { globalData: { api, session: studentSession() } };

    const home = registerPage("assignments/assignments.js", studentApp);
    home.onShow();
    expect(globalThis.wx.reLaunch).not.toHaveBeenCalled();
    expect(api.request).toHaveBeenCalled();

    const emptyApp = { globalData: { api, session: emptySession() } };
    const profile = registerPage("profile/profile.js", emptyApp);
    profile.onShow();
    expect(globalThis.wx.reLaunch).toHaveBeenCalledWith({ url: "/pages/login/login" });

    const adminOnProfile = registerPage("profile/profile.js", {
      globalData: { api, session: adminSession() },
    });
    adminOnProfile.onShow();
    expect(globalThis.wx.reLaunch).toHaveBeenLastCalledWith({ url: "/pages/admin/home/home" });
  });
});
