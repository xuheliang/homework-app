const { apiBaseUrl } = require("./config");
const { createSessionStore } = require("./utils/session");
const { createApiClient } = require("./utils/request");

App({
  globalData: { apiBaseUrl, session: null, api: null },
  onLaunch() {
    const session = createSessionStore(wx);
    this.globalData.session = session;
    this.globalData.api = createApiClient({ wx, baseUrl: apiBaseUrl, session });
  },
});
