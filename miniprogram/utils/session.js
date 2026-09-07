const TOKEN_KEY = "homework_session_token";
const USER_KEY = "homework_session_user";

function createSessionStore(wx) {
  return {
    token() {
      const value = wx.getStorageSync(TOKEN_KEY);
      return typeof value === "string" ? value : "";
    },
    user() {
      const value = wx.getStorageSync(USER_KEY);
      return value && typeof value === "object" ? value : null;
    },
    save(value) {
      wx.setStorageSync(TOKEN_KEY, value.sessionToken);
      wx.setStorageSync(USER_KEY, value.user);
    },
    clear() {
      wx.removeStorageSync(TOKEN_KEY);
      wx.removeStorageSync(USER_KEY);
    },
    authorizationHeader() {
      const token = this.token();
      return token ? { authorization: `Bearer ${token}` } : {};
    },
  };
}

module.exports = { TOKEN_KEY, USER_KEY, createSessionStore };
