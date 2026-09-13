import {
  createSession,
  DEFAULT_STUDENT_PASSWORD,
  expiredSessionCookie,
  getSession,
  hashSecurityAnswer,
  hashStudentPassword,
  isAllowedLoginName,
  isAllowedSecurityAnswer,
  isAllowedStudentPassword,
  normalizeLoginName,
  normalizeSecurityAnswer,
  passwordMatches,
  requireRole,
  requireSession,
  securityAnswerMatches,
  securityQuestionView,
  sessionCookie,
  studentPasswordMatches,
  type Session,
} from "./auth";
import {
  ApiError,
  errorResponse,
  isMiniProgramRequest,
  json,
  readJsonObject,
  requireMutationSource,
  requireSameOrigin,
} from "./http";
import {
  deleteImages,
  failedImageCleanupKeys,
  getImage,
  putImagesWithRollback,
  runWithImageCleanupOnError,
} from "./image-store";
import {
  answerLength,
  beijingMonthBounds,
  MAX_FEEDBACK_CHARS,
  MAX_STUDENTS,
  monthlyConfirmText,
  parseClassName,
  parseQuestions,
  parseTargetSelection,
  validateAnswers,
} from "./classroom-domain";
import {
  classifyRosterRows,
  hashImportToken,
  readRosterRows,
  rosterErrorsCsv,
} from "./roster-import";
import { deriveReminders, type ReminderKind } from "./reminders";
import {
  draftExpiresAt,
  parseDraftId,
  parseIdempotencyKey,
} from "./submission-drafts";
import {
  abandonSubmissionDraft,
  addAssignmentTargets,
  addSubmissionDraftImage,
  adminPasswordHash,
  assignmentStatus,
  ATTACHMENT_UPLOAD_TTL_MS,
  changeAdminPassword,
  changeStudentPassword,
  clearBrandImage,
  type AssignmentView,
  type AssignmentScope,
  type AssignmentStateAction,
  type MonthlyCleanupPreview,
  clearStudents,
  completeSubmissionDraft,
  consumeStudentImportPreview,
  createAssignmentRecord,
  createClass,
  createOrResumeSubmissionDraft,
  deleteClass,
  deleteMonthlyAssignments,
  deleteExpiredStudentImportPreviews,
  deleteSessionRecord,
  deleteArchivedAssignment,
  deleteStudent,
  discardAttachmentUpload,
  discardReferencedQueuedImageKeys,
  expireSubmissionDrafts,
  getBrandLanding,
  listAdminAssignments,
  listAssignmentAttachmentsForSession,
  listClasses,
  listReminderInputs,
  listReminderReads,
  listStudentAssignments,
  listStudents,
  insertStudents,
  loadAttachmentForSession,
  markImageDeletesFailed,
  markImageDeletesSucceeded,
  markReminderRead,
  MAX_ATTACHMENTS_PER_ASSIGNMENT,
  previewMonthlyCleanup,
  queuedImageKeys,
  queueImageDeletionKeys,
  removeSubmissionDraftImage,
  saveSubmissionWithImages,
  saveSubmissionFeedback,
  resetStudentPassword,
  resetStudentPasswordByAnswer,
  resolveAssignmentTargets,
  moveStudentToClass,
  renameClass,
  saveStudentImportPreview,
  searchStudents,
  setBrandImage,
  setBrandLanding,
  stageAttachmentUpload,
  studentImportPreview,
  studentCredentialsById,
  studentCredentialsByLogin,
  studentSecurityQuestionByLogin,
  SubmissionNotEligibleError,
  SubmissionFeedbackTargetError,
  SubmissionDraftError,
  SubmissionVersionConflictError,
  submissionImageById,
  submissionById,
  submissionDraftById,
  targetAssignment,
  transitionAssignment,
  updateAssignmentRecord,
} from "./repository";
import type { HomeworkEnvironment, HomeworkImageStore } from "./platform";

export async function flushImageDeletionQueue(env: HomeworkEnvironment): Promise<void> {
  const queued = await queuedImageKeys(env.DB, 50);
  const keys = await discardReferencedQueuedImageKeys(env.DB, queued);
  if (keys.length === 0) return;
  // Object keys are generated with fresh UUIDs and are never reused. Once a
  // queued key is confirmed unreferenced here, no later write can reactivate it.
  const { deleted, failed } = await deleteImages(env.SUBMISSIONS, keys);
  if (deleted.length > 0) await markImageDeletesSucceeded(env.DB, deleted);
  if (failed.length > 0) await markImageDeletesFailed(env.DB, failed);
}

async function flushImageDeletionQueueBestEffort(env: HomeworkEnvironment): Promise<void> {
  try {
    await flushImageDeletionQueue(env);
  } catch (error) {
    // The D1 queue is authoritative. A failed best-effort flush must never
    // turn a completed business mutation into an HTTP failure.
    console.error("Best-effort image deletion queue flush failed", error);
  }
}

async function queueFailedFreshImageCleanup(env: HomeworkEnvironment, error: unknown): Promise<void> {
  const keys = failedImageCleanupKeys(error);
  if (keys.length === 0) return;
  try {
    await queueImageDeletionKeys(env.DB, keys);
  } catch (queueError) {
    console.error("Failed to durably queue fresh image cleanup", queueError);
  }
}

function publicImages(images: Array<{
  id: number;
  position: number;
  thumbnailObjectKey?: string | null;
}>) {
  return images.map((image) => ({
    id: image.id,
    position: image.position,
    thumbnailAvailable: Boolean(image.thumbnailObjectKey),
  }));
}

function publicSubmission(submission: NonNullable<AssignmentView["submission"]>) {
  return { ...submission, images: publicImages(submission.images) };
}

function publicAssignment(assignment: AssignmentView) {
  return {
    ...assignment,
    ...(assignment.submission === undefined
      ? {}
      : {
          submission: assignment.submission === null
            ? null
            : publicSubmission(assignment.submission),
        }),
  };
}

async function login(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const miniProgram = isMiniProgramRequest(request);
  if (!miniProgram) requireSameOrigin(request);
  const body = await readJsonObject(request);
  const loginName = normalizeLoginName(body.name);
  if (!isAllowedLoginName(loginName)) throw new ApiError(400, "姓名格式无效");

  if (loginName === "zouzou") {
    // 管理员在小程序改过密码后，以数据库里的哈希为准；环境变量仅作初始口令。
    const storedHash = await adminPasswordHash(env.DB);
    const accepted = storedHash
      ? await studentPasswordMatches(body.password, storedHash)
      : await passwordMatches(body.password, env.ADMIN_PASSWORD);
    if (!accepted) {
      throw new ApiError(401, "姓名或密码错误");
    }
    const { token } = await createSession(env, "admin", "zouzou", null);
    if (miniProgram) {
      return json({ user: { role: "admin", name: "zouzou" }, sessionToken: token });
    }
    return json(
      { user: { role: "admin", name: "zouzou" } },
      200,
      { "set-cookie": sessionCookie(token) },
    );
  }

  const student = await studentCredentialsByLogin(env.DB, loginName);
  const passwordAccepted = student && (student.passwordHash === null
    ? await passwordMatches(body.password, DEFAULT_STUDENT_PASSWORD)
    : await studentPasswordMatches(body.password, student.passwordHash));
  if (!student || !passwordAccepted) throw new ApiError(401, "姓名或密码错误");
  const { token } = await createSession(env, "student", student.displayName, student.id);
  const user = {
    role: "student" as const,
    name: student.displayName,
    securityQuestion: securityQuestionView(student.securityQuestion),
  };
  if (miniProgram) {
    return json({ user, sessionToken: token });
  }
  return json(
    { user },
    200,
    { "set-cookie": sessionCookie(token) },
  );
}

async function studentPasswordAccepted(
  password: unknown,
  passwordHash: string | null,
): Promise<boolean> {
  return passwordHash === null
    ? passwordMatches(password, DEFAULT_STUDENT_PASSWORD)
    : studentPasswordMatches(password, passwordHash);
}

function parseSecurityQuestionInput(
  value: unknown,
): { questionId: number; answer: string } | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ApiError(400, "请选择有效的密保问题");
  }
  const { questionId, answer } = value as Record<string, unknown>;
  if (questionId !== 1 && questionId !== 2) {
    throw new ApiError(400, "请选择有效的密保问题");
  }
  const normalized = normalizeSecurityAnswer(answer);
  if (!normalized) throw new ApiError(400, "请填写密保答案");
  if (!isAllowedSecurityAnswer(normalized)) {
    throw new ApiError(400, "密保答案应为 1 至 20 个字符");
  }
  return { questionId, answer: normalized };
}

async function updateAdminPassword(
  env: HomeworkEnvironment,
  session: Session,
  body: Record<string, unknown>,
): Promise<Response> {
  if (!isAllowedStudentPassword(body.newPassword)) {
    throw new ApiError(400, "新密码应为 6 至 8 个字母、数字或符号，不能包含空格");
  }
  if (body.newPassword === body.currentPassword) {
    throw new ApiError(400, "新密码不能与当前密码相同");
  }
  const storedHash = await adminPasswordHash(env.DB);
  const accepted = storedHash
    ? await studentPasswordMatches(body.currentPassword, storedHash)
    : await passwordMatches(body.currentPassword, env.ADMIN_PASSWORD);
  if (!accepted) throw new ApiError(401, "当前密码错误");
  const changed = await changeAdminPassword(
    env.DB,
    storedHash,
    await hashStudentPassword(body.newPassword),
    session.tokenHash,
    Date.now(),
  );
  if (!changed) throw new ApiError(409, "密码已发生变化，请重新登录后再试");
  return new Response(null, { status: 204 });
}

