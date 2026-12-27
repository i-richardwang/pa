import {
  type CrystalBoxPayload,
  formatMeasureDelta,
  type KernelOrgDirectoryView,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { type CSSProperties, useMemo, useState } from "react";
import type { CrystalDrillCell } from "../card_host.ts";
import type { CompiledCrystalMatrix } from "../compiler/crystal_chart.ts";
import { scrollPane } from "../scene.ts";
import type { DrillValue, OrgDrill } from "../view_edit.ts";
import { columnPosition } from "./column_position.ts";
import { DrillLabel } from "./DrillLabel.tsx";
import { ValueCell } from "./ValueCell.tsx";

/** Share of the hue in the lightest and the strongest cell; the figure stays readable on both. */
const HEAT = { from: 6, span: 40 } as const;

export function MatrixStage({
  payload,
  matrix,
  fill,
  orgDirectory,
  onDrill,
  drills,
  orgDrill,
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  matrix: CompiledCrystalMatrix;
  fill: boolean;
  orgDirectory?: KernelOrgDirectoryView;
  onDrill?: (cell: CrystalDrillCell) => void;
  drills?: readonly OrgDrill[];
  orgDrill?: OrgDrill;
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
}) {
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
  const decimals = useMemo(
    () =>
      sharedDecimals(
        matrix.rows.flatMap((r) => r.cells.map((e) => e.cell?.value)),
        matrix.activeMeasure,
      ),
    [matrix],
  );
  const activeDrills = drills ?? (orgDrill ? [orgDrill] : []);
  const drillOf = (column: string) => activeDrills.find((d) => d.column === column);
  const colDrill = drillOf(matrix.colDim.key);
  const rowDrill = drillOf(matrix.rowDim.key);
  return (
    <section
      ref={columnPosition}
      data-stage="matrix"
      aria-label="矩阵表格"
      className={`@container pa-focus ${scrollPane(fill)}`}
    >
      <table
        onMouseLeave={() => setHover(null)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setHover(null);
        }}
        className="w-full border-separate border-spacing-0.5 text-xs leading-5 tabular-nums"
      >
        <thead className="sticky top-0 z-10">
          <tr>
            <th
              scope="col"
              className="sticky left-0 z-20 bg-surface-primary py-1.5 pr-3 text-left font-normal text-secondary"
            >
              <div className="max-w-[min(32cqi,12em)] text-balance [overflow-wrap:anywhere]">
                {matrix.rowDim.title}
                <span className="px-1 text-tertiary">/</span>
                {matrix.colDim.title}
              </div>
            </th>
            {matrix.columns.map((category) => (
              <th
                key={category.key}
                scope="col"
                className={`bg-surface-primary px-2 py-1.5 text-right font-normal ${hover === category.key ? "text-primary" : "text-secondary"}`}
              >
                <div className="ml-auto w-max max-w-[10em] [overflow-wrap:anywhere] [&>button]:max-w-full">
                  <DrillLabel
                    cell={category}
                    label={category.label}
                    drill={colDrill}
                    payload={payload}
                    orgDirectory={orgDirectory}
                    onDrill={
                      colDrill && onDrillGroup
                        ? (value) => onDrillGroup(colDrill, value)
                        : undefined
                    }
                  />
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((r) => (
            <tr key={r.category.key} className="group/row">
              <th
                scope="row"
                className="sticky left-0 z-1 bg-surface-primary py-2 pr-3 text-left font-normal text-primary group-hover/row:bg-surface-secondary group-focus-within/row:bg-surface-secondary"
              >
                <div className="w-max max-w-[min(32cqi,12em)] [overflow-wrap:anywhere] [&>button]:max-w-full">
                  <DrillLabel
                    cell={r.category}
                    label={r.category.label}
                    drill={rowDrill}
                    payload={payload}
                    orgDirectory={orgDirectory}
                    onDrill={
                      rowDrill && onDrillGroup
                        ? (value) => onDrillGroup(rowDrill, value)
                        : undefined
                    }
                  />
                </div>
              </th>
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
                return (
                  <td
                    onMouseEnter={() => setHover(col)}
                    onFocus={() => setHover(col)}
                    style={
                      heat
                        ? ({ "--heat": heat, backgroundColor: "var(--heat)" } as CSSProperties)
                        : undefined
                    }
                    key={col}
                    className={`whitespace-nowrap rounded-sm px-2 py-2 pointer-coarse:h-12 text-right text-primary hover:ring-1 hover:ring-trans-25 hover:ring-inset ${heat ? "" : "bg-trans-2"}`}
                  >
                    <ValueCell
                      cell={entry.cell}
                      column={matrix.activeMeasure}
                      decimals={decimals}
                      onDrill={
                        onDrill && matrix.activeMeasure.drilldown && sourceRow && v != null
                          ? () =>
                              onDrill({ measure: matrix.activeMeasure.key, row: entry.rowIndex })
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
    </section>
  );
}
