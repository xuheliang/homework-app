const { ensureAdminSession } = require("../../../utils/admin-guard");
const { cleanupConfirmText, pastBeijingMonths } = require("../../../utils/admin-datetime");
const { formatBytes } = require("../../../utils/admin-format");

const JSON_HEADER = { "content-type": "application/json" };

Page({
  data: {
    months: [],
    monthIndex: 0,
    month: "",
    confirmText: "",
    preview: null,
    bytesText: "",
    confirmInput: "",
    deleting: false,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (!this.data.months.length) {
      const months = pastBeijingMonths();
      this.setData({
        months,
        monthIndex: 0,
        month: months[0],
        confirmText: cleanupConfirmText(months[0]),
      });
    }
  },

  onMonthChange(event) {
    const monthIndex = Number(event.detail.value);
    const month = this.data.months[monthIndex];
    this.setData({
      monthIndex,
      month,
      confirmText: cleanupConfirmText(month),
      preview: null,
      confirmInput: "",
      error: "",
    });
  },

  async previewMonth() {
    if (!this.data.month) {
      this.setData({ error: "请选择月份" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ error: "" });
    try {
      const result = await api.request({
        path: `/api/admin/cleanup/monthly-preview?month=${encodeURIComponent(this.data.month)}`,
      });
      this.setData({
        preview: result,
        bytesText: formatBytes(result.bytes),
        confirmInput: "",
      });
    } catch (error) {
      this.setData({ error: error.message });
    }
  },

  onConfirmInput(event) {
    this.setData({ confirmInput: event.detail.value, error: "" });
  },

  deleteMonth() {
    const { preview, month, confirmInput } = this.data;
    if (!preview || this.data.deleting) return;
    if (confirmInput !== cleanupConfirmText(month)) {
      this.setData({ error: `请输入“${cleanupConfirmText(month)}”确认清理` });
      return;
    }
    const run = async () => {
      const { api } = getApp().globalData;
      this.setData({ deleting: true, error: "" });
      try {
        await api.request({
          path: "/api/admin/cleanup/monthly",
          method: "DELETE",
          data: JSON.stringify({ month, confirm: cleanupConfirmText(month), expected: preview }),
          header: JSON_HEADER,
        });
        wx.showToast({ icon: "none", title: `已清理 ${preview.assignments} 项作业` });
        this.setData({ preview: null, confirmInput: "", deleting: false });
      } catch (error) {
        this.setData({ deleting: false });
        if (error.status === 409) {
          this.setData({ error: "数据已变化，请重新预览后再清理", preview: null, confirmInput: "" });
        } else {
          this.setData({ error: error.message });
        }
      }
    };
    wx.showModal({
      title: `将永久删除 ${month} 截止的 ${preview.assignments} 项作业及其图片，确定继续吗？`,
      confirmText: "清理",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (result.confirm) run();
      },
    });
  },
});
