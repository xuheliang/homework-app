# Classroom Workflows Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add class-based roster management and Excel import, searchable students, 12-image and short-answer submissions, versioned teacher feedback, student reminders, on-demand signed image access, and safe monthly cleanup without deploying during development.

**Architecture:** Keep the existing framework-free TypeScript Worker/CloudBase API and static ES-module frontend. Add focused pure modules for input validation, roster parsing, reminders, and frontend state; keep D1 and CloudBase PostgreSQL repository behavior equivalent through explicit RPC operations. Preserve assignment targets as publish-time snapshots, use database transactions for submission/cleanup consistency, and use private CloudBase signed URLs only after authorization.

**Tech Stack:** TypeScript 5.9, Cloudflare Workers/D1 test runtime, Tencent CloudBase PostgreSQL and private storage, `@cloudbase/js-sdk`, `read-excel-file/universal`, vanilla HTML/CSS/ES modules, Vitest and happy-dom.

---

## Phase 1 — Classes, search, and roster import

### Task 1: Add compatible database schema

**Files:**
- Create: `migrations/0004_classroom_workflows.sql`
- Create: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Modify: `test/migration.test.ts`
- Modify: `test/cloudbase-migration.test.ts`

- [ ] **Step 1: Write failing migration assertions**

Add assertions for `classes`, `class_id`, question/answer/feedback/reminder/import tables, `thumbnail_key`, and image positions through 11:

```ts
expect(migration).toContain("CREATE TABLE classes");
expect(migration).toContain("class_id INTEGER");
expect(migration).toContain("CREATE TABLE assignment_questions");
expect(migration).toContain("CREATE TABLE submission_answers");
expect(migration).toContain("CREATE TABLE submission_feedback");
expect(migration).toContain("CREATE TABLE submission_answer_feedback");
expect(migration).toContain("CREATE TABLE student_reminder_reads");
expect(migration).toContain("CREATE TABLE student_import_previews");
expect(migration).toContain("position BETWEEN 0 AND 11");
expect(migration).toContain("thumbnail_key");
```

- [ ] **Step 2: Run the migration tests and verify RED**

Run: `npx vitest run test/migration.test.ts test/cloudbase-migration.test.ts`

Expected: FAIL because migration `0004` and the CloudBase classroom migration do not exist.

- [ ] **Step 3: Add the D1 schema migration**

Create all tables and indexes from the design. Rebuild `submission_images` so its position constraint allows 0–11 and add nullable thumbnail metadata:

```sql
CREATE TABLE classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE CHECK (length(trim(name)) BETWEEN 1 AND 50),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE students ADD COLUMN class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL;
CREATE INDEX idx_students_class_active_name ON students(class_id, active, login_name);

CREATE TABLE assignment_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 19),
  prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 500),
  required INTEGER NOT NULL CHECK (required IN (0, 1)),
  max_chars INTEGER NOT NULL CHECK (max_chars BETWEEN 1 AND 2000),
  UNIQUE (assignment_id, position)
);

CREATE TABLE submission_answers (
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES assignment_questions(id) ON DELETE CASCADE,
  answer TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (submission_id, question_id)
);

CREATE TABLE submission_feedback (
  submission_id INTEGER PRIMARY KEY REFERENCES submissions(id) ON DELETE CASCADE,
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at INTEGER NOT NULL
);

CREATE TABLE submission_answer_feedback (
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES assignment_questions(id) ON DELETE CASCADE,
  comment TEXT NOT NULL CHECK (length(comment) BETWEEN 1 AND 2000),
  reviewed_version INTEGER NOT NULL CHECK (reviewed_version > 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (submission_id, question_id)
);

CREATE TABLE student_reminder_reads (
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('new_assignment','due_soon','overdue','feedback_updated')),
  source_version TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (student_id, assignment_id, kind)
);

CREATE TABLE student_import_previews (
  token_hash TEXT PRIMARY KEY,
  owner_session_hash TEXT NOT NULL,
  class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
  file_sha256 TEXT NOT NULL,
  preview TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_student_import_previews_expires ON student_import_previews(expires_at);
```

Rebuild `submission_images` under `PRAGMA foreign_keys = OFF`, copy all old rows, drop the old table, rename the replacement, recreate unique indexes, and restore `PRAGMA foreign_keys = ON`.

- [ ] **Step 4: Add the equivalent PostgreSQL schema migration**

