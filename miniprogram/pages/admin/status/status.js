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
        return {
          ...student,
          hasSubmission: Boolean(submission),
          expanded: Boolean(submission),
          submittedText: submission
            ? `${formatBeijingTime(submission.submittedAt)} · ${submission.isLate ? "迟交" : "按时"} · 第 ${submission.version} 次`
            : "",
          classLabel: student.className || "发布时未分班",
          thumbnails: [],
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
      await this.loadSubmissionPreviews(students);
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  async loadSubmissionPreviews(students) {
    const { api } = getApp().globalData;
    // 逐学生、小并发下载：微信 wx.request 并发上限为 10，整班全量并发会导致请求失败。
    for (const student of students.filter((item) => item.hasSubmission)) {
      let images = [];
      try {
        const result = await api.request({
          path: `/api/submissions/${student.submission.id}/image-links?kind=thumbnail`,
        });
        images = result.images || [];
      } catch (_) {
        images = [];
      }
      const downloaded = await mapWithConcurrency(images, 3, async (item) => {
        if (!String(item.url || "").startsWith("/api/")) return item.url;
        try {
          return await api.downloadImage({
            path: item.url,
            cacheKey: `submission-${student.submission.id}-${item.imageId}-thumbnail`,
          });
        } catch (_) {
          return "";
        }
      });
      // 单张失败只丢弃该张，保留其余缩略图。
      student.thumbnails = downloaded.filter(Boolean);
      this.setData({ students: [...students] });
      this.applyFilter();
    }
  },

  toggleExpand(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const students = this.data.students.map((student) => (
      student.id === studentId && student.hasSubmission
        ? { ...student, expanded: !student.expanded }
        : student
    ));
    this.setData({ students });
    this.applyFilter();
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
