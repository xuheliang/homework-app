import { Window } from "happy-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import indexSource from "../public/index.html?raw";
import { installImagePreview } from "../public/image-preview.js";

function previewMarkup() {
  return `
    <div class="image-gallery">
      <a class="gallery-image-link" href="/api/submission-images/1" target="_blank"><img src="/api/submission-images/1" alt="学生第 1 张" /></a>
      <a class="gallery-image-link" href="/api/submission-images/2" target="_blank"><img src="/api/submission-images/2" alt="学生第 2 张" /></a>
    </div>
    <div class="status-image-grid">
      <a class="status-image-link" href="/api/submission-images/3" target="_blank"><img src="/api/submission-images/3" alt="老师第 1 张" /></a>
      <a class="status-image-link" href="/api/submission-images/4" target="_blank"><img src="/api/submission-images/4" alt="老师第 2 张" /></a>
    </div>
    <dialog id="image-preview-dialog" aria-labelledby="image-preview-title">
      <header><h3 id="image-preview-title">查看作业</h3><span id="image-preview-position"></span><button id="close-image-preview" type="button">关闭</button></header>
      <div id="image-preview-stage"></div>
      <nav><button id="previous-image" type="button">上一张</button><button id="next-image" type="button">下一张</button></nav>
    </dialog>
  `;
}

describe("in-page homework image preview", () => {
  let window;
  let controller;

  beforeEach(() => {
    window = new Window({ url: "https://homework.test/" });
    window.document.body.innerHTML = previewMarkup();
    controller = installImagePreview(window.document);
  });

  afterEach(() => {
    controller?.destroy();
    window.close();
    vi.restoreAllMocks();
  });

  it("reuses the loaded student image node and restores it on close", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const firstLink = window.document.querySelector(".gallery-image-link");
    const firstImage = firstLink.querySelector("img");

    firstLink.focus();
    firstLink.click();

    const dialog = window.document.querySelector("#image-preview-dialog");
    expect(dialog.open).toBe(true);
    expect(window.document.querySelector("#image-preview-stage img")).toBe(firstImage);
    expect(window.document.querySelector("#image-preview-position").textContent).toBe("第 1 / 2 张");
    expect(window.document.querySelector("#previous-image").disabled).toBe(true);
    expect(window.document.querySelector("#next-image").disabled).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    window.document.querySelector("#next-image").click();
    expect(firstLink.querySelector("img")).toBe(firstImage);
    expect(window.document.querySelector("#image-preview-stage img").alt).toBe("学生第 2 张");
    expect(window.document.querySelector("#image-preview-position").textContent).toBe("第 2 / 2 张");
    expect(window.document.querySelector("#next-image").disabled).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    dialog.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    expect(window.document.querySelector("#image-preview-stage img")).toBe(firstImage);

    window.document.querySelector("#close-image-preview").click();
    expect(dialog.open).toBe(false);
    expect(firstLink.querySelector("img")).toBe(firstImage);
    expect(window.document.activeElement).toBe(firstLink);
  });

  it("supports teacher status galleries and closes from the backdrop", () => {
    const teacherLink = window.document.querySelector(".status-image-link");
    const teacherImage = teacherLink.querySelector("img");
    teacherLink.click();

    const dialog = window.document.querySelector("#image-preview-dialog");
    expect(window.document.querySelector("#image-preview-stage img")).toBe(teacherImage);
    dialog.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

    expect(dialog.open).toBe(false);
    expect(teacherLink.querySelector("img")).toBe(teacherImage);
  });

  it("ships one accessible, touch-sized preview dialog", () => {
    const page = new Window({ url: "https://homework.test/" });
    page.document.write(indexSource);
    const dialog = page.document.querySelector("#image-preview-dialog");

    expect(dialog?.getAttribute("aria-labelledby")).toBe("image-preview-title");
    expect(dialog?.querySelector("#image-preview-stage")).not.toBeNull();
    expect(dialog?.querySelector("#image-preview-position")?.getAttribute("aria-live")).toBe("polite");
    expect(dialog?.querySelector("#previous-image")).not.toBeNull();
    expect(dialog?.querySelector("#next-image")).not.toBeNull();
    expect(dialog?.querySelector("#close-image-preview")?.getAttribute("aria-label")).toContain("关闭");
    page.close();
  });
});
