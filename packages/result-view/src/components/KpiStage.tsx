import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { comparisonLookup } from "../compiler/crystal_chart.ts";
import {
  formatMeasureDelta,
  formatMeasureValue,
  HIDDEN_LABEL,
  SIGN_TONE,
  signOf,
} from "../compiler/format.ts";
import type { CardHighlightCell, CrystalDrillCell } from "../card_host.ts";
import { scrollPane } from "../scene.ts";
import { REVEALED, useRevealedCell } from "./revealed_cell.ts";
import { ValueCell, drillCell } from "./ValueCell.tsx";

export function KpiStage({
  payload,
  compact,
  fill,
  onDrill,
  highlightedCell,
}: {
  payload: CrystalBoxPayload;
  compact: boolean;
  fill: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
  highlightedCell?: CardHighlightCell;
}) {
  const revealed = useRevealedCell<HTMLDivElement>(highlightedCell);
  // A shifted clock names its own reference point; any other reference is named by its label.
  const shifted = payload.comparison?.kind === "yoy" || payload.comparison?.kind === "mom";
  const lookup = comparisonLookup(payload);
  const measures = payload.columns
    .filter((c) => c.role === "measure")
    .toSorted(
      (a, b) =>
        Number(b.key === payload.primary_measure) - Number(a.key === payload.primary_measure),
    );
  const group = payload.columns.filter(
    (c) => c.role === "dimension" || (payload.rows.length > 1 && c.role === "clock"),
  );
  return (
    <div
      data-stage="kpi"
      className={`grid content-start grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3 ${scrollPane(fill)}`}
    >
      {payload.rows.flatMap((row, rowIndex) =>
        measures.map((column) => {
          const cell = row[column.key];
          const entry = lookup(row, column.key);
          const delta = entry && formatMeasureDelta(entry);
          // The badge shows the relative change only where it reads in the difference's direction.
          const relative =
            entry?.quantity !== "rate" && delta?.change && signOf(delta.change) === delta.sign;
          const label = group.map((c) =>
            row[c.key]?.suppressed ? HIDDEN_LABEL : formatMeasureValue(row[c.key]?.value, c),
          );
          const lit =
            highlightedCell?.col_key === column.key &&
            (highlightedCell.row_index ?? 0) === rowIndex;
          return (
            <div
              key={JSON.stringify([rowIndex, ...label, column.key])}
              ref={lit ? revealed : undefined}
              data-highlighted-cell={lit || undefined}
              className={`group relative min-w-0 py-2 ${lit ? `${REVEALED} rounded-lg bg-blue-weaker/60 px-2 ring-1 ring-interactive-base/60 ring-inset` : ""}`}
            >
              <div className="flex flex-wrap justify-between gap-1 text-secondary text-xs">
                <span>{[...label, column.title].join(" · ")}</span>
                {onDrill && cell?.value != null && !cell.suppressed && (
                  <button
                    type="button"
                    className="cursor-pointer rounded-sm text-2xs opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100 pa-focus"
                    onClick={() => onDrill(drillCell(row, payload))}
                  >
                    查看明细 ↗
                  </button>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-baseline gap-2">
                <div
                  className={`font-medium tabular-nums tracking-tight ${compact ? "text-3xl" : "text-4xl"}`}
                >
                  <ValueCell column={column} cell={cell} />
                </div>
                {entry && delta && (
                  <span
                    title={delta.diff}
                    className={`rounded-md bg-trans-5 px-1.5 py-0.5 font-medium text-xs tabular-nums ${delta.sign === 0 ? "text-secondary" : SIGN_TONE[delta.sign]}`}
                  >
                    {relative ? delta.change : delta.diff}
                  </span>
                )}
              </div>
              {entry && (
                <div className="mt-1 text-secondary text-xs tabular-nums">
                  对照 ·{" "}
                  {(shifted && entry.reference_clock_label) || payload.comparison?.reference_label}{" "}
                  {formatMeasureValue(entry.reference_value, column)}
                </div>
              )}
            </div>
          );
        }),
      )}
    </div>
  );
}
