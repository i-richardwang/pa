import type { Scalar } from "./types.ts";
// Spreadsheet apps evaluate cells starting with these as formulas (OWASP CSV injection).
const FORMULA_PREFIX = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/;

function csvText(value: Scalar): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return String(value);
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

const csvField = (text: string) =>
  /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

export function encodeCsv(rows: readonly (readonly Scalar[])[]) {
  return (
    "\uFEFF" +
    rows.map((row) => row.map((v) => csvField(csvText(v))).join(",")).join("\r\n") +
    "\r\n"
  );
}
