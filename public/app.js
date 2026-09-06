import {
  createImageAssets,
  formatBytes,
  validateImageFiles,
  validateImageTotalSize,
} from "./image-tools.js";
import { createAsyncLock, createGenerationGate, createSubmissionLock } from "./ui-state.js";
import {
  assignmentActionConfirmation,
  assignmentActionLabel,
  assignmentActionRequest,
  assignmentPresentation,
  createAdminAssignmentScopeState,
  createAdminMutationCoordinator,
  createAdminScopeController,
  createAssignmentActionLock,
  createControlOperationTokens,
  deleteConfirmations,
  shouldApplyAdminActionEffect,
} from "./assignment-ui.js";
import { installImagePreview } from "./image-preview.js";

const state = { user: null, students: [], assignments: [] };
const preparedImages = new WeakMap();
const previewUrls = new WeakMap();
const selectionVersions = new WeakMap();
const authGeneration = createGenerationGate();
const studentLoadGeneration = createGenerationGate();
const adminScopeController = createAdminScopeController();
const adminAssignmentScopeState = createAdminAssignmentScopeState();
let adminMutationCoordinator = createAdminMutationCoordinator();
let assignmentActionLock = createAssignmentActionLock();
const adminControlTokens = createControlOperationTokens();
const loginControlTokens = createControlOperationTokens();
const submissionLock = createSubmissionLock();
const logoutLock = createAsyncLock();
const passwordChangeLock = createAsyncLock();

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function safeImageUrl(value) {
  try {
    const url = new URL(String(value ?? ""), window.location.origin);
    return url.origin === window.location.origin && url.pathname.startsWith("/api/")
      ? url.pathname + url.search + url.hash
      : "";
  } catch {
    return "";
  }
}

async function api(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options });
  const contentType = response.headers.get("content-type") || "";
  const body = response.status === 204
    ? null
    : contentType.includes("application/json")
      ? await response.json()
      : await response.text();
  if (!response.ok) throw new Error(body?.error || `请求失败（${response.status}）`);
  return body;
}

function toast(message, isError = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("error", isError);
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.hidden = true; }, 3200);
}

function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  if (busy) {
    if (!button.dataset.label) button.dataset.label = button.innerHTML;
    button.textContent = "处理中…";
  } else if (button.dataset.label) {
    button.innerHTML = button.dataset.label;
    delete button.dataset.label;
  }
}

const dateTimeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function formatDate(value) {
  return `${dateTimeFormat.format(new Date(value))}（北京时间）`;
}

function toDateTimeInput(value) {
  const date = new Date(value);
  const formatter = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    hour12: false,
  });
  return formatter.format(date).replace(" ", "T");
}

function defaultDueTime() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(20, 0, 0, 0);
  return toDateTimeInput(date.getTime());
}

function assignmentBadge(assignment) {
  if (assignment.submission) {
    return assignment.submission.isLate
      ? '<span class="badge danger">已补交</span>'
      : '<span class="badge success">已提交</span>';
  }
  return Date.now() > assignment.dueAt
    ? '<span class="badge danger">待补交</span>'
    : '<span class="badge pending">待提交</span>';
}

function startAuthTransition() {
  const authEpoch = authGeneration.next();
  studentLoadGeneration.next();
  adminScopeController.reset();
  adminMutationCoordinator = createAdminMutationCoordinator();
  assignmentActionLock = createAssignmentActionLock();
  const adminControls = $$("#admin-view button");
  adminControlTokens.reset(adminControls);
  adminControls.forEach((button) => {
    if (button.dataset.label) setBusy(button, false);
    button.disabled = false;
  });
  cleanupLiveSubmissionForms();
  if ($("#password-dialog")?.open) $("#password-dialog").close();
  return authEpoch;
}

function showLogin() {
  startAuthTransition();
  state.user = null;
  $("#login-view").hidden = false;
  $("#app-view").hidden = true;
  $("#admin-view").hidden = true;
  $("#student-view").hidden = true;
  $("#login-form").hidden = false;
  $("#logout-pending").hidden = true;
  resetLoginControl();
  $("#login-name").focus();
}

function resetLoginControl() {
  const button = $('#login-form button[type="submit"]');
  loginControlTokens.reset([button]);
  setBusy(button, false);
  button.disabled = false;
}

function showLogoutPending() {
  startAuthTransition();
  state.user = null;
  $("#login-view").hidden = false;
  $("#app-view").hidden = true;
  $("#admin-view").hidden = true;
  $("#student-view").hidden = true;
  $("#login-form").hidden = true;
  $("#logout-pending").hidden = false;
}

