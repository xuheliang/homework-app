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
import {
  cleanupConfirmationState,
  findStudentMatch,
  importPreviewPresentation,
  questionDraftStatus,
} from "./classroom-ui.js";
import {
  buildAnswerPayload,
  feedbackLabel,
  galleryLinkRequest,
  reminderReadRequest,
  sortReminders,
} from "./submission-ui.js";

const state = {
  user: null,
  students: [],
  classes: [],
  assignments: [],
  reminders: [],
  unreadReminders: 0,
  studentClassFilter: "all",
  importPreview: null,
  cleanupPreview: null,
};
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
const passwordResetLock = createAsyncLock();
const SECURITY_QUESTION_LABELS = { 1: "爸爸的名字", 2: "妈妈的名字" };
const GALLERY_THUMBNAIL_QUERY = "kind=thumbnail";
const GALLERY_ORIGINAL_QUERY = "kind=original";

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
    if (url.origin === window.location.origin && url.pathname.startsWith("/api/")) {
      return url.pathname + url.search + url.hash;
    }
    return url.protocol === "https:" ? url.href : "";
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
  if (!response.ok) {
    const error = new Error(body?.error || `请求失败（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return body;
}

const MAX_ATTACHMENTS = 9;
const MAX_ATTACHMENT_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENT_PDF_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_TYPES = new Set([
  "image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf",
]);

// 布置作业时的附件暂存：选中即上传，发布时随 uploadKey 认领。
const composeAttachments = [];

function composeUploadKey() {
  return `attachment_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function renderComposeAttachments() {
  const list = $("#attachment-list");
  if (!list) return;
  list.innerHTML = composeAttachments.map((item) => `
    <li class="attachment-row" data-key="${item.key}">
      <span class="attachment-icon" aria-hidden="true">${item.file.type === "application/pdf" ? "📄" : "🖼"}</span>
      <span class="attachment-info">
        <span class="attachment-name">${escapeHtml(item.file.name)}</span>
        <small class="attachment-meta">${formatBytes(item.file.size)} · ${item.statusText}</small>
      </span>
      <button class="text-button danger" type="button" data-remove-attachment="${item.key}">删除</button>
    </li>
  `).join("");
  $$("[data-remove-attachment]", list).forEach((button) => {
    button.addEventListener("click", () => removeComposeAttachment(button.dataset.removeAttachment));
  });
}

async function uploadComposeAttachment(item) {
  const form = new FormData();
  form.append("uploadKey", item.uploadKey);
  form.append("file", item.file);
  try {
    await api("/api/admin/attachment-uploads", { method: "POST", body: form });
    item.status = "done";
    item.statusText = "已上传";
  } catch (error) {
    item.status = "error";
    item.statusText = error.message || "上传失败";
  }
  // 教师可能已删除该行
  if (composeAttachments.includes(item)) renderComposeAttachments();
}

async function removeComposeAttachment(key) {
  const index = composeAttachments.findIndex((item) => item.key === key);
  if (index < 0) return;
  const [item] = composeAttachments.splice(index, 1);
  renderComposeAttachments();
  if (item.status === "done") {
    try {
      await api(`/api/admin/attachment-uploads/${encodeURIComponent(item.uploadKey)}`, { method: "DELETE" });
    } catch {
      // 删除失败由 24h 暂存清扫兜底，不阻断教师操作。
    }
  }
}

function toast(message, isError = false) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.toggle("error", isError);
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.hidden = true; }, 3200);
}

// Modal 对话框处于浏览器 top layer，#toast 会被其背景遮挡，
// 因此弹窗表单的校验/请求错误一律显示在表单内的 .form-error 行上。
function showFormError(form, message) {
  const element = form.querySelector(".form-error");
  if (!element) return toast(message, true);
  element.textContent = message;
  element.hidden = false;
}

function clearFormError(form) {
  const element = form.querySelector(".form-error");
  if (element) {
    element.textContent = "";
    element.hidden = true;
  }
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
  state.reminders = [];
  state.unreadReminders = 0;
  state.importPreview = null;
  state.cleanupPreview = null;
  if ($("#password-dialog")?.open) $("#password-dialog").close();
  if ($("#password-reset-dialog")?.open) $("#password-reset-dialog").close();
  if ($("#import-preview-dialog")?.open) $("#import-preview-dialog").close();
  if ($("#status-dialog")?.open) $("#status-dialog").close();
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
  const [students, assignments, classes] = await Promise.all([
    api("/api/admin/students"),
    api(ticket.endpoint),
    api("/api/admin/classes"),
  ]);
  if (!isAdminScopeResponseCurrent(authEpoch, ticket)) return;
  const assignmentView = adminAssignmentScopeState.succeed(ticket.scope, assignments.assignments);
  state.students = students.students;
  state.classes = classes.classes;
  state.assignments = assignmentView.assignments;
  renderAdminSummary();
  renderStudentTargets();
  renderClassroomControls(classes.unassignedCount);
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
  const classContainer = $("#assignment-class-targets");
  classContainer.innerHTML = state.classes.length
    ? state.classes.map((classView) => `
      <label class="check-item class-target-item">
        <input type="checkbox" name="classIds" value="${classView.id}" />
        <span>${escapeHtml(classView.name)} · ${classView.studentCount} 人</span>
      </label>
    `).join("")
    : '<div class="empty-note">还没有班级，可直接指定学生</div>';
  if (state.students.length === 0) {
    container.innerHTML = '<div class="empty-note">先到“班级与学生”中添加学生</div>';
    return;
  }
  container.innerHTML = state.students.map((student) => `
    <label class="check-item">
      <input type="checkbox" name="studentIds" value="${student.id}" />
      <span>${escapeHtml(student.displayName)}${student.className ? ` · ${escapeHtml(student.className)}` : " · 未分班"}</span>
    </label>
  `).join("");
  $$("input[name=classIds]", classContainer).forEach((input) => input.addEventListener("change", syncAssignmentStudentTargets));
  $$("input[name=studentIds]", container).forEach((input) => input.addEventListener("change", () => {
    input.dataset.touched = "true";
    updateAssignmentTargetSummary();
  }));
  updateAssignmentTargetSummary();
}

function selectedAssignmentClassIds() {
  return new Set($$("#assignment-class-targets input[name=classIds]:checked").map((input) => Number(input.value)));
}