Use `BIGINT`, `BOOLEAN`, and `JSONB`; drop `submission_images_position_check`, add `CHECK (position BETWEEN 0 AND 11)`, add `thumbnail_key TEXT UNIQUE` and `thumbnail_size BIGINT CHECK (thumbnail_size IS NULL OR thumbnail_size > 0)`. Create the same tables and indexes as D1. Repository-operation helper functions are added alongside their tested callers in Tasks 3–12, so this first schema commit contains no unused RPC entry points.

- [ ] **Step 5: Run migration tests and apply the D1 migration**

Run: `npx vitest run test/migration.test.ts test/cloudbase-migration.test.ts`

Expected: PASS.

Run: `npm test -- --run test/api.test.ts`

Expected: existing API tests apply all migrations and PASS.

- [ ] **Step 6: Commit the schema**

```bash
git add migrations/0004_classroom_workflows.sql cloudbase/migrations/20260906000000_classroom_workflows.sql test/migration.test.ts test/cloudbase-migration.test.ts
git commit -m "feat: add classroom workflow schema"
```

### Task 2: Add domain validators and Beijing month boundaries

**Files:**
- Create: `src/classroom-domain.ts`
- Create: `test/classroom-domain.test.ts`

- [ ] **Step 1: Write failing pure-domain tests**

Cover normalized class names, question limits, Unicode character counting, unique positive IDs, and Beijing month boundaries:

```ts
expect(parseClassName("  一年级 1 班 ")).toBe("一年级 1 班");
expect(() => parseQuestions(Array.from({ length: 21 }, (_, i) => ({
  prompt: `题目${i}`, required: true, maxChars: 80,
})))).toThrow("简答题不能超过 20 道");
expect(answerLength("数学😀")).toBe(3);
expect(parseTargetSelection([1, 1, 2])).toEqual([1, 2]);
expect(beijingMonthBounds("2026-08")).toEqual({
  start: Date.parse("2026-07-31T16:00:00.000Z"),
  end: Date.parse("2026-08-31T16:00:00.000Z"),
});
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npx vitest run test/classroom-domain.test.ts`

Expected: FAIL because `src/classroom-domain.ts` does not exist.

- [ ] **Step 3: Implement the pure domain API**

Export the shared constants and exact signatures:

```ts
export const MAX_STUDENTS = 500;
export const MAX_QUESTIONS = 20;
export const MAX_IMAGES = 12;
export const MAX_ANSWER_CHARS = 2000;
export const MAX_FEEDBACK_CHARS = 2000;

export interface QuestionInput {
  prompt: string;
  required: boolean;
  maxChars: number;
}

export function parseClassName(value: unknown): string;
export function parseQuestions(value: unknown): QuestionInput[];
export function parseTargetSelection(value: unknown, allowEmpty?: boolean): number[];
export function answerLength(value: string): number;
export function validateAnswers(
  questions: Array<QuestionInput & { id: number }>,
  value: unknown,
): Array<{ questionId: number; answer: string }>;
export function beijingMonthBounds(month: string): { start: number; end: number };
export function monthlyConfirmText(month: string): string;
```

Use `Array.from(text).length` for user-visible character counts and explicit UTC conversion for Beijing boundaries; do not rely on the host time zone.

- [ ] **Step 4: Run the test and verify GREEN**

Run: `npx vitest run test/classroom-domain.test.ts`

Expected: PASS.

- [ ] **Step 5: Commit the domain module**

```bash
git add src/classroom-domain.ts test/classroom-domain.test.ts
git commit -m "feat: add classroom domain validation"
```

### Task 3: Implement class repository behavior and publish-time target snapshots

**Files:**
- Modify: `src/repository.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/class-repository.test.ts`

- [ ] **Step 1: Write failing repository tests**

Use the D1 test database to cover class CRUD, nullable membership, global search, delete-to-unassigned, and target snapshots:

```ts
const first = await createClass(env.DB, "一年级 1 班", now);
const second = await createClass(env.DB, "一年级 2 班", now);
await moveStudentToClass(env.DB, student.id, first.id);
const assignment = await createAssignmentRecord(env.DB, "练习", dueAt, [student.id], []);
await moveStudentToClass(env.DB, student.id, second.id);
expect((await assignmentStatus(env.DB, assignment.id))!.students[0].classId).toBe(first.id);
await deleteClass(env.DB, second.id);
expect((await searchStudents(env.DB, { query: student.loginName, limit: 20 }))[0].classId).toBeNull();
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npx vitest run test/class-repository.test.ts`

Expected: FAIL because class repository functions do not exist.

- [ ] **Step 3: Add repository types and functions**

Add `ClassView` and extend `StudentView` with `classId` and `className`. Implement matching D1 SQL and CloudBase RPC calls for:

