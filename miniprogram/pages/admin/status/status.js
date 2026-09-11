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
    const submitted = students.filter((item) => item.hasSubmission);
    // 先小并发取各学生的签名链接（轻量 JSON 请求），再把全部图片放进一个全局并发池
    // 下载。微信 wx.request 并发上限为 10：学生间串行时全班（如 50 人 × 12 张）要按
    // 学生数逐个排队，全局池 6 路下载 + 4 路取链，总量仍在限额内，但整体耗时约降为
    // 原来的 1/5，且每个学生下完即刷新该行，首屏几秒内出图。
    const linkLists = await mapWithConcurrency(submitted, 4, async (student) => {
      try {
        const result = await api.request({
          path: `/api/submissions/${student.submission.id}/image-links?kind=thumbnail`,
        });
        return result.images || [];
      } catch (_) {
        return [];
      }
    });
    const tasks = [];
    const remaining = new Map();
    linkLists.forEach((images, index) => {
      const student = submitted[index];
      remaining.set(student.submission.id, images.length);
      images.forEach((item) => tasks.push({ student, item }));
    });
    // 单张失败只丢弃该张；下齐一个学生就刷新该行，按 position 恢复图片顺序。
    const collected = new Map(submitted.map((student) => [student.submission.id, []]));
    const finishStudent = (student) => {
      student.thumbnails = collected.get(student.submission.id)
        .sort((first, second) => first.position - second.position)
        .map((entry) => entry.url);
      this.setData({ students: [...students] });
      this.applyFilter();
    };
    submitted.forEach((student) => {
      if (remaining.get(student.submission.id) === 0) finishStudent(student);
    });
    await mapWithConcurrency(tasks, 6, async ({ student, item }) => {
      let url = String(item.url || "");
      if (url.startsWith("/api/")) {
        try {
          url = await api.downloadImage({
            path: url,
            cacheKey: `submission-${student.submission.id}-${item.imageId}-thumbnail`,
          });
        } catch (_) {
          url = "";
        }
      }
      if (url) {
        collected.get(student.submission.id).push({ position: item.position, url });
      }
      const left = remaining.get(student.submission.id) - 1;
      remaining.set(student.submission.id, left);
      if (left === 0) finishStudent(student);
    });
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
