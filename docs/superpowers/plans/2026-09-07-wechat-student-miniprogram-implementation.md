# WeChat Student Mini Program Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a native WeChat student mini program that shares the existing CloudBase accounts, assignments, submissions, feedback, reminders, and password rules without changing the teacher web workflow.

**Architecture:** Extend the existing session layer to accept high-entropy Bearer tokens for mini-program requests while preserving browser cookies and same-origin protection. Add durable per-student submission drafts so `wx.uploadFile`-style incremental image uploads can be retried and atomically finalized into the existing submission model. Build a framework-free native mini program under `miniprogram/` with focused CommonJS utilities and five student pages.

**Tech Stack:** TypeScript 5.9, Cloudflare D1 test runtime, Tencent CloudBase PostgreSQL RPC and private storage, native WeChat Mini Program WXML/WXSS/JavaScript, Vitest.

---

### Task 1: Add submission draft schema and domain types

**Files:**
- Create: `migrations/0005_submission_drafts.sql`
- Create: `cloudbase/migrations/20260907000000_submission_drafts.sql`
- Modify: `test/migration.test.ts`
- Modify: `test/cloudbase-migration.test.ts`
- Create: `src/submission-drafts.ts`
- Create: `test/submission-drafts.test.ts`

- [ ] **Step 1: Write failing migration and pure-domain tests**

Assert both migrations define `submission_drafts`, `submission_draft_images`, the active-draft uniqueness rule, upload/completion idempotency keys, expiry indexes, and foreign keys. Add pure tests for a 24-hour expiry, opaque draft ID validation, upload-key validation, and image-count/order validation:

```ts
expect(parseDraftId("NkbYx8JQW0QqfL9tWw2bHg")).toBe("NkbYx8JQW0QqfL9tWw2bHg");
expect(() => parseDraftId("../bad")).toThrow("草稿编号无效");
expect(draftExpiresAt(1_000)).toBe(86_401_000);
expect(validateDraftImagePositions([0, 1, 11])).toEqual([0, 1, 11]);
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run test/migration.test.ts test/cloudbase-migration.test.ts test/submission-drafts.test.ts`

Expected: FAIL because migration `0005` and `src/submission-drafts.ts` do not exist.

- [ ] **Step 3: Add D1 and PostgreSQL draft tables**

Create one active draft per `(student_id, assignment_id)`, with `status`, `completion_key`, timestamps, and expiry. Create ordered draft images with unique `upload_key`, private original/thumbnail keys, MIME type, sizes, and timestamps. PostgreSQL uses a partial unique index for active drafts; D1 uses the same partial-index predicate.

- [ ] **Step 4: Implement the pure draft validators**

Export these exact signatures:

```ts
export const DRAFT_LIFETIME_MS = 24 * 60 * 60 * 1000;
export function draftExpiresAt(createdAt: number): number;
export function parseDraftId(value: unknown): string;
export function parseIdempotencyKey(value: unknown, label: string): string;
export function validateDraftImagePositions(value: number[]): number[];
```

IDs and keys accept only 20–80 URL-safe base64 characters. Positions must be unique integers from 0 through 11.

- [ ] **Step 5: Run tests and commit**

Run: `npx vitest run test/migration.test.ts test/cloudbase-migration.test.ts test/submission-drafts.test.ts`

Expected: PASS.

Commit: `feat: add durable submission draft schema`

### Task 2: Support Bearer sessions without weakening browser CSRF checks

**Files:**
- Modify: `src/auth.ts`
- Modify: `src/http.ts`
- Modify: `src/index.ts`
- Create: `test/miniprogram-auth-api.test.ts`

- [ ] **Step 1: Write failing API tests**

Cover mini-program student login, administrator rejection, Bearer `/api/me`, Bearer password change, revocation on logout, password-reset invalidation, invalid authorization syntax, and unchanged browser responses:

```ts
const login = await api("/api/login", {
  method: "POST",
  headers: { "content-type": "application/json", "x-client": "wechat-miniprogram" },
  body: JSON.stringify({ name: "zhangsan", password: "1234" }),
});
expect(await login.json()).toMatchObject({
  user: { role: "student", name: "zhangsan" },
  sessionToken: expect.stringMatching(/^[A-Za-z0-9_-]{40,}$/),
});
```

- [ ] **Step 2: Run and verify RED**

Run: `npx vitest run test/miniprogram-auth-api.test.ts`

Expected: mini login returns 403 because it has no browser Origin and does not return a token.

- [ ] **Step 3: Implement explicit client and authentication helpers**

Add `isMiniProgramRequest(request)`, `bearerToken(request)`, and `requireMutationSource(request, sessionSource)`. `getSession` returns the session plus `source: "cookie" | "bearer"`. Reject multiple credentials and malformed Bearer headers. Browser mutations still call the existing same-origin check; authenticated Bearer mutations do not depend on Origin.

