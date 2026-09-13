import type { CloudBaseDatabase } from "./platform";
import type { RosterPreview } from "./roster-import";
import type { QuestionInput } from "./classroom-domain";
import type { ReminderRead, ReminderSource } from "./reminders";

export interface StudentView {
  id: number;
  loginName: string;
  displayName: string;
  createdAt: number;
  classId: number | null;
  className: string | null;
}

export interface ClassView {
  id: number;
  name: string;
  createdAt: number;
  updatedAt: number;
  studentCount: number;
}

export interface ActiveStudent {
  id: number;
  displayName: string;
}

export interface StudentCredentials extends ActiveStudent {
  passwordHash: string | null;
  securityQuestion: number | null;
  securityAnswerHash: string | null;
}

export async function studentCredentialsByLogin(
  db: CloudBaseDatabase,
  loginName: string,
): Promise<StudentCredentials | null> {
  return db.call<StudentCredentials | null>("student_credentials_by_login", { loginName });
}

export async function studentCredentialsById(
  db: CloudBaseDatabase,
  studentId: number,
): Promise<StudentCredentials | null> {
  return db.call<StudentCredentials | null>("student_credentials_by_id", { studentId });
}

export async function changeStudentPassword(
  db: CloudBaseDatabase,
  studentId: number,
  expectedHash: string | null,
  nextHash: string,
  currentTokenHash: string,
  security?: { questionId: number; answerHash: string } | null,
): Promise<boolean> {
  return db.call<boolean>("change_student_password", {
    studentId,
    expectedHash,
    nextHash,
    currentTokenHash,
    securityQuestionId: security?.questionId ?? null,
    securityAnswerHash: security?.answerHash ?? null,
  });
}

export async function resetStudentPassword(
  db: CloudBaseDatabase,
  studentId: number,
): Promise<boolean> {
  return db.call<boolean>("reset_student_password", { studentId });
}

export async function adminPasswordHash(
  db: CloudBaseDatabase,
): Promise<string | null> {
  const result = await db.call<{ passwordHash: string } | null>("admin_password_hash", {});
  return result?.passwordHash ?? null;
}

export async function changeAdminPassword(
  db: CloudBaseDatabase,
  expectedHash: string | null,
  nextHash: string,
  currentTokenHash: string,
  updatedAt: number,
): Promise<boolean> {
  return db.call<boolean>("change_admin_password", {
    expectedHash,
    nextHash,
    currentTokenHash,
    updatedAt,
  });
}

export interface StudentSecurityQuestion {
  studentId: number;
  securityQuestion: number;
  securityAnswerHash: string;
}

export async function studentSecurityQuestionByLogin(
  db: CloudBaseDatabase,
  loginName: string,
): Promise<StudentSecurityQuestion | null> {
  return db.call<StudentSecurityQuestion | null>(
    "student_security_question_by_login",
    { loginName },
  );
}

export async function resetStudentPasswordByAnswer(
  db: CloudBaseDatabase,
  studentId: number,
  expectedAnswerHash: string,
): Promise<boolean> {
  return db.call<boolean>("reset_student_password_by_answer", {
    studentId,
    expectedAnswerHash,
  });
}

export interface SessionRecord {
  tokenHash: string;
  role: "admin" | "student";
  name: string;
  studentId: number | null;
  expiresAt: number;
}

export async function findActiveStudent(
  db: CloudBaseDatabase,
  loginName: string,
): Promise<ActiveStudent | null> {
  return db.call<ActiveStudent | null>("find_active_student", { loginName });
}

export async function insertStudents(
  db: CloudBaseDatabase,
  students: Array<{ loginName: string; displayName: string }>,
  createdAt: number,
): Promise<void> {
  if (students.length === 0) return;
  await db.call("insert_students", { students, createdAt });
  return;
}

export async function listClasses(db: CloudBaseDatabase): Promise<ClassView[]> {
  return db.call<ClassView[]>("list_classes");
}

