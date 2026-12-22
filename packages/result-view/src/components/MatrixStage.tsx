import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { useMemo, useState } from "react";
import type { CardHighlightCell, CrystalDrillCell } from "../card_host.ts";
import type { CompiledCrystalMatrix } from "../compiler/crystal_chart.ts";
import { scrollPane } from "../scene.ts";
import type { OrgDrill } from "../view_edit.ts";
import { DrillLabel } from "./DrillLabel.tsx";
import { REVEALED, useRevealedCell } from "./revealed_cell.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";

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
  const { extent, signed } = useMemo(() => {
    let extent = 0,
      signed = false;
    for (const row of matrix.rows)
      for (const { cell } of row.cells) {
        if (!cell?.suppressed && typeof cell?.value === "number") {
          extent = Math.max(extent, Math.abs(cell.value));
          signed ||= cell.value < 0;
        }
      }
    return { extent, signed };
  }, [matrix]);
  const drillOf = (column: string) => (orgDrill?.column === column ? orgDrill : undefined);
  return (
    <div data-stage="matrix" className={`rounded-lg border border-trans-10 ${scrollPane(fill)}`}>
      <table
        onMouseLeave={() => setHover(null)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setHover(null);
        }}
        className="w-full border-collapse text-xs tabular-nums"
      >
        <thead className="sticky top-0 z-10 bg-surface-secondary">
          <tr>
            <th className="sticky left-0 z-20 bg-surface-secondary px-3 py-2 text-left font-book text-secondary">
              {matrix.rowDim.title} \ {matrix.colDim.title}
            </th>
            {matrix.columns.map((category) => (
              <th
                key={category.key}
                className={`whitespace-nowrap px-3 py-2 text-right font-book text-secondary ${hover === category.key ? "bg-trans-10" : ""}`}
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
            <tr
              key={r.category.key}
              className="group/row border-trans-10 border-t hover:bg-surface-secondary"
            >
              <td className="sticky left-0 bg-surface-primary group-hover/row:bg-surface-secondary px-3 py-1.5 text-left font-book text-primary">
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
                const hue = signed
                  ? Number(v) < 0
                    ? "chart-negative"
                    : "chart-positive"
                  : "interactive-strong";
                const heat =
                  typeof v === "number" && v !== 0
                    ? `color-mix(in oklab,var(--${hue}) ${5 + 26 * Math.sqrt(Math.abs(v) / extent)}%, transparent)`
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
                      {
                        "--heat": heat,
                        backgroundColor: "var(--heat)",
                        // A ring is a shadow too, so a lit cell goes without the tint of its column.
                        boxShadow:
                          hover === col && !lit ? "inset 0 0 0 100vmax var(--trans-5)" : undefined,
                      } as React.CSSProperties
                    }
                    key={col}
                    className={`whitespace-nowrap px-3 py-1.5 text-right text-primary ${lit ? `${REVEALED} ring-2 ring-interactive-base/70 ring-inset` : ""}`}
                  >
                    <ValueCell
                      cell={entry.cell}
                      column={matrix.activeMeasure}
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
