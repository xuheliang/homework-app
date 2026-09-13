const { ensureAdminSession } = require("../../../utils/admin-guard");

const JSON_HEADER = { "content-type": "application/json" };

function normalizeClassFilter(value) {
  if (value === "all" || value === "unassigned") return value;
  const classId = Number(value);
  return Number.isInteger(classId) && classId > 0 ? classId : "all";
}

Page({
  data: {
    classes: [],
    unassignedCount: 0,
    classOptions: ["未分组"],
    activeClassId: "all",
    students: [],
    visibleStudents: [],
    query: "",
    className: "",
    addNames: "",
    expandedId: null,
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
      const [classResult, studentResult] = await Promise.all([
        api.request({ path: "/api/admin/classes" }),
        api.request({ path: "/api/admin/students" }),
      ]);
      this.setData({
        classes: classResult.classes || [],
        unassignedCount: classResult.unassignedCount || 0,
        students: studentResult.students || [],
        loading: false,
      });
      this.applyFilter();
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  applyFilter() {
    const { students, classes, activeClassId, query } = this.data;
    const keyword = query.trim().toLowerCase();
    const nameById = new Map(classes.map((item) => [item.id, item.name]));
    const options = ["未分组"].concat(classes.map((item) => item.name));
    const visible = [];
    for (const student of students) {
      if (activeClassId === "unassigned" && student.classId !== null) continue;
      if (activeClassId !== "all" && activeClassId !== "unassigned" && student.classId !== activeClassId) continue;
      if (keyword
        && !String(student.displayName).toLowerCase().includes(keyword)
        && !String(student.loginName).toLowerCase().includes(keyword)) continue;
      const label = student.classId === null
        ? "未分组"
        : nameById.get(student.classId) || "未知班级";
      const classIndex = student.classId === null
        ? 0
        : Math.max(0, options.indexOf(nameById.get(student.classId)));
      visible.push({ ...student, classLabel: label, classIndex });
    }
    this.setData({ classOptions: options, visibleStudents: visible });
  },

  changeFilter(event) {
    this.setData({ activeClassId: normalizeClassFilter(event.currentTarget.dataset.key) });
    this.applyFilter();
  },

  onQueryInput(event) {
    this.setData({ query: event.detail.value });
    this.applyFilter();
  },

  onClassNameInput(event) {
    this.setData({ className: event.detail.value, error: "" });
  },

  onAddNamesInput(event) {
    this.setData({ addNames: event.detail.value, error: "" });
  },

  async createClass() {
    const name = this.data.className.trim();
    if (!name) {
      this.setData({ error: "请输入班级名称" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ error: "" });
    try {
      await api.request({
        path: "/api/admin/classes",
        method: "POST",
        data: { name },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "success", title: "班级已创建" });
      this.setData({ className: "" });
      await this.load();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },

  renameClass(event) {
    const classId = Number(event.currentTarget.dataset.id);
    const current = String(event.currentTarget.dataset.name || "");
    const run = async (name) => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/classes/${classId}`,
          method: "PATCH",
          data: { name },
          header: JSON_HEADER,
        });
        await this.load();
      } catch (error) {
        this.setData({ error: error.message });
      }
    };
    wx.showModal({
      title: "重命名班级",
      editable: true,
      placeholderText: "新的班级名称",
      content: current,
      success: (result) => {
        if (!result.confirm) return;
        const name = String(result.content || "").trim();
        if (!name || name === current) return;
        run(name);
      },
    });
  },

  removeClass(event) {
    const classId = Number(event.currentTarget.dataset.id);
    const name = String(event.currentTarget.dataset.name || "");
    const run = async () => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/classes/${classId}`,
          method: "DELETE",
          data: JSON.stringify({ confirm: "DELETE_CLASS" }),
          header: JSON_HEADER,
        });
        if (this.data.activeClassId === classId) this.setData({ activeClassId: "all" });
        wx.showToast({ icon: "success", title: "班级已删除" });
        await this.load();
      } catch (error) {
        this.setData({ error: error.message });
      }
    };
    wx.showModal({
      title: `删除“${name}”`,
      content: "班内学生会移到未分组，历史作业不受影响。",
      confirmText: "删除",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (result.confirm) run();
      },
    });
  },

  toggleExpand(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    this.setData({ expandedId: this.data.expandedId === studentId ? null : studentId });
  },

  async onClassPicked(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const index = Number(event.detail.value);
    const classId = index === 0 ? null : this.data.classes[index - 1].id;
    const { api } = getApp().globalData;
    try {
      await api.request({
        path: `/api/admin/students/${studentId}/class`,
        method: "PATCH",
        data: { classId },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "none", title: "只影响之后发布的作业" });
      await this.load();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },

  resetPassword(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const name = String(event.currentTarget.dataset.name || "");
    const run = async () => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/students/${studentId}/reset-password`,
          method: "POST",
          data: { confirm: "RESET_STUDENT_PASSWORD" },
          header: JSON_HEADER,
        });
        wx.showToast({ icon: "success", title: "密码已重置为 1234" });
      } catch (error) {
        this.setData({ error: error.message });
      }
    };
    wx.showModal({
      title: `重置“${name}”的密码`,
      content: "密码将重置为 1234，该学生当前所有登录都会退出。",
      confirmText: "重置",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (result.confirm) run();
      },
    });
  },

  removeStudent(event) {
    const studentId = Number(event.currentTarget.dataset.id);
    const name = String(event.currentTarget.dataset.name || "");
    const run = async () => {
      const { api } = getApp().globalData;
      try {
        await api.request({
          path: `/api/admin/students/${studentId}`,
          method: "DELETE",
        });
        wx.showToast({ icon: "success", title: "学生已移除" });
        await this.load();
      } catch (error) {
        this.setData({ error: error.message });
      }
    };
    wx.showModal({
      title: `移除“${name}”`,
      content: "该学生的提交记录和图片也会一并删除。",
      confirmText: "移除",
      confirmColor: "#be3f4b",
      success: (result) => {
        if (result.confirm) run();
      },
    });
  },

  async addStudents() {
    const names = this.data.addNames
      .split(/[\n,，]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!names.length) {
      this.setData({ error: "请至少输入一个姓名" });
      return;
    }
    const { api } = getApp().globalData;
    this.setData({ error: "" });
    try {
      const result = await api.request({
        path: "/api/admin/students",
        method: "POST",
        data: { names },
        header: JSON_HEADER,
      });
      const skipped = (result.duplicates || []).length;
      wx.showToast({
        icon: "none",
        title: skipped ? `新增 ${result.added} 人，跳过 ${skipped} 个重复姓名` : `已添加 ${result.added} 名学生`,
      });
      this.setData({ addNames: "" });
      await this.load();
    } catch (error) {
      this.setData({ error: error.message });
    }
  },

  goImport() {
    wx.navigateTo({ url: "/pages/admin/import/import" });
  },
});