```ts
export function listClasses(db: HomeworkDatabase): Promise<ClassView[]>;
export function createClass(db: HomeworkDatabase, name: string, now?: number): Promise<ClassView>;
export function renameClass(db: HomeworkDatabase, classId: number, name: string, now?: number): Promise<ClassView | null>;
export function deleteClass(db: HomeworkDatabase, classId: number): Promise<boolean>;
export function moveStudentToClass(db: HomeworkDatabase, studentId: number, classId: number | null): Promise<boolean>;
export function searchStudents(
  db: HomeworkDatabase,
  options: { classId?: number | null; query?: string; limit: number },
): Promise<StudentView[]>;
export function resolveAssignmentTargets(
  db: HomeworkDatabase,
  input: { classIds: number[]; includeStudentIds: number[]; excludeStudentIds: number[] },
): Promise<number[]>;
```

When `createAssignmentRecord` writes targets, also preserve `class_id_at_publish` on `assignment_targets`; status responses use the snapshot field, not the student's current class.

- [ ] **Step 4: Add equivalent CloudBase RPC operations**

Implement `list_classes`, `create_class`, `rename_class`, `delete_class`, `move_student_to_class`, `search_students`, and `resolve_assignment_targets` in `homework_classroom_operation`. Use row locks for rename/delete, `ON DELETE SET NULL` for members, and deterministic `login_name` ordering.

- [ ] **Step 5: Run repository and existing API tests**

Run: `npx vitest run test/class-repository.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit class persistence**

```bash
git add src/repository.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/class-repository.test.ts
git commit -m "feat: persist classes and assignment target snapshots"
```

### Task 4: Parse and preview Excel/CSV rosters

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `src/roster-import.ts`
- Create: `test/roster-import.test.ts`

- [ ] **Step 1: Install the pinned parser dependency**

Run: `npm install read-excel-file@9.2.0`

Expected: dependency and lockfile update without audit errors that block installation.

- [ ] **Step 2: Write failing parser and classification tests**

Test the pure row classifier with header lookup, file duplicates, existing names, invalid names, and CSV formula escaping:

```ts
const preview = classifyRosterRows(
  [["学生姓名"], ["zhangsan"], [" ZhangSan "], ["lisi"], ["=cmd"]],
  new Set(["lisi"]),
);
expect(preview.importable.map((row) => row.loginName)).toEqual(["zhangsan"]);
expect(preview.fileDuplicates).toHaveLength(1);
expect(preview.existing).toHaveLength(1);
expect(preview.invalid).toHaveLength(1);
expect(escapeCsvCell("=2+2")).toBe("'=2+2");
```

- [ ] **Step 3: Run the test and verify RED**

Run: `npx vitest run test/roster-import.test.ts`

Expected: FAIL because the roster parser does not exist.

- [ ] **Step 4: Implement bounded parsing**

Export:

```ts
export const MAX_ROSTER_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ROSTER_ROWS = 500;
export async function readRosterRows(file: File): Promise<unknown[][]>;
export function classifyRosterRows(rows: unknown[][], existing: Set<string>): RosterPreview;
export function rosterErrorsCsv(preview: RosterPreview): string;
export function hashImportToken(token: string): Promise<string>;
```

Use `readSheet(file, { sheet: 1 })` from `read-excel-file/universal` for `.xlsx`; parse UTF-8 CSV with a small RFC 4180 state machine that handles quotes and CRLF. Reject other extensions, files over 2 MiB, more than 500 data rows, missing `学生姓名`, and any cell name longer than the existing login-name limit.

- [ ] **Step 5: Run parser tests and CloudBase build**

Run: `npx vitest run test/roster-import.test.ts && npm run check:cloudbase`

Expected: PASS and the universal parser bundles for Node 20.

- [ ] **Step 6: Commit roster parsing**

```bash
git add package.json package-lock.json src/roster-import.ts test/roster-import.test.ts
git commit -m "feat: parse Excel and CSV student rosters"
```

### Task 5: Expose class, search, and import APIs

**Files:**
- Modify: `src/index.ts`
- Modify: `src/repository.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/class-api.test.ts`

- [ ] **Step 1: Write failing HTTP tests**

Cover admin-only class CRUD, search, move, import preview/commit, expired tokens, duplicate skipping, and the raised student cap of 500. Verify all writes reject missing/wrong `Origin`.

```ts
const preview = await api("/api/admin/student-imports/preview", {
  method: "POST",
  headers: { cookie: adminCookie },
  body: rosterForm(csvFile("学生姓名\r\nzhangsan\r\nlisi\r\n"), classId),
});
expect(preview.status).toBe(200);
const token = (await preview.json<{ token: string }>()).token;
const committed = await api("/api/admin/student-imports/commit", {
  method: "POST",
  headers: { cookie: adminCookie, "content-type": "application/json" },
  body: JSON.stringify({ token }),
});
expect(await committed.json()).toMatchObject({ added: 2, skipped: 0 });
```

- [ ] **Step 2: Run the HTTP test and verify RED**

Run: `npx vitest run test/class-api.test.ts`

Expected: FAIL with 404 for the new endpoints.

- [ ] **Step 3: Add request handlers and routes**

Implement exact endpoints from the design. Reuse `requireAdmin`, `requireSameOrigin`, `parseClassName`, and existing generic login-name validation. Generate 32 random bytes for the import token, return the raw base64url token only once, store only SHA-256 hashes, set expiry to `Date.now() + 15 * 60_000`, and bind the preview to `session.tokenHash`.

- [ ] **Step 4: Add import preview repository operations**

Add D1 and CloudBase operations `save_student_import_preview`, `consume_student_import_preview`, and `delete_expired_student_import_previews`. Commit uses a transaction and `ON CONFLICT(login_name) DO NOTHING`, returning exact added and skipped rows.

- [ ] **Step 5: Run class API and regression tests**

Run: `npx vitest run test/class-api.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit class and import APIs**

