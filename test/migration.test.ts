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
