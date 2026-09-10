// 与网页端 public/image-tools.js 的 formatBytes 保持一致。
function formatBytes(bytes) {
  const value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  const mebibyte = 1024 * 1024;
  if (value < mebibyte) {
    return `${Math.max(1, Math.round(value / 1024))} KB`;
  }
  return `${(value / mebibyte).toFixed(1)} MB`;
}

// 汇总名单导入预览：跳过 = 文件内重复 + 账号已存在，错误 = 格式无效，
// 明细按行号排序，原因直接沿用服务端返回的 reason。
function summarizeRosterPreview(preview) {
  const source = preview || {};
  const skipped = [...(source.fileDuplicates || []), ...(source.existing || [])];
  const invalid = source.invalid || [];
  const issues = [...skipped, ...invalid]
    .map((item) => ({
      rowNumber: item.rowNumber,
      displayName: item.displayName,
      reason: item.reason || "无法导入",
    }))
    .sort((first, second) => first.rowNumber - second.rowNumber);
  return {
    totalRows: source.totalRows || 0,
    importableCount: (source.importable || []).length,
    skippedCount: skipped.length,
    errorCount: invalid.length,
    issues,
    canCommit: (source.importable || []).length > 0,
  };
}

function countdownText(expiresAt, now = Date.now()) {
  const remaining = Math.floor((Number(expiresAt) - now) / 60000);
  if (remaining <= 0) return "已过期";
  return `${remaining} 分钟内有效`;
}

module.exports = { formatBytes, summarizeRosterPreview, countdownText };
