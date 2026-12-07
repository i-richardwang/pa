import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { ChevronDownIcon, ChevronUpIcon, EllipsisIcon } from "lucide-react";
import { compareCells, formatCell, formatSignedDelta } from "../compiler/format.ts";
import { shadeCell, type TableShading } from "../compiler/table_shading.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";
import { observeElementSize } from "../theme/element_size.ts";
import { useDarkTheme } from "../theme/use_dark_theme.ts";
import { PlotSlab } from "./PlotSlab.tsx";
import type { TableColumn, TableModel } from "./ViewModels.ts";

export const INLINE_ROWS = 8;

// 须与下方 headCell 的 h-8 保持一致，用作总计行吸顶偏移的初始值
const HEAD_ROW_HEIGHT = 32;
const TEXT_CELL_MAX_WIDTH = 780;

const headCell =
  "h-8 border-trans-10 border-b bg-surface-primary px-1 text-left align-middle font-normal text-2xs";
const cellText = "whitespace-nowrap font-normal";
const frozenCell = "sticky left-0 z-[1] bg-surface-primary group-hover:bg-surface-secondary";
const EMPTY_CELL = <span className="text-tertiary">—</span>;
// 须使用单边 border 工具类：Tailwind 多个 border-color 类冲突时按样式表生成顺序而非 className 顺序生效
const groupEdge = "border-l border-l-trans-10";
const shadeText = { primary: "text-primary", inverse: "text-inverse" } as const;

function ShadeChip({
  value,
  formatKey,
  shading,
  dark,
  children,
}: {
  value: string | number | null;
  formatKey: string;
  shading: TableShading;
  dark: boolean;
  children: ReactNode;
}) {
  const shade = shadeCell(value, formatKey, shading, dark);
  if (!shade) return children;
  return (
    <div
      className={`-mx-1.5 -my-1.5 rounded-sm px-1.5 py-1.5 ${shadeText[shade.foreground]} ${
        shading.values ? "" : "text-transparent select-none"
      }`}
      data-slot="shade-chip"
      style={{ backgroundColor: shade.background }}
    >
      {children}
    </div>
  );
}

export type HeaderCell = {
  key: string;
  label: string;
  start: number;
  colSpan: number;
  rowSpan: number;
  leaf: boolean;
};

export type TableSort = { column: number; columnKey: string; dir: 1 | -1 };

const tableColumnKey = (column: TableColumn): string =>
  JSON.stringify([column.formatKey, column.headerPath.map(({ key }) => key)]);

export function resolveTableSort(sort: TableSort | null, columns: TableColumn[]): TableSort | null {
  if (!sort) return null;
  const column = columns[sort.column];
  return column && tableColumnKey(column) === sort.columnKey ? sort : null;
}

export function tableHeaderRows(columns: TableColumn[]): HeaderCell[][] {
  const depth = Math.max(1, ...columns.map((column) => column.headerPath.length));
  const rows = Array.from({ length: depth }, () => [] as HeaderCell[]);
  columns.forEach((column, columnIndex) => {
    const path = column.headerPath;
    path.forEach((part, level) => {
      const leaf = level === path.length - 1;
      const key = JSON.stringify(path.slice(0, level + 1).map((candidate) => candidate.key));
      const rowSpan = leaf ? depth - level : 1;
      const open = rows[level].at(-1);
      if (
        open &&
        !leaf &&
        !open.leaf &&
        open.key === key &&
        open.start + open.colSpan === columnIndex
      ) {
        open.colSpan += 1;
      } else {
        rows[level].push({ key, label: part.label, start: columnIndex, colSpan: 1, rowSpan, leaf });
      }
    });
  });
  return rows;
}

export function formatTableCell(col: TableColumn, value: string | number): string {
  return col.kind === "delta" && typeof value === "number"
    ? formatSignedDelta(value, col.format ?? "percent", col.decimals)
    : formatCell(value, col.formatKey, col.format, col.decimals);
}

