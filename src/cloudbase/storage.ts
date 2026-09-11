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
  createSignedUrls?(
    paths: string[],
    expiresInSeconds: number,
  ): Promise<{
    data: Array<{ path?: string; signedUrl?: string }> | null;
    error: StorageError | null;
  }>;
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
    pdf: "application/pdf",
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

    async signedUrls(keys, expiresInSeconds) {
      if (!bucket.createSignedUrls) throw new Error("CloudBase storage signed URLs are unavailable");
      const requested = new Set(keys);
      // COS 批量签名单次最多 50 个 key,超出会被拒绝；按 50 分块逐批签名再合并。
      const entries: Array<{ path?: string; signedUrl?: string }> = [];
      for (let start = 0; start < keys.length; start += 50) {
        const result = await bucket.createSignedUrls(keys.slice(start, start + 50), expiresInSeconds);
        if (result.error) throw message("create signed URLs", result.error);
        entries.push(...(result.data ?? []));
      }
      const urls = new Map<string, string>();
      for (const entry of entries) {
        if (!entry.path || !requested.has(entry.path) || !entry.signedUrl) {
          throw new Error("CloudBase storage returned an invalid signed URL");
        }
        let parsed: URL;
        try {
          parsed = new URL(entry.signedUrl);
        } catch {
          throw new Error("CloudBase storage returned an invalid signed URL");
        }
        if (parsed.protocol !== "https:") {
          throw new Error("CloudBase storage returned an invalid signed URL");
        }
        urls.set(entry.path, parsed.toString());
      }
      if (urls.size !== requested.size) {
        throw new Error("CloudBase storage returned an invalid signed URL");
      }
      return urls;
    },
  };
}