async function showApp(user) {
  const authEpoch = startAuthTransition();
  state.user = user;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  $("#current-user").textContent = user.role === "admin" ? `${user.name} · 老师` : user.name;
  if (user.role === "admin") {
    $("#admin-view").hidden = false;
    $("#student-view").hidden = true;
    updateAssignmentScopeControls();
    beginAdminAssignmentLoad(adminScopeController.scope, false);
    await loadAdmin(authEpoch);
  } else {
    $("#admin-view").hidden = true;
    $("#student-view").hidden = false;
    $("#student-greeting").textContent = user.name;
    await loadStudentAssignments(authEpoch);
  }
}

function updateAssignmentScopeControls() {
  $$(".assignment-scope-button").forEach((button) => {
    const active = button.dataset.scope === adminScopeController.scope;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
}

function isAdminScopeCurrent(authEpoch, scope) {
  return authGeneration.isCurrent(authEpoch)
    && state.user?.role === "admin"
    && adminScopeController.scope === scope
    && !$("#admin-view").hidden;
}

function isAdminSessionCurrent(authEpoch) {
  return authGeneration.isCurrent(authEpoch)
    && state.user?.role === "admin"
    && !$("#admin-view").hidden;
}

function isAdminScopeResponseCurrent(authEpoch, ticket) {
  return isAdminScopeCurrent(authEpoch, ticket.scope)
    && shouldApplyAdminActionEffect(adminScopeController, ticket);
}

async function loadAdmin(authEpoch = authGeneration.current(), ticket = adminScopeController.beginLoad()) {
  const [students, assignments] = await Promise.all([
    api("/api/admin/students"),
    api(ticket.endpoint),
  ]);
  if (!isAdminScopeResponseCurrent(authEpoch, ticket)) return;
  const assignmentView = adminAssignmentScopeState.succeed(ticket.scope, assignments.assignments);
  state.students = students.students;
  state.assignments = assignmentView.assignments;
  renderAdminSummary();
  renderStudentTargets();
  renderStudentList();
  renderAdminAssignments();
}

function beginAdminAssignmentLoad(scope, render = true) {
  const assignmentView = adminAssignmentScopeState.begin(scope);
  state.assignments = assignmentView.assignments;
  if (render) renderAdminAssignments();
}

function failAdminAssignmentLoad(scope, error) {
  const assignmentView = adminAssignmentScopeState.fail(scope, error);
  state.assignments = assignmentView.assignments;
  renderAdminAssignments();
}

async function reloadAdminAfterMutation(authEpoch) {
  const ticket = adminScopeController.beginLoad();
  beginAdminAssignmentLoad(ticket.scope);
  try {
    await loadAdmin(authEpoch, ticket);
    return { ticket };
  } catch (error) {
    if (isAdminScopeResponseCurrent(authEpoch, ticket)) failAdminAssignmentLoad(ticket.scope, error);
    throw { error, ticket };
  }
}

function runAdminBusinessMutation({ authEpoch, mutate, finalize }) {
  return adminMutationCoordinator.enqueue({
    mutate,
    isCurrent: () => isAdminSessionCurrent(authEpoch),
    finalize,
    refresh: () => reloadAdminAfterMutation(authEpoch),
  });
}

async function executeAdminBusinessMutation({ button, mutate, onMutationSuccess, successMessage }) {
  const authEpoch = authGeneration.current();
  const controlToken = button ? adminControlTokens.begin(button) : null;
  if (button) setBusy(button, true);
  const outcome = await adminMutationCoordinator.enqueue({
    mutate,
    isCurrent: () => isAdminSessionCurrent(authEpoch),
    finalize: ({ current }) => {
      if (current && button?.isConnected && adminControlTokens.isCurrent(button, controlToken)) {
        setBusy(button, false);
        adminControlTokens.clear(button, controlToken);
      }
    },
    onMutationSuccess,
    refresh: () => reloadAdminAfterMutation(authEpoch),
  });
  const message = (mutation) => typeof successMessage === "function" ? successMessage(mutation) : successMessage;
  if (outcome.kind === "mutation_error" && isAdminSessionCurrent(authEpoch)) {
    toast(outcome.error.message, true);
  } else if (outcome.kind === "reload_error" && isAdminScopeResponseCurrent(authEpoch, outcome.error.ticket)) {
    toast(`${message(outcome.mutation)}，但刷新失败：${outcome.error.error.message}`, true);
  } else if (outcome.kind === "success" && isAdminScopeResponseCurrent(authEpoch, outcome.refresh.ticket)) {
    toast(message(outcome.mutation));
  }
  return outcome;
}

function renderAdminSummary() {
  const missing = state.assignments.reduce((sum, assignment) => sum + (assignment.missing || 0), 0);
  $("#admin-summary").innerHTML = `<span>待收作业</span><strong>${missing}</strong><span>${state.students.length} 名学生 · ${state.assignments.length} 项作业</span>`;
}

function renderStudentTargets() {
  const container = $("#assignment-targets");
  if (state.students.length === 0) {
    container.innerHTML = '<div class="empty-note">先到“学生名单”中添加学生</div>';
    return;
  }
  container.innerHTML = state.students.map((student) => `
    <label class="check-item">
      <input type="checkbox" name="studentIds" value="${student.id}" />
      <span>${escapeHtml(student.displayName)}</span>
    </label>
  `).join("");
}

function renderStudentList() {
  const container = $("#student-list");
  if (state.students.length === 0) {
    container.innerHTML = '<div class="empty-note">名单还是空的</div>';
    return;
  }
  container.innerHTML = state.students.map((student, index) => `
    <div class="student-row">
      <div><strong>${String(index + 1).padStart(2, "0")} · ${escapeHtml(student.displayName)}</strong><small>账号：${escapeHtml(student.loginName)}</small></div>
      <div class="student-row-actions">
        <button class="text-button reset-student-password" type="button" data-id="${student.id}" data-name="${escapeHtml(student.displayName)}">重置密码</button>
        <button class="text-button delete-student danger-text" type="button" data-id="${student.id}" data-name="${escapeHtml(student.displayName)}">移除</button>
      </div>
    </div>
  `).join("");
  $$(".reset-student-password", container).forEach((button) => {
    button.addEventListener("click", () => resetStudentPassword(button));
  });
  $$(".delete-student", container).forEach((button) => {
    button.addEventListener("click", () => deleteStudent(button));
  });
}

function renderAdminAssignments() {
  const container = $("#admin-assignment-list");
  const assignmentView = adminAssignmentScopeState.snapshot();
  if (assignmentView.phase === "loading") {
    container.innerHTML = '<div class="empty-note">正在整理这个文件夹…</div>';
    return;
  }
  if (assignmentView.scope !== adminScopeController.scope) {
    container.innerHTML = '<div class="empty-note">正在切换任务范围…</div>';
    return;
  }
  if (assignmentView.phase === "error") {
    container.innerHTML = `<div class="empty-note">${escapeHtml(assignmentView.error)}</div>`;
    return;
  }
  if (assignmentView.assignments.length === 0) {
    container.innerHTML = adminScopeController.scope === "archived"
      ? '<div class="empty-note">归档夹里还没有任务。</div>'
      : '<div class="empty-note">还没有作业，从上面布置第一项吧。</div>';
    return;
  }
  container.innerHTML = state.assignments.map((assignment, index) => `
    <article class="assignment-card">
      <div class="assignment-index">${String(index + 1).padStart(2, "0")}</div>
      <div class="assignment-main">
        <h4>${escapeHtml(assignment.content)}</h4>
        <div class="meta-row">
          <span class="badge state-${escapeHtml(assignment.status)}">${escapeHtml(assignmentPresentation(assignment.status).label)}</span>
          <span>截止 ${formatDate(assignment.dueAt)}</span>
          <span class="badge success">已交 ${assignment.submitted}</span>
          <span class="badge ${assignment.missing ? "danger" : "success"}">未交 ${assignment.missing}</span>
          <span>共 ${assignment.total} 人</span>
        </div>
      </div>
      <div class="assignment-actions">${renderAdminAssignmentActions(assignment)}</div>
    </article>
  `).join("");
  $$(".assignment-action", container).forEach((button) => button.addEventListener("click", () => handleAssignmentAction(button)));
  $$(".save-due", container).forEach((button) => button.addEventListener("click", () => saveDueTime(button)));
}

function renderAdminAssignmentActions(assignment) {
  const presentation = assignmentPresentation(assignment.status);
  const id = Number(assignment.id);
  const buttons = presentation.actions.map((action) => {
    const classes = action === "view"
      ? "button button-secondary"
      : action === "delete"
        ? "button button-danger"
        : "button compact-button";
    return `<button class="${classes} assignment-action" type="button" data-action="${action}" data-id="${id}">${assignmentActionLabel(action)}</button>`;
  }).join("");
  const dueEditor = assignment.status === "archived" ? "" : `
    <label class="due-edit-label">完成时间
      <input class="due-edit" type="datetime-local" value="${escapeHtml(toDateTimeInput(assignment.dueAt))}" aria-label="修改完成时间" />
    </label>
    <button class="text-button save-due" type="button" data-id="${id}">保存完成时间</button>
  `;
  return `${buttons}${dueEditor}`;
}

function isStudentSessionCurrent(authEpoch) {
  return authGeneration.isCurrent(authEpoch)
    && state.user?.role === "student"
    && !$("#student-view").hidden;
}

async function loadStudentAssignments(authEpoch = authGeneration.current()) {
  const loadEpoch = studentLoadGeneration.next();
  let result;
  try {
    result = await api("/api/assignments");
  } catch (error) {
    if (isStudentSessionCurrent(authEpoch) && studentLoadGeneration.isCurrent(loadEpoch)) {
      cleanupLiveSubmissionForms();
      $("#student-assignment-list").innerHTML = `<div class="empty-note">${escapeHtml(error.message)}</div>`;
      toast(error.message, true);
    }
    return;
  }
  if (!isStudentSessionCurrent(authEpoch) || !studentLoadGeneration.isCurrent(loadEpoch)) return;
  state.assignments = result.assignments;
  const container = $("#student-assignment-list");
  cleanupSubmissionForms(container);
  if (state.assignments.length === 0) {
    container.innerHTML = '<div class="empty-note">老师暂时还没有给你布置作业。</div>';
    return;
  }
  container.innerHTML = state.assignments.map((assignment, index) => `
    <article class="assignment-card student-card">
      <div class="assignment-index">${String(index + 1).padStart(2, "0")}</div>
      <div class="assignment-main">
        <h4>${escapeHtml(assignment.content)}</h4>
        <div class="meta-row">
          <span>截止 ${formatDate(assignment.dueAt)}</span>
          ${assignmentBadge(assignment)}
          ${assignment.submission ? `<span>第 ${assignment.submission.version} 次提交 · ${formatDate(assignment.submission.submittedAt)}</span>` : ""}
        </div>
        ${renderSubmissionGallery(assignment.submission)}
        <form class="upload-zone submission-form" data-id="${assignment.id}" data-has-submission="${Boolean(assignment.submission)}">
          <label for="image-${assignment.id}">${assignment.submission ? "重新选择整组图片" : "选择作业图片"}</label>
          <div class="upload-row">
            <input id="image-${assignment.id}" name="images" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple required />
            <button class="button button-primary" type="submit">${assignment.submission ? "整体重新提交" : "提交作业"}</button>
          </div>
          <p class="upload-progress" aria-live="polite">请选择 1–12 张图片，系统会自动压缩并生成缩略图。</p>
          <div class="upload-preview-grid" aria-live="polite" aria-label="待提交图片预览"></div>
          <p class="form-hint">支持 JPG、PNG、WebP、GIF；每张不超过 8 MiB。图片会按选择顺序上传。</p>
        </form>
      </div>
    </article>
  `).join("");
  $$(".submission-form", container).forEach((form) => {
    const input = $("input[type=file]", form);
    input.addEventListener("change", () => { handleImageSelection(form); });
    form.addEventListener("submit", submitHomework);
  });
}

function renderSubmissionGallery(submission) {
  const images = [...(submission?.images ?? [])].sort((first, second) => first.position - second.position);
  if (images.length === 0) return "";
  return `
    <section class="submitted-gallery" aria-label="已提交作业图片">
      <p class="gallery-label">已提交 ${images.length} 张图片</p>
      <div class="image-gallery">
        ${images.map((image, index) => `
          <a href="${escapeHtml(image.url)}" target="_blank" rel="noopener" class="gallery-image-link">
            <img src="${escapeHtml(image.thumbnailUrl || image.url)}" alt="已提交作业第 ${index + 1} 张图片" loading="lazy" />
            <span>第 ${index + 1} 张 ↗</span>
          </a>
        `).join("")}
      </div>
    </section>
  `;
}

function resetPreparedSubmission(form) {
  selectionVersions.set(form, (selectionVersions.get(form) ?? 0) + 1);
  submissionLock.release(form);
  const urls = previewUrls.get(form) ?? [];
  urls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls.delete(form);
  preparedImages.delete(form);
  const previewGrid = $(".upload-preview-grid", form);
  if (previewGrid) previewGrid.replaceChildren();
  return selectionVersions.get(form);
}

function cleanupSubmissionForm(form) {
  resetPreparedSubmission(form);
  const input = $("input[type=file]", form);
  if (input) {
    input.value = "";
    input.disabled = false;
  }
  form.dataset.submitting = "";
  $$("button[type=submit]", form).forEach((control) => setBusy(control, false));
}

function cleanupSubmissionForms(root) {
  $$(".submission-form", root).forEach(cleanupSubmissionForm);
}

function cleanupLiveSubmissionForms() {
  cleanupSubmissionForms($("#student-assignment-list"));
}

function setUploadProgress(form, message) {
  const progress = $(".upload-progress", form);
  if (progress) progress.textContent = message;
}

function renderPreparedPreviews(form, assets) {
  const previewGrid = $(".upload-preview-grid", form);
  const files = assets.map((asset) => asset.image);
  const urls = files.map((file) => URL.createObjectURL(file));
  previewUrls.set(form, urls);
  previewGrid.innerHTML = files.map((file, index) => `
    <figure class="upload-preview-card">
      <img src="${urls[index]}" alt="待提交第 ${index + 1} 张图片：${escapeHtml(file.name)}" />
      <figcaption><strong>第 ${index + 1} 张</strong><span title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</span><small>${formatBytes(file.size)}</small></figcaption>
    </figure>
  `).join("");
}

async function handleImageSelection(form) {
  if (form.dataset.submitting === "true") return;
  const input = $("input[type=file]", form);
  const selectedFiles = Array.from(input.files ?? []);
  const version = resetPreparedSubmission(form);

  let files;
  try {
    files = validateImageFiles(selectedFiles);
  } catch (error) {
    cleanupSubmissionForm(form);
    setUploadProgress(form, error.message);
    toast(error.message, true);
    return;
  }

  setUploadProgress(form, "正在处理图片…");
  try {
    const assets = [];
    for (const file of files) {
      assets.push(await createImageAssets(file));
    }
    validateImageTotalSize(assets.map((asset) => asset.image));
    if (selectionVersions.get(form) !== version) return;
    preparedImages.set(form, assets);
    renderPreparedPreviews(form, assets);
    setUploadProgress(form, `已准备 ${assets.length} 张图片`);
  } catch (error) {
    if (selectionVersions.get(form) !== version) return;
    cleanupSubmissionForm(form);
    setUploadProgress(form, error.message || "图片处理失败，请重新选择");
    toast(error.message || "图片处理失败，请重新选择", true);
  }
}

async function submitHomework(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $("button[type=submit]", form);
  if (!submissionLock.acquire(form)) return;
  const authEpoch = authGeneration.current();
  const assets = preparedImages.get(form);
  if (!assets || assets.length < 1 || assets.length > 12) {
    submissionLock.release(form);
    return toast("请先准备 1 至 12 张图片", true);
  }
  if (form.dataset.hasSubmission === "true" && !confirm("本次图片会整体替换上一次提交，确定继续吗？")) {
    submissionLock.release(form);
    return;
  }
  const data = new FormData();
  for (const asset of assets) {
    data.append("images", asset.image);
    data.append("thumbnails", asset.thumbnail);
  }
  setSubmissionLocked(form, true);
  setUploadProgress(form, "正在上传…");
  try {
    const result = await api(`/api/assignments/${form.dataset.id}/submission`, { method: "POST", body: data });
    if (!isStudentSessionCurrent(authEpoch)) return;
    cleanupSubmissionForm(form);
    toast(result.submission.isLate ? "已补交，老师可以看到啦" : "提交成功");
    await loadStudentAssignments(authEpoch);
  } catch (error) {
    if (!isStudentSessionCurrent(authEpoch)) return;
    setUploadProgress(form, `上传失败：${error.message}`);
    toast(error.message, true);
  } finally {
    submissionLock.release(form);
    if (isStudentSessionCurrent(authEpoch) && form.isConnected) setSubmissionLocked(form, false);
  }
}

function setSubmissionLocked(form, locked) {
  form.dataset.submitting = locked ? "true" : "";
  const input = $("input[type=file]", form);
  if (input) input.disabled = locked;
  $$("button[type=submit]", form).forEach((control) => setBusy(control, locked));
}

function currentAdminAssignment(id) {
  const assignmentId = Number(id);
  if (!Number.isInteger(assignmentId)) return undefined;
  const assignment = state.assignments.find((item) => item.id === assignmentId);
  const belongsToScope = adminScopeController.scope === "archived"
    ? assignment?.status === "archived"
    : assignment?.status === "published" || assignment?.status === "withdrawn";
  return belongsToScope ? assignment : undefined;
}

async function handleAssignmentAction(button) {
  if (button.dataset.busy === "true") return;
  const assignment = currentAdminAssignment(button.dataset.id);
  if (!assignment) return toast("这项任务已不在当前列表中，请刷新后重试", true);
  const action = button.dataset.action;
  if (action === "view") return openStatus(assignment.id);
  if (!assignmentPresentation(assignment.status).actions.includes(action)) {
    return toast("这项任务当前不能执行该操作，请刷新后重试", true);
  }
  if (action === "delete") {
    const [firstPrompt, secondPrompt] = deleteConfirmations();
    if (!confirm(firstPrompt) || !confirm(secondPrompt)) return;
  } else {
    const confirmation = assignmentActionConfirmation(action, assignment);
    if (!confirmation) return toast("未知的任务操作", true);
    if (!confirm(confirmation)) return;
  }
  const actionLock = assignmentActionLock;
  if (!actionLock.acquire(assignment.id)) return toast("这项任务正在处理中，请稍候", true);
  const request = assignmentActionRequest(assignment.id, action);
  if (!request) {
    actionLock.release(assignment.id);
    return toast("未知的任务操作", true);
  }

  const authEpoch = authGeneration.current();
  const originScope = adminScopeController.scope;
  const controlToken = adminControlTokens.begin(button);
  button.dataset.busy = "true";
  setBusy(button, true);
  const outcome = await runAdminBusinessMutation({
    authEpoch,
    mutate: () => api(request.path, request.options),
    finalize: ({ current }) => {
      actionLock.release(assignment.id);
      if (current && button.isConnected && adminControlTokens.isCurrent(button, controlToken)) {
        setBusy(button, false);
        button.dataset.busy = "";
        adminControlTokens.clear(button, controlToken);
      }
    },
  });
  if (outcome.kind === "mutation_error" && isAdminScopeCurrent(authEpoch, originScope)) {
    toast(outcome.error.message, true);
  } else if (outcome.kind === "reload_error" && isAdminScopeResponseCurrent(authEpoch, outcome.error.ticket)) {
    toast(`操作已完成，但刷新失败：${outcome.error.error.message}`, true);
  } else if (outcome.kind === "success" && isAdminScopeResponseCurrent(authEpoch, outcome.refresh.ticket)) {
    toast(action === "delete" ? "已永久删除归档任务" : `${assignmentActionLabel(action)}成功`);
  }
}

function renderStatusGallery(student) {
  const images = [...(student.submission?.images ?? [])]
    .sort((first, second) => first.position - second.position);
  if (images.length === 0) return "";
  return `
    <section class="status-gallery" aria-label="${escapeHtml(student.name)} 的提交图片">
      <div class="status-image-grid">
        ${images.map((image, index) => {
          const url = escapeHtml(safeImageUrl(image.url));
          const thumbnailUrl = escapeHtml(safeImageUrl(image.thumbnailUrl || image.url));
          const position = index + 1;
          return `<a href="${url}" target="_blank" rel="noopener" class="status-image-link">
            <img src="${thumbnailUrl}" alt="${escapeHtml(student.name)} 的第 ${position} 张提交图片" loading="lazy" />
            <span>第 ${position} 张</span>
          </a>`;
        }).join("")}
      </div>
    </section>
  `;
}

async function openStatus(id) {
  const assignment = currentAdminAssignment(id);
  if (!assignment) return toast("这项任务已不在当前列表中，请刷新后重试", true);
  const authEpoch = authGeneration.current();
  const ticket = adminScopeController.current();
  const dialog = $("#status-dialog");
  $("#dialog-content").innerHTML = '<div class="empty-note">正在核对提交情况…</div>';
  dialog.showModal();
  try {
    const result = await api(`/api/admin/assignments/${assignment.id}/status`);
    if (!isAdminScopeResponseCurrent(authEpoch, ticket) || !dialog.open) return;
    $("#dialog-title").textContent = result.assignment.content;
    $("#dialog-content").innerHTML = `
      <div class="dialog-summary">
        <div class="dialog-stat"><span>全部</span><strong>${result.summary.total}</strong></div>
        <div class="dialog-stat"><span>已交</span><strong>${result.summary.submitted}</strong></div>
        <div class="dialog-stat"><span>未交</span><strong>${result.summary.missing}</strong></div>
      </div>
      <div class="status-students">
        ${result.students.map((student) => `
          <div class="status-row">
            <div class="status-copy"><strong>${escapeHtml(student.name)}</strong><div>${student.status === "missing" ? '<span class="badge danger">未提交</span>' : `<span class="badge ${student.submission.isLate ? "danger" : "success"}">${student.submission.isLate ? "迟交" : "按时提交"}</span> <small>${formatDate(student.submission.submittedAt)} · 第 ${student.submission.version} 次</small>`}</div>${student.submission ? renderStatusGallery(student) : ""}</div>
          </div>
        `).join("")}
      </div>
    `;
  } catch (error) {
    if (isAdminScopeResponseCurrent(authEpoch, ticket) && dialog.open) {
      $("#dialog-content").innerHTML = `<div class="empty-note">${escapeHtml(error.message)}</div>`;
    }
  }
}

async function saveDueTime(button) {
  const assignment = currentAdminAssignment(button.dataset.id);
  if (!assignment || assignment.status === "archived") {
    return toast("这项任务已不在当前列表中，请刷新后重试", true);
  }
  const input = $(".due-edit", button.parentElement);
  if (!input.value) return toast("请选择完成时间", true);
  const authEpoch = authGeneration.current();
  const originScope = adminScopeController.scope;
  const controlToken = adminControlTokens.begin(button);
  setBusy(button, true);
  const outcome = await runAdminBusinessMutation({
    authEpoch,
    mutate: () => api(`/api/admin/assignments/${assignment.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dueAt: new Date(input.value).toISOString() }),
    }),
    finalize: ({ current }) => {
      if (current && button.isConnected && adminControlTokens.isCurrent(button, controlToken)) {
        setBusy(button, false);
        adminControlTokens.clear(button, controlToken);
      }
    },
  });
  if (outcome.kind === "mutation_error" && isAdminScopeCurrent(authEpoch, originScope)) {
    toast(outcome.error.message, true);
  } else if (outcome.kind === "reload_error" && isAdminScopeResponseCurrent(authEpoch, outcome.error.ticket)) {
    toast(`完成时间已更新，但刷新失败：${outcome.error.error.message}`, true);
  } else if (outcome.kind === "success" && isAdminScopeResponseCurrent(authEpoch, outcome.refresh.ticket)) {
    toast("完成时间已更新，迟交状态已重新计算");
  }
}

async function deleteStudent(button) {
  if (!confirm(`确定移除“${button.dataset.name}”吗？该学生的提交记录和图片也会删除。`)) return;
  await executeAdminBusinessMutation({
    button,
    mutate: () => api(`/api/admin/students/${button.dataset.id}`, { method: "DELETE" }),
    successMessage: "学生已移除",
  });
}

async function resetStudentPassword(button) {
  if (!confirm(`确定把“${button.dataset.name}”的密码重置为 1234 吗？该学生当前所有登录都会退出。`)) return;
  await executeAdminBusinessMutation({
    button,
    mutate: () => api(`/api/admin/students/${button.dataset.id}/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESET_STUDENT_PASSWORD" }),
    }),
    successMessage: "密码已重置为 1234",
  });
}

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (logoutLock.isLocked()) return;
  const loginForm = event.currentTarget;
  const button = $("button[type=submit]", loginForm);
  const form = new FormData(loginForm);
  const loginControlToken = loginControlTokens.begin(button);
  const loginEpoch = startAuthTransition();
  setBusy(button, true);
  try {
    const result = await api("/api/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.get("name"), password: form.get("password") }),
    });
    if (!authGeneration.isCurrent(loginEpoch)) return;
    loginForm.reset();
    await showApp(result.user);
  } catch (error) {
    if (authGeneration.isCurrent(loginEpoch)) toast(error.message, true);
  } finally {
    if (loginControlTokens.isCurrent(button, loginControlToken)) {
      setBusy(button, false);
      loginControlTokens.clear(button, loginControlToken);
    }
  }
});

