import { describe, expect, it, vi } from "vitest";
import { createCloudBaseStorage } from "../src/cloudbase/storage";

describe("CloudBase private storage adapter", () => {
  it("uploads, downloads, and removes objects in the submission bucket", async () => {
    const upload = vi.fn().mockResolvedValue({ data: { path: "a.png" }, error: null });
    const download = vi.fn().mockResolvedValue({ data: new Blob([new Uint8Array([1, 2])]), error: null });
    const remove = vi.fn().mockResolvedValue({ data: ["a.png"], error: null });
    const from = vi.fn(() => ({ upload, download, remove }));
    const store = createCloudBaseStorage({ from });

    await store.put("a.png", new Uint8Array([1, 2]).buffer);
    expect(from).toHaveBeenCalledWith("homework-submissions");
    expect(upload).toHaveBeenCalledWith("a.png", expect.any(Blob), {
      contentType: "application/octet-stream",
      upsert: false,
    });
    expect(new Uint8Array((await store.get("a.png", "arrayBuffer"))!)).toEqual(
      new Uint8Array([1, 2]),
    );
    await store.delete("a.png");
    expect(remove).toHaveBeenCalledWith(["a.png"]);
  });

  it("returns null for a missing object", async () => {
    const store = createCloudBaseStorage({
      from: () => ({
        upload: vi.fn(),
        download: vi.fn().mockResolvedValue({ data: null, error: { status: 404, message: "missing" } }),
        remove: vi.fn(),
      }),
    });

    await expect(store.get("missing.png", "arrayBuffer")).resolves.toBeNull();
  });

  it("surfaces SDK failures", async () => {
    const store = createCloudBaseStorage({
      from: () => ({
        upload: vi.fn().mockResolvedValue({ data: null, error: { message: "denied" } }),
        download: vi.fn(),
        remove: vi.fn(),
      }),
    });

    await expect(store.put("a.png", new ArrayBuffer(1))).rejects.toThrow(
      "CloudBase storage upload failed: denied",
    );
  });
});
