const ADMIN_HOME = "/pages/admin/home/home";

// 管理员页统一入口守卫：无登录回登录页，学生身份回学生首页。
function ensureAdminSession(session) {
  if (!session.token()) {
    wx.reLaunch({ url: "/pages/login/login" });
    return false;
  }
  if ((session.user() || {}).role !== "admin") {
    wx.switchTab({ url: "/pages/assignments/assignments" });
    return false;
  }
  return true;
}

// 学生页统一入口守卫：管理员带着会话误入时送回管理端首页。
function ensureStudentSession(session) {
  if (!session.token()) {
    wx.reLaunch({ url: "/pages/login/login" });
    return false;
  }
  if ((session.user() || {}).role === "admin") {
    wx.reLaunch({ url: ADMIN_HOME });
    return false;
  }
  return true;
}

module.exports = { ensureAdminSession, ensureStudentSession };