```bash
git add src/index.ts src/repository.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/class-api.test.ts
git commit -m "feat: add class and roster import APIs"
```

## Phase 2 — Questions, answers, feedback, and reminders

### Task 6: Persist questions and snapshot class targets at assignment creation

**Files:**
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/question-api.test.ts`

- [ ] **Step 1: Write failing assignment tests**

Create an assignment using a class plus include/exclude students and two questions; assert the final target set is a fixed snapshot and question order is preserved. Reject 21 questions, invalid max characters, empty final targets, missing classes, and attempts to edit questions after publish.

- [ ] **Step 2: Run the test and verify RED**

Run: `npx vitest run test/question-api.test.ts`

Expected: FAIL because assignment creation ignores classes and questions.

- [ ] **Step 3: Extend assignment request parsing**

Accept this shape while preserving legacy `studentIds` requests:

```ts
interface CreateAssignmentBody {
  content: string;
  dueAt: string;
  classIds?: number[];
  includeStudentIds?: number[];
  excludeStudentIds?: number[];
  studentIds?: number[];
  questions?: Array<{ prompt: string; required: boolean; maxChars: number }>;
}
```

Legacy `studentIds` becomes `includeStudentIds`. New requests resolve class membership, apply explicit additions and exclusions, and write targets/questions in one transaction.

- [ ] **Step 4: Extend repository views and CloudBase JSON helpers**

Add `questions` to `AssignmentView`, return it from `homework_assignment_json`, and update `create_assignment` to insert ordered questions with the same transaction as targets. Do not permit question mutation through `update_assignment`.

- [ ] **Step 5: Run question and assignment regression tests**

Run: `npx vitest run test/question-api.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit assignment questions**

```bash
git add src/repository.ts src/index.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/question-api.test.ts
git commit -m "feat: add short-answer questions to assignments"
```

### Task 7: Submit 12 images and answers atomically

**Files:**
- Modify: `src/index.ts`
- Modify: `src/repository.ts`
- Modify: `public/image-tools.js`
- Modify: `test/api.test.ts`
- Modify: `test/image-tools.test.js`
- Create: `test/submission-answers.test.ts`

- [ ] **Step 1: Change tests to require 12-image support**

Replace five-image expectations with 12, reject 13, and raise the accepted compressed group target to 10 MiB with a 24 MiB server hard limit. Add answer validation tests for missing required answers, optional blanks, Unicode limits, unknown question IDs, and simultaneous image/answer replacement.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx vitest run test/image-tools.test.js test/submission-answers.test.ts test/api.test.ts -t "twelve|thirteen|answers|image group"`

Expected: FAIL because the current limit is five and submissions have no answers.

- [ ] **Step 3: Update image constants and form parsing**

Set:

```ts
const MAX_IMAGE_COUNT = 12;
const TARGET_IMAGE_BYTES = 800 * 1024;
const MAX_PREPARED_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_REQUEST_IMAGE_BYTES = 24 * 1024 * 1024;
```

Read `answers` from a multipart JSON field, validate it against the assignment's stored questions, and keep the existing per-file 8 MiB hard limit.

- [ ] **Step 4: Save images and answers in one repository operation**

Extend `saveSubmissionWithImages` input to include `answers`. D1 batches the submission upsert, image replacement, and answer replacement using the existing version eligibility snapshot. CloudBase `save_submission_with_images` performs the same work in a PostgreSQL transaction/function. A failure leaves the prior image and answer group intact and queues any fresh object keys that could not be rolled back.

- [ ] **Step 5: Run focused and complete API tests**

Run: `npx vitest run test/image-tools.test.js test/submission-answers.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit submission expansion**