async function updateMyPassword(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = await getSession(request, env);
  if (!session) throw new ApiError(401, "请先登录");
  const body = await readJsonObject(request);
  if (session.role === "admin") {
    return await updateAdminPassword(env, session, body);
  }
  requireRole(session, "student");
  const credentials = await studentCredentialsById(env.DB, session.studentId!);
  if (!credentials) throw new ApiError(401, "请重新登录");
  if (!(await studentPasswordAccepted(body.currentPassword, credentials.passwordHash))) {
    throw new ApiError(401, "当前密码错误");
  }
  if (!isAllowedStudentPassword(body.newPassword)) {
    throw new ApiError(400, "新密码应为 6 至 8 个字母、数字或符号，不能包含空格");
  }
  if (body.newPassword === body.currentPassword) {
    throw new ApiError(400, "新密码不能与当前密码相同");
  }
  const questionInput = parseSecurityQuestionInput(body.securityQuestion);
  if (questionInput === undefined && credentials.securityQuestion === null) {
    throw new ApiError(400, "请先设置密保问题和答案");
  }
  const nextHash = await hashStudentPassword(body.newPassword);
  const security = questionInput
    ? { questionId: questionInput.questionId, answerHash: await hashSecurityAnswer(questionInput.answer) }
    : null;
  const changed = await changeStudentPassword(
    env.DB,
    session.studentId!,
    credentials.passwordHash,
    nextHash,
    session.tokenHash,
    security,
  );
  if (!changed) throw new ApiError(409, "密码已发生变化，请重新登录后再试");
  return new Response(null, { status: 204 });
}

async function passwordResetQuestion(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const miniProgram = isMiniProgramRequest(request);
  if (!miniProgram) requireSameOrigin(request);
  const body = await readJsonObject(request);
  const loginName = normalizeLoginName(body.name);
  if (!isAllowedLoginName(loginName)) throw new ApiError(400, "姓名格式无效");
  const record = await studentSecurityQuestionByLogin(env.DB, loginName);
  if (!record) return json({ hasSecurityQuestion: false });
  return json({
    hasSecurityQuestion: true,
    question: securityQuestionView(record.securityQuestion),
  });
}

async function passwordResetConfirm(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const miniProgram = isMiniProgramRequest(request);
  if (!miniProgram) requireSameOrigin(request);
  const body = await readJsonObject(request);
  const loginName = normalizeLoginName(body.name);
  if (!isAllowedLoginName(loginName)) throw new ApiError(400, "姓名格式无效");
  const answer = normalizeSecurityAnswer(body.answer);
  if (!isAllowedSecurityAnswer(answer)) throw new ApiError(400, "密保答案不正确");
  const record = await studentSecurityQuestionByLogin(env.DB, loginName);
  if (!record) throw new ApiError(400, "未设置密保问题，请联系老师重置");
  if (!(await securityAnswerMatches(answer, record.securityAnswerHash))) {
    throw new ApiError(400, "密保答案不正确");
  }
  const reset = await resetStudentPasswordByAnswer(env.DB, record.studentId, record.securityAnswerHash);
  if (!reset) throw new ApiError(400, "密保答案不正确");
  return new Response(null, { status: 204 });
}

async function logout(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = await getSession(request, env);
  if (session) {
    await deleteSessionRecord(env.DB, session.tokenHash);
  }
  return new Response(null, {
    status: 204,
    headers: { "set-cookie": expiredSessionCookie(), "cache-control": "no-store" },
  });
}

async function requireAdmin(request: Request, env: HomeworkEnvironment) {
  return requireRole(await getSession(request, env), "admin");
}

async function addStudents(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  if (!Array.isArray(body.names) || body.names.length === 0 || body.names.length > 100) {
    throw new ApiError(400, "请提供 1 至 100 个学生姓名");
  }

  const unique = new Map<string, string>();
  const duplicates: string[] = [];
  for (const rawName of body.names) {
    const displayName = typeof rawName === "string" ? rawName.trim() : "";
    const loginName = normalizeLoginName(rawName);
    if (!isAllowedLoginName(loginName) || loginName === "zouzou") {
      throw new ApiError(400, `学生姓名格式无效：${displayName || "空值"}`);
    }
    if (unique.has(loginName)) {
      duplicates.push(displayName);
    } else {
      unique.set(loginName, displayName);
    }
  }

  const current = await listStudents(env.DB);
  const existing = new Set(current.map((student) => student.loginName));
  const additions = [...unique].filter(([loginName, displayName]) => {
    if (!existing.has(loginName)) return true;
    duplicates.push(displayName);
    return false;
  });
  if (current.length + additions.length > MAX_STUDENTS) {
    throw new ApiError(400, `学生人数不能超过 ${MAX_STUDENTS} 人`);
  }

  const now = Date.now();
  await insertStudents(
    env.DB,
    additions.map(([loginName, displayName]) => ({ loginName, displayName })),
    now,
  );
  return json(
    { added: additions.length, duplicates, students: await listStudents(env.DB) },
    201,
  );
}

function positiveId(value: unknown, label: string): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new ApiError(400, `${label}无效`);
  return id;
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && /unique|duplicate/i.test(error.message);
}

async function classesOverview(request: Request, env: HomeworkEnvironment): Promise<Response> {
  await requireAdmin(request, env);
  const [classes, unassigned] = await Promise.all([
    listClasses(env.DB),
    searchStudents(env.DB, { classId: null, limit: MAX_STUDENTS }),
  ]);
  return json({ classes, unassignedCount: unassigned.length });
}

async function addClass(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const name = parseClassName((await readJsonObject(request)).name);
  try {
    return json({ class: await createClass(env.DB, name) }, 201);
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ApiError(409, "班级名称已存在");
    throw error;
  }
}

async function editClass(
  request: Request,
  env: HomeworkEnvironment,
  classIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const classId = positiveId(classIdText, "班级编号");
  const name = parseClassName((await readJsonObject(request)).name);
  try {
    const classView = await renameClass(env.DB, classId, name);
    if (!classView) throw new ApiError(404, "班级不存在");
    return json({ class: classView });
  } catch (error) {
    if (isUniqueConstraintError(error)) throw new ApiError(409, "班级名称已存在");
    throw error;
  }
}

async function removeClass(
  request: Request,
  env: HomeworkEnvironment,
  classIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const classId = positiveId(classIdText, "班级编号");
  const body = await readJsonObject(request);
  if (body.confirm !== "DELETE_CLASS") throw new ApiError(400, "需要确认删除班级");
  if (!(await deleteClass(env.DB, classId))) throw new ApiError(404, "班级不存在");
  return new Response(null, { status: 204 });
}

async function moveStudent(
  request: Request,
  env: HomeworkEnvironment,
  studentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const studentId = positiveId(studentIdText, "学生编号");
  const body = await readJsonObject(request);
  const classId = body.classId === null ? null : positiveId(body.classId, "班级编号");
  if (!(await moveStudentToClass(env.DB, studentId, classId))) {
    throw new ApiError(404, "学生或班级不存在");
  }
  return new Response(null, { status: 204 });
}

function parseStudentSearch(url: URL): { classId?: number | null; query?: string; limit: number } {
  const allowed = new Set(["classId", "query", "limit"]);
  for (const key of url.searchParams.keys()) {
    if (!allowed.has(key) || url.searchParams.getAll(key).length > 1) {
      throw new ApiError(400, "学生搜索条件无效");
    }
  }
  const hasFilters = url.searchParams.has("classId") || url.searchParams.has("query");
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? (hasFilters ? 20 : MAX_STUDENTS) : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_STUDENTS) {
    throw new ApiError(400, `查询数量应为 1 至 ${MAX_STUDENTS}`);
  }
  const options: { classId?: number | null; query?: string; limit: number } = { limit };
  if (url.searchParams.has("classId")) {
    const value = url.searchParams.get("classId")!;
    options.classId = value === "" ? null : positiveId(value, "班级编号");
  }
  if (url.searchParams.has("query")) {
    const query = url.searchParams.get("query")!.trim();
    if (Array.from(query).length > 50) throw new ApiError(400, "搜索内容过长");
    options.query = query;
  }
  return options;
}

function randomImportToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

async function fileSha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function previewStudentImport(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = await requireAdmin(request, env);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "名单上传内容无效");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "请选择名单文件");
  const classId = positiveId(form.get("classId"), "班级编号");
  if (!(await listClasses(env.DB)).some((item) => item.id === classId)) {
    throw new ApiError(404, "班级不存在");
  }
  const existing = new Set((await listStudents(env.DB)).map((student) => student.loginName));
  const preview = classifyRosterRows(await readRosterRows(file), existing);
  const token = randomImportToken();
  const now = Date.now();
  await deleteExpiredStudentImportPreviews(env.DB, now);
  await saveStudentImportPreview(env.DB, {
    tokenHash: await hashImportToken(token),
    ownerSessionHash: session.tokenHash,
    classId,
    fileSha256: await fileSha256(file),
    preview,
    createdAt: now,
    expiresAt: now + 15 * 60_000,
  });
  return json({ token, expiresAt: now + 15 * 60_000, preview });
}

function importToken(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{40,60}$/.test(value)) {
    throw new ApiError(400, "导入预览令牌无效");
  }
  return value;
}

async function commitStudentImport(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = await requireAdmin(request, env);
  const token = importToken((await readJsonObject(request)).token);
  const result = await consumeStudentImportPreview(
    env.DB,
    await hashImportToken(token),
    session.tokenHash,
  );
  if (!result) throw new ApiError(404, "导入预览不存在或已过期");
  return json(result);
}

