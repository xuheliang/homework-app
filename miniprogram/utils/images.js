const MAX_IMAGES = 12;

function addImages(current, selected) {
  const next = [...(current || []), ...(selected || [])];
  if (next.length > MAX_IMAGES) throw new Error(`最多选择 ${MAX_IMAGES} 张图片`);
  return next.map((item, index) => ({
    ...item,
    position: index,
    status: item.status || "waiting",
  }));
}

function removeImage(current, index) {
  return current.filter((_, itemIndex) => itemIndex !== index)
    .map((item, position) => ({ ...item, position }));
}

function encode(value) {
  const escaped = encodeURIComponent(value);
  const bytes = [];
  for (let index = 0; index < escaped.length; index += 1) {
    if (escaped[index] === "%") {
      bytes.push(Number.parseInt(escaped.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(escaped.charCodeAt(index));
    }
  }
  return new Uint8Array(bytes);
}

function join(parts) {
  const length = parts.reduce((total, part) => total + part.byteLength, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    const bytes = part instanceof Uint8Array ? part : new Uint8Array(part);
    output.set(bytes, offset);
    offset += bytes.byteLength;
  }
  return output.buffer;
}

function buildMultipart({ fields = {}, files = [], boundary }) {
  const marker = boundary || `----zouzou-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(encode(`--${marker}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    parts.push(encode(
      `--${marker}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
    ));
    parts.push(file.data);
    parts.push(encode("\r\n"));
  }
  parts.push(encode(`--${marker}--\r\n`));
  return {
    body: join(parts),
    boundary: marker,
    contentType: `multipart/form-data; boundary=${marker}`,
  };
}

function readFile(wx, filePath) {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({ filePath, success: ({ data }) => resolve(data), fail: reject });
  });
}

function compressImage(wx, src, quality) {
  return new Promise((resolve, reject) => {
    wx.compressImage({ src, quality, success: ({ tempFilePath }) => resolve(tempFilePath), fail: reject });
  });
}

function requestBinary(wx, options) {
  return new Promise((resolve, reject) => {
    wx.request({ ...options, success: resolve, fail: reject });
  });
}

async function uploadDraftImage({ wx, baseUrl, session, draftId, item }) {
  const originalPath = await compressImage(wx, item.tempFilePath, 82);
  const thumbnailPath = await compressImage(wx, item.tempFilePath, 28);
  const [original, thumbnail] = await Promise.all([
    readFile(wx, originalPath),
    readFile(wx, thumbnailPath),
  ]);
  if (thumbnail.byteLength > 200 * 1024) throw new Error("缩略图过大，请换一张图片");
  const multipart = buildMultipart({
    fields: { uploadKey: item.uploadKey, position: String(item.position) },
    files: [
      { name: "image", filename: "work.jpg", contentType: "image/jpeg", data: original },
      { name: "thumbnail", filename: "thumb.jpg", contentType: "image/jpeg", data: thumbnail },
    ],
  });
  const response = await requestBinary(wx, {
    url: `${String(baseUrl).replace(/\/+$/, "")}/api/submission-drafts/${draftId}/images`,
    method: "POST",
    data: multipart.body,
    header: { ...session.authorizationHeader(), "content-type": multipart.contentType },
  });
  if (response.statusCode < 200 || response.statusCode >= 300) {
    const message = response.data && response.data.error ? response.data.error : "图片上传失败";
    const error = new Error(message);
    error.status = response.statusCode;
    throw error;
  }
  return response.data.image;
}

module.exports = {
  MAX_IMAGES,
  addImages,
  removeImage,
  buildMultipart,
  uploadDraftImage,
};
