# Multi-Image Assignment Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 1–5 image submissions with browser compression, reversible withdrawal and archiving, and archive-only permanent deletion while preserving existing production data.

**Architecture:** Keep D1 as the metadata source and Workers KV as private image storage. Add assignment lifecycle columns, a normalized `submission_images` table, and a durable KV deletion queue through an additive migration; retain the legacy first-image columns and endpoint for zero-downtime compatibility. Split client-only image processing and assignment presentation rules into focused browser modules imported by the existing static app.

**Tech Stack:** Cloudflare Workers, D1/SQLite migrations, Workers KV, TypeScript, browser ES modules, Vitest with `@cloudflare/vitest-plugin`, HTML/CSS.

---

## File map

- Create `migrations/0002_multi_image_lifecycle.sql`: additive production-safe schema migration and legacy image backfill.
- Modify `test/apply-migrations.ts`: apply the initial migration, seed a legacy single-image fixture, then apply upgrade migrations.
- Create `test/migration.test.ts`: verify legacy assignment and image data survive the upgrade.
- Modify `src/repository.ts`: assignment state transitions, multi-image views, compatibility reconciliation, deletion queue records, and archive deletion.
- Modify `src/index.ts`: multi-file validation/upload, lifecycle routes, archive scope, private image reads, and cleanup triggering.
- Modify `src/image-store.ts`: bounded KV cleanup result reporting.
- Modify `test/api.test.ts`: lifecycle, multi-image, authorization, replacement, cleanup, and destructive-operation integration tests.
- Create `public/image-tools.js`: 1–5 file validation, image scaling/compression, preview-size formatting.
- Create `public/assignment-ui.js`: pure task-status labels, permitted actions, and confirmation text.
- Modify `public/index.html`: module entry point, multiple-image input, current/archive switcher, and accessible progress/confirmation surfaces.
- Modify `public/app.js`: student multi-image flow, teacher lifecycle controls, archived list, and galleries.
- Modify `public/styles.css`: simplified task hierarchy, galleries, state styling, responsive dialogs, and reduced motion.
- Create `test/image-tools.test.js`: pure client image validation/compression-policy tests.
- Create `test/assignment-ui.test.js`: assignment status/action mapping tests.
- Modify `test/frontend.test.ts`: static integration checks for module loading, multiple input, and stable async form references.
- Modify `vitest.config.ts`: include TypeScript and JavaScript test files.
- Modify `README.md`: document multi-image behavior, states, quota guidance, migrations, and deployment.

### Task 1: Add an additive migration with legacy backfill

**Files:**
- Create: `migrations/0002_multi_image_lifecycle.sql`
- Modify: `test/apply-migrations.ts`
- Create: `test/migration.test.ts`

- [ ] **Step 1: Seed a pre-upgrade single-image fixture before upgrade migrations**

Replace `test/apply-migrations.ts` with:

