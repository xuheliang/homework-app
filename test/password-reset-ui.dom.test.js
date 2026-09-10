import { Window } from "happy-dom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import indexSource from "../public/index.html?raw";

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

describe("password reset and security question controls", () => {
  const originalGlobals = new Map();
  let window;
  let lookupResponse;
  let confirmResponse;
  const confirmCalls = [];
  const changeCalls = [];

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
            return json({ user: { role: "student", name: "xiaoming", securityQuestion: null } });
          }
          if (path === "/api/assignments") return json({ assignments: [] });
          if (path === "/api/password-reset/question" && options.method === "POST") {
            return lookupResponse;
          }
          if (path === "/api/password-reset/confirm" && options.method === "POST") {
            confirmCalls.push(JSON.parse(options.body));
            return confirmResponse;
          }
          if (path === "/api/me/password" && options.method === "PATCH") {
            changeCalls.push(JSON.parse(options.body));
            return new Response(null, { status: 204 });
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      },
    });
    lookupResponse = json({ hasSecurityQuestion: false });
    confirmResponse = new Response(null, { status: 204 });
    await import("../public/app.js?password-reset-ui");
    await waitFor(() => !window.document.querySelector("#student-view").hidden, "student view");
  });

  afterAll(() => {
    window.close();
    for (const [name, descriptor] of originalGlobals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  it("walks through the two-step reset dialog without revealing closed accounts", async () => {
    window.document.querySelector("#forgot-password-link").click();
    const dialog = window.document.querySelector("#password-reset-dialog");
    expect(dialog.open).toBe(true);
    expect(window.document.querySelector("#reset-question-section").hidden).toBe(true);

    const form = window.document.querySelector("#password-reset-form");
    form.elements.name.value = "nobody";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => window.document.querySelector("#password-reset-form-error").textContent.includes("未设置密保问题"), "closed error");
    expect(window.document.querySelector("#password-reset-form-error").hidden).toBe(false);
    expect(window.document.querySelector("#reset-question-section").hidden).toBe(true);

    lookupResponse = json({
      hasSecurityQuestion: true,
      question: { id: 2, label: "妈妈的名字" },
    });
    form.elements.name.value = "xiaoming";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => !window.document.querySelector("#reset-question-section").hidden, "question step");
    expect(window.document.querySelector("#reset-question-label").textContent).toBe("妈妈的名字");
    expect(window.document.querySelector("#reset-lookup-actions").hidden).toBe(true);

    form.elements.answer.value = "李妈妈";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => !dialog.open, "reset dialog close");
    expect(confirmCalls).toEqual([{ name: "xiaoming", answer: "李妈妈" }]);
    expect(window.document.querySelector("#toast").textContent).toContain("密码已重置为 1234");
    expect(window.document.querySelector("#login-name")).toBeTruthy();
  });

  it("keeps the submitted answer through normalization on the reset form", async () => {
    window.document.querySelector("#forgot-password-link").click();
    const dialog = window.document.querySelector("#password-reset-dialog");
    const form = window.document.querySelector("#password-reset-form");

    lookupResponse = json({
      hasSecurityQuestion: true,
      question: { id: 2, label: "妈妈的名字" },
    });
    form.elements.name.value = "xiaoming";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => !window.document.querySelector("#reset-question-section").hidden, "question step");

    form.elements.answer.value = " 李妈妈 ";
    confirmResponse = json({ error: "密保答案不正确" }, 400);
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => window.document.querySelector("#password-reset-form-error").textContent.includes("密保答案不正确"), "wrong answer error");
    expect(window.document.querySelector("#password-reset-form-error").hidden).toBe(false);
    expect(confirmCalls.at(-1)).toEqual({ name: "xiaoming", answer: " 李妈妈 " });
    expect(dialog.open).toBe(true);
    dialog.close();
  });

  it("requires a new security answer on the first password change and stores it", async () => {
    window.document.querySelector("#change-password-button").click();
    const dialog = window.document.querySelector("#password-dialog");
    const form = window.document.querySelector("#password-form");
    expect(dialog.open).toBe(true);
    expect(window.document.querySelector("#security-question-title").textContent).toContain("必须");
    expect(window.document.querySelector("#security-question-note").textContent).toContain("首次修改密码必须");
    expect(window.document.querySelector("#security-question-group").classList.contains("security-required")).toBe(true);
    expect(window.document.querySelector("#security-question-select").value).toBe("1");
    expect(window.document.querySelector("#security-question-keep-option")).toBe(null);

    form.elements.currentPassword.value = "1234";
    form.elements.newPassword.value = "abc123";
    form.elements.confirmPassword.value = "abc123";
    form.elements.securityAnswer.value = "";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => window.document.querySelector("#password-form-error").textContent.includes("请填写密保答案"), "answer error");
    expect(window.document.querySelector("#password-form-error").hidden).toBe(false);
    expect(changeCalls).toHaveLength(0);

    form.elements.securityAnswer.value = "王爸爸";
    form.dispatchEvent(new window.SubmitEvent("submit", { bubbles: true, cancelable: true }));
    await waitFor(() => !dialog.open, "password dialog close");
    expect(changeCalls).toEqual([{
      currentPassword: "1234",
      newPassword: "abc123",
      securityQuestion: { questionId: 1, answer: "王爸爸" },
    }]);
    expect(window.document.querySelector("#toast").textContent).toContain("密码已修改");
    expect(window.document.querySelector("#password-form-error").hidden).toBe(true);

    window.document.querySelector("#change-password-button").click();
    expect(window.document.querySelector("#security-question-title").textContent).toContain("可选");
    expect(window.document.querySelector("#security-question-note").textContent).toContain("保持现有密保问题");
    expect(window.document.querySelector("#security-question-group").classList.contains("security-required")).toBe(false);
    expect(window.document.querySelector("#security-question-select").value).toBe("");
    expect(window.document.querySelector("#security-question-keep-option")?.textContent).toBe("保持现有密保问题");
    expect(window.document.querySelector("#security-answer-group").hidden).toBe(true);
    window.document.querySelector("#password-dialog").close();
  });
});