- [ ] **Step 4: Return and revoke mini-program sessions**

Only student logins with `X-Client: wechat-miniprogram` may receive `sessionToken`; reject administrator mini login with 403. Keep existing browser JSON and `Set-Cookie` byte-compatible. Logout revokes the authenticated record and always clears the browser cookie header.

- [ ] **Step 5: Run auth and browser regression tests, then commit**

Run: `npx vitest run test/miniprogram-auth-api.test.ts test/api.test.ts test/student-password.test.ts`

Expected: PASS.

Commit: `feat: add mini program bearer sessions`

### Task 3: Implement draft repository operations on D1 and CloudBase PostgreSQL

**Files:**
- Modify: `src/repository.ts`
- Modify: `cloudbase/migrations/20260907000000_submission_drafts.sql`
- Create: `test/submission-draft-repository.test.ts`
- Modify: `test/cloudbase-config.test.ts`

- [ ] **Step 1: Write failing repository contract tests**

Cover create-or-resume, ownership isolation, single-image upload idempotency, 12-image limit, image removal, completion idempotency, atomic first/re-submit, expired/abandoned cleanup, and queuing both original and thumbnail keys.

- [ ] **Step 2: Run and verify RED**

Run: `npx vitest run test/submission-draft-repository.test.ts`

Expected: FAIL because draft repository functions are missing.

- [ ] **Step 3: Add repository interfaces and D1 operations**

Implement these exact public functions:

```ts
export function createOrResumeSubmissionDraft(db, input): Promise<SubmissionDraftView>;
export function submissionDraftById(db, draftId): Promise<SubmissionDraftView | null>;
export function addSubmissionDraftImage(db, input): Promise<SubmissionDraftImageView>;
export function removeSubmissionDraftImage(db, input): Promise<string[]>;
export function abandonSubmissionDraft(db, input): Promise<string[]>;
export function completeSubmissionDraft(db, input): Promise<SubmissionView>;
export function expireSubmissionDrafts(db, now, limit): Promise<string[]>;
```

`completeSubmissionDraft` runs one database transaction/batch contract: lock or validate the active draft, re-check the published assignment target, enforce ordered 1–12 images, replace the current submission images and answers, queue old object keys, increment the submission version once, and make `completionKey` retries return the already-completed result.

- [ ] **Step 4: Add equivalent CloudBase RPC cases**

Add operations to `homework_classroom_operation` with matching camelCase JSON. Use PostgreSQL row locks for draft completion, `ON CONFLICT` for upload idempotency, and the existing image deletion queue for abandoned/expired and replaced images.

- [ ] **Step 5: Run repository/platform tests and commit**

Run: `npx vitest run test/submission-draft-repository.test.ts test/platform-contract.test.ts test/cloudbase-config.test.ts`

Expected: PASS.

Commit: `feat: persist retryable submission drafts`

### Task 4: Expose draft upload and completion APIs

