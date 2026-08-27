import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { deleteImages, getImage, putImage, putImagesWithRollback } from "../src/image-store";

it("stores, reads, and deletes private image bytes through KV", async () => {
  await putImage(env.SUBMISSIONS, "contract/one", new Uint8Array([1, 2, 3]).buffer);

  const stored = await getImage(env.SUBMISSIONS, "contract/one");
  expect([...new Uint8Array(stored!)]).toEqual([1, 2, 3]);

  await deleteImages(env.SUBMISSIONS, ["contract/one"]);
  expect(await getImage(env.SUBMISSIONS, "contract/one")).toBeNull();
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