function syncAssignmentStudentTargets() {
  const selectedClasses = selectedAssignmentClassIds();
  $$("#assignment-targets input[name=studentIds]").forEach((input) => {
    if (input.dataset.touched === "true") return;
    const student = state.students.find((item) => Number(item.id) === Number(input.value));
    input.checked = Boolean(student?.classId && selectedClasses.has(Number(student.classId)));
  });
  updateAssignmentTargetSummary();
}

function updateAssignmentTargetSummary() {
  const selected = $$("#assignment-targets input[name=studentIds]:checked").length;
  $("#assignment-target-summary").textContent = `${selected} 人`;
}

function renderClassroomControls(unassignedCount = state.students.filter((student) => !student.classId).length) {
  const classList = $("#class-list");
  classList.innerHTML = `
    <button class="class-chip ${state.studentClassFilter === "all" ? "active" : ""}" type="button" data-class-filter="all">全部 ${state.students.length}</button>
    <button class="class-chip ${state.studentClassFilter === "unassigned" ? "active" : ""}" type="button" data-class-filter="unassigned">未分班 ${unassignedCount}</button>
    ${state.classes.map((classView) => `
      <div class="class-chip-group">
        <button class="class-chip ${String(state.studentClassFilter) === String(classView.id) ? "active" : ""}" type="button" data-class-filter="${classView.id}">${escapeHtml(classView.name)} ${classView.studentCount}</button>
        <button class="class-mini-action rename-class" type="button" data-id="${classView.id}" data-name="${escapeHtml(classView.name)}" aria-label="重命名 ${escapeHtml(classView.name)}">改</button>
        <button class="class-mini-action delete-class danger-text" type="button" data-id="${classView.id}" data-name="${escapeHtml(classView.name)}" aria-label="删除 ${escapeHtml(classView.name)}">删</button>
      </div>
    `).join("")}
  `;
  const filters = $("#student-class-filters");
  filters.innerHTML = `
    <button class="class-filter ${state.studentClassFilter === "all" ? "active" : ""}" type="button" data-class-filter="all">全部</button>
    <button class="class-filter ${state.studentClassFilter === "unassigned" ? "active" : ""}" type="button" data-class-filter="unassigned">未分班</button>
    ${state.classes.map((classView) => `<button class="class-filter ${String(state.studentClassFilter) === String(classView.id) ? "active" : ""}" type="button" data-class-filter="${classView.id}">${escapeHtml(classView.name)}</button>`).join("")}
  `;
  const rosterClass = $("#roster-class");
  const previous = rosterClass.value;
  rosterClass.innerHTML = state.classes.length
    ? `<option value="">请选择班级</option>${state.classes.map((classView) => `<option value="${classView.id}">${escapeHtml(classView.name)}</option>`).join("")}`
    : '<option value="">请先新建班级</option>';
  if ([...rosterClass.options].some((option) => option.value === previous)) rosterClass.value = previous;
  $$('[data-class-filter]', classList).concat($$('[data-class-filter]', filters)).forEach((button) => {
    button.addEventListener("click", () => {
      state.studentClassFilter = button.dataset.classFilter;
      renderClassroomControls(unassignedCount);
      renderStudentList();
    });
  });
  $$(".rename-class", classList).forEach((button) => button.addEventListener("click", () => renameClass(button)));
  $$(".delete-class", classList).forEach((button) => button.addEventListener("click", () => removeClass(button)));
}

