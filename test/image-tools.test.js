import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_IMAGE_BYTES,
  MAX_IMAGE_COUNT,
  MAX_TOTAL_IMAGE_BYTES,
  MAX_THUMBNAIL_BYTES,
  TARGET_IMAGE_BYTES,
  browserAdapters,
  compressImage,
  createImageAssets,
  formatBytes,
  isAnimatedImageBytes,
  scaledDimensions,
  validateImageFiles,
  validateImageTotalSize,
} from "../public/image-tools.js";

const MiB = 1024 * 1024;

function image(name, size, type = "image/jpeg") {
  return { name, size, type };
}

function bytesFile(name, size, type, bytes) {
  const data = Uint8Array.from(bytes);
  return { name, size, type, arrayBuffer: async () => data.buffer };
}

function pngBytes(...chunkTypes) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  const chunks = chunkTypes.flatMap((type) => [0, 0, 0, 0, ...type].map((value) =>
    typeof value === "string" ? value.charCodeAt(0) : value,
  ).concat([0, 0, 0, 0]));
  return [...signature, ...chunks];
}

function webpBytes(...chunkTypes) {
  const chunks = chunkTypes.flatMap((type) => [
    ...type.split("").map((character) => character.charCodeAt(0)),
    0, 0, 0, 0,
  ]);
  return [82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80, ...chunks];
}

function compressionAdapters(encodedSizes, { decodeError, encodeError } = {}) {
  const close = vi.fn();
  const decode = vi.fn(async () => {
    if (decodeError) throw decodeError;
    return { width: 4000, height: 2000, close };
  });
  const encode = vi.fn(async (_decoded, _dimensions, _quality) => {
    if (encodeError) throw encodeError;
    return { size: encodedSizes.shift(), type: "image/jpeg" };
  });
  const createFile = vi.fn((blob, name) => ({ ...blob, name, type: "image/jpeg" }));
  return { adapters: { decode, encode, createFile }, decode, encode, createFile, close };
}

describe("validateImageFiles", () => {
  it("accepts all supported image types up to the one-hundred-file and eight MiB boundaries", () => {
    const files = [
      image("one.jpg", MAX_IMAGE_BYTES, "image/jpeg"),
      image("two.png", 1, "image/png"),
      image("three.webp", 1, "image/webp"),
      image("four.gif", 1, "image/gif"),
      ...Array.from({ length: 96 }, (_, index) => image(`extra-${index}.jpg`, 1, "image/jpeg")),
    ];

    expect(validateImageFiles(files)).toEqual(files);
    expect(MAX_IMAGE_COUNT).toBe(100);
  });

  it.each([
    [[], "请至少选择 1 张图片"],
    [Array.from({ length: 101 }, (_, index) => image(`${index}.jpg`, 1)), "最多选择 100 张图片"],
    [[image("bad.bmp", 1, "image/bmp")], "仅支持 JPG、PNG、WebP 或 GIF 图片"],
    [[image("empty.jpg", 0)], "图片不能为空"],
    [[image("large.jpg", MAX_IMAGE_BYTES + 1)], "单张图片不能超过 8 MiB"],
  ])("rejects invalid selections", (files, message) => {
    expect(() => validateImageFiles(files)).toThrow(message);
  });
});

describe("validateImageTotalSize", () => {
  it("accepts a prepared group at the ten MiB boundary", () => {
    expect(validateImageTotalSize([
      image("one.jpg", 6 * 1024 * 1024),
      image("two.jpg", 4 * 1024 * 1024),
    ])).toBe(MAX_TOTAL_IMAGE_BYTES);
  });

  it("rejects a prepared group over ten MiB", () => {
    expect(() => validateImageTotalSize([
      image("one.jpg", 6 * 1024 * 1024),
      image("two.jpg", 4 * 1024 * 1024 + 1),
    ])).toThrow("图片总大小不能超过 10 MiB");
  });
});