export async function createClass(
  db: CloudBaseDatabase,
  name: string,
  now = Date.now(),
): Promise<ClassView> {
  return db.call<ClassView>("create_class", { name, now });
}

export async function renameClass(
  db: CloudBaseDatabase,
  classId: number,
  name: string,
  now = Date.now(),
): Promise<ClassView | null> {
  return db.call<ClassView | null>("rename_class", { classId, name, now });
}

export async function deleteClass(db: CloudBaseDatabase, classId: number): Promise<boolean> {
  return db.call<boolean>("delete_class", { classId });
}

export async function moveStudentToClass(
  db: CloudBaseDatabase,
  studentId: number,
  classId: number | null,
): Promise<boolean> {
  return db.call<boolean>("move_student_to_class", { studentId, classId });
}

export async function searchStudents(
  db: CloudBaseDatabase,
  options: { classId?: number | null; query?: string; limit: number },
): Promise<StudentView[]> {
  return db.call<StudentView[]>("search_students", options);
}

export async function resolveAssignmentTargets(
  db: CloudBaseDatabase,
  input: { classIds: number[]; includeStudentIds: number[]; excludeStudentIds: number[] },
): Promise<number[]> {
  return db.call<number[]>("resolve_assignment_targets", input);
}

export interface StudentImportPreviewRecord {
  classId: number;
  fileSha256: string;
  preview: RosterPreview;
  createdAt: number;
  expiresAt: number;
}

export async function saveStudentImportPreview(
  db: CloudBaseDatabase,
  input: StudentImportPreviewRecord & { tokenHash: string; ownerSessionHash: string },
): Promise<void> {
  await db.call("save_student_import_preview", { ...input });
  return;
}

export async function studentImportPreview(
  db: CloudBaseDatabase,
  tokenHash: string,
  ownerSessionHash: string,
  now = Date.now(),
): Promise<StudentImportPreviewRecord | null> {
  return db.call<StudentImportPreviewRecord | null>("student_import_preview", {
    tokenHash,
    ownerSessionHash,
    now,
  });
}

export async function consumeStudentImportPreview(
  db: CloudBaseDatabase,
  tokenHash: string,
  ownerSessionHash: string,
  now = Date.now(),
): Promise<{ added: number; skipped: number } | null> {
  return db.call<{ added: number; skipped: number } | null>("consume_student_import_preview", {
    tokenHash,
    ownerSessionHash,
    now,
  });
}

export async function deleteExpiredStudentImportPreviews(
  db: CloudBaseDatabase,
  now = Date.now(),
  limit = 50,
): Promise<number> {
  return db.call<number>("delete_expired_student_import_previews", { now, limit });
}

export async function listReminderInputs(
  db: CloudBaseDatabase,
  studentId: number,
): Promise<ReminderSource[]> {
  return db.call<ReminderSource[]>("list_reminder_inputs", { studentId });
}

export async function listReminderReads(
  db: CloudBaseDatabase,
  studentId: number,
): Promise<ReminderRead[]> {
  return db.call<ReminderRead[]>("list_reminder_reads", { studentId });
}

export async function markReminderRead(
  db: CloudBaseDatabase,
  input: ReminderRead & { studentId: number; readAt: number },
): Promise<void> {
  await db.call("mark_reminder_read", { ...input });
  return;
}

export async function createSessionRecord(
  db: CloudBaseDatabase,
  session: SessionRecord,
  createdAt: number,
): Promise<void> {
  await db.call("create_session", { ...session, createdAt });
  return;
}

export async function getSessionRecord(
  db: CloudBaseDatabase,
  tokenHash: string,
): Promise<SessionRecord | null> {
  return db.call<SessionRecord | null>("get_session", { tokenHash });
}

export async function deleteSessionRecord(
  db: CloudBaseDatabase,
  tokenHash: string,
): Promise<void> {
  await db.call("delete_session", { tokenHash });
  return;
}

export async function listStudents(db: CloudBaseDatabase): Promise<StudentView[]> {
  return searchStudents(db, { limit: 500 });
}

