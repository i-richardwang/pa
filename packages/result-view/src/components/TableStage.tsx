import type { CrystalBoxPayload, OutputColumn } from "@pa/kernel/protocol";
import { ArrowDown, ArrowUp } from "lucide-react";
import type { CardHighlightCell, CrystalDrillCell } from "../card_host.ts";
import { cellText, sharedDecimals } from "../compiler/format.ts";
import { scrollPane } from "../scene.ts";
import { drillUnit, type OrgDrill } from "../view_edit.ts";
import { DrillLabel } from "./DrillLabel.tsx";
import { REVEALED, useRevealedCell } from "./revealed_cell.ts";
import { cellValue, type TableView } from "./table_view.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";

const LIT = `${REVEALED} bg-blue-weaker font-medium ring-1 ring-interactive-base/60 ring-inset`;
/** The first column stays in sight while the others scroll under it. */
const FIRST = "first:sticky first:left-0 first:pl-0";
const CELL = `whitespace-nowrap px-3 last:pr-1 ${FIRST}`;
const isNumeric = (c: OutputColumn) => c.role === "measure";

export function TableStage({
  payload,
  fill,
  tile = false,
  view,
  onDrill,
  orgDrill,
  onDrillGroup,
  highlightedCell,
}: {
  payload: CrystalBoxPayload;
  fill: boolean;
  /** A tile leaves out columns that are only the code of another, so that the figures fit. */
  tile?: boolean;
  view: TableView;
  onDrill?: (cell: CrystalDrillCell) => void;
  orgDrill?: OrgDrill;
  onDrillGroup?: (value: string) => void;
  highlightedCell?: CardHighlightCell;
}) {
  const revealed = useRevealedCell<HTMLTableCellElement>(highlightedCell);
  const { rows, sort, chosen, toggle } = view;
  const columns = tile ? view.columns.filter(({ code }) => !code) : view.columns;
  const dims = payload.columns.filter((c) => c.role === "dimension");
  const decimals = new Map(
    columns
      .filter(({ column }) => isNumeric(column))
      .map(({ column: { key } }) => [
        key,
        sharedDecimals([...payload.rows, payload.overall_row].map((row) => row?.[key]?.value)),
      ]),
  );
  const lead = columns.find(({ column }) => column.role === "dimension")?.column;
  const singleClock =
    payload.columns.every((c) => c.role !== "clock") || payload.meta.clock_points.length <= 1;
  const overallRow =
    singleClock &&
    dims.length >= 1 &&
    payload.rows.length >= (payload.view_spec.limit !== undefined ? 1 : 2)
      ? payload.overall_row
      : undefined;
  return (
    <div data-stage="table" className={`pa-fade-x ${scrollPane(fill)}`}>
      <div className="w-max min-w-full">
        <table className="w-full border-separate border-spacing-0 text-xs tabular-nums">
          <thead className="sticky top-0 z-20 bg-surface-primary">
            <tr>
              {columns.map(({ column: c }) => {
                const direction = sort?.key === c.key ? sort.direction : undefined;
                const Arrow = direction === "asc" ? ArrowUp : ArrowDown;
                return (
                  <th
                    key={c.key}
                    aria-sort={
                      direction === "asc"
                        ? "ascending"
                        : direction === "desc"
                          ? "descending"
                          : undefined
                    }
                    className={`border-trans-10 border-b bg-surface-primary py-2 font-normal text-secondary ${CELL} ${isNumeric(c) ? "text-right" : "text-left"}`}
                  >
                    <button
                      type="button"
                      onClick={() => toggle(c.key)}
                      className={`group/sort inline-flex cursor-pointer items-center gap-1 rounded-xs hover:text-primary pa-focus ${isNumeric(c) ? "flex-row-reverse" : ""}`}
                    >
                      {c.title}
                      {direction && (
                        <Arrow
                          data-sort={chosen ? "chosen" : "default"}
                          className={`size-3 ${chosen ? "text-primary" : "text-tertiary opacity-0 group-hover/sort:opacity-100 group-focus-visible/sort:opacity-100"}`}
                        />
                      )}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ row, position }) => (
              <tr key={position} className="group/row">
                {columns.map(({ column: c, code }) => {
                  const raw = cellValue(row[c.key]);
                  const lit =
                    highlightedCell?.row_index === position && highlightedCell.col_key === c.key;
                  const text = cellText(row[c.key], c);
                  return (
                    <td
                      key={c.key}
                      ref={lit ? revealed : undefined}
                      data-highlighted-cell={lit || undefined}
                      data-code-column={code || undefined}
                      className={`border-trans-5 border-b py-2 ${CELL} ${lit ? LIT : "bg-surface-primary group-hover/row:bg-surface-secondary"} ${isNumeric(c) ? "text-right" : "text-left"} ${code ? "text-2xs text-secondary" : "text-primary"}`}
                    >
                      {orgDrill?.column === c.key && drillUnit({ raw }) ? (
                        <DrillLabel
                          cell={{ raw }}
                          label={String(raw)}
                          drill={orgDrill}
                          onDrill={onDrillGroup}
                        />
                      ) : isNumeric(c) || row[c.key]?.suppressed ? (
                        <ValueCell
                          cell={row[c.key]}
                          column={c}
                          decimals={decimals.get(c.key)}
                          onDrill={
                            onDrill && isNumeric(c)
                              ? () => onDrill(drillCell(row, payload))
                              : undefined
                          }
                        />
                      ) : (
                        <span
                          className={`block max-w-72 truncate ${raw === null ? "text-tertiary" : ""}`}
                          title={text}
                        >
                          {text}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          {overallRow && (
            <tfoot className="sticky bottom-0 z-10">
              <tr>
                {columns.map(({ column: c }) => {
                  const lit =
                    highlightedCell?.col_key === c.key && highlightedCell.row_index === undefined;
                  return (
                    <td
                      key={c.key}
                      ref={lit ? revealed : undefined}
                      data-highlighted-cell={lit || undefined}
                      className={`border-trans-15 border-t py-2 font-book text-primary ${CELL} ${lit ? LIT : "bg-surface-primary"} ${isNumeric(c) ? "text-right" : "text-left"}`}
                    >
                      {c === lead ? (
                        <>
                          整体
                          {/* The overall row of the first N covers more than the rows above it. */}
                          {payload.view_spec.limit === undefined && (
                            <span className="ml-1.5 font-normal text-secondary">
                              {payload.rows.length} 行
                            </span>
                          )}
                        </>
                      ) : isNumeric(c) ? (
                        <ValueCell
                          cell={overallRow[c.key]}
                          column={c}
                          decimals={decimals.get(c.key)}
                        />
                      ) : null}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
        {/* The overall row covers the lower part, so the fade reaches above it. */}
        <div
          aria-hidden="true"
          className={`pointer-events-none sticky bottom-0 bg-linear-to-t from-surface-primary to-transparent pa-more-below ${overallRow ? "-mt-20 h-20 from-45%" : "-mt-10 h-10"}`}
        />
      </div>
    </div>
  );
}
