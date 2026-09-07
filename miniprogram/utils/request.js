class ApiClientError extends Error {
  constructor(message, status = 0, data = null) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.data = data;
  }
}

function normalizeApiError(value) {
  if (value && typeof value.statusCode === "number") {
    const message = value.data && typeof value.data.error === "string"
      ? value.data.error
      : `请求失败（${value.statusCode}）`;
    return new ApiClientError(message, value.statusCode, value.data);
  }
  if (value instanceof ApiClientError) return value;
  return new ApiClientError("网络连接失败，请稍后重试");
}

function createApiClient({ wx, baseUrl, session }) {
  const root = String(baseUrl || "").replace(/\/+$/, "");
  function rejectSession() {
    session.clear();
    wx.reLaunch({ url: "/pages/login/login" });
  }
  return {
    request({ path, method = "GET", data, header = {}, auth = true }) {
      return new Promise((resolve, reject) => {
        wx.request({
          url: `${root}${path}`,
          method,
          data,
          header: { ...(auth ? session.authorizationHeader() : {}), ...header },
          success(response) {
            if (response.statusCode >= 200 && response.statusCode < 300) {
              resolve(response.data);
              return;
            }
            if (response.statusCode === 401 && auth) rejectSession();
            reject(normalizeApiError(response));
          },
          fail(error) {
            reject(normalizeApiError(error));
          },
        });
      });
    },
  };
}

module.exports = { ApiClientError, normalizeApiError, createApiClient };
