interface Env {
  DB: D1Database;
  SUBMISSIONS: KVNamespace;
  ASSETS: Fetcher;
  ADMIN_PASSWORD: string;
  APP_TIME_ZONE: string;
  TEST_MIGRATIONS?: D1Migration[];
}
