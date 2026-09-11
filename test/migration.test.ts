import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("multi-image lifecycle migration", () => {
  it("marks an existing assignment as published", async () => {
    const row = await env.DB.prepare(
      "SELECT status, archived_from_status, status_changed_at FROM assignments WHERE id = 9001",
    ).first<{
      status: string;
      archived_from_status: string | null;
      status_changed_at: number;
    }>();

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

  it("rejects negative image deletion attempts", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO image_deletion_queue (object_key, queued_at, attempts) VALUES ('legacy/negative-attempts.png', ?, -1)",
      )
        .bind(1_787_810_000_000)
        .run(),
    ).rejects.toThrow();
  });
});

describe("classroom workflows migration", () => {
  it("creates every classroom workflow table", async () => {
    const rows = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name IN (
          'classes',
          'assignment_questions',
          'submission_answers',
          'submission_feedback',
          'submission_answer_feedback',
          'student_reminder_reads',
          'student_import_previews'
        ) ORDER BY name`,
    ).all<{ name: string }>();

    expect(rows.results.map((row) => row.name)).toEqual([
      "assignment_questions",
      "classes",
      "student_import_previews",
      "student_reminder_reads",
      "submission_answer_feedback",
      "submission_answers",
      "submission_feedback",
    ]);
  });

  it("adds class and thumbnail metadata while accepting a twelfth image", async () => {
    const studentColumns = await env.DB.prepare("PRAGMA table_info(students)")
      .all<{ name: string }>();
    const imageColumns = await env.DB.prepare("PRAGMA table_info(submission_images)")
      .all<{ name: string }>();

    expect(studentColumns.results.map((column) => column.name)).toContain("class_id");
    expect(imageColumns.results.map((column) => column.name)).toEqual(expect.arrayContaining([
      "thumbnail_key",
      "thumbnail_size",
    ]));

    await expect(env.DB.prepare(
      `INSERT INTO submission_images
        (submission_id, object_key, content_type, file_size, position, created_at)
       VALUES (9001, 'legacy/twelve.png', 'image/png', 1, 11, ?)`
    ).bind(1_787_810_000_001).run()).resolves.toBeDefined();
  });
});

describe("submission draft migration", () => {
  it("creates durable drafts and ordered draft images", async () => {
    const rows = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name IN (
          'submission_drafts',
          'submission_draft_images'
        ) ORDER BY name`,
    ).all<{ name: string }>();

    expect(rows.results.map((row) => row.name)).toEqual([
      "submission_draft_images",
      "submission_drafts",
    ]);

    const indexes = await env.DB.prepare(
      `SELECT name, sql FROM sqlite_schema
        WHERE type = 'index' AND tbl_name IN (
          'submission_drafts', 'submission_draft_images'
        )`,
    ).all<{ name: string; sql: string | null }>();
    const sql = indexes.results.map((row) => row.sql ?? "").join("\n");
    expect(sql).toContain("WHERE status = 'active'");
    expect(sql).toContain("upload_key");
    expect(sql).toContain("expires_at");
  });
});

describe("image feedback migration", () => {
  it("creates the photo comment table with a reminder index", async () => {
    const table = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'submission_image_feedback'`,
    ).first<{ name: string }>();
    expect(table?.name).toBe("submission_image_feedback");

    const indexes = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'index' AND tbl_name = 'submission_image_feedback'`,
    ).all<{ name: string }>();
    expect(indexes.results.map((row) => row.name)).toContain("idx_image_feedback_updated");

    await expect(env.DB.prepare(
      "INSERT INTO submission_image_feedback (submission_id, comment, reviewed_version, updated_at) VALUES (9001, '', 1, 1)",
    ).run()).rejects.toThrow();
  });
});

