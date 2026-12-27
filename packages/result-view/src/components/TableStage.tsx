import {
  cellText,
  type CrystalBoxPayload,
  formatTableCell,
  measureSelectionIssue,
  measureTitle,
  type OutputColumn,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { ArrowDown, ArrowDownUp, ArrowUp, BarChart3, Check } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CardHost, CrystalDrillCell } from "../card_host.ts";

import { scrollPane } from "../scene.ts";
import { ColumnPosition } from "./ColumnPosition.tsx";
import { canDrillNullCell, drillUnit, type DrillValue, type OrgDrill } from "../view_edit.ts";
import { quietButton } from "./control_kit.tsx";
import { DrillLabel } from "./DrillLabel.tsx";
import { type MeasureEntry, MeasureName } from "./MeasureDefinition.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import { cellValue, MAX_RENDERED_ROWS, type TableView } from "./table_view.ts";
import { ValueCell } from "./ValueCell.tsx";
import type { ChartRecordPoint } from "./ViewModels.ts";

/** The first column stays in sight while the others scroll under it. */
const FIRST = "first:sticky first:left-0 first:pl-0 first:z-1";

const PREVIEW_ROWS = 5;

const isNumeric = (c: OutputColumn) => c.role === "measure";

/** Keep a short qualifier together when the dimension name wraps. */
function DimensionTitle({ title }: { title: string }) {
  const start = title.indexOf("（");
  if (start < 1) return title;
  return (
    <>
      <span className="inline-block max-w-full">{title.slice(0, start)}</span>
      {/^（[^（）]{1,4}）$/.test(title.slice(start)) ? (
        <span className="inline-block max-w-full">
          <span className="@max-xs:sr-only">（</span>
          {title.slice(start + 1, -1)}
          <span className="@max-xs:sr-only">）</span>
        </span>
      ) : (
        <span className="inline-block max-w-full">{title.slice(start)}</span>
      )}
    </>
  );
}

/** On a narrow card a calendar month can break after its year, never inside a number. */
function PeriodHeading({ label, year }: { label: string; year?: string }) {
  const parts = /^(\d{4}年)(\d{1,2}月)$/.exec(label);
  if (parts && parts[1] === year)
    return (
      <>
        <span className="@max-md:sr-only">{year}</span>
        {parts[2]}
      </>
    );
  return parts ? (
    <span className="whitespace-nowrap">
      {parts[1]}
      <span className="@max-md:block">{parts[2]}</span>
    </span>
  ) : (
    label
  );
}