function renderStudentList() {
  const container = $("#student-list");
  const query = $("#student-search").value.trim().toLowerCase();
  const students = state.students.filter((student) => {
    const matchesClass = state.studentClassFilter === "all"
      || (state.studentClassFilter === "unassigned" && !student.classId)
      || String(student.classId) === String(state.studentClassFilter);
    const matchesQuery = !query
      || student.displayName.toLowerCase().includes(query)
      || student.loginName.toLowerCase().includes(query);
    return matchesClass && matchesQuery;
  });
  if (students.length === 0) {
    container.innerHTML = '<div class="empty-note">名单还是空的</div>';
    return;
  }
  container.innerHTML = students.map((student, index) => `
    <div class="student-row" data-student-id="${student.id}">
      <div><strong>${String(index + 1).padStart(2, "0")} · ${escapeHtml(student.displayName)}</strong><small>账号：${escapeHtml(student.loginName)} · ${escapeHtml(student.className || "未分班")}</small></div>
      <div class="student-row-actions">
        <label class="student-class-select-label">班级
          <select class="student-class-select" data-id="${student.id}">
            <option value="" ${student.classId == null ? "selected" : ""}>未分班</option>
            ${state.classes.map((classView) => `<option value="${classView.id}" ${student.classId === classView.id ? "selected" : ""}>${escapeHtml(classView.name)}</option>`).join("")}
          </select>
        </label>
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
  $$(".student-class-select", container).forEach((select) => {
    select.addEventListener("change", () => moveStudentToClass(select));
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
    const [assignments, reminders] = await Promise.all([
      api("/api/assignments"),
      api("/api/reminders").catch(() => ({ reminders: [], unreadCount: 0 })),
    ]);
    result = assignments;
    state.reminders = reminders.reminders;
    state.unreadReminders = reminders.unreadCount;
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
  renderReminders();
  const container = $("#student-assignment-list");
  cleanupSubmissionForms(container);
  if (state.assignments.length === 0) {
    container.innerHTML = '<div class="empty-note">老师暂时还没有给你布置作业。</div>';
    return;
  }
  container.innerHTML = state.assignments.map((assignment, index) => `
    <article class="assignment-card student-card" data-assignment-id="${assignment.id}">
      <div class="assignment-index">${String(index + 1).padStart(2, "0")}</div>
      <div class="assignment-main">
        <h4>${escapeHtml(assignment.content)}</h4>
        <div class="meta-row">
          <span>截止 ${formatDate(assignment.dueAt)}</span>
          ${assignmentBadge(assignment)}
          ${assignment.submission ? `<span>第 ${assignment.submission.version} 次提交 · ${formatDate(assignment.submission.submittedAt)}</span>` : ""}
        </div>
        ${renderAttachmentList(assignment)}
        ${renderSubmittedPanel(assignment)}
        <form class="upload-zone submission-form" data-id="${assignment.id}" data-has-submission="${Boolean(assignment.submission)}">
          <div class="form-panel upload-panel">
            <label for="image-${assignment.id}">${assignment.submission ? "重新选择整组图片" : "选择作业图片"}</label>
            <div class="upload-row">
              <input id="image-${assignment.id}" name="images" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple required />
            </div>
            <p class="upload-progress" aria-live="polite">请选择 1–12 张图片，系统会自动压缩并生成缩略图。</p>
            <div class="upload-preview-grid" aria-live="polite" aria-label="待提交图片预览"></div>
            <p class="form-hint">支持 JPG、PNG、WebP、GIF；每张不超过 8 MiB。图片会按选择顺序上传。</p>
          </div>
          ${renderQuestionAnswers(assignment)}
          <div class="submit-row">
            <button class="button button-primary" type="submit">${assignment.submission ? "整体重新提交" : "提交作业"}</button>
          </div>
        </form>
        ${renderStudentFeedback(assignment)}
      </div>
    </article>
  `).join("");
  $$(".submission-form", container).forEach((form) => {
    const input = $("input[type=file]", form);
    input.addEventListener("change", () => { handleImageSelection(form); });
    form.addEventListener("submit", submitHomework);
  });
  loadVisibleGalleryThumbnails(container);
}

function renderAttachmentList(assignment) {
  const attachments = assignment.attachments || [];
  if (!attachments.length) return "";
  const rows = attachments.map((attachment) => {
    const isPdf = attachment.contentType === "application/pdf";
    const url = `/api/attachments/${attachment.id}`;
    // 同源 cookie 鉴权，直接链接即可：图片新窗口查看，PDF 下载保存。
    const attrs = isPdf ? `download="${escapeHtml(attachment.fileName)}"` : 'target="_blank" rel="noopener"';
    return `
      <li class="attachment-row">
        <span class="attachment-icon" aria-hidden="true">${isPdf ? "📄" : "🖼"}</span>
        <a class="attachment-info attachment-link" href="${url}" ${attrs}>
          <span class="attachment-name">${escapeHtml(attachment.fileName)}</span>
          <small class="attachment-meta">${formatBytes(attachment.fileSize)} · ${isPdf ? "点击下载保存" : "点击查看"}</small>
        </a>
      </li>
    `;
  }).join("");
  return `
    <div class="attachment-panel">
      <div class="label-row minor-label"><label>作业附件</label><strong>${attachments.length} 个</strong></div>
      <ul class="attachment-list">${rows}</ul>
    </div>
  `;
}

function renderSubmittedPanel(assignment) {
  const submission = assignment.submission;
  const gallery = renderSubmissionGallery(submission);
  const imageComment = submission?.feedback?.imageComment;
  if (!gallery && !imageComment) return "";
  return `<div class="form-panel submitted-panel">
    ${gallery}
    ${imageComment ? `<p class="photo-feedback"><b>图片批注：</b>${escapeHtml(imageComment)}</p>` : ""}
  </div>`;
}

function renderSubmissionGallery(submission) {
  const images = [...(submission?.images ?? [])].sort((first, second) => first.position - second.position);
  if (images.length === 0) return "";
  return `
    <section class="submitted-gallery" aria-label="已提交作业图片">
      <p class="gallery-label">已提交 ${images.length} 张图片</p>
      <div class="image-gallery lazy-image-gallery" data-submission-id="${submission.id}">
        ${images.map((image, index) => `
          <a href="#" target="_blank" rel="noopener" class="gallery-image-link lazy-gallery-link" data-position="${image.position}" data-submission-id="${submission.id}">
            <span class="image-placeholder" aria-hidden="true">图</span>
            <img alt="已提交作业第 ${index + 1} 张图片" loading="lazy" hidden />
            <span>第 ${index + 1} 张 ↗</span>
          </a>
        `).join("")}
      </div>
    </section>
  `;
}

function answerByQuestion(submission, questionId) {
  return submission?.answers?.find((answer) => Number(answer.questionId) === Number(questionId))?.answer ?? "";
}

function renderQuestionAnswers(assignment) {
  if (!assignment.questions?.length) return "";
  const comments = new Map((assignment.submission?.feedback?.questionComments ?? [])
    .map((item) => [Number(item.questionId), item.comment]));
  return `<section class="question-answer-section form-panel" aria-label="简答题">
    <h5>简答题</h5>
    ${assignment.questions.map((question, index) => `
      <label class="question-answer">
        <span>${index + 1}. ${escapeHtml(question.prompt)} ${question.required ? '<em class="required-mark">必答</em>' : '<small>选答</small>'}</span>
        <textarea name="answer-${question.id}" data-question-id="${question.id}" maxlength="${question.maxChars}" ${question.required ? "required" : ""} placeholder="最多 ${question.maxChars} 个字符">${escapeHtml(answerByQuestion(assignment.submission, question.id))}</textarea>
        ${comments.get(Number(question.id)) ? `<span class="question-feedback">老师：${escapeHtml(comments.get(Number(question.id)))}</span>` : ""}
      </label>
    `).join("")}
  </section>`;
}

function renderStudentFeedback(assignment) {
  const submission = assignment.submission;
  const feedback = submission?.feedback;
  if (!feedback) return "";
  return `<section class="student-feedback ${feedback.isStale ? "stale" : ""}">
    <div class="feedback-title"><strong>${feedbackLabel(feedback, submission)}</strong><small>${formatDate(feedback.updatedAt)}</small></div>
    ${feedback.overallComment ? `<p><b>总评：</b>${escapeHtml(feedback.overallComment)}</p>` : ""}
  </section>`;
}

async function loadGalleryThumbnails(gallery) {
  if (!gallery || gallery.dataset.loaded === "true" || gallery.dataset.loading === "true") return;
  gallery.dataset.loading = "true";
  try {
    const result = await api(galleryLinkRequest(gallery.dataset.submissionId, GALLERY_THUMBNAIL_QUERY.split("=")[1]));
    const byPosition = new Map(result.images.map((image) => [Number(image.position), safeImageUrl(image.url)]));
    $$(".lazy-gallery-link", gallery).forEach((link) => {
      const image = $("img", link);
      const url = byPosition.get(Number(link.dataset.position));
      if (!url || !image) return;
      image.src = url;
      image.hidden = false;
      $(".image-placeholder", link)?.remove();
    });
    gallery.dataset.loaded = "true";
  } catch (error) {
    gallery.innerHTML = `<div class="empty-note">缩略图加载失败：${escapeHtml(error.message)}</div>`;
  } finally {
    gallery.dataset.loading = "";
  }
}

function loadVisibleGalleryThumbnails(root) {
  $$(".lazy-image-gallery", root).forEach((gallery) => {
    if (!("IntersectionObserver" in window)) {
      loadGalleryThumbnails(gallery);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      loadGalleryThumbnails(gallery);
    }, { rootMargin: "180px" });
    observer.observe(gallery);
  });
}

async function loadOriginalGalleryLinks(link) {
  if (link.dataset.originalLoaded === "true") return true;
  const gallery = link.closest(".lazy-image-gallery");
  if (!gallery) return false;
  const result = await api(galleryLinkRequest(gallery.dataset.submissionId, GALLERY_ORIGINAL_QUERY.split("=")[1]));
  const byPosition = new Map(result.images.map((image) => [Number(image.position), safeImageUrl(image.url)]));
  $$(".lazy-gallery-link", gallery).forEach((item) => {
    const url = byPosition.get(Number(item.dataset.position));
    if (!url) return;
    item.href = url;
    item.dataset.originalLoaded = "true";
    const image = $("img", item);
    if (image) image.src = url;
  });
  return true;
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
      <img src='${urls[index]}' alt="待提交第 ${index + 1} 张图片：${escapeHtml(file.name)}" />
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
  const assignment = state.assignments.find((item) => Number(item.id) === Number(form.dataset.id));
  const answerValues = Object.fromEntries($$(".question-answer textarea", form).map((input) => [input.dataset.questionId, input.value]));
  let answers;
  try {
    answers = buildAnswerPayload(assignment?.questions ?? [], answerValues);
  } catch (error) {
    submissionLock.release(form);
    return toast(error.message, true);
  }
  for (const asset of assets) {
    data.append("images", asset.image);
    data.append("thumbnails", asset.thumbnail);
  }
  data.append("answers", JSON.stringify(answers));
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
      <div class="status-image-grid lazy-image-gallery" data-submission-id="${student.submission.id}">
        ${images.map((image, index) => {
          const position = index + 1;
          const legacyUrl = safeImageUrl(image.url);
          void legacyUrl;
          return `<a href="#" target="_blank" rel="noopener" class="status-image-link lazy-gallery-link" data-position="${image.position}" data-submission-id="${student.submission.id}">
            <span class="image-placeholder" aria-hidden="true">图</span>
            <img alt="${escapeHtml(student.name)} 的第 ${position} 张提交图片" loading="lazy" hidden />
            <span>第 ${position} 张</span>
          </a>`;
        }).join("")}
      </div>
    </section>
  `;
}

function renderStatusAnswers(assignment, student) {
  const submission = student.submission;
  if (!submission) return "";
  const answers = new Map((submission.answers ?? []).map((item) => [Number(item.questionId), item.answer]));
  const feedback = submission.feedback;
  const comments = new Map((feedback?.questionComments ?? []).map((item) => [Number(item.questionId), item.comment]));
  return `<form class="feedback-form" data-submission-id="${submission.id}" data-version="${submission.version}">
    ${submission.images?.length ? `<label>图片批注
      <textarea name="imageComment" maxlength="2000" placeholder="可选，针对本次作业照片。">${escapeHtml(feedback?.imageComment ?? "")}</textarea>
    </label>` : ""}
    ${assignment.questions?.length ? `<div class="review-answer-list">${assignment.questions.map((question, index) => `
      <div class="review-answer">
        <p><b>${index + 1}. ${escapeHtml(question.prompt)}</b></p>
        <blockquote>${escapeHtml(answers.get(Number(question.id)) || "（未作答）")}</blockquote>
        <label>本题批注
          <textarea name="question-comment-${question.id}" data-question-id="${question.id}" maxlength="2000" placeholder="可选">${escapeHtml(comments.get(Number(question.id)) ?? "")}</textarea>
        </label>
      </div>
    `).join("")}</div>` : ""}
    <label>老师总评
      <textarea name="overallComment" maxlength="2000" placeholder="可选，例如：步骤完整，请注意书写。">${escapeHtml(feedback?.overallComment ?? "")}</textarea>
    </label>
    ${feedback?.isStale ? '<p class="feedback-warning">学生已重新提交，当前显示的是上一版本批注；保存前请重新核对。</p>' : ""}
    <button class="button compact-button save-feedback" type="submit">保存批注</button>
  </form>`;
}

// 批阅弹窗的统计筛选（对齐小程序端：点「全部/已交/未交」过滤学生列表）。
const statusFilterState = { assignmentId: 0, filter: "all", result: null };

function statusStudentsHtml(result, filter) {
  const students = result.students.filter((student) => (
    filter === "all" || (filter === "submitted") === (student.status !== "missing")
  ));
  if (students.length === 0) return '<div class="empty-note">这个分组暂时没有学生。</div>';
  return `
    <div class="status-students">
      ${students.map((student) => `
        <div class="status-row">
          <div class="status-copy"><strong>${escapeHtml(student.name)}</strong><small>${escapeHtml(student.className || "发布时未分班")}</small><div>${student.status === "missing" ? '<span class="badge danger">未提交</span>' : `<span class="badge ${student.submission.isLate ? "danger" : "success"}">${student.submission.isLate ? "迟交" : "按时提交"}</span> <small>${formatDate(student.submission.submittedAt)} · 第 ${student.submission.version} 次</small>`}</div>${student.submission ? `${renderStatusGallery(student)}${renderStatusAnswers(result.assignment, student)}` : ""}</div>
        </div>
      `).join("")}
    </div>
  `;
}

function bindStatusStudentInteractions() {
  const content = $("#dialog-content");
  $$(".feedback-form", content).forEach((form) => form.addEventListener("submit", saveTeacherFeedback));
  loadVisibleGalleryThumbnails(content);
}

function applyStatusFilter(filter) {
  statusFilterState.filter = filter;
  $$("#dialog-content [data-status-filter]").forEach((button) => {
    button.classList.toggle("on", button.dataset.statusFilter === filter);
  });
  const wrap = $("#status-students-wrap");
  wrap.innerHTML = statusStudentsHtml(statusFilterState.result, filter);
  bindStatusStudentInteractions();
}

async function openStatus(id) {
  const assignment = currentAdminAssignment(id);
  if (!assignment) return toast("这项任务已不在当前列表中，请刷新后重试", true);
  const authEpoch = authGeneration.current();
  const ticket = adminScopeController.current();
  const dialog = $("#status-dialog");
  dialog.dataset.assignmentId = String(assignment.id);
  if (statusFilterState.assignmentId !== assignment.id) {
    statusFilterState.assignmentId = assignment.id;
    statusFilterState.filter = "all";
  }
  $("#dialog-content").innerHTML = '<div class="empty-note">正在核对提交情况…</div>';
  if (!dialog.open) dialog.showModal();
  try {
    const result = await api(`/api/admin/assignments/${assignment.id}/status`);
    if (!isAdminScopeResponseCurrent(authEpoch, ticket) || !dialog.open) return;
    statusFilterState.result = result;
    $("#dialog-title").textContent = result.assignment.content;
    $("#dialog-content").innerHTML = `
      <div class="dialog-summary">
        <button class="dialog-stat" type="button" data-status-filter="all"><span>全部</span><strong>${result.summary.total}</strong></button>
        <button class="dialog-stat" type="button" data-status-filter="submitted"><span>已交</span><strong>${result.summary.submitted}</strong></button>
        <button class="dialog-stat" type="button" data-status-filter="missing"><span>未交</span><strong>${result.summary.missing}</strong></button>
      </div>
      <div id="status-students-wrap"></div>
    `;
    $$("#dialog-content [data-status-filter]").forEach((button) => {
      button.addEventListener("click", () => applyStatusFilter(button.dataset.statusFilter));
    });
    applyStatusFilter(statusFilterState.filter);
  } catch (error) {
    if (isAdminScopeResponseCurrent(authEpoch, ticket) && dialog.open) {
      $("#dialog-content").innerHTML = `<div class="empty-note">${escapeHtml(error.message)}</div>`;
    }
  }
}

async function saveTeacherFeedback(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $("button[type=submit]", form);
  const questionComments = $$("[data-question-id]", form).map((input) => ({
    questionId: Number(input.dataset.questionId),
    comment: input.value,
  }));
  setBusy(button, true);
  try {
    await api(`/api/admin/submissions/${form.dataset.submissionId}/feedback`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: Number(form.dataset.version),
        overallComment: form.elements.overallComment.value,
        imageComment: form.elements.imageComment?.value ?? "",
        questionComments,
      }),
    });
    toast("批注已保存，学生会收到提醒");
    const assignmentId = Number($("#status-dialog").dataset.assignmentId);
    if (Number.isInteger(assignmentId)) await openStatus(assignmentId);
  } catch (error) {
    toast(error.message, true);
    if (error.status === 409) {
      const assignmentId = Number($("#status-dialog").dataset.assignmentId);
      if (Number.isInteger(assignmentId)) await openStatus(assignmentId);
    }
  } finally {
    if (form.isConnected) setBusy(button, false);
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

async function renameClass(button) {
  const name = prompt("新的班级名称", button.dataset.name);
  if (!name || name.trim() === button.dataset.name) return;
  await executeAdminBusinessMutation({
    button,
    mutate: () => api(`/api/admin/classes/${button.dataset.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: name.trim() }),
    }),
    successMessage: "班级名称已更新",
  });
}

async function removeClass(button) {
  if (!confirm(`确定删除“${button.dataset.name}”吗？班内学生会移到未分班，历史作业不受影响。`)) return;
  await executeAdminBusinessMutation({
    button,
    mutate: () => api(`/api/admin/classes/${button.dataset.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_CLASS" }),
    }),
    onMutationSuccess: () => {
      if (String(state.studentClassFilter) === String(button.dataset.id)) state.studentClassFilter = "unassigned";
    },
    successMessage: "班级已删除，学生已移到未分班",
  });
}

async function moveStudentToClass(select) {
  select.disabled = true;
  try {
    await api(`/api/admin/students/${select.dataset.id}/class`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ classId: select.value ? Number(select.value) : null }),
    });
    await reloadAdminAfterMutation(authGeneration.current());
    toast("学生班级已更新，只影响之后发布的作业");
  } catch (error) {
    toast(error.error?.message || error.message || "班级调整失败", true);
    if (select.isConnected) select.disabled = false;
  }
}

