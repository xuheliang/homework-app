const { formatBeijingTime } = require("../../utils/assignments");
const { ensureStudentSession } = require("../../utils/admin-guard");

const labels = {
  feedback_updated: "老师有新批注",
  due_soon: "即将截止",
  overdue: "作业已逾期",
  new_assignment: "新作业",
};

Page({
  data: { loading: true, error: "", reminders: [], unreadCount: 0 },
  onShow() {
    if (!ensureStudentSession(getApp().globalData.session)) return;
    this.load();
  },
  async onPullDownRefresh() {
    await this.load();
    wx.stopPullDownRefresh();
  },
  async load() {
    this.setData({ loading: true, error: "" });
    try {
      const result = await getApp().globalData.api.request({ path: "/api/reminders" });
      this.setData({
        reminders: (result.reminders || []).map((item) => ({
          ...item,
          label: labels[item.kind] || "作业提醒",
          timeText: item.dueAt ? formatBeijingTime(item.dueAt) : "",
        })),
        unreadCount: result.unreadCount || 0,
      });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ loading: false });
    }
  },
  async openReminder(event) {
    const reminder = this.data.reminders[event.currentTarget.dataset.index];
    if (!reminder) return;
    try {
      if (reminder.unread) {
        await getApp().globalData.api.request({
          path: "/api/reminders/read",
          method: "POST",
          data: {
            assignmentId: reminder.assignmentId,
            kind: reminder.kind,
            sourceVersion: reminder.sourceVersion,
          },
          header: { "content-type": "application/json" },
        });
      }
    } catch (error) {
      this.setData({ error: error.message });
      return;
    }
    wx.navigateTo({ url: `/pages/assignment-detail/assignment-detail?id=${reminder.assignmentId}` });
  },
});