async function downloadStudentImportErrors(
  request: Request,
  env: HomeworkEnvironment,
  tokenText: string,
): Promise<Response> {
  const session = await requireAdmin(request, env);
  const token = importToken(tokenText);
  const stored = await studentImportPreview(
    env.DB,
    await hashImportToken(token),
    session.tokenHash,
  );
  if (!stored) throw new ApiError(404, "导入预览不存在或已过期");
  return new Response(`\uFEFF${rosterErrorsCsv(stored.preview)}`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="roster-errors.csv"',
      "cache-control": "no-store",
    },
  });
}

async function reminderInbox(env: HomeworkEnvironment, studentId: number, now = Date.now()) {
  const [assignments, reads] = await Promise.all([
    listReminderInputs(env.DB, studentId),
    listReminderReads(env.DB, studentId),
  ]);
  const reminders = deriveReminders({ now, assignments, reads });
  return {
    reminders,
    unreadCount: reminders.filter((reminder) => reminder.unread).length,
  };
}

async function listReminders(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const session = requireRole(await getSession(request, env), "student");
  return json(await reminderInbox(env, session.studentId!));
}

async function readReminder(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = requireRole(await getSession(request, env), "student");
  const body = await readJsonObject(request);
  const assignmentId = positiveId(body.assignmentId, "作业编号");
  const kinds: ReminderKind[] = ["new_assignment", "due_soon", "overdue", "feedback_updated"];
  if (!kinds.includes(body.kind as ReminderKind)
    || typeof body.sourceVersion !== "string"
    || body.sourceVersion.length < 1
    || body.sourceVersion.length > 100) {
    throw new ApiError(400, "提醒回执无效");
  }
  const kind = body.kind as ReminderKind;
  const now = Date.now();
  const current = await reminderInbox(env, session.studentId!, now);
  const reminder = current.reminders.find((item) =>
    item.assignmentId === assignmentId && item.kind === kind);
  if (!reminder || reminder.sourceVersion !== body.sourceVersion) {
    throw new ApiError(409, "提醒内容已更新，请刷新后重试");
  }
  await markReminderRead(env.DB, {
    studentId: session.studentId!,
    assignmentId,
    kind,
    sourceVersion: reminder.sourceVersion,
    readAt: now,
  });
  return json(await reminderInbox(env, session.studentId!, now));
}

async function removeStudent(
  request: Request,
  env: HomeworkEnvironment,
  studentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const studentId = Number(studentIdText);
  if (!Number.isInteger(studentId) || studentId <= 0) {
    throw new ApiError(400, "学生编号无效");
  }
  if (!(await deleteStudent(env.DB, studentId))) {
    throw new ApiError(404, "学生不存在");
  }
  await flushImageDeletionQueueBestEffort(env);
  return new Response(null, { status: 204 });
}

async function resetPassword(
  request: Request,
  env: HomeworkEnvironment,
  studentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const studentId = Number(studentIdText);
  if (!Number.isInteger(studentId) || studentId <= 0) {
    throw new ApiError(400, "学生编号无效");
  }
  const body = await readJsonObject(request);
  if (body.confirm !== "RESET_STUDENT_PASSWORD") {
    throw new ApiError(400, "需要确认重置学生密码");
  }
  if (!(await resetStudentPassword(env.DB, studentId))) {
    throw new ApiError(404, "学生不存在");
  }
  return new Response(null, { status: 204 });
}

async function removeAllStudents(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  if (body.confirm !== "CLEAR_ALL") {
    throw new ApiError(400, "需要确认清空全部学生");
  }
  await clearStudents(env.DB);
  await flushImageDeletionQueueBestEffort(env);
  return new Response(null, { status: 204 });
}

function assignmentContent(value: unknown, optional = false): string | undefined {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > 500) {
    throw new ApiError(400, "作业内容应为 1 至 500 个字符");
  }
  return value.trim();
}

function assignmentDueAt(value: unknown, optional = false): number | undefined {
  if (value === undefined && optional) return undefined;
  if (typeof value !== "string") throw new ApiError(400, "完成时间无效");
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) throw new ApiError(400, "完成时间无效");
  return parsed;
}

function assignmentStudentIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    throw new ApiError(400, "至少选择一名学生");
  }
  const ids = [...new Set(value.map(Number))];
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new ApiError(400, "学生编号无效");
  }
  return ids;
}

function parseAssignmentId(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ApiError(400, "作业编号无效");
  }
  return parsed;
}

function assignmentStateAction(body: Record<string, unknown>): AssignmentStateAction {
  const keys = Object.keys(body);
  if (
    keys.length !== 1
    || keys[0] !== "action"
    || !["withdraw", "publish", "archive", "unarchive"].includes(body.action as string)
  ) {
    throw new ApiError(400, "作业状态操作无效");
  }
  return body.action as AssignmentStateAction;
}

async function addAssignment(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  const content = assignmentContent(body.content)!;
  const dueAt = assignmentDueAt(body.dueAt)!;
  const questions = parseQuestions(body.questions);
  const classIds = parseTargetSelection(body.classIds ?? [], true);
  const legacyStudentIds = body.studentIds === undefined
    ? []
    : parseTargetSelection(body.studentIds, true);
  const explicitStudentIds = body.includeStudentIds === undefined
    ? []
    : parseTargetSelection(body.includeStudentIds, true);
  const includeStudentIds = parseTargetSelection(
    [...legacyStudentIds, ...explicitStudentIds],
    true,
  );
  const excludeStudentIds = body.excludeStudentIds === undefined
    ? []
    : parseTargetSelection(body.excludeStudentIds, true);
  if (classIds.length > 0) {
    const existingClasses = new Set((await listClasses(env.DB)).map((item) => item.id));
    if (classIds.some((classId) => !existingClasses.has(classId))) {
      throw new ApiError(400, "选中的班级不存在");
    }
  }
  const studentIds = parseTargetSelection(await resolveAssignmentTargets(env.DB, {
    classIds,
    includeStudentIds,
    excludeStudentIds,
  }));
  const attachmentUploadKeys = parseAttachmentUploadKeys(body.attachmentUploadKeys);
  try {
    const assignment = await createAssignmentRecord(
      env.DB,
      content,
      dueAt,
      studentIds,
      questions,
      attachmentUploadKeys,
    );
    return json({ assignment }, 201);
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_TARGETS") {
      throw new ApiError(400, "选中的学生不存在或已停用");
    }
    if (error instanceof Error && error.message === "INVALID_ATTACHMENTS") {
      throw new ApiError(400, "附件已失效，请重新上传");
    }
    if (error instanceof Error && error.message === "ATTACHMENTS_TOO_LARGE") {
      throw new ApiError(400, "附件总大小不能超过 40 MiB");
    }
    throw error;
  }
}

function parseAttachmentUploadKeys(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_ATTACHMENTS_PER_ASSIGNMENT) {
    throw new ApiError(400, `附件最多 ${MAX_ATTACHMENTS_PER_ASSIGNMENT} 个`);
  }
  return value.map((entry) => parseIdempotencyKey(entry, "附件标识"));
}

function parsePositiveIdList(value: unknown, label: string, max: number): number[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > max) {
    throw new ApiError(400, `${label}无效`);
  }
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const entry of value) {
    const id = positiveId(entry, label);
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function parseQuestionEdits(value: unknown): Array<{ id: number; prompt: string }> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 20) {
    throw new ApiError(400, "简答题设置无效");
  }
  const seen = new Set<number>();
  return value.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new ApiError(400, "简答题设置无效");
    }
    const candidate = item as Record<string, unknown>;
    const id = positiveId(candidate.id, "题目编号");
    if (seen.has(id) || typeof candidate.prompt !== "string") {
      throw new ApiError(400, "简答题设置无效");
    }
    seen.add(id);
    const prompt = candidate.prompt.trim();
    if (answerLength(prompt) < 1 || answerLength(prompt) > 500) {
      throw new ApiError(400, "简答题设置无效");
    }
    return { id, prompt };
  });
}

async function editAssignment(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const assignmentId = parseAssignmentId(assignmentIdText);
  const body = await readJsonObject(request);
  const content = assignmentContent(body.content, true);
  const dueAt = assignmentDueAt(body.dueAt, true);
  const questions = parseQuestionEdits(body.questions);
  const keepAttachmentIds = parsePositiveIdList(
    body.keepAttachmentIds,
    "附件编号",
    MAX_ATTACHMENTS_PER_ASSIGNMENT,
  );
  const attachmentUploadKeys = body.attachmentUploadKeys === undefined
    ? undefined
    : parseAttachmentUploadKeys(body.attachmentUploadKeys);
  if (
    content === undefined
    && dueAt === undefined
    && questions === undefined
    && keepAttachmentIds === undefined
    && attachmentUploadKeys === undefined
  ) {
    throw new ApiError(400, "没有需要修改的内容");
  }
  try {
    const assignment = await updateAssignmentRecord(env.DB, assignmentId, {
      content,
      dueAt,
      questions,
      keepAttachmentIds,
      attachmentUploadKeys,
    });
    if (assignment === "NOT_FOUND") throw new ApiError(404, "作业不存在");
    if (assignment === "INVALID_STATE") throw new ApiError(409, "仅已发布作业可以修改");
    await flushImageDeletionQueueBestEffort(env);
    return json({ assignment });
  } catch (error) {
    if (error instanceof Error && error.message === "INVALID_QUESTIONS") {
      throw new ApiError(409, "只能修改已发布简答题的文案，不能新增、删除或重排题目");
    }
    if (error instanceof Error && error.message === "INVALID_ATTACHMENTS") {
      throw new ApiError(400, "附件已失效，请重新上传");
    }
    if (error instanceof Error && error.message === "ATTACHMENTS_TOO_LARGE") {
      throw new ApiError(400, "附件总大小不能超过 40 MiB");
    }
    throw error;
  }
}

