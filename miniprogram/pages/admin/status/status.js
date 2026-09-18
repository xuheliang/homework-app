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
          // 缩略图按需加载：整班预取会让后面的学生长时间排队，也会占满 wx.request 配额。
          expanded: false,
          thumbnails: [],
          previewsLoaded: false,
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
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  async loadSubmissionPreviews(student) {
    if (!student || !student.hasSubmission || student.previewsLoaded || student.previewsLoading) return;
    const { api } = getApp().globalData;
    student.previewsLoading = true;
    this.setData({ students: [...this.data.students] });
    this.applyFilter();
    try {
      const result = await api.request({
        path: `/api/submissions/${student.submission.id}/image-links?kind=thumbnail`,
      });
      const images = await mapWithConcurrency(result.images || [], 3, async (item) => {
        if (!String(item.url || "").startsWith("/api/")) return item;
        try {
          const url = await api.downloadImage({
            path: item.url,
            cacheKey: `submission-${student.submission.id}-${item.imageId}-thumbnail`,
          });
          return { ...item, url };
        } catch (_) {
          return { ...item, url: "" };
        }
      });
      student.thumbnails = images
        .filter((item) => item.url)
        .sort((first, second) => first.position - second.position)
        .map((item) => item.url);
    } catch (_) {
      student.thumbnails = [];
    } finally {
      student.previewsLoading = false;
      student.previewsLoaded = true;
      this.setData({ students: [...this.data.students] });
      this.applyFilter();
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
    if (student && student.expanded) await this.loadSubmissionPreviews(student);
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