function addQuestionRow(values = {}) {
  const builder = $("#question-builder");
  if ($$(".question-draft", builder).length >= 20) return toast("简答题不能超过 20 道", true);
  const row = document.createElement("div");
  row.className = "question-draft";
  row.innerHTML = `
    <div class="question-number"></div>
    <label>题目<input class="question-prompt" maxlength="500" value="${escapeHtml(values.prompt ?? "")}" placeholder="例如：请简要说明解题思路" /></label>
    <label class="question-limit">答案上限<input class="question-max" type="number" min="1" max="2000" value="${Number(values.maxChars ?? 200)}" /></label>
    <label class="question-required"><input type="checkbox" class="question-required-input" ${values.required === false ? "" : "checked"} /> 必答</label>
    <button class="text-button danger-text remove-question" type="button">移除</button>
  `;
  builder.append(row);
  $(".remove-question", row).addEventListener("click", () => {
    row.remove();
    renumberQuestions();
  });
  renumberQuestions();
  $(".question-prompt", row).focus();
}

function renumberQuestions() {
  $$(".question-draft", $("#question-builder")).forEach((row, index) => {
    $(".question-number", row).textContent = String(index + 1).padStart(2, "0");
  });
}

function collectQuestionDrafts() {
  return $$(".question-draft", $("#question-builder")).map((row) => ({
    prompt: $(".question-prompt", row).value.trim(),
    required: $(".question-required-input", row).checked,
    maxChars: Number($(".question-max", row).value),
  }));
}

