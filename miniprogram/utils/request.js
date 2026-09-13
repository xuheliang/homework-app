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

function imageExtension(headers = {}) {
  const contentType = String(headers["content-type"] || headers["Content-Type"] || "").toLowerCase();
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  if (contentType.includes("gif")) return "gif";
  return "jpg";
}

// 附件（PDF 等）的落地扩展名：优先取原始文件名后缀，兜底看响应头。
function attachmentExtension(headers = {}, fileName = "") {
  const name = String(fileName);
  const fromName = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  if (/^[a-z0-9]{1,8}$/.test(fromName)) return fromName;
  const contentType = String(headers["content-type"] || headers["Content-Type"] || "").toLowerCase();
  if (contentType.includes("pdf")) return "pdf";
  return imageExtension(headers);
}

function writeImage(wx, filePath, data) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().writeFile({ filePath, data, success: () => resolve(filePath), fail: reject });
  });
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
    downloadImage({ path, cacheKey }) {
      return new Promise((resolve, reject) => {
        // 图片内容按随机键生成、不可变，命中本地缓存就直接复用，避免每次打开都重新下载。
        const storeKey = `imgcache_${String(cacheKey).replace(/[^A-Za-z0-9_-]/g, "_")}`;
        const cached = cacheKey ? wx.getStorageSync(storeKey) : "";
        if (cached) {
          const fsm = wx.getFileSystemManager();
          try {
            fsm.accessSync(cached);
            try {
              // 0 字节坏缓存会令预览失败还反复复用；能取到大小时校验非空，坏则清掉重下。
              if (fsm.statSync(cached).size === 0) wx.removeStorageSync(storeKey);
              else { resolve(cached); return; }
            } catch (_) {
              resolve(cached);
              return;
            }
          } catch (_) {
            wx.removeStorageSync(storeKey);
          }
        }
        wx.request({
          url: path.startsWith("https://") ? path : `${root}${path}`,
          method: "GET",
          responseType: "arraybuffer",
          header: session.authorizationHeader(),
          async success(response) {
            if (response.statusCode < 200 || response.statusCode >= 300) {
              if (response.statusCode === 401) rejectSession();
              reject(normalizeApiError(response));
              return;
            }
            try {
              const safeKey = String(cacheKey).replace(/[^A-Za-z0-9_-]/g, "_");
              // 对象偶发最终一致性会回空体；落到空文件会坏缓存并令预览失败，直接拒绝不缓存。
              if (!response.data || response.data.byteLength === 0) {
                reject(normalizeApiError({ errMsg: "图片内容为空，请稍后重试" }));
                return;
              }
              const filePath = `${wx.env.USER_DATA_PATH}/${safeKey}.${imageExtension(response.header)}`;
              const saved = await writeImage(wx, filePath, response.data);
              if (cacheKey) wx.setStorageSync(storeKey, saved);
              resolve(saved);
            } catch (error) {
              reject(normalizeApiError(error));
            }
          },
          fail(error) {
            reject(normalizeApiError(error));
          },
        });
      });
    },
    // 通用文件下载（PDF 等作业附件）：与 downloadImage 同一缓存模式。
    downloadFile({ path, cacheKey, fileName = "" }) {
      return new Promise((resolve, reject) => {
        const storeKey = `filecache_${String(cacheKey).replace(/[^A-Za-z0-9_-]/g, "_")}`;
        const cached = cacheKey ? wx.getStorageSync(storeKey) : "";
        if (cached) {
          const fsm = wx.getFileSystemManager();
          try {
            fsm.accessSync(cached);
            try {
              // 0 字节坏缓存会令打开失败还反复复用；能取到大小时校验非空，坏则清掉重下。
              if (fsm.statSync(cached).size === 0) wx.removeStorageSync(storeKey);
              else { resolve(cached); return; }
            } catch (_) {
              resolve(cached);
              return;
            }
          } catch (_) {
            wx.removeStorageSync(storeKey);
          }
        }
        wx.request({
          url: path.startsWith("https://") ? path : `${root}${path}`,
          method: "GET",
          responseType: "arraybuffer",
          header: session.authorizationHeader(),
          async success(response) {
            if (response.statusCode < 200 || response.statusCode >= 300) {
              if (response.statusCode === 401) rejectSession();
              reject(normalizeApiError(response));
              return;
            }
            try {
              const safeKey = String(cacheKey).replace(/[^A-Za-z0-9_-]/g, "_");
              // 对象偶发最终一致性会回空体；落到空 PDF 会令 wx.openDocument 失败并坏缓存，直接拒绝不缓存。
              if (!response.data || response.data.byteLength === 0) {
                reject(normalizeApiError({ errMsg: "附件内容为空，请稍后重试" }));
                return;
              }
              const extension = attachmentExtension(response.header, fileName);
              const filePath = `${wx.env.USER_DATA_PATH}/${safeKey}.${extension}`;
              const saved = await writeImage(wx, filePath, response.data);
              if (cacheKey) wx.setStorageSync(storeKey, saved);
              resolve(saved);
            } catch (error) {
              reject(normalizeApiError(error));
            }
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
