const { ensureAdminSession } = require("../../../utils/admin-guard");
const { formatBeijingTime } = require("../../../utils/assignments");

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
      const students = (result.students || []).map((student) => {
        const submission = student.submission || null;
        return {
          ...student,
          hasSubmission: Boolean(submission),
          submittedText: submission
            ? `${formatBeijingTime(submission.submittedAt)} · ${submission.isLate ? "迟交" : "按时"} · 第 ${submission.version} 次`
            : "",
          classLabel: student.className || "发布时未分班",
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