```bash
git add src/index.ts src/repository.ts public/image-tools.js test/api.test.ts test/image-tools.test.js test/submission-answers.test.ts cloudbase/migrations/20260906000000_classroom_workflows.sql
git commit -m "feat: submit twelve images and short answers"
```

### Task 8: Add versioned per-question and overall feedback

**Files:**
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/feedback-api.test.ts`

- [ ] **Step 1: Write failing feedback tests**

Assert administrator-only writes, per-question ownership, blank-as-delete, 2000-character limit, overall feedback, exact `expectedVersion`, 409 after resubmission, retained stale feedback, and cascade deletion.

```ts
const saved = await api(`/api/admin/submissions/${submission.id}/feedback`, {
  method: "PUT",
  headers: { cookie: adminCookie, "content-type": "application/json" },
  body: JSON.stringify({
    expectedVersion: 2,
    overallComment: "整体很好",
    questionComments: [{ questionId, comment: "请补充符号变化" }],
  }),
});
expect(saved.status).toBe(200);
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npx vitest run test/feedback-api.test.ts`

Expected: FAIL with 404 for the feedback endpoint.

- [ ] **Step 3: Implement feedback repository operation**

Add `saveSubmissionFeedback(db, { submissionId, expectedVersion, overallComment, questionComments, updatedAt })`. Lock/read the submission, reject version mismatch with a typed `SubmissionVersionConflictError`, validate every question belongs to the same assignment, upsert nonempty comments, delete blank comments, and return the updated feedback view.

- [ ] **Step 4: Add the protected endpoint and response views**

Add `PUT /api/admin/submissions/:id/feedback`; map version conflict to 409. Include answers and feedback in student assignment and administrator status views, with `isStale: reviewedVersion < submission.version` derived server-side.

- [ ] **Step 5: Run feedback and regression tests**

Run: `npx vitest run test/feedback-api.test.ts test/submission-answers.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit feedback**

```bash
git add src/repository.ts src/index.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/feedback-api.test.ts
git commit -m "feat: add versioned teacher feedback"
```

### Task 9: Derive and persist student reminder read state

**Files:**
- Create: `src/reminders.ts`
- Create: `test/reminders.test.ts`
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/reminder-api.test.ts`

- [ ] **Step 1: Write failing reminder derivation tests**

Use a fixed `now` and cover all four kinds, order, due-soon suppression after submission, overdue suppression after submission, feedback source versions, and matching/mismatching read receipts.

- [ ] **Step 2: Run the pure test and verify RED**

Run: `npx vitest run test/reminders.test.ts`

Expected: FAIL because `src/reminders.ts` does not exist.

- [ ] **Step 3: Implement the pure reminder engine**

Export:

```ts
export type ReminderKind = "new_assignment" | "due_soon" | "overdue" | "feedback_updated";
export interface ReminderView {
  assignmentId: number;
  kind: ReminderKind;
  sourceVersion: string;
  unread: boolean;
  occurredAt: number;
}
export function deriveReminders(input: ReminderDerivationInput): ReminderView[];
```

Priority is `feedback_updated`, `due_soon`, `overdue`, `new_assignment`, then newest `occurredAt`.

- [ ] **Step 4: Add repository reads and HTTP endpoints**

Implement `listReminderInputs`, `listReminderReads`, and `markReminderRead` for D1 and CloudBase. Add `GET /api/reminders` and same-origin `POST /api/reminders/read`. The read request includes `assignmentId`, `kind`, and the returned `sourceVersion`; reject stale versions with 409.

- [ ] **Step 5: Run reminder and API tests**

Run: `npx vitest run test/reminders.test.ts test/reminder-api.test.ts`

Expected: PASS with no timer-based reminder tests because reminders are request-derived.

- [ ] **Step 6: Commit reminders**

```bash
git add src/reminders.ts test/reminders.test.ts src/repository.ts src/index.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/reminder-api.test.ts
git commit -m "feat: add student reminder inbox"
```

## Phase 3 — Image thumbnails and signed access

### Task 10: Generate thumbnails and persist their metadata

**Files:**
- Modify: `public/image-tools.js`
- Modify: `test/image-tools.test.js`
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `src/image-store.ts`
- Create: `test/thumbnail-api.test.ts`

- [ ] **Step 1: Write failing thumbnail tests**

Test `createImageAssets(file)` returns a main image and a <=480px thumbnail, submission multipart requires one thumbnail per image, replacement queues both old object kinds, and partial upload failure rolls back both new kinds.

- [ ] **Step 2: Run tests and verify RED**

Run: `npx vitest run test/image-tools.test.js test/thumbnail-api.test.ts test/image-store.test.ts`

Expected: FAIL because only main images are generated and stored.

- [ ] **Step 3: Implement browser asset generation**

Replace the single-file compressor entry point with:

```js
export async function createImageAssets(file) {
  const image = await compressImage(file, { maxEdge: 2000, targetBytes: 800 * 1024 });
  const thumbnail = await compressImage(file, { maxEdge: 480, targetBytes: 80 * 1024 });
  return { image, thumbnail };
}
```

Keep GIF main-image compatibility and produce a static JPEG/WebP thumbnail. Preserve object URL cleanup and sequential processing to cap browser memory.

- [ ] **Step 4: Store aligned main and thumbnail objects**

Append multipart fields `images` and `thumbnails` in matching order. Validate counts, types, nonempty values, and thumbnail size <=200 KiB. Extend image repository input/output with `thumbnailObjectKey` and `thumbnailSize`; queue both keys on replacement, student deletion, assignment deletion, and monthly cleanup.

- [ ] **Step 5: Run thumbnail and submission tests**

Run: `npx vitest run test/image-tools.test.js test/thumbnail-api.test.ts test/submission-answers.test.ts test/image-store.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit thumbnails**

