import { beforeEach, describe, expect, it, vi } from "vitest";

const cloudbaseMock = vi.hoisted(() => {
  const bucket = {
    upload: vi.fn(),
    download: vi.fn(),
    remove: vi.fn(),
  };
  const app = {
    rdb: vi.fn(() => ({ call: vi.fn() })),
    storage: { from: vi.fn(() => bucket) },
  };
  return {
    app,
    init: vi.fn(() => app),
  };
});

vi.mock("@cloudbase/js-sdk", () => ({
  default: { init: cloudbaseMock.init },
}));

import { createCloudBaseEnvironment } from "../src/cloudbase/runtime";

describe("CloudBase runtime credentials", () => {
  beforeEach(() => {
    cloudbaseMock.init.mockClear();
    process.env.ADMIN_PASSWORD = "test-password";
    process.env.RPC_SECRET = "x".repeat(64);
    delete process.env.CLOUDBASE_APIKEY;
  });

  it("passes each invocation context to the SDK instead of caching temporary credentials", () => {
    const firstContext = {
      environment: JSON.stringify({
        SCF_NAMESPACE: "homeapp-test",
        TENCENTCLOUD_SECRETID: "first-id",
        TENCENTCLOUD_SECRETKEY: "first-key",
        TENCENTCLOUD_SESSIONTOKEN: "first-token",
        CLOUDBASE_APIKEY: "first-api-key",
      }),
    };
    const secondContext = {
      environment: JSON.stringify({
        SCF_NAMESPACE: "homeapp-test",
        TENCENTCLOUD_SECRETID: "second-id",
        TENCENTCLOUD_SECRETKEY: "second-key",
        TENCENTCLOUD_SESSIONTOKEN: "second-token",
        CLOUDBASE_APIKEY: "second-api-key",
      }),
    };

    const first = createCloudBaseEnvironment(firstContext);
    const second = createCloudBaseEnvironment(secondContext);

    expect(cloudbaseMock.init).toHaveBeenNthCalledWith(1, {
      context: firstContext,
      env: "homeapp-test",
      accessKey: "first-api-key",
      auth: {
        secretId: "first-id",
        secretKey: "first-key",
        sessionToken: "first-token",
        secretType: "SESSION_SECRET",
      },
    });
    expect(cloudbaseMock.init).toHaveBeenNthCalledWith(2, {
      context: secondContext,
      env: "homeapp-test",
      accessKey: "second-api-key",
      auth: {
        secretId: "second-id",
        secretKey: "second-key",
        sessionToken: "second-token",
        secretType: "SESSION_SECRET",
      },
    });
    expect(first).not.toBe(second);
  });
});
