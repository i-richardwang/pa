import type { CrystalBoxPayload, KernelCell, OutputColumn, Scalar } from "@pa/kernel/protocol";
import { LockKeyhole } from "lucide-react";
import { formatMeasureValue, HIDDEN_LABEL } from "../compiler/format.ts";
import type { CrystalDrillCell } from "../card_host.ts";

export const SUPPRESSED_TITLE = "样本量低于隐私保护阈值，已隐藏";
export function ValueCell({
  cell,
  column,
  decimals,
  onDrill,
}: {
  cell: KernelCell | undefined;
  column: OutputColumn;
  /** Shared with the figures above and below. */
  decimals?: number;
  onDrill?: () => void;
}) {
  if (cell?.suppressed)
    return (
      <span
        title={SUPPRESSED_TITLE}
        data-suppressed="true"
        className="inline-flex items-center gap-1 text-secondary"
        role="img"
        aria-label={HIDDEN_LABEL}
      >
        <LockKeyhole className="size-3" />—
      </span>
    );
  const empty = cell?.value === null || cell?.value === undefined;
  const text = formatMeasureValue(cell?.value ?? null, column, decimals);
  if (!onDrill || empty) return <span className={empty ? "text-tertiary" : undefined}>{text}</span>;
  return (
    <button
      type="button"
      onClick={onDrill}
      title="查看构成记录"
      className="cursor-pointer rounded-xs hover:text-interactive-strong pa-focus"
    >
      {text}
    </button>
  );
}

/** Cell coordinates keyed by the kernel's drilldown dimensions, not every dimension column. */
export function drillCell(
  row: Record<string, KernelCell>,
  payload: CrystalBoxPayload,
): CrystalDrillCell {
  const columns: OutputColumn[] = payload.columns;
  const dims = new Set(
    payload.drilldown_dimensions ?? columns.filter((c) => c.role === "dimension").map((c) => c.key),
  );
  const coordinates: Record<string, Scalar> = {};
  let clockLabel: string | undefined;
  for (const c of columns) {
    const value = row[c.key]?.value ?? null;
    if (dims.has(c.key)) coordinates[c.key] = value;
    else if (c.role === "clock" && typeof value === "string") clockLabel = value;
  }
  return clockLabel === undefined ? { coordinates } : { coordinates, clockLabel };
}
