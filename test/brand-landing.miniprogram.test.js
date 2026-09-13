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
    showModal: vi.fn(),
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

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function adminApp(api) {
  return {
    globalData: {
      api,
      apiBaseUrl: "https://example.com",
      session: {
        token: () => "tok",
        user: () => ({ role: "admin", name: "zouzou" }),
        authorizationHeader: () => ({ authorization: "Bearer tok" }),
      },
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("login page brand entry", () => {
  it("opens the brand landing page when enabled", async () => {
    const api = { request: vi.fn().mockResolvedValue({ enabled: true, text: "欢迎", imageUrl: null }) };
    const page = registerPage("login/login.js", { globalData: { api, session: { token: () => "" } } });

    await page.loadBrandLanding();
    expect(page.data.brandEnabled).toBe(true);
    page.openBrandLanding();
    expect(wx.navigateTo).toHaveBeenCalledWith({ url: "/pages/brand/brand" });
  });

  it("stays non-tappable when disabled or the fetch fails", async () => {
    const api = { request: vi.fn().mockRejectedValue(new Error("offline")) };
    const page = registerPage("login/login.js", { globalData: { api, session: { token: () => "" } } });

    await page.loadBrandLanding();
    expect(page.data.brandEnabled).toBe(false);
    page.openBrandLanding();
    expect(wx.navigateTo).not.toHaveBeenCalled();
  });
});

describe("brand landing page", () => {
  it("renders the configured text and downloads the brand image", async () => {
    const api = {
      request: vi.fn().mockResolvedValue({
        enabled: true, text: "新学期加油", imageUrl: "/api/brand-landing/image?v=42",
      }),
      downloadImage: vi.fn().mockResolvedValue("/tmp/brand_42.jpg"),
    };
    const page = registerPage("brand/brand.js", { globalData: { api } });

    await page.load();

    expect(api.request).toHaveBeenCalledWith({ path: "/api/brand-landing", auth: false });
    expect(api.downloadImage).toHaveBeenCalledWith({
      path: "/api/brand-landing/image?v=42", cacheKey: "brand_42",
    });
    expect(page.data).toMatchObject({ loading: false, text: "新学期加油", imagePath: "/tmp/brand_42.jpg" });
  });

  it("keeps the empty state when neither text nor image is configured", async () => {
    const api = {
      request: vi.fn().mockResolvedValue({ enabled: true, text: "", imageUrl: null }),
      downloadImage: vi.fn(),
    };
    const page = registerPage("brand/brand.js", { globalData: { api } });

    await page.load();

    expect(page.data).toMatchObject({ loading: false, text: "", imagePath: "" });
    expect(api.downloadImage).not.toHaveBeenCalled();
  });
});

describe("admin brand config page", () => {
  it("loads config and saves enabled with trimmed text", async () => {
    const api = {
      request: vi.fn(async ({ method }) => (method === "PUT"
        ? {}
        : { enabled: true, text: "欢迎大家", imageUrl: null })),
      downloadImage: vi.fn(),
    };
    const page = registerPage("admin/brand/brand.js", adminApp(api));

    await page.load();
    expect(page.data).toMatchObject({ enabled: true, text: "欢迎大家", hasImage: false });

    page.setData({ text: "  新文案  " });
    await page.save();
    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/brand-landing",
      method: "PUT",
      data: { enabled: true, text: "新文案" },
    }));
  });

  it("uploads a chosen image as multipart form data", async () => {
    const api = {
      request: vi.fn().mockResolvedValue({ enabled: true, text: "", imageUrl: null }),
      downloadImage: vi.fn().mockResolvedValue("/tmp/brand_9.jpg"),
    };
    const requests = [];
    const page = registerPage("admin/brand/brand.js", adminApp(api), {
      chooseMedia: vi.fn(({ success }) => success({ tempFiles: [{ tempFilePath: "/tmp/raw.jpg" }] })),
      compressImage: vi.fn(({ success }) => success({ tempFilePath: "/tmp/compressed.jpg" })),
      getFileSystemManager: () => ({
        readFile: ({ success }) => success({ data: new Uint8Array([1, 2, 3]).buffer }),
      }),
      request: vi.fn((options) => {
        requests.push(options);
        options.success({
          statusCode: 201,
          data: { brandLanding: { enabled: true, text: "", imageUrl: "/api/brand-landing/image?v=9" } },
        });
      }),
    });

    await page.chooseImage();

    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe("https://example.com/api/admin/brand-landing/image");
    expect(requests[0].header.authorization).toBe("Bearer tok");
    expect(page.data.hasImage).toBe(true);
    expect(page.data.imagePath).toBe("/tmp/brand_9.jpg");
  });

  it("removes the brand image only after confirmation", async () => {
    const api = {
      request: vi.fn(async ({ method }) => (method === "DELETE"
        ? null
        : { enabled: false, text: "", imageUrl: "/api/brand-landing/image?v=7" })),
      downloadImage: vi.fn().mockResolvedValue("/tmp/brand_7.jpg"),
    };
    const page = registerPage("admin/brand/brand.js", adminApp(api), {
      showModal: vi.fn(({ success }) => success({ confirm: true })),
    });

    await page.load();
    expect(page.data.hasImage).toBe(true);

    page.removeImage();
    await flush();

    expect(api.request).toHaveBeenCalledWith(expect.objectContaining({
      path: "/api/admin/brand-landing/image",
      method: "DELETE",
    }));
    expect(page.data.hasImage).toBe(false);
    expect(page.data.imagePath).toBe("");
  });

  it("redirects non-admin sessions away from the config page", () => {
    registerPage("admin/brand/brand.js", {
      globalData: {
        api: { request: vi.fn() },
        session: { token: () => "tok", user: () => ({ role: "student" }) },
      },
    }).onShow();
    expect(wx.switchTab).toHaveBeenCalledWith({ url: "/pages/assignments/assignments" });
  });
});