describe("admin credentials migration", () => {
  it("creates the singleton admin credential table", async () => {
    const table = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'admin_credentials'`,
    ).first<{ name: string }>();
    expect(table?.name).toBe("admin_credentials");

    await env.DB.prepare(
      "INSERT INTO admin_credentials (id, password_hash, updated_at) VALUES (1, 'hash-a', 1)",
    ).run();
    await expect(env.DB.prepare(
      "INSERT INTO admin_credentials (id, password_hash, updated_at) VALUES (2, 'hash-b', 2)",
    ).run()).rejects.toThrow();
    await expect(env.DB.prepare(
      "INSERT INTO admin_credentials (id, password_hash, updated_at) VALUES (1, 'hash-b', 2)",
    ).run()).rejects.toThrow();
    await env.DB.prepare("DELETE FROM admin_credentials").run();
  });
});

describe("widen image position migration", () => {
  it("accepts image positions up to 199 and rejects 200", async () => {
    await env.DB.prepare(
      "INSERT INTO submission_images (submission_id, object_key, content_type, file_size, position, created_at) VALUES (9001, 'legacy/wide-150.png', 'image/png', 4, 150, 1787810000000)",
    ).run();
    await expect(env.DB.prepare(
      "INSERT INTO submission_images (submission_id, object_key, content_type, file_size, position, created_at) VALUES (9001, 'legacy/wide-200.png', 'image/png', 4, 200, 1787810000000)",
    ).run()).rejects.toThrow();
    await env.DB.prepare("DELETE FROM submission_images WHERE object_key = 'legacy/wide-150.png'").run();
  });

  it("widens draft image positions to 199 as well", async () => {
    const submission = await env.DB.prepare(
      "SELECT student_id, assignment_id FROM submissions WHERE id = 9001",
    ).first<{ student_id: number; assignment_id: number }>();
    await env.DB.prepare(
      "INSERT INTO submission_drafts (id, student_id, assignment_id, status, completion_key, created_at, updated_at, expires_at) VALUES ('widen-draft', ?, ?, 'completed', NULL, 1, 1, 9999999999999)",
    ).bind(submission!.student_id, submission!.assignment_id).run();
    await env.DB.prepare(
      "INSERT INTO submission_draft_images (draft_id, position, upload_key, object_key, content_type, file_size, thumbnail_key, thumbnail_size, created_at) VALUES ('widen-draft', 150, 'uk-150', 'drafts/wide-150.png', 'image/png', 4, 'drafts/wide-150.thumb.jpg', 2, 1787810000000)",
    ).run();
    await expect(env.DB.prepare(
      "INSERT INTO submission_draft_images (draft_id, position, upload_key, object_key, content_type, file_size, thumbnail_key, thumbnail_size, created_at) VALUES ('widen-draft', 200, 'uk-200', 'drafts/wide-200.png', 'image/png', 4, 'drafts/wide-200.thumb.jpg', 2, 1787810000000)",
    ).run()).rejects.toThrow();
    await env.DB.prepare("DELETE FROM submission_drafts WHERE id = 'widen-draft'").run();
  });
});

describe("assignment attachments migration", () => {
  it("creates the attachment table with type check and staging indexes", async () => {
    const table = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'table' AND name = 'assignment_attachments'`,
    ).first<{ name: string }>();
    expect(table?.name).toBe("assignment_attachments");

    const indexes = await env.DB.prepare(
      `SELECT name FROM sqlite_schema
        WHERE type = 'index' AND tbl_name = 'assignment_attachments'`,
    ).all<{ name: string }>();
    expect(indexes.results.map((row) => row.name)).toEqual(
      expect.arrayContaining(["idx_attachments_assignment", "idx_attachments_expiry"]),
    );

    // 暂存行：assignment_id 可为空；文件类型白名单
    await env.DB.prepare(
      `INSERT INTO assignment_attachments
         (assignment_id, upload_key, object_key, file_name, content_type, file_size, position, created_at, expires_at)
       VALUES (NULL, 'uk-migration-1', 'attachments/a.pdf', '材料.pdf', 'application/pdf', 10, 0, 1, 2)`,
    ).run();
    await expect(env.DB.prepare(
      `INSERT INTO assignment_attachments
         (assignment_id, upload_key, object_key, file_name, content_type, file_size, position, created_at, expires_at)
       VALUES (NULL, 'uk-migration-2', 'attachments/b.txt', 'x.txt', 'text/plain', 10, 0, 1, 2)`,
    ).run()).rejects.toThrow();
    // upload_key / object_key 唯一
    await expect(env.DB.prepare(
      `INSERT INTO assignment_attachments
         (assignment_id, upload_key, object_key, file_name, content_type, file_size, position, created_at, expires_at)
       VALUES (NULL, 'uk-migration-1', 'attachments/c.pdf', 'y.pdf', 'application/pdf', 10, 0, 1, 2)`,
    ).run()).rejects.toThrow();
    await env.DB.prepare("DELETE FROM assignment_attachments").run();
  });

  it("cascades attachment rows when the assignment is deleted", async () => {
    await env.DB.prepare(
      `INSERT INTO assignment_attachments
         (assignment_id, upload_key, object_key, file_name, content_type, file_size, position, created_at, expires_at)
       VALUES (9001, 'uk-migration-cascade', 'attachments/cascade.pdf', '材料.pdf', 'application/pdf', 10, 0, 1, 0)`,
    ).run();
    await env.DB.prepare("DELETE FROM assignments WHERE id = 9001").run();
    const rows = await env.DB.prepare(
      "SELECT id FROM assignment_attachments WHERE upload_key = 'uk-migration-cascade'",
    ).all();
    expect(rows.results).toHaveLength(0);
  });
});
