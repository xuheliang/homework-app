const { ensureAdminSession } = require("../../../utils/admin-guard");
const { formatBeijingTime } = require("../../../utils/assignments");
const { beijingParts, pickerToIso } = require("../../../utils/admin-datetime");

const JSON_HEADER = { "content-type": "application/json" };

// 任务名模糊搜索在客户端做:清单数据量小,输入即过滤,不额外请求后端。
function filterAssignments(assignments, keyword) {
  const trimmed = (keyword || "").trim().toLowerCase();
  if (!trimmed) return assignments;
  return assignments.filter((item) => (item.content || "").toLowerCase().includes(trimmed));
}

const STATUS_VIEWS = {
  published: { label: "已发布", tone: "blue" },
  withdrawn: { label: "已撤销", tone: "orange" },
  archived: { label: "已归档", tone: "green" },
};

const ACTIONS = {
  published: [
    { action: "edit", label: "编辑" },
    { action: "retarget", label: "补发学生" },
    { action: "withdraw", label: "撤销" },
    { action: "archive", label: "归档" },
  ],
  withdrawn: [
    { action: "retarget", label: "补发学生" },
    { action: "publish", label: "恢复发布" },
    { action: "archive", label: "归档" },
  ],
  archived: [
    { action: "unarchive", label: "取消归档" },
    { action: "delete", label: "永久删除", danger: true },
  ],
};

const CONFIRM_TEXTS = {
  withdraw: "撤销后学生将看不到这项任务，确定撤销吗？",
  publish: "恢复后目标学生可以继续查看和提交，确定恢复吗？",
  archive: "归档后任务会移入历史，学生将看不到它，确定归档吗？",
  unarchive: "取消归档后任务会回到当前列表，确定继续吗？",
};

function splitStudentTokens(value) {
  return Array.from(new Set(
    String(value || "")
      .split(/[\n,，;；]+/)
      .map((item) => item.trim())
      .filter(Boolean),
  ));
}

function resolveRetargetStudentIds(students, tokens) {
  const ids = [];
  const missing = [];
  const ambiguous = [];
  const seen = new Set();

  tokens.forEach((token) => {
    const normalized = token.toLowerCase();
    const loginMatches = students.filter((student) => (
      String(student.loginName || "").toLowerCase() === normalized
    ));
    const nameMatches = loginMatches.length ? loginMatches : students.filter((student) => (
      String(student.displayName || "").toLowerCase() === normalized
    ));
    if (nameMatches.length === 0) {
      missing.push(token);
      return;
    }
    if (nameMatches.length > 1) {
      ambiguous.push(token);
      return;
    }
    const id = Number(nameMatches[0].id);
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  });

  return { ids, missing, ambiguous };
}

