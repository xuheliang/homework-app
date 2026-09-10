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

describe("student password controls", () => {
  const originalGlobals = new Map();
  let window;
  let changeRequest;
  let changeCalls = 0;

  beforeAll(async () => {
    window = new Window({ url: "https://homework.test/" });
    window.document.write(indexSource);
    for (const name of ["window", "document", "File", "Blob", "FormData", "URL", "confirm", "fetch"]) {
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
      fetch: {
        configurable: true,
        value: async (path, options = {}) => {
          if (path === "/api/me") {
            return json({
              user: { role: "student", name: "xiaoming", securityQuestion: { id: 1, label: "爸爸的名字" } },
            });
          }
          if (path === "/api/assignments") return json({ assignments: [] });
          if (path === "/api/me/password" && options.method === "PATCH") {
            changeCalls += 1;
            return changeRequest.promise;
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      },
    });
    await import("../public/app.js?student-password-ui");
    await waitFor(() => !window.document.querySelector("#student-view").hidden, "student view");
  });

  afterAll(() => {
    window.close();
    for (const [name, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  it("always shows and requires the login password", () => {
    expect(window.document.querySelector("#password-group").hidden).toBe(false);
    expect(window.document.querySelector("#login-password").required).toBe(true);
    expect(window.document.querySelector('label[for="login-password"]').textContent).toBe("登录密码");
    expect(window.document.querySelector("#login-form").textContent).toContain("初始密码为 1234");
  });

  it("validates and submits one voluntary password change", async () => {
    const openButton = window.document.querySelector("#change-password-button");
    openButton.click();
    const dialog = window.document.querySelector("#password-dialog");
    const form = window.document.querySelector("#password-form");
    expect(dialog.open).toBe(true);
    expect(window.document.querySelector("#security-question-keep-option")?.textContent).toBe("保持现有密保问题");

    form.elements.currentPassword.value = "1234";
    form.elements.newPassword.value = "abc123";
    form.elements.confirmPassword.value = "different";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changeCalls).toBe(0);
    expect(window.document.querySelector("#password-form-error").textContent).toContain("两次输入");
    expect(window.document.querySelector("#password-form-error").hidden).toBe(false);

    changeRequest = deferred();
    form.elements.confirmPassword.value = "abc123";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    expect(changeCalls).toBe(1);
    expect(form.querySelector('button[type="submit"]').disabled).toBe(true);

    changeRequest.resolve(new Response(null, { status: 204 }));
    await waitFor(() => !dialog.open, "password dialog close");
    expect(form.elements.currentPassword.value).toBe("");
    expect(window.document.querySelector("#toast").textContent).toContain("密码已修改");
  });
});
