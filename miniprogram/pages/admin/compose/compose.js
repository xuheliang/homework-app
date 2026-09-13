const { ensureAdminSession } = require("../../../utils/admin-guard");
const { answerLength } = require("../../../utils/forms");
const {
  resolveAssignmentTargets,
  resolvedStudentCount,
  validateQuestionDrafts,
} = require("../../../utils/admin-assignments");
const { beijingParts, pickerToIso, tomorrowEveningBeijing } = require("../../../utils/admin-datetime");
const { buildMultipart } = require("../../../utils/images");
const { formatBytes } = require("../../../utils/admin-format");

const JSON_HEADER = { "content-type": "application/json" };
const DRAFT_STORAGE_KEY = "homework_compose_draft_v1";
const MAX_ATTACHMENTS = 9;
const MAX_ATTACHMENT_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_ATTACHMENT_PDF_BYTES = 10 * 1024 * 1024;

const IMAGE_MIME_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
};

function readFile(wx, filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({ filePath, success: ({ data }) => resolve(data), fail: reject });
  });
}

function requestBinary(wx, options) {
  return new Promise((resolve, reject) => {
    wx.request({ ...options, success: resolve, fail: reject });
  });
}

function attachmentUploadKey() {
  return `attachment_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function readDraft() {
  try {
    return wx.getStorageSync(DRAFT_STORAGE_KEY) || null;
  } catch (_) {
    return null;
  }
}

function writeDraft(draft) {
  try {
    wx.setStorageSync(DRAFT_STORAGE_KEY, draft);
  } catch (_) {
    // 本地存储失败不阻断老师继续布置作业。
  }
}

function removeDraft() {
  try {
    wx.removeStorageSync(DRAFT_STORAGE_KEY);
  } catch (_) {
    // 忽略本地草稿清理失败。
  }
}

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

Page({
  data: {
    mode: "create",
    editingAssignmentId: 0,
    content: "",
    dueDate: "",
    dueTime: "",
    classes: [],
    selectedClassIds: [],
    groups: [],
    students: [],
    questions: [],
    attachments: [],
    targetCount: 0,
    submitting: false,
    loading: true,
    error: "",
  },

  onLoad(options = {}) {
    const assignmentId = Number(options.id);
    if (Number.isInteger(assignmentId) && assignmentId > 0) {
      this.setData({ mode: "edit", editingAssignmentId: assignmentId });
    }
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (!this.loaded) {
      this.loaded = true;
      this.load();
    }
  },

  async load() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      if (this.data.mode === "edit") {
        const result = await api.request({ path: "/api/assignments?scope=current" });
        const assignment = (result.assignments || []).find((item) => item.id === this.data.editingAssignmentId);
        if (!assignment) throw new Error("作业不存在或已不可编辑");
        if (assignment.status !== "published") throw new Error("仅已发布作业可以编辑");
        const due = beijingParts(assignment.dueAt);
        this.setData({
          content: String(assignment.content || ""),
          dueDate: due.date,
          dueTime: due.time,
          classes: [],
          selectedClassIds: [],
          groups: [],
          students: [],
          questions: normalizePublishedQuestions(assignment.questions),
          attachments: normalizePublishedAttachments(assignment.attachments),
          targetCount: Number(assignment.total || 0),
          loading: false,
        });
        return;
      }
      const draft = readDraft();
      const [classResult, studentResult] = await Promise.all([
        api.request({ path: "/api/admin/classes" }),
        api.request({ path: "/api/admin/students" }),
      ]);
      const classes = classResult.classes || [];
      const classIds = new Set(classes.map((item) => item.id));
      const selectedClassIds = Array.isArray(draft && draft.selectedClassIds)
        ? draft.selectedClassIds.map(Number).filter((id) => classIds.has(id))
        : [];
      const checkedStudentIds = new Set(
        Array.isArray(draft && draft.checkedStudentIds)
          ? draft.checkedStudentIds.map(Number)
          : [],
      );
      const students = (studentResult.students || []).map((student) => ({
        ...student,
        checked: checkedStudentIds.has(student.id),
      }));
      const evening = tomorrowEveningBeijing();
      this.setData({
        content: draft && typeof draft.content === "string" ? draft.content : "",
        classes: this.decorateClasses(classes, selectedClassIds),
        selectedClassIds,
        students,
        dueDate: draft && draft.dueDate ? String(draft.dueDate) : evening.date,
        dueTime: draft && draft.dueTime ? String(draft.dueTime) : evening.time,
        questions: normalizeDraftQuestions(draft && draft.questions),
        attachments: normalizeDraftAttachments(draft && draft.attachments),
        loading: false,
      });
      this.rebuildGroups();
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  decorateClasses(classes, selectedClassIds) {
    return classes.map((item) => ({ ...item, selected: selectedClassIds.includes(item.id) }));
  },

  rebuildGroups() {
    const { students, classes, selectedClassIds, content } = this.data;
    const byClass = new Map();
    const unassigned = [];
    for (const student of students) {
      const entry = { ...student };
      if (student.classId === null || student.classId === undefined) {
        unassigned.push(entry);
      } else {
        const list = byClass.get(student.classId) || [];
        list.push(entry);
        byClass.set(student.classId, list);
      }
    }
    const toGroup = (item) => {
      const list = byClass.get(item.id) || [];
      return { key: String(item.id), label: `${item.name} · ${list.length} 人`, students: list };
    };
    // 选中的班级排到最前，避免老师在长名单里往下翻找。
    const selected = classes.filter((item) => selectedClassIds.includes(item.id));
    const rest = classes.filter((item) => !selectedClassIds.includes(item.id));
    const groups = [
      ...selected.map(toGroup),
      ...(unassigned.length ? [{ key: "unassigned", label: `未分组 · ${unassigned.length} 人`, students: unassigned }] : []),
      ...rest.map(toGroup),
    ];
    this.setData({
      groups,
      selectedClassIds,
      // 内容输入不受分组重建影响，显式保留。
      content,
    });
    this.recount();
  },

  recount() {
    const { students, selectedClassIds } = this.data;
    const checkedIds = students.filter((student) => student.checked).map((student) => student.id);
    this.setData({
      targetCount: resolvedStudentCount(students, selectedClassIds, checkedIds),
    });
  },

  saveDraft() {
    if (this.data.mode === "edit") return;
    const { content, dueDate, dueTime, selectedClassIds, students, questions, attachments } = this.data;
    const draft = {
      savedAt: Date.now(),
      content,
      dueDate,
      dueTime,
      selectedClassIds,
      checkedStudentIds: students.filter((student) => student.checked).map((student) => student.id),
      questions: normalizeDraftQuestions(questions),
      attachments: normalizeDraftAttachments(attachments),
    };
    if (hasDraftContent(draft)) writeDraft(draft);
    else removeDraft();
  },

  onContentInput(event) {
    this.setData({ content: event.detail.value, error: "" });
    this.saveDraft();
  },

  onDueDate(event) {
    this.setData({ dueDate: event.detail.value });
    this.saveDraft();
  },

  onDueTime(event) {
    this.setData({ dueTime: event.detail.value });
    this.saveDraft();
  },

  toggleClass(event) {
    const classId = Number(event.currentTarget.dataset.id);
    const selected = this.data.selectedClassIds;
    const nowSelected = !selected.includes(classId);
    const selectedClassIds = nowSelected
      ? [...selected, classId]
      : selected.filter((item) => item !== classId);
    this.setData({
      selectedClassIds,
      // WXML 不支持在绑定里调用 indexOf，选中态必须预计算到数据上。
      classes: this.decorateClasses(this.data.classes, selectedClassIds),
      // 与网页端一致：点选班级自动勾选全班学生，取消班级则整班取消勾选；
      // 否则未勾选的班级成员会被解析为 exclude，导致按班布置发给零个学生。
      students: this.data.students.map((student) => (
        student.classId === classId ? { ...student, checked: nowSelected } : student
      )),
    });
    this.rebuildGroups();
    this.saveDraft();
  },

  toggleStudent(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    this.setData({
      students: this.data.students.map((student) => (
        student.id === studentId ? { ...student, checked: !student.checked } : student
      )),
    });
    this.rebuildGroups();
    this.saveDraft();
  },

  toggleAllStudents() {
    const allChecked = this.data.students.every((student) => student.checked);
    this.setData({
      students: this.data.students.map((student) => ({ ...student, checked: !allChecked })),
    });
    this.rebuildGroups();
    this.saveDraft();
  },

  addQuestion() {
    if (this.data.mode === "edit") return;
    if (this.data.questions.length >= 20) {
      this.setData({ error: "简答题不能超过 20 道" });
      return;
    }
    this.setData({
      questions: [...this.data.questions, { prompt: "", required: true, maxChars: 200 }],
      error: "",
    });
    this.saveDraft();
  },

  removeQuestion(event) {
    if (this.data.mode === "edit") return;
    const index = Number(event.currentTarget.dataset.index);
    this.setData({ questions: this.data.questions.filter((_, position) => position !== index) });
    this.saveDraft();
  },

  onQuestionInput(event) {
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, prompt: event.detail.value } : question
      )),
      error: "",
    });
    this.saveDraft();
  },

  onMaxCharsInput(event) {
    if (this.data.mode === "edit") return;
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, maxChars: event.detail.value } : question
      )),
      error: "",
    });
    this.saveDraft();
  },

  onRequiredChange(event) {
    if (this.data.mode === "edit") return;
    const index = Number(event.currentTarget.dataset.index);
    this.setData({
      questions: this.data.questions.map((question, position) => (
        position === index ? { ...question, required: event.detail.value } : question
      )),
    });
    this.saveDraft();
  },

  chooseAttachmentImage() {
    const remaining = MAX_ATTACHMENTS - this.data.attachments.length;
    if (remaining <= 0) {
      this.setData({ error: `附件最多 ${MAX_ATTACHMENTS} 个` });
      return;
    }
    wx.chooseMedia({
      count: Math.min(remaining, 9),
      mediaType: ["image"],
      sizeType: ["compressed"],
      success: (result) => {
        (result.tempFiles || []).slice(0, remaining).forEach((file, index) => {
          if (file.size > MAX_ATTACHMENT_IMAGE_BYTES) {
            this.setData({ error: "图片不能超过 8 MiB" });
            return;
          }
          const extension = (String(file.tempFilePath).split(".").pop() || "jpg").toLowerCase();
          const contentType = IMAGE_MIME_BY_EXTENSION[extension] || "image/jpeg";
          this.queueAttachment({
            name: `照片-${index + 1}.${extension === "jpeg" ? "jpg" : extension}`,
            path: file.tempFilePath,
            size: file.size,
            contentType,
            kind: "image",
          });
        });
      },
    });
  },

  chooseAttachmentPdf() {
    if (this.data.attachments.length >= MAX_ATTACHMENTS) {
      this.setData({ error: `附件最多 ${MAX_ATTACHMENTS} 个` });
      return;
    }
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ["pdf"],
      success: (result) => {
        const picked = result.tempFiles && result.tempFiles[0];
        if (!picked) return;
        const name = String(picked.name || "附件.pdf");
        if (!name.toLowerCase().endsWith(".pdf")) {
          this.setData({ error: "只支持 PDF 文件" });
          return;
        }
        if (picked.size > MAX_ATTACHMENT_PDF_BYTES) {
          this.setData({ error: "PDF 不能超过 10 MiB" });
          return;
        }
        this.queueAttachment({
          name,
          path: picked.path,
          size: picked.size,
          contentType: "application/pdf",
          kind: "pdf",
        });
      },
    });
  },

  // 选中即上传到暂存区，发布时随 attachmentUploadKeys 一起认领。
  queueAttachment(item) {
    // 防手抖/弱网重选：同一文件 3 秒内已在列表中就跳过，避免重复上传产生孤儿对象与多余函数调用。
    const fingerprint = `${item.name}::${item.size}`;
    const now = Date.now();
    const duplicate = this.data.attachments.some((entry) => (
      entry.fingerprint === fingerprint && now - entry.queuedAt < 3000
    ));
    if (duplicate) return;
    const entry = {
      key: `${now}_${Math.random().toString(36).slice(2, 8)}`,
      fingerprint,
      queuedAt: now,
      uploadKey: attachmentUploadKey(),
      name: item.name,
      sizeText: formatBytes(item.size),
      contentType: item.contentType,
      kind: item.kind,
      path: item.path,
      status: "uploading",
      statusText: "上传中…",
    };
    this.setData({ attachments: [...this.data.attachments, entry], error: "" });
    this.saveDraft();
    this.uploadAttachment(entry);
  },

  async uploadAttachment(entry) {
    const patch = (value) => {
      this.setData({
        attachments: this.data.attachments.map((item) => (
          item.key === entry.key ? { ...item, ...value } : item
        )),
      });
    };
    try {
      const { apiBaseUrl, session } = getApp().globalData;
      const data = await readFile(wx, entry.path);
      const multipart = buildMultipart({
        fields: { uploadKey: entry.uploadKey },
        files: [{ name: "file", filename: entry.name, contentType: entry.contentType, data }],
      });
      const response = await requestBinary(wx, {
        url: `${String(apiBaseUrl).replace(/\/+$/, "")}/api/admin/attachment-uploads`,
        method: "POST",
        data: multipart.body,
        header: { ...session.authorizationHeader(), "content-type": multipart.contentType },
      });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error((response.data && response.data.error) || "附件上传失败，请重试");
      }
      // 教师可能在上传途中删掉了这一行
      if (!this.data.attachments.some((item) => item.key === entry.key)) return;
      patch({ status: "done", statusText: "已上传" });
      this.saveDraft();
    } catch (error) {
      if (!this.data.attachments.some((item) => item.key === entry.key)) return;
      patch({ status: "error", statusText: error.message || "上传失败，可删除后重试" });
      this.saveDraft();
    }
  },

  async removeAttachment(event) {
    const key = String(event.currentTarget.dataset.key);
    const entry = this.data.attachments.find((item) => item.key === key);
    this.setData({ attachments: this.data.attachments.filter((item) => item.key !== key) });
    this.saveDraft();
    if (entry && entry.status === "done" && entry.uploadKey) {
      try {
        await getApp().globalData.api.request({
          path: `/api/admin/attachment-uploads/${entry.uploadKey}`,
          method: "DELETE",
        });
      } catch (_) {
        // 删除失败由 24h 暂存清扫兜底，不阻断教师操作。
      }
    }
  },

  async submit() {
    if (this.data.submitting) return;
    const content = this.data.content.trim();
    if (answerLength(content) < 1 || answerLength(content) > 500) {
      this.setData({ error: "作业内容需为 1–500 个字符" });
      return;
    }
    if (!this.data.dueDate || !this.data.dueTime) {
      this.setData({ error: "请选择完成时间" });
      return;
    }
    const questions = this.data.questions.map((question) => ({
      prompt: question.prompt,
      required: Boolean(question.required),
      maxChars: Number(question.maxChars),
    }));
    const validation = validateQuestionDrafts(questions);
    if (!validation.valid) {
      this.setData({ error: validation.message });
      return;
    }
    const { students, selectedClassIds } = this.data;
    const checkedIds = students.filter((student) => student.checked).map((student) => student.id);
    if (this.data.mode !== "edit" && !selectedClassIds.length && !checkedIds.length) {
      this.setData({ error: "请至少选择一个班级或一名学生" });
      return;
    }
    if (this.data.attachments.some((item) => item.status === "uploading")) {
      this.setData({ error: "附件还在上传中，请稍候" });
      return;
    }
    if (this.data.attachments.some((item) => item.status === "error")) {
      this.setData({ error: "有附件上传失败，请删除后重试" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ submitting: true, error: "" });
    try {
      if (this.data.mode === "edit") {
        await api.request({
          path: `/api/admin/assignments/${this.data.editingAssignmentId}`,
          method: "PATCH",
          data: {
            content,
            dueAt: pickerToIso(this.data.dueDate, this.data.dueTime),
            questions: this.data.questions.map((question) => ({
              id: question.id,
              prompt: question.prompt,
            })),
            keepAttachmentIds: this.data.attachments
              .filter((item) => item.attachmentId)
              .map((item) => item.attachmentId),
            attachmentUploadKeys: this.data.attachments
              .filter((item) => item.uploadKey)
              .map((item) => item.uploadKey),
          },
          header: JSON_HEADER,
        });
        wx.showToast({ icon: "success", title: "作业已更新" });
        setTimeout(() => wx.navigateBack(), 700);
        return;
      }
      await api.request({
        path: "/api/admin/assignments",
        method: "POST",
        data: {
          content,
          dueAt: pickerToIso(this.data.dueDate, this.data.dueTime),
          questions,
          attachmentUploadKeys: this.data.attachments.map((item) => item.uploadKey),
          ...resolveAssignmentTargets(students, selectedClassIds, checkedIds),
        },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "success", title: "作业已发布" });
      removeDraft();
      setTimeout(() => wx.navigateBack(), 700);
    } catch (error) {
      this.setData({ submitting: false, error: error.message });
    }
  },
});