/** 卡片与看板瓦片下方的行数栏；只在卡片截断明细时提供展开/收起。 */
export function RowCountBar({
  scene,
  shown,
  total,
  expanded,
  onToggle,
}: {
  scene: ViewScene;
  shown: number;
  total: number;
  expanded: boolean;
  onToggle?: () => void;
}) {
  const traits = VIEW_SCENES[scene];
  if (!traits.inlineChrome) return null;
  const count = `共 ${total} 行`;
  return (
    <div
      className={`flex shrink-0 items-center justify-end gap-2 font-book text-2xs ${traits.countBar}`}
    >
      <span>{shown < total ? `已显示前 ${shown} 行 · ${count}` : count}</span>
      {onToggle && (
        <button
          type="button"
          className="cursor-pointer rounded-sm border-0 bg-transparent px-1 font-book text-primary hover:text-highlight pa-focus"
          onClick={onToggle}
        >
          {expanded ? "收起" : "展开全部"}
        </button>
      )}
    </div>
  );
}

export function DataTable({
  model,
  scene,
  allRows,
  canOpenCell,
  onOpenCell,
}: {
  model: TableModel;
  scene: ViewScene;
  allRows: boolean;
  // row 为经 sourceRows 映射后的原始结果行下标，非当前排序后的展示行号
  canOpenCell?: (row: number, column: number) => boolean;
  onOpenCell?: (row: number, column: number) => void;
}) {
  const dark = useDarkTheme();
  const traits = VIEW_SCENES[scene];
  const { fill } = traits;
  const [sort, setSort] = useState<TableSort | null>(null);
  const [expanded, setExpanded] = useState(false);
  const activeSort = resolveTableSort(sort, model.columns);
  const columnSchemaKey = JSON.stringify(model.columns.map(tableColumnKey));
  const seenColumnKeys = new Map<string, number>();
  const columnKeys = model.columns.map((column) => {
    const base = tableColumnKey(column);
    const count = seenColumnKeys.get(base) ?? 0;
    seenColumnKeys.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  });
  const headerRows = tableHeaderRows(model.columns);
  const headerDepth = headerRows.length;
  const frozen = model.columns[0] ? !model.columns[0].numeric : false;
  const bodyCell = `${cellText} ${traits.cellPad} border-trans-10 border-b`;
  const summaryCell = `${cellText} ${traits.cellPad} border-b border-b-trans-10 bg-surface-primary font-book`;

  const headRef = useRef<HTMLTableSectionElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollableRight, setScrollableRight] = useState(false);
  const [headHeight, setHeadHeight] = useState(headerDepth * HEAD_ROW_HEIGHT);
  const [uncapped, setUncapped] = useState<Set<number>>(() => new Set());
  const [expandHint, setExpandHint] = useState<{ row: number; col: number } | null>(null);

  const [prevSchemaKey, setPrevSchemaKey] = useState(columnSchemaKey);
  if (prevSchemaKey !== columnSchemaKey) {
    setPrevSchemaKey(columnSchemaKey);
    setSort((previous) => resolveTableSort(previous, model.columns));
    setUncapped((previous) => (previous.size ? new Set() : previous));
    setExpandHint(null);
    setExpanded(false);
  }

  const rows = model.rows.map((row, source) => ({ row, source }));
  if (activeSort) {
    rows.sort(
      (a, b) => compareCells(a.row[activeSort.column], b.row[activeSort.column]) * activeSort.dir,
    );
  }
  const canToggleExpand = !allRows && rows.length > INLINE_ROWS;
  const shown = allRows || expanded ? rows : rows.slice(0, INLINE_ROWS);

  const probeScroll = useCallback(() => {
    const node = scrollerRef.current;
    setScrollableRight(!!node && node.scrollWidth - node.clientWidth - node.scrollLeft > 1);
  }, []);

  const rowCount = model.rows.length;
  const uncappedSize = uncapped.size;
  // observeElementSize 订阅时会立即触发一次回调，无需额外初始化检查
  useEffect(() => {
    const node = scrollerRef.current;
    if (!node) return;
    // 在列结构、行数或展开态变化时重新探测横向滚动余量
    void columnSchemaKey;
    void rowCount;
    void uncappedSize;
    void expanded;
    void fill;
    return observeElementSize(node, probeScroll);
  }, [probeScroll, columnSchemaKey, rowCount, uncappedSize, expanded, fill]);

  useEffect(() => {
    const node = headRef.current;
    if (!fill || !node) return;
    return observeElementSize(node, () => {
      if (node.offsetHeight > 0) setHeadHeight(node.offsetHeight);
    });
  }, [fill]);

  const toggleSort = (i: number) =>
    setSort(
      activeSort?.column === i
        ? { ...activeSort, dir: activeSort.dir === 1 ? -1 : 1 }
        : { column: i, columnKey: tableColumnKey(model.columns[i]), dir: 1 },
    );

  const uncap = (col: number) => {
    setUncapped((prev) => new Set(prev).add(col));
    setExpandHint(null);
  };

  const probeTruncation =
    (row: number, col: number, cappable: boolean) => (e: MouseEvent<HTMLElement>) => {
      const inner = e.currentTarget.firstElementChild;
      const truncated = cappable && !!inner && inner.scrollWidth > inner.clientWidth;
      setExpandHint((prev) => (truncated ? { row, col } : prev === null ? prev : null));
    };

  const sortHead = (col: TableColumn, i: number) => (
    <button
      type="button"
      title={col.label}
      className={`inline-flex max-w-full cursor-pointer select-none appearance-none items-center gap-1 rounded-sm border-0 px-2 py-1 font-normal text-secondary hover:bg-trans-5 hover:text-primary ${
        activeSort?.column === i ? "bg-trans-5 text-primary" : "bg-transparent"
      } ${col.numeric ? "flex-row-reverse" : ""}`}
      onClick={() => toggleSort(i)}
    >
      <span className="truncate">{col.label}</span>
      {activeSort?.column === i &&
        (activeSort.dir === 1 ? (
          <ChevronUpIcon aria-hidden="true" className="size-2.5 shrink-0" />
        ) : (
          <ChevronDownIcon aria-hidden="true" className="size-2.5 shrink-0" />
        ))}
    </button>
  );

  const edgeAt = new Set(
    headerDepth <= 1
      ? []
      : model.columns.flatMap((column, index) => {
          if (!column.numeric) return [];
          const previous = model.columns[index - 1];
          return !previous?.numeric || previous.headerPath[0]?.key !== column.headerPath[0]?.key
            ? [index]
            : [];
        }),
  );

  const sourceOf = (modelRow: number, col: number): number | null =>
    model.sourceRows ? (model.sourceRows[modelRow]?.[col] ?? null) : modelRow;

  const bodyCellContent = (
    ri: number,
    i: number,
    col: TableColumn,
    value: string | number | null,
  ) => {
    const text = value === null ? null : formatTableCell(col, value);
    if (text === null) return EMPTY_CELL;
    if (col.numeric) {
      const cellSource =
        col.kind === "value" && col.drillable !== false ? sourceOf(rows[ri].source, i) : null;
      const content =
        cellSource !== null && canOpenCell?.(cellSource, i) ? (
          <button
            aria-label={`查看明细：${col.label} ${text}`}
            className="block w-full cursor-pointer rounded-sm text-right underline-offset-2 hover:text-highlight hover:underline focus-visible:text-highlight focus-visible:underline pa-focus"
            onClick={() => onOpenCell?.(cellSource, i)}
            type="button"
          >
            {text}
          </button>
        ) : (
          text
        );
      return model.shading && col.kind !== "delta" ? (
        <ShadeChip dark={dark} formatKey={col.formatKey} shading={model.shading} value={value}>
          {content}
        </ShadeChip>
      ) : (
        content
      );
    }
    return (
      <>
        <div
          className={uncapped.has(i) ? "" : "truncate"}
          style={uncapped.has(i) ? undefined : { maxWidth: TEXT_CELL_MAX_WIDTH }}
        >
          {text}
        </div>
        {expandHint?.row === ri && expandHint.col === i && (
          <button
            type="button"
            aria-label={`展开${col.label}列`}
            onClick={() => uncap(i)}
            className="-translate-y-1/2 absolute top-1/2 right-1 inline-flex cursor-pointer items-center rounded-sm border border-trans-10 bg-surface-primary p-0.5 text-secondary hover:bg-trans-5 hover:text-primary"
          >
            <EllipsisIcon aria-hidden="true" className="size-2.5" />
          </button>
        )}
      </>
    );
  };

  const summaryCellContent = (col: TableColumn, value: string | number | null): ReactNode =>
    value === null ? EMPTY_CELL : formatTableCell(col, value);

  const grid = (
    <div className={`relative ${fill ? "flex min-h-0 flex-1 flex-col" : ""}`}>
      <div
        className={fill ? "min-h-0 flex-1 overflow-auto" : "overflow-x-auto"}
        onScroll={probeScroll}
        ref={scrollerRef}
      >
        <table className="w-full border-separate border-spacing-0 text-xs tabular-nums">
          <thead ref={headRef} className={fill ? "sticky top-0 z-10" : ""}>
            {headerRows.map((headerRow) => (
              <tr key={headerRow.map((cell) => `${cell.key}:${cell.start}`).join("|")}>
                {headerRow.map((cell) => {
                  const column = model.columns[cell.start];
                  return (
                    <th
                      key={`${cell.key}:${cell.start}`}
                      colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                      rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                      className={`${headCell} ${cell.start === 0 && frozen ? frozenCell : ""} ${
                        edgeAt.has(cell.start) ? groupEdge : ""
                      } ${
                        cell.leaf
                          ? column.numeric
                            ? "text-right"
                            : ""
                          : "px-3 text-center font-normal text-secondary"
                      }`}
                    >
                      {cell.leaf ? sortHead(column, cell.start) : cell.label}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          {model.summaryRows?.length ? (
            <tbody
              aria-label="总体"
              className={fill ? "sticky z-10 bg-surface-primary" : ""}
              style={fill ? { top: headHeight } : undefined}
            >
              {model.summaryRows.map((row) => (
                <tr key={JSON.stringify(row)}>
                  {model.columns.map((col, i) => (
                    <td
                      key={columnKeys[i]}
                      className={`${summaryCell} ${i === 0 && frozen ? frozenCell : ""} ${
                        col.numeric ? "text-right" : ""
                      } ${edgeAt.has(i) ? groupEdge : ""}`}
                    >
                      {summaryCellContent(col, row[i])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ) : null}
          <tbody
            className="[&>tr:last-child>td]:border-b-0"
            onMouseLeave={() => setExpandHint((prev) => (prev === null ? prev : null))}
          >
            {shown.map(({ row: r, source }, ri) => (
              <tr key={source} className="group hover:bg-trans-2">
                {model.columns.map((col, i) => (
                  <td
                    key={columnKeys[i]}
                    className={`${bodyCell} ${
                      col.numeric
                        ? "text-right"
                        : // sticky 已是定位上下文，不能与 relative 叠加，否则 Tailwind 生成顺序可能覆盖 position: sticky
                          `text-secondary ${i === 0 && frozen ? frozenCell : "relative"}`
                    } ${edgeAt.has(i) ? groupEdge : ""}`}
                    onMouseEnter={probeTruncation(ri, i, !col.numeric && !uncapped.has(i))}
                  >
                    {bodyCellContent(ri, i, col, r[i])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {scrollableRight && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-linear-to-r from-transparent to-surface-primary"
        />
      )}
    </div>
  );

  return (
    <div className={fill ? "flex min-h-0 flex-1 flex-col" : ""}>
      <PlotSlab scene={scene} frame="table">
        {grid}
      </PlotSlab>
      <RowCountBar
        scene={scene}
        shown={shown.length}
        total={rows.length}
        expanded={expanded}
        onToggle={canToggleExpand ? () => setExpanded((previous) => !previous) : undefined}
      />
    </div>
  );
}
