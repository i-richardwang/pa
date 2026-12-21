import { encodeCsv } from "@pa/kernel/protocol";
import type { CrystalBoxPayload } from "@pa/kernel";

/** Marker for k-anonymity suppressed cells; matches the card so exports never carry the value. */
export const SUPPRESSED_MARK = "—";

export function crystalCsv(payload: CrystalBoxPayload) {
  return encodeCsv([
    payload.columns.map((c) => c.title),
    ...payload.rows.map((row) =>
      payload.columns.map((c) => {
        const cell = row[c.key];
        return cell?.suppressed ? SUPPRESSED_MARK : (cell?.value ?? null);
      }),
    ),
  ]);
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