```ts
import { applyD1Migrations, env } from "cloudflare:test";

const [initialMigration, ...upgradeMigrations] = env.TEST_MIGRATIONS;
await applyD1Migrations(env.DB, [initialMigration]);

const now = 1_787_810_000_000;
await env.DB.batch([
  env.DB.prepare(
    "INSERT INTO students (id, login_name, display_name, active, created_at) VALUES (9001, 'legacy-student', 'legacy-student', 1, ?)",
  ).bind(now),
  env.DB.prepare(
    "INSERT INTO assignments (id, content, due_at, created_at, updated_at) VALUES (9001, '迁移前作业', ?, ?, ?)",
  ).bind(now + 86_400_000, now, now),
  env.DB.prepare(
    "INSERT INTO assignment_targets (assignment_id, student_id, created_at) VALUES (9001, 9001, ?)",
  ).bind(now),
  env.DB.prepare(
    `INSERT INTO submissions
      (id, assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
     VALUES (9001, 9001, 9001, 'legacy/one.png', 'image/png', 4, 1, ?, 0)`,
  ).bind(now),
]);

await applyD1Migrations(env.DB, upgradeMigrations);
```

- [ ] **Step 2: Write the failing migration assertions**

Create `test/migration.test.ts`:

```ts
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("multi-image lifecycle migration", () => {
  it("marks an existing assignment as published", async () => {
    const row = await env.DB.prepare(
      "SELECT status, archived_from_status, status_changed_at FROM assignments WHERE id = 9001",
    ).first<{ status: string; archived_from_status: string | null; status_changed_at: number }>();

    expect(row).toEqual({
      status: "published",
      archived_from_status: null,
      status_changed_at: 1_787_810_000_000,
    });
  });

  it("backfills the existing image at position zero", async () => {
    const row = await env.DB.prepare(
      `SELECT submission_id, object_key, content_type, file_size, position
         FROM submission_images WHERE submission_id = 9001`,
    ).first();

    expect(row).toEqual({
      submission_id: 9001,
      object_key: "legacy/one.png",
      content_type: "image/png",
      file_size: 4,
      position: 0,
    });
  });
});
```

- [ ] **Step 3: Run the migration test and verify the schema is missing**

Run: `npm test -- --run test/migration.test.ts`

Expected: FAIL because `status` or `submission_images` does not exist.

- [ ] **Step 4: Add the additive D1 migration**

Create `migrations/0002_multi_image_lifecycle.sql`:

```sql
ALTER TABLE assignments
  ADD COLUMN status TEXT NOT NULL DEFAULT 'published'
  CHECK (status IN ('published', 'withdrawn', 'archived'));

ALTER TABLE assignments
  ADD COLUMN archived_from_status TEXT
  CHECK (archived_from_status IS NULL OR archived_from_status IN ('published', 'withdrawn'));

ALTER TABLE assignments
  ADD COLUMN status_changed_at INTEGER NOT NULL DEFAULT 0;

UPDATE assignments SET status_changed_at = updated_at WHERE status_changed_at = 0;

CREATE TABLE submission_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  file_size INTEGER NOT NULL CHECK (file_size > 0),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
  created_at INTEGER NOT NULL,
  UNIQUE (submission_id, position),
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

INSERT INTO submission_images
  (submission_id, object_key, content_type, file_size, position, created_at)
SELECT id, object_key, content_type, file_size, 0, submitted_at FROM submissions;

CREATE INDEX idx_submission_images_submission
  ON submission_images(submission_id, position);

CREATE TABLE image_deletion_queue (
  object_key TEXT PRIMARY KEY,
  queued_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);

CREATE INDEX idx_image_deletion_queue_queued
  ON image_deletion_queue(queued_at, object_key);
```

- [ ] **Step 5: Run the migration tests**

Run: `npm test -- --run test/migration.test.ts`

Expected: 2 tests pass.

- [ ] **Step 6: Commit the migration slice**

```bash
git add migrations/0002_multi_image_lifecycle.sql test/apply-migrations.ts test/migration.test.ts
git commit -m "feat: migrate assignments and submissions for multi-image"
```

### Task 2: Implement assignment lifecycle rules and APIs

**Files:**
- Modify: `src/image-store.ts`
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/image-store.test.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Add failing lifecycle integration tests**

Add tests that exercise the public API rather than repository internals:

```ts
it("withdraws and republishes an assignment", async () => {
  const adminCookie = await loginAdmin();
  const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
  const assignment = await createAssignment(adminCookie, [student.id]);
  const studentCookie = await loginStudent("zhangsan");

  const withdrawn = await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "withdraw" }),
  });
  expect(withdrawn.status).toBe(200);

  const hidden = await api("/api/assignments", { headers: { cookie: studentCookie } });
  expect((await hidden.json<{ assignments: unknown[] }>()).assignments).toHaveLength(0);

  const published = await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "publish" }),
  });
  expect(published.status).toBe(200);
  expect((await published.json<{ assignment: { status: string } }>()).assignment.status)
    .toBe("published");
});

it("archives and restores the prior withdrawn state", async () => {
  const cookie = await loginAdmin();
  const [student] = await addTestStudents(cookie, ["zhangsan"]);
  const assignment = await createAssignment(cookie, [student.id]);

  for (const action of ["withdraw", "archive", "unarchive"] as const) {
    const response = await api(`/api/admin/assignments/${assignment.id}/state`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    expect(response.status).toBe(200);
  }

  const current = await api("/api/assignments", { headers: { cookie } });
  const body = await current.json<{ assignments: Array<{ id: number; status: string }> }>();
  expect(body.assignments.find((item) => item.id === assignment.id)?.status).toBe("withdrawn");
});

it("lists archived assignments separately and rejects invalid transitions", async () => {
  const cookie = await loginAdmin();
  const [student] = await addTestStudents(cookie, ["zhangsan"]);
  const assignment = await createAssignment(cookie, [student.id]);

  await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "archive" }),
  });
  const archived = await api("/api/assignments?scope=archived", { headers: { cookie } });
  expect((await archived.json<{ assignments: Array<{ id: number }> }>()).assignments)
    .toEqual([expect.objectContaining({ id: assignment.id })]);

  const invalid = await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "withdraw" }),
  });
  expect(invalid.status).toBe(409);
});
```

- [ ] **Step 2: Verify lifecycle tests fail**

Run: `npm test -- --run test/api.test.ts -t "withdraws|archives|lists archived"`

Expected: FAIL with 404 responses for the missing state route.

- [ ] **Step 3: Extend assignment views and filtered queries**

In `src/repository.ts`, add:

```ts
export type AssignmentStatus = "published" | "withdrawn" | "archived";
export type AssignmentScope = "current" | "archived";

interface AssignmentRow {
  // retain existing fields
  status: AssignmentStatus;
  archived_from_status: "published" | "withdrawn" | null;
  status_changed_at: number;
}

export interface AssignmentView {
  // retain existing fields
  status: AssignmentStatus;
  archivedFromStatus: "published" | "withdrawn" | null;
  statusChangedAt: number;
}
```

Add these properties in `assignmentView` and include the three columns in every assignment query. In particular, extend `createAssignmentRecord`'s `RETURNING` clause with `status, archived_from_status, status_changed_at`; filter student queries with `a.status = 'published'`; and change the administrator query signature to:

```ts
export async function listAdminAssignments(
  db: D1Database,
  scope: AssignmentScope = "current",
): Promise<AssignmentView[]> {
  const statusClause = scope === "archived"
    ? "a.status = 'archived'"
    : "a.status IN ('published', 'withdrawn')";
  const result = await db.prepare(
    `SELECT a.id, a.content, a.due_at, a.created_at, a.updated_at,
            a.status, a.archived_from_status, a.status_changed_at,
            COUNT(t.student_id) AS total, COUNT(s.id) AS submitted
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
       LEFT JOIN submissions s
         ON s.assignment_id = t.assignment_id AND s.student_id = t.student_id
      WHERE ${statusClause}
      GROUP BY a.id
      ORDER BY a.created_at DESC, a.id DESC`,
  ).all<AssignmentRow>();
  return result.results.map(assignmentView);
}
```

- [ ] **Step 4: Add guarded state transitions**

Add to `src/repository.ts`:

```ts
export type AssignmentStateAction = "withdraw" | "publish" | "archive" | "unarchive";

const transitions = {
  withdraw: { from: "published", to: "withdrawn" },
  publish: { from: "withdrawn", to: "published" },
} as const;

export async function transitionAssignment(
  db: D1Database,
  assignmentId: number,
  action: AssignmentStateAction,
): Promise<"NOT_FOUND" | "INVALID_STATE" | AssignmentView> {
  const current = await db.prepare(
    `SELECT id, content, due_at, created_at, updated_at,
            status, archived_from_status, status_changed_at
       FROM assignments WHERE id = ?`,
  ).bind(assignmentId).first<AssignmentRow>();
  if (!current) return "NOT_FOUND";

  let nextStatus: AssignmentStatus;
  let archivedFrom: "published" | "withdrawn" | null;
  if (action === "archive") {
    if (current.status !== "published" && current.status !== "withdrawn") return "INVALID_STATE";
    nextStatus = "archived";
    archivedFrom = current.status;
  } else if (action === "unarchive") {
    if (current.status !== "archived" || !current.archived_from_status) return "INVALID_STATE";
    nextStatus = current.archived_from_status;
    archivedFrom = null;
  } else {
    const transition = transitions[action];
    if (current.status !== transition.from) return "INVALID_STATE";
    nextStatus = transition.to;
    archivedFrom = null;
  }

  const changedAt = Date.now();
  await db.prepare(
    `UPDATE assignments
        SET status = ?, archived_from_status = ?, status_changed_at = ?, updated_at = ?
      WHERE id = ?`,
  ).bind(nextStatus, archivedFrom, changedAt, changedAt, assignmentId).run();
  return assignmentView({
    ...current,
    status: nextStatus,
    archived_from_status: archivedFrom,
    status_changed_at: changedAt,
    updated_at: changedAt,
  });
}
```

- [ ] **Step 5: Route archive scopes and state actions**

In `src/index.ts`, parse only `current` or `archived` for administrators, add an action validator, and route the patch:

```ts
function assignmentStateAction(value: unknown): AssignmentStateAction {
  if (value === "withdraw" || value === "publish" || value === "archive" || value === "unarchive") {
    return value;
  }
  throw new ApiError(400, "作业状态操作无效");
}

async function changeAssignmentState(request: Request, env: Env, idText: string) {
  requireSameOrigin(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  const result = await transitionAssignment(env.DB, Number(idText), assignmentStateAction(body.action));
  if (result === "NOT_FOUND") throw new ApiError(404, "作业不存在");
  if (result === "INVALID_STATE") throw new ApiError(409, "当前状态不能执行此操作，请刷新后重试");
  return json({ assignment: result });
}
```

The existing due-time edit route must reject archived assignments with 409. The upload target lookup must later include `status`; Task 3 completes upload blocking.

- [ ] **Step 6: Run lifecycle tests and the full API suite**

Run: `npm test -- --run test/api.test.ts`

Expected: all API tests pass.

- [ ] **Step 7: Commit lifecycle backend**

```bash
git add src/repository.ts src/index.ts test/api.test.ts
git commit -m "feat: add reversible assignment lifecycle"
```

### Task 3: Store and serve 1–5 images per submission

**Files:**
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Replace single-image expectations with multi-image API tests**

Add helpers and tests:

```ts
function imageFile(name: string, bytes: number[], type = "image/png") {
  return new File([new Uint8Array(bytes)], name, { type });
}

async function uploadImages(cookie: string, assignmentId: number, files: File[]) {
  const form = new FormData();
  for (const file of files) form.append("images", file);
  return api(`/api/assignments/${assignmentId}/submission`, {
    method: "POST",
    headers: { cookie },
    body: form,
  });
}

it("accepts five ordered images in one submission", async () => {
  const adminCookie = await loginAdmin();
  const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
  const assignment = await createAssignment(adminCookie, [student.id]);
  const cookie = await loginStudent("zhangsan");
  const response = await uploadImages(cookie, assignment.id,
    [1, 2, 3, 4, 5].map((value) => imageFile(`${value}.png`, [value])));
  const body = await response.json<{
    submission: { version: number; images: Array<{ id: number; position: number; url: string }> };
  }>();

  expect(response.status).toBe(201);
  expect(body.submission.version).toBe(1);
  expect(body.submission.images.map((image) => image.position)).toEqual([0, 1, 2, 3, 4]);
  expect((await env.SUBMISSIONS.list()).keys).toHaveLength(5);
});

it("rejects zero or more than five images", async () => {
  const adminCookie = await loginAdmin();
  const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
  const assignment = await createAssignment(adminCookie, [student.id]);
  const cookie = await loginStudent("zhangsan");

  expect((await uploadImages(cookie, assignment.id, [])).status).toBe(400);
  expect((await uploadImages(cookie, assignment.id,
    [1, 2, 3, 4, 5, 6].map((value) => imageFile(`${value}.png`, [value])))).status).toBe(400);
});

it("replaces the entire image group and increments once", async () => {
  const adminCookie = await loginAdmin();
  const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
  const assignment = await createAssignment(adminCookie, [student.id]);
  const cookie = await loginStudent("zhangsan");
  const first = await uploadImages(cookie, assignment.id, [
    imageFile("one.png", [1]), imageFile("two.png", [2]),
  ]);
  const firstBody = await first.json<{ submission: { id: number } }>();
  const second = await uploadImages(cookie, assignment.id, [imageFile("new.png", [3])]);
  const secondBody = await second.json<{ submission: { id: number; version: number; images: unknown[] } }>();

  expect(secondBody.submission.id).toBe(firstBody.submission.id);
  expect(secondBody.submission.version).toBe(2);
  expect(secondBody.submission.images).toHaveLength(1);
});

it("rejects an upload after the task is withdrawn", async () => {
  const adminCookie = await loginAdmin();
  const [student] = await addTestStudents(adminCookie, ["zhangsan"]);
  const assignment = await createAssignment(adminCookie, [student.id]);
  const cookie = await loginStudent("zhangsan");
  await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "withdraw" }),
  });
  expect((await uploadImages(cookie, assignment.id, [imageFile("one.png", [1])])).status)
    .toBe(409);
});
```

Update type/size/authorization tests to append repeated `images` fields and assert every returned image URL is private.

In `test/image-store.test.ts`, add:

```ts
it("rolls back a partially written image group", async () => {
  const values = new Map<string, ArrayBuffer>();
  const store = {
    put: async (key: string, value: ArrayBuffer) => {
      if (key === "two") throw new Error("temporary put failure");
      values.set(key, value);
    },
    delete: async (key: string) => { values.delete(key); },
  } as KVNamespace;
  await expect(putImagesWithRollback(store, [
    { key: "one", bytes: new Uint8Array([1]).buffer },
    { key: "two", bytes: new Uint8Array([2]).buffer },
  ])).rejects.toThrow("temporary put failure");
  expect(values.size).toBe(0);
});
```

This proves partial new groups are compensated.

- [ ] **Step 2: Run multi-image tests and verify they fail**

Run: `npm test -- --run test/api.test.ts -t "five ordered|zero or more|entire image group"`

Expected: FAIL because the handler still requires `image` and returns a singular URL.

- [ ] **Step 3: Add image views and compatibility reconciliation**

In `src/repository.ts`, add:

```ts
export interface SubmissionImageView {
  id: number;
  submissionId: number;
  objectKey: string;
  contentType: string;
  fileSize: number;
  position: number;
}

interface SubmissionImageRow {
  id: number;
  submission_id: number;
  object_key: string;
  content_type: string;
  file_size: number;
  position: number;
}

function submissionImageView(row: SubmissionImageRow): SubmissionImageView {
  return {
    id: row.id,
    submissionId: row.submission_id,
    objectKey: row.object_key,
    contentType: row.content_type,
    fileSize: row.file_size,
    position: row.position,
  };
}
```

Add `images: SubmissionImageView[]` to `SubmissionView` and to assignment/status submission summaries. Before reading image groups, reconcile legacy writes in one atomic batch:

```ts
export async function reconcileLegacySubmissionImages(db: D1Database): Promise<void> {
  const now = Date.now();
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT si.object_key, ?
         FROM submission_images si
         JOIN submissions s ON s.id = si.submission_id
        WHERE NOT EXISTS (
          SELECT 1 FROM submission_images first_image
           WHERE first_image.submission_id = s.id
             AND first_image.position = 0
             AND first_image.object_key = s.object_key
        )
          AND si.object_key <> s.object_key`,
    ).bind(now),
    db.prepare(
      `DELETE FROM submission_images
        WHERE submission_id IN (
          SELECT s.id FROM submissions s
           WHERE NOT EXISTS (
             SELECT 1 FROM submission_images first_image
              WHERE first_image.submission_id = s.id
                AND first_image.position = 0
                AND first_image.object_key = s.object_key
           )
        )`,
    ),
    db.prepare(
      `INSERT INTO submission_images
        (submission_id, object_key, content_type, file_size, position, created_at)
       SELECT s.id, s.object_key, s.content_type, s.file_size, 0, s.submitted_at
         FROM submissions s
        WHERE NOT EXISTS (
          SELECT 1 FROM submission_images si WHERE si.submission_id = s.id
        )`,
    ),
  ]);
}
```

Add a batched loader and call it after assignment/status queries so response models contain ordered image arrays:

```ts
async function imagesBySubmissionIds(
  db: D1Database,
  submissionIds: number[],
): Promise<Map<number, SubmissionImageView[]>> {
  const grouped = new Map<number, SubmissionImageView[]>();
  if (submissionIds.length === 0) return grouped;
  const placeholders = submissionIds.map(() => "?").join(",");
  const result = await db.prepare(
    `SELECT id, submission_id, object_key, content_type, file_size, position
       FROM submission_images
      WHERE submission_id IN (${placeholders})
      ORDER BY submission_id, position`,
  ).bind(...submissionIds).all<SubmissionImageRow>();
  for (const row of result.results) {
    const images = grouped.get(row.submission_id) ?? [];
    images.push(submissionImageView(row));
    grouped.set(row.submission_id, images);
  }
  return grouped;
}
```

`submissionById`, `listStudentAssignments`, and `assignmentStatus` must call `reconcileLegacySubmissionImages` first, load all required image rows in one query, and attach `images` to every non-null submission.

- [ ] **Step 4: Implement atomic metadata replacement**

Replace `saveSubmission` with `saveSubmissionWithImages`. It must accept all new object metadata, mirror the first image in legacy columns, queue the old image keys, replace image rows, and return the hydrated submission. Use D1 `batch` so queueing and metadata replacement roll back together:

```ts
export async function saveSubmissionWithImages(
  db: D1Database,
  values: {
    assignmentId: number;
    studentId: number;
    images: Array<{ objectKey: string; contentType: string; fileSize: number; position: number }>;
    submittedAt: number;
    isLate: boolean;
  },
): Promise<SubmissionView> {
  const first = values.images[0];
  const locate = "SELECT id FROM submissions WHERE assignment_id = ? AND student_id = ?";
  const statements = [
    db.prepare(
      `INSERT INTO submissions
        (assignment_id, student_id, object_key, content_type, file_size, version, submitted_at, is_late)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(assignment_id, student_id) DO UPDATE SET
         object_key = excluded.object_key,
         content_type = excluded.content_type,
         file_size = excluded.file_size,
         version = submissions.version + 1,
         submitted_at = excluded.submitted_at,
         is_late = excluded.is_late
       RETURNING id`,
    ).bind(values.assignmentId, values.studentId, first.objectKey, first.contentType,
      first.fileSize, values.submittedAt, values.isLate ? 1 : 0),
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT object_key, ? FROM submission_images
        WHERE submission_id = (${locate})`,
    ).bind(values.submittedAt, values.assignmentId, values.studentId),
    db.prepare(
      `DELETE FROM submission_images WHERE submission_id = (${locate})`,
    ).bind(values.assignmentId, values.studentId),
    ...values.images.map((image) => db.prepare(
      `INSERT INTO submission_images
        (submission_id, object_key, content_type, file_size, position, created_at)
       VALUES ((${locate}), ?, ?, ?, ?, ?)`,
    ).bind(values.assignmentId, values.studentId, image.objectKey, image.contentType,
      image.fileSize, image.position, values.submittedAt)),
  ];
  const results = await db.batch(statements);
  const submissionId = Number((results[0].results[0] as { id: number }).id);
  const saved = await submissionById(db, submissionId);
  if (!saved) throw new Error("SUBMISSION_SAVE_FAILED");
  return saved;
}
```

- [ ] **Step 5: Accept, store, and return repeated image fields**

In `src/index.ts`, replace the single file read with:

```ts
const images = form.getAll("images");
if (images.length < 1 || images.length > 5 || images.some((image) => !(image instanceof File))) {
  throw new ApiError(400, "请选择 1 至 5 张作业图片");
}
const files = images as File[];
for (const image of files) {
  if (!IMAGE_TYPES.has(image.type)) throw new ApiError(415, "仅支持 JPG、PNG、WebP 或 GIF 图片");
  if (image.size === 0) throw new ApiError(400, "图片不能为空");
  if (image.size > MAX_IMAGE_BYTES) throw new ApiError(413, "单张图片不能超过 8 MiB");
}
```

Replace `targetDeadline` with:

```ts
export async function targetAssignment(
  db: D1Database,
  assignmentId: number,
  studentId: number,
): Promise<{ dueAt: number; status: AssignmentStatus } | null> {
  const row = await db.prepare(
    `SELECT a.due_at, a.status
       FROM assignments a
       JOIN assignment_targets t ON t.assignment_id = a.id
      WHERE a.id = ? AND t.student_id = ?`,
  ).bind(assignmentId, studentId).first<{ due_at: number; status: AssignmentStatus }>();
  return row ? { dueAt: row.due_at, status: row.status } : null;
}
```

Reject a missing target with 403 and a non-published target with 409. Upload all files to fresh UUID keys, delete new keys on any KV or D1 failure, and call `saveSubmissionWithImages`. For this task, immediately call `deleteImages` on the previous submission image keys after D1 succeeds so the existing replacement tests remain green; Task 4 replaces that best-effort call with durable queue flushing. Serialize:

```ts
images: submission.images.map((image) => ({
  id: image.id,
  position: image.position,
  url: `/api/submission-images/${image.id}`,
}))
```

Put the sequential KV compensation in `src/image-store.ts` and use it from the handler:

```ts
export async function putImagesWithRollback(
  store: KVNamespace,
  images: Array<{ key: string; bytes: ArrayBuffer }>,
): Promise<void> {
  const written: string[] = [];
  try {
    for (const image of images) {
      await store.put(image.key, image.bytes);
      written.push(image.key);
    }
  } catch (error) {
    await Promise.allSettled(written.map((key) => store.delete(key)));
    throw error;
  }
}
```

Wrap `saveSubmissionWithImages` in `try/catch`; if D1 rejects, delete every fresh key with `Promise.allSettled` and rethrow so the old D1 submission remains authoritative.

- [ ] **Step 6: Add private image lookup and compatibility route**

Add repository lookups:

```ts
export async function submissionImageById(db: D1Database, imageId: number) {
  const row = await db.prepare(
    `SELECT si.id, si.submission_id, si.object_key, si.content_type, si.file_size, si.position,
            s.student_id
       FROM submission_images si
       JOIN submissions s ON s.id = si.submission_id
      WHERE si.id = ?`,
  ).bind(imageId).first<SubmissionImageRow & { student_id: number }>();
  return row ? { ...submissionImageView(row), studentId: row.student_id } : null;
}

export async function firstSubmissionImage(db: D1Database, submissionId: number) {
  const row = await db.prepare(
    `SELECT si.id, si.submission_id, si.object_key, si.content_type, si.file_size, si.position,
            s.student_id
       FROM submission_images si
       JOIN submissions s ON s.id = si.submission_id
      WHERE si.submission_id = ? ORDER BY si.position LIMIT 1`,
  ).bind(submissionId).first<SubmissionImageRow & { student_id: number }>();
  return row ? { ...submissionImageView(row), studentId: row.student_id } : null;
}
```

Route `GET /api/submission-images/:id` through the same session authorization as the current single-image route. Keep `GET /api/submissions/:id/image`, but call `firstSubmissionImage` instead of reading legacy columns.

- [ ] **Step 7: Run targeted and full tests**

Run: `npm test -- --run test/api.test.ts -t "image|submission"`

Expected: all image/submission tests pass.

Run: `npm test -- --run`

Expected: all test files pass.

- [ ] **Step 8: Commit multi-image backend**

```bash
git add src/image-store.ts src/repository.ts src/index.ts test/image-store.test.ts test/api.test.ts
git commit -m "feat: accept private multi-image submissions"
```

### Task 4: Make KV cleanup durable and delete archived assignments

**Files:**
- Modify: `src/image-store.ts`
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `test/image-store.test.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Write failing cleanup and archive-deletion tests**

Add a storage-unit test for partial failures and API tests for archive-only deletion:

```ts
it("reports successful and failed KV deletions", async () => {
  const store = {
    delete: async (key: string) => {
      if (key === "bad") throw new Error("temporary");
    },
  } as KVNamespace;
  await expect(deleteImages(store, ["good", "bad"])).resolves.toEqual({
    deleted: ["good"], failed: ["bad"],
  });
});

it("only permanently deletes archived assignments", async () => {
  const cookie = await loginAdmin();
  const [student] = await addTestStudents(cookie, ["zhangsan"]);
  const assignment = await createAssignment(cookie, [student.id]);

  const denied = await api(`/api/admin/assignments/${assignment.id}`, {
    method: "DELETE",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
  });
  expect(denied.status).toBe(409);

  await api(`/api/admin/assignments/${assignment.id}/state`, {
    method: "PATCH",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ action: "archive" }),
  });
  const deleted = await api(`/api/admin/assignments/${assignment.id}`, {
    method: "DELETE",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
  });
  expect(deleted.status).toBe(204);
});
```

Add a test that uploads five images before archive deletion and verifies D1 assignment/targets/submission/image rows and KV values are gone. Also import `markImageDeletesFailed` and add:

```ts
it("keeps failed KV deletes queued for retry", async () => {
  await env.DB.prepare(
    "INSERT INTO image_deletion_queue (object_key, queued_at) VALUES ('retry/key', ?)",
  ).bind(Date.now()).run();
  await markImageDeletesFailed(env.DB, ["retry/key"], "temporary");
  const row = await env.DB.prepare(
    "SELECT attempts, last_error FROM image_deletion_queue WHERE object_key = 'retry/key'",
  ).first();
  expect(row).toEqual({ attempts: 1, last_error: "temporary" });
});
```

- [ ] **Step 2: Verify cleanup tests fail**

Run: `npm test -- --run test/image-store.test.ts test/api.test.ts -t "deletion|permanently"`

Expected: FAIL because `deleteImages` returns void and the assignment DELETE route is absent.

- [ ] **Step 3: Return bounded deletion results from the storage adapter**

Change `src/image-store.ts`:

```ts
export async function deleteImages(
  store: KVNamespace,
  keys: string[],
): Promise<{ deleted: string[]; failed: string[] }> {
  const results = await Promise.allSettled(keys.map((key) => store.delete(key)));
  return keys.reduce((summary, key, index) => {
    summary[results[index].status === "fulfilled" ? "deleted" : "failed"].push(key);
    return summary;
  }, { deleted: [] as string[], failed: [] as string[] });
}
```

- [ ] **Step 4: Add queueing, flushing, and archive deletion repositories**

Add repository functions that queue image keys in the same D1 batch as destructive business changes. Add:

```ts
export async function deleteArchivedAssignment(
  db: D1Database,
  assignmentId: number,
): Promise<"NOT_FOUND" | "INVALID_STATE" | "DELETED"> {
  const assignment = await db.prepare("SELECT status FROM assignments WHERE id = ?")
    .bind(assignmentId).first<{ status: AssignmentStatus }>();
  if (!assignment) return "NOT_FOUND";
  if (assignment.status !== "archived") return "INVALID_STATE";
  const now = Date.now();
  await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO image_deletion_queue (object_key, queued_at)
       SELECT si.object_key, ? FROM submission_images si
       JOIN submissions s ON s.id = si.submission_id
       WHERE s.assignment_id = ?`,
    ).bind(now, assignmentId),
    db.prepare("DELETE FROM assignments WHERE id = ?").bind(assignmentId),
  ]);
  return "DELETED";
}

export async function queuedImageKeys(db: D1Database, limit = 50) {
  return (await db.prepare(
    "SELECT object_key FROM image_deletion_queue ORDER BY queued_at, object_key LIMIT ?",
  ).bind(limit).all<{ object_key: string }>()).results.map((row) => row.object_key);
}
```

Add the queue result functions:

```ts
export async function markImageDeletesSucceeded(db: D1Database, keys: string[]) {
  if (keys.length === 0) return;
  await db.batch(keys.map((key) =>
    db.prepare("DELETE FROM image_deletion_queue WHERE object_key = ?").bind(key)));
}

export async function markImageDeletesFailed(
  db: D1Database,
  keys: string[],
  error: string,
) {
  if (keys.length === 0) return;
  await db.batch(keys.map((key) => db.prepare(
    `UPDATE image_deletion_queue
        SET attempts = attempts + 1, last_error = ?
      WHERE object_key = ?`,
  ).bind(error, key)));
}
```

Refactor single-student and clear-student deletes with a shared `queueImagesAndDeleteStudents(db, studentId?)`. Its first D1 statement inserts every joined `submission_images.object_key` into the queue and its second statement deletes the selected student or all students; both statements run in one `db.batch`.

- [ ] **Step 5: Flush the queue after mutating requests**

In `src/index.ts`, add:

```ts
async function flushImageDeletionQueue(env: Env): Promise<void> {
  const keys = await queuedImageKeys(env.DB, 50);
  if (keys.length === 0) return;
  const result = await deleteImages(env.SUBMISSIONS, keys);
  if (result.deleted.length > 0) await markImageDeletesSucceeded(env.DB, result.deleted);
  if (result.failed.length > 0) {
    await markImageDeletesFailed(env.DB, result.failed, "KV_DELETE_FAILED");
  }
}
```

Call it after successful resubmission, student deletion, clear students, and archived assignment deletion. Failure to flush must not undo the already durable queue.

- [ ] **Step 6: Add the guarded DELETE route**

Implement and route:

```ts
async function removeArchivedAssignment(request: Request, env: Env, idText: string) {
  requireSameOrigin(request);
  await requireAdmin(request, env);
  const body = await readJsonObject(request);
  if (body.confirm !== "DELETE_ARCHIVED_ASSIGNMENT") {
    throw new ApiError(400, "需要确认永久删除归档任务");
  }
  const result = await deleteArchivedAssignment(env.DB, Number(idText));
  if (result === "NOT_FOUND") throw new ApiError(404, "作业不存在");
  if (result === "INVALID_STATE") throw new ApiError(409, "只有归档任务可以永久删除");
  await flushImageDeletionQueue(env);
  return new Response(null, { status: 204 });
}
```

Match `DELETE /api/admin/assignments/:id` after the state and status-specific routes so it cannot shadow them.

- [ ] **Step 7: Run cleanup and full suites**

Run: `npm test -- --run test/image-store.test.ts test/api.test.ts`

Expected: both files pass.

- [ ] **Step 8: Commit durable cleanup**

```bash
git add src/image-store.ts src/repository.ts src/index.ts test/image-store.test.ts test/api.test.ts
git commit -m "feat: clean archived assignment images safely"
```

### Task 5: Add testable browser image validation and compression

**Files:**
- Create: `public/image-tools.js`
- Create: `test/image-tools.test.js`
- Modify: `vitest.config.ts`

- [ ] **Step 1: Include JavaScript unit tests and write failing policy tests**

Change the Vitest include to:

```ts
include: ["test/**/*.test.{ts,js}"],
```

Create `test/image-tools.test.js` importing the desired API:

```js
import { describe, expect, it } from "vitest";
import { compressImage, scaledDimensions, validateImageFiles } from "../public/image-tools.js";

describe("image tools", () => {
  it("accepts one to five supported images", () => {
    const files = Array.from({ length: 5 }, (_, index) =>
      new File([String(index)], `${index}.png`, { type: "image/png" }));
    expect(validateImageFiles(files)).toEqual(files);
  });

  it("rejects more than five files", () => {
    const files = Array.from({ length: 6 }, (_, index) =>
      new File([String(index)], `${index}.png`, { type: "image/png" }));
    expect(() => validateImageFiles(files)).toThrow("最多选择 5 张图片");
  });

  it("scales the longest edge to 2000 pixels", () => {
    expect(scaledDimensions(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 });
  });

  it("reduces quality until the target size is reached", async () => {
    const source = new File([new Uint8Array(2_000_000)], "large.png", { type: "image/png" });
    const qualities = [];
    const result = await compressImage(source, {}, {
      decode: async () => ({ source: {}, width: 3000, height: 2000, close() {} }),
      encode: async (_source, _width, _height, quality) => {
        qualities.push(quality);
        return new Blob([new Uint8Array(Math.round(quality * 1_500_000))], { type: "image/jpeg" });
      },
    });
    expect(result.size).toBeLessThanOrEqual(1024 * 1024);
    expect(qualities.length).toBeGreaterThan(1);
  });

  it("keeps a valid original when browser compression is unavailable", async () => {
    const source = new File([new Uint8Array(2_000_000)], "large.png", { type: "image/png" });
    const result = await compressImage(source, {}, {
      decode: async () => { throw new Error("decoder unavailable"); },
      encode: async () => { throw new Error("not reached"); },
    });
    expect(result).toBe(source);
  });
});
```

- [ ] **Step 2: Run the image-tools tests and verify import failure**

Run: `npm test -- --run test/image-tools.test.js`

Expected: FAIL because `public/image-tools.js` does not exist.

- [ ] **Step 3: Implement the browser image module**

Create `public/image-tools.js` with exported constants, `validateImageFiles`, `scaledDimensions`, `formatBytes`, default canvas adapters, and `compressImage`. The compression loop must try qualities `[0.88, 0.8, 0.72, 0.64, 0.56]`, stop at or below 1 MiB, keep an original file already at or below 1 MiB, and never silently return a result above the server 8 MiB cap:

```js
export const MAX_IMAGE_COUNT = 5;
export const TARGET_IMAGE_BYTES = 1024 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export function validateImageFiles(files) {
  const list = [...files];
  if (list.length === 0) throw new Error("请至少选择 1 张图片");
  if (list.length > MAX_IMAGE_COUNT) throw new Error("最多选择 5 张图片");
  for (const file of list) {
    if (!IMAGE_TYPES.has(file.type)) throw new Error("仅支持 JPG、PNG、WebP 或 GIF 图片");
    if (file.size === 0) throw new Error("图片不能为空");
    if (file.size > MAX_IMAGE_BYTES) throw new Error("单张图片不能超过 8 MiB");
  }
  return list;
}

export function scaledDimensions(width, height, maxDimension = 2000) {
  const scale = Math.min(1, maxDimension / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export function formatBytes(bytes) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const browserAdapters = {
  async decode(file) {
    const bitmap = await createImageBitmap(file);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  },
  async encode(source, width, height, quality) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);
    return await new Promise((resolve, reject) => canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new Error("图片压缩失败")),
      "image/jpeg",
      quality,
    ));
  },
};

export async function compressImage(file, options = {}, adapters = browserAdapters) {
  if (file.size <= (options.targetBytes ?? TARGET_IMAGE_BYTES)) return file;
  let decoded;
  try {
    decoded = await adapters.decode(file);
    const { width, height } = scaledDimensions(decoded.width, decoded.height,
      options.maxDimension ?? 2000);
    let best;
    for (const quality of [0.88, 0.8, 0.72, 0.64, 0.56]) {
      best = await adapters.encode(decoded.source, width, height, quality);
      if (best.size <= (options.targetBytes ?? TARGET_IMAGE_BYTES)) break;
    }
    if (!best || best.size > MAX_IMAGE_BYTES) return file;
    return new File([best], file.name.replace(/\.[^.]+$/, ".jpg"), { type: "image/jpeg" });
  } catch {
    if (file.size <= MAX_IMAGE_BYTES) return file;
    throw new Error("图片压缩失败，请更换图片");
  } finally {
    decoded?.close();
  }
}
```

- [ ] **Step 4: Run unit and type checks**

Run: `npm test -- --run test/image-tools.test.js && npm run check`

Expected: 5 tests pass and TypeScript exits 0.

- [ ] **Step 5: Commit client image tools**

```bash
git add public/image-tools.js test/image-tools.test.js vitest.config.ts
git commit -m "feat: add browser image compression tools"
```

### Task 6: Build the student multi-image experience

> Before editing the UI, read and apply the available `frontend-design` skill. Preserve the approved paper-folder identity and the visual constraints in the design spec.

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Modify: `test/frontend.test.ts`

- [ ] **Step 1: Write failing static integration checks**

Extend `test/frontend.test.ts`:

```ts
import htmlSource from "../public/index.html?raw";

it("loads the app as a module for image tools", () => {
  expect(htmlSource).toContain('<script type="module" src="/app.js"></script>');
});

it("allows multiple image selection", () => {
  expect(appSource).toContain('name="images"');
  expect(appSource).toContain("multiple");
  expect(appSource).toContain('form.append("images", image)');
});
```

- [ ] **Step 2: Run checks and verify they fail**

Run: `npm test -- --run test/frontend.test.ts`

Expected: FAIL because the script is not a module and the generated input is singular.

- [ ] **Step 3: Convert the static entry to a module and import image tools**

Change `public/index.html` to `<script type="module" src="/app.js"></script>`. At the top of `public/app.js` import:

```js
import { compressImage, formatBytes, validateImageFiles } from "./image-tools.js";
```

Add `const preparedImages = new WeakMap();` to hold per-form compressed files without putting binary data into global JSON state.

- [ ] **Step 4: Render the multiple selector and accessible preview region**

Replace the generated student upload markup with:

```js
${assignment.submission ? `
  <div class="submission-gallery" aria-label="已提交的图片">
    ${assignment.submission.images.map((image) => `
      <a class="image-tile" href="${image.url}" target="_blank" rel="noopener">
        <img src="${image.url}" alt="第 ${image.position + 1} 张已提交图片" />
        <span>第 ${image.position + 1} 张</span>
      </a>`).join("")}
  </div>` : ""}
<form class="upload-zone submission-form" data-id="${assignment.id}"
      data-has-submission="${Boolean(assignment.submission)}">
  <label for="images-${assignment.id}">${assignment.submission ? "重新选择整组图片" : "选择作业图片"}</label>
  <input id="images-${assignment.id}" name="images" type="file" multiple
         accept="image/jpeg,image/png,image/webp,image/gif" required />
  <p class="image-progress" aria-live="polite">可选择 1～5 张，较大图片会自动压缩。</p>
  <div class="image-preview-grid"></div>
  <button class="button button-primary" type="submit">
    ${assignment.submission ? "整体重新提交" : "提交作业"}
  </button>
</form>
```

- [ ] **Step 5: Process selected files before submission**

Add `const previewUrls = new WeakMap();` and implement:

```js
function clearPreviewUrls(form) {
  for (const url of previewUrls.get(form) ?? []) URL.revokeObjectURL(url);
  previewUrls.delete(form);
}

async function prepareSubmissionImages(form, input) {
  const progress = $(".image-progress", form);
  const preview = $(".image-preview-grid", form);
  clearPreviewUrls(form);
  preparedImages.delete(form);
  preview.innerHTML = "";
  try {
    const files = validateImageFiles(input.files ?? []);
    progress.textContent = "正在处理图片…";
    const compressed = await Promise.all(files.map((file) => compressImage(file)));
    const urls = compressed.map((file) => URL.createObjectURL(file));
    previewUrls.set(form, urls);
    preparedImages.set(form, compressed);
    preview.innerHTML = compressed.map((file, index) => `
      <figure class="image-preview-card">
        <img src="${urls[index]}" alt="第 ${index + 1} 张待提交图片" />
        <figcaption><strong>第 ${index + 1} 张</strong><span>${escapeHtml(file.name)}</span><small>${formatBytes(file.size)}</small></figcaption>
      </figure>`).join("");
    progress.textContent = `已准备 ${compressed.length} 张图片`;
  } catch (error) {
    input.value = "";
    progress.textContent = error.message;
    toast(error.message, true);
  }
}
```

Call it from each submission input's `change` listener.

- [ ] **Step 6: Submit the full replacement group**

Replace `submitHomework` with:

```js
async function submitHomework(event) {
  event.preventDefault();
  const formElement = event.currentTarget;
  const button = $("button[type=submit]", formElement);
  const progress = $(".image-progress", formElement);
  const images = preparedImages.get(formElement) ?? [];
  if (images.length === 0) return toast("请先选择 1～5 张图片", true);
  if (formElement.dataset.hasSubmission === "true"
      && !confirm("本次图片会整体替换上一次提交，确定继续吗？")) return;

  const body = new FormData();
  for (const image of images) body.append("images", image);
  setBusy(button, true);
  progress.textContent = "正在上传…";
  try {
    const result = await api(`/api/assignments/${formElement.dataset.id}/submission`, {
      method: "POST", body,
    });
    clearPreviewUrls(formElement);
    preparedImages.delete(formElement);
    toast(result.submission.isLate ? "已补交，老师可以看到啦" : "提交成功");
    await loadStudentAssignments();
  } catch (error) {
    progress.textContent = error.message;
    toast(error.message, true);
  } finally {
    setBusy(button, false);
  }
}
```

- [ ] **Step 7: Add simple responsive gallery styles**

Add:

```css
.submission-gallery,
.image-preview-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0.9rem 0;
}
.image-tile,
.image-preview-card {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--ink);
  border-radius: 12px;
  background: var(--paper);
  box-shadow: 3px 3px 0 var(--line);
}
.image-tile img,
.image-preview-card img {
  display: block;
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
}
.image-tile span,
.image-preview-card figcaption { display: grid; gap: 0.15rem; padding: 0.55rem; }
.image-progress { min-height: 1.5em; color: var(--ink-soft); }
.submission-form input[type="file"],
.submission-form button { min-height: 44px; max-width: 100%; }
@media (min-width: 760px) {
  .submission-gallery, .image-preview-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
@media (min-width: 1120px) {
  .submission-gallery, .image-preview-grid { grid-template-columns: repeat(5, minmax(0, 1fr)); }
}
```

- [ ] **Step 8: Run frontend and full tests**

Run: `npm test -- --run test/frontend.test.ts test/image-tools.test.js && npm test -- --run`

Expected: all tests pass.

- [ ] **Step 9: Commit the student experience**

```bash
git add public/index.html public/app.js public/styles.css test/frontend.test.ts
git commit -m "feat: add responsive multi-image student uploads"
```

### Task 7: Build the teacher lifecycle controls and galleries

> Before editing the UI, read and apply the available `frontend-design` skill so the teacher and student surfaces remain one coherent visual system.

**Files:**
- Create: `public/assignment-ui.js`
- Create: `test/assignment-ui.test.js`
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`

- [ ] **Step 1: Write failing status-to-action tests**

Create `test/assignment-ui.test.js`:

```js
import { describe, expect, it } from "vitest";
import { actionsForStatus, stateLabel } from "../public/assignment-ui.js";

describe("assignment UI policy", () => {
  it("offers withdraw and archive for published tasks", () => {
    expect(actionsForStatus("published")).toEqual(["view", "withdraw", "archive"]);
  });
  it("offers publish and archive for withdrawn tasks", () => {
    expect(actionsForStatus("withdrawn")).toEqual(["view", "publish", "archive"]);
  });
  it("offers unarchive and delete for archived tasks", () => {
    expect(actionsForStatus("archived")).toEqual(["view", "unarchive", "delete"]);
    expect(stateLabel("archived")).toBe("已归档");
  });
});
```

- [ ] **Step 2: Verify the UI policy import fails**

Run: `npm test -- --run test/assignment-ui.test.js`

Expected: FAIL because `public/assignment-ui.js` does not exist.

- [ ] **Step 3: Implement the pure presentation policy**

Create `public/assignment-ui.js`:

```js
const policies = {
  published: { label: "已发布", actions: ["view", "withdraw", "archive"] },
  withdrawn: { label: "已撤销", actions: ["view", "publish", "archive"] },
  archived: { label: "已归档", actions: ["view", "unarchive", "delete"] },
};
const labels = {
  view: "查看提交", withdraw: "撤销任务", publish: "恢复发布",
  archive: "归档", unarchive: "取消归档", delete: "永久删除",
};

export function actionsForStatus(status) {
  return [...(policies[status]?.actions ?? [])];
}
export function stateLabel(status) {
  return policies[status]?.label ?? "未知状态";
}
export function actionLabel(action) {
  return labels[action] ?? action;
}
export function confirmationFor(action, archivedFromStatus = null) {
  if (action === "withdraw") return "撤销后学生将看不到这项任务，确定撤销吗？";
  if (action === "publish") return "恢复后目标学生可以继续查看和提交，确定恢复吗？";
  if (action === "archive") return "归档后任务会移入历史，学生将看不到它，确定归档吗？";
  if (action === "unarchive" && archivedFromStatus === "published") {
    return "取消归档后任务会重新对学生可见，确定继续吗？";
  }
  if (action === "unarchive") return "取消归档后任务会恢复为已撤销状态，确定继续吗？";
  return null;
}
export function deleteConfirmations() {
  return [
    "确定永久删除这项归档任务吗？",
    "任务、提交记录和全部图片都会永久删除，无法恢复。请再次确认。",
  ];
}
```

- [ ] **Step 4: Add current/archive segmented navigation**

In `public/index.html`, add two accessible buttons under the assignment panel heading:

```html
<div class="assignment-scope-switch" role="group" aria-label="任务范围">
  <button class="scope-button active" type="button" data-scope="current" aria-pressed="true">当前任务</button>
  <button class="scope-button" type="button" data-scope="archived" aria-pressed="false">历史归档</button>
</div>
```

- [ ] **Step 5: Load and render the selected administrator scope**

Import the policy and track the scope:

```js
import {
  actionLabel, actionsForStatus, confirmationFor, deleteConfirmations, stateLabel,
} from "./assignment-ui.js";

const state = { user: null, students: [], assignments: [], assignmentScope: "current" };

async function loadAdminAssignments() {
  const suffix = state.assignmentScope === "archived" ? "?scope=archived" : "";
  const result = await api(`/api/assignments${suffix}`);
  state.assignments = result.assignments;
  renderAdminSummary();
  renderAdminAssignments();
}

function assignmentActionMarkup(assignment) {
  return actionsForStatus(assignment.status).map((action) => `
    <button type="button"
      class="${action === "view" ? "button button-secondary" : action === "delete" ? "text-button danger-action" : "text-button"} assignment-action"
      data-action="${action}" data-id="${assignment.id}">${actionLabel(action)}</button>
  `).join("");
}
```

Use `stateLabel(assignment.status)` in each card badge. Render the due-time input and save button only when `assignment.status !== "archived"`.

- [ ] **Step 6: Wire guarded lifecycle actions**

Add:

```js
async function runAssignmentAction(button) {
  const assignment = state.assignments.find((item) => item.id === Number(button.dataset.id));
  if (!assignment) return toast("任务已变化，请刷新后重试", true);
  const action = button.dataset.action;
  if (action === "view") return openStatus(String(assignment.id));

  if (action === "delete") {
    const [first, second] = deleteConfirmations();
    if (!confirm(first) || !confirm(second)) return;
    await api(`/api/admin/assignments/${assignment.id}`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "DELETE_ARCHIVED_ASSIGNMENT" }),
    });
    toast("归档任务已永久删除");
  } else {
    const message = confirmationFor(action, assignment.archivedFromStatus);
    if (message && !confirm(message)) return;
    await api(`/api/admin/assignments/${assignment.id}/state`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    toast(`${actionLabel(action)}成功`);
  }
  await loadAdminAssignments();
}
```

Attach one listener to every rendered `.assignment-action`; wrap the call in `try/catch/finally` with `setBusy(button, true/false)` and `toast(error.message, true)`. Scope buttons update `state.assignmentScope`, their `active` class and `aria-pressed`, then await `loadAdminAssignments`. Do not remove a card before the server succeeds.

- [ ] **Step 7: Render all submission images in the status dialog**

Replace the singular image expression with:

```js
${student.submission ? `
  <div class="status-image-gallery">
    ${student.submission.images.map((image) => `
      <a href="${image.url}" target="_blank" rel="noopener">
        <img src="${image.url}"
          alt="${escapeHtml(student.name)} 的第 ${image.position + 1} 张作业图片" />
        <span>第 ${image.position + 1} 张</span>
      </a>`).join("")}
  </div>` : ""}