function renderImportPreview(result) {
  state.importPreview = result;
  const preview = result.preview;
  const normalized = {
    ...preview,
    validRows: preview.importable?.length ?? 0,
    skippedRows: (preview.fileDuplicates?.length ?? 0) + (preview.existing?.length ?? 0),
    errorRows: preview.invalid?.length ?? 0,
  };
  const presentation = importPreviewPresentation(normalized);
  $("#import-preview-content").innerHTML = `
    <p class="import-summary">${escapeHtml(presentation.summary)}</p>
    <div class="dialog-summary">
      <div class="dialog-stat"><span>可导入</span><strong>${normalized.validRows}</strong></div>
      <div class="dialog-stat"><span>重复跳过</span><strong>${normalized.skippedRows}</strong></div>
      <div class="dialog-stat"><span>格式错误</span><strong>${normalized.errorRows}</strong></div>
    </div>
    <p class="form-hint">导入学生的初始密码统一为 1234，学生登录后可自愿修改。</p>
  `;
  $("#commit-import").disabled = !presentation.canCommit;
  const errorLink = $("#import-error-download");
  errorLink.hidden = normalized.errorRows + normalized.skippedRows === 0;
  errorLink.href = `/api/admin/student-imports/${encodeURIComponent(result.token)}/errors.csv`;
  $("#import-preview-dialog").showModal();
}

