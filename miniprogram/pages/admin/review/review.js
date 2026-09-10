const { ensureAdminSession } = require("../../../utils/admin-guard");
const { formatBeijingTime } = require("../../../utils/assignments");
const { answerLength } = require("../../../utils/forms");
const { mapWithConcurrency } = require("../../../utils/images");

const JSON_HEADER = { "content-type": "application/json" };

Page({
  data: {
    assignmentId: 0,
    studentId: 0,
    student: null,
    submissionId: 0,
    images: [],
    questions: [],
    overallComment: "",
    imageComment: "",
    saving: false,
    loading: true,
    error: "",
  },

  onLoad(options) {
    this.setData({
      assignmentId: Number(options.assignmentId) || 0,
      studentId: Number(options.studentId) || 0,
    });
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (this.data.assignmentId && this.data.studentId) this.load();
  },

  async load() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      const result = await api.request({
        path: `/api/admin/assignments/${this.data.assignmentId}/status`,
      });
      const student = (result.students || []).find((item) => item.id === this.data.studentId);
      if (!student || !student.submission) {
        this.setData({ loading: false, error: "该学生还没有提交作业" });
        return;
      }
      const submission = student.submission;
      const feedback = submission.feedback || {};
      const comments = new Map(
        (feedback.questionComments || []).map((item) => [item.questionId, item.comment]),
      );
      const answers = new Map((submission.answers || []).map((item) => [item.questionId, item.answer]));
      this.expectedVersion = submission.version;
      this.setData({
        student: {
          name: student.name,
          classLabel: student.className || "发布时未分班",
          submittedText: `${formatBeijingTime(submission.submittedAt)} · ${submission.isLate ? "迟交" : "按时"} · 第 ${submission.version} 次`,
          stale: Boolean(feedback.isStale),
        },
        submissionId: submission.id,
        overallComment: feedback.overallComment || "",
        imageComment: feedback.imageComment || "",
        questions: (result.assignment.questions || []).map((question) => ({
          id: question.id,
          prompt: question.prompt,
          required: question.required,
          answer: answers.has(question.id) ? answers.get(question.id) : "（未作答）",
          comment: comments.has(question.id) ? comments.get(question.id) : "",
        })),
        loading: false,
      });
      await this.loadThumbnails(submission.id);
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  async loadThumbnails(submissionId) {
    const { api } = getApp().globalData;
    try {
      const result = await api.request({
        path: `/api/submissions/${submissionId}/image-links?kind=thumbnail`,
      });
      // 小并发下载并保留槽位：单张失败不影响其余，也不打乱原图预览的索引对应。
      const images = await mapWithConcurrency(result.images || [], 3, async (item) => {
        if (!String(item.url || "").startsWith("/api/")) return item;
        try {
          const url = await api.downloadImage({
            path: item.url,
            cacheKey: `submission-${submissionId}-${item.imageId}-thumbnail`,
          });
          return { ...item, url };
        } catch (_) {
          return { ...item, url: "" };
        }
      });
      this.setData({ images });
    } catch (_) {
      this.setData({ images: [] });
    }
  },

  async previewImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    const submissionId = this.data.submissionId;
    const { api } = getApp().globalData;
    try {
      const result = await api.request({
        path: `/api/submissions/${submissionId}/image-links?kind=original`,
      });
      const urls = await mapWithConcurrency(result.images || [], 3, async (item) => {
        if (!String(item.url || "").startsWith("/api/")) return item.url;
        try {
          return await api.downloadImage({
            path: item.url,
            cacheKey: `submission-${submissionId}-${item.imageId}-original`,
          });
        } catch (_) {
          return "";
        }
      });
      const valid = urls.filter(Boolean);
      if (!valid.length) throw new Error("empty");
      const before = urls.slice(0, index + 1).filter(Boolean).length;
      wx.previewImage({ current: valid[Math.max(0, before - 1)] || valid[0], urls: valid });
    } catch (_) {
      wx.showToast({ icon: "none", title: "图片加载失败" });
    }
  },

  onOverallInput(event) {
    this.setData({ overallComment: event.detail.value, error: "" });
  },

  onImageCommentInput(event) {
    this.setData({ imageComment: event.detail.value, error: "" });
  },

  onCommentInput(event) {
    const id = Number(event.currentTarget.dataset.id);
    this.setData({
      questions: this.data.questions.map((question) => (
        question.id === id ? { ...question, comment: event.detail.value } : question
      )),
      error: "",
    });
  },

  async save() {
    if (this.data.saving) return;
    const overallComment = this.data.overallComment;
    if (answerLength(overallComment) > 2000) {
      this.setData({ error: "总评不能超过 2000 个字符" });
      return;
    }
    const imageComment = this.data.imageComment;
    if (answerLength(imageComment) > 2000) {
      this.setData({ error: "批注不能超过 2000 个字符" });
      return;
    }
    const questionComments = [];
    for (const question of this.data.questions) {
      if (answerLength(question.comment) > 2000) {
        this.setData({ error: "批注不能超过 2000 个字符" });
        return;
      }
      questionComments.push({ questionId: question.id, comment: question.comment });
    }
    const { api } = getApp().globalData;
    this.setData({ saving: true, error: "" });
    try {
      await api.request({
        path: `/api/admin/submissions/${this.data.submissionId}/feedback`,
        method: "PUT",
        data: { expectedVersion: this.expectedVersion, overallComment, imageComment, questionComments },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "none", title: "批注已保存，学生会收到提醒" });
      setTimeout(() => wx.navigateBack(), 900);
    } catch (error) {
      this.setData({ saving: false });
      if (error.status === 409) {
        wx.showToast({ icon: "none", title: "学生已重新提交，已刷新" });
        await this.load();
      } else {
        this.setData({ error: error.message });
      }
    }
  },
});