async function appendAssignmentTargets(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const assignmentId = parseAssignmentId(assignmentIdText);
  const body = await readJsonObject(request);
  const studentIds = parseTargetSelection(body.studentIds);
  const result = await addAssignmentTargets(env.DB, assignmentId, studentIds);
  if (result === "NOT_FOUND") throw new ApiError(404, "作业不存在");
  if (result === "INVALID_STATE") throw new ApiError(409, "已归档作业不能补发");
  if (result === "INVALID_TARGETS") throw new ApiError(400, "请选择要补发的有效学生");
  return json(result);
}

async function removeArchivedAssignment(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const assignmentId = parseAssignmentId(assignmentIdText);
  const body = await readJsonObject(request);
  if (body.confirm !== "DELETE_ARCHIVED_ASSIGNMENT") {
    throw new ApiError(400, "需要确认永久删除已归档作业");
  }
  const deleted = await deleteArchivedAssignment(env.DB, assignmentId);
  if (deleted === "NOT_FOUND") throw new ApiError(404, "作业不存在");
  if (deleted === "INVALID_STATE") throw new ApiError(409, "仅可永久删除已归档作业");
  await flushImageDeletionQueueBestEffort(env);
  return new Response(null, { status: 204 });
}

async function changeAssignmentState(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const assignmentId = parseAssignmentId(assignmentIdText);
  const action = assignmentStateAction(await readJsonObject(request));
  const assignment = await transitionAssignment(env.DB, assignmentId, action);
  if (assignment === "NOT_FOUND") throw new ApiError(404, "作业不存在");
  if (assignment === "INVALID_STATE") throw new ApiError(409, "作业当前状态不允许此操作");
  return json({ assignment });
}

async function saveFeedback(
  request: Request,
  env: HomeworkEnvironment,
  submissionIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const submissionId = positiveId(submissionIdText, "提交编号");
  const body = await readJsonObject(request);
  const expectedVersion = positiveId(body.expectedVersion, "提交版本");
  if (typeof body.overallComment !== "string") throw new ApiError(400, "总评格式无效");
  const overallComment = body.overallComment.trim();
  if (answerLength(overallComment) > MAX_FEEDBACK_CHARS) {
    throw new ApiError(400, `批注不能超过 ${MAX_FEEDBACK_CHARS} 个字符`);
  }
  if (body.imageComment !== undefined && typeof body.imageComment !== "string") {
    throw new ApiError(400, "图片批注格式无效");
  }
  const imageComment = (typeof body.imageComment === "string" ? body.imageComment : "").trim();
  if (answerLength(imageComment) > MAX_FEEDBACK_CHARS) {
    throw new ApiError(400, `批注不能超过 ${MAX_FEEDBACK_CHARS} 个字符`);
  }
  const rawComments = body.questionComments ?? [];
  if (!Array.isArray(rawComments) || rawComments.length > 20) {
    throw new ApiError(400, "逐题批注格式无效");
  }
  const seen = new Set<number>();
  const questionComments = rawComments.map((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new ApiError(400, "逐题批注格式无效");
    }
    const entry = value as Record<string, unknown>;
    const questionId = positiveId(entry.questionId, "题目编号");
    if (seen.has(questionId) || typeof entry.comment !== "string") {
      throw new ApiError(400, "逐题批注格式无效");
    }
    seen.add(questionId);
    const comment = entry.comment.trim();
    if (answerLength(comment) > MAX_FEEDBACK_CHARS) {
      throw new ApiError(400, `批注不能超过 ${MAX_FEEDBACK_CHARS} 个字符`);
    }
    return { questionId, comment };
  });
  try {
    const feedback = await saveSubmissionFeedback(env.DB, {
      submissionId,
      expectedVersion,
      overallComment,
      imageComment,
      questionComments,
      updatedAt: Date.now(),
    });
    return json({ feedback });
  } catch (error) {
    if (error instanceof SubmissionVersionConflictError) {
      throw new ApiError(409, "学生已重新提交，请刷新后再批注");
    }
    if (error instanceof SubmissionFeedbackTargetError) {
      if (error.message === "SUBMISSION_NOT_FOUND") throw new ApiError(404, "提交不存在");
      throw new ApiError(400, "批注题目无效");
    }
    throw error;
  }
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_COUNT = 12;
const MAX_REQUEST_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 200 * 1024;
const ATTACHMENT_TYPES = new Set([...IMAGE_TYPES, "application/pdf"]);
const MAX_ATTACHMENT_PDF_BYTES = 10 * 1024 * 1024;

function imageExtension(contentType: string): string {
  return {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
  }[contentType] ?? "img";
}

function attachmentExtension(contentType: string): string {
  return contentType === "application/pdf" ? "pdf" : imageExtension(contentType);
}

// 附件名只用于展示和下载头：去掉控制字符与路径分隔符，限制长度。
function sanitizeAttachmentFileName(value: string): string {
  const cleaned = value
    .replace(/[\x00-\x1F\x7F/\\]/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || "附件";
}

function contentDispositionFileName(fileName: string): string {
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (char) => (
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  ));
  return `filename*=UTF-8''${encoded}`;
}

async function submitImage(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  const session = requireRole(await getSession(request, env), "student");
  const assignmentId = parseAssignmentId(assignmentIdText);
  const assignment = await targetAssignment(env.DB, assignmentId, session.studentId!);
  if (assignment === null) throw new ApiError(403, "这项作业没有布置给你");
  if (assignment.status !== "published") throw new ApiError(409, "当前作业不接受提交");

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "图片上传内容无效");
  }
  const answerFields = form.getAll("answers");
  if (answerFields.length > 1 || (answerFields[0] !== undefined && typeof answerFields[0] !== "string")) {
    throw new ApiError(400, "简答题答案无效");
  }
  let rawAnswers: unknown = [];
  if (typeof answerFields[0] === "string") {
    try {
      rawAnswers = JSON.parse(answerFields[0]);
    } catch {
      throw new ApiError(400, "简答题答案无效");
    }
  }
  const answers = validateAnswers(assignment.questions, rawAnswers);
  const files = form.getAll("images");
  const thumbnailFields = form.getAll("thumbnails");
  if (files.length === 0 || files.length > MAX_IMAGE_COUNT || files.some((file) => !(file instanceof File))) {
    throw new ApiError(400, `请选择 1 至 ${MAX_IMAGE_COUNT} 张作业截图`);
  }
  const images = files as File[];
  if (
    thumbnailFields.length !== images.length
    || thumbnailFields.some((file) => !(file instanceof File))
  ) {
    throw new ApiError(400, "每张图片都需要一张缩略图");
  }
  const thumbnails = thumbnailFields as File[];
  for (const image of images) {
    if (!IMAGE_TYPES.has(image.type)) throw new ApiError(415, "仅支持 JPG、PNG、WebP 或 GIF 图片");
    if (image.size === 0) throw new ApiError(400, "图片不能为空");
    if (image.size > MAX_IMAGE_BYTES) throw new ApiError(413, "图片不能超过 8 MiB");
  }
  if (images.reduce((total, image) => total + image.size, 0) > MAX_REQUEST_IMAGE_BYTES) {
    throw new ApiError(413, "图片总大小不能超过 24 MiB");
  }
  for (const thumbnail of thumbnails) {
    if (thumbnail.type !== "image/jpeg") throw new ApiError(415, "缩略图必须为 JPEG 格式");
    if (thumbnail.size === 0) throw new ApiError(400, "缩略图不能为空");
    if (thumbnail.size > MAX_THUMBNAIL_BYTES) throw new ApiError(413, "缩略图不能超过 200 KiB");
  }
  const newImages = await Promise.all(images.map(async (image, index) => {
    const objectId = crypto.randomUUID();
    const thumbnail = thumbnails[index];
    return {
      objectKey: `submissions/${assignmentId}/${session.studentId}/${objectId}.${imageExtension(image.type)}`,
      contentType: image.type,
      fileSize: image.size,
      value: await image.arrayBuffer(),
      thumbnailObjectKey: `submissions/${assignmentId}/${session.studentId}/${objectId}.thumb.jpg`,
      thumbnailSize: thumbnail.size,
      thumbnailValue: await thumbnail.arrayBuffer(),
    };
  }));
  const uploadedObjects = newImages.flatMap((image) => [
    { key: image.objectKey, value: image.value },
    { key: image.thumbnailObjectKey, value: image.thumbnailValue },
  ]);
  try {
    await putImagesWithRollback(env.SUBMISSIONS, uploadedObjects);
  } catch (error) {
    await queueFailedFreshImageCleanup(env, error);
    throw error;
  }

  const submittedAt = Date.now();
  let submission;
  try {
    submission = await runWithImageCleanupOnError(
      env.SUBMISSIONS,
      uploadedObjects.map((image) => image.key),
      () => saveSubmissionWithImages(env.DB, {
        assignmentId,
        studentId: session.studentId!,
        images: newImages,
        answers,
        submittedAt,
      }),
    );
  } catch (error) {
    await queueFailedFreshImageCleanup(env, error);
    if (error instanceof SubmissionNotEligibleError) {
      throw new ApiError(409, "当前作业不接受提交");
    }
    throw error;
  }
  await flushImageDeletionQueueBestEffort(env);
  return json(
    {
      submission: {
        id: submission.id,
        version: submission.version,
        submittedAt: submission.submittedAt,
        isLate: submission.isLate,
        answers: submission.answers,
        feedback: submission.feedback,
        images: publicImages(submission.images),
      },
    },
    submission.version === 1 ? 201 : 200,
  );
}

