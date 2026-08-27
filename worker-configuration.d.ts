interface Env {
  DB: D1Database;
  SUBMISSIONS: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_PASSWORD: string;
  APP_TIME_ZONE: string;
  TEST_MIGRATIONS?: D1Migration[];
}