describe("image utility formatting and sizing", () => {
  it("scales the long edge without upscaling", () => {
    expect(scaledDimensions(4000, 2000)).toEqual({ width: 2000, height: 1000 });
    expect(scaledDimensions(500, 250)).toEqual({ width: 500, height: 250 });
    expect(scaledDimensions(100, 400, 200)).toEqual({ width: 50, height: 200 });
  });

  it("returns zero dimensions for invalid dimensions", () => {
    expect(scaledDimensions(0, 20)).toEqual({ width: 0, height: 0 });
    expect(scaledDimensions(-1, 20)).toEqual({ width: 0, height: 0 });
    expect(scaledDimensions(Number.NaN, 20)).toEqual({ width: 0, height: 0 });
  });

  it("formats bytes as readable KB and MB", () => {
    expect(formatBytes(0)).toBe("1 KB");
    expect(formatBytes(512)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("2 KB");
    expect(formatBytes(MiB - 1)).toBe("1024 KB");
    expect(formatBytes(MiB)).toBe("1.0 MB");
    expect(formatBytes(1.5 * MiB)).toBe("1.5 MB");
  });
});

describe("browser adapters", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("decodes with createImageBitmap", async () => {
    const bitmap = { width: 1, height: 1 };
    const createImageBitmap = vi.fn().mockResolvedValue(bitmap);
    vi.stubGlobal("createImageBitmap", createImageBitmap);

    await expect(browserAdapters.decode(image("one.jpg", 1))).resolves.toBe(bitmap);
    expect(createImageBitmap).toHaveBeenCalledOnce();
  });

  it("draws JPEGs on a white canvas background", async () => {
    const context = { fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() };
    const canvas = {
      getContext: vi.fn(() => context),
      toBlob: (callback, type, quality) => callback({ size: 10, type, quality }),
    };
    vi.stubGlobal("document", { createElement: vi.fn(() => canvas) });

    await expect(browserAdapters.encode({ width: 40, height: 20 }, { width: 20, height: 10 }, 0.8))
      .resolves.toEqual({ size: 10, type: "image/jpeg", quality: 0.8 });
    expect(context.fillStyle).toBe("#fff");
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 20, 10);
    expect(context.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 20, 10);
  });
});

