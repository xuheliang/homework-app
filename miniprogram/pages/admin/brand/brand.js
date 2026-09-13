const { ensureAdminSession } = require("../../../utils/admin-guard");
const { buildMultipart, readFile, compressImage, requestBinary } = require("../../../utils/images");

const JSON_HEADER = { "content-type": "application/json" };

// 品牌展示页配置：控制登录页「邹邹作业栏」是否可点击，以及点进去展示的文案和图片。
Page({
  data: {
    loading: true,
    saving: false,
    uploading: false,
    enabled: false,
    text: "",
    imagePath: "",
    hasImage: false,
    error: "",
  },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
    this.load();
  },

  resolveImage(imageUrl) {
    if (!imageUrl) return Promise.resolve("");
    // imageUrl 自带 ?v=updatedAt，图片更换即换缓存键。
    const version = (String(imageUrl).match(/[?&]v=(\d+)/) || [])[1] || "0";
    return getApp().globalData.api.downloadImage({ path: imageUrl, cacheKey: `brand_${version}` });
  },

  async load() {
    this.setData({ loading: true, error: "" });
    try {
      const config = await getApp().globalData.api.request({ path: "/api/brand-landing", auth: false });
      const imagePath = await this.resolveImage(config.imageUrl);
      this.setData({
        loading: false,
        enabled: config.enabled === true,
        text: config.text || "",
        hasImage: Boolean(config.imageUrl),
        imagePath,
      });
    } catch (error) {
      this.setData({ loading: false, error: error.message || "加载失败，请稍后重试" });
    }
  },

  toggleEnabled(event) {
    this.setData({ enabled: event.detail.value });
  },

  updateText(event) {
    this.setData({ text: event.detail.value });
  },

  async chooseImage() {
    if (this.data.uploading) return;
    const picked = await new Promise((resolve) => {
      wx.chooseMedia({
        count: 1,
        mediaType: ["image"],
        sizeType: ["compressed"],
        success: (result) => resolve(result.tempFiles[0]),
        fail: () => resolve(null),
      });
    });
    if (!picked) return;
    this.setData({ uploading: true, error: "" });
    try {
      const { apiBaseUrl, session } = getApp().globalData;
      const compressed = await compressImage(wx, picked.tempFilePath, 82);
      const data = await readFile(wx, compressed);
      if (data.byteLength > 8 * 1024 * 1024) throw new Error("图片不能超过 8 MiB");
      const multipart = buildMultipart({
        files: [{ name: "file", filename: "brand.jpg", contentType: "image/jpeg", data }],
      });
      const response = await requestBinary(wx, {
        url: `${String(apiBaseUrl).replace(/\/+$/, "")}/api/admin/brand-landing/image`,
        method: "POST",
        data: multipart.body,
        header: { ...session.authorizationHeader(), "content-type": multipart.contentType },
      });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw new Error((response.data && response.data.error) || "图片上传失败，请重试");
      }
      const config = response.data.brandLanding;
      const imagePath = await this.resolveImage(config.imageUrl);
      this.setData({ hasImage: Boolean(config.imageUrl), imagePath });
      wx.showToast({ title: "图片已更新", icon: "success" });
    } catch (error) {
      this.setData({ error: error.message || "图片上传失败，请重试" });
    } finally {
      this.setData({ uploading: false });
    }
  },

  removeImage() {
    wx.showModal({
      title: "删除品牌图片？",
      content: "删除后展示页只保留文案。",
      confirmText: "删除",
      confirmColor: "#be3f4b",
      success: async (result) => {
        if (!result.confirm) return;
        try {
          await getApp().globalData.api.request({
            path: "/api/admin/brand-landing/image",
            method: "DELETE",
          });
          this.setData({ hasImage: false, imagePath: "" });
          wx.showToast({ title: "已删除", icon: "success" });
        } catch (error) {
          this.setData({ error: error.message });
        }
      },
    });
  },

  async save() {
    if (this.data.saving) return;
    this.setData({ saving: true, error: "" });
    try {
      await getApp().globalData.api.request({
        path: "/api/admin/brand-landing",
        method: "PUT",
        data: { enabled: this.data.enabled, text: this.data.text.trim() },
        header: JSON_HEADER,
      });
      wx.showToast({ title: "已保存", icon: "success" });
    } catch (error) {
      this.setData({ error: error.message });
    } finally {
      this.setData({ saving: false });
    }
  },

  preview() {
    wx.navigateTo({ url: "/pages/brand/brand" });
  },
});
