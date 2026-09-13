import { describe, expect, it } from "vitest";
import { getImage, putImagesWithRollback } from "../src/image-store";
import { handleRequest } from "../src/index";
import type { CloudBaseDatabase, HomeworkEnvironment, HomeworkImageStore } from "../src/platform";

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

  async signedUrls(keys: string[], _expiresInSeconds: number): Promise<Map<string, string>> {
    return new Map(keys.map((key) => [key, `memory://${key}`]));
  }
}

describe("platform runtime contracts", () => {
  it("serves /api/health without touching the database", async () => {
    const db: CloudBaseDatabase = {
      kind: "cloudbase",
      call: async () => {
        throw new Error("health check must not hit the database");
      },
    };
    const env: HomeworkEnvironment = {
      DB: db,
      SUBMISSIONS: new MemoryImageStore(),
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
