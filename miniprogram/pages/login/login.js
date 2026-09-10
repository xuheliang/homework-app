Page({
  data: { name: "", password: "", loading: false, error: "" },
  onLoad() {
    const { session } = getApp().globalData;
    if (session.token()) wx.switchTab({ url: "/pages/assignments/assignments" });
  },
  updateField(event) {
    this.setData({ [event.currentTarget.dataset.field]: event.detail.value, error: "" });
  },
  goForgotPassword() {
    wx.navigateTo({ url: "/pages/reset-password/reset-password" });
  },
  async submit() {
    const name = this.data.name.trim();
    if (!name || !this.data.password) {
      this.setData({ error: "请输入姓名和密码" });
      return;
    }
    this.setData({ loading: true, error: "" });
    const { api, session } = getApp().globalData;
    try {
      const result = await api.request({
        path: "/api/login",
        method: "POST",
        data: { name, password: this.data.password },
        header: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
        auth: false,
      });
      session.save(result);
      this.setData({ password: "" });
      wx.switchTab({ url: "/pages/assignments/assignments" });
    } catch (error) {
      this.setData({ error: error.status === 401 ? "姓名或密码不正确" : error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
});
