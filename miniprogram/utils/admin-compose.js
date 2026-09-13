const { answerLength } = require("./forms");
const { resolveAssignmentTargets, validateQuestionDrafts } = require("./admin-assignments");
const { pickerToIso } = require("./admin-datetime");
const { formatBytes } = require("./admin-format");

const MAX_ATTACHMENTS = 9;
const MAX_ATTACHMENT_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENT_PDF_BYTES = 10 * 1024 * 1024;

function normalizeDraftQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).slice(0, 20).map((question) => ({
    prompt: String(question.prompt || ""),
    required: question.required !== false,
    maxChars: question.maxChars === undefined ? 200 : question.maxChars,
  }));
}

function normalizePublishedQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).slice(0, 20).map((question) => ({
    id: Number(question.id),
    prompt: String(question.prompt || ""),
    required: question.required !== false,
    maxChars: question.maxChars === undefined ? 200 : question.maxChars,
  }));
}

function normalizeDraftAttachments(attachments) {
  return (Array.isArray(attachments) ? attachments : [])
    .filter((item) => item && item.status === "done" && item.uploadKey)
    .slice(0, MAX_ATTACHMENTS)
    .map((item) => ({
      key: String(item.key || item.uploadKey),
      fingerprint: String(item.fingerprint || item.uploadKey),
      queuedAt: Number(item.queuedAt) || Date.now(),
      uploadKey: String(item.uploadKey),
      name: String(item.name || "附件"),
      sizeText: String(item.sizeText || ""),
      contentType: String(item.contentType || "application/octet-stream"),
      kind: item.kind === "pdf" ? "pdf" : "image",
      path: String(item.path || ""),
      status: "done",
      statusText: "已上传",
    }));
}

function normalizePublishedAttachments(attachments) {
  return (Array.isArray(attachments) ? attachments : []).slice(0, MAX_ATTACHMENTS).map((item) => {
    const contentType = String(item.contentType || "application/octet-stream");
    return {
      key: `existing_${item.id}`,
      attachmentId: Number(item.id),
      uploadKey: "",
      name: String(item.fileName || "附件"),
      sizeText: formatBytes(Number(item.fileSize) || 0),
      contentType,
      kind: contentType === "application/pdf" ? "pdf" : "image",
      path: "",
      status: "done",
      statusText: "已发布",
    };
  });
}

function hasDraftContent(draft) {
  return Boolean(
    String(draft.content || "").trim()
      || (draft.selectedClassIds || []).length
      || (draft.checkedStudentIds || []).length
      || normalizeDraftQuestions(draft.questions).some((question) => String(question.prompt || "").trim())
      || normalizeDraftAttachments(draft.attachments).length,
  );
}

function checkedStudentIds(students) {
  return (students || []).filter((student) => student.checked).map((student) => student.id);
}

function validatedComposeData(data) {
  const content = String(data.content || "").trim();
  if (answerLength(content) < 1 || answerLength(content) > 500) {
    throw new Error("作业内容需为 1–500 个字符");
  }
  if (!data.dueDate || !data.dueTime) {
    throw new Error("请选择完成时间");
  }
  const questions = (data.questions || []).map((question) => ({
    prompt: question.prompt,
    required: Boolean(question.required),
    maxChars: Number(question.maxChars),
  }));
  const validation = validateQuestionDrafts(questions);
  if (!validation.valid) throw new Error(validation.message);

  const selectedClassIds = data.selectedClassIds || [];
  const selectedStudentIds = checkedStudentIds(data.students);
  if (data.mode !== "edit" && !selectedClassIds.length && !selectedStudentIds.length) {
    throw new Error("请至少选择一个班级或一名学生");
  }
  if ((data.attachments || []).some((item) => item.status === "uploading")) {
    throw new Error("附件还在上传中，请稍候");
  }
  if ((data.attachments || []).some((item) => item.status === "error")) {
    throw new Error("有附件上传失败，请删除后重试");
  }

  return { content, questions, selectedStudentIds };
}

function buildEditAssignmentPayload(data) {
  const { content } = validatedComposeData(data);
  return {
    content,
    dueAt: pickerToIso(data.dueDate, data.dueTime),
    questions: (data.questions || []).map((question) => ({
      id: question.id,
      prompt: question.prompt,
    })),
    keepAttachmentIds: (data.attachments || [])
      .filter((item) => item.attachmentId)
      .map((item) => item.attachmentId),
    attachmentUploadKeys: (data.attachments || [])
      .filter((item) => item.uploadKey)
      .map((item) => item.uploadKey),
  };
}

function buildCreateAssignmentPayload(data) {
  const { content, questions, selectedStudentIds } = validatedComposeData(data);
  return {
    content,
    dueAt: pickerToIso(data.dueDate, data.dueTime),
    questions,
    attachmentUploadKeys: (data.attachments || [])
      .filter((item) => item.uploadKey)
      .map((item) => item.uploadKey),
    ...resolveAssignmentTargets(data.students, data.selectedClassIds, selectedStudentIds),
  };
}

module.exports = {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_IMAGE_BYTES,
  MAX_ATTACHMENT_PDF_BYTES,
  normalizeDraftQuestions,
  normalizePublishedQuestions,
  normalizeDraftAttachments,
  normalizePublishedAttachments,
  hasDraftContent,
  buildEditAssignmentPayload,
  buildCreateAssignmentPayload,
};
