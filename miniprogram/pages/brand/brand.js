// 品牌落地页：登录页品牌名点进来的展示页，内容由管理员在「我的 → 品牌展示页」配置。
Page({
  data: { loading: true, error: "", text: "", imagePath: "" },

  onLoad() {
    this.load();
  },

  async load() {
    this.setData({ loading: true, error: "" });
    const { api } = getApp().globalData;
    try {
      const config = await api.request({ path: "/api/brand-landing", auth: false });
      let imagePath = "";
      if (config.imageUrl) {
        // imageUrl 自带 ?v=updatedAt，配置更新即换缓存键，不会读到旧图。
        const version = (String(config.imageUrl).match(/[?&]v=(\d+)/) || [])[1] || "0";
        imagePath = await api.downloadImage({ path: config.imageUrl, cacheKey: `brand_${version}` });
      }
      this.setData({ loading: false, text: config.text || "", imagePath });
    } catch (error) {
      this.setData({ loading: false, error: error.message || "加载失败，请稍后重试" });
    }
  },

  preview() {
    if (!this.data.imagePath) return;
    wx.previewImage({ urls: [this.data.imagePath] });
  },
});
