import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import indexSource from "../public/index.html?raw";
import appSource from "../public/app.js?raw";

describe("extended student submission interface contract", () => {
  const window = new Window();
  window.document.write(indexSource);
  const document = window.document;

  it("has a reminder inbox and answer/image submission hooks", () => {
    expect(document.querySelector("#reminder-button")).toBeTruthy();
    expect(document.querySelector("#reminder-panel")).toBeTruthy();
    expect(document.querySelector("#reminder-count")).toBeTruthy();
    expect(appSource).toContain("buildAnswerPayload");
    expect(appSource).toContain("question-answer");
    expect(appSource).toContain("1–100 张");
  });

  it("loads thumbnails and originals only on demand", () => {
    expect(appSource).toContain("galleryLinkRequest");
    expect(appSource).toContain('kind=thumbnail');
    expect(appSource).toContain('kind=original');
    expect(appSource).not.toMatch(/<img\s+src="\$\{[^}]*(?:image\.url|url)[^}]*\}"/);
  });
});
