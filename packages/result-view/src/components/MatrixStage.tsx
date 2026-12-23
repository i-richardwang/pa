import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type CSSProperties, useMemo, useState } from "react";
import type { CardHighlightCell, CrystalDrillCell } from "../card_host.ts";
import type { CompiledCrystalMatrix } from "../compiler/crystal_chart.ts";
import { formatMeasureDelta, sharedDecimals } from "../compiler/format.ts";
import { scrollPane } from "../scene.ts";
import type { OrgDrill } from "../view_edit.ts";
import { DrillLabel } from "./DrillLabel.tsx";
import { REVEALED, useRevealedCell } from "./revealed_cell.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";

/** Share of the hue in the lightest and the strongest cell; the figure stays readable on both. */
const HEAT = { from: 6, span: 40 } as const;

export function MatrixStage({
  payload,
  matrix,
  fill,
  onDrill,
  orgDrill,
  onDrillGroup,
  highlightedCell,
}: {
  payload: CrystalBoxPayload;
  matrix: CompiledCrystalMatrix;
  fill: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
  orgDrill?: OrgDrill;
  onDrillGroup?: (value: string) => void;
  highlightedCell?: CardHighlightCell;
}) {
  const revealed = useRevealedCell<HTMLTableCellElement>(highlightedCell);
  const [hover, setHover] = useState<string | null>(null);
  const extent = useMemo(
    () =>
      matrix.rows.reduce(
        (max, row) =>
          row.cells.reduce(
            (most, { cell }) =>
              !cell?.suppressed && typeof cell?.value === "number"
                ? Math.max(most, Math.abs(cell.value))
                : most,
            max,
          ),
        0,
      ),
    [matrix],
  );
  const decimals = sharedDecimals(matrix.rows.flatMap((r) => r.cells.map((e) => e.cell?.value)));
  const drillOf = (column: string) => (orgDrill?.column === column ? orgDrill : undefined);
  return (
    <div data-stage="matrix" className={`pa-fade-both ${scrollPane(fill)}`}>
      <table
        onMouseLeave={() => setHover(null)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setHover(null);
        }}
        className="w-full border-separate border-spacing-0.5 text-xs tabular-nums"
      >
        <thead className="sticky top-0 z-10">
          <tr>
            <th className="sticky left-0 z-20 whitespace-nowrap bg-surface-primary py-1.5 pr-3 text-left font-normal text-secondary">
              {matrix.rowDim.title}
              <span className="px-1 text-tertiary">/</span>
              {matrix.colDim.title}
            </th>
            {matrix.columns.map((category) => (
              <th
                key={category.key}
                className={`whitespace-nowrap bg-surface-primary px-2 py-1.5 text-center font-normal ${hover === category.key ? "text-primary" : "text-secondary"}`}
              >
                <DrillLabel
                  cell={category}
                  label={category.label}
                  drill={drillOf(matrix.colDim.key)}
                  onDrill={onDrillGroup}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((r) => (
            <tr key={r.category.key} className="group/row">
              <td className="sticky left-0 z-1 whitespace-nowrap bg-surface-primary py-2 pr-3 text-left text-primary">
                <DrillLabel
                  cell={r.category}
                  label={r.category.label}
                  drill={drillOf(matrix.rowDim.key)}
                  onDrill={onDrillGroup}
                />
              </td>
              {r.cells.map((entry, colIdx) => {
                const sourceRow = entry.rowIndex >= 0 ? payload.rows[entry.rowIndex] : undefined;
                const v = entry.cell?.suppressed ? null : entry.cell?.value;
                // Tinted by its size and by its direction as it reads: what shows as zero has none.
                const sign =
                  typeof v === "number"
                    ? formatMeasureDelta({ ...matrix.activeMeasure, diff: v, pct_change: null })
                        .sign
                    : 0;
                const heat =
                  typeof v === "number" && sign !== 0
                    ? `color-mix(in oklab,var(--chart-${sign < 0 ? "negative" : "positive"}) ${HEAT.from + HEAT.span * Math.sqrt(Math.abs(v) / extent)}%, transparent)`
                    : undefined;
                const col = matrix.columns[colIdx]!.key;
                const lit =
                  sourceRow !== undefined &&
                  highlightedCell?.row_index === entry.rowIndex &&
                  highlightedCell.col_key === matrix.activeMeasure.key;
                return (
                  <td
                    ref={lit ? revealed : undefined}
                    data-highlighted-cell={lit || undefined}
                    onMouseEnter={() => setHover(col)}
                    onFocus={() => setHover(col)}
                    style={
                      heat
                        ? ({ "--heat": heat, backgroundColor: "var(--heat)" } as CSSProperties)
                        : undefined
                    }
                    key={col}
                    className={`whitespace-nowrap rounded-xs px-2 py-2 text-center text-primary hover:ring-1 hover:ring-trans-25 hover:ring-inset ${heat ? "" : "bg-trans-2"} ${lit ? `${REVEALED} ring-2 ring-interactive-base/70 ring-inset` : ""}`}
                  >
                    <ValueCell
                      cell={entry.cell}
                      column={matrix.activeMeasure}
                      decimals={decimals}
                      onDrill={
                        onDrill && sourceRow
                          ? () => onDrill(drillCell(sourceRow, payload))
                          : undefined
                      }
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
