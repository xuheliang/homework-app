# CloudBase Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy the existing homework application to Tencent CloudBase without removing the working Cloudflare deployment, preserving teacher/student workflows, private multi-image submissions, assignment lifecycle actions, and cleanup behavior.

**Architecture:** Keep the browser UI and platform-neutral request handler. CloudBase static hosting serves `public/`; an HTTP cloud function bridges Node HTTP requests to the existing Fetch handler. A CloudBase-specific repository calls a single whitelisted PostgreSQL RPC dispatcher through `@cloudbase/js-sdk` so no database password or VPC TCP connection is required. A private PG-mode storage bucket replaces Workers KV, and a scheduled event function retries queued image deletion.

**Tech Stack:** TypeScript, Web Fetch API, Vitest, Cloudflare Workers (retained), Tencent CloudBase CLI 3.8+, Node.js 20 HTTP functions, `@cloudbase/js-sdk` 3.x, PostgreSQL/PostgREST RPC, CloudBase PG-mode storage, static hosting, HTTP gateway.

---

### Task 1: Introduce platform-neutral database and image-store contracts

**Files:**
- Create: `src/platform.ts`
- Modify: `src/auth.ts`
- Modify: `src/index.ts`
- Modify: `src/repository.ts`
- Modify: `src/image-store.ts`
- Modify: `worker-configuration.d.ts`
- Test: `test/platform-contract.test.ts`

- [ ] **Step 1: Write the failing contract test**

Add a test that constructs a structural `HomeworkEnvironment` with the existing D1/KV bindings and asserts the exported request handler accepts it. Add an image-store fake exposing only `put`, `get`, and `delete`, then exercise `putImagesWithRollback` and `getImage` through that interface.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run test/platform-contract.test.ts`

Expected: FAIL because `src/platform.ts` and `handleRequest` do not exist.

- [ ] **Step 3: Add the contracts and extract the handler**

Define the following public contracts:

```ts
export interface CloudBaseDatabase {
  readonly kind: "cloudbase";
  call<T>(operation: string, payload?: Record<string, unknown>): Promise<T>;
}

export type HomeworkDatabase = D1Database | CloudBaseDatabase;

export interface HomeworkImageStore {
  put(key: string, value: ArrayBuffer): Promise<void>;
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  delete(key: string): Promise<void>;
}

export interface HomeworkEnvironment {
  DB: HomeworkDatabase;
  SUBMISSIONS: HomeworkImageStore;
  ASSETS: Pick<Fetcher, "fetch">;
  ADMIN_PASSWORD: string;
  APP_TIME_ZONE: string;
}
```

Export `handleRequest(request, env)` from `src/index.ts`; keep the Worker default export delegating to it so the Cloudflare build and all existing tests remain valid.

- [ ] **Step 4: Run focused and full tests and verify GREEN**

Run: `npx vitest run test/platform-contract.test.ts && npm run test:all`

Expected: new test passes and existing 127 tests remain green.

- [ ] **Step 5: Commit**

```bash
git add src test worker-configuration.d.ts
git commit -m "refactor: add platform-neutral runtime contracts"
```

### Task 2: Add CloudBase repository dispatch without changing Worker behavior

**Files:**
- Create: `src/cloudbase/database.ts`
- Modify: `src/repository.ts`
- Modify: `src/auth.ts`
- Modify: `src/index.ts`
- Test: `test/cloudbase-database.test.ts`

- [ ] **Step 1: Write failing tests for RPC dispatch and errors**

Use a real fake implementing the small `rdb().rpc()` contract. Assert that:

```ts
await database.call("list_students")
```

invokes `rpc("homework_operation", { p_operation: "list_students", p_payload: {} })`, returns `data`, and throws a normalized error when the SDK returns `error`.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run test/cloudbase-database.test.ts`

Expected: FAIL because the CloudBase database adapter does not exist.

- [ ] **Step 3: Implement the adapter and repository branches**

Implement:

```ts
export function createCloudBaseDatabase(rdb: RdbClient): CloudBaseDatabase {
  return {
    kind: "cloudbase",
    async call<T>(operation, payload = {}) {
      const { data, error } = await rdb.rpc("homework_operation", {
        p_operation: operation,
        p_payload: payload,
      });
      if (error) throw new Error(`CloudBase database operation failed: ${error.message}`);
      return data as T;
    },
  };
}
```

Move the remaining direct session/student SQL from `auth.ts` and `index.ts` behind repository functions. At the top of each exported repository operation, dispatch to `CloudBaseDatabase.call()` when `kind === "cloudbase"`; otherwise run the unchanged D1 SQL path.

- [ ] **Step 4: Verify CloudBase dispatch and Worker regression coverage**

Run: `npx vitest run test/cloudbase-database.test.ts test/api.test.ts && npm run check`

Expected: all focused tests pass and TypeScript reports no errors.

