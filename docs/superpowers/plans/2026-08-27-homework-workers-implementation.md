# Homework Workers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkboxes for progress tracking.

**Goal:** Build and deploy a mobile-first homework submission website for one administrator (`zouzou`) and fewer than 100 named students.

**Architecture:** A single Cloudflare Worker serves static frontend assets and JSON/image APIs. D1 stores students, assignments, targets, sessions, and the latest submission metadata; a private R2 bucket stores screenshot objects. The frontend is a small same-origin HTML/CSS/JavaScript app that chooses the admin or student view from the authenticated session.

**Tech Stack:** TypeScript, Cloudflare Workers Static Assets, D1, R2, Wrangler, Vitest with Cloudflare's Workers test pool, HTML/CSS/vanilla JavaScript.

---

## File map

- `package.json`: local development, type-check, test, migration, and deploy commands.
- `wrangler.jsonc`: Worker entry point, static assets, D1 binding, R2 binding, and compatibility settings.
- `tsconfig.json`: strict Worker TypeScript settings.
- `vitest.config.ts`: test worker configuration using `@cloudflare/vitest-pool-workers`.
- `worker-configuration.d.ts`: bindings and runtime types.
- `.gitignore`: local state, dependencies, logs, and secrets.
- `migrations/0001_initial.sql`: full D1 schema, indexes, and foreign keys.
- `src/http.ts`: JSON responses, validation, cookies, and same-origin checks.
- `src/auth.ts`: login, random session tokens, SHA-256 token storage, and role guards.
- `src/repository.ts`: D1 operations for rosters, assignments, targets, and submissions.
- `src/index.ts`: route dispatch and R2 object lifecycle.
- `public/index.html`: login screen and authenticated application shell.
- `public/styles.css`: responsive mobile-first presentation.
- `public/app.js`: client-side session, admin/student views, forms, uploads, and error handling.
- `test/api.test.ts`: Worker integration tests against isolated D1 and R2 bindings.
- `README.md`: local use, Cloudflare provisioning, deployment, and operating notes.

## Task 1: Scaffold a testable Worker

**Files:**

- Create: `package.json`
- Create: `.gitignore`
- Create: `tsconfig.json`
- Create: `wrangler.jsonc`
- Create: `vitest.config.ts`
- Create: `worker-configuration.d.ts`
- Create: `src/index.ts`
- Create: `public/index.html`
- Create: `test/api.test.ts`

- [ ] Write the first failing health-check test:

```ts
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("worker", () => {
  it("returns a health response", async () => {
    const response = await SELF.fetch("https://example.com/api/health");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
});
```

- [ ] Run `npm install` and `npm test -- --run`; expect failure because the route is not implemented.
- [ ] Implement the smallest Worker fetch handler:

```ts
export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/api/health") {
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
```

- [ ] Run `npm test -- --run`; expect the health test to pass.
- [ ] Commit: `git add . && git commit -m "chore: scaffold cloudflare worker"`.

## Task 2: Create the D1 model and login/session security

**Files:**

