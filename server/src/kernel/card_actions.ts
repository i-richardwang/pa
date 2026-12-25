import { encodeCsv, clockRangeLabel } from "@pa/kernel/protocol";
import type { CrystalBoxPayload } from "@pa/kernel";
import { projectResultTable } from "./result_table.ts";

/** Marker for k-anonymity suppressed cells; matches the card so exports never carry the value. */
export const SUPPRESSED_MARK = "—";

/** The projected table as a file; a cell no comparison fills stays empty. */
export function crystalCsv(payload: CrystalBoxPayload) {
  const { columns, rows } = projectResultTable(payload);
  return encodeCsv([
    columns.map((c) => c.title),
    ...rows.map((row) =>
      columns.map((c) => {
        const cell = row[c.key];
        return cell?.suppressed ? SUPPRESSED_MARK : (cell?.value ?? null);
      }),
    ),
  ]);
}
export function exportFilename(payload: CrystalBoxPayload, runId: string) {
  return csvFilename(payload.title, runId, clockRangeLabel(payload.meta.clock_points));
}

/** Keep the observation period even when a long title needs shortening. */
export function csvFilename(title: string, runId: string, period = ""): string {
  const name = title
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}\s]+/gu, "_")
    .replace(/^[._]+|[._]+$/g, "");
  const safe = [...name].slice(0, 60).join("") || "pa_export";
  return `${safe}${period ? `_${period}` : ""}_${runId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8)}.csv`;
}