```bash
git add public/image-tools.js test/image-tools.test.js src/repository.ts src/index.ts src/image-store.ts test/thumbnail-api.test.ts cloudbase/migrations/20260906000000_classroom_workflows.sql
git commit -m "feat: generate private homework thumbnails"
```

### Task 11: Add authorized on-demand signed image links

**Files:**
- Modify: `src/platform.ts`
- Modify: `src/cloudbase/storage.ts`
- Modify: `src/index.ts`
- Modify: `test/cloudbase-storage.test.ts`
- Create: `test/image-links-api.test.ts`

- [ ] **Step 1: Write failing storage and API tests**

Assert CloudBase calls `createSignedUrls(paths, 600)`, lists contain only image IDs/counts, owner/admin may request thumbnail or original links, other students get 403, and D1/KV falls back to the existing protected same-origin route.

- [ ] **Step 2: Run tests and verify RED**

Run: `npx vitest run test/cloudbase-storage.test.ts test/image-links-api.test.ts`

Expected: FAIL because `HomeworkImageStore` has no signed URL capability and list responses eagerly include URLs.

- [ ] **Step 3: Extend the image store contract**

Add:

```ts
export interface HomeworkImageStore {
  put(key: string, value: ArrayBuffer): Promise<void>;
  get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null>;
  delete(key: string): Promise<void>;
  signedUrls?(keys: string[], expiresInSeconds: number): Promise<Map<string, string>>;
}
```

`createCloudBaseStorage` uses bucket `createSignedUrls`; validate every returned URL is HTTPS and associated with the requested path.

- [ ] **Step 4: Add image-link routes and remove eager URLs**

Add `GET /api/submissions/:id/image-links?kind=thumbnail|original`. Authorize against the submission owner/admin, return ordered `{ imageId, position, url }` entries, and use 600-second signed links where available. For stores without `signedUrls`, return protected routes. Assignment/status views return `{ id, position, thumbnailAvailable }` only.

- [ ] **Step 5: Run storage, access-control, and regression tests**

