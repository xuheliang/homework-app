export const MAX_IMAGE_COUNT = 100;
export const TARGET_IMAGE_BYTES = 800 * 1024;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_TOTAL_IMAGE_BYTES = 10 * 1024 * 1024;
export const TARGET_THUMBNAIL_BYTES = 80 * 1024;
export const MAX_THUMBNAIL_BYTES = 200 * 1024;
export const SUPPORTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const COMPRESSION_QUALITIES = [0.88, 0.8, 0.72, 0.64, 0.56];

export function validateImageFiles(files) {
  const selected = Array.from(files ?? []);
  if (selected.length === 0) throw new Error("请至少选择 1 张图片");
  if (selected.length > MAX_IMAGE_COUNT) throw new Error(`最多选择 ${MAX_IMAGE_COUNT} 张图片`);

  for (const file of selected) {
    if (!SUPPORTED_IMAGE_TYPES.has(file?.type)) {
      throw new Error("仅支持 JPG、PNG、WebP 或 GIF 图片");
    }
    if (!Number.isFinite(file.size) || file.size <= 0) {
      throw new Error("图片不能为空");
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error("单张图片不能超过 8 MiB");
    }
  }
  return selected;
}

export function validateImageTotalSize(files) {
  const total = Array.from(files ?? []).reduce((sum, file) => sum + Number(file?.size ?? 0), 0);
  if (total > MAX_TOTAL_IMAGE_BYTES) throw new Error("图片总大小不能超过 10 MiB");
  return total;
}

export function scaledDimensions(width, height, maxDimension = 2000) {
  if (![width, height, maxDimension].every((value) => Number.isFinite(value) && value > 0)) {
    return { width: 0, height: 0 };
  }

  const longestEdge = Math.max(width, height);
  if (longestEdge <= maxDimension) return { width, height };

  const scale = maxDimension / longestEdge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function formatBytes(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const mebibyte = 1024 * 1024;
  if (value < mebibyte) {
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }
  return `${(value / mebibyte).toFixed(1)} MB`;
}

function matchesAscii(bytes, offset, text) {
  return text.split("").every((character, index) => bytes[offset + index] === character.charCodeAt(0));
}

function isPng(bytes) {
  return bytes.length >= 8
    && bytes[0] === 137
    && matchesAscii(bytes, 1, "PNG")
    && bytes[4] === 13
    && bytes[5] === 10
    && bytes[6] === 26
    && bytes[7] === 10;
}

function pngHasAnimationChunk(bytes) {
  if (!isPng(bytes)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    if (length > bytes.length - offset - 12) return false;
    if (matchesAscii(bytes, offset + 4, "acTL")) return true;
    if (matchesAscii(bytes, offset + 4, "IEND")) return false;
    offset += 12 + length;
  }
  return false;
}

function webpHasAnimationChunk(bytes) {
  if (bytes.length < 12 || !matchesAscii(bytes, 0, "RIFF") || !matchesAscii(bytes, 8, "WEBP")) {
    return false;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset + 4, true);
    const paddedLength = length + (length % 2);
    if (paddedLength > bytes.length - offset - 8) return false;
    if (matchesAscii(bytes, offset, "ANIM") || matchesAscii(bytes, offset, "ANMF")) return true;
    offset += 8 + paddedLength;
  }
  return false;
}

export function isAnimatedImageBytes(type, source) {
  if (type === "image/gif") return true;
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  if (type === "image/png") return pngHasAnimationChunk(bytes);
  if (type === "image/webp") return webpHasAnimationChunk(bytes);
  return false;
}

async function isAnimatedImage(file) {
  if (file?.type === "image/gif") return true;
  if (file?.type !== "image/png" && file?.type !== "image/webp") return false;
  if (typeof file.arrayBuffer !== "function") return true;
  try {
    return isAnimatedImageBytes(file.type, await file.arrayBuffer());
  } catch {
    return true;
  }
}

