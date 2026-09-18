const { formatBeijingTime } = require("../../utils/assignments");
const { answerLength, validateAnswers } = require("../../utils/forms");
const { addImages, removeImage, uploadDraftImage, mapWithConcurrency, MAX_IMAGES } = require("../../utils/images");
const { formatBytes } = require("../../utils/admin-format");

function randomKey(prefix) {
  let value = "";
  while (value.length < 28) value += Math.random().toString(36).slice(2);
  return `${prefix}_${value.slice(0, 28)}`;
}

function chooseMedia(count) {
  return new Promise((resolve, reject) => {
    // 锁定压缩图：原图动辄 3–10MB，会显著推高云存储容量与 CDN 流量的资源点消耗。
    wx.chooseMedia({ count, mediaType: ["image"], sizeType: ["compressed"], sourceType: ["album", "camera"], success: resolve, fail: reject });
  });
}

Page({
  data: {
    assignmentId: 0,
    assignment: null,
    maxImages: MAX_IMAGES,
    answers: {},
    images: [],
    submittedImages: [],
    hasFeedback: false,
    feedbackStale: false,
    imageComment: "",
    overallComment: "",
    attachments: [],
    openingAttachment: false,
    draftId: "",
    completionKey: "",
    loading: true,
    submitting: false,
    error: "",
  },
  onLoad(options) {
    const { session } = getApp().globalData;
    if ((session.user() || {}).role === "admin") {
      // 管理员误入学生作业页时，直接带到对应作业的提交情况。
      const requested = Number(options.id);
      wx.reLaunch({
        url: Number.isInteger(requested) && requested > 0
          ? `/pages/admin/status/status?id=${requested}`
          : "/pages/admin/home/home",
      });
      return;
    }
    if (!session.token()) {
      wx.reLaunch({ url: "/pages/login/login" });
      return;
    }
    const assignmentId = Number(options.id);
    if (!Number.isInteger(assignmentId) || assignmentId <= 0) {
      this.setData({ loading: false, error: "作业编号无效" });
      return;
    }
    this.setData({ assignmentId });
    this.load();
  },
  async load() {
    this.setData({ loading: true, error: "" });
    try {
      const result = await getApp().globalData.api.request({ path: "/api/assignments" });
      const assignment = (result.assignments || []).find((item) => item.id === this.data.assignmentId);
      if (!assignment) throw new Error("作业不存在或已撤回");
      const feedback = assignment.submission ? assignment.submission.feedback || null : null;
      const questionComments = feedback ? feedback.questionComments || [] : [];
      const displayAssignment = {
        ...assignment,
        dueText: formatBeijingTime(assignment.dueAt),
        questions: (assignment.questions || []).map((question) => ({
          ...question,
          feedbackComment: (questionComments.find((comment) => comment.questionId === question.id) || {}).comment || "",
        })),
      };
      const answers = {};
      for (const item of (assignment.submission && assignment.submission.answers) || []) {
        answers[item.questionId] = item.answer;
      }
      this.setData({
        assignment: displayAssignment,
        answers,
        hasFeedback: Boolean(feedback),
        feedbackStale: Boolean(feedback && feedback.isStale),
        imageComment: (feedback && feedback.imageComment) || "",
        overallComment: (feedback && feedback.overallComment) || "",
      });
      if (assignment.submission) await this.loadSubmittedThumbnails(assignment.submission.id);
      this.loadAttachmentLinks(displayAssignment);
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  // 附件元数据随作业列表下发；下载链接按需单独拉取（懒加载，省签名开销）。
  async loadAttachmentLinks(assignment) {
    const meta = (assignment && assignment.attachments) || [];
    if (!meta.length) {
      this.setData({ attachments: [] });
      return;
    }
    const decorate = (linksById) => meta.map((item) => ({
      attachmentId: item.id,
      fileName: item.fileName,
      isPdf: item.contentType === "application/pdf",
      sizeText: formatBytes(item.fileSize),
      url: (linksById.get(item.id) || {}).url || "",
    }));
    try {
      const result = await getApp().globalData.api.request({
        path: `/api/assignments/${assignment.id}/attachment-links`,
      });
      const linksById = new Map((result.attachments || []).map((item) => [item.attachmentId, item]));
      this.setData({ attachments: decorate(linksById) });
    } catch (_) {
      this.setData({ attachments: decorate(new Map()) });
    }
  },
  async openAttachment(event) {
    if (this.data.openingAttachment) return;
    const attachment = this.data.attachments[Number(event.currentTarget.dataset.index)];
    if (!attachment) return;
    if (!attachment.url) {
      wx.showToast({ icon: "none", title: "附件链接失效，请重新进入" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ openingAttachment: true });
    try {
      const cacheKey = `attachment-${attachment.attachmentId}`;
      if (attachment.isPdf) {
        // PDF：下载落地后用系统文档查看器打开，菜单里可保存/转发。
        const filePath = await api.downloadFile({
          path: attachment.url,
          cacheKey,
          fileName: attachment.fileName,
        });
        await new Promise((resolve, reject) => {
          wx.openDocument({
            filePath, fileType: "pdf", showMenu: true, success: resolve, fail: reject,
          });
        });
      } else {
        const filePath = await api.downloadImage({ path: attachment.url, cacheKey });
        await new Promise((resolve, reject) => {
          wx.previewImage({ urls: [filePath], success: resolve, fail: reject });
        });
      }
    } catch (_) {
      wx.showToast({ icon: "none", title: "附件打开失败，请重试" });
    } finally {
      this.setData({ openingAttachment: false });
    }
  },
  async loadSubmittedThumbnails(submissionId) {
    try {
      const result = await getApp().globalData.api.request({
        path: `/api/submissions/${submissionId}/image-links?kind=thumbnail`,
      });
      const submittedImages = await this.materializeImageLinks(result.images || [], submissionId, "thumbnail");
      this.setData({ submittedImages });
    } catch (_) {
      this.setData({ submittedImages: [] });
    }
  },
  async materializeImageLinks(images, submissionId, kind) {
    const api = getApp().globalData.api;
    // 小并发下载并保留槽位：单张失败留空位，其余图片照常显示。
    return mapWithConcurrency(images, 3, async (item) => {
      if (!String(item.url || "").startsWith("/api/")) return item;
      try {
        const url = await api.downloadImage({
          path: item.url,
          cacheKey: `submission-${submissionId}-${item.imageId}-${kind}`,
        });
        return { ...item, url };
      } catch (_) {
        return { ...item, url: "" };
      }
    });
  },
  updateAnswer(event) {
    const questionId = event.currentTarget.dataset.id;
    this.setData({ answers: { ...this.data.answers, [questionId]: event.detail.value }, error: "" });
  },
  answerCount(event) {
    return answerLength(this.data.answers[event.currentTarget.dataset.id] || "");
  },
  async chooseImages() {
    this.setData({ error: "" });
    try {
      // wx.chooseMedia 单次最多选 9 张,允许分多次选满上限。
      const result = await chooseMedia(Math.min(9, MAX_IMAGES - this.data.images.length));
      const selected = (result.tempFiles || []).map((file) => ({
        tempFilePath: file.tempFilePath,
        size: file.size || 0,
        uploadKey: randomKey("upload"),
        status: "waiting",
        serverImageId: null,
        error: "",
      }));
      const images = addImages(this.data.images, selected);
      this.setData({ images });
      await this.startUploads();
    } catch (error) {
      if (!String(error.errMsg || "").includes("cancel")) this.setData({ error: error.message || "选择图片失败" });
    }
  },
  async ensureDraft() {
    if (this.data.draftId) return this.data.draftId;
    const { api } = getApp().globalData;
    const result = await api.request({
      path: "/api/submission-drafts",
      method: "POST",
      data: { assignmentId: this.data.assignmentId },
      header: { "content-type": "application/json" },
    });
    const existingDraft = result.draft;
    // 旧草稿在小程序重进页面后不会还原到图片列表；继续复用会和新图片的位置冲突。
    if ((existingDraft.images || []).length > 0) {
      await api.request({
        path: `/api/submission-drafts/${existingDraft.id}`,
        method: "DELETE",
      });
      const fresh = await api.request({
        path: "/api/submission-drafts",
        method: "POST",
        data: { assignmentId: this.data.assignmentId },
        header: { "content-type": "application/json" },
      });
      this.setData({ draftId: fresh.draft.id });
      return fresh.draft.id;
    }
    this.setData({ draftId: existingDraft.id });
    return existingDraft.id;
  },
  setImage(index, values) {
    const images = this.data.images.map((item, itemIndex) => itemIndex === index ? { ...item, ...values } : item);
    this.setData({ images });
  },
  async startUploads() {
    if (!this.data.images.some((item) => item.status === "waiting" || item.status === "error")) return;
    let draftId;
    try {
      draftId = await this.ensureDraft();
    } catch (error) {
      this.setData({ error: error.message });
      return;
    }
    const { apiBaseUrl, session } = getApp().globalData;
    for (let index = 0; index < this.data.images.length; index += 1) {
      const item = this.data.images[index];
      if (item.status !== "waiting" && item.status !== "error") continue;
      this.setImage(index, { status: "uploading", error: "" });
      try {
        const stored = await uploadDraftImage({ wx, baseUrl: apiBaseUrl, session, draftId, item: { ...item, position: index } });
        this.setImage(index, { status: "success", serverImageId: stored.id });
      } catch (error) {
        if (error.status === 401) {
          session.clear();
          wx.reLaunch({ url: "/pages/login/login" });
          return;
        }
        this.setImage(index, { status: "error", error: error.message || "上传失败" });
      }
    }
  },
  retryImage(event) {
    const index = event.currentTarget.dataset.index;
    this.setImage(index, { status: "waiting", error: "" });
    return this.startUploads();
  },
  async removeImage(event) {
    const index = event.currentTarget.dataset.index;
    const remaining = removeImage(this.data.images, index);
    if (!this.data.draftId) {
      this.setData({ images: remaining });
      return;
    }
    try {
      await getApp().globalData.api.request({
        path: `/api/submission-drafts/${this.data.draftId}`,
        method: "DELETE",
      });
      this.setData({
        draftId: "",
        images: remaining.map((item) => ({ ...item, status: "waiting", serverImageId: null })),
      });
      await this.startUploads();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
  canSubmit() {
    return !this.data.submitting
      && this.data.images.length > 0
      && this.data.images.every((item) => item.status === "success");
  },
  async submitAssignment() {
    if (!this.canSubmit()) {
      this.setData({ error: "请等待全部图片上传完成" });
      return;
    }
    let answers;
    try {
      answers = validateAnswers(this.data.assignment.questions || [], this.data.answers);
    } catch (error) {
      this.setData({ error: error.message });
      return;
    }
    const completionKey = this.data.completionKey || randomKey("complete");
    this.setData({ submitting: true, completionKey, error: "" });
    try {
      await getApp().globalData.api.request({
        path: `/api/submission-drafts/${this.data.draftId}/complete`,
        method: "POST",
        data: { completionKey, answers },
        header: { "content-type": "application/json" },
      });
      wx.showToast({ title: "作业已提交", icon: "success" });
      this.setData({ images: [], draftId: "", completionKey: "" });
      await this.load();
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ submitting: false });
    }
  },
  async previewSubmitted(event) {
    const submission = this.data.assignment && this.data.assignment.submission;
    if (!submission) return;
    try {
      const result = await getApp().globalData.api.request({
        path: `/api/submissions/${submission.id}/image-links?kind=original`,
      });
      const images = await this.materializeImageLinks(result.images || [], submission.id, "original");
      const urls = images.map((item) => item.url);
      const valid = urls.filter(Boolean);
      if (!valid.length) throw new Error("图片加载失败");
      const index = Number(event.currentTarget.dataset.index) || 0;
      const before = urls.slice(0, index + 1).filter(Boolean).length;
      wx.previewImage({ current: valid[Math.max(0, before - 1)] || valid[0], urls: valid });
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
});
