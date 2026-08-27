export async function putImage(
  store: KVNamespace,
  key: string,
  value: ArrayBuffer,
): Promise<void> {
  await store.put(key, value);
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