- [ ] **Step 5: Commit**

```bash
git add src test
git commit -m "feat: add CloudBase database repository adapter"
```

### Task 3: Add the private CloudBase storage adapter and safe upload limit

**Files:**
- Create: `src/cloudbase/storage.ts`
- Modify: `src/image-store.ts`
- Modify: `src/index.ts`
- Modify: `public/image-tools.js`
- Modify: `public/app.js`
- Test: `test/cloudbase-storage.test.ts`
- Test: `test/image-tools.test.js`
- Test: `test/api.test.ts`

- [ ] **Step 1: Write failing storage and total-size tests**

Test that the adapter uploads an `ArrayBuffer` to the `homework-submissions` private bucket, downloads it back as an `ArrayBuffer`, removes one object, and surfaces SDK errors. Add frontend and API tests rejecting a group whose combined size exceeds 5 MiB while retaining the maximum of five images.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run test/cloudbase-storage.test.ts test/image-tools.test.js test/api.test.ts`

Expected: storage module is missing and the total-size cases are currently accepted.

- [ ] **Step 3: Implement storage translation and the 5 MiB group limit**

Wrap `app.storage.from("homework-submissions")` with the `HomeworkImageStore` interface. Convert upload input to `Blob`, convert downloaded `Blob` to `ArrayBuffer`, and throw on any SDK `error`. Add `MAX_TOTAL_IMAGE_BYTES = 5 * 1024 * 1024` to client and server validation so multipart uploads remain under the SCF synchronous 6 MiB request ceiling.

- [ ] **Step 4: Run focused and full tests and verify GREEN**

Run: `npx vitest run test/cloudbase-storage.test.ts test/image-tools.test.js test/api.test.ts && npm run test:all`

Expected: all storage and size-limit tests pass; existing behavior stays green.

- [ ] **Step 5: Commit**

```bash
git add src public test
git commit -m "feat: support private CloudBase submission storage"
```

### Task 4: Define the PostgreSQL schema, RPC dispatcher, and private bucket

**Files:**
- Create: `cloudbase/migrations/20260904000000_homework_schema.sql`
- Test: `test/cloudbase-migration.test.ts`

- [ ] **Step 1: Write the failing migration structure test**

Assert the migration creates all seven business tables, their foreign keys and indexes, a private `homework-submissions` bucket limited to approved image MIME types and 8 MiB per object, and a `homework_operation(text, jsonb)` function that contains only a fixed operation whitelist.

- [ ] **Step 2: Run the migration test and verify RED**

Run: `npx vitest run test/cloudbase-migration.test.ts`

Expected: FAIL because the CloudBase migration file does not exist.

- [ ] **Step 3: Write PostgreSQL schema and RPC operations**

Port the D1 schema using `SERIAL`, `BIGINT`, `CHECK`, cascading foreign keys, and PostgreSQL `ON CONFLICT DO NOTHING`. Implement `homework_operation` as `SECURITY INVOKER` with a fixed `CASE p_operation` covering:

```text
find_active_student, create_session, get_session, delete_session,
list_students, insert_students, delete_student, clear_students,
queued_image_keys, discard_referenced_queued_image_keys,
queue_image_deletion_keys, mark_image_deletes_succeeded,
mark_image_deletes_failed, create_assignment, list_admin_assignments,
list_student_assignments, assignment_status, update_assignment,
transition_assignment, delete_archived_assignment, target_assignment,
existing_submission, save_submission_with_images,
submission_by_id, submission_image_by_id
```

Each branch returns the same camelCase JSON shape currently produced by the D1 repository. Grant table/sequence access only to `service_role`; do not grant business-table access to `anon` or `authenticated`. Keep the function invoker-secured so an anonymous direct PostgREST call cannot bypass table permissions.

- [ ] **Step 4: Run migration structure and full local tests**

Run: `npx vitest run test/cloudbase-migration.test.ts && npm run test:all`

Expected: migration assertions and all application tests pass.

- [ ] **Step 5: Commit**

```bash
git add cloudbase test
git commit -m "feat: add CloudBase PostgreSQL schema and RPC"
```

### Task 5: Add Node HTTP/event entrypoints and deterministic builds

**Files:**
- Create: `src/cloudbase/runtime.ts`
- Create: `src/cloudbase/http-server.ts`
- Create: `src/cloudbase/cleanup-handler.ts`
- Create: `scripts/build-cloudbase.mjs`
- Create: `functions/homework-api/package.json`
- Create: `functions/homework-api/scf_bootstrap`
- Create: `functions/homework-cleanup/package.json`
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `.gitignore`
- Test: `test/cloudbase-http.test.ts`

- [ ] **Step 1: Write failing bridge tests**

Start the Node request adapter against a local HTTP server and verify method, URL, headers, cookies, JSON body, binary response, `Set-Cookie`, and error status are preserved when passing through `handleRequest`.

- [ ] **Step 2: Run the bridge test and verify RED**

Run: `npx vitest run test/cloudbase-http.test.ts`

Expected: FAIL because the CloudBase runtime and HTTP bridge do not exist.

- [ ] **Step 3: Implement runtime composition and builds**

Initialize `@cloudbase/js-sdk` with the environment ID already supplied by CloudBase, construct the RPC database and private storage adapters, and provide a 404 asset fallback for requests that should have been routed to static hosting. The HTTP function listens on `0.0.0.0:9000`; the cleanup event function calls `flushImageDeletionQueue`.

Add `esbuild` and `@cloudbase/js-sdk`, and generate deployable artifacts with:

```json
{
  "build:cloudbase": "node scripts/build-cloudbase.mjs",
  "check:cloudbase": "npm run build:cloudbase && test -f functions/homework-api/server.mjs"
}
```

Keep generated bundles ignored; include only function manifests and `scf_bootstrap`. Make `scf_bootstrap` executable and run `node server.mjs`.

- [ ] **Step 4: Verify bridge, build, typecheck, and regressions**

Run: `npx vitest run test/cloudbase-http.test.ts && npm run check && npm run check:cloudbase && npm run test:all`

Expected: all checks pass and both function artifacts are generated.

- [ ] **Step 5: Commit**

```bash
git add .gitignore package.json package-lock.json scripts src functions test
git commit -m "feat: add CloudBase function runtimes"
```

### Task 6: Add declarative CloudBase deployment configuration

**Files:**
- Create: `cloudbaserc.json`
- Create: `.env.cloudbase.example`
- Modify: `.gitignore`
- Modify: `README.md`
- Test: `test/cloudbase-config.test.ts`

- [ ] **Step 1: Write the failing config test**

Assert the configuration targets `homeapp-d4gmpaq7289e0c8a8`, runs PostgreSQL migrations first, deploys the public HTTP API function and scheduled cleanup function, uploads `public/` to static hosting, and routes `/api` to the HTTP function and `/` to hosting on the environment default domain.

- [ ] **Step 2: Run the config test and verify RED**

Run: `npx vitest run test/cloudbase-config.test.ts`

Expected: FAIL because `cloudbaserc.json` is missing.

- [ ] **Step 3: Write configuration and operator documentation**

Use CloudBase CLI config schema v2.1. Configure Node.js 20.19, 512 MB memory, 30 second timeout, public HTTP access, a 15-minute timer trigger for cleanup, a total gateway QPS ceiling suitable for fewer than 100 users, and static hosting at `/`. Reference `ADMIN_PASSWORD` only through an ignored deployment environment file; never commit it.

- [ ] **Step 4: Validate locally**

Run: `npm run build:cloudbase && npx -y -p @cloudbase/cli@latest tcb validate`

Expected: exit code 0 with database, functions, hosting, and gateway shown in the resource plan.

- [ ] **Step 5: Commit**

```bash
git add cloudbaserc.json .env.cloudbase.example .gitignore README.md test
git commit -m "build: configure CloudBase deployment"
```

### Task 7: Preview, deploy, and verify the Tencent environment

**Files:**
- Create (ignored): `.env.cloudbase`
- Modify only if a verified deployment issue requires it: CloudBase adapter/config files

- [ ] **Step 1: Run all local quality gates**

Run: `npm run check && npm run check:cloudbase && npm run test:all`

Expected: TypeScript clean; 127 existing tests plus new CloudBase tests all pass.

- [ ] **Step 2: Preview cloud changes without mutating resources**

Run: `npx -y -p @cloudbase/cli@latest tcb deploy --dry-run --env-id homeapp-d4gmpaq7289e0c8a8`

Expected: one PostgreSQL migration, two new functions, one hosting deployment, and two gateway routes; no unrelated deletions.

- [ ] **Step 3: Apply the deployment**

Run: `npx -y -p @cloudbase/cli@latest tcb deploy --env-id homeapp-d4gmpaq7289e0c8a8 --yes`

Expected: migration, functions, hosting, and gateway all reach a successful terminal state.

- [ ] **Step 4: Verify health and real browser workflows**

Check `/api/health`, then use the default CloudBase domain to verify: admin password login, adding `zhangsan` and `lisi`, creating a due-dated assignment, student login, 1–5 image submission, resubmission, teacher review, withdrawal/restore, archive/unarchive, and permanent archived deletion.

- [ ] **Step 5: Verify privacy and cleanup**

Confirm unauthenticated image requests return 401, one student cannot open another student's image, the storage bucket is private, and a queued test object is removed by the cleanup function.

- [ ] **Step 6: Commit any deployment-only fixes, merge, and retain rollback**

Run the full quality gate again, merge `feat/cloudbase-migration` into `main`, keep the Cloudflare deployment untouched, and document both URLs until the user chooses a permanent platform.

