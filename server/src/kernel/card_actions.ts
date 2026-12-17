import type {
  BaselineComparison,
  BaselineDeltaEntry,
  CrystalBoxPayload,
  KernelRow,
  Scalar,
} from "@pa/kernel";

/** Marker for k-anonymity suppressed cells; matches the card so exports never carry the value. */
export const SUPPRESSED_MARK = "—";

const keyColumns = (payload: CrystalBoxPayload) =>
  payload.columns.filter((c) => c.role !== "measure").map((c) => c.key);

/** Rows by their key tuple; a tuple seen twice maps to `null` and never aligns. */
function rowIndex(rows: KernelRow[], keys: string[]): Map<string, KernelRow | null> {
  const index = new Map<string, KernelRow | null>();
  for (const row of rows) {
    if (keys.some((k) => row[k]?.suppressed)) continue;
    const id = JSON.stringify(keys.map((k) => row[k]?.value ?? null));
    index.set(id, index.has(id) ? null : row);
  }
  return index;
}

/** Whether both payloads share identical key columns and at least one shared numeric measure. */
export function payloadsComparable(
  derived: CrystalBoxPayload,
  baseline: CrystalBoxPayload,
): boolean {
  const keys = keyColumns(derived);
  const baselineKeys = new Set(keyColumns(baseline));
  if (keys.length !== baselineKeys.size || keys.some((k) => !baselineKeys.has(k))) return false;
  const baselineMeasures = new Set(
    baseline.columns.filter((c) => c.role === "measure" && c.scalar === "number").map((c) => c.key),
  );
  return derived.columns.some(
    (c) => c.role === "measure" && c.scalar === "number" && baselineMeasures.has(c.key),
  );
}

/**
 * Deltas over the numeric measures both payloads share, for rows aligned on an identical
 * clock/dimension key set. A cell suppressed on either side never yields a delta.
 */
export function baselineDeltas(
  derived: CrystalBoxPayload,
  baseline: CrystalBoxPayload,
): Pick<BaselineComparison, "deltas" | "suppressed_delta_count"> {
  const keys = keyColumns(derived);
  const baselineKeys = new Set(keyColumns(baseline));
  if (keys.length !== baselineKeys.size || keys.some((k) => !baselineKeys.has(k)))
    return { deltas: [], suppressed_delta_count: 0 };
  const baselineMeasures = new Set(
    baseline.columns.filter((c) => c.role === "measure" && c.scalar === "number").map((c) => c.key),
  );
  const measures = derived.columns.filter(
    (c) => c.role === "measure" && c.scalar === "number" && baselineMeasures.has(c.key),
  );
  const baselineRows = rowIndex(baseline.rows, keys);
  const deltas: BaselineDeltaEntry[] = [];
  let suppressed = 0;
  for (const [id, row] of rowIndex(derived.rows, keys)) {
    const base = baselineRows.get(id);
    if (!row || !base) continue;
    const key_values: Record<string, Scalar> = Object.fromEntries(
      keys.map((k) => [k, row[k]?.value ?? null]),
    );
    for (const m of measures) {
      const d = row[m.key];
      const b = base[m.key];
      if (d?.suppressed || b?.suppressed) {
        suppressed += 1;
        continue;
      }
      if (typeof d?.value !== "number" || typeof b?.value !== "number") continue;
      const diff = d.value - b.value;
      deltas.push({
        key_values,
        measure_key: m.key,
        measure_title: m.title,
        ...(m.quantity && { quantity: m.quantity }),
        baseline_value: b.value,
        derived_value: d.value,
        diff,
        pct_change: b.value === 0 ? null : diff / Math.abs(b.value),
      });
    }
  }
  return { deltas, suppressed_delta_count: suppressed };
}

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