describe("compressImage", () => {
  it("returns already-small originals without decoding", async () => {
    const file = image("small.png", TARGET_IMAGE_BYTES);
    const { adapters, decode } = compressionAdapters([]);

    await expect(compressImage(file, {}, adapters)).resolves.toBe(file);
    expect(decode).not.toHaveBeenCalled();
  });

  it("preserves GIFs above the compression target without decoding", async () => {
    const file = image("animated.gif", 2 * MiB, "image/gif");
    const { adapters, decode } = compressionAdapters([]);

    await expect(compressImage(file, {}, adapters)).resolves.toBe(file);
    expect(decode).not.toHaveBeenCalled();
  });

  it("preserves uninspectable PNGs as potentially animated", async () => {
    const file = image("unknown.png", 2 * MiB, "image/png");
    const { adapters, decode } = compressionAdapters([]);

    await expect(compressImage(file, {}, adapters)).resolves.toBe(file);
    expect(decode).not.toHaveBeenCalled();
  });

  it("detects APNG and animated WebP chunks while leaving static images compressible", async () => {
    const apng = pngBytes("IHDR", "acTL", "IEND");
    const animatedWebp = webpBytes("VP8X", "ANIM");
    expect(isAnimatedImageBytes("image/png", apng)).toBe(true);
    expect(isAnimatedImageBytes("image/webp", animatedWebp)).toBe(true);
    expect(isAnimatedImageBytes("image/png", pngBytes("IHDR", "IDAT", "IEND"))).toBe(false);
    expect(isAnimatedImageBytes("image/webp", webpBytes("VP8X", "VP8 "))).toBe(false);

    const staticPng = bytesFile("static.png", 2 * MiB, "image/png", pngBytes("IHDR", "IDAT", "IEND"));
    const staticWebp = bytesFile("static.webp", 2 * MiB, "image/webp", webpBytes("VP8X", "VP8 "));
    const { adapters, decode } = compressionAdapters([TARGET_IMAGE_BYTES, TARGET_IMAGE_BYTES]);
    await compressImage(staticPng, {}, adapters);
    await compressImage(staticWebp, {}, adapters);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("rejects animated images over the server cap without decoding", async () => {
    const file = image("huge.gif", 9 * MiB, "image/gif");
    const { adapters, decode } = compressionAdapters([]);

    await expect(compressImage(file, {}, adapters)).rejects.toThrow("图片压缩失败，请更换图片");
    expect(decode).not.toHaveBeenCalled();
  });

  it("tries qualities in order and stops at the target", async () => {
    const { adapters, encode, createFile, close } = compressionAdapters([
      2 * MiB,
      1.5 * MiB,
      TARGET_IMAGE_BYTES,
    ]);

    const result = await compressImage(image("photo.jpeg", 3 * MiB), {}, adapters);

    expect(encode.mock.calls.map((call) => call[2])).toEqual([0.88, 0.8, 0.72]);
    expect(result).toMatchObject({ name: "photo.jpg", type: "image/jpeg", size: TARGET_IMAGE_BYTES });
    expect(createFile).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });

  it("returns the smallest valid candidate when none reaches the target", async () => {
    const { adapters, close } = compressionAdapters([2.4 * MiB, 2.1 * MiB, 1.8 * MiB, 1.4 * MiB, 1.2 * MiB]);

    const result = await compressImage(image("photo.jpeg", 3 * MiB), {}, adapters);

    expect(result).toMatchObject({ name: "photo.jpg", type: "image/jpeg", size: 1.2 * MiB });
    expect(close).toHaveBeenCalledOnce();
  });

  it("falls back to the original when decoding is unavailable or compression is not smaller", async () => {
    const original = image("photo.jpg", 2 * MiB);
    const unavailable = compressionAdapters([], { decodeError: new Error("not supported") });
    await expect(compressImage(original, {}, unavailable.adapters)).resolves.toBe(original);
    expect(unavailable.close).not.toHaveBeenCalled();

    const larger = compressionAdapters([2.5 * MiB, 2.5 * MiB, 2.5 * MiB, 2.5 * MiB, 2.5 * MiB]);
    await expect(compressImage(original, {}, larger.adapters)).resolves.toBe(original);
    expect(larger.close).toHaveBeenCalledOnce();
  });

  it("closes decoded resources when encoding fails", async () => {
    const { adapters, close } = compressionAdapters([], { encodeError: new Error("canvas failed") });

    await expect(compressImage(image("photo.jpg", 2 * MiB), {}, adapters)).resolves.toMatchObject({ name: "photo.jpg" });
    expect(close).toHaveBeenCalledOnce();
  });

  it("never returns a result above the server cap", async () => {
    const { adapters, close } = compressionAdapters([9 * MiB, 9 * MiB, 9 * MiB, 9 * MiB, 9 * MiB]);

    const hugePng = bytesFile("huge.png", 9 * MiB, "image/png", pngBytes("IHDR", "IDAT", "IEND"));
    await expect(compressImage(hugePng, {}, adapters))
      .rejects.toThrow("图片压缩失败，请更换图片");
    expect(close).toHaveBeenCalledOnce();
  });

  it("rejects an over-cap encoded candidate even when it is smaller than the original", async () => {
    const { adapters, close } = compressionAdapters([8.5 * MiB, 8.5 * MiB, 8.5 * MiB, 8.5 * MiB, 8.5 * MiB]);

    const hugePng = bytesFile("huge.png", 9 * MiB, "image/png", pngBytes("IHDR", "IDAT", "IEND"));
    await expect(compressImage(hugePng, {}, adapters))
      .rejects.toThrow("图片压缩失败，请更换图片");
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("createImageAssets", () => {
  it("creates a 2000px main image and a lightweight 480px thumbnail", async () => {
    const { adapters, encode } = compressionAdapters([800 * 1024, 80 * 1024]);
    const result = await createImageAssets(image("work.png", 2 * MiB), {}, adapters);

    expect(result.image).toMatchObject({ size: 800 * 1024, type: "image/jpeg" });
    expect(result.thumbnail).toMatchObject({ size: 80 * 1024, type: "image/jpeg" });
    expect(encode.mock.calls.map((call) => call[1])).toEqual([
      { width: 2000, height: 1000 },
      { width: 480, height: 240 },
    ]);
    expect(result.thumbnail.size).toBeLessThanOrEqual(MAX_THUMBNAIL_BYTES);
  });

  it("preserves an animated main image but generates a static thumbnail", async () => {
    const file = image("work.gif", 2 * MiB, "image/gif");
    const { adapters, decode } = compressionAdapters([80 * 1024]);
    const result = await createImageAssets(file, {}, adapters);

    expect(result.image).toBe(file);
    expect(result.thumbnail).toMatchObject({ type: "image/jpeg", size: 80 * 1024 });
    expect(decode).toHaveBeenCalledOnce();
  });
});
