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