Page({
  data: {
    scope: "current",
    assignments: [],
    visibleAssignments: [],
    students: [],
    keyword: "",
    summaryText: "",
    editingId: null,
    editDate: "",
    editTime: "",
    loading: true,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    this.load();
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
        path: `/api/assignments?scope=${this.data.scope}`,
      });
      const assignments = (result.assignments || []).map((item) => ({
        ...item,
        dueText: formatBeijingTime(item.dueAt),
        statusLabel: (STATUS_VIEWS[item.status] || {}).label || item.status,
        statusTone: (STATUS_VIEWS[item.status] || {}).tone || "blue",
        actions: ACTIONS[item.status] || [],
        canEditDue: item.status === "published",
        actionsOpen: false,
      }));
      const missing = assignments.reduce((sum, item) => sum + (item.missing || 0), 0);
      this.setData({
        assignments,
        visibleAssignments: filterAssignments(assignments, this.data.keyword),
        summaryText: this.data.scope === "current"
          ? `${assignments.length} 项任务 · 待收 ${missing} 份`
          : `共 ${assignments.length} 项归档任务`,
        loading: false,
      });
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  changeScope(event) {
    const scope = event.currentTarget.dataset.scope;
    if (scope === this.data.scope) return;
    this.setData({ scope, editingId: null });
    this.load();
  },

  onSearchInput(event) {
    const keyword = event.detail.value || "";
    this.setData({
      keyword,
      visibleAssignments: filterAssignments(this.data.assignments, keyword),
    });
  },

  clearSearch() {
    this.setData({ keyword: "", visibleAssignments: this.data.assignments });
  },

  toggleActions(event) {
    const id = Number(event.currentTarget.dataset.id);
    const assignments = this.data.assignments.map((item) => (
      item.id === id ? { ...item, actionsOpen: !item.actionsOpen } : item
    ));
    this.setData({
      assignments,
      visibleAssignments: filterAssignments(assignments, this.data.keyword),
    });
  },

  goCompose() {
    wx.navigateTo({ url: "/pages/admin/compose/compose" });
  },

  openStatus(event) {
    wx.navigateTo({
      url: `/pages/admin/status/status?id=${event.currentTarget.dataset.id}`,
    });
  },

  async loadStudents() {
    const { api } = getApp().globalData;
    const result = await api.request({ path: "/api/admin/students" });
    const students = result.students || [];
    this.setData({ students });
    return students;
  },

  async promptRetargetStudents() {
    return new Promise((resolve) => {
      wx.showModal({
        title: "补发给学生",
        content: "输入学生姓名或账号，多个用逗号或换行分隔。",
        editable: true,
        placeholderText: "例如：李四，lisi",
        confirmText: "补发",
        confirmColor: "#087ea4",
        success: resolve,
      });
    });
  },

  async retargetAssignment(event) {
    const id = Number(event.currentTarget.dataset.id);
    const result = await this.promptRetargetStudents();
    if (!result.confirm) return;

    const tokens = splitStudentTokens(result.content);
    if (!tokens.length) {
      wx.showToast({ icon: "none", title: "请输入学生姓名或账号" });
      return;
    }

    const { api } = getApp().globalData;
    try {
      const students = await this.loadStudents();
      const matched = resolveRetargetStudentIds(students, tokens);
      if (matched.missing.length) {
        wx.showToast({ icon: "none", title: `未找到：${matched.missing[0]}` });
        return;
      }
      if (matched.ambiguous.length) {
        wx.showToast({ icon: "none", title: `${matched.ambiguous[0]} 同名，请输入账号` });
        return;
      }
      if (!matched.ids.length) {
        wx.showToast({ icon: "none", title: "请选择要补发的学生" });
        return;
      }

      const response = await api.request({
        path: `/api/admin/assignments/${id}/targets`,
        method: "POST",
        data: { studentIds: matched.ids },
        header: JSON_HEADER,
      });
      const added = Number(response.added || 0);
      wx.showToast({
        icon: "none",
        title: added > 0 ? `已补发 ${added} 人` : "学生已在名单中",
      });
      await this.load();
    } catch (error) {
      wx.showToast({ icon: "none", title: error.message });
    }
  },

  changeState(event) {
    const { id, action } = event.currentTarget.dataset;
    if (action === "edit") {
      wx.navigateTo({ url: `/pages/admin/compose/compose?id=${id}` });
      return;
    }
    if (action === "retarget") {
      return this.retargetAssignment(event);
    }
    if (action === "delete") {
      this.deleteArchived(event);
      return;
    }
    const run = async () => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/assignments/${id}/state`,
          method: "PATCH",
          data: { action },
          header: JSON_HEADER,
        });
        await this.load();
      } catch (error) {
        wx.showToast({ icon: "none", title: error.message });
      }
    };
    wx.showModal({
      title: CONFIRM_TEXTS[action] || "确定执行该操作吗？",
      confirmText: "确定",
      confirmColor: action === "archive" || action === "withdraw" ? "#be3f4b" : "#087ea4",
      success: (result) => {
        if (result.confirm) run();
      },
    });
  },

  deleteArchived(event) {
    const id = event.currentTarget.dataset.id;
    const run = async () => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/assignments/${id}`,
          method: "DELETE",
          data: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
          header: JSON_HEADER,
        });
        wx.showToast({ icon: "success", title: "已删除" });
        await this.load();
      } catch (error) {
        wx.showToast({ icon: "none", title: error.message });
      }
    };
    wx.showModal({
      title: "确定永久删除这项归档任务吗？",
      confirmText: "继续",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (!result.confirm) return;
        wx.showModal({
          title: "任务、提交记录和全部图片都会永久删除，无法恢复。请再次确认。",
          confirmText: "永久删除",
          confirmColor: "#be3f4b",
          success: (again) => {
            if (again.confirm) run();
          },
        });
      },
    });
  },

  startEditDue(event) {
    const id = Number(event.currentTarget.dataset.id);
    const assignment = this.data.assignments.find((item) => item.id === id);
    if (!assignment) return;
    const parts = beijingParts(assignment.dueAt);
    this.setData({ editingId: id, editDate: parts.date, editTime: parts.time });
  },

  onEditDate(event) {
    this.setData({ editDate: event.detail.value });
  },

  onEditTime(event) {
    this.setData({ editTime: event.detail.value });
  },

  cancelEditDue() {
    this.setData({ editingId: null });
  },

  async saveDue() {
    if (!this.data.editDate) {
      this.setData({ error: "请选择完成时间" });
      return;
    }
    const { api } = getApp().globalData;
    try {
      await api.request({
        path: `/api/admin/assignments/${this.data.editingId}`,
        method: "PATCH",
        data: { dueAt: pickerToIso(this.data.editDate, this.data.editTime) },
        header: JSON_HEADER,
      });
      this.setData({ editingId: null, error: "" });
      wx.showToast({ icon: "none", title: "完成时间已更新" });
      await this.load();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },
});