function closeImportPreview() {
  const dialog = $("#import-preview-dialog");
  if (dialog.open) dialog.close();
}

function reminderCopy(reminder) {
  return {
    new_assignment: ["新作业", "老师发布了一项新任务"],
    due_soon: ["即将截止", "作业将在 24 小时内截止"],
    overdue: ["需要补交", "作业已经到期，仍可补交"],
    feedback_updated: ["老师已批注", "查看老师最新批注"],
  }[reminder.kind] ?? ["作业提醒", "查看任务详情"];
}

function renderReminders() {
  const count = $("#reminder-count");
  count.textContent = String(state.unreadReminders);
  count.hidden = state.unreadReminders === 0;
  const panel = $("#reminder-panel");
  const reminders = sortReminders(state.reminders);
  panel.innerHTML = reminders.length
    ? reminders.map((reminder) => {
        const assignment = state.assignments.find((item) => Number(item.id) === Number(reminder.assignmentId));
        const [title, description] = reminderCopy(reminder);
        return `<button class="reminder-item ${reminder.unread ? "unread" : ""}" type="button" data-assignment-id="${reminder.assignmentId}" data-kind="${escapeHtml(reminder.kind)}" data-source-version="${escapeHtml(reminder.sourceVersion)}">
          <span><strong>${title}</strong><small>${escapeHtml(assignment?.content ?? description)}</small></span><span aria-hidden="true">→</span>
        </button>`;
      }).join("")
    : '<div class="empty-note">暂时没有提醒</div>';
  $$(".reminder-item", panel).forEach((button) => button.addEventListener("click", () => openReminder(button)));
}

async function openReminder(button) {
  const reminder = state.reminders.find((item) =>
    Number(item.assignmentId) === Number(button.dataset.assignmentId)
    && item.kind === button.dataset.kind
    && String(item.sourceVersion) === button.dataset.sourceVersion);
  if (reminder?.unread) {
    try {
      const result = await api("/api/reminders/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(reminderReadRequest(reminder)),
      });
      state.reminders = result.reminders;
      state.unreadReminders = result.unreadCount;
      renderReminders();
    } catch (error) {
      toast(error.message, true);
    }
  }
  $("#reminder-panel").hidden = true;
  $("#reminder-button").setAttribute("aria-expanded", "false");
  const card = $(`[data-assignment-id="${Number(button.dataset.assignmentId)}"]`, $("#student-assignment-list"));
  card?.scrollIntoView({ behavior: "smooth", block: "center" });
  card?.classList.add("attention-pulse");
  setTimeout(() => card?.classList.remove("attention-pulse"), 1200);
}

function previousBeijingMonth() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" })
    .formatToParts(new Date());
  let year = Number(parts.find((part) => part.type === "year").value);
  let month = Number(parts.find((part) => part.type === "month").value) - 1;
  if (month === 0) { year -= 1; month = 12; }
  return `${year}-${String(month).padStart(2, "0")}`;
}

function renderCleanupPreview(preview) {
  state.cleanupPreview = preview;
  $("#cleanup-result").classList.remove("empty-note");
  $("#cleanup-result").innerHTML = `
    <strong>${escapeHtml(preview.month)} 清理预览</strong>
    <span>${preview.assignments} 项作业 · ${preview.targets} 人次 · ${preview.submissions} 次提交</span>
    <span>${preview.originals} 张原图 + ${preview.thumbnails} 张缩略图 · ${preview.attachments} 个附件 · ${formatBytes(preview.bytes)}</span>
  `;
  const confirmation = cleanupConfirmationState(preview, "");
  $("#cleanup-confirm").disabled = false;
  $("#cleanup-confirm").value = "";
  $("#cleanup-confirm").placeholder = `输入“${confirmation.requiredText}”`;
  $("#cleanup-delete").disabled = true;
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
    $("#admin-cleanup-panel").hidden = button.dataset.tab !== "cleanup";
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

$("#class-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = $("button[type=submit]", form);
  const name = $("#class-name").value.trim();
  if (!name) return toast("请输入班级名称", true);
  await executeAdminBusinessMutation({
    button,
    mutate: () => api("/api/admin/classes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }),
    onMutationSuccess: () => form.reset(),
    successMessage: "班级已创建",
  });
});

function runStudentSearch() {
  renderStudentList();
  const match = findStudentMatch(state.students, $("#student-search").value);
  if (!match) {
    if ($("#student-search").value.trim()) toast("没有找到完全匹配的学生，可查看筛选结果", true);
    return;
  }
  state.studentClassFilter = "all";
  renderClassroomControls();
  renderStudentList();
  const row = $(`[data-student-id="${match.id}"]`, $("#student-list"));
  row?.scrollIntoView({ behavior: "smooth", block: "center" });
  row?.classList.add("attention-pulse");
  setTimeout(() => row?.classList.remove("attention-pulse"), 1200);
}

$("#student-search-button").addEventListener("click", runStudentSearch);
$("#student-search").addEventListener("input", renderStudentList);
$("#student-search").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  runStudentSearch();
});

$("#roster-import-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const file = $("#roster-file").files?.[0];
  const classId = $("#roster-class").value;
  if (!classId) return toast("请先选择导入班级", true);
  if (!file) return toast("请选择 Excel 或 CSV 名单", true);
  const data = new FormData();
  data.set("classId", classId);
  data.set("file", file);
  const button = $("button[type=submit]", form);
  setBusy(button, true);
  try {
    renderImportPreview(await api("/api/admin/student-imports/preview", { method: "POST", body: data }));
  } catch (error) {
    toast(error.message, true);
  } finally {
    setBusy(button, false);
  }
});