Run: `npx vitest run test/cloudbase-storage.test.ts test/image-links-api.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit on-demand access**

```bash
git add src/platform.ts src/cloudbase/storage.ts src/index.ts test/cloudbase-storage.test.ts test/image-links-api.test.ts test/api.test.ts
git commit -m "feat: load private image links on demand"
```

## Phase 4 — Monthly cleanup and frontend integration

### Task 12: Implement safe monthly preview and deletion

**Files:**
- Modify: `src/repository.ts`
- Modify: `src/index.ts`
- Modify: `cloudbase/migrations/20260906000000_classroom_workflows.sql`
- Create: `test/monthly-cleanup-api.test.ts`
- Modify: `cloudbaserc.json`
- Modify: `test/cloudbase-config.test.ts`

- [ ] **Step 1: Write failing cleanup tests**

Use assignments immediately before, inside, and after a Beijing month. Assert preview counts all statuses and totals main/thumbnail bytes; reject future/invalid months, wrong phrases, and stale summaries; delete all related rows; queue all object keys; return zero safely on a repeat request. Assert the trigger is `0 0 3 * * 1 *` and named `cleanup-weekly`.

- [ ] **Step 2: Run tests and verify RED**

Run: `npx vitest run test/monthly-cleanup-api.test.ts test/cloudbase-config.test.ts`

Expected: monthly endpoints fail with 404; the trigger assertion passes only if the earlier local weekly change is present.

- [ ] **Step 3: Add preview and delete repository transactions**

Export:

```ts
export interface MonthlyCleanupPreview {
  month: string;
  assignments: number;
  targets: number;
  submissions: number;
  originals: number;
  thumbnails: number;
  bytes: number;
}
export function previewMonthlyCleanup(db: HomeworkDatabase, bounds: MonthBounds): Promise<MonthlyCleanupPreview>;
export function deleteMonthlyAssignments(
  db: HomeworkDatabase,
  bounds: MonthBounds,
  expected: MonthlyCleanupPreview,
  now?: number,
): Promise<MonthlyCleanupPreview | "PREVIEW_CHANGED">;
```

The delete transaction recalculates the preview, compares every count/byte field, inserts all main, thumbnail, and legacy first-image keys into `image_deletion_queue`, then deletes matching assignments.

- [ ] **Step 4: Add the two protected routes**

Implement `GET /api/admin/cleanup/monthly-preview?month=YYYY-MM` and same-origin `DELETE /api/admin/cleanup/monthly`. Require `{ month, confirm: monthlyConfirmText(month), expected }`, map preview changes to 409, flush the image queue after commit, and return the deleted summary.

- [ ] **Step 5: Run cleanup, config, and API tests**

Run: `npx vitest run test/monthly-cleanup-api.test.ts test/cloudbase-config.test.ts test/api.test.ts`

Expected: PASS.

- [ ] **Step 6: Commit cleanup behavior**

```bash
git add src/repository.ts src/index.ts cloudbase/migrations/20260906000000_classroom_workflows.sql test/monthly-cleanup-api.test.ts cloudbaserc.json test/cloudbase-config.test.ts
git commit -m "feat: add monthly cleanup and weekly retry"
```

### Task 13: Add focused frontend state modules

**Files:**
- Create: `public/classroom-ui.js`
- Create: `public/submission-ui.js`
- Create: `test/classroom-ui.test.js`
- Create: `test/submission-ui.test.js`

- [ ] **Step 1: Write failing frontend unit tests**

Cover class filtering/search result selection, import preview presentation, question builder validation, answer payload creation, reminder ordering/read requests, feedback staleness labels, on-demand gallery link state, and monthly confirmation state.

```js
expect(buildAssignmentTargets({ classStudentIds: [1, 2], included: [3], excluded: [2] }))
  .toEqual([1, 3]);
