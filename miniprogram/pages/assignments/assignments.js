const { groupAssignments } = require("../../utils/assignments");

Page({
  data: {
    name: "同学",
    loading: true,
    error: "",
    activeFilter: "pending",
    groups: { pending: [], submitted: [], overdue: [] },
    visibleAssignments: [],
    unreadCount: 0,
    lastLoadedAt: 0,
  },
  onShow() {
    const { session } = getApp().globalData;
    if (!session.token()) {
      wx.reLaunch({ url: "/pages/login/login" });
      return;
    }
    // 冷启动入口是学生首页，管理员会话在这里分流到管理端。
    if ((session.user() || {}).role === "admin") {
      wx.reLaunch({ url: "/pages/admin/home/home" });
      return;
    }
    this.setData({ name: (session.user() || {}).name || "同学" });
    if (Date.now() - this.data.lastLoadedAt > 30_000) this.load(false);
  },
  async onPullDownRefresh() {
    await this.load(true);
    wx.stopPullDownRefresh();
  },
  async load() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      const [assignmentResult, reminderResult] = await Promise.all([
        api.request({ path: "/api/assignments" }),
        api.request({ path: "/api/reminders" }),
      ]);
      const groups = groupAssignments(assignmentResult.assignments);
      this.setData({
        groups,
        visibleAssignments: groups[this.data.activeFilter],
        unreadCount: reminderResult.unreadCount || 0,
        lastLoadedAt: Date.now(),
      });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  changeFilter(event) {
    const activeFilter = event.currentTarget.dataset.filter;
    this.setData({ activeFilter, visibleAssignments: this.data.groups[activeFilter] || [] });
  },
  openAssignment(event) {
    wx.navigateTo({ url: `/pages/assignment-detail/assignment-detail?id=${event.currentTarget.dataset.id}` });
  },
  openReminders() {
    wx.switchTab({ url: "/pages/reminders/reminders" });
  },
});
