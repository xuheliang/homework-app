// 管理端时间工具：一律按北京时间（UTC+8 固定偏移）处理，与
// utils/assignments.js 的 formatBeijingTime 同一手法，不依赖设备时区。
const BEIJING_OFFSET = 8 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function two(value) {
  return String(value).padStart(2, "0");
}

function beijingParts(value) {
  const date = new Date(Number(value) + BEIJING_OFFSET);
  return {
    date: `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`,
    time: `${two(date.getUTCHours())}:${two(date.getUTCMinutes())}`,
  };
}

// 布置作业默认截止时间：北京时间明天 20:00（与网页端一致）。
function tomorrowEveningBeijing(now = Date.now()) {
  const date = new Date(now + BEIJING_OFFSET + DAY);
  return {
    date: `${date.getUTCFullYear()}-${two(date.getUTCMonth() + 1)}-${two(date.getUTCDate())}`,
    time: "20:00",
  };
}

// date/time picker 的值按北京时间解释，转成 ISO 交给服务端。
function pickerToIso(dateValue, timeValue) {
  return new Date(`${dateValue}T${timeValue || "20:00"}:00+08:00`).toISOString();
}

// 最近 count 个已完整过去的北京月份（不含当前月），最新在前，供数据清理选择。
function pastBeijingMonths(now = Date.now(), count = 12) {
  const current = new Date(now + BEIJING_OFFSET);
  const total = current.getUTCFullYear() * 12 + current.getUTCMonth();
  const months = [];
  for (let index = 1; months.length < count; index += 1) {
    const past = total - index;
    months.push(`${Math.floor(past / 12)}-${two((past % 12) + 1)}`);
  }
  return months;
}

function cleanupConfirmText(month) {
  return `删除 ${month}`;
}

module.exports = { beijingParts, tomorrowEveningBeijing, pickerToIso, pastBeijingMonths, cleanupConfirmText };
