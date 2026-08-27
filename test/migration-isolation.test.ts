import { env } from "cloudflare:test";
import { expect, it } from "vitest";

it("starts ordinary test files with an empty database", async () => {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM assignments",
  ).first<{ count: number }>();

  expect(row).toEqual({ count: 0 });
});