export async function deleteStudent(db: CloudBaseDatabase, studentId: number): Promise<boolean> {
  return db.call<boolean>("delete_student", { studentId, now: Date.now() });
}

export async function clearStudents(db: CloudBaseDatabase): Promise<void> {
  await db.call("clear_students", { now: Date.now() });
  return;
}

export async function queuedImageKeys(db: CloudBaseDatabase, limit = 50): Promise<string[]> {
  return db.call<string[]>("queued_image_keys", { limit });
}

export async function discardReferencedQueuedImageKeys(
  db: CloudBaseDatabase,
  keys: string[],
): Promise<string[]> {
  if (keys.length === 0) return [];
  return db.call<string[]>("discard_referenced_queued_image_keys", { keys });
}

export async function queueImageDeletionKeys(db: CloudBaseDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.call("queue_image_deletion_keys", { keys, queuedAt: Date.now() });
  return;
}

export async function markImageDeletesSucceeded(db: CloudBaseDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.call("mark_image_deletes_succeeded", { keys });
  return;
}

export async function markImageDeletesFailed(db: CloudBaseDatabase, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  await db.call("mark_image_deletes_failed", { keys });
  return;
}

export type AssignmentStatus = "published" | "withdrawn" | "archived";
export type AssignmentScope = "current" | "archived";
export type AssignmentStateAction = "withdraw" | "publish" | "archive" | "unarchive";

export interface AssignmentQuestionView extends QuestionInput {
  id: number;
  position: number;
}

export interface AssignmentQuestionUpdate {
  id: number;
  prompt: string;
}

export interface AssignmentAttachmentView {
  id: number;
  fileName: string;
  contentType: string;
  fileSize: number;
}

export interface AssignmentView {
  id: number;
  content: string;
  dueAt: number;
  createdAt: number;
  updatedAt: number;
  status: AssignmentStatus;
  archivedFromStatus: Exclude<AssignmentStatus, "archived"> | null;
  statusChangedAt: number;
  questions: AssignmentQuestionView[];
  attachments: AssignmentAttachmentView[];
  total?: number;
  submitted?: number;
  missing?: number;
  submission?: {
    id: number;
    submittedAt: number;
    isLate: boolean;
    version: number;
    images: SubmissionImageView[];
    answers: SubmissionAnswerView[];
    feedback: SubmissionFeedbackView | null;
  } | null;
}

export const MAX_ATTACHMENTS_PER_ASSIGNMENT = 9;
export const MAX_ATTACHMENT_TOTAL_BYTES = 40 * 1024 * 1024;
export const ATTACHMENT_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

interface AssignmentAttachmentRow {
  id: number;
  assignment_id: number | null;
  upload_key: string;
  object_key: string;
  file_name: string;
  content_type: string;
  file_size: number;
  position: number;
}

export interface AttachmentUploadView {
  uploadKey: string;
  objectKey: string;
  fileName: string;
  contentType: string;
  fileSize: number;
  claimed: boolean;
}

function attachmentUploadView(row: AssignmentAttachmentRow): AttachmentUploadView {
  return {
    uploadKey: row.upload_key,
    objectKey: row.object_key,
    fileName: row.file_name,
    contentType: row.content_type,
    fileSize: row.file_size,
    claimed: row.assignment_id !== null,
  };
}

export interface AttachmentDownloadView {
  attachmentId: number;
  assignmentId: number;
  objectKey: string;
  fileName: string;
  contentType: string;
  fileSize: number;
}

// 暂存附件：上传字节前先登记元数据（uploadKey 幂等，重试返回原对象键），
// 发布后由 createAssignmentRecord 认领；24h 未认领的行由定时任务清扫。
export async function stageAttachmentUpload(
  db: CloudBaseDatabase,
  input: {
    uploadKey: string;
    objectKey: string;
    fileName: string;
    contentType: string;
    fileSize: number;
    now: number;
    expiresAt: number;
  },
): Promise<AttachmentUploadView | "CLAIMED"> {
  const result = await db.call<AssignmentAttachmentRow | "CLAIMED">("stage_attachment", input);
  return result === "CLAIMED" ? "CLAIMED" : attachmentUploadView(result);
}