- Create: `migrations/0001_initial.sql`
- Create: `src/http.ts`
- Create: `src/auth.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] Add schema tables `students`, `assignments`, `assignment_targets`, `submissions`, and `sessions`, with foreign keys, uniqueness constraints, and indexes described in the design spec.
- [ ] Add failing tests covering:

```ts
it("logs in the administrator only with the configured secret");
it("logs in an active student by normalized name");
it("rejects unknown or deleted students");
it("returns the current role from the HttpOnly session cookie");
it("invalidates the current session on logout");
```

- [ ] Implement helpers with these contracts:

```ts
export function normalizeLoginName(value: unknown): string;
export function isAllowedLoginName(value: string): boolean;
export async function hashToken(token: string): Promise<string>;
export async function createSession(env: Env, subject: string, role: Role): Promise<string>;
export async function getSession(request: Request, env: Env): Promise<Session | null>;
export function requireSameOrigin(request: Request): void;
```

- [ ] Implement `POST /api/login`, `POST /api/logout`, and `GET /api/me`. Set `hw_session` as `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`; store only the SHA-256 token hash in D1.
- [ ] Run `npm test -- --run`; expect all authentication tests to pass.
- [ ] Commit: `git add . && git commit -m "feat: add secure role-based login"`.

## Task 3: Add administrator roster management

**Files:**

- Create: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] Add failing admin API tests:

```ts
it("bulk adds unique normalized student names");
it("rejects malformed names and reports duplicates");
it("lists active students for the administrator");
it("denies roster access to students");
it("deletes one student and clears that student's sessions and data");
it("clears all students and dependent data after explicit confirmation");
```

- [ ] Implement `GET /api/admin/students`, `POST /api/admin/students`, `DELETE /api/admin/students/:id`, and `DELETE /api/admin/students`.
- [ ] For student deletion, read affected R2 object keys first, delete them, then delete the D1 student in a foreign-key transaction/batch.
- [ ] Run `npm test -- --run`; expect roster tests to pass.
- [ ] Commit: `git add . && git commit -m "feat: add student roster management"`.

## Task 4: Add assignment creation, targeting, deadlines, and status

**Files:**

- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] Add failing tests covering administrator assignment creation for selected students, student-only visibility, missing-submission counts, all-submission metadata, deadline editing, and late-flag recalculation.
- [ ] Implement:

```text
GET   /api/assignments
POST  /api/admin/assignments
PATCH /api/admin/assignments/:id
GET   /api/admin/assignments/:id/status
```

- [ ] Validate assignment text as a non-empty string no longer than 500 characters, require at least one current target, accept an ISO timestamp, and store UTC milliseconds.
- [ ] When the due time changes, recalculate `submissions.is_late` using `submitted_at > due_at`.
- [ ] Run `npm test -- --run`; expect assignment tests to pass.
- [ ] Commit: `git add . && git commit -m "feat: add targeted assignments and deadlines"`.

## Task 5: Add private screenshot submission and replacement

**Files:**

- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] Add failing tests for image-only upload, 8 MB limit, assignment authorization, first submission, replacement with incremented version, late submission acceptance, old R2 object deletion, and authenticated image reads.
- [ ] Implement:

```text
POST /api/assignments/:id/submission
GET  /api/submissions/:id/image
```

- [ ] Parse multipart form data, accept `image/jpeg`, `image/png`, `image/webp`, and `image/gif`, and reject any file larger than 8 MiB.
- [ ] Write a randomized R2 key before updating D1. If the D1 update fails, delete the new object. After successful replacement, delete the old object.
- [ ] Preserve only the latest submission row, increment `version`, and set `is_late` by comparing server time with the assignment deadline. Never block a late upload.
- [ ] Stream R2 data only after confirming that the requester is the administrator or the owning student; set `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`.
- [ ] Run `npm test -- --run`; expect submission tests to pass.
- [ ] Commit: `git add . && git commit -m "feat: add private screenshot submissions"`.

## Task 6: Build the responsive web interface

**Files:**

- Modify: `public/index.html`
- Create: `public/styles.css`
- Create: `public/app.js`

- [ ] Implement a mobile-first login card with a name field and a password field shown only when the normalized name is `zouzou`.
- [ ] Implement the student view: assignment cards, deadline/status/late labels, one-image preview, submit button, and replace/resubmit flow.
- [ ] Implement the administrator view: roster import/add/delete/clear, assignment text/deadline/target selection, assignment status summary, missing-student list, and submitted-image viewer.
- [ ] Keep all state server-backed: on refresh call `/api/me` and reload the appropriate APIs; do not persist business data in `localStorage`.
- [ ] Add accessible labels, confirmation dialogs for destructive actions, visible loading/error states, touch targets of at least 44 px, and responsive layouts for 320 px through desktop widths.
- [ ] Run `npm run check` and `npm test -- --run`; expect success.
- [ ] Start `npm run dev`, then manually verify both roles from phone-sized and desktop-sized browser viewports without automated interaction tooling.
- [ ] Commit: `git add . && git commit -m "feat: build mobile homework interface"`.

## Task 7: Document and perform local release verification

**Files:**

- Create: `README.md`
- Modify: `package.json`

- [ ] Document prerequisites, local D1 migration, local secret setup, test/dev commands, production resource creation, remote migration, secret management, deployment, login model, backups, and the intentional security limit of student name-only login.
- [ ] Add a local smoke script that checks health, administrator login, student creation, assignment creation, student upload, administrator image access, late flag behavior, and replacement.
- [ ] Run clean verification:

```bash
npm ci
npm run check
npm test -- --run
npx wrangler d1 migrations apply DB --local
```

- [ ] Confirm `git status --short` contains no generated local state or secret files.
- [ ] Commit: `git add . && git commit -m "docs: add operations and release guide"`.

## Task 8: Provision Cloudflare and deploy

**Files:**

- Modify: `wrangler.jsonc` with the real D1 database ID returned by Cloudflare.

- [ ] Run `npx wrangler whoami`. If authentication is absent, run `npx wrangler login` and wait for the user to approve Cloudflare authorization in the opened browser.
- [ ] Create production resources:

```bash
npx wrangler d1 create homework-app-db
npx wrangler r2 bucket create homework-app-submissions
```

- [ ] Patch `wrangler.jsonc` with the exact D1 ID and bind the production R2 bucket name.
- [ ] Apply remote migrations: `npx wrangler d1 migrations apply homework-app-db --remote`.
- [ ] Set `ADMIN_PASSWORD` using `npx wrangler secret put ADMIN_PASSWORD` interactively. Never write the value into a tracked file or shell history.
- [ ] Run `npm run check && npm test -- --run && npx wrangler deploy`.
- [ ] Open the returned HTTPS URL on desktop and a mobile browser, check administrator login, create a disposable student/assignment, upload and replace a screenshot, verify status, then delete the disposable data.
- [ ] Record the deployment URL and Cloudflare resource names in the final handoff; do not record the administrator secret.
- [ ] Commit the real non-secret Cloudflare binding configuration: `git add wrangler.jsonc && git commit -m "chore: configure cloudflare production resources"`.

## Plan self-review checklist

- [ ] Every requirement in the approved design has a task and a verification step.
- [ ] No administrator password, account token, or secret is present in tracked files.
- [ ] D1 deletion and R2 cleanup behavior is explicit for student deletion, roster clearing, and screenshot replacement.
- [ ] Authentication, authorization, origin validation, upload validation, and private image delivery are tested.
- [ ] Timestamps are stored in UTC and displayed in `Asia/Shanghai`; deadline changes recalculate late state.
- [ ] Mobile access uses the same public HTTPS Worker URL and does not depend on the local computer.
