import cloudbase from "@cloudbase/js-sdk";
import type { HomeworkEnvironment } from "../platform";
import { createCloudBaseDatabase, type CloudBaseRpcClient } from "./database";
import { createCloudBaseStorage, type CloudBaseStorageClient } from "./storage";

interface CloudBaseRuntimeApp {
  rdb(): CloudBaseRpcClient;
  storage: CloudBaseStorageClient;
}

function invocationEnvironment(context: unknown): Record<string, string> {
  if (!context || typeof context !== "object") return {};
  const value = context as Record<string, unknown>;
  if (typeof value.environment === "string") {
    try {
      const parsed = JSON.parse(value.environment);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.fromEntries(Object.entries(parsed)
          .filter((entry): entry is [string, string] => typeof entry[1] === "string"));
      }
    } catch {
      return {};
    }
  }
  if (typeof value.environ !== "string") return {};
  const result: Record<string, string> = {};
  for (const entry of value.environ.split(";")) {
    const separator = entry.indexOf("=");
    if (separator > 0) result[entry.slice(0, separator)] = entry.slice(separator + 1);
  }
  return result;
}

export function createCloudBaseEnvironment(context?: unknown): HomeworkEnvironment {
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) throw new Error("ADMIN_PASSWORD is required");
  const rpcSecret = process.env.RPC_SECRET;
  if (!rpcSecret || rpcSecret.length < 32) throw new Error("RPC_SECRET is required");

  // CloudBase Event functions put short-lived credentials in the invocation's
  // serialized environment. The SDK only auto-reads process.env, so pass the
  // per-invocation values explicitly and never cache the resulting SDK client.
  const runtime = invocationEnvironment(context);
  const secretId = runtime.TENCENTCLOUD_SECRETID;
  const secretKey = runtime.TENCENTCLOUD_SECRETKEY;
  const sessionToken = runtime.TENCENTCLOUD_SESSIONTOKEN;
  const accessKey = runtime.CLOUDBASE_APIKEY || process.env.CLOUDBASE_APIKEY;
  const sdkConfig = {
    context,
    ...(runtime.SCF_NAMESPACE || runtime.TCB_ENV
      ? { env: runtime.SCF_NAMESPACE || runtime.TCB_ENV }
      : {}),
    ...(accessKey ? { accessKey } : {}),
    ...(secretId && secretKey
      ? {
          auth: {
            secretId,
            secretKey,
            sessionToken: sessionToken || "",
            secretType: sessionToken ? "SESSION_SECRET" : "SECRET",
          },
        }
      : {}),
  };
  const app = cloudbase.init(sdkConfig as never) as unknown as CloudBaseRuntimeApp;

  return {
    DB: createCloudBaseDatabase(app.rdb(), rpcSecret),
    SUBMISSIONS: createCloudBaseStorage(app.storage),
    ASSETS: {
      fetch: async () => new Response("Not Found", { status: 404 }),
    },
    ADMIN_PASSWORD: adminPassword,
    APP_TIME_ZONE: process.env.APP_TIME_ZONE || "Asia/Shanghai",
  };
}