export const browserAdapters = {
  decode(file) {
    if (typeof createImageBitmap !== "function") {
      throw new Error("Image decoding is unavailable");
    }
    return createImageBitmap(file);
  },

  async encode(decoded, dimensions, quality) {
    if (typeof document === "undefined") {
      throw new Error("Canvas encoding is unavailable");
    }
    const canvas = document.createElement("canvas");
    canvas.width = dimensions.width;
    canvas.height = dimensions.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas 2D context is unavailable");

    context.fillStyle = "#fff";
    context.fillRect(0, 0, dimensions.width, dimensions.height);
    context.drawImage(decoded, 0, 0, dimensions.width, dimensions.height);

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Canvas image encoding failed"));
      }, "image/jpeg", quality);
    });
  },

  createFile(blob, name) {
    if (typeof File !== "function") throw new Error("File construction is unavailable");
    return new File([blob], name, { type: "image/jpeg" });
  },
};

function hasUsableSize(value) {
  return Boolean(value) && Number.isFinite(value.size) && value.size > 0;
}

function jpegName(file) {
  const base = String(file?.name || "image").replace(/\.[^.]*$/, "") || "image";
  return `${base}.jpg`;
}

function compressionFailure() {
  return new Error("图片压缩失败，请更换图片");
}

export async function compressImage(file, options = {}, adapters = browserAdapters) {
  const targetBytes = options.targetBytes ?? TARGET_IMAGE_BYTES;
  const maxDimension = options.maxDimension ?? 2000;
  const maxOutputBytes = options.maxOutputBytes ?? MAX_IMAGE_BYTES;
  const forceEncode = options.forceEncode ?? false;
  const preserveAnimation = options.preserveAnimation ?? true;
  const originalSize = file?.size;
  const originalIsSafe = Number.isFinite(originalSize) && originalSize > 0 && originalSize <= MAX_IMAGE_BYTES;

  if (!forceEncode && originalIsSafe && originalSize <= targetBytes) return file;

  if (preserveAnimation && await isAnimatedImage(file)) {
    if (originalIsSafe) return file;
    throw compressionFailure();
  }

  let decoded;
  try {
    if (typeof adapters?.decode !== "function" || typeof adapters?.encode !== "function") {
      throw new Error("Image compression is unavailable");
    }
    decoded = await adapters.decode(file);
    const dimensions = scaledDimensions(decoded?.width, decoded?.height, maxDimension);
    if (dimensions.width === 0 || dimensions.height === 0) throw new Error("Invalid image dimensions");

    let bestCandidate = null;
    for (const quality of COMPRESSION_QUALITIES) {
      const encoded = await adapters.encode(decoded, dimensions, quality);
      if (!hasUsableSize(encoded) || encoded.size > maxOutputBytes) continue;
      if (!forceEncode && encoded.size >= originalSize) continue;

      if (!bestCandidate || encoded.size < bestCandidate.size) bestCandidate = encoded;
      if (encoded.size <= targetBytes) break;
    }

    if (bestCandidate) {
      const createFile = adapters.createFile ?? browserAdapters.createFile;
      return createFile(bestCandidate, jpegName(file));
    }
  } catch {
    if (forceEncode) throw compressionFailure();
    if (originalIsSafe) return file;
    throw compressionFailure();
  } finally {
    decoded?.close?.();
  }

  if (forceEncode) throw compressionFailure();
  if (originalIsSafe) return file;
  throw compressionFailure();
}

export async function createImageAssets(file, options = {}, adapters = browserAdapters) {
  const image = await compressImage(file, {
    targetBytes: options.imageTargetBytes ?? TARGET_IMAGE_BYTES,
    maxDimension: options.imageMaxDimension ?? 2000,
  }, adapters);
  const thumbnail = await compressImage(file, {
    targetBytes: options.thumbnailTargetBytes ?? TARGET_THUMBNAIL_BYTES,
    maxDimension: options.thumbnailMaxDimension ?? 480,
    maxOutputBytes: MAX_THUMBNAIL_BYTES,
    forceEncode: true,
    preserveAnimation: false,
  }, adapters);

  if (thumbnail.size > MAX_THUMBNAIL_BYTES) {
    throw new Error("缩略图生成失败，请更换图片");
  }
  return { image, thumbnail };
}