$("#commit-import").addEventListener("click", async () => {
  if (!state.importPreview) return;
  const button = $("#commit-import");
  setBusy(button, true);
  try {
    const result = await api("/api/admin/student-imports/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: state.importPreview.token }),
    });
    closeImportPreview();
    $("#roster-import-form").reset();
    state.importPreview = null;
    await reloadAdminAfterMutation(authGeneration.current());
    toast(`成功导入 ${result.added} 人，跳过 ${result.skipped} 人`);
  } catch (error) {
    toast(error.error?.message || error.message || "导入失败", true);
  } finally {
    if (button.isConnected) setBusy(button, false);
  }
});

$("#close-import-preview").addEventListener("click", closeImportPreview);
$("#cancel-import").addEventListener("click", closeImportPreview);
$("#import-preview-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closeImportPreview();
});

$("#add-question").addEventListener("click", () => addQuestionRow({ required: true, maxChars: 200 }));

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
  const classIds = $$("input[name=classIds]:checked", event.currentTarget).map((input) => Number(input.value));
  if (studentIds.length === 0 && classIds.length === 0) return toast("请至少选择一个班级或一名学生", true);
  const questions = collectQuestionDrafts();
  const questionStatus = questionDraftStatus(questions);
  if (!questionStatus.valid) return toast(questionStatus.message, true);
  const dueAt = $("#assignment-due").value;
  const selectedClassSet = new Set(classIds);
  const selectedStudentSet = new Set(studentIds);
  const excludeStudentIds = state.students
    .filter((student) => student.classId && selectedClassSet.has(Number(student.classId)) && !selectedStudentSet.has(Number(student.id)))
    .map((student) => Number(student.id));
  const includeStudentIds = studentIds.filter((studentId) => {
    const student = state.students.find((item) => Number(item.id) === Number(studentId));
    return !student?.classId || !selectedClassSet.has(Number(student.classId));
  });
  if (composeAttachments.some((item) => item.status === "uploading")) {
    return toast("附件还在上传中，请稍候", true);
  }
  if (composeAttachments.some((item) => item.status === "error")) {
    return toast("有附件上传失败，请删除后重试", true);
  }
  await executeAdminBusinessMutation({
    button,
    mutate: () => api("/api/admin/assignments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: $("#assignment-content").value,
        dueAt: new Date(dueAt).toISOString(),
        classIds,
        includeStudentIds,
        excludeStudentIds,
        questions,
        attachmentUploadKeys: composeAttachments.map((item) => item.uploadKey),
      }),
    }),
    onMutationSuccess: () => {
      $("#assignment-content").value = "";
      $$("input[name=studentIds]:checked").forEach((input) => { input.checked = false; });
      $$("input[name=classIds]:checked").forEach((input) => { input.checked = false; });
      $("#question-builder").replaceChildren();
      composeAttachments.length = 0;
      renderComposeAttachments();
      $("#attachment-input").value = "";
    },
    successMessage: "作业已发布",
  });
});

$("#attachment-input").addEventListener("change", (event) => {
  const files = [...(event.currentTarget.files || [])];
  event.currentTarget.value = "";
  const remaining = MAX_ATTACHMENTS - composeAttachments.length;
  if (files.length > remaining) toast(`附件最多 ${MAX_ATTACHMENTS} 个`, true);
  for (const file of files.slice(0, Math.max(remaining, 0))) {
    if (!ATTACHMENT_TYPES.has(file.type)) {
      toast("仅支持 JPG、PNG、WebP、GIF 图片或 PDF 文件", true);
      continue;
    }
    const limit = file.type === "application/pdf" ? MAX_ATTACHMENT_PDF_BYTES : MAX_ATTACHMENT_IMAGE_BYTES;
    if (file.size > limit) {
      toast(file.type === "application/pdf" ? "PDF 不能超过 10 MiB" : "图片不能超过 8 MiB", true);
      continue;
    }
    const item = {
      key: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      uploadKey: composeUploadKey(),
      file,
      status: "uploading",
      statusText: "上传中…",
    };
    composeAttachments.push(item);
    uploadComposeAttachment(item);
  }
  renderComposeAttachments();
});

$("#toggle-all-students").addEventListener("click", () => {
  const boxes = $$("#assignment-class-targets input[type=checkbox], #assignment-targets input[type=checkbox]");
  const shouldCheck = boxes.some((box) => !box.checked);
  boxes.forEach((box) => {
    box.checked = shouldCheck;
    if (box.name === "studentIds") box.dataset.touched = "true";
  });
  updateAssignmentTargetSummary();
  $("#toggle-all-students").textContent = shouldCheck ? "取消全选" : "全选";
});

$("#cleanup-preview").addEventListener("click", async () => {
  const month = $("#cleanup-month").value;
  if (!month) return toast("请选择要清理的月份", true);
  const button = $("#cleanup-preview");
  setBusy(button, true);
  try {
    renderCleanupPreview(await api(`/api/admin/cleanup/monthly-preview?month=${encodeURIComponent(month)}`));
  } catch (error) {
    state.cleanupPreview = null;
    $("#cleanup-result").textContent = error.message;
    toast(error.message, true);
  } finally {
    setBusy(button, false);
  }
});

$("#cleanup-confirm").addEventListener("input", () => {
  const confirmation = cleanupConfirmationState(state.cleanupPreview, $("#cleanup-confirm").value);
  $("#cleanup-delete").disabled = !confirmation.canDelete;
});

$("#cleanup-delete").addEventListener("click", async () => {
  const preview = state.cleanupPreview;
  if (!preview) return;
  const confirmation = cleanupConfirmationState(preview, $("#cleanup-confirm").value);
  if (!confirmation.canDelete) return toast(`请输入“${confirmation.requiredText}”`, true);
  if (!confirm(`将永久删除 ${preview.month} 截止的 ${preview.assignments} 项作业及其图片，确定继续吗？`)) return;
  const button = $("#cleanup-delete");
  setBusy(button, true);
  try {
    const result = await api("/api/admin/cleanup/monthly", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ month: preview.month, confirm: confirmation.requiredText, expected: preview }),
    });
    toast(`已清理 ${result.deleted.assignments} 项作业`);
    renderCleanupPreview({ ...result.deleted, assignments: 0, targets: 0, submissions: 0, originals: 0, thumbnails: 0, attachments: 0, bytes: 0 });
    await reloadAdminAfterMutation(authGeneration.current());
  } catch (error) {
    toast(error.error?.message || error.message || "清理失败", true);
  } finally {
    if (button.isConnected) setBusy(button, false);
  }
});