function randomOpaqueId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function publicSubmissionDraft(draft: Awaited<ReturnType<typeof createOrResumeSubmissionDraft>>) {
  return {
    id: draft.id,
    assignmentId: draft.assignmentId,
    status: draft.status,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    expiresAt: draft.expiresAt,
    images: draft.images.map((image) => ({
      id: image.id,
      position: image.position,
      uploadKey: image.uploadKey,
      contentType: image.contentType,
      fileSize: image.fileSize,
      thumbnailSize: image.thumbnailSize,
      createdAt: image.createdAt,
    })),
  };
}

function publicCompletedSubmission(
  submission: Awaited<ReturnType<typeof completeSubmissionDraft>>,
) {
  return {
    id: submission.id,
    version: submission.version,
    submittedAt: submission.submittedAt,
    isLate: submission.isLate,
    answers: submission.answers,
    feedback: submission.feedback,
    images: publicImages(submission.images),
  };
}

async function queueAndFlushImageKeys(env: HomeworkEnvironment, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await queueImageDeletionKeys(env.DB, keys);
  await flushImageDeletionQueueBestEffort(env);
}

function mapSubmissionDraftError(error: unknown): never {
  if (error instanceof SubmissionNotEligibleError) {
    throw new ApiError(409, "当前作业不接受提交");
  }
  if (error instanceof SubmissionDraftError) {
    if (error.code === "DRAFT_NOT_FOUND") throw new ApiError(404, "提交草稿不存在");
    if (error.code === "DRAFT_EXPIRED") throw new ApiError(409, "提交草稿已过期，请重新开始");
    if (error.code === "DRAFT_COMPLETION_CONFLICT") {
      throw new ApiError(409, "提交请求已变化，请刷新后重试");
    }
    throw new ApiError(400, "请至少上传 1 张并按顺序排列作业图片");
  }
  throw error;
}

async function requireOwnedActiveDraft(request: Request, env: HomeworkEnvironment, draftIdText: string) {
  const session = requireRole(await getSession(request, env), "student");
  const draftId = parseDraftId(draftIdText);
  const draft = await submissionDraftById(env.DB, draftId, session.studentId!);
  if (!draft) throw new ApiError(404, "提交草稿不存在");
  if (draft.expiresAt <= Date.now()) {
    await expireSubmissionDrafts(env.DB, Date.now(), 20);
    await flushImageDeletionQueueBestEffort(env);
    throw new ApiError(409, "提交草稿已过期，请重新开始");
  }
  return { session, draftId, draft };
}

async function createSubmissionDraft(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  const session = requireRole(await getSession(request, env), "student");
  const body = await readJsonObject(request);
  const assignmentId = positiveId(body.assignmentId, "作业编号");
  const assignment = await targetAssignment(env.DB, assignmentId, session.studentId!);
  if (!assignment) throw new ApiError(403, "这项作业没有布置给你");
  if (assignment.status !== "published") throw new ApiError(409, "当前作业不接受提交");
  const now = Date.now();
  await expireSubmissionDrafts(env.DB, now, 20);
  await flushImageDeletionQueueBestEffort(env);
  try {
    const draft = await createOrResumeSubmissionDraft(env.DB, {
      id: randomOpaqueId(),
      studentId: session.studentId!,
      assignmentId,
      createdAt: now,
      expiresAt: draftExpiresAt(now),
    });
    return json({ draft: publicSubmissionDraft(draft) }, draft.createdAt === now ? 201 : 200);
  } catch (error) {
    mapSubmissionDraftError(error);
  }
}

async function readSubmissionDraft(
  request: Request,
  env: HomeworkEnvironment,
  draftIdText: string,
): Promise<Response> {
  const { draft } = await requireOwnedActiveDraft(request, env, draftIdText);
  return json({ draft: publicSubmissionDraft(draft) });
}

function logDraftImageUploadFailure(
  stage: "parse" | "storage" | "database",
  context: { imageType?: string; imageSize?: number; thumbnailSize?: number; position?: number },
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({
    event: "submission_draft_image_upload_failed",
    stage,
    ...context,
    error: message.slice(0, 500),
  }));
}

async function uploadSubmissionDraftImage(
  request: Request,
  env: HomeworkEnvironment,
  draftIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  const { session, draftId, draft } = await requireOwnedActiveDraft(request, env, draftIdText);
  let form: FormData;
  try {
    form = await request.formData();
  } catch (error) {
    logDraftImageUploadFailure("parse", {}, error);
    throw new ApiError(400, "图片上传内容无效");
  }
  const imageFields = form.getAll("image");
  const thumbnailFields = form.getAll("thumbnail");
  if (imageFields.length !== 1 || !(imageFields[0] instanceof File)) {
    throw new ApiError(400, "请选择一张作业截图");
  }
  if (thumbnailFields.length !== 1 || !(thumbnailFields[0] instanceof File)) {
    throw new ApiError(400, "图片需要一张缩略图");
  }
  const image = imageFields[0];
  const thumbnail = thumbnailFields[0];
  const uploadKey = parseIdempotencyKey(form.get("uploadKey"), "上传标识");
  const position = Number(form.get("position"));
  if (!Number.isInteger(position) || position < 0 || position >= MAX_IMAGE_COUNT) {
    throw new ApiError(400, "图片顺序无效");
  }
  const previous = draft.images.find((item) => item.uploadKey === uploadKey);
  if (previous) {
    return json({ image: publicSubmissionDraft({ ...draft, images: [previous] }).images[0] });
  }
  if (!IMAGE_TYPES.has(image.type)) throw new ApiError(415, "仅支持 JPG、PNG、WebP 或 GIF 图片");
  if (image.size === 0) throw new ApiError(400, "图片不能为空");
  if (image.size > MAX_IMAGE_BYTES) throw new ApiError(413, "图片不能超过 8 MiB");
  if (thumbnail.type !== "image/jpeg") throw new ApiError(415, "缩略图必须为 JPEG 格式");
  if (thumbnail.size === 0) throw new ApiError(400, "缩略图不能为空");
  if (thumbnail.size > MAX_THUMBNAIL_BYTES) throw new ApiError(413, "缩略图不能超过 200 KiB");
  if (draft.images.length >= MAX_IMAGE_COUNT) throw new ApiError(400, `最多上传 ${MAX_IMAGE_COUNT} 张作业图片`);

  const objectId = crypto.randomUUID();
  const objectKey = `drafts/${session.studentId}/${draftId}/${objectId}.${imageExtension(image.type)}`;
  const thumbnailObjectKey = `drafts/${session.studentId}/${draftId}/${objectId}.thumb.jpg`;
  const uploadedObjects = [
    { key: objectKey, value: await image.arrayBuffer() },
    { key: thumbnailObjectKey, value: await thumbnail.arrayBuffer() },
  ];
  try {
    await putImagesWithRollback(env.SUBMISSIONS, uploadedObjects);
  } catch (error) {
    logDraftImageUploadFailure("storage", {
      imageType: image.type,
      imageSize: image.size,
      thumbnailSize: thumbnail.size,
      position,
    }, error);
    await queueFailedFreshImageCleanup(env, error);
    throw error;
  }

  try {
    const stored = await addSubmissionDraftImage(env.DB, {
      draftId,
      studentId: session.studentId!,
      uploadKey,
      position,
      objectKey,
      contentType: image.type,
      fileSize: image.size,
      thumbnailObjectKey,
      thumbnailSize: thumbnail.size,
      createdAt: Date.now(),
    });
    if (stored.objectKey !== objectKey) {
      await queueAndFlushImageKeys(env, [objectKey, thumbnailObjectKey]);
    }
    return json({
      image: publicSubmissionDraft({ ...draft, images: [stored] }).images[0],
    }, stored.objectKey === objectKey ? 201 : 200);
  } catch (error) {
    logDraftImageUploadFailure("database", {
      imageType: image.type,
      imageSize: image.size,
      thumbnailSize: thumbnail.size,
      position,
    }, error);
    const { failed } = await deleteImages(env.SUBMISSIONS, [objectKey, thumbnailObjectKey]);
    if (failed.length > 0) await queueImageDeletionKeys(env.DB, failed);
    mapSubmissionDraftError(error);
  }
}

async function deleteSubmissionDraftImage(
  request: Request,
  env: HomeworkEnvironment,
  draftIdText: string,
  imageIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  const { session, draftId } = await requireOwnedActiveDraft(request, env, draftIdText);
  const keys = await removeSubmissionDraftImage(env.DB, {
    draftId,
    studentId: session.studentId!,
    imageId: positiveId(imageIdText, "图片编号"),
    removedAt: Date.now(),
  });
  if (keys.length === 0) throw new ApiError(404, "草稿图片不存在");
  await queueAndFlushImageKeys(env, keys);
  return new Response(null, { status: 204 });
}

async function abandonSubmissionDraftRequest(
  request: Request,
  env: HomeworkEnvironment,
  draftIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  const { session, draftId } = await requireOwnedActiveDraft(request, env, draftIdText);
  await abandonSubmissionDraft(env.DB, {
    draftId,
    studentId: session.studentId!,
    abandonedAt: Date.now(),
  });
  await flushImageDeletionQueueBestEffort(env);
  return new Response(null, { status: 204 });
}

