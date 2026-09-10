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

describe("student feedback layout", () => {
  const originalGlobals = new Map();
  let window;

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
          if (path === "/api/login") return json({ user: { role: "student", name: "xiaoming" } });
          if (path === "/api/assignments" && options.method !== "POST") {
            return json({
              assignments: [{
                id: 7,
                content: "朗读并拍照",
                dueAt: Date.now() + 60_000,
                questions: [
                  { id: 31, prompt: "读后感？", required: true, maxChars: 200 },
                  { id: 32, prompt: "最喜欢的角色？", required: false, maxChars: 100 },
                ],
                submission: {
                  id: 3,
                  version: 2,
                  submittedAt: Date.now() - 60_000,
                  isLate: false,
                  images: [{ id: 51, position: 0 }],
                  answers: [
                    { questionId: 31, answer: "很有感染力" },
                    { questionId: 32, answer: "喜欢主角" },
                  ],
                  feedback: {
                    overallComment: "整体完成认真",
                    imageComment: "第 1 张拍得清楚，注意光线",
                    questionComments: [
                      { questionId: 31, comment: "感受写得很具体" },
                    ],
                    reviewedVersion: 1,
                    updatedAt: Date.now() - 30_000,
                    isStale: true,
                  },
                },
              }],
            });
          }
          throw new Error(`Unexpected request: ${path}`);
        },
      },
    });

    await import("../public/app.js?student-feedback-layout-test");
    await waitFor(() => !window.document.querySelector("#login-view").hidden, "initial login view");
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

  it("orders photos, questions, submit, and the overall comment as separate panels", () => {
    const card = window.document.querySelector(".student-card .assignment-main");
    const submittedPanel = card.querySelector(".submitted-panel");
    const form = card.querySelector("form.submission-form");
    const uploadPanel = form.querySelector(".upload-panel");
    const questionSection = form.querySelector(".question-answer-section");
    const submitRow = form.querySelector(".submit-row");
    const overall = card.querySelector(".student-feedback");
    expect([submittedPanel, form, overall].every((element) => Boolean(element))).toBe(true);
    expect([uploadPanel, questionSection, submitRow].every((element) => Boolean(element))).toBe(true);

    const cardChildren = Array.from(card.children);
    const formChildren = Array.from(form.children);
    expect(cardChildren.indexOf(submittedPanel)).toBeLessThan(cardChildren.indexOf(form));
    expect(cardChildren.indexOf(form)).toBeLessThan(cardChildren.indexOf(overall));
    expect(formChildren.indexOf(uploadPanel)).toBeLessThan(formChildren.indexOf(questionSection));
    expect(formChildren.indexOf(questionSection)).toBeLessThan(formChildren.indexOf(submitRow));

    expect(submittedPanel.querySelector(".submitted-gallery")).not.toBeNull();
    expect(uploadPanel.querySelector('input[type="file"]')).not.toBeNull();
    expect(uploadPanel.querySelector("button[type=submit]")).toBeNull();
    expect(submitRow.querySelector("button[type=submit]")).not.toBeNull();
  });

  it("shows the photo comment with the gallery and per-question comments under each answer", () => {
    const card = window.document.querySelector(".student-card .assignment-main");
    const photoComment = card.querySelector(".submitted-panel .photo-feedback");
    expect(photoComment.textContent).toContain("图片批注：");
    expect(photoComment.textContent).toContain("第 1 张拍得清楚，注意光线");

    const questions = card.querySelectorAll(".question-answer");
    expect(questions).toHaveLength(2);
    expect(questions[0].querySelector("textarea").value).toBe("很有感染力");
    const firstComment = questions[0].querySelector(".question-feedback");
    expect(firstComment.textContent).toContain("感受写得很具体");
    expect(questions[1].querySelector(".question-feedback")).toBeNull();
  });

  it("keeps only the title and overall comment in the bottom feedback section", () => {
    const section = window.document.querySelector(".student-feedback");
    expect(section.classList.contains("stale")).toBe(true);
    expect(section.querySelector(".feedback-title strong").textContent).toBe("针对上一次提交");
    const paragraphs = [...section.querySelectorAll("p")].map((paragraph) => paragraph.textContent);
    expect(paragraphs.join("\n")).toContain("总评：整体完成认真");
    expect(paragraphs.join("\n")).not.toContain("感受写得很具体");
    expect(paragraphs.join("\n")).not.toContain("第 1 张拍得清楚");
  });
});
