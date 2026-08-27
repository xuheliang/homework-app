import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { deleteImages, getImage, putImage } from "../src/image-store";

it("stores, reads, and deletes private image bytes through KV", async () => {
  await putImage(env.SUBMISSIONS, "contract/one", new Uint8Array([1, 2, 3]).buffer);

  const stored = await getImage(env.SUBMISSIONS, "contract/one");
  expect([...new Uint8Array(stored!)]).toEqual([1, 2, 3]);

  await deleteImages(env.SUBMISSIONS, ["contract/one"]);
  expect(await getImage(env.SUBMISSIONS, "contract/one")).toBeNull();
});