async function completeSubmissionDraftRequest(
  request: Request,
  env: HomeworkEnvironment,
  draftIdText: string,
): Promise<Response> {
  requireMutationSource(request);
  const session = requireRole(await getSession(request, env), "student");
  const draftId = parseDraftId(draftIdText);
  const body = await readJsonObject(request);
  const completionKey = parseIdempotencyKey(body.completionKey, "提交标识");
  const draft = await submissionDraftById(env.DB, draftId, session.studentId!);
  let answers: Array<{ questionId: number; answer: string }>;
  if (draft) {
    if (draft.expiresAt <= Date.now()) {
      await expireSubmissionDrafts(env.DB, Date.now(), 20);
      await flushImageDeletionQueueBestEffort(env);
      throw new ApiError(409, "提交草稿已过期，请重新开始");
    }
    const assignment = await targetAssignment(env.DB, draft.assignmentId, session.studentId!);
    if (!assignment || assignment.status !== "published") {
      throw new ApiError(409, "当前作业不接受提交");
    }
    answers = validateAnswers(assignment.questions, body.answers ?? []);
  } else {
    // Completed drafts are intentionally hidden by the active-draft read API;
    // the repository still resolves a retry by completion key atomically.
    if (!Array.isArray(body.answers)) throw new ApiError(400, "简答题答案无效");
    answers = body.answers as Array<{ questionId: number; answer: string }>;
  }
  try {
    const submission = await completeSubmissionDraft(env.DB, {
      draftId,
      studentId: session.studentId!,
      completionKey,
      answers,
      submittedAt: Date.now(),
    });
    await flushImageDeletionQueueBestEffort(env);
    return json({ submission: publicCompletedSubmission(submission) }, submission.version === 1 ? 201 : 200);
  } catch (error) {
    mapSubmissionDraftError(error);
  }
}

async function readSubmissionImage(
  request: Request,
  env: HomeworkEnvironment,
  submissionIdText: string,
): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const submission = await submissionById(env.DB, Number(submissionIdText));
  if (!submission) throw new ApiError(404, "作业图片不存在");
  if (session.role !== "admin" && session.studentId !== submission.studentId) {
    throw new ApiError(403, "没有访问权限");
  }
  const first = submission.images[0];
  if (!first) throw new ApiError(404, "作业图片暂时不可用，请稍后刷新");
  const image = await getImage(env.SUBMISSIONS, first.objectKey);
  if (!image || image.byteLength === 0) throw new ApiError(404, "作业图片暂时不可用，请稍后刷新");
  return new Response(image, {
    headers: {
      "content-type": first.contentType,
      "content-length": String(image.byteLength),
      "cache-control": "private, no-store",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
    },
  });
}

async function readSubmissionImageByMetadataId(
  request: Request,
  env: HomeworkEnvironment,
  imageIdText: string,
): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const image = await submissionImageById(env.DB, Number(imageIdText));
  if (!image) throw new ApiError(404, "作业图片不存在");
  if (session.role !== "admin" && session.studentId !== image.studentId) {
    throw new ApiError(403, "没有访问权限");
  }
  const value = await getImage(env.SUBMISSIONS, image.objectKey);
  if (!value || value.byteLength === 0) throw new ApiError(404, "作业图片暂时不可用，请稍后刷新");
  return new Response(value, {
    headers: {
      "content-type": image.contentType,
      "content-length": String(value.byteLength),
      "cache-control": "private, no-store",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
    },
  });
}

async function readSubmissionThumbnailByMetadataId(
  request: Request,
  env: HomeworkEnvironment,
  imageIdText: string,
): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const image = await submissionImageById(env.DB, Number(imageIdText));
  if (!image) throw new ApiError(404, "作业缩略图不存在");
  if (session.role !== "admin" && session.studentId !== image.studentId) {
    throw new ApiError(403, "没有访问权限");
  }
  if (!image.thumbnailObjectKey || !image.thumbnailSize) {
    throw new ApiError(404, "作业缩略图暂时不可用");
  }
  const value = await getImage(env.SUBMISSIONS, image.thumbnailObjectKey);
  if (!value) throw new ApiError(404, "作业缩略图暂时不可用");
  return new Response(value, {
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(image.thumbnailSize),
      "cache-control": "private, max-age=300",
      "content-disposition": "inline",
      "x-content-type-options": "nosniff",
    },
  });
}

async function readSubmissionImageLinks(
  request: Request,
  env: HomeworkEnvironment,
  submissionIdText: string,
): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const submissionId = Number(submissionIdText);
  if (!Number.isSafeInteger(submissionId) || submissionId <= 0) {
    throw new ApiError(400, "作业提交编号无效");
  }
  const submission = await submissionById(env.DB, submissionId);
  if (!submission) throw new ApiError(404, "作业提交不存在");
  if (session.role !== "admin" && session.studentId !== submission.studentId) {
    throw new ApiError(403, "没有访问权限");
  }
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== "thumbnail" && kind !== "original") {
    throw new ApiError(400, "图片链接类型无效");
  }
  const images = [...submission.images].sort((first, second) => first.position - second.position);
  const keys = images.map((image) => kind === "thumbnail"
    ? image.thumbnailObjectKey ?? image.objectKey
    : image.objectKey);
  const imageStore: HomeworkImageStore = env.SUBMISSIONS;
  // 分批签名：对象存储一次签过多元 key 容易超时/超限，整批失败会把列表全量回退到
  // 鉴权代理路径。按批签名，部分成功用直链、失败的那几张单独回退，保证大列表稳定。
  const signed: Map<string, string> = new Map();
  const BATCH = 50;
  for (let start = 0; start < keys.length; start += BATCH) {
    const batch = keys.slice(start, start + BATCH);
    try {
      const batchUrls = await imageStore.signedUrls(batch, 600);
      for (const [key, url] of batchUrls) signed.set(key, url);
    } catch {
      // 这一批签名失败，留空，下面按 key 回退代理路径。
    }
  }
  return json({
    images: images.map((image, index) => ({
      imageId: image.id,
      position: image.position,
      url: signed.get(keys[index]) ?? (
        kind === "thumbnail" && image.thumbnailObjectKey
          ? `/api/submission-images/${image.id}/thumbnail`
          : `/api/submission-images/${image.id}`
      ),
    })),
  });
}

async function uploadAttachment(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "附件上传内容无效");
  }
  const fileFields = form.getAll("file");
  if (fileFields.length !== 1 || !(fileFields[0] instanceof File)) {
    throw new ApiError(400, "请选择一个附件文件");
  }
  const file = fileFields[0];
  const uploadKey = parseIdempotencyKey(form.get("uploadKey"), "附件标识");
  if (!ATTACHMENT_TYPES.has(file.type)) {
    throw new ApiError(415, "仅支持 JPG、PNG、WebP、GIF 图片或 PDF 文件");
  }
  if (file.size === 0) throw new ApiError(400, "附件不能为空");
  if (file.type === "application/pdf" && file.size > MAX_ATTACHMENT_PDF_BYTES) {
    throw new ApiError(413, "PDF 不能超过 10 MiB");
  }
  if (file.type !== "application/pdf" && file.size > MAX_IMAGE_BYTES) {
    throw new ApiError(413, "图片不能超过 8 MiB");
  }
  const fileName = sanitizeAttachmentFileName(file.name);
  const now = Date.now();
  const staged = await stageAttachmentUpload(env.DB, {
    uploadKey,
    objectKey: `attachments/${crypto.randomUUID()}.${attachmentExtension(file.type)}`,
    fileName,
    contentType: file.type,
    fileSize: file.size,
    now,
    expiresAt: now + ATTACHMENT_UPLOAD_TTL_MS,
  });
  if (staged === "CLAIMED") throw new ApiError(409, "附件已随作业发布，不能重复上传");
  // 幂等重试（同 uploadKey）复用首次登记的对象键；内容不一致说明标识被误用。
  if (
    staged.contentType !== file.type
    || staged.fileSize !== file.size
    || staged.fileName !== fileName
  ) {
    throw new ApiError(409, "附件标识已被其他文件使用");
  }
  try {
    // file.size 来自 multipart 分段头，arrayBuffer() 才是真实字节；二者不一致说明分段读取有误
    // （历史上 MIME 修复过渡期出现过 size 标 48142 但内容为 0 的坏对象）。校验不一致即拒绝，
    // 避免把空内容当成功存进对象存储。
    const buffer = await file.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength !== file.size) {
      throw new ApiError(400, "附件内容读取异常，请重新选择后再上传");
    }
    await putImagesWithRollback(env.SUBMISSIONS, [
      { key: staged.objectKey, value: buffer },
    ]);
  } catch (error) {
    await queueFailedFreshImageCleanup(env, error);
    throw error;
  }
  return json({
    attachment: {
      uploadKey: staged.uploadKey,
      fileName: staged.fileName,
      contentType: staged.contentType,
      fileSize: staged.fileSize,
    },
  }, 201);
}

async function discardAttachment(request: Request, env: HomeworkEnvironment, uploadKeyText: string): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const uploadKey = parseIdempotencyKey(uploadKeyText, "附件标识");
  const objectKey = await discardAttachmentUpload(env.DB, uploadKey);
  // 对象删除走队列（失败可重试）；已认领的附件不在此处删除（assignment_id 非空时 DELETE 不匹配）。
  if (objectKey) {
    await queueImageDeletionKeys(env.DB, [objectKey]);
    await flushImageDeletionQueueBestEffort(env);
  }
  return new Response(null, { status: 204 });
}

// ---- 登录页品牌落地页(小程序端)----
// 读端点公开(登录页尚未登录);图片经代理下发,URL 带 ?v=updatedAt 做缓存破坏,
// 换图即换 URL,因此可以长缓存。

const MAX_BRAND_TEXT_CHARS = 500;

function imageContentTypeForKey(key: string): string {
  const extension = key.split(".").pop()?.toLowerCase();
  return {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
  }[extension ?? ""] ?? "application/octet-stream";
}

async function readBrandLanding(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const config = await getBrandLanding(env.DB);
  return json({
    enabled: config.enabled,
    text: config.text,
    imageUrl: config.imageKey ? `/api/brand-landing/image?v=${config.updatedAt}` : null,
  });
}