$("#logout-button").addEventListener("click", async () => {
  if (!logoutLock.acquire()) return;
  showLogoutPending();
  try {
    await api("/api/logout", { method: "POST" });
  } catch {
    toast("退出请求未完成，请重新登录", true);
  } finally {
    logoutLock.release();
    showLogin();
  }
});

$$(".tab-button").forEach((button) => {
  button.addEventListener("click", () => {
    $$(".tab-button").forEach((item) => item.classList.toggle("active", item === button));
    $("#admin-assignments-panel").hidden = button.dataset.tab !== "assignments";
    $("#admin-students-panel").hidden = button.dataset.tab !== "students";
  });
});

$$(".assignment-scope-button").forEach((button) => {
  button.addEventListener("click", async () => {
    const scope = button.dataset.scope;
    if (scope !== "current" && scope !== "archived") return;
    if (adminScopeController.scope === scope) return;
    const ticket = adminScopeController.select(scope);
    updateAssignmentScopeControls();
    beginAdminAssignmentLoad(scope);
    try {
      await loadAdmin(authGeneration.current(), ticket);
    } catch (error) {
      if (isAdminScopeResponseCurrent(authGeneration.current(), ticket)) {
        failAdminAssignmentLoad(scope, error);
        toast(error.message, true);
      }
    }
  });
});

