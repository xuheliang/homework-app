export async function putImage(
  store: KVNamespace,
  key: string,
  value: ArrayBuffer,
): Promise<void> {
  await store.put(key, value);
}

export async function putImagesWithRollback(
  store: KVNamespace,
  images: Array<{ key: string; value: ArrayBuffer }>,
): Promise<void> {
  const written: string[] = [];
  try {
    for (const image of images) {
      await putImage(store, image.key, image.value);
      written.push(image.key);
    }
  } catch (error) {
    await deleteImagesBestEffort(store, written);
    throw error;
  }
}

export async function getImage(
  store: KVNamespace,
  key: string,
): Promise<ArrayBuffer | null> {
  return store.get(key, "arrayBuffer");
}

export async function deleteImages(
  store: KVNamespace,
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
  store: KVNamespace,
  keys: string[],
): Promise<void> {
  await Promise.allSettled(keys.map((key) => store.delete(key)));
}

export async function runWithImageCleanupOnError<T>(
  store: KVNamespace,
  keys: string[],
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    await deleteImagesBestEffort(store, keys);
    throw error;
  }
}