$("#reminder-button").addEventListener("click", () => {
  const panel = $("#reminder-panel");
  panel.hidden = !panel.hidden;
  $("#reminder-button").setAttribute("aria-expanded", String(!panel.hidden));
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

function toggleSecurityAnswerVisibility() {
  const hasQuestion = Boolean(state.user?.securityQuestion);
  const selected = Boolean($("#security-question-select").value);
  $("#security-answer-group").hidden = hasQuestion && !selected;
}

function refreshSecurityQuestionControls() {
  const hasQuestion = Boolean(state.user?.securityQuestion);
  $("#security-question-title").textContent = hasQuestion
    ? "更换密保问题（可选）"
    : "设置密保问题（首次修改密码必须）";
  $("#security-question-note").textContent = hasQuestion
    ? "保持现有密保问题即可直接保存；如需更换，请另选问题并填写新答案。"
    : "首次修改密码必须设置密保问题，忘记密码时可用它自助找回。";
  $("#security-question-group").classList.toggle("security-required", !hasQuestion);
  const select = $("#security-question-select");
  // Safari 不会隐藏 option[hidden]，未设置密保时直接把"保持现有密保问题"从选项里移除。
  if (hasQuestion) {
    if (!securityQuestionKeepOption.isConnected) select.prepend(securityQuestionKeepOption);
  } else {
    securityQuestionKeepOption.remove();
  }
  select.value = hasQuestion ? "" : "1";
  toggleSecurityAnswerVisibility();
}

const securityQuestionKeepOption = $("#security-question-keep-option");
$("#security-question-select").addEventListener("change", toggleSecurityAnswerVisibility);
$("#change-password-button").addEventListener("click", () => {
  const form = $("#password-form");
  form.reset();
  clearFormError(form);
  refreshSecurityQuestionControls();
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
  clearFormError(form);
  const currentPassword = form.elements.currentPassword.value;
  const newPassword = form.elements.newPassword.value;
  const confirmPassword = form.elements.confirmPassword.value;
  if (!/^[\x21-\x7E]{6,8}$/.test(newPassword)) {
    return showFormError(form, "新密码应为 6 至 8 个字母、数字或符号，不能包含空格");
  }
  if (newPassword !== confirmPassword) return showFormError(form, "两次输入的新密码不一致");
  if (newPassword === currentPassword) return showFormError(form, "新密码不能与当前密码相同");
  const questionId = Number(form.elements.securityQuestionId.value);
  const hasQuestion = Boolean(state.user?.securityQuestion);
  const answerValue = form.elements.securityAnswer.value.trim().replace(/\s+/g, " ").toLocaleLowerCase("en-US");
  let securityQuestion;
  if (!hasQuestion || questionId) {
    if (questionId !== 1 && questionId !== 2) return showFormError(form, "请选择密保问题");
    if (!answerValue) return showFormError(form, "请填写密保答案");
    if ([...answerValue].length > 20) return showFormError(form, "密保答案应为 1 至 20 个字符");
    securityQuestion = { questionId, answer: answerValue };
  }
  if (!passwordChangeLock.acquire()) return;
  const button = $("button[type=submit]", form);
  setBusy(button, true);
  try {
    await api("/api/me/password", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        securityQuestion ? { currentPassword, newPassword, securityQuestion } : { currentPassword, newPassword },
      ),
    });
    if (securityQuestion) {
      state.user = {
        ...state.user,
        securityQuestion: { id: questionId, label: SECURITY_QUESTION_LABELS[questionId] },
      };
    }
    form.reset();
    closePasswordDialog();
    toast("密码已修改，其他设备已退出登录");
  } catch (error) {
    showFormError(form, error.message);
  } finally {
    passwordChangeLock.release();
    setBusy(button, false);
  }
});

function closePasswordResetDialog() {
  const dialog = $("#password-reset-dialog");
  if (dialog.open) dialog.close();
}

$("#forgot-password-link").addEventListener("click", () => {
  const form = $("#password-reset-form");
  form.reset();
  clearFormError(form);
  $("#reset-question-section").hidden = true;
  $("#reset-lookup-actions").hidden = false;
  $("#password-reset-dialog").showModal();
  $("#reset-name").focus();
});
$("#close-password-reset-dialog").addEventListener("click", closePasswordResetDialog);
$("#cancel-password-reset").addEventListener("click", closePasswordResetDialog);
$("#cancel-password-reset-confirm").addEventListener("click", closePasswordResetDialog);
$("#password-reset-dialog").addEventListener("click", (event) => {
  if (event.target === event.currentTarget) closePasswordResetDialog();
});
$("#password-reset-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  clearFormError(form);
  const name = form.elements.name.value.trim();
  const lookupStep = $("#reset-question-section").hidden;
  if (!passwordResetLock.acquire()) return;
  const button = lookupStep ? $("#reset-lookup-button") : $("#reset-confirm-button");
  setBusy(button, true);
  try {
    if (lookupStep) {
      const result = await api("/api/password-reset/question", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!result.hasSecurityQuestion) {
        showFormError(form, "未设置密保问题，请联系老师重置");
        return;
      }
      $("#reset-question-label").textContent = result.question.label;
      $("#reset-lookup-actions").hidden = true;
      $("#reset-question-section").hidden = false;
      $("#reset-answer").focus();
    } else {
      await api("/api/password-reset/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, answer: form.elements.answer.value }),
      });
      closePasswordResetDialog();
      toast("密码已重置为 1234，请使用初始密码登录");
      $("#login-name").focus();
    }
  } catch (error) {
    showFormError(form, error.message);
  } finally {
    passwordResetLock.release();
    setBusy(button, false);
  }
});

document.addEventListener("click", async (event) => {
  const link = event.target.closest?.(".lazy-gallery-link");
  if (!link || link.dataset.originalLoaded === "true") return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (link.dataset.loading === "true") return;
  link.dataset.loading = "true";
  try {
    await loadOriginalGalleryLinks(link);
    link.click();
  } catch (error) {
    toast(`原图加载失败：${error.message}`, true);
  } finally {
    link.dataset.loading = "";
  }
}, true);

installImagePreview(document);

$("#assignment-due").value = defaultDueTime();
$("#cleanup-month").value = previousBeijingMonth();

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
