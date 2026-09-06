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
    expect(upload).toHaveBeenCalledWith("a.png", new Uint8Array([1, 2]), {
      contentType: "image/png",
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

  it("creates validated ten-minute signed URLs for private objects", async () => {
    const createSignedUrls = vi.fn().mockResolvedValue({
      data: [
        { path: "a.png", signedUrl: "https://storage.example/a.png?token=one" },
        { path: "b.jpg", signedUrl: "https://storage.example/b.jpg?token=two" },
      ],
      error: null,
    });
    const store = createCloudBaseStorage({
      from: () => ({
        upload: vi.fn(), download: vi.fn(), remove: vi.fn(), createSignedUrls,
      }),
    });

    await expect(store.signedUrls?.(["a.png", "b.jpg"], 600)).resolves.toEqual(new Map([
      ["a.png", "https://storage.example/a.png?token=one"],
      ["b.jpg", "https://storage.example/b.jpg?token=two"],
    ]));
    expect(createSignedUrls).toHaveBeenCalledWith(["a.png", "b.jpg"], 600);
  });

  it("rejects insecure or unrelated signed URLs", async () => {
    const store = createCloudBaseStorage({
      from: () => ({
        upload: vi.fn(), download: vi.fn(), remove: vi.fn(),
        createSignedUrls: vi.fn().mockResolvedValue({
          data: [{ path: "other.png", signedUrl: "http://storage.example/other.png" }],
          error: null,
        }),
      }),
    });

    await expect(store.signedUrls?.(["a.png"], 600)).rejects.toThrow("invalid signed URL");
  });
});