export async function discardAttachmentUpload(
  db: CloudBaseDatabase,
  uploadKey: string,
): Promise<string | null> {
  return db.call<string | null>("discard_attachment", { uploadKey });
}

export async function sweepExpiredAttachments(
  db: CloudBaseDatabase,
  now: number,
): Promise<string[]> {
  return db.call<string[]>("sweep_expired_attachments", { now });
}

// ---- 登录页品牌落地页(小程序端):单行配置,控制品牌名点击与图文落地页 ----

export interface BrandLandingView {
  enabled: boolean;
  text: string;
  imageKey: string | null;
  updatedAt: number;
}

const BRAND_LANDING_DEFAULT: BrandLandingView = { enabled: false, text: "", imageKey: null, updatedAt: 0 };

// db.call 经 JSONB 返回 camelCase 键,在此统一收口为视图模型。
function brandLandingFromRpc(row: { enabled?: boolean; text?: string; imageKey?: string | null; updatedAt?: number } | null): BrandLandingView {
  if (!row) return { ...BRAND_LANDING_DEFAULT };
  return {
    enabled: row.enabled === true,
    text: row.text ?? "",
    imageKey: row.imageKey ?? null,
    updatedAt: Number(row.updatedAt ?? 0),
  };
}

export async function getBrandLanding(db: CloudBaseDatabase): Promise<BrandLandingView> {
  return brandLandingFromRpc(await db.call<{ enabled?: boolean; text?: string; imageKey?: string | null; updatedAt?: number } | null>("get_brand_landing", {}));
}

export async function setBrandLanding(
  db: CloudBaseDatabase,
  input: { enabled: boolean; text: string; now: number },
): Promise<BrandLandingView> {
  return brandLandingFromRpc(await db.call<{ enabled?: boolean; text?: string; imageKey?: string | null; updatedAt?: number } | null>("set_brand_landing", input));
}

// 换图:写入新对象键并返回旧键(供调用方删除旧对象,避免孤儿)。
export async function setBrandImage(
  db: CloudBaseDatabase,
  input: { imageKey: string; now: number },
): Promise<string | null> {
  return db.call<string | null>("set_brand_image", input);
}

export async function clearBrandImage(
  db: CloudBaseDatabase,
  now: number,
): Promise<string | null> {
  return db.call<string | null>("clear_brand_image", { now });
}

// 附件下载/链接授权：管理员始终允许；学生必须是该作业 targets 成员。
// 未认领的暂存附件仅管理员可读（教师自查刚传的文件）。
export async function loadAttachmentForSession(
  db: CloudBaseDatabase,
  attachmentId: number,
  session: { role: string; studentId: number | null },
): Promise<AttachmentDownloadView | "NOT_FOUND" | "FORBIDDEN"> {
  return db.call<AttachmentDownloadView | "NOT_FOUND" | "FORBIDDEN">("attachment_for_session", {
    attachmentId,
    studentId: session.studentId,
    isAdmin: session.role === "admin",
  });
}

// 链接端点专用：带对象键（服务端内部使用，不下发给客户端）。
export async function listAssignmentAttachmentsForSession(
  db: CloudBaseDatabase,
  assignmentId: number,
  session: { role: string; studentId: number | null },
): Promise<AttachmentDownloadView[] | "FORBIDDEN"> {
  return db.call<AttachmentDownloadView[] | "FORBIDDEN">("assignment_attachment_list", {
    assignmentId,
    studentId: session.studentId,
    isAdmin: session.role === "admin",
  });
}

export async function createAssignmentRecord(
  db: CloudBaseDatabase,
  content: string,
  dueAt: number,
  studentIds: number[],
  questions: QuestionInput[] = [],
  attachmentUploadKeys: string[] = [],
): Promise<AssignmentView> {
  return db.call<AssignmentView>("create_assignment", {
    content,
    dueAt,
    studentIds,
    questions,
    attachmentUploadKeys,
    now: Date.now(),
  });
}

