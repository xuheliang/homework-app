const { ensureAdminSession } = require("../../../utils/admin-guard");
const { formatBeijingTime } = require("../../../utils/assignments");
const { mapWithConcurrency } = require("../../../utils/images");

Page({
  data: {
    assignmentId: 0,
    assignment: null,
    summary: { total: 0, submitted: 0, missing: 0 },
    students: [],
    visibleStudents: [],
    filter: "all",
    loading: true,
    error: "",
  },

  onLoad(options) {
    const assignmentId = Number(options.id);
    this.setData({
      assignmentId: Number.isInteger(assignmentId) && assignmentId > 0 ? assignmentId : 0,
      error: assignmentId > 0 ? "" : "作业编号无效",
    });
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (this.data.assignmentId) this.load();
  },

  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },

  async load() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      const result = await api.request({
        path: `/api/admin/assignments/${this.data.assignmentId}/status`,
      });
      const questions = (result.assignment && result.assignment.questions) || [];
      const students = (result.students || []).map((student) => {
        const submission = student.submission || null;
        const answers = new Map(((submission && submission.answers) || []).map((item) => [item.questionId, item.answer]));
        const hasImages = Boolean(submission && submission.images && submission.images.length);
        return {
          ...student,
          hasSubmission: Boolean(submission),
          hasImages,
          expanded: Boolean(submission),
          thumbnails: [],
          previewsLoaded: !hasImages,
          previewsLoading: false,
          submittedText: submission
            ? `${formatBeijingTime(submission.submittedAt)} · ${submission.isLate ? "迟交" : "按时"} · 第 ${submission.version} 次`
            : "",
          classLabel: student.className || "发布时未分班",
          answersDisplay: submission
            ? questions.map((question) => ({
                id: question.id,
                prompt: question.prompt,
                answer: answers.has(question.id) ? answers.get(question.id) : "（未作答）",
              }))
            : [],
        };
      });
      this.setData({
        assignment: {
          ...result.assignment,
          dueText: formatBeijingTime(result.assignment.dueAt),
        },
        summary: result.summary || { total: 0, submitted: 0, missing: 0 },
        students,
        loading: false,
      });
      this.applyFilter();
      const previewGeneration = (this.previewGeneration || 0) + 1;
      this.previewGeneration = previewGeneration;
      // 页面先展示名单和作答，再在后台按学生流水加载全部缩略图。
      this.previewLoadPromise = this.loadAllSubmissionPreviews(students, previewGeneration);
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  async loadAllSubmissionPreviews(students, generation) {
    const submitted = students.filter((item) => item.hasSubmission && item.hasImages);
    // 同时处理 4 位学生，每位最多下载 2 张图片，总请求数保持在微信并发限制内。
    // 每位学生完成后立即刷新对应卡片，不再等待全班链接全部取完。
    await mapWithConcurrency(submitted, 4, (student) => this.loadSubmissionPreviews(student.id, generation));
  },

  updateStudentPreview(studentId, patch) {
    const students = this.data.students.map((student) => (
      student.id === studentId ? { ...student, ...patch } : student
    ));
    this.setData({ students });
    this.applyFilter();
  },

  async loadSubmissionPreviews(studentId, generation = this.previewGeneration) {
    const student = this.data.students.find((item) => item.id === studentId);
    if (
      generation !== this.previewGeneration ||
      !student ||
      !student.hasSubmission ||
      !student.hasImages ||
      student.previewsLoaded ||
      student.previewsLoading
    ) {
      return;
    }
    const { api } = getApp().globalData;
    this.updateStudentPreview(studentId, { previewsLoading: true });
    const submissionId = student.submission.id;
    try {
      const result = await api.request({
        path: `/api/submissions/${submissionId}/image-links?kind=thumbnail`,
      });
      const images = await mapWithConcurrency(result.images || [], 2, async (item) => {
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
      if (generation !== this.previewGeneration) return;
      this.updateStudentPreview(studentId, {
        thumbnails: images
          .filter((item) => item.url)
          .sort((first, second) => first.position - second.position)
          .map((item) => item.url),
        previewsLoading: false,
        previewsLoaded: true,
      });
    } catch (_) {
      if (generation !== this.previewGeneration) return;
      this.updateStudentPreview(studentId, {
        thumbnails: [],
        previewsLoading: false,
        previewsLoaded: true,
      });
    }
  },

  async toggleExpand(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const students = this.data.students.map((student) => (
      student.id === studentId && student.hasSubmission
        ? { ...student, expanded: !student.expanded }
        : student
    ));
    this.setData({ students });
    this.applyFilter();
    const student = students.find((item) => item.id === studentId);
    if (student && student.expanded) await this.loadSubmissionPreviews(student.id);
  },

  previewThumb(event) {
    const { studentIndex, index } = event.currentTarget.dataset;
    const student = this.data.visibleStudents[Number(studentIndex)];
    if (!student || !student.thumbnails.length) return;
    wx.previewImage({ current: student.thumbnails[Number(index)] || student.thumbnails[0], urls: student.thumbnails });
  },

  applyFilter() {
    const { students, filter } = this.data;
    this.setData({
      visibleStudents: students.filter((student) => (
        filter === "all" || (filter === "submitted") === student.hasSubmission
      )),
    });
  },

  changeFilter(event) {
    this.setData({ filter: event.currentTarget.dataset.filter });
    this.applyFilter();
  },

  openReview(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const student = this.data.students.find((item) => item.id === studentId);
    if (!student || !student.hasSubmission) return;
    wx.navigateTo({
      url: `/pages/admin/review/review?assignmentId=${this.data.assignmentId}&studentId=${studentId}`,
    });
  },
});
