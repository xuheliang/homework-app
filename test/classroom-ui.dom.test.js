import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import indexSource from "../public/index.html?raw";
import appSource from "../public/app.js?raw";

describe("teacher classroom interface contract", () => {
  const window = new Window();
  window.document.write(indexSource);
  const document = window.document;

  it("exposes class navigation, global student search, and Excel import", () => {
    expect(document.querySelector('[data-tab="students"]')?.textContent).toContain("班级");
    expect(document.querySelector("#class-list")).toBeTruthy();
    expect(document.querySelector("#student-search")).toBeTruthy();
    expect(document.querySelector('#roster-file[accept*=".xlsx"]')).toBeTruthy();
    expect(document.querySelector("#import-preview-dialog")).toBeTruthy();
    expect(appSource).toContain("/api/admin/student-imports/preview");
  });

  it("exposes class targeting, question builder, feedback, and monthly cleanup", () => {
    expect(document.querySelector("#assignment-class-targets")).toBeTruthy();
    expect(document.querySelector("#question-builder")).toBeTruthy();
    expect(document.querySelector("#add-question")).toBeTruthy();
    expect(document.querySelector('[data-tab="cleanup"]')).toBeTruthy();
    expect(document.querySelector("#cleanup-month")).toBeTruthy();
    expect(document.querySelector("#cleanup-preview")).toBeTruthy();
    expect(appSource).toContain("/api/admin/submissions/");
    expect(appSource).toContain("/feedback");
  });
});
