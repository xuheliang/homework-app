const { validatePasswordChange } = require("../../utils/forms");

Page({
  data: {
    user: null,
    initial: "同",
    currentPassword: "",
    newPassword: "",
    confirmation: "",
    loading: false,
    error: "",
  },
  onShow() {
    const user = getApp().globalData.session.user();
    this.setData({ user, initial: user && user.name ? Array.from(user.name)[0] : "同" });
  },
  updateField(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: "" });
  },
  async changePassword() {
    let data;
    try {
      data = validatePasswordChange(
        this.data.currentPassword,
        this.data.newPassword,
        this.data.confirmation,
      );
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
      this.setData({ currentPassword: "", newPassword: "", confirmation: "" });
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
