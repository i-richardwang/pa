import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { ChevronRight } from "lucide-react";
import { useMemo, useState } from "react";
import type { CrystalDrillCell } from "../card_host.ts";
import {
  type CompiledCrystalMatrix,
  HIDDEN_LABEL,
  UNGROUPED_LABEL,
} from "../compiler/crystal_chart.ts";
import { scrollPane } from "../scene.ts";
import type { OrgDrill } from "../view_edit.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";

export function MatrixStage({
  payload,
  matrix,
  fill,
  onDrill,
  orgDrill,
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  matrix: CompiledCrystalMatrix;
  fill: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
  orgDrill?: OrgDrill;
  onDrillGroup?: (value: string) => void;
}) {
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
  const canDrillRow = Boolean(onDrillGroup && orgDrill?.column === matrix.rowDim.key);
  return (
    <div data-stage="matrix" className={`rounded-lg border border-trans-10 ${scrollPane(fill)}`}>
      <table
        onMouseLeave={() => setHover(null)}
        className="w-full border-collapse text-xs tabular-nums"
      >
        <thead className="sticky top-0 z-10 bg-surface-secondary">
          <tr>
            <th className="sticky left-0 z-20 bg-surface-secondary px-3 py-2 text-left font-book text-secondary">
              {matrix.rowDim.title} \ {matrix.colDim.title}
            </th>
            {matrix.colLabels.map((label) => (
              <th
                key={label}
                className={`whitespace-nowrap px-3 py-2 text-right font-book text-secondary ${hover === label ? "bg-trans-10" : ""}`}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((r) => (
            <tr
              key={r.label}
              className="group/row border-trans-10 border-t hover:bg-surface-secondary"
            >
              <td className="sticky left-0 bg-surface-primary group-hover/row:bg-surface-secondary px-3 py-1.5 text-left font-book text-primary">
                {canDrillRow &&
                orgDrill &&
                r.label !== UNGROUPED_LABEL &&
                r.label !== HIDDEN_LABEL ? (
                  <button
                    type="button"
                    title={`下钻查看「${r.label}」下级${orgDrill.next.title}`}
                    onClick={() => onDrillGroup?.(r.label)}
                    className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
                  >
                    <span>{r.label}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                    />
                  </button>
                ) : (
                  r.label
                )}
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
                const col = matrix.colLabels[colIdx]!;
                return (
                  <td
                    onMouseEnter={() => setHover(col)}
                    onFocus={() => setHover(col)}
                    style={
                      {
                        "--heat": heat,
                        backgroundColor: "var(--heat)",
                        boxShadow: hover === col ? "inset 0 0 0 100vmax var(--trans-5)" : undefined,
                      } as React.CSSProperties
                    }
                    key={matrix.colLabels[colIdx]}
                    className="whitespace-nowrap px-3 py-1.5 text-right text-primary"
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
