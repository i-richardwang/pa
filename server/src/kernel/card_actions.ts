import type { CrystalBoxPayload, Scalar } from "@pa/kernel";

/** Marker for k-anonymity suppressed cells; matches the card so exports never carry the value. */
export const SUPPRESSED_MARK = "—";

// Spreadsheet apps evaluate cells starting with these as formulas (OWASP CSV injection).
const FORMULA_PREFIX = /^[=+\-@\t\r]/;

function csvText(value: Scalar): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return String(value);
  return FORMULA_PREFIX.test(value) ? `'${value}` : value;
}

const csvField = (text: string) =>
  /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;

/** RFC 4180 CSV with a UTF-8 BOM so spreadsheet apps detect the Chinese headers. */
export function crystalCsv(payload: CrystalBoxPayload): string {
  const header = payload.columns.map((c) => csvField(csvText(c.title))).join(",");
  const lines = payload.rows.map((row) =>
    payload.columns
      .map((c) => {
        const cell = row[c.key];
        return csvField(cell?.suppressed ? SUPPRESSED_MARK : csvText(cell?.value ?? null));
      })
      .join(","),
  );
  return `\uFEFF${[header, ...lines].join("\r\n")}\r\n`;
}

export function csvFilename(title: string, runId: string): string {
  const safe =
    title
      .normalize("NFKC")
      .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}\s]+/gu, "_")
      .replace(/^[._]+|[._]+$/g, "")
      .slice(0, 60) || "pa_export";
  return `${safe}_${runId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}.csv`;
}