$("#student-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("button[type=submit]", event.currentTarget);
  const raw = $("#student-names").value;
  const names = raw.split(/[\n,，]+/).map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return toast("请至少输入一个姓名", true);
  await executeAdminBusinessMutation({
    button,
    mutate: () => api("/api/admin/students", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names }),
    }),
    onMutationSuccess: () => { $("#student-names").value = ""; },
    successMessage: (result) => result.duplicates.length
      ? `新增 ${result.added} 人，跳过 ${result.duplicates.length} 个重复姓名`
      : `已添加 ${result.added} 名学生`,
  });
});

$("#clear-students").addEventListener("click", async () => {
  if (!confirm("确定清空全部学生吗？所有提交记录和截图也会永久删除。")) return;
  if (!confirm("请再次确认：真的要清空全部学生？")) return;
  await executeAdminBusinessMutation({
    button: $("#clear-students"),
    mutate: () => api("/api/admin/students", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "CLEAR_ALL" }),
    }),
    successMessage: "学生名单已清空",
  });
});

$("#assignment-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("button[type=submit]", event.currentTarget);
  const studentIds = $$("input[name=studentIds]:checked", event.currentTarget).map((input) => Number(input.value));
  if (studentIds.length === 0) return toast("请至少选择一名学生", true);
  const dueAt = $("#assignment-due").value;
  await executeAdminBusinessMutation({
    button,
    mutate: () => api("/api/admin/assignments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: $("#assignment-content").value,
        dueAt: new Date(dueAt).toISOString(),
        studentIds,
      }),
    }),
    onMutationSuccess: () => {
      $("#assignment-content").value = "";
      $$("input[name=studentIds]:checked").forEach((input) => { input.checked = false; });
    },
    successMessage: "作业已发布",
  });
});