export async function listAdminAssignments(
  db: CloudBaseDatabase,
  scope: AssignmentScope = "current",
): Promise<AssignmentView[]> {
  return db.call<AssignmentView[]>("list_admin_assignments", { scope });
}

export async function listStudentAssignments(
  db: CloudBaseDatabase,
  studentId: number,
): Promise<AssignmentView[]> {
  return db.call<AssignmentView[]>("list_student_assignments", { studentId });
}

export async function assignmentStatus(db: CloudBaseDatabase, assignmentId: number) {
  return db.call<{
    assignment: AssignmentView;
    summary: { total: number; submitted: number; missing: number };
    students: Array<{
      id: number;
      name: string;
      status: string;
      submission?: NonNullable<AssignmentView["submission"]>;
    }>;
  } | null>("assignment_status", { assignmentId });
}

export type AssignmentTargetAppendResult = "NOT_FOUND" | "INVALID_STATE" | "INVALID_TARGETS" | {
  added: number;
};

export async function addAssignmentTargets(
  db: CloudBaseDatabase,
  assignmentId: number,
  studentIds: number[],
): Promise<AssignmentTargetAppendResult> {
  return db.call<AssignmentTargetAppendResult>("add_assignment_targets", {
    assignmentId,
    studentIds,
    now: Date.now(),
  });
}

export type AssignmentUpdateResult = "NOT_FOUND" | "INVALID_STATE" | AssignmentView;

export async function updateAssignmentRecord(
  db: CloudBaseDatabase,
  assignmentId: number,
  values: {
    content?: string;
    dueAt?: number;
    questions?: AssignmentQuestionUpdate[];
    keepAttachmentIds?: number[];
    attachmentUploadKeys?: string[];
  },
): Promise<AssignmentUpdateResult> {
  return db.call<AssignmentUpdateResult>("update_assignment", {
    assignmentId,
    ...values,
    updatedAt: Date.now(),
  });
}

export async function transitionAssignment(
  db: CloudBaseDatabase,
  assignmentId: number,
  action: AssignmentStateAction,
): Promise<"NOT_FOUND" | "INVALID_STATE" | AssignmentView> {
  return db.call<"NOT_FOUND" | "INVALID_STATE" | AssignmentView>("transition_assignment", {
    assignmentId,
    action,
    now: Date.now(),
  });
}

export type DeleteArchivedAssignmentResult = "NOT_FOUND" | "INVALID_STATE" | "DELETED";

export async function deleteArchivedAssignment(
  db: CloudBaseDatabase,
  assignmentId: number,
): Promise<DeleteArchivedAssignmentResult> {
  return db.call<DeleteArchivedAssignmentResult>("delete_archived_assignment", {
    assignmentId,
    now: Date.now(),
  });
}

export interface MonthBounds {
  month: string;
  start: number;
  end: number;
}

export interface MonthlyCleanupPreview {
  month: string;
  assignments: number;
  targets: number;
  submissions: number;
  originals: number;
  thumbnails: number;
  attachments: number;
  bytes: number;
}


export async function previewMonthlyCleanup(
  db: CloudBaseDatabase,
  bounds: MonthBounds,
): Promise<MonthlyCleanupPreview> {
  return db.call<MonthlyCleanupPreview>("preview_monthly_cleanup", { ...bounds });
}

export async function deleteMonthlyAssignments(
  db: CloudBaseDatabase,
  bounds: MonthBounds,
  expected: MonthlyCleanupPreview,
  now = Date.now(),
): Promise<MonthlyCleanupPreview | "PREVIEW_CHANGED"> {
  return db.call<MonthlyCleanupPreview | "PREVIEW_CHANGED">("delete_monthly_assignments", {
    ...bounds,
    expected,
    now,
  });
}