**Files:**
- Modify: `src/index.ts`
- Modify: `src/image-store.ts`
- Create: `test/submission-draft-api.test.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Write failing end-to-end API tests**

Create students and an assignment, log in through the mini-program client, then verify:

- create/resume returns the same active draft;
- multipart single-image upload stores original and JPEG thumbnail;
- retrying an upload key returns the same image;
- deleting an image removes it from the draft and queues its keys;
- complete validates required answers and atomically creates/replaces one submission;
- a repeated completion key returns the same version;
- another student receives 403;
- withdrawn assignments and expired drafts receive 409;
- abandoning and expiry cleanup preserve failed object deletions in the queue.

- [ ] **Step 2: Run and verify RED**

Run: `npx vitest run test/submission-draft-api.test.ts`

Expected: 404 for all draft routes.

- [ ] **Step 3: Implement draft handlers and routes**

Add the six routes from the design. Require a student Bearer session, parse one `image` and one `thumbnail` file per upload, reuse existing MIME/8 MiB/200 KiB validation, and generate opaque object keys under `drafts/<student>/<draft>/`. Never expose object keys in JSON.

- [ ] **Step 4: Integrate opportunistic expiry cleanup**

Before draft creation and in the weekly cleanup handler, expire a bounded number of drafts, queue their keys, and call the existing best-effort deletion flusher. Business success must not depend on storage deletion success.

- [ ] **Step 5: Run API/full backend tests and commit**

Run: `npx vitest run test/submission-draft-api.test.ts test/api.test.ts test/question-api.test.ts test/reminder-api.test.ts`

Expected: PASS.

Commit: `feat: add mini program submission draft API`

### Task 5: Add native mini-program core modules and tests

**Files:**
- Create: `miniprogram/package.json`
- Create: `miniprogram/app.js`
- Create: `miniprogram/app.json`
- Create: `miniprogram/app.wxss`
- Create: `miniprogram/config.example.js`
- Create: `miniprogram/config.js`
- Create: `miniprogram/.gitignore`
- Create: `miniprogram/utils/session.js`
- Create: `miniprogram/utils/request.js`
- Create: `miniprogram/utils/assignments.js`
- Create: `miniprogram/utils/forms.js`
- Create: `miniprogram/utils/images.js`
- Create: `project.config.json`
- Create: `vitest.miniprogram.config.ts`
- Create: `test/miniprogram-utils.miniprogram.test.js`
- Modify: `package.json`

- [ ] **Step 1: Write failing pure utility tests**

Test Bearer headers, 401 session clearing, API error normalization, Beijing time formatting, assignment grouping/sorting, Unicode answer counts, required-answer validation, image queue cap, and multipart construction containing exactly one original and one thumbnail.

- [ ] **Step 2: Run and verify RED**

Run: `npx vitest run --config vitest.miniprogram.config.ts`

Expected: FAIL because mini-program utilities do not exist.

- [ ] **Step 3: Implement core modules**

Use dependency injection around the `wx` object so utilities are testable. Store only `sessionToken` and user display data. `request.js` adds Bearer automatically, parses JSON/error responses, and redirects to login after clearing a rejected session. `images.js` wraps choose/compress/read and constructs a bounded multipart `ArrayBuffer` for the single-image draft route.

- [ ] **Step 4: Add app configuration and scripts**

Register the five pages and a bottom tab bar for “作业、提醒、我的”. Use `touristappid` in committed project configuration. Add `test:miniprogram` and include it in `test:all` after Worker and DOM suites.

- [ ] **Step 5: Run utility tests and commit**

Run: `npm run test:miniprogram`

Expected: PASS.

Commit: `feat: scaffold native student mini program`

### Task 6: Implement student mini-program pages

**Files:**
- Create: `miniprogram/pages/login/*`
- Create: `miniprogram/pages/assignments/*`
- Create: `miniprogram/pages/assignment-detail/*`
- Create: `miniprogram/pages/reminders/*`
- Create: `miniprogram/pages/profile/*`
- Create: `miniprogram/components/empty-state/*`
- Create: `miniprogram/components/status-pill/*`
- Copy: `miniprogram/assets/logo.png`
- Create: `test/miniprogram-pages.miniprogram.test.js`

- [ ] **Step 1: Write failing page-controller tests**

Stub `Page`, `getApp`, and request/upload utilities. Verify login navigation, homework filters, reminder deep-link/read behavior, required answers, 12-image cap, per-image retry, completion-button locking, stale-feedback labels, password confirmation, and logout cleanup.

- [ ] **Step 2: Run and verify RED**

Run: `npm run test:miniprogram`

Expected: FAIL because pages are not registered.

- [ ] **Step 3: Implement login, assignments, reminders, and profile**

Use the approved cyan-blue visual identity, 44px minimum touch targets, single-column phone layout, text status labels, loading skeletons, empty states, and pull-to-refresh. Keep teacher-only controls absent.

- [ ] **Step 4: Implement assignment detail, draft restore, upload, and feedback**

Keep local answer text during upload failures. Compress original and thumbnail paths, upload images sequentially with progress, allow individual retry/removal, finalize with a random completion key, refresh the assignment after success, and request signed original URLs only when the user taps a thumbnail.

- [ ] **Step 5: Run page tests and commit**

Run: `npm run test:miniprogram`

Expected: PASS.

Commit: `feat: add student homework mini program pages`

### Task 7: Document configuration and run full verification

**Files:**
- Modify: `README.md`
- Create: `miniprogram/README.md`
- Modify: `cloudbaserc.json` only if the API gateway needs explicit Authorization/header forwarding configuration

- [ ] **Step 1: Document local import and production prerequisites**

Document actual AppID configuration, API base URL, developer-tool “do not verify legal domains” local switch, production request/uploadFile/downloadFile legal domains, CloudBase build, privacy guide, mini-program filing, certification, experience-member testing, and release review.

- [ ] **Step 2: Run complete automated verification**

Run: `npm run test:all && npm run check && npm run check:cloudbase`

Expected: all Worker, DOM, and mini-program tests pass; TypeScript passes; both CloudBase functions build.

- [ ] **Step 3: Run static hygiene checks**

Run: `git diff --check && rg -n "ADMIN_PASSWORD|sessionToken" miniprogram --glob '!README.md'`

Expected: no whitespace errors, no hard-coded administrator password, and no token logging or template leakage.

- [ ] **Step 4: Review generated build boundaries**

Confirm `functions/*/index.js`, real AppID, private project configuration, `.env.local`, and generated CloudBase state remain untracked.

- [ ] **Step 5: Commit documentation**

Commit: `docs: explain WeChat mini program setup`
