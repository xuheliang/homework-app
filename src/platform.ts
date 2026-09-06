export interface CloudBaseDatabase {
  readonly kind: "cloudbase";
  call<T>(operation: string, payload?: Record<string, unknown>): Promise<T>;
}

export type HomeworkDatabase = D1Database | CloudBaseDatabase;

export interface HomeworkImageStore {
  put(key: string, value: ArrayBuffer): Promise<void>;
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  delete(key: string): Promise<void>;
  signedUrls?(keys: string[], expiresInSeconds: number): Promise<Map<string, string>>;
}

export interface HomeworkEnvironment {
  DB: HomeworkDatabase;
  SUBMISSIONS: HomeworkImageStore;
  ASSETS: Pick<Fetcher, "fetch">;
  ADMIN_PASSWORD: string;
  APP_TIME_ZONE: string;
}

export function isCloudBaseDatabase(database: HomeworkDatabase): database is CloudBaseDatabase {
  return "kind" in database && database.kind === "cloudbase";
}
