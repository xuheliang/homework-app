const { validatePasswordChange, validateSecurityAnswer } = require("../../utils/forms");
const { ensureStudentSession } = require("../../utils/admin-guard");

const BASE_QUESTION_OPTIONS = [
  { id: 1, label: "爸爸的名字" },
  { id: 2, label: "妈妈的名字" },
];

Page({
  data: {
    user: null,
    initial: "同",
    currentPassword: "",
    newPassword: "",
    confirmation: "",
    securityQuestion: null,
    questionOptions: BASE_QUESTION_OPTIONS,
    questionIndex: 0,
    securityAnswer: "",
    loading: false,
    error: "",
  },
  onShow() {
    const session = getApp().globalData.session;
    if (!ensureStudentSession(session)) return;
    this.applyUser(session.user());
    const api = getApp().globalData.api;
    api.request({ path: "/api/me" }).then((result) => {
      if (result && result.user) this.applyUser(result.user);
    }).catch(() => {
      // 拉取失败时保留登录时缓存的密保状态。
    });
  },
  applyUser(user) {
    const securityQuestion = user && user.securityQuestion ? user.securityQuestion : null;
    this.setData({
      user,
      initial: user && user.name ? Array.from(user.name)[0] : "同",
      securityQuestion,
      questionOptions: securityQuestion
        ? [{ id: 0, label: "保持现有密保问题" }].concat(BASE_QUESTION_OPTIONS)
        : BASE_QUESTION_OPTIONS,
      questionIndex: 0,
    });
  },
  updateField(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: "" });
  },
  onQuestionChange(event) {
    this.setData({ questionIndex: Number(event.detail.value), error: "" });
  },
  async changePassword() {
    let data;
    try {
      data = validatePasswordChange(
        this.data.currentPassword,
        this.data.newPassword,
        this.data.confirmation,
      );
      const option = this.data.questionOptions[this.data.questionIndex] || null;
      const replacing = !this.data.securityQuestion || (option && option.id);
      if (!this.data.securityQuestion && (!option || !option.id)) {
        throw new Error("请选择密保问题");
      }
      if (replacing) {
        data.securityQuestion = {
          questionId: option.id,
          answer: validateSecurityAnswer(this.data.securityAnswer),
        };
      }
    } catch (error) {
      this.setData({ error: error.message });
      return;
    }
    this.setData({ loading: true, error: "" });
    try {
      await getApp().globalData.api.request({
        path: "/api/me/password",
        method: "PATCH",
        data,
        header: { "content-type": "application/json" },
      });
      this.setData({ currentPassword: "", newPassword: "", confirmation: "", securityAnswer: "" });
      if (data.securityQuestion) {
        const option = BASE_QUESTION_OPTIONS.find((entry) => entry.id === data.securityQuestion.questionId);
        this.setData({
          securityQuestion: option || null,
          questionOptions: [{ id: 0, label: "保持现有密保问题" }].concat(BASE_QUESTION_OPTIONS),
          questionIndex: 0,
        });
      }
      wx.showToast({ title: "密码已修改", icon: "success" });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  async logout() {
    const { api, session } = getApp().globalData;
    try {
      await api.request({ path: "/api/logout", method: "POST" });
    } catch (_) {
      // 本地会话仍必须清除，避免离线时无法退出。
    } finally {
      session.clear();
      wx.reLaunch({ url: "/pages/login/login" });
    }
  },
});
