import {
  cellText,
  type CrystalBoxPayload,
  formatMeasureDelta,
  formatMeasureValue,
  measureTitle,
  type OutputColumn,
  periodText,
  type QueryComparisonDelta,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import { useMemo } from "react";
import type { CrystalDrillCell } from "../card_host.ts";
import { comparisonLookup, comparisonNames, distinctReference } from "../compiler/comparison.ts";
import { scrollPane } from "../scene.ts";
import { drillUnit, type OrgDrill } from "../view_edit.ts";
import { DrillLabel } from "./DrillLabel.tsx";
import { type MeasureEntry, MeasureName } from "./MeasureDefinition.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import { cellValue, MAX_RENDERED_ROWS, type TableView } from "./table_view.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";

/** The first column stays in sight while the others scroll under it. */
const FIRST = "first:sticky first:left-0 first:pl-0";
const CELL = `whitespace-nowrap px-3 last:pr-1 ${FIRST}`;
const isNumeric = (c: OutputColumn) => c.role === "measure";

function TableDelta({
  entry,
  reference,
  column,
}: {
  entry?: QueryComparisonDelta;
  reference: string;
  column: OutputColumn;
}) {
  if (!entry) return <span className="block text-2xs text-secondary">未对比</span>;
  const { diff, sign } = formatMeasureDelta(entry);
  const label = periodText(entry.reference_clock_label ?? reference);
  const value = formatMeasureValue(entry.reference_value, column);
  const detail = `${label} 为 ${value}，差值 ${diff}`;
  return (
    <span className={`block text-2xs font-normal ${SIGN_TONE[sign]}`} title={detail}>
      <span className="sr-only">
        {label} 为 {value}，差值{" "}
      </span>
      {diff}
    </span>
  );
}

export function TableStage({
  payload,
  fill,
  tile = false,
  view,
  host,
  onDrill,
  orgDrill,
  onDrillGroup,
}: Omit<MeasureEntry, "column"> & {
  fill: boolean;
  /** A tile leaves out columns that are only the code of another, so that the figures fit. */
  tile?: boolean;
  view: TableView;
  onDrill?: (cell: CrystalDrillCell) => void;
  orgDrill?: OrgDrill;
  onDrillGroup?: (value: string) => void;
}) {
  const { rows, sort, chosen, toggle } = view;
  const columns = tile ? view.columns.filter(({ code }) => !code) : view.columns;
  const dims = payload.columns.filter((c) => c.role === "dimension");
  const decimals = new Map(
    columns
      .filter(({ column }) => isNumeric(column))
      .map(({ column }) => [
        column.key,
        sharedDecimals(
          [...payload.rows, payload.overall_row].map((row) => row?.[column.key]?.value),
          column,
        ),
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
  const comparison = payload.comparison?.comparable ? payload.comparison : undefined;
  const paired = new Set(comparison?.measure_pairs.map(({ current }) => current.key));
  const sides = comparison && comparisonNames(comparison);
  const lookup = useMemo(() => comparison && comparisonLookup(payload), [comparison, payload]);
  const overall = new Map(comparison?.overall_delta?.map((entry) => [entry.measure_key, entry]));
  function measureCell(
    row: CrystalBoxPayload["rows"][number],
    column: OutputColumn,
    total = false,
  ) {
    const cell = row[column.key];
    return (
      <>
        <ValueCell
          cell={cell}
          column={column}
          decimals={decimals.get(column.key)}
          onDrill={
            onDrill && !total && isNumeric(column)
              ? () => onDrill(drillCell(row, payload))
              : undefined
          }
        />
        {sides && paired.has(column.key) && typeof cellValue(cell) === "number" && (
          <TableDelta
            entry={total ? overall.get(column.key) : lookup?.(row, column.key)}
            column={column}
            reference={sides.reference}
          />
        )}
      </>
    );
  }
  return (
    <div data-stage="table" className={`pa-fade-x ${scrollPane(fill)}`}>
      <div className="w-max min-w-full">
        <table className="w-full border-separate border-spacing-0 text-xs tabular-nums">
          {sides && (
            <caption className="pb-1 text-left text-secondary">
              <span className="sticky left-0">
                {periodText(sides.current)} · 数值下方显示与{periodText(sides.reference)}的差值
              </span>
            </caption>
          )}
          <thead className="sticky top-0 z-20 bg-surface-primary">
            <tr>
              {columns.map(({ column: c }) => {
                const direction = sort?.key === c.key ? sort.direction : undefined;
                const reference = distinctReference(comparison, c.key);
                const Arrow = direction === "asc" ? ArrowUp : direction ? ArrowDown : ArrowDownUp;
                const arrow = (
                  <Arrow
                    aria-hidden="true"
                    data-sort={direction && (chosen ? "chosen" : "default")}
                    className={`size-3 ${direction && chosen ? "text-primary" : "text-tertiary opacity-0 group-hover/head:opacity-100 group-focus-within/head:opacity-100 pointer-coarse:opacity-100"}`}
                  />
                );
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
                    className={`group/head border-trans-10 border-b bg-surface-primary py-2 font-normal text-secondary first:z-10 ${CELL} ${isNumeric(c) ? "text-right" : "text-left"}`}
                  >
                    {isNumeric(c) ? (
                      <>
                        <span className="flex items-center justify-end gap-1">
                          {/* The arrow stands in the space between columns, so that it takes none from the figures. */}
                          <button
                            type="button"
                            aria-label={`按「${measureTitle(c)}」排序`}
                            onClick={() => toggle(c.key)}
                            className="relative -ml-4 cursor-pointer rounded-xs before:absolute before:-inset-y-2 before:-inset-x-1 pa-focus in-[th:first-child]:ml-0"
                          >
                            {arrow}
                          </button>
                          <MeasureName payload={payload} column={c} host={host} />
                        </span>
                        {reference && <span className="block text-2xs">对照 · {reference}</span>}
                        {comparison && !paired.has(c.key) && (
                          <span className="block text-2xs">未配对</span>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => toggle(c.key)}
                        className="flex cursor-pointer items-center gap-1 rounded-xs hover:text-primary pa-focus"
                      >
                        {c.title}
                        {arrow}
                      </button>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, MAX_RENDERED_ROWS).map(({ row, position }) => (
              <tr key={position} className="group/row">
                {columns.map(({ column: c, code }) => {
                  const raw = cellValue(row[c.key]);
                  const text = cellText(row[c.key], c);
                  return (
                    <td
                      key={c.key}
                      data-code-column={code || undefined}
                      className={`border-trans-5 border-b py-2 ${CELL} bg-surface-primary group-hover/row:bg-surface-secondary ${isNumeric(c) ? "text-right" : "text-left"} ${code ? "text-2xs text-secondary" : "text-primary"}`}
                    >
                      {orgDrill?.column === c.key && drillUnit({ raw }) ? (
                        <DrillLabel
                          cell={{ raw }}
                          label={String(raw)}
                          drill={orgDrill}
                          onDrill={onDrillGroup}
                        />
                      ) : isNumeric(c) || row[c.key]?.suppressed ? (
                        measureCell(row, c)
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
            {rows.length > MAX_RENDERED_ROWS && (
              <tr data-row-cap>
                <td colSpan={columns.length} className="py-2 text-secondary">
                  <span className="sticky left-0">
                    仅展示前 {MAX_RENDERED_ROWS} 行（共 {rows.length} 行），可搜索筛选或导出完整 CSV
                  </span>
                </td>
              </tr>
            )}
          </tbody>
          {overallRow && (
            <tfoot className="sticky bottom-0 z-10">
              <tr>
                {columns.map(({ column: c }) => (
                  <td
                    key={c.key}
                    className={`border-trans-15 border-t py-2 font-book text-primary ${CELL} bg-surface-primary ${isNumeric(c) ? "text-right" : "text-left"}`}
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
                      measureCell(overallRow, c, true)
                    ) : null}
                  </td>
                ))}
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