```

Keep missing students text-only.

- [ ] **Step 8: Refine compact visual hierarchy**

Add:

```css
.assignment-scope-switch { display: inline-flex; gap: 4px; padding: 4px; border: 1px solid var(--line); background: var(--paper-deep); }
.scope-button { min-height: 44px; border: 0; background: transparent; padding: 0.55rem 0.85rem; font-weight: 750; }
.scope-button.active { color: var(--white); background: var(--ink); }
.badge.published { color: var(--green); }
.badge.withdrawn { color: var(--ink); background: var(--yellow); }
.badge.archived { color: var(--ink-soft); background: var(--paper-deep); }
.assignment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; }
.danger-action { color: var(--red-deep); margin-inline-start: auto; }
.status-image-gallery { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.55rem; margin-top: 0.65rem; }
.status-image-gallery img { width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border: 1px solid var(--line); }
button:focus-visible, input:focus-visible, textarea:focus-visible, a:focus-visible { outline: 3px solid var(--yellow); outline-offset: 3px; }
@media (max-width: 640px) {
  .status-dialog { width: calc(100% - 20px); max-height: calc(100dvh - 20px); }
  .status-dialog #dialog-content { overflow-y: auto; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; transition: none !important; animation: none !important; }
}
```

- [ ] **Step 9: Run policy, frontend, and full suites**

Run: `npm test -- --run test/assignment-ui.test.js test/frontend.test.ts && npm test -- --run`

Expected: all tests pass.

- [ ] **Step 10: Commit teacher lifecycle UI**

```bash
git add public/assignment-ui.js test/assignment-ui.test.js public/index.html public/app.js public/styles.css
git commit -m "feat: add polished assignment archive controls"
```

### Task 8: Document, verify, migrate, and deploy

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Update operator and user documentation**

Add this user-facing section to `README.md` and update the existing single-image wording:

````md
## 多图提交和任务状态

- 学生每次选择 1～5 张图片；较大的手机图片会在浏览器中自动压缩后上传。
- 重新提交会用新的整组图片替换上一组，提交版本只增加一次。
- 已发布任务对学生可见；撤销任务会隐藏但可以恢复；归档任务进入老师的历史归档。
- 只有归档任务可以永久删除，删除会同时清理提交记录和全部 KV 图片。
- 老师与提交者本人可以查看私有图片，图片没有公开 KV 地址。

Workers KV Free 总存储为 1 GB。本系统以约 1 MiB/张为压缩目标；长期保存大量历史图片时应迁移到 R2 或付费对象存储。

升级已有部署：

```bash
npx wrangler d1 migrations apply homework-app-db --remote
npm run deploy
```

旧的 `/api/submissions/:submissionId/image` 兼容接口会继续返回第一张图片；新页面使用 `/api/submission-images/:imageId` 查看每张图片。
````

- [ ] **Step 2: Run local migration and full verification**

Run:

```bash
npm ci
npm run check
npm test -- --run
git diff --check
```

Expected: dependency install succeeds, TypeScript exits 0, every test passes, and `git diff --check` prints nothing.

- [ ] **Step 3: Commit documentation**

```bash
git add README.md
git commit -m "docs: explain multi-image assignment operations"
```

- [ ] **Step 4: Confirm the production migration list before writing**

Run: `npx wrangler d1 migrations list homework-app-db --remote`

Expected: `0002_multi_image_lifecycle.sql` is listed as unapplied and `0001_initial.sql` is already applied.

- [ ] **Step 5: Apply the additive production migration**

Run: `npx wrangler d1 migrations apply homework-app-db --remote`

Expected: migration 0002 applies successfully. Do not deploy if D1 reports any SQL failure.

- [ ] **Step 6: Verify migrated production counts without exposing private data**

Run:

```bash
npx wrangler d1 execute homework-app-db --remote --command "SELECT
  (SELECT COUNT(*) FROM assignments) AS assignment_count,
  (SELECT COUNT(*) FROM submissions) AS submission_count,
  (SELECT COUNT(*) FROM submission_images) AS image_count,
  (SELECT COUNT(*) FROM assignments WHERE status NOT IN ('published','withdrawn','archived')) AS invalid_status_count;"
