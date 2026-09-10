const { ensureAdminSession } = require("../../../utils/admin-guard");

Page({
  data: { loading: true, error: "" },

  onShow() {
    if (!ensureAdminSession(getApp().globalData.session)) return;
  },
});
