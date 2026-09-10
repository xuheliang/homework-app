const { ensureAdminSession } = require("../../../utils/admin-guard");

const JSON_HEADER = { "content-type": "application/json" };

Page({
  data: {
    user: null,
    initial: "师",
    clearing: false,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    this.applyUser(getApp().globalData.session.user());
    const { api } = getApp().globalData;
    api.request({ path: "/api/me" }).then((result) => {
      if (result && result.user) this.applyUser(result.user);
    }).catch(() => {
      // 拉取失败时保留登录时缓存的账号信息。
    });
  },

  applyUser(user) {
    this.setData({
      user,
      initial: user && user.name ? Array.from(user.name)[0] : "师",
    });
  },

  goCleanup() {
    wx.navigateTo({ url: "/pages/admin/cleanup/cleanup" });
  },

  clearAllStudents() {
    const run = async () => {
      const { api } = getApp().globalData;
      this.setData({ clearing: true, error: "" });
      try {
        await api.request({
          path: "/api/admin/students",
          method: "DELETE",
          data: JSON.stringify({ confirm: "CLEAR_ALL" }),
          header: JSON_HEADER,
        });
        wx.showToast({ icon: "success", title: "学生名单已清空" });
      } catch (error) {
        this.setData({ error: error.message });
      } finally {
        this.setData({ clearing: false });
      }
    };
    wx.showModal({
      title: "确定清空全部学生吗？",
      content: "所有提交记录和截图也会永久删除。",
      confirmText: "清空",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (!result.confirm) return;
        wx.showModal({
          title: "请再次确认：真的要清空全部学生？",
          confirmText: "确认清空",
          confirmColor: "#be3f4b",
          success: (again) => {
            if (again.confirm) run();
          },
        });
      },
    });
  },

  async logout() {
    const { api, session } = getApp().globalData;
    try {
      await api.request({ path: "/api/logout", method: "POST" });
    } catch (_) {
      // 服务端退出失败也继续清理本地会话。
    }
    session.clear();
    wx.reLaunch({ url: "/pages/login/login" });
  },
});
