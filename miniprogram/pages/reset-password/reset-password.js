const { validateSecurityAnswer } = require("../../utils/forms");

Page({
  data: { name: "", questionLabel: "", answer: "", step: 1, loading: false, error: "" },
  updateField(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: "" });
  },
  async lookupQuestion() {
    const name = this.data.name.trim();
    if (!name) {
      this.setData({ error: "请输入姓名" });
      return;
    }
    this.setData({ loading: true, error: "" });
    try {
      const result = await getApp().globalData.api.request({
        path: "/api/password-reset/question",
        method: "POST",
        data: { name },
        header: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
        auth: false,
      });
      if (!result || !result.hasSecurityQuestion) {
        this.setData({ error: "未设置密保问题，请联系老师重置" });
        return;
      }
      this.setData({ step: 2, questionLabel: result.question.label });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  async confirmReset() {
    let answer;
    try {
      answer = validateSecurityAnswer(this.data.answer);
    } catch (error) {
      this.setData({ error: error.message });
      return;
    }
    this.setData({ loading: true, error: "" });
    try {
      await getApp().globalData.api.request({
        path: "/api/password-reset/confirm",
        method: "POST",
        data: { name: this.data.name.trim(), answer },
        header: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
        auth: false,
      });
      this.setData({ step: 3, answer: "" });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  backToLogin() {
    wx.navigateBack();
  },
});
