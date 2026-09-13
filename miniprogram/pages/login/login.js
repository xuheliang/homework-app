Page({
  data: { name: "", password: "", loading: false, error: "", brandEnabled: false },
  onLoad() {
    const { session } = getApp().globalData;
    if (session.token()) this.redirectAfterLogin((session.user() || {}).role);
    this.loadBrandLanding();
  },
  // 彩蛋：管理员开启后，点品牌名可悄悄进入展示页，页面上不做任何提示；拉取失败静默保持不可点。
  loadBrandLanding() {
    getApp().globalData.api.request({ path: "/api/brand-landing", auth: false })
      .then((config) => this.setData({ brandEnabled: config.enabled === true }))
      .catch(() => {});
  },
  openBrandLanding() {
    if (!this.data.brandEnabled) return;
    wx.navigateTo({ url: "/pages/brand/brand" });
  },
  redirectAfterLogin(role) {
    if (role === "admin") wx.reLaunch({ url: "/pages/admin/home/home" });
    else wx.switchTab({ url: "/pages/assignments/assignments" });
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
      this.redirectAfterLogin(result.user.role);
    } catch (error) {
      this.setData({ error: error.status === 401 ? "姓名或密码不正确" : error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
});
