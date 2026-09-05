# Student Password Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Require student passwords, provide voluntary self-service password changes, and let teachers reset a forgotten password to `1234` without deleting homework data.

**Architecture:** A nullable `students.password_hash` marks the default-password state; modified passwords use versioned PBKDF2-HMAC-SHA256 records. Repository operations keep D1 and CloudBase PostgreSQL behavior aligned, while API endpoints own authorization, validation, and generic authentication errors.

**Tech Stack:** TypeScript, Web Crypto, Cloudflare D1, CloudBase PostgreSQL RPC, vanilla JavaScript, Vitest, Happy DOM.

---

### Task 1: Add portable password hashing and validation

**Files:**
- Modify: `src/auth.ts`
- Create: `test/student-password.test.ts`

- [ ] **Step 1: Write failing tests**

Import `src/auth.ts` as a namespace and assert the desired functions exist, then cover:

```ts
expect(auth.isAllowedStudentPassword("abc123")).toBe(true);
expect(auth.isAllowedStudentPassword("a!2#3$4%")).toBe(true);
expect(auth.isAllowedStudentPassword("12345")).toBe(false);
expect(auth.isAllowedStudentPassword("123456789")).toBe(false);
expect(auth.isAllowedStudentPassword("abc 123")).toBe(false);
```

Generate two hashes for the same password, assert they differ, accept the correct password, reject an incorrect password, and reject malformed stored records.

- [ ] **Step 2: Verify the test fails**

Run: `npm test -- --run test/student-password.test.ts`

Expected: FAIL because password hashing exports do not exist.

- [ ] **Step 3: Implement the password record**

Add `isAllowedStudentPassword`, `hashStudentPassword`, and `studentPasswordMatches`. Use format `pbkdf2-sha256$600000$<base64url-salt>$<base64url-hash>`, 16 random salt bytes, 32 derived bytes, Web Crypto PBKDF2/HMAC-SHA256, and constant-time byte comparison.

- [ ] **Step 4: Run and commit**

Run: `npm test -- --run test/student-password.test.ts`

Expected: PASS.

```bash
git add src/auth.ts test/student-password.test.ts
git commit -m "feat: add student password hashing"
```

### Task 2: Add password persistence for D1 and CloudBase

**Files:**
- Create: `migrations/0003_student_passwords.sql`
- Create: `cloudbase/migrations/20260905000000_student_passwords.sql`
- Modify: `src/repository.ts`
- Modify: `test/cloudbase-migration.test.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Write failing schema and repository tests**

Assert migrated students expose nullable `password_hash`; existing rows remain null. Add repository/API scenarios requiring these operations:

```ts
studentCredentialsByLogin(db, "zhangsan");
studentCredentialsById(db, studentId);
changeStudentPassword(db, studentId, expectedHash, nextHash, currentTokenHash);
resetStudentPassword(db, studentId);
```

Verify a compare-and-set rejects a stale expected hash, a successful change revokes other sessions but preserves the current token, and reset clears the hash and all student sessions.

- [ ] **Step 2: Verify the focused tests fail**

Run: `npm test -- --run test/api.test.ts test/cloudbase-migration.test.ts`

Expected: FAIL on missing schema and repository operations.

- [ ] **Step 3: Add migrations and repository adapters**

D1 adds `password_hash TEXT`. CloudBase adds the same column plus an invoker-secured `homework_password_operation` for credential lookup, compare-and-set change, and reset. Redefine the secret-checked three-argument gateway to route only those explicit password operation names and retain the `__homework_rpc_result` envelope.

- [ ] **Step 4: Run focused tests and commit**

Run: `npm test -- --run test/api.test.ts test/cloudbase-migration.test.ts test/cloudbase-database.test.ts`

Expected: PASS.

```bash
git add migrations/0003_student_passwords.sql cloudbase/migrations/20260905000000_student_passwords.sql src/repository.ts test/api.test.ts test/cloudbase-migration.test.ts
git commit -m "feat: persist student password credentials"
```

### Task 3: Require passwords and expose change/reset APIs

**Files:**
- Modify: `src/index.ts`
- Modify: `test/api.test.ts`

- [ ] **Step 1: Write failing API tests**

Cover no-password and wrong-password login rejection, default `1234` acceptance, changed-password acceptance, `PATCH /api/me/password`, `POST /api/admin/students/:id/reset-password`, same-origin enforcement, role enforcement, current-password validation, 6–8 character validation, stale-write conflict, session revocation, and preservation of assignments/submissions after reset.

- [ ] **Step 2: Verify the tests fail for missing behavior**

Run: `npm test -- --run test/api.test.ts`

Expected: FAIL because students can still log in without a password and the new endpoints return 404.

- [ ] **Step 3: Implement minimal API behavior**

Use `1234` only when `passwordHash === null`; otherwise call `studentPasswordMatches`. Return the same `401 姓名或密码错误` for unknown, inactive, missing, and wrong credentials. The change endpoint accepts `{ currentPassword, newPassword }`; the reset endpoint requires `{ confirm: "RESET_STUDENT_PASSWORD" }`.

- [ ] **Step 4: Run tests and commit**

Run: `npm test -- --run test/student-password.test.ts test/api.test.ts`

Expected: PASS.

```bash
git add src/index.ts src/repository.ts test/api.test.ts
git commit -m "feat: secure student login and password reset APIs"
```

### Task 4: Add student and teacher password controls

**Files:**
- Modify: `public/index.html`
- Modify: `public/app.js`
- Modify: `public/styles.css`
- Modify: `test/student-ui.dom.test.js`
- Modify: `test/frontend.test.ts`

- [ ] **Step 1: Write failing DOM tests**

Assert the login password is always visible and required. Exercise the student change-password dialog, client-side mismatch/length errors, one API request while busy, successful close/reset, and the teacher reset confirmation/request.

- [ ] **Step 2: Run DOM tests to verify failure**

Run: `npm run test:dom`

Expected: FAIL on missing controls and handlers.

- [ ] **Step 3: Implement the controls**

Rename the login field to “登录密码”, show the default-password hint, add a student-only “修改密码” button and dialog, and add “重置密码” to each roster row. Reuse existing busy-state locks and toast behavior; never render submitted passwords.

- [ ] **Step 4: Run tests and commit**

Run: `npm run test:dom && npm test -- --run test/frontend.test.ts`

Expected: PASS.

```bash
git add public/index.html public/app.js public/styles.css test/student-ui.dom.test.js test/frontend.test.ts
git commit -m "feat: add student password controls"
```

### Task 5: Verify, migrate, deploy, and clean test data

**Files:**
- Verify only.

- [ ] **Step 1: Run full local verification**

Run: `npm run test:all && npm run check && npm run check:cloudbase && git diff --check`

Expected: zero failures and exit code 0.

- [ ] **Step 2: Deploy CloudBase resources**

Run `tcb deploy --env-id homeapp-d4gmpaq7289e0c8a8 --yes` while preserving `ADMIN_PASSWORD`, `RPC_SECRET`, and `CLOUDBASE_APIKEY`. Confirm the new PostgreSQL migration, API function, cleanup function, and static hosting deploy successfully.

- [ ] **Step 3: Perform production acceptance**

Verify existing `zhangsan` or `lisi` accepts `1234` and rejects missing/wrong passwords. Create a temporary student, change its password, verify the old password and second session fail, reset it as teacher, verify `1234` works again, then delete the temporary student and log out all test sessions.