export function TableStage({
  payload,
  fill,
  tile = false,
  preview = false,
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
  preview?: boolean;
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
  const [expandedRun, setExpandedRun] = useState<string>();
  const canPreview = preview && rows.length > PREVIEW_ROWS && !view.search?.value && !highlighted;
  const truncated = canPreview && expandedRun !== payload.run_id;
  const limit = truncated ? PREVIEW_ROWS : MAX_RENDERED_ROWS;
  const columns = tile ? view.columns.filter(({ code }) => !code) : view.columns;
  const cellClass = `whitespace-nowrap ${tile ? "px-2.5 @max-md:px-1" : "px-3"} last:pr-1 ${FIRST}`;
  const labelWidth = tile
    ? "max-w-[min(36cqi,18rem)] @max-md:max-w-[40cqi] @max-[19rem]:max-w-[31cqi]"
    : "max-w-[min(36cqi,18rem)]";
  const heading = tile ? "max-w-[clamp(7em,18cqi,13em)] @max-[18rem]:max-w-[5em]" : "max-w-[14em]";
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
  const decimals = useMemo(
    () =>
      new Map(
        view.columns
          .filter(({ column }) => isNumeric(column))
          .map(({ column }) => [
            column.key,
            sharedDecimals(
              [...view.projection.rows, view.projection.overall_row].map(
                (row) => row?.[column.key]?.value,
              ),
              column,
            ),
          ]),
      ),
    [view.columns, view.projection],
  );
  const lead = columns.find(({ column }) => column.role === "dimension")?.column;
  const overallRow = view.overall;
  const fields = view.projection.fields;
  const compared = fields.size > 0;
  // Two months in the same year share that year in the narrow group heading.
  const months = [...fields.values()].filter(
    (f) => f.value === "reference" || f.value === "current",
  );
  const year =
    tile && months.length === 2 ? /^(\d{4}年)\d{1,2}月$/.exec(months[0]!.label)?.[1] : undefined;
  const sharedYear =
    year && months[1]?.label.startsWith(year) && /^\d{4}年\d{1,2}月$/.test(months[1].label)
      ? year
      : undefined;
  const original = (key: string) => !fields.has(key) || fields.get(key)?.value === "current";
  function measureCell(
    row: CrystalBoxPayload["rows"][number],
    column: OutputColumn,
    position: number | "overall",
    locate?: () => void,
  ) {
    const total = position === "overall";
    const cell = row[column.key];
    const field = fields.get(column.key);
    if (!cell?.suppressed && (field?.value === "delta" || field?.value === "pct_change")) {
      const { text, sign } = formatTableCell(cell, column, field);
      return (
        <span
          data-delta={field.value === "delta" || undefined}
          data-change={field.value === "pct_change" || undefined}
          className={sign === undefined ? "text-2xs text-tertiary" : SIGN_TONE[sign]}
        >
          {text}
        </span>
      );
    }
    const valueNode = (
      <ValueCell
        cell={cell}
        column={column}
        decimals={decimals.get(column.key)}
        onDrill={
          onDrill &&
          original(column.key) &&
          column.drilldown &&
          (total
            ? Boolean(column.drilldown.overall && payload.overall_row)
            : position < payload.rows.length)
            ? () => onDrill({ row: position, measure: column.key })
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
      <section
        data-stage="table"
        aria-label="结果表格"
        className={`@container pa-focus ${scrollPane(fill)}`}
      >
        <div className="w-max min-w-full">
          <table className="w-full border-separate border-spacing-0 text-xs leading-5 tabular-nums">
            <thead className="sticky top-0 z-20 bg-surface-primary">
              {compared && (
                <tr>
                  {columns.map(({ column }) => {
                    const field = fields.get(column.key);
                    if (field && field.value !== "reference") return null;
                    const span = field
                      ? [...fields.values()].filter((f) => f.measure.key === field.measure.key)
                          .length
                      : 1;
                    return (
                      <th
                        scope="colgroup"
                        key={column.key}
                        colSpan={span}
                        className="border-b border-trans-10 bg-surface-primary px-2 py-1.5 text-center font-book first:sticky first:left-0 first:z-10"
                      >
                        {field && (
                          <>
                            {sharedYear && (
                              <span className="hidden @max-md:inline">{sharedYear} · </span>
                            )}
                            <MeasureName payload={payload} column={field.measure} host={host} />
                          </>
                        )}
                      </th>
                    );
                  })}
                </tr>
              )}
              <tr>
                {columns.map(({ column: c }) => {
                  const direction = sort?.key === c.key ? sort.direction : undefined;
                  const field = fields.get(c.key);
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
                  const selectReason =
                    canSelect && !isSelected
                      ? measureSelectionIssue(singleMeasureOnly, selectedColMeta, c)
                      : undefined;
                  const incompatible = selectReason !== undefined;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      title={
                        field
                          ? view.projection.columns.find((column) => column.key === c.key)?.title
                          : undefined
                      }
                      aria-sort={
                        direction === "asc"
                          ? "ascending"
                          : direction === "desc"
                            ? "descending"
                            : undefined
                      }
                      className={`group/head border-trans-10 border-b bg-surface-primary py-2 pointer-coarse:h-12 font-normal ${direction && chosen ? "text-primary" : "text-secondary"} align-bottom ${cellClass} ${isNumeric(c) ? "text-right" : "text-left"}`}
                    >
                      {isNumeric(c) ? (
                        <>
                          <span className="flex items-center justify-end gap-1">
                            {/* The arrow stands in the space between columns, so that it takes none from the figures. */}
                            <button
                              type="button"
                              aria-label={`按「${field ? `${measureTitle(field.measure)} ${field.label}` : measureTitle(c)}」排序`}
                              onClick={() => toggle(c.key)}
                              className="relative -ml-4 shrink-0 cursor-pointer rounded-xs before:absolute before:-inset-y-2 before:-inset-x-1 pa-focus in-[th:first-child]:ml-0"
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
                            {field ? (
                              <button
                                type="button"
                                className="max-w-[10em] cursor-pointer whitespace-normal text-right rounded-xs hover:text-primary pa-focus"
                                onClick={() => toggle(c.key)}
                              >
                                {tile ? (
                                  <PeriodHeading label={field.label} year={sharedYear} />
                                ) : (
                                  field.label
                                )}
                              </button>
                            ) : (
                              <MeasureName
                                payload={payload}
                                column={c}
                                host={host}
                                className={`${heading} whitespace-normal text-balance text-right! leading-4 [overflow-wrap:anywhere]`}
                              />
                            )}
                          </span>
                          {compared && !field && <span className="block text-2xs">未配对</span>}
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => toggle(c.key)}
                          className="flex cursor-pointer items-center gap-1 rounded-xs text-left hover:text-primary pa-focus"
                        >
                          <span
                            className={`${heading} whitespace-normal text-left leading-4 [overflow-wrap:anywhere]`}
                          >
                            <DimensionTitle title={c.title} />
                          </span>
                          {arrow}
                        </button>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map(({ row, position }) => (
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
                        original(c.key) &&
                        isNumeric(c) &&
                        !row[c.key]?.suppressed &&
                        typeof raw === "number",
                    );
                    const canLocate = Boolean(
                      onLocateCell &&
                        original(c.key) &&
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
                        className={`group/cell border-trans-10 border-b py-2 pointer-coarse:h-12 ${cellClass} ${
                          isHighlighted
                            ? "bg-surface-primary bg-linear-to-r from-trans-blue to-trans-blue ring-1 ring-interactive-base/40 ring-inset"
                            : "bg-surface-primary group-hover/row:bg-surface-secondary group-focus-within/row:bg-surface-secondary"
                        } ${isNumeric(c) ? "text-right" : "text-left"} ${code ? "text-2xs text-secondary" : "text-gray-stronger first:text-primary"}`}
                      >
                        {canDrill ? (
                          <div
                            className={`w-max ${labelWidth} whitespace-normal text-pretty [overflow-wrap:anywhere] [&>button]:max-w-full`}
                          >
                            <DrillLabel
                              cell={cellObj}
                              label={text}
                              drill={colDrill}
                              payload={payload}
                              orgDirectory={host.orgDirectory}
                              onDrill={(value) => onDrillGroup(colDrill, value)}
                            />
                          </div>
                        ) : c.role === "measure" || row[c.key]?.suppressed ? (
                          measureCell(
                            row,
                            c,
                            position,
                            canLocate
                              ? () => onLocateCell?.({ row: position, column: c.key })
                              : undefined,
                          )
                        ) : (
                          <span
                            className={`block ${labelWidth} whitespace-normal text-pretty [overflow-wrap:anywhere] ${raw === null ? "text-tertiary" : ""}`}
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
              {!truncated && rows.length > MAX_RENDERED_ROWS && (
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
              <tfoot className="sticky bottom-0 z-10 shadow-[0_-3px_6px_var(--trans-5)]">
                <tr>
                  {columns.map(({ column: c }) => (
                    <td
                      key={c.key}
                      className={`border-trans-15 border-t py-2 font-medium text-primary ${cellClass} bg-surface-secondary ${isNumeric(c) ? "text-right" : "text-left"}`}
                    >
                      {c === lead ? (
                        <>
                          整体
                          {/* The overall row of the first N covers more than the rows above it. */}
                          {!compared && payload.view_spec.limit === undefined && (
                            <span className="ml-1.5 font-normal text-secondary">
                              {payload.rows.length} 行
                            </span>
                          )}
                        </>
                      ) : isNumeric(c) ? (
                        measureCell(overallRow, c, "overall")
                      ) : null}
                    </td>
                  ))}
                </tr>
              </tfoot>
            )}
          </table>
          {!overallRow && (
            <div
              aria-hidden="true"
              className="pointer-events-none sticky bottom-0 -mt-2 h-2 bg-linear-to-t from-surface-primary to-transparent pa-more-below"
            />
          )}
        </div>
        <ColumnPosition key={`${columns[0]?.column.key}:${compared}:${Boolean(overallRow)}`} />
      </section>
      {canPreview && (
        <button
          type="button"
          className={`${quietButton} mt-1 shrink-0 self-start text-xs tabular-nums`}
          aria-expanded={!truncated}
          onClick={() => setExpandedRun(truncated ? payload.run_id : undefined)}
        >
          {truncated
            ? `已显示前 ${PREVIEW_ROWS} 行，共 ${rows.length} 行 · 展开${rows.length > MAX_RENDERED_ROWS ? `前 ${MAX_RENDERED_ROWS} 行` : "全部"}`
            : `收起至前 ${PREVIEW_ROWS} 行`}
        </button>
      )}
    </>
  );
}
