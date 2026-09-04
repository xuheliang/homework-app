import type { HomeworkImageStore } from "../platform";

interface StorageError {
  message?: string;
  status?: number;
  statusCode?: number;
}

interface StorageBucket {
  upload(
    path: string,
    value: Blob | ArrayBuffer | ArrayBufferView,
    options: { contentType: string; upsert: boolean },
  ): Promise<{ data: unknown; error: StorageError | null }>;
  download(path: string): Promise<{ data: Blob | ArrayBuffer | null; error: StorageError | null }>;
  remove(paths: string[]): Promise<{ data: unknown; error: StorageError | null }>;
}

export interface CloudBaseStorageClient {
  from(bucketId: string): StorageBucket;
}

function message(operation: string, error: StorageError): Error {
  return new Error(`CloudBase storage ${operation} failed: ${error.message ?? "unknown error"}`);
}

function isNotFound(error: StorageError): boolean {
  return error.status === 404 || error.statusCode === 404;
}

function contentTypeForKey(key: string): string {
  const extension = key.split(".").pop()?.toLowerCase();
  return {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif",
  }[extension ?? ""] ?? "application/octet-stream";
}

export function createCloudBaseStorage(storage: CloudBaseStorageClient): HomeworkImageStore {
  const bucket = storage.from("homework-submissions");
  return {
    async put(key, value) {
      const contentType = contentTypeForKey(key);
      const result = await bucket.upload(key, new Uint8Array(value), {
        contentType,
        upsert: false,
      });
      if (result.error) throw message("upload", result.error);
    },

    async get(key, _type) {
      const result = await bucket.download(key);
      if (result.error) {
        if (isNotFound(result.error)) return null;
        throw message("download", result.error);
      }
      if (result.data === null) return null;
      return result.data instanceof ArrayBuffer ? result.data : result.data.arrayBuffer();
    },

    async delete(key) {
      const result = await bucket.remove([key]);
      if (result.error && !isNotFound(result.error)) throw message("delete", result.error);
    },
  };
}