```

Expected: `image_count` equals `submission_count` before the multi-image Worker is deployed, and `invalid_status_count` is 0.

- [ ] **Step 7: Deploy the new Worker and assets**

Run: `npm run deploy`

Expected: Wrangler uploads the Worker and modified static assets and prints the existing `homework-submit.xiaoxiao-homework.workers.dev` URL with a new version ID.

- [ ] **Step 8: Verify the public deployment without mutating class data**

Run:

```bash
DEPLOY_HOST=homework-submit.xiaoxiao-homework.workers.dev
EDGE_IP=$(dig @8.8.8.8 +short A "$DEPLOY_HOST" | rg -m1 '^[0-9]+(\.[0-9]+){3}$')
test -n "$EDGE_IP"
curl --connect-to "$DEPLOY_HOST:443:$EDGE_IP:443" -fsS "https://$DEPLOY_HOST/api/health"
cmp public/app.js <(curl --connect-to "$DEPLOY_HOST:443:$EDGE_IP:443" -fsS "https://$DEPLOY_HOST/app.js")
cmp public/image-tools.js <(curl --connect-to "$DEPLOY_HOST:443:$EDGE_IP:443" -fsS "https://$DEPLOY_HOST/image-tools.js")
cmp public/assignment-ui.js <(curl --connect-to "$DEPLOY_HOST:443:$EDGE_IP:443" -fsS "https://$DEPLOY_HOST/assignment-ui.js")
test "$(curl --connect-to "$DEPLOY_HOST:443:$EDGE_IP:443" -sS -o /dev/null -w '%{http_code}' "https://$DEPLOY_HOST/api/me")" = 401
```

Expected: health returns `{"ok":true}`, all three `cmp` commands exit 0, and the unauthenticated `/api/me` check exits 0. Do not create students, assignments, or submissions in production because the user elected to perform interaction testing.

- [ ] **Step 9: Run final repository verification**

Run:

```bash
npm run check
npm test -- --run
git status --short
git log -1 --oneline
```

Expected: checks pass, all tests pass, the working tree is clean, and the latest commit is the documentation update or a later verified implementation commit.
