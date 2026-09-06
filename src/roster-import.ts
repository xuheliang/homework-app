import { readSheet } from "read-excel-file/universal";
import { isAllowedLoginName, normalizeLoginName } from "./auth";
import { ApiError } from "./http";

export const MAX_ROSTER_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ROSTER_ROWS = 500;

export interface RosterRow {
  rowNumber: number;
  displayName: string;
  loginName: string;
}

export interface RosterIssue extends RosterRow {
  reason: "文件内重复" | "账号已存在" | "姓名格式无效";
}

export interface RosterPreview {
  totalRows: number;
  importable: RosterRow[];
  fileDuplicates: RosterIssue[];
  existing: RosterIssue[];
  invalid: RosterIssue[];
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let closedQuote = false;

  const finishCell = () => {
    row.push(cell);
    cell = "";
    closedQuote = false;
  };
  const finishRow = () => {
    finishCell();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inQuotes) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
          closedQuote = true;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (closedQuote && character !== "," && character !== "\r" && character !== "\n") {
      throw new ApiError(400, "CSV 文件格式无效");
    }
    if (character === '"') {
      if (cell.length > 0) throw new ApiError(400, "CSV 文件格式无效");
      inQuotes = true;
    } else if (character === ",") {
      finishCell();
    } else if (character === "\r" || character === "\n") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      finishRow();
    } else {
      cell += character;
    }
  }

  if (inQuotes) throw new ApiError(400, "CSV 文件格式无效");
  if (cell.length > 0 || row.length > 0 || (text.length > 0 && !/[\r\n]$/.test(text))) {
    finishRow();
  }
  if (rows[0]?.[0]?.startsWith("\uFEFF")) rows[0][0] = rows[0][0].slice(1);
  return rows;
}

export async function readRosterRows(file: File): Promise<unknown[][]> {
  if (file.size > MAX_ROSTER_FILE_BYTES) {
    throw new ApiError(400, "名单文件不能超过 2 MiB");
  }
  const extension = file.name.toLocaleLowerCase("en-US").match(/\.[^.]+$/)?.[0];
  let rows: unknown[][];
  if (extension === ".csv") {
    rows = parseCsv(await file.text());
  } else if (extension === ".xlsx") {
    try {
      rows = await readSheet(file, 1);
    } catch {
      throw new ApiError(400, "Excel 文件解析失败");
    }
  } else {
    throw new ApiError(400, "仅支持 .xlsx 和 .csv 文件");
  }
  if (rows.length > MAX_ROSTER_ROWS + 1) {
    throw new ApiError(400, `名单不能超过 ${MAX_ROSTER_ROWS} 行`);
  }
  return rows;
}

function cellText(value: unknown): string {
  if (typeof value === "string" || typeof value === "number") return String(value).trim();
  return "";
}

export function classifyRosterRows(rows: unknown[][], existingNames: Set<string>): RosterPreview {
  const headerRowIndex = rows.findIndex((row) => row.some((cell) => cellText(cell) === "学生姓名"));
  if (headerRowIndex < 0) throw new ApiError(400, "未找到“学生姓名”列");
  const nameColumnIndex = rows[headerRowIndex].findIndex((cell) => cellText(cell) === "学生姓名");
  const dataRows = rows.slice(headerRowIndex + 1);
  if (dataRows.length > MAX_ROSTER_ROWS) {
    throw new ApiError(400, `名单不能超过 ${MAX_ROSTER_ROWS} 行`);
  }

  const existing = new Set([...existingNames].map(normalizeLoginName));
  const seen = new Set<string>();
  const preview: RosterPreview = {
    totalRows: 0,
    importable: [],
    fileDuplicates: [],
    existing: [],
    invalid: [],
  };

  dataRows.forEach((row, offset) => {
    if (row.every((cell) => cellText(cell) === "")) return;
    preview.totalRows += 1;
    const displayName = cellText(row[nameColumnIndex]);
    const loginName = normalizeLoginName(displayName);
    const base = { rowNumber: headerRowIndex + offset + 2, displayName, loginName };
    if (!isAllowedLoginName(loginName) || loginName === "zouzou") {
      preview.invalid.push({ ...base, reason: "姓名格式无效" });
    } else if (seen.has(loginName)) {
      preview.fileDuplicates.push({ ...base, reason: "文件内重复" });
    } else if (existing.has(loginName)) {
      seen.add(loginName);
      preview.existing.push({ ...base, reason: "账号已存在" });
    } else {
      seen.add(loginName);
      preview.importable.push(base);
    }
  });
  return preview;
}

export function escapeCsvCell(value: string): string {
  let safe = value;
  if (/^[=+@-]/.test(safe)) safe = `'${safe}`;
  if (/[",\r\n]/.test(safe)) safe = `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

export function rosterErrorsCsv(preview: RosterPreview): string {
  const issues = [...preview.fileDuplicates, ...preview.existing, ...preview.invalid]
    .sort((left, right) => left.rowNumber - right.rowNumber);
  return [
    "行号,学生姓名,原因",
    ...issues.map((issue) => [
      String(issue.rowNumber),
      escapeCsvCell(issue.displayName),
      issue.reason,
    ].join(",")),
  ].join("\r\n");
}

export async function hashImportToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