async function readBrandLandingImage(request: Request, env: HomeworkEnvironment): Promise<Response> {
  const config = await getBrandLanding(env.DB);
  if (!config.imageKey) throw new ApiError(404, "品牌图片不存在");
  const value = await getImage(env.SUBMISSIONS, config.imageKey);
  // 空 ArrayBuffer 是 truthy,需显式判空(与附件下载同一坑)。
  if (!value || value.byteLength === 0) throw new ApiError(404, "品牌图片暂时不可用,请稍后刷新");
  return new Response(value, {
    headers: {
      "content-type": imageContentTypeForKey(config.imageKey),
      "content-length": String(value.byteLength),
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}

async function updateBrandLanding(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  const enabled = body.enabled;
  const text = typeof body.text === "string" ? body.text.trim() : null;
  if (typeof enabled !== "boolean") throw new ApiError(400, "开关状态无效");
  if (text === null || answerLength(text) > MAX_BRAND_TEXT_CHARS) {
    throw new ApiError(400, `落地页文案不能超过 ${MAX_BRAND_TEXT_CHARS} 个字符`);
  }
  const config = await setBrandLanding(env.DB, { enabled, text, now: Date.now() });
  return json({
    brandLanding: {
      enabled: config.enabled,
      text: config.text,
      imageUrl: config.imageKey ? `/api/brand-landing/image?v=${config.updatedAt}` : null,
    },
  });
}

async function uploadBrandImage(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    throw new ApiError(400, "图片上传内容无效");
  }
  const fileFields = form.getAll("file");
  if (fileFields.length !== 1 || !(fileFields[0] instanceof File)) {
    throw new ApiError(400, "请选择一张图片");
  }
  const file = fileFields[0];
  if (!IMAGE_TYPES.has(file.type)) throw new ApiError(415, "仅支持 JPG、PNG、WebP、GIF 图片");
  if (file.size === 0) throw new ApiError(400, "图片不能为空");
  if (file.size > MAX_IMAGE_BYTES) throw new ApiError(413, "图片不能超过 8 MiB");
  const objectKey = `brand/${crypto.randomUUID()}.${imageExtension(file.type)}`;
  try {
    const buffer = await file.arrayBuffer();
    // 与附件上传同一校验:分段读取字节数必须与声明大小一致,拒绝静默空对象。
    if (buffer.byteLength === 0 || buffer.byteLength !== file.size) {
      throw new ApiError(400, "图片内容读取异常,请重新选择后再上传");
    }
    await putImagesWithRollback(env.SUBMISSIONS, [{ key: objectKey, value: buffer }]);
  } catch (error) {
    await queueFailedFreshImageCleanup(env, error);
    throw error;
  }
  let previousKey: string | null;
  try {
    previousKey = await setBrandImage(env.DB, { imageKey: objectKey, now: Date.now() });
  } catch (error) {
    // 对象已上传但配置写入失败:把新对象入删除队列,避免孤儿。
    await queueImageDeletionKeys(env.DB, [objectKey]);
    await flushImageDeletionQueueBestEffort(env);
    throw error;
  }
  if (previousKey && previousKey !== objectKey) {
    await queueImageDeletionKeys(env.DB, [previousKey]);
    await flushImageDeletionQueueBestEffort(env);
  }
  const config = await getBrandLanding(env.DB);
  return json({
    brandLanding: {
      enabled: config.enabled,
      text: config.text,
      imageUrl: config.imageKey ? `/api/brand-landing/image?v=${config.updatedAt}` : null,
    },
  }, 201);
}

async function removeBrandImage(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const previousKey = await clearBrandImage(env.DB, Date.now());
  if (previousKey) {
    await queueImageDeletionKeys(env.DB, [previousKey]);
    await flushImageDeletionQueueBestEffort(env);
  }
  return new Response(null, { status: 204 });
}

async function readAttachmentLinks(
  request: Request,
  env: HomeworkEnvironment,
  assignmentIdText: string,
): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const assignmentId = parseAssignmentId(assignmentIdText);
  const attachments = await listAssignmentAttachmentsForSession(env.DB, assignmentId, session);
  if (attachments === "FORBIDDEN") throw new ApiError(403, "没有访问权限");
  // 与 readSubmissionImageLinks 同款：分批签名，失败批次回退鉴权代理路径。
  const keys = attachments.map((attachment) => attachment.objectKey);
  const imageStore: HomeworkImageStore = env.SUBMISSIONS;
  const signed: Map<string, string> = new Map();
  const BATCH = 50;
  for (let start = 0; start < keys.length; start += BATCH) {
    const batch = keys.slice(start, start + BATCH);
    try {
      const batchUrls = await imageStore.signedUrls(batch, 600);
      for (const [key, url] of batchUrls) signed.set(key, url);
    } catch {
      // 这一批签名失败，留空，下面按 key 回退代理路径。
    }
  }
  return json({
    attachments: attachments.map((attachment) => ({
      attachmentId: attachment.attachmentId,
      fileName: attachment.fileName,
      contentType: attachment.contentType,
      fileSize: attachment.fileSize,
      url: signed.get(attachment.objectKey) ?? `/api/attachments/${attachment.attachmentId}`,
    })),
  });
}

async function readAttachment(request: Request, env: HomeworkEnvironment, attachmentIdText: string): Promise<Response> {
  const session = requireSession(await getSession(request, env));
  const attachmentId = Number(attachmentIdText);
  if (!Number.isSafeInteger(attachmentId) || attachmentId <= 0) {
    throw new ApiError(400, "附件编号无效");
  }
  const attachment = await loadAttachmentForSession(env.DB, attachmentId, session);
  if (attachment === "NOT_FOUND") throw new ApiError(404, "附件不存在");
  if (attachment === "FORBIDDEN") throw new ApiError(403, "没有访问权限");
  const value = await getImage(env.SUBMISSIONS, attachment.objectKey);
  // 空 ArrayBuffer 是 truthy，需显式判空：COS 偶发最终一致性或历史坏对象会返回 0 字节，
  // 若放行会造成 content-length 与 body 不符的挂起响应（客户端收到空体并坏缓存）。
  if (!value || value.byteLength === 0) throw new ApiError(404, "附件暂时不可用，请稍后刷新");
  return new Response(value, {
    headers: {
      "content-type": attachment.contentType,
      // 以真实字节长为准，避免与 body 不符导致连接挂起。
      "content-length": String(value.byteLength),
      // 对象键为 uuid 不可变，允许客户端长缓存；图片内联预览，PDF 作为下载。
      "cache-control": "private, max-age=31536000, immutable",
      "content-disposition": attachment.contentType === "application/pdf"
        ? `attachment; ${contentDispositionFileName(attachment.fileName)}`
        : "inline",
      "x-content-type-options": "nosniff",
    },
  });
}

function cleanupBounds(month: string) {
  const bounds = beijingMonthBounds(month);
  if (bounds.end > Date.now()) throw new ApiError(400, "只能清理已结束的月份");
  return { month, ...bounds };
}

function parseCleanupExpected(value: unknown, month: string): MonthlyCleanupPreview {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "清理预览数据无效");
  }
  const input = value as Record<string, unknown>;
  const fields = ["assignments", "targets", "submissions", "originals", "thumbnails", "attachments", "bytes"] as const;
  const numbers = Object.fromEntries(fields.map((field) => {
    const number = input[field];
    if (!Number.isSafeInteger(number) || (number as number) < 0) {
      throw new ApiError(400, "清理预览数据无效");
    }
    return [field, number];
  })) as unknown as Omit<MonthlyCleanupPreview, "month">;
  if (input.month !== month) throw new ApiError(400, "清理预览月份不一致");
  return { month, ...numbers };
}

async function previewCleanupMonth(request: Request, env: HomeworkEnvironment): Promise<Response> {
  await requireAdmin(request, env);
  const month = new URL(request.url).searchParams.get("month") ?? "";
  return json(await previewMonthlyCleanup(env.DB, cleanupBounds(month)));
}

