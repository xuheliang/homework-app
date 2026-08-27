# Homework KV Storage Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the unavailable R2 screenshot binding with a Workers KV namespace while preserving all existing API, privacy, upload, replacement, and cleanup behavior.

**Architecture:** Keep D1 as the source of truth for submission metadata and random object keys. Add a small KV storage adapter so API handlers do not depend on provider-specific method shapes; Miniflare and production use the same `KVNamespace` binding named `SUBMISSIONS`.

**Tech Stack:** TypeScript, Cloudflare Workers KV, D1, Wrangler, Vitest, Cloudflare Miniflare integration.

---

## File map

- `src/image-store.ts`: provider-specific KV put/get/delete operations.
- `src/index.ts`: call the storage adapter while preserving endpoint behavior.
- `worker-configuration.d.ts`: type `SUBMISSIONS` as `KVNamespace`.
- `wrangler.jsonc`: replace the R2 bucket binding with the production KV namespace.
- `test/image-store.test.ts`: storage contract and multi-key cleanup tests.
- `test/api.test.ts`: update direct fixture cleanup and key inspection to KV APIs.
- `README.md`: replace R2 setup and operations guidance with KV.
- `docs/superpowers/specs/2026-08-27-homework-workers-design.md`: mark the KV addendum as the active storage decision.

### Task 1: Establish the failing KV storage contract

**Files:**

- Create: `test/image-store.test.ts`
- Modify: `worker-configuration.d.ts`
- Modify: `wrangler.jsonc`

- [ ] **Step 1: Change the test/Worker binding contract to KV**

Use this binding shape in `wrangler.jsonc`, initially with a valid local UUID-shaped namespace ID:

```json
"kv_namespaces": [
  {
    "binding": "SUBMISSIONS",
    "id": "00000000000000000000000000000000"
  }
]
```

Change the type to:

```ts
interface Env {
  SUBMISSIONS: KVNamespace;
}
```

- [ ] **Step 2: Write the desired adapter test**

```ts
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { deleteImages, getImage, putImage } from "../src/image-store";

it("stores, reads, and deletes private image bytes through KV", async () => {
  await putImage(env.SUBMISSIONS, "one", new Uint8Array([1, 2, 3]).buffer);
  expect([...new Uint8Array((await getImage(env.SUBMISSIONS, "one"))!)]).toEqual([1, 2, 3]);
  await deleteImages(env.SUBMISSIONS, ["one"]);
  expect(await getImage(env.SUBMISSIONS, "one")).toBeNull();
});
```

- [ ] **Step 3: Run the test and verify RED**

Run: `npm test -- --run test/image-store.test.ts`

Expected: FAIL because `src/image-store.ts` does not exist.

### Task 2: Implement the KV adapter and migrate API handlers

**Files:**

- Create: `src/image-store.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`
- Test: `test/image-store.test.ts`

- [ ] **Step 1: Implement the minimal adapter**

```ts
export async function putImage(store: KVNamespace, key: string, value: ArrayBuffer) {
  await store.put(key, value);
}

export async function getImage(store: KVNamespace, key: string) {
  return store.get(key, "arrayBuffer");
}

export async function deleteImages(store: KVNamespace, keys: string[]) {
  await Promise.all(keys.map((key) => store.delete(key)));
}
```

- [ ] **Step 2: Replace R2-specific calls in `src/index.ts`**

Use `putImage()` for uploads, `getImage()` for private reads, and `deleteImages()` for cleanup. Return the `ArrayBuffer` directly from the image endpoint; keep content type, content length, private cache, and `nosniff` headers from D1 metadata.

- [ ] **Step 3: Update integration-test storage inspection**

List KV keys through `env.SUBMISSIONS.list()`, delete each key with `Promise.all`, and read test bytes with `env.SUBMISSIONS.get(key, "arrayBuffer")`. Keep the existing assertions for first upload, replacement, old-key deletion, late status, and authorization.

- [ ] **Step 4: Run tests and verify GREEN**

Run: `npm run check && npm test -- --run`

Expected: TypeScript exits 0 and all 22 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src test worker-configuration.d.ts wrangler.jsonc
git commit -m "refactor: store homework images in workers kv"
```

### Task 3: Update operations documentation and provision KV

**Files:**

- Modify: `README.md`
- Modify: `docs/superpowers/specs/2026-08-27-homework-workers-design.md`
- Modify: `wrangler.jsonc`

- [ ] **Step 1: Update documentation**

Replace R2 creation, backup, private-object, and deletion text with Workers KV. Document the free-plan quotas, 25 MiB platform limit, the application's 8 MiB limit, and possible cross-region propagation delay.

- [ ] **Step 2: Create the production namespace**

Run:

```bash
npx wrangler kv namespace create SUBMISSIONS
```

Copy the returned namespace ID into `wrangler.jsonc` without changing the binding name.

- [ ] **Step 3: Validate and commit production configuration**

Run: `npx wrangler deploy --dry-run && git diff --check`

Expected: dry-run succeeds with `DB`, `SUBMISSIONS`, `ASSETS`, and `APP_TIME_ZONE` bindings.

Commit:

```bash
git add README.md docs/superpowers/specs/2026-08-27-homework-workers-design.md wrangler.jsonc
git commit -m "docs: configure kv screenshot storage"
```

### Task 4: Set the production secret, deploy, and verify

**Files:** none containing secret values.

- [ ] **Step 1: Run clean verification**

Run: `npm ci && npm run check && npm test -- --run`

Expected: dependency install, TypeScript, and all 22 tests succeed.

- [ ] **Step 2: Set the administrator secret interactively**

Run: `npx wrangler secret put ADMIN_PASSWORD` and provide the user-approved value through terminal stdin. Do not write the value to a file, command line, Git, or output.

- [ ] **Step 3: Deploy**

Run: `npx wrangler deploy`

Expected: Wrangler returns a public `https://*.workers.dev` URL.

- [ ] **Step 4: Verify the public deployment**

Check `GET /api/health`, the HTML title, security headers, unauthenticated `/api/me` behavior, and a production KV namespace listing. Do not automate the user's requested UI interaction testing.

- [ ] **Step 5: Commit and hand off**

Confirm `git status --short` is clean and report the public URL, test count, resource names, mobile access, and the student-name authentication limitation. Never report the administrator secret.

## Self-review checklist

- [ ] The binding name remains `SUBMISSIONS` across type declarations, tests, config, and production.
- [ ] Every R2 API call is removed from executable code.
- [ ] Replacement and deletion remove old KV keys.
- [ ] Private image authorization and response headers remain unchanged.
- [ ] No production image migration is required because R2 was never enabled.
- [ ] No secret or OAuth authorization code appears in tracked files.
