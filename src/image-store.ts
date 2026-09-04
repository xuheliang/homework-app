import type { HomeworkImageStore } from "./platform";

export async function putImage(
  store: HomeworkImageStore,
  key: string,
  value: ArrayBuffer,
): Promise<void> {
  await store.put(key, value);
}

export async function putImagesWithRollback(
  store: HomeworkImageStore,
  images: Array<{ key: string; value: ArrayBuffer }>,
): Promise<void> {
  const written: string[] = [];
  try {
    for (const image of images) {
      await putImage(store, image.key, image.value);
      written.push(image.key);
    }
  } catch (error) {
    const { failed } = await deleteImages(store, written);
    throw annotateImageCleanupFailures(error, failed);
  }
}

const cleanupFailureProperty = "imageCleanupFailedKeys";

function annotateImageCleanupFailures(error: unknown, failed: string[]): unknown {
  if (failed.length === 0) return error;
  if ((typeof error === "object" && error !== null) || typeof error === "function") {
    try {
      const prior = failedImageCleanupKeys(error);
      Object.defineProperty(error, cleanupFailureProperty, {
        value: [...new Set([...prior, ...failed])],
        configurable: true,
        enumerable: true,
      });
      return error;
    } catch {
      // Fall through for frozen or otherwise non-extensible thrown values.
    }
  }
  const wrapped = new Error(error instanceof Error ? error.message : String(error), { cause: error });
  Object.defineProperty(wrapped, cleanupFailureProperty, {
    value: [...failed],
    configurable: true,
    enumerable: true,
  });
  return wrapped;
}

export function failedImageCleanupKeys(error: unknown): string[] {
  if ((typeof error !== "object" || error === null) && typeof error !== "function") return [];
  const value = (error as Record<string, unknown>)[cleanupFailureProperty];
  return Array.isArray(value) && value.every((key) => typeof key === "string") ? [...value] : [];
}

export async function getImage(
  store: HomeworkImageStore,
  key: string,
): Promise<ArrayBuffer | null> {
  return store.get(key, "arrayBuffer");
}

export async function deleteImages(
  store: HomeworkImageStore,
  keys: string[],
): Promise<{ deleted: string[]; failed: string[] }> {
  const results = await Promise.allSettled(keys.map((key) => Promise.resolve().then(() => store.delete(key))));
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") deleted.push(keys[index]);
    else failed.push(keys[index]);
  }
  return { deleted, failed };
}

export async function deleteImagesBestEffort(
  store: HomeworkImageStore,
  keys: string[],
): Promise<void> {
  await deleteImages(store, keys);
}

export async function runWithImageCleanupOnError<T>(
  store: HomeworkImageStore,
  keys: string[],
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const { failed } = await deleteImages(store, keys);
    throw annotateImageCleanupFailures(error, failed);
  }
}