async function deleteCleanupMonth(request: Request, env: HomeworkEnvironment): Promise<Response> {
  requireMutationSource(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  const month = typeof body.month === "string" ? body.month : "";
  const bounds = cleanupBounds(month);
  if (body.confirm !== monthlyConfirmText(month)) {
    throw new ApiError(400, `请输入“${monthlyConfirmText(month)}”确认清理`);
  }
  const expected = parseCleanupExpected(body.expected, month);
  const deleted = await deleteMonthlyAssignments(env.DB, bounds, expected);
  if (deleted === "PREVIEW_CHANGED") {
    throw new ApiError(409, "数据已变化，请重新预览后再清理");
  }
  await flushImageDeletionQueueBestEffort(env);
  return json({ deleted });
}

export async function handleRequest(
  request: Request,
  env: HomeworkEnvironment,
): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/api/health") {
        return json({ ok: true });
      }
      if (request.method === "POST" && url.pathname === "/api/login") {
        return await login(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/logout") {
        return await logout(request, env);
      }
      if (request.method === "GET" && url.pathname === "/api/me") {
        const session = requireSession(await getSession(request, env));
        let securityQuestion = null;
        if (session.role === "student") {
          const credentials = await studentCredentialsById(env.DB, session.studentId!);
          securityQuestion = credentials
            ? securityQuestionView(credentials.securityQuestion)
            : null;
        }
        return json({ user: { role: session.role, name: session.name, securityQuestion } });
      }
      if (request.method === "PATCH" && url.pathname === "/api/me/password") {
        return await updateMyPassword(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/password-reset/question") {
        return await passwordResetQuestion(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/password-reset/confirm") {
        return await passwordResetConfirm(request, env);
      }
      if (request.method === "GET" && url.pathname === "/api/reminders") {
        return await listReminders(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/reminders/read") {
        return await readReminder(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/submission-drafts") {
        return await createSubmissionDraft(request, env);
      }
      const draftImageMatch = url.pathname.match(
        /^\/api\/submission-drafts\/([A-Za-z0-9_-]+)\/images\/(\d+)$/,
      );
      if (request.method === "DELETE" && draftImageMatch) {
        return await deleteSubmissionDraftImage(request, env, draftImageMatch[1], draftImageMatch[2]);
      }
      const draftUploadMatch = url.pathname.match(
        /^\/api\/submission-drafts\/([A-Za-z0-9_-]+)\/images$/,
      );
      if (request.method === "POST" && draftUploadMatch) {
        return await uploadSubmissionDraftImage(request, env, draftUploadMatch[1]);
      }
      const draftCompleteMatch = url.pathname.match(
        /^\/api\/submission-drafts\/([A-Za-z0-9_-]+)\/complete$/,
      );
      if (request.method === "POST" && draftCompleteMatch) {
        return await completeSubmissionDraftRequest(request, env, draftCompleteMatch[1]);
      }
      const draftMatch = url.pathname.match(/^\/api\/submission-drafts\/([A-Za-z0-9_-]+)$/);
      if (request.method === "GET" && draftMatch) {
        return await readSubmissionDraft(request, env, draftMatch[1]);
      }
      if (request.method === "DELETE" && draftMatch) {
        return await abandonSubmissionDraftRequest(request, env, draftMatch[1]);
      }
      if (request.method === "GET" && url.pathname === "/api/admin/cleanup/monthly-preview") {
        return await previewCleanupMonth(request, env);
      }
      if (request.method === "DELETE" && url.pathname === "/api/admin/cleanup/monthly") {
        return await deleteCleanupMonth(request, env);
      }
      if (url.pathname === "/api/admin/classes") {
        if (request.method === "GET") return await classesOverview(request, env);
        if (request.method === "POST") return await addClass(request, env);
      }
      const classMatch = url.pathname.match(/^\/api\/admin\/classes\/(\d+)$/);
      if (request.method === "PATCH" && classMatch) {
        return await editClass(request, env, classMatch[1]);
      }
      if (request.method === "DELETE" && classMatch) {
        return await removeClass(request, env, classMatch[1]);
      }
      if (url.pathname === "/api/admin/students") {
        if (request.method === "GET") {
          await requireAdmin(request, env);
          return json({ students: await searchStudents(env.DB, parseStudentSearch(url)) });
        }
        if (request.method === "POST") return await addStudents(request, env);
        if (request.method === "DELETE") return await removeAllStudents(request, env);
      }
      const studentDeleteMatch = url.pathname.match(/^\/api\/admin\/students\/(\d+)$/);
      if (request.method === "DELETE" && studentDeleteMatch) {
        return await removeStudent(request, env, studentDeleteMatch[1]);
      }
      const studentPasswordResetMatch = url.pathname.match(
        /^\/api\/admin\/students\/(\d+)\/reset-password$/,
      );
      if (request.method === "POST" && studentPasswordResetMatch) {
        return await resetPassword(request, env, studentPasswordResetMatch[1]);
      }
      const studentClassMatch = url.pathname.match(/^\/api\/admin\/students\/(\d+)\/class$/);
      if (request.method === "PATCH" && studentClassMatch) {
        return await moveStudent(request, env, studentClassMatch[1]);
      }
      if (request.method === "POST" && url.pathname === "/api/admin/student-imports/preview") {
        return await previewStudentImport(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/admin/student-imports/commit") {
        return await commitStudentImport(request, env);
      }
      const importErrorsMatch = url.pathname.match(
        /^\/api\/admin\/student-imports\/([A-Za-z0-9_-]+)\/errors\.csv$/,
      );
      if (request.method === "GET" && importErrorsMatch) {
        return await downloadStudentImportErrors(request, env, importErrorsMatch[1]);
      }
      if (request.method === "GET" && url.pathname === "/api/assignments") {
        const session = requireSession(await getSession(request, env));
        let assignments;
        if (session.role === "admin") {
          const scopes = url.searchParams.getAll("scope");
          if (scopes.length > 1 || (scopes[0] !== undefined && scopes[0] !== "current" && scopes[0] !== "archived")) {
            throw new ApiError(400, "作业范围无效");
          }
          const scope: AssignmentScope = scopes[0] === "archived" ? "archived" : "current";
          assignments = await listAdminAssignments(env.DB, scope);
        } else {
          assignments = await listStudentAssignments(env.DB, session.studentId!);
        }
        return json({ assignments: assignments.map(publicAssignment) });
      }
      if (request.method === "POST" && url.pathname === "/api/admin/assignments") {
        return await addAssignment(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/admin/attachment-uploads") {
        return await uploadAttachment(request, env);
      }
      const attachmentUploadMatch = url.pathname.match(
        /^\/api\/admin\/attachment-uploads\/([A-Za-z0-9_-]+)$/,
      );
      if (request.method === "DELETE" && attachmentUploadMatch) {
        return await discardAttachment(request, env, attachmentUploadMatch[1]);
      }
      // 品牌落地页:读公开(登录页未登录),写仅管理员。
      if (request.method === "GET" && url.pathname === "/api/brand-landing") {
        return await readBrandLanding(request, env);
      }
      if (request.method === "GET" && url.pathname === "/api/brand-landing/image") {
        return await readBrandLandingImage(request, env);
      }
      if (request.method === "PUT" && url.pathname === "/api/admin/brand-landing") {
        return await updateBrandLanding(request, env);
      }
      if (request.method === "POST" && url.pathname === "/api/admin/brand-landing/image") {
        return await uploadBrandImage(request, env);
      }
      if (request.method === "DELETE" && url.pathname === "/api/admin/brand-landing/image") {
        return await removeBrandImage(request, env);
      }
      const attachmentLinksMatch = url.pathname.match(
        /^\/api\/assignments\/(\d+)\/attachment-links$/,
      );
      if (request.method === "GET" && attachmentLinksMatch) {
        return await readAttachmentLinks(request, env, attachmentLinksMatch[1]);
      }
      const attachmentMatch = url.pathname.match(/^\/api\/attachments\/(\d+)$/);
      if (request.method === "GET" && attachmentMatch) {
        return await readAttachment(request, env, attachmentMatch[1]);
      }
      const assignmentStatusMatch = url.pathname.match(
        /^\/api\/admin\/assignments\/(\d+)\/status$/,
      );
      if (request.method === "GET" && assignmentStatusMatch) {
        await requireAdmin(request, env);
        const status = await assignmentStatus(env.DB, parseAssignmentId(assignmentStatusMatch[1]));
        if (!status) throw new ApiError(404, "作业不存在");
        return json({
          ...status,
          assignment: publicAssignment(status.assignment),
          students: status.students.map((student) => ({
            ...student,
            ...(student.submission === undefined
              ? {}
              : { submission: publicSubmission(student.submission) }),
          })),
        });
      }
      const assignmentTargetsMatch = url.pathname.match(
        /^\/api\/admin\/assignments\/(\d+)\/targets$/,
      );
      if (request.method === "POST" && assignmentTargetsMatch) {
        return await appendAssignmentTargets(request, env, assignmentTargetsMatch[1]);
      }
      const assignmentStateMatch = url.pathname.match(/^\/api\/admin\/assignments\/(\d+)\/state$/);
      if (request.method === "PATCH" && assignmentStateMatch) {
        return await changeAssignmentState(request, env, assignmentStateMatch[1]);
      }
      const assignmentEditMatch = url.pathname.match(/^\/api\/admin\/assignments\/(\d+)$/);
      if (request.method === "PATCH" && assignmentEditMatch) {
        return await editAssignment(request, env, assignmentEditMatch[1]);
      }
      if (request.method === "DELETE" && assignmentEditMatch) {
        return await removeArchivedAssignment(request, env, assignmentEditMatch[1]);
      }
      const submissionFeedbackMatch = url.pathname.match(
        /^\/api\/admin\/submissions\/(\d+)\/feedback$/,
      );
      if (request.method === "PUT" && submissionFeedbackMatch) {
        return await saveFeedback(request, env, submissionFeedbackMatch[1]);
      }
      const submissionUploadMatch = url.pathname.match(
        /^\/api\/assignments\/(\d+)\/submission$/,
      );
      if (request.method === "POST" && submissionUploadMatch) {
        return await submitImage(request, env, submissionUploadMatch[1]);
      }
      const submissionImageLinksMatch = url.pathname.match(
        /^\/api\/submissions\/(\d+)\/image-links$/,
      );
      if (request.method === "GET" && submissionImageLinksMatch) {
        return await readSubmissionImageLinks(request, env, submissionImageLinksMatch[1]);
      }
      const submissionImageMatch = url.pathname.match(/^\/api\/submissions\/(\d+)\/image$/);
      if (request.method === "GET" && submissionImageMatch) {
        return await readSubmissionImage(request, env, submissionImageMatch[1]);
      }
      const submissionImageMetadataMatch = url.pathname.match(/^\/api\/submission-images\/(\d+)$/);
      if (request.method === "GET" && submissionImageMetadataMatch) {
        return await readSubmissionImageByMetadataId(request, env, submissionImageMetadataMatch[1]);
      }
      const submissionThumbnailMatch = url.pathname.match(
        /^\/api\/submission-images\/(\d+)\/thumbnail$/,
      );
      if (request.method === "GET" && submissionThumbnailMatch) {
        return await readSubmissionThumbnailByMetadataId(request, env, submissionThumbnailMatch[1]);
      }
      // 静态资源由 CloudBase hosting 直接服务,函数只处理 /api。
      throw new ApiError(404, "接口不存在");
    } catch (error) {
      return errorResponse(error);
    }
}
