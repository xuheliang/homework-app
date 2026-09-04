import { describe, expect, it } from "vitest";
import { getImage, putImagesWithRollback } from "../src/image-store";
import { handleRequest } from "../src/index";
import type { HomeworkEnvironment, HomeworkImageStore } from "../src/platform";

class MemoryImageStore implements HomeworkImageStore {
  private readonly values = new Map<string, ArrayBuffer>();

  async put(key: string, value: ArrayBuffer): Promise<void> {
    this.values.set(key, value.slice(0));
  }

  async get(key: string, type: "arrayBuffer"): Promise<ArrayBuffer | null> {
    expect(type).toBe("arrayBuffer");
    return this.values.get(key)?.slice(0) ?? null;
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

describe("platform-neutral runtime contracts", () => {
  it("accepts the existing D1 runtime through the shared request handler", async () => {
    const runtime = globalThis as typeof globalThis & { __D1_FOR_TYPES_ONLY__?: D1Database };
    const env: HomeworkEnvironment = {
      DB: runtime.__D1_FOR_TYPES_ONLY__ as D1Database,
      SUBMISSIONS: new MemoryImageStore(),
      ASSETS: { fetch: async () => new Response("asset") },
      ADMIN_PASSWORD: "test-only",
      APP_TIME_ZONE: "Asia/Shanghai",
    };

    const response = await handleRequest(new Request("https://example.com/api/health"), env);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it("uses only the structural image-store contract", async () => {
    const store = new MemoryImageStore();
    const value = new Uint8Array([1, 2, 3]).buffer;

    await putImagesWithRollback(store, [{ key: "submission/one", value }]);

    expect(new Uint8Array((await getImage(store, "submission/one"))!)).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });
});
