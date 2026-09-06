import { describe, expect, it } from "vitest";
import {
  classifyRosterRows,
  escapeCsvCell,
  hashImportToken,
  MAX_ROSTER_FILE_BYTES,
  MAX_ROSTER_ROWS,
  readRosterRows,
  rosterErrorsCsv,
} from "../src/roster-import";

function csvFile(contents: string, name = "students.csv"): File {
  return new File([contents], name, { type: "text/csv" });
}

describe("roster import", () => {
  it("classifies importable, duplicate, existing, and invalid rows", () => {
    const preview = classifyRosterRows(
      [["备注", "学生姓名"], ["", "zhangsan"], ["", " ZhangSan "], ["", "lisi"], ["", "=cmd"]],
      new Set(["lisi"]),
    );

    expect(preview.importable.map((row) => row.loginName)).toEqual(["zhangsan"]);
    expect(preview.fileDuplicates).toHaveLength(1);
    expect(preview.existing).toHaveLength(1);
    expect(preview.invalid).toHaveLength(1);
    expect(preview.totalRows).toBe(4);
  });

  it("parses quoted UTF-8 CSV with CRLF and embedded commas", async () => {
    await expect(readRosterRows(csvFile(
      '\uFEFF学生姓名,备注\r\n"zhangsan","一班,重点"\r\n"li""si",普通\r\n',
    ))).resolves.toEqual([
      ["学生姓名", "备注"],
      ["zhangsan", "一班,重点"],
      ['li"si', "普通"],
    ]);
  });

  it("rejects unsupported, oversized, malformed, and overlong rosters", async () => {
    await expect(readRosterRows(csvFile("学生姓名\nzhangsan", "students.txt")))
      .rejects.toThrow("仅支持 .xlsx 和 .csv 文件");
    const oversized = new File([new Uint8Array(MAX_ROSTER_FILE_BYTES + 1)], "large.csv");
    await expect(readRosterRows(oversized)).rejects.toThrow("名单文件不能超过 2 MiB");
    await expect(readRosterRows(csvFile('学生姓名\n"未闭合'))).rejects.toThrow("CSV 文件格式无效");
    expect(() => classifyRosterRows([["姓名"], ["zhangsan"]], new Set()))
      .toThrow("未找到“学生姓名”列");
    expect(() => classifyRosterRows([
      ["学生姓名"],
      ...Array.from({ length: MAX_ROSTER_ROWS + 1 }, (_, index) => [`student${index}`]),
    ], new Set())).toThrow("名单不能超过 500 行");
  });

  it("exports a formula-safe CSV error report", () => {
    expect(escapeCsvCell("=2+2")).toBe("'=2+2");
    expect(escapeCsvCell("张三,同学")).toBe('"张三,同学"');
    const preview = classifyRosterRows(
      [["学生姓名"], ["zhangsan"], ["zhangsan"], ["lisi"], ["=cmd"]],
      new Set(["lisi"]),
    );
    const csv = rosterErrorsCsv(preview);
    expect(csv).toContain("行号,学生姓名,原因");
    expect(csv).toContain("3,zhangsan,文件内重复");
    expect(csv).toContain("4,lisi,账号已存在");
    expect(csv).toContain("5,'=cmd,姓名格式无效");
  });

  it("hashes preview tokens without retaining the plaintext token", async () => {
    const first = await hashImportToken("preview-token");
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    await expect(hashImportToken("preview-token")).resolves.toBe(first);
    await expect(hashImportToken("another-token")).resolves.not.toBe(first);
  });
});
