import {
  cellText,
  type CrystalBoxPayload,
  formatMeasureDelta,
  formatMeasureValue,
  MAX_MULTI_MEASURES,
  measureAxisCompatible,
  measureTitle,
  type OutputColumn,
  periodText,
  type QueryComparisonDelta,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { ArrowDown, ArrowDownUp, ArrowUp, BarChart3, Check } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { CardHost, CrystalDrillCell } from "../card_host.ts";
import { comparisonLookup, comparisonNames, distinctReference } from "../compiler/comparison.ts";
import { scrollPane } from "../scene.ts";
import { canDrillNullCell, drillUnit, type DrillValue, type OrgDrill } from "../view_edit.ts";
import { quietButton } from "./control_kit.tsx";
import { DrillLabel } from "./DrillLabel.tsx";
import { type MeasureEntry, MeasureName } from "./MeasureDefinition.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import { cellValue, MAX_RENDERED_ROWS, type TableView } from "./table_view.ts";
import { drillCell, ValueCell } from "./ValueCell.tsx";
import type { ChartRecordPoint } from "./ViewModels.ts";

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
  drills,
  orgDrill,
  onDrillGroup,
  selectableColumns,
  selectedColumns = [],
  singleMeasureOnly = false,
  onToggleColumn,
  highlighted = null,
  onHighlight,
  onLocateCell,
}: Omit<MeasureEntry, "column" | "host"> & {
  host: MeasureEntry["host"] & Pick<CardHost, "orgDirectory">;
  fill: boolean;
  /** A tile leaves out columns that are only the code of another, so that the figures fit. */
  tile?: boolean;
  view: TableView;
  onDrill?: (cell: CrystalDrillCell) => void;
  drills?: readonly OrgDrill[];
  orgDrill?: OrgDrill;
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
  /** Plottable numeric measure column keys that can be selected from headers to chart directly. */
  selectableColumns?: ReadonlySet<string>;
  selectedColumns?: readonly string[];
  singleMeasureOnly?: boolean;
  onToggleColumn?: (key: string) => void;
  /** Optional source cell to softly highlight and scroll into view. */
  highlighted?: ChartRecordPoint | null;
  onHighlight?: (point: ChartRecordPoint | null) => void;
  /** Keyboard-accessible action to jump straight from a table cell to its mark on the chart. */
  onLocateCell?: (point: ChartRecordPoint) => void;
}) {
  const activeDrills = drills ?? (orgDrill ? [orgDrill] : []);
  const drillOf = (column: string) => activeDrills.find((d) => d.column === column);
  const { rows, sort, chosen, toggle } = view;
  const columns = tile ? view.columns.filter(({ code }) => !code) : view.columns;
  const highlightedCellRef = useRef<HTMLTableCellElement | null>(null);
  const highlightedRow = highlighted?.row;
  const highlightedCol = highlighted?.column;
  const highlightPosition =
    highlightedRow !== undefined && highlightedRow >= 0 && highlightedRow < payload.rows.length
      ? rows.findIndex((entry) => entry.position === highlightedRow)
      : -1;
  const highlightVisible = highlightPosition >= 0 && highlightPosition < MAX_RENDERED_ROWS;
  const hiddenBySearch =
    highlighted !== null &&
    highlightedRow !== undefined &&
    highlightedRow >= 0 &&
    highlightedRow < payload.rows.length &&
    highlightPosition === -1 &&
    Boolean(view.search?.value.trim());
  const hiddenByCap = highlighted !== null && highlightPosition >= MAX_RENDERED_ROWS;
  const hiddenNotice = hiddenBySearch
    ? "所定位的记录已被当前筛选隐藏"
    : hiddenByCap
      ? `所定位的记录位于第 ${highlightPosition + 1} 行（当前仅展示前 ${MAX_RENDERED_ROWS} 行），可搜索筛选定位`
      : undefined;
  useEffect(() => {
    if (!highlightVisible || highlightedRow === undefined || highlightedCol === undefined) return;
    highlightedCellRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [highlightVisible, highlightedRow, highlightedCol]);

  const selectedColMeta = useMemo(
    () =>
      selectedColumns.flatMap((key) => {
        const col = payload.columns.find((c) => c.key === key);
        return col ? [col] : [];
      }),
    [payload.columns, selectedColumns],
  );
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
    locate?: () => void,
  ) {
    const cell = row[column.key];
    const valueNode = (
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
    );
    return (
      <>
        {locate ? (
          <span className="inline-flex items-center justify-end gap-1">
            <button
              type="button"
              aria-label={`在图中定位「${measureTitle(column)}」`}
              onClick={(event) => {
                event.stopPropagation();
                locate();
              }}
              className="inline-grid size-4 shrink-0 cursor-pointer place-items-center rounded-xs text-tertiary opacity-0 transition-opacity hover:bg-trans-5 hover:text-primary group-hover/row:opacity-100 group-focus-within/cell:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 pa-focus"
            >
              <BarChart3 aria-hidden="true" className="size-3" />
            </button>
            {valueNode}
          </span>
        ) : (
          valueNode
        )}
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
    <>
      {hiddenNotice && (
        <div
          data-slot="highlight-notice"
          className="mb-1.5 flex shrink-0 items-center justify-between gap-2 rounded-md bg-trans-2 px-2.5 py-1.5 text-2xs text-secondary"
        >
          <span>{hiddenNotice}</span>
          {hiddenBySearch && view.search && (
            <button type="button" onClick={() => view.search?.onChange("")} className={quietButton}>
              清除筛选
            </button>
          )}
        </div>
      )}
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
                  const canSelect = Boolean(onToggleColumn && selectableColumns?.has(c.key));
                  const isSelected = canSelect && selectedColumns.includes(c.key);
                  const incompatible =
                    canSelect &&
                    !isSelected &&
                    ((singleMeasureOnly && selectedColumns.length >= 1) ||
                      !measureAxisCompatible(selectedColMeta, c));
                  const selectReason = !incompatible
                    ? undefined
                    : singleMeasureOnly
                      ? "当前图表结构一次仅支持绘制 1 项指标"
                      : selectedColumns.length >= MAX_MULTI_MEASURES
                        ? `最多同时选择 ${MAX_MULTI_MEASURES} 列绘图`
                        : "一张图最多两种量纲，该列量纲与已选列不兼容";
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
                            {canSelect && (
                              <button
                                type="button"
                                aria-label={`选择「${measureTitle(c)}」绘图`}
                                aria-pressed={isSelected}
                                disabled={incompatible}
                                title={
                                  selectReason ??
                                  (isSelected
                                    ? `取消选择「${measureTitle(c)}」`
                                    : `选择「${measureTitle(c)}」绘图`)
                                }
                                onClick={() => onToggleColumn?.(c.key)}
                                className={`grid size-3.5 shrink-0 cursor-pointer place-items-center rounded-xs border transition-opacity pa-focus disabled:cursor-not-allowed ${
                                  isSelected
                                    ? "border-interactive-base bg-interactive-base text-on-interactive opacity-100"
                                    : incompatible
                                      ? "border-trans-15 opacity-0 group-hover/head:opacity-40 group-focus-within/head:opacity-40 pointer-coarse:opacity-40"
                                      : "border-trans-20 text-transparent opacity-0 hover:border-interactive-base group-hover/head:opacity-100 group-focus-within/head:opacity-100 pointer-coarse:opacity-100"
                                }`}
                              >
                                {isSelected && <Check aria-hidden="true" className="size-2.5" />}
                              </button>
                            )}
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
                    const cellObj = { raw, suppressed: row[c.key]?.suppressed };
                    const colDrill = drillOf(c.key);
                    const canDrill =
                      colDrill !== undefined &&
                      onDrillGroup !== undefined &&
                      (drillUnit(cellObj) !== undefined || canDrillNullCell(cellObj, colDrill));
                    const isHighlighted =
                      highlighted !== null &&
                      highlighted.row === position &&
                      highlighted.column === c.key;
                    const canHighlight = Boolean(
                      onHighlight &&
                        isNumeric(c) &&
                        !row[c.key]?.suppressed &&
                        typeof raw === "number",
                    );
                    const canLocate = Boolean(
                      onLocateCell &&
                        isNumeric(c) &&
                        !row[c.key]?.suppressed &&
                        typeof raw === "number",
                    );
                    return (
                      // biome-ignore lint/a11y/useKeyWithClickEvents: 单元格点击是鼠标快捷高亮；键盘用户可通过单元格内独立的「在图中定位」按钮直达图内定位
                      <td
                        key={c.key}
                        ref={isHighlighted ? highlightedCellRef : undefined}
                        data-code-column={code || undefined}
                        data-highlighted={isHighlighted ? "true" : undefined}
                        onClick={
                          canHighlight
                            ? (event) => {
                                if (
                                  event.target instanceof Element &&
                                  event.target.closest("button")
                                ) {
                                  return;
                                }
                                onHighlight?.(
                                  isHighlighted ? null : { row: position, column: c.key },
                                );
                              }
                            : undefined
                        }
                        className={`group/cell border-trans-5 border-b py-2 ${CELL} ${
                          isHighlighted
                            ? "bg-trans-blue ring-1 ring-interactive-base/40 ring-inset"
                            : "bg-surface-primary group-hover/row:bg-surface-secondary"
                        } ${isNumeric(c) ? "text-right" : "text-left"} ${code ? "text-2xs text-secondary" : "text-primary"}`}
                      >
                        {canDrill ? (
                          <DrillLabel
                            cell={cellObj}
                            label={text}
                            drill={colDrill}
                            payload={payload}
                            orgDirectory={host.orgDirectory}
                            onDrill={(value) => onDrillGroup(colDrill, value)}
                          />
                        ) : isNumeric(c) || row[c.key]?.suppressed ? (
                          measureCell(
                            row,
                            c,
                            false,
                            canLocate
                              ? () => onLocateCell?.({ row: position, column: c.key })
                              : undefined,
                          )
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
                      仅展示前 {MAX_RENDERED_ROWS} 行（共 {rows.length} 行），可搜索筛选或导出完整
                      CSV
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
    </>
  );
}
