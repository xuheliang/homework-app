import cloudbase from "@cloudbase/js-sdk";
import type { HomeworkEnvironment } from "../platform";
import { createCloudBaseDatabase, type CloudBaseRpcClient } from "./database";
import { createCloudBaseStorage, type CloudBaseStorageClient } from "./storage";

interface CloudBaseRuntimeApp {
  rdb(): CloudBaseRpcClient;
  storage: CloudBaseStorageClient;
}

let environment: HomeworkEnvironment | undefined;

export function createCloudBaseEnvironment(): HomeworkEnvironment {
  if (environment) return environment;
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminPassword) throw new Error("ADMIN_PASSWORD is required");

  const app = cloudbase.init({}) as unknown as CloudBaseRuntimeApp;

  environment = {
    DB: createCloudBaseDatabase(app.rdb()),
    SUBMISSIONS: createCloudBaseStorage(app.storage),
    ASSETS: {
      fetch: async () => new Response("Not Found", { status: 404 }),
    },
    ADMIN_PASSWORD: adminPassword,
    APP_TIME_ZONE: process.env.APP_TIME_ZONE || "Asia/Shanghai",
  };
  return environment;
}