$("#toggle-all-students").addEventListener("click", () => {
  const boxes = $$("#assignment-targets input[type=checkbox]");
  const shouldCheck = boxes.some((box) => !box.checked);
  boxes.forEach((box) => { box.checked = shouldCheck; });
  $("#toggle-all-students").textContent = shouldCheck ? "取消全选" : "全选";
});

$("#refresh-admin").addEventListener("click", async () => {
  const authEpoch = authGeneration.current();
  const ticket = adminScopeController.beginLoad();
  beginAdminAssignmentLoad(ticket.scope);
  try {
    await loadAdmin(authEpoch, ticket);
    if (isAdminScopeResponseCurrent(authEpoch, ticket)) toast("已刷新");
  } catch (error) {
    if (isAdminScopeResponseCurrent(authEpoch, ticket)) {
      failAdminAssignmentLoad(ticket.scope, error);
      toast(error.message, true);
    }
  }
});

$("#close-dialog").addEventListener("click", () => $("#status-dialog").close());
$("#status-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) event.currentTarget.close();
});

function closePasswordDialog() {
  const dialog = $("#password-dialog");
  if (dialog.open) dialog.close();
}

$("#change-password-button").addEventListener("click", () => {
  const form = $("#password-form");
  form.reset();
  $("#password-dialog").showModal();
  $("#current-password").focus();
});
$("#close-password-dialog").addEventListener("click", closePasswordDialog);
$("#cancel-password-change").addEventListener("click", closePasswordDialog);
$("#password-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closePasswordDialog();
});
$("#password-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const currentPassword = form.elements.currentPassword.value;
  const newPassword = form.elements.newPassword.value;
  const confirmPassword = form.elements.confirmPassword.value;
  if (!/^[\x21-\x7E]{6,8}$/.test(newPassword)) {
    return toast("新密码应为 6 至 8 个字母、数字或符号，不能包含空格", true);
  }
  if (newPassword !== confirmPassword) return toast("两次输入的新密码不一致", true);
  if (newPassword === currentPassword) return toast("新密码不能与当前密码相同", true);
  if (!passwordChangeLock.acquire()) return;
  const button = $("button[type=submit]", form);
  setBusy(button, true);
  try {
    await api("/api/me/password", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    form.reset();
    closePasswordDialog();
    toast("密码已修改，其他设备已退出登录");
  } catch (error) {
    toast(error.message, true);
  } finally {
    passwordChangeLock.release();
    setBusy(button, false);
  }
});

installImagePreview(document);

$("#assignment-due").value = defaultDueTime();

(async function boot() {
  const bootEpoch = authGeneration.current();
  try {
    const result = await api("/api/me");
    if (authGeneration.isCurrent(bootEpoch)) await showApp(result.user);
  } catch {
    if (authGeneration.isCurrent(bootEpoch)) showLogin();
  } finally {
    $("#loading").hidden = true;
  }
})();