export interface SubmissionView {
  id: number;
  assignmentId: number;
  studentId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
  version: number;
  submittedAt: number;
  isLate: boolean;
  images: SubmissionImageView[];
  answers: SubmissionAnswerView[];
  feedback: SubmissionFeedbackView | null;
}

export interface SubmissionAnswerView {
  questionId: number;
  answer: string;
  updatedAt: number;
}

export interface SubmissionQuestionFeedbackView {
  questionId: number;
  comment: string;
  reviewedVersion: number;
  updatedAt: number;
}

export interface SubmissionFeedbackView {
  overallComment: string;
  imageComment: string;
  questionComments: SubmissionQuestionFeedbackView[];
  reviewedVersion: number;
  updatedAt: number;
  isStale: boolean;
}

export interface SubmissionImageView {
  id: number;
  submissionId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
  thumbnailObjectKey: string | null;
  thumbnailSize: number | null;
  position: number;
  createdAt: number;
}

export async function targetAssignment(
  db: CloudBaseDatabase,
  assignmentId: number,
  studentId: number,
): Promise<{
  dueAt: number;
  status: AssignmentStatus;
  questions: AssignmentQuestionView[];
} | null> {
  return db.call<{
    dueAt: number;
    status: AssignmentStatus;
    questions: AssignmentQuestionView[];
  } | null>("target_assignment", {
    assignmentId,
    studentId,
  });
}

export async function existingSubmission(
  db: CloudBaseDatabase,
  assignmentId: number,
  studentId: number,
): Promise<SubmissionView | null> {
  return db.call<SubmissionView | null>("existing_submission", { assignmentId, studentId });
}

export class SubmissionNotEligibleError extends Error {
  constructor() {
    super("SUBMISSION_NOT_ELIGIBLE");
  }
}

export class SubmissionVersionConflictError extends Error {
  constructor() {
    super("SUBMISSION_VERSION_CONFLICT");
  }
}

export class SubmissionFeedbackTargetError extends Error {
  constructor(message: "SUBMISSION_NOT_FOUND" | "INVALID_FEEDBACK_QUESTIONS") {
    super(message);
  }
}

export async function saveSubmissionFeedback(
  db: CloudBaseDatabase,
  values: {
    submissionId: number;
    expectedVersion: number;
    overallComment: string;
    imageComment: string;
    questionComments: Array<{ questionId: number; comment: string }>;
    updatedAt: number;
  },
): Promise<SubmissionFeedbackView | null> {
  const result = await db.call<
    SubmissionFeedbackView | null | "SUBMISSION_NOT_FOUND" | "SUBMISSION_VERSION_CONFLICT"
    | "INVALID_FEEDBACK_QUESTIONS"
  >("save_submission_feedback", { ...values });
  if (result === "SUBMISSION_VERSION_CONFLICT") throw new SubmissionVersionConflictError();
  if (result === "SUBMISSION_NOT_FOUND" || result === "INVALID_FEEDBACK_QUESTIONS") {
    throw new SubmissionFeedbackTargetError(result);
  }
  return result;
}

export async function saveSubmissionWithImages(
  db: CloudBaseDatabase,
  values: {
    assignmentId: number;
    studentId: number;
    images: Array<{
      objectKey: string;
      contentType: string;
      fileSize: number;
      thumbnailObjectKey?: string;
      thumbnailSize?: number;
    }>;
    answers?: Array<{ questionId: number; answer: string }>;
    submittedAt: number;
  },
): Promise<SubmissionView & { obsoleteObjectKeys: string[] }> {
  const result = await db.call<
    (SubmissionView & { obsoleteObjectKeys: string[] }) | "SUBMISSION_NOT_ELIGIBLE"
  >("save_submission_with_images", values);
  if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
  return result;
}

export interface SubmissionDraftImageView {
  id: number;
  position: number;
  uploadKey: string;
  objectKey: string;
  contentType: string;
  fileSize: number;
  thumbnailObjectKey: string;
  thumbnailSize: number;
  createdAt: number;
}

