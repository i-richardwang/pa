import {
  cellText,
  type CrystalBoxPayload,
  drillableCell,
  formatTableCell,
  measureTitle,
  type OutputColumn,
  sharedDecimals,
} from "@pa/kernel/protocol";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import { useMemo, useState } from "react";
import type { CardHost, CrystalDrillCell } from "../card_host.ts";
import { scrollPane } from "../scene.ts";
import { columnPosition } from "./column_position.ts";
import { canDrillNullCell, drillUnit, type DrillValue, type OrgDrill } from "../view_edit.ts";
import { quietButton } from "./control_kit.tsx";
import { DrillLabel } from "./DrillLabel.tsx";
import { type MeasureEntry, MeasureName } from "./MeasureDefinition.tsx";
import { SIGN_TONE } from "./sign_tone.ts";
import { cellValue, MAX_RENDERED_ROWS, type TableView } from "./table_view.ts";
import { ValueCell } from "./ValueCell.tsx";

/** The first column stays in sight while the others scroll under it. */
const FIRST = "first:sticky first:left-0 first:pl-0 first:z-1";

const PREVIEW_ROWS = 5;

const isNumeric = (c: OutputColumn) => c.role === "measure";

// Rebind the frozen cells on regrouping while keeping keyboard focus on the scroll pane.
function positionTable(grid: HTMLDivElement | null) {
  const pane = grid?.parentElement;
  if (!pane) return;
  pane.scrollLeft = pane.scrollTop = 0;
  return columnPosition(pane);
}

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
}: Omit<MeasureEntry, "column"> & {
  host: Pick<CardHost, "orgDirectory">;
  fill: boolean;
  /** A tile leaves out columns that are only the code of another, so that the figures fit. */
  tile?: boolean;
  preview?: boolean;
  view: TableView;
  onDrill?: (cell: CrystalDrillCell) => void;
  drills?: readonly OrgDrill[];
  orgDrill?: OrgDrill;
  onDrillGroup?: (drill: OrgDrill, value: DrillValue | null) => void;
}) {
  const activeDrills = drills ?? (orgDrill ? [orgDrill] : []);
  const drillOf = (column: string) => activeDrills.find((d) => d.column === column);
  const { rows, sort, chosen, toggle } = view;
  const [expandedRun, setExpandedRun] = useState<string>();
  const canPreview = preview && rows.length > PREVIEW_ROWS;
  const truncated = canPreview && expandedRun !== payload.run_id;
  const limit = truncated ? PREVIEW_ROWS : MAX_RENDERED_ROWS;
  const columns = tile ? view.columns.filter(({ code }) => !code) : view.columns;
  const cellClass = `whitespace-nowrap ${tile ? "px-2.5 @max-md:px-1" : "px-3 @max-sm:px-2"} last:pr-1 ${FIRST}`;
  const labelWidth = tile
    ? "max-w-[min(36cqi,18rem)] @max-md:max-w-[40cqi] @max-[19rem]:max-w-[31cqi]"
    : "max-w-[min(36cqi,18rem)] @max-sm:max-w-[30cqi]";
  const heading = tile
    ? "max-w-[clamp(7em,18cqi,13em)] @max-[18rem]:max-w-[5em]"
    : "max-w-[14em] @max-sm:max-w-[min(7em,32cqi)]";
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
  ) {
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
    return (
      <ValueCell
        cell={cell}
        column={column}
        decimals={decimals.get(column.key)}
        onDrill={
          onDrill && original(column.key) && drillableCell(payload, column.key, position)
            ? () => onDrill({ row: position, measure: column.key })
            : undefined
        }
      />
    );
  }
  return (
    <>
      <section
        data-stage="table"
        aria-label="结果表格"
        className={`@container pa-focus ${scrollPane(fill)}`}
      >
        <div
          ref={positionTable}
          key={`${columns[0]?.column.key}:${compared}:${Boolean(overallRow)}`}
          className="grid w-max min-w-full"
        >
          <table className="col-start-1 row-start-1 w-full border-separate border-spacing-0 text-xs leading-5 tabular-nums">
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
                            <MeasureName payload={payload} column={field.measure} />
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
                              aria-label={`按「${field ? `${measureTitle(field.measure)} ${field.label}` : measureTitle(c)}」排序当前结果`}
                              title="排序当前结果"
                              onClick={() => toggle(c.key)}
                              className={`relative -ml-4 ${tile ? "" : "@max-sm:ml-0"} shrink-0 cursor-pointer rounded-xs before:absolute before:-inset-y-2 before:-inset-x-1 pa-focus in-[th:first-child]:ml-0`}
                            >
                              {arrow}
                            </button>
                            {field ? (
                              <button
                                type="button"
                                className="max-w-[10em] cursor-pointer whitespace-normal text-right rounded-xs hover:text-primary pa-focus"
                                title="排序当前结果"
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
                                className={`${heading} whitespace-normal text-balance text-right! leading-4 [overflow-wrap:anywhere]`}
                              />
                            )}
                          </span>
                          {compared && !field && <span className="block text-2xs">未配对</span>}
                        </>
                      ) : (
                        <button
                          type="button"
                          title="排序当前结果"
                          onClick={() => toggle(c.key)}
                          className="flex cursor-pointer items-center gap-1 rounded-xs text-left hover:text-primary pa-focus pointer-coarse:[&>svg]:order-first"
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
                    return (
                      <td
                        key={c.key}
                        data-code-column={code || undefined}
                        className={`border-trans-10 border-b py-2 pointer-coarse:h-12 ${cellClass} bg-surface-primary group-hover/row:bg-surface-secondary group-focus-within/row:bg-surface-secondary ${isNumeric(c) ? "text-right" : "text-left"} ${code ? "text-2xs text-secondary" : "text-gray-stronger first:text-primary"}`}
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
                          measureCell(row, c, position)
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
                      仅展示前 {MAX_RENDERED_ROWS} 行（共 {rows.length} 行），
                      {view.search ? "" : "放大后"}可搜索筛选或导出完整 CSV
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
