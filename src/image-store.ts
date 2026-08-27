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
    await deleteImages(store, written);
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
): Promise<void> {
  await Promise.all(keys.map((key) => store.delete(key)));
}
