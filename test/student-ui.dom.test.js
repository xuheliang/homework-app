import { Window } from "happy-dom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import indexSource from "../public/index.html?raw";

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function waitFor(check, message = "condition") {
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`Timed out waiting for ${message}`);
}

describe("student browser interactions", () => {
  const originalGlobals = new Map();
  const loginResponses = [];
  const uploadedGroups = [];
  const uploadedThumbnails = [];
  let window;
  let logoutRequest;
  let logoutCalls = 0;

  beforeAll(async () => {
    window = new Window({ url: "https://homework.test/" });
    window.document.write(indexSource);
    for (const name of ["window", "document", "File", "Blob", "FormData", "URL", "confirm", "fetch", "createImageBitmap"]) {
      originalGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    }
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: window },
      document: { configurable: true, value: window.document },
      File: { configurable: true, value: window.File },
      Blob: { configurable: true, value: window.Blob },
      FormData: { configurable: true, value: window.FormData },
      URL: { configurable: true, value: window.URL },
      confirm: { configurable: true, value: () => true },
      createImageBitmap: {
        configurable: true,
        value: async () => ({ width: 100, height: 100, close() {} }),
      },
      fetch: {
        configurable: true,
        value: async (path, options = {}) => {
          if (path === "/api/me") return json({ error: "未登录" }, 401);
          if (path === "/api/login") return loginResponses.shift().promise;
          if (path === "/api/logout") {
            logoutCalls += 1;
            return logoutRequest.promise;
          }
          if (path === "/api/assignments" && options.method !== "POST") {
            return json({
              assignments: [{ id: 7, content: "拍照上传", dueAt: Date.now() + 60_000, submission: null }],
            });
          }
          if (path === "/api/assignments/7/submission") {
            uploadedGroups.push(options.body.getAll("images"));
            uploadedThumbnails.push(options.body.getAll("thumbnails"));
            return json({ submission: { id: 3, version: 1, submittedAt: Date.now(), isLate: false, images: [] } }, 201);
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      },
    });
    window.HTMLCanvasElement.prototype.getContext = () => ({
      fillStyle: "",
      fillRect() {},
      drawImage() {},
    });
    window.HTMLCanvasElement.prototype.toBlob = function toBlob(callback, type) {
      callback(new window.Blob(["thumbnail"], { type }));
    };

    await import("../public/app.js?student-dom-test");
    await waitFor(() => !window.document.querySelector("#login-view").hidden, "initial login view");
    loginResponses.push({ promise: Promise.resolve(json({ user: { role: "student", name: "xiaoming" } })) });
    const loginForm = window.document.querySelector("#login-form");
    loginForm.elements.name.value = "xiaoming";
    loginForm.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => window.document.querySelector(".submission-form"), "student assignment form");
  });

  afterAll(() => {
    window.close();
    for (const [name, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  it("preserves selected files through preparation and posts every prepared image", async () => {
    const form = window.document.querySelector(".submission-form");
    const input = form.querySelector('input[type="file"]');
    const transfer = new window.DataTransfer();
    transfer.items.add(new window.File(["first"], "first.png", { type: "image/png" }));
    transfer.items.add(new window.File(["second"], "second.webp", { type: "image/webp" }));
    input.files = transfer.files;

    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await waitFor(() => form.querySelectorAll(".upload-preview-card").length === 2, "prepared previews");

    expect(input.files).toHaveLength(2);
    expect(input.validity.valueMissing).toBe(false);
    expect(form.querySelector(".upload-progress").textContent).toContain("已准备 2 张图片");

    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => uploadedGroups.length === 1, "submission upload");
    expect(uploadedGroups[0].map((file) => file.name)).toEqual(["first.png", "second.webp"]);
    expect(uploadedThumbnails[0].map((file) => file.type)).toEqual(["image/jpeg", "image/jpeg"]);
  });

  it("restores the login control after app transition and logout settlement", async () => {
    const loginButton = window.document.querySelector('#login-form button[type="submit"]');
    expect(loginButton.disabled).toBe(false);
    expect(loginButton.textContent).toContain("进入作业夹");

    logoutRequest = deferred();
    const logoutButton = window.document.querySelector("#logout-button");
    logoutButton.click();
    logoutButton.click();
    expect(logoutCalls).toBe(1);
    expect(window.document.querySelector("#login-form").hidden).toBe(true);
    expect(window.document.querySelector("#logout-pending").hidden).toBe(false);

    logoutRequest.resolve(new Response(null, { status: 204 }));
    await waitFor(() => !window.document.querySelector("#login-form").hidden, "login after logout");
    expect(loginButton.disabled).toBe(false);
    expect(loginButton.textContent).toContain("进入作业夹");
  });

  it("does not let an old login finalizer clear a newer login busy state", async () => {
    const first = deferred();
    const second = deferred();
    loginResponses.push(first, second);
    const loginForm = window.document.querySelector("#login-form");
    const button = loginForm.querySelector('button[type="submit"]');

    loginForm.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    loginForm.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    first.resolve(json({ error: "旧登录失败" }, 401));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("处理中…");

    second.resolve(json({ error: "新登录失败" }, 401));
    await waitFor(() => !button.disabled, "current login finalizer");
    expect(button.textContent).toContain("进入作业夹");
  });
});
