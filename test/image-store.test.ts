import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import {
  deleteImages,
  deleteImagesBestEffort,
  failedImageCleanupKeys,
  getImage,
  putImage,
  putImagesWithRollback,
  runWithImageCleanupOnError,
} from "../src/image-store";

it("stores, reads, and deletes private image bytes through KV", async () => {
  await putImage(env.SUBMISSIONS, "contract/one", new Uint8Array([1, 2, 3]).buffer);

  const stored = await getImage(env.SUBMISSIONS, "contract/one");
  expect([...new Uint8Array(stored!)]).toEqual([1, 2, 3]);

  await deleteImages(env.SUBMISSIONS, ["contract/one"]);
  expect(await getImage(env.SUBMISSIONS, "contract/one")).toBeNull();
});

it("reports successful and failed KV deletions without rejecting", async () => {
  const deleted: string[] = [];
  const store = {
    delete: async (key: string) => {
      if (key === "bad") throw new Error("KV delete failed");
      deleted.push(key);
    },
  } as unknown as KVNamespace;

  await expect(deleteImages(store, ["good", "bad"])).resolves.toEqual({
    deleted: ["good"],
    failed: ["bad"],
  });
  expect(deleted).toEqual(["good"]);
});

it("rolls back already-written images when a later KV put fails", async () => {
  const objects = new Map<string, ArrayBuffer>();
  const store = {
    put: async (key: string, value: ArrayBuffer) => {
      if (key === "contract/two") throw new Error("KV write failed");
      objects.set(key, value);
    },
    delete: async (key: string) => {
      objects.delete(key);
    },
  } as unknown as KVNamespace;

  await expect(putImagesWithRollback(store, [
    { key: "contract/one", value: new Uint8Array([1]).buffer },
    { key: "contract/two", value: new Uint8Array([2]).buffer },
  ])).rejects.toThrow("KV write failed");

  expect(objects.size).toBe(0);
});

it("preserves a KV put error after attempting every rollback deletion", async () => {
  const deleted: string[] = [];
  const store = {
    put: async (key: string) => {
      if (key === "contract/three") throw new Error("original put error");
    },
    delete: async (key: string) => {
      deleted.push(key);
      if (key === "contract/one") throw new Error("delete error");
    },
  } as unknown as KVNamespace;

  await expect(putImagesWithRollback(store, [
    { key: "contract/one", value: new Uint8Array([1]).buffer },
    { key: "contract/two", value: new Uint8Array([2]).buffer },
    { key: "contract/three", value: new Uint8Array([3]).buffer },
  ])).rejects.toThrow("original put error");

  expect(deleted).toEqual(["contract/one", "contract/two"]);
});

it("exposes only failed rollback keys on the original KV put error", async () => {
  const original = new Error("original put error");
  const store = {
    put: async (key: string) => {
      if (key === "contract/three") throw original;
    },
    delete: async (key: string) => {
      if (key === "contract/one") throw new Error("delete error");
    },
  } as unknown as KVNamespace;

  let observed: unknown;
  try {
    await putImagesWithRollback(store, [
      { key: "contract/one", value: new Uint8Array([1]).buffer },
      { key: "contract/two", value: new Uint8Array([2]).buffer },
      { key: "contract/three", value: new Uint8Array([3]).buffer },
    ]);
  } catch (error) {
    observed = error;
  }

  expect(observed).toBe(original);
  expect(failedImageCleanupKeys(observed)).toEqual(["contract/one"]);
});

it("attempts every D1 compensation deletion even when one deletion fails", async () => {
  const deleted: string[] = [];
  const store = {
    delete: async (key: string) => {
      deleted.push(key);
      if (key === "contract/one") throw new Error("delete error");
    },
  } as unknown as KVNamespace;

  await expect(deleteImagesBestEffort(store, ["contract/one", "contract/two"])).resolves.toBeUndefined();

  expect(deleted).toEqual(["contract/one", "contract/two"]);
});

it("preserves a D1 persistence error after attempting every compensation deletion", async () => {
  const deleted: string[] = [];
  const store = {
    delete: async (key: string) => {
      deleted.push(key);
      if (key === "contract/one") throw new Error("delete error");
    },
  } as unknown as KVNamespace;

  await expect(runWithImageCleanupOnError(
    store,
    ["contract/one", "contract/two"],
    async () => { throw new Error("original D1 persistence error"); },
  )).rejects.toThrow("original D1 persistence error");

  expect(deleted).toEqual(["contract/one", "contract/two"]);
});

it("exposes only failed cleanup keys on the original D1 persistence error", async () => {
  const original = new Error("original D1 persistence error");
  const store = {
    delete: async (key: string) => {
      if (key === "contract/two") throw new Error("delete error");
    },
  } as unknown as KVNamespace;

  let observed: unknown;
  try {
    await runWithImageCleanupOnError(
      store,
      ["contract/one", "contract/two"],
      async () => { throw original; },
    );
  } catch (error) {
    observed = error;
  }

  expect(observed).toBe(original);
  expect(failedImageCleanupKeys(observed)).toEqual(["contract/two"]);
});