expect(questionDraftStatus([{ prompt: "方法？", required: true, maxChars: 80 }])).toEqual({ valid: true });
expect(feedbackLabel({ reviewedVersion: 1 }, { version: 2 })).toBe("针对上一次提交");
```

- [ ] **Step 2: Run the tests and verify RED**

Run: `npx vitest run test/classroom-ui.test.js test/submission-ui.test.js`

Expected: FAIL because the modules do not exist.

- [ ] **Step 3: Implement pure UI helpers**

Keep DOM-free functions in the two modules so behavior is testable without network or dialogs. Export request builders, stable render view-models, question/answer validation, and per-control generation guards. Reuse the existing `createGenerationGate` and `createAsyncLock` patterns rather than adding a framework.

- [ ] **Step 4: Run unit tests and verify GREEN**

Run: `npx vitest run test/classroom-ui.test.js test/submission-ui.test.js`

Expected: PASS.

- [ ] **Step 5: Commit UI state helpers**

```bash
git add public/classroom-ui.js public/submission-ui.js test/classroom-ui.test.js test/submission-ui.test.js
git commit -m "feat: add classroom frontend state helpers"
```

### Task 14: Build the teacher and student interfaces

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Modify: `public/image-preview.js`
- Modify: `public/assignment-ui.js`
- Create: `test/classroom-ui.dom.test.js`
- Create: `test/extended-submission-ui.dom.test.js`
- Modify: `test/frontend.test.ts`

- [ ] **Step 1: Write failing DOM and static-contract tests**

Assert the page exposes class navigation, search, Excel upload, question builder, reminder inbox, monthly cleanup controls, answer fields, per-question/overall feedback, and no eager `<img src>` in assignment/status rendering. Verify the login copy says 1–12 images.

- [ ] **Step 2: Run DOM tests and verify RED**

Run: `npm run test:dom -- --run test/classroom-ui.dom.test.js test/extended-submission-ui.dom.test.js && npx vitest run test/frontend.test.ts`

Expected: FAIL because the controls and rendering do not exist.

- [ ] **Step 3: Extend semantic HTML**

Add a third administrator tab “数据清理”; replace “学生名单” with “班级与学生”; add dialogs for class management, roster import preview, and cleanup confirmation; add a student reminder button/panel. Use explicit labels, `aria-live` result regions, and unique IDs for every field.

- [ ] **Step 4: Implement teacher behavior**

Wire class load/filter/search/jump, create/rename/delete/move, Excel preview/commit/error download, class-based assignment targeting, dynamic question rows, lazy status expansion, per-question/overall feedback with version-conflict recovery, and monthly preview/delete. All mutations use existing locks and reload from server state after success.

- [ ] **Step 5: Implement student behavior**

Render reminder count/list, mark read on opening an assignment, render answer inputs and character counts, require valid answers plus images, sequentially build 12 main/thumbnail pairs, submit one multipart request, render stale/current feedback labels, and request thumbnail/original links only on expand/click.

- [ ] **Step 6: Apply the approved visual direction**

Retain the distinctive paper-folder aesthetic: warm off-white paper texture, deep ink blue, coral-red destructive actions, mustard highlights, bold numbered task stamps, and restrained shadows. Use one high-emphasis action per panel, two-column desktop teacher review, single-column mobile layout, two-column mobile gallery, 44px controls, visible focus, and reduced-motion support.

- [ ] **Step 7: Run DOM, static, and frontend unit tests**

Run: `npm run test:dom && npx vitest run test/frontend.test.ts test/classroom-ui.test.js test/submission-ui.test.js test/assignment-ui.test.js test/image-tools.test.js`

Expected: PASS.

- [ ] **Step 8: Commit the complete interface**

```bash
git add public/index.html public/app.js public/styles.css public/image-preview.js public/assignment-ui.js test/classroom-ui.dom.test.js test/extended-submission-ui.dom.test.js test/frontend.test.ts
git commit -m "feat: add classroom teacher and student interfaces"
```

### Task 15: Verify CloudBase parity and complete local acceptance

**Files:**
- Modify: `test/cloudbase-migration.test.ts`
- Modify: `test/cloudbase-storage.test.ts`
- Modify: `README.md`

- [ ] **Step 1: Add final CloudBase contract assertions**

Assert every new repository operation name appears in the secured RPC allowlist, helper functions are not executable by public roles, signed URLs expire in 600 seconds, and the weekly cleanup trigger is the only scheduled trigger.

- [ ] **Step 2: Run focused CloudBase tests**

Run: `npx vitest run test/cloudbase-migration.test.ts test/cloudbase-storage.test.ts test/cloudbase-config.test.ts test/cloudbase-runtime.test.ts test/cloudbase-http.test.ts`

Expected: PASS.

- [ ] **Step 3: Update local operation documentation**

Document the class/import workflow, Excel template header, 12-image limits, question and feedback behavior, reminder rules, monthly cleanup warning, local test commands, and the explicit rule: do not run `tcb framework deploy` until the user authorizes production deployment after local acceptance.

- [ ] **Step 4: Run the full verification suite**

Run: `npm run test:all && npm run check && npm run check:cloudbase && git diff --check`

Expected: all Vitest suites pass with zero failures, TypeScript exits 0, both CloudBase bundles are created, and `git diff --check` prints nothing.

- [ ] **Step 5: Run local browser acceptance**

Start the local test server, then verify desktop and mobile flows: class creation, CSV/XLSX preview, import, cross-class search, class target snapshot, 12-image selection, two short answers, resubmission, stale feedback, reminder read state, lazy thumbnail/original requests, and a test-month cleanup. Confirm no request reaches the live CloudBase environment.

- [ ] **Step 6: Commit documentation and acceptance fixes**

```bash
git add README.md test/cloudbase-migration.test.ts test/cloudbase-storage.test.ts
git commit -m "docs: document classroom workflow operations"
```

- [ ] **Step 7: Stop before deployment**

Report local verification evidence, remaining uncommitted user-owned files if any, and the exact production rollout steps. Do not deploy migrations, functions, static assets, triggers, or domains until the user gives a new explicit deployment instruction.
