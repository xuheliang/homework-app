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