export interface SubmissionDraftView {
  id: string;
  studentId: number;
  assignmentId: number;
  status: "active" | "completed" | "abandoned";
  completionKey: string | null;
  completedSubmissionId: number | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  images: SubmissionDraftImageView[];
}

export class SubmissionDraftError extends Error {
  constructor(public readonly code:
    | "DRAFT_NOT_FOUND"
    | "DRAFT_EXPIRED"
    | "DRAFT_COMPLETION_CONFLICT"
    | "DRAFT_IMAGES_INVALID") {
    super(code);
  }
}

export async function submissionDraftById(
  db: CloudBaseDatabase,
  draftId: string,
  studentId: number,
): Promise<SubmissionDraftView | null> {
  return db.call<SubmissionDraftView | null>("submission_draft_by_id", { draftId, studentId });
}

export async function createOrResumeSubmissionDraft(
  db: CloudBaseDatabase,
  input: {
    id: string;
    studentId: number;
    assignmentId: number;
    createdAt: number;
    expiresAt: number;
  },
): Promise<SubmissionDraftView> {
  const result = await db.call<SubmissionDraftView | "SUBMISSION_NOT_ELIGIBLE">(
    "create_or_resume_submission_draft",
    input,
  );
  if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
  return result;
}

export async function addSubmissionDraftImage(
  db: CloudBaseDatabase,
  input: {
    draftId: string;
    studentId: number;
    uploadKey: string;
    position: number;
    objectKey: string;
    contentType: string;
    fileSize: number;
    thumbnailObjectKey: string;
    thumbnailSize: number;
    createdAt: number;
  },
): Promise<SubmissionDraftImageView> {
  const result = await db.call<SubmissionDraftImageView | "DRAFT_NOT_FOUND">(
    "add_submission_draft_image",
    input,
  );
  if (result === "DRAFT_NOT_FOUND") throw new SubmissionDraftError("DRAFT_NOT_FOUND");
  return result;
}

export async function removeSubmissionDraftImage(
  db: CloudBaseDatabase,
  input: { draftId: string; studentId: number; imageId: number; removedAt: number },
): Promise<string[]> {
  return db.call<string[]>("remove_submission_draft_image", input);
}

export async function abandonSubmissionDraft(
  db: CloudBaseDatabase,
  input: { draftId: string; studentId: number; abandonedAt: number },
): Promise<string[]> {
  return db.call<string[]>("abandon_submission_draft", input);
}

export async function completeSubmissionDraft(
  db: CloudBaseDatabase,
  input: {
    draftId: string;
    studentId: number;
    completionKey: string;
    answers: Array<{ questionId: number; answer: string }>;
    submittedAt: number;
  },
): Promise<SubmissionView & { obsoleteObjectKeys: string[] }> {
  const result = await db.call<
    (SubmissionView & { obsoleteObjectKeys: string[] })
    | "SUBMISSION_NOT_ELIGIBLE"
    | "DRAFT_NOT_FOUND"
    | "DRAFT_EXPIRED"
    | "DRAFT_COMPLETION_CONFLICT"
    | "DRAFT_IMAGES_INVALID"
  >("complete_submission_draft", input);
  if (result === "SUBMISSION_NOT_ELIGIBLE") throw new SubmissionNotEligibleError();
  if (typeof result === "string") throw new SubmissionDraftError(result);
  return result;
}

export async function expireSubmissionDrafts(
  db: CloudBaseDatabase,
  now: number,
  limit: number,
): Promise<string[]> {
  return db.call<string[]>("expire_submission_drafts", { now, limit });
}

export async function submissionById(
  db: CloudBaseDatabase,
  submissionId: number,
): Promise<SubmissionView | null> {
  return db.call<SubmissionView | null>("submission_by_id", { submissionId });
}

export async function submissionImageById(
  db: CloudBaseDatabase,
  imageId: number,
): Promise<(SubmissionImageView & { studentId: number }) | null> {
  return db.call<(SubmissionImageView & { studentId: number }) | null>(
    "submission_image_by_id",
    { imageId },
  );
}
