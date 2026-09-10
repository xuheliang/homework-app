const { ensureAdminSession } = require("../../../utils/admin-guard");
const { buildMultipart } = require("../../../utils/images");
const { countdownText, formatBytes, summarizeRosterPreview } = require("../../../utils/admin-format");

const JSON_HEADER = { "content-type": "application/json" };
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MIME_BY_EXTENSION = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv",
};

function readFile(wx, filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({ filePath, success: ({ data }) => resolve(data), fail: reject });
  });
}

function requestBinary(wx, options) {
  return new Promise((resolve, reject) => {
    wx.request({ ...options, success: resolve, fail: reject });
  });
}

Page({
  data: {
    classes: [],
    classNames: [],
    classIndex: 0,
    file: null,
    uploading: false,
    preview: null,
    summary: null,
    countdown: "",
    committing: false,
    loading: true,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    if (!this.classesLoaded) {
      this.classesLoaded = true;
      this.loadClasses();
    }
  },

  onUnload() {
    this.clearCountdown();
  },

  async loadClasses() {
    const { api } = getApp().globalData;
    this.setData({ loading: true, error: "" });
    try {
      const result = await api.request({ path: "/api/admin/classes" });
      this.setData({
        classes: result.classes || [],
        classNames: (result.classes || []).map((item) => item.name),
        loading: false,
      });
    } catch (error) {
      this.setData({ loading: false, error: error.message });
    }
  },

  onClassChange(event) {
    // 预览绑定在生成时的班级上，换班级后旧预览作废。
    this.resetPreview();
    this.setData({ classIndex: Number(event.detail.value) });
  },

  chooseFile() {
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ["xlsx", "csv"],
      success: (result) => {
        const picked = result.tempFiles && result.tempFiles[0];
        if (!picked) return;
        const name = String(picked.name || "名单文件");
        const extension = name.split(".").pop().toLowerCase();
        if (!MIME_BY_EXTENSION[extension]) {
          this.setData({ error: "只支持 .xlsx 或 .csv 文件" });
          return;
        }
        if (picked.size > MAX_FILE_BYTES) {
          this.setData({ error: "文件超过 2MB，请拆分名单后重试" });
          return;
        }
        this.resetPreview();
        this.setData({
          file: { name, path: picked.path, size: picked.size, sizeText: formatBytes(picked.size) },
          error: "",
        });
      },
    });
  },

  resetPreview() {
    this.clearCountdown();
    this.setData({ preview: null, summary: null, countdown: "" });
  },

  async uploadPreview() {
    const file = this.data.file;
    const classroom = this.data.classes[this.data.classIndex];
    if (!classroom) {
      this.setData({ error: "请先在「班级」页新建班级" });
      return;
    }
    if (!file) {
      this.setData({ error: "请先选择名单文件" });
      return;
    }
    const { apiBaseUrl, session } = getApp().globalData;
    this.setData({ uploading: true, error: "" });
    try {
      const extension = file.name.split(".").pop().toLowerCase();
      const multipart = buildMultipart({
        fields: { classId: String(classroom.id) },
        files: [{
          name: "file",
          filename: file.name,
          contentType: MIME_BY_EXTENSION[extension] || "application/octet-stream",
          data: await readFile(wx, file.path),
        }],
      });
      const response = await requestBinary(wx, {
        url: `${String(apiBaseUrl).replace(/\/+$/, "")}/api/admin/student-imports/preview`,
        method: "POST",
        data: multipart.body,
        header: { ...session.authorizationHeader(), "content-type": multipart.contentType },
      });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error((response.data && response.data.error) || "预览失败，请重试");
      }
      this.setData({
        uploading: false,
        preview: response.data,
        summary: summarizeRosterPreview(response.data.preview),
        countdown: countdownText(response.data.expiresAt),
      });
      this.startCountdown(response.data.expiresAt);
    } catch (error) {
      this.setData({ uploading: false, error: error.message });
    }
  },

  startCountdown(expiresAt) {
    this.clearCountdown();
    this.countdownTimer = setInterval(() => {
      const text = countdownText(expiresAt);
      this.setData({ countdown: text });
      if (text === "已过期") this.clearCountdown();
    }, 10_000);
  },

  clearCountdown() {
    if (this.countdownTimer) {
      clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  },

  async commit() {
    if (!this.data.summary || !this.data.summary.canCommit || this.data.committing) return;
    const { api } = getApp().globalData;
    this.setData({ committing: true, error: "" });
    try {
      const result = await api.request({
        path: "/api/admin/student-imports/commit",
        method: "POST",
        data: { token: this.data.preview.token },
        header: JSON_HEADER,
      });
      wx.showToast({ icon: "none", title: `成功导入 ${result.added} 人，跳过 ${result.skipped} 人` });
      this.setData({ file: null, committing: false });
      this.resetPreview();
      setTimeout(() => wx.navigateBack(), 900);
    } catch (error) {
      this.setData({ committing: false });
      if (error.status === 404) {
        this.setData({ file: null });
        this.resetPreview();
        this.setData({ error: "导入预览不存在或已过期，请重新预览" });
      } else {
        this.setData({ error: error.message });
      }
    }
  },
});
