import { describe, expect, it } from "vitest";
import appSource from "../public/app.js?raw";
import indexSource from "../public/index.html?raw";

describe("login form handling", () => {
  it("requires a password for every account and explains the student default", () => {
    expect(indexSource).not.toMatch(/id="password-group"[^>]*hidden/);
    expect(indexSource).toMatch(/id="login-password"[^>]*required/);
    expect(indexSource).toContain("初始密码为 1234");
  });

  it("keeps the submitted form before awaiting the login request", () => {
    const handler = appSource.match(
      /\$\("#login-form"\)\.addEventListener\("submit", async \(event\) => \{[\s\S]*?\n\}\);/,
    )?.[0];

    expect(handler).toBeDefined();
    expect(handler).toContain("const loginForm = event.currentTarget;");
    expect(handler!.indexOf("const loginForm = event.currentTarget;")).toBeLessThan(
      handler!.indexOf("await api"),
    );
    expect(handler).toContain("loginForm.reset();");
    expect(handler).not.toContain("event.currentTarget.reset();");
  });

  it("waits for logout settlement before reopening login", () => {
    const handler = appSource.match(
      /\$\("#logout-button"\)\.addEventListener\("click", async \(\) => \{[\s\S]*?\n\}\);/,
    )?.[0];

    expect(handler).toBeDefined();
    expect(handler).toContain("showLogoutPending();");
    expect(handler).toContain("logoutLock.acquire()");
    expect(handler!.indexOf("await api")).toBeLessThan(handler!.lastIndexOf("showLogin();"));
  });
});

describe("submission form handling", () => {
  it("loads the student app as a browser module", () => {
    expect(indexSource).toContain('<script type="module" src="/app.js"></script>');
    expect(appSource).toContain('from "./image-tools.js"');
    expect(appSource).toMatch(/import\s*\{[^}]*createImageAssets[^}]*formatBytes[^}]*validateImageFiles[^}]*\}/);
  });

  it("renders an accessible multi-image upload form", () => {
    expect(appSource).toContain('name="images"');
    expect(appSource).toContain("multiple");
    expect(appSource).toContain('accept="image/jpeg,image/png,image/webp,image/gif"');
    expect(appSource).toContain('aria-live="polite"');
    expect(appSource).toContain("upload-preview-grid");
  });

  it("prepares files outside global JSON state and posts paired image fields", () => {
    expect(appSource).toContain("const preparedImages = new WeakMap()");
    expect(appSource).toContain("const previewUrls = new WeakMap()");
    expect(appSource).toContain('data.append("images", asset.image);');
    expect(appSource).toContain('data.append("thumbnails", asset.thumbnail);');
    expect(appSource).toContain("validateImageFiles");
    expect(appSource).toContain("createImageAssets");
  });

  it("guards stale selections and revokes preview object URLs", () => {
    expect(appSource).toContain("selectionVersion");
    expect(appSource).toContain("URL.revokeObjectURL");
    expect(appSource).toContain("cleanupSubmissionForm");
  });

  it("invalidates student rendering on auth transitions and locks uploads", () => {
    expect(appSource).toContain("authGeneration");
    expect(appSource).toContain("cleanupLiveSubmissionForms");
    expect(appSource).toContain("form.dataset.submitting");
    expect(appSource).toContain("input.disabled = locked");
    expect(appSource).toContain("isStudentSessionCurrent");
  });

  it("confirms an existing submission before replacing the whole image set", () => {
    expect(appSource).toContain("本次图片会整体替换上一次提交，确定继续吗？");
    expect(appSource).toContain("整体重新提交");
    expect(appSource).toContain("submission?.images");
  });
});

describe("assignment attachments on the web", () => {
  it("wires the compose form attachment input and uploads before publish", () => {
    expect(indexSource).toContain('id="attachment-input"');
    expect(indexSource).toContain('accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"');
    expect(appSource).toContain('$("#attachment-input").addEventListener("change"');
    expect(appSource).toContain('api("/api/admin/attachment-uploads"');
    expect(appSource).toContain("attachmentUploadKeys: composeAttachments.map((item) => item.uploadKey)");
    expect(appSource).toContain("附件还在上传中，请稍候");
  });

  it("dedupes the same file picked repeatedly within 3 seconds", () => {
    // 防手抖/弱网重选：同一文件 3 秒内重复入队即跳过，避免重复上传。
    expect(appSource).toContain("const fingerprint = `${file.name}::${file.size}`");
    expect(appSource).toContain("item.fingerprint === fingerprint && now - item.queuedAt < 3000");
  });

  it("renders student attachment links: images open inline, PDFs download", () => {
    const render = appSource.match(/function renderAttachmentList\([\s\S]*?\n\}/)?.[0];
    expect(render).toBeDefined();
    expect(render).toContain("/api/attachments/${attachment.id}");
    expect(render).toContain('target="_blank" rel="noopener"');
    expect(render).toContain('download="${escapeHtml(attachment.fileName)}"');
  });

  it("filters the review dialog students by tappable stat buttons", () => {
    expect(appSource).toContain('data-status-filter="submitted"');
    expect(appSource).toContain('data-status-filter="missing"');
    expect(appSource).toContain("function applyStatusFilter(filter)");
    expect(appSource).toContain('(filter === "submitted") === (student.status !== "missing")');
  });
});
