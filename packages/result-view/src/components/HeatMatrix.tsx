import { useState, type CSSProperties } from "react";
import { shadeCell } from "../compiler/table_shading.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";
import { useDarkTheme } from "../theme/use_dark_theme.ts";
import { formatTableCell, INLINE_ROWS, RowCountBar, tableHeaderRows } from "./DataTable.tsx";
import { PlotSlab } from "./PlotSlab.tsx";
import type { Cell, TableColumn, TableModel, TableShading } from "./ViewModels.ts";

// 行头列按内容收缩（上限 220px），数值列均分剩余宽度；明细行至少 32px，铺满场景时按比例拉高。
const LABEL_TRACK = "fit-content(220px)";
const VALUE_TRACK = "minmax(64px, 1fr)";
const BODY_TRACK = "minmax(32px, 1fr)";

// 表格元素改用网格布局：表头与表体各自作为子网格跨行，行再以子网格继承列轨道。
const rowClass = "col-span-full grid grid-cols-subgrid";
const groupClass = `${rowClass} grid-rows-subgrid`;
const columnHead = "self-end truncate whitespace-nowrap pb-1.5 font-normal text-2xs text-secondary";
const rowHead = "line-clamp-3 self-center pr-3 text-left text-2xs [overflow-wrap:anywhere]";
// 多个行头列时只冻结第一列，避免叠在同一位置。
const frozen = "sticky left-0 z-[1] bg-surface-primary";
// 2px 透明边框即单元格间隙；可下钻的单元格悬停或聚焦时描出交互色边框。
const cellFrame =
  "grid min-w-0 rounded-[5px] border-2 border-transparent text-xs tabular-nums has-[button:hover]:border-interactive-strong has-[button:focus-visible]:border-interactive-strong";
const cellFace =
  "flex min-w-0 items-center justify-center truncate rounded-[3px] px-1 transition-colors";
const shadeText = { primary: "text-primary", inverse: "text-inverse" } as const;

// repeat() 的次数必须为正，任一段为 0 时整条声明会失效，故跳过空段。
function tracks(...segments: [count: number, size: string][]): string {
  return segments
    .filter(([count]) => count > 0)
    .map(([count, size]) => `repeat(${count}, ${size})`)
    .join(" ");
}

export function HeatMatrix({
  model,
  shading,
  scene,
  allRows,
  canOpenCell,
  onOpenCell,
}: {
  model: TableModel;
  shading: TableShading;
  scene: ViewScene;
  allRows: boolean;
  // row 为经 sourceRows 映射后的原始结果行下标
  canOpenCell?: (row: number, column: number) => boolean;
  onOpenCell?: (row: number, column: number) => void;
}) {
  const dark = useDarkTheme();
  const { fill } = VIEW_SCENES[scene];
  const [expanded, setExpanded] = useState(false);
  const labelCount = model.columns.findIndex((column) => column.numeric);
  const labels = model.columns.slice(0, labelCount);
  const values = model.columns.slice(labelCount);
  const headerRows = tableHeaderRows(values);
  const depth = headerRows.length;
  const summaryRows = model.summaryRows ?? [];
  const canToggleExpand = !allRows && model.rows.length > INLINE_ROWS;
  const shown = allRows || expanded ? model.rows : model.rows.slice(0, INLINE_ROWS);

  const template: CSSProperties = {
    gridTemplateColumns: tracks([labelCount, LABEL_TRACK], [values.length, VALUE_TRACK]),
    gridTemplateRows: tracks(
      [depth, "auto"],
      [shown.length, BODY_TRACK],
      [summaryRows.length, "auto"],
    ),
  };
  const valueColumn = (index: number) => ({ gridColumn: labelCount + index + 1 });

  // 叶子表头统一落在最底一层，上层只放跨列分组，表头整体底对齐。
  const headLevels = headerRows.map((_, level) =>
    headerRows.flatMap((row, origin) =>
      row.filter((cell) => (cell.leaf ? level === depth - 1 : origin === level)),
    ),
  );

  const valueCell = (
    column: TableColumn,
    index: number,
    value: Cell,
    source: number | null,
    summary: boolean,
  ) => {
    const text = value === null ? "—" : formatTableCell(column, value);
    const shade =
      summary || column.kind !== "value"
        ? undefined
        : shadeCell(value, column.formatKey, shading, dark);
    const ink =
      value === null
        ? "text-tertiary"
        : shade
          ? shading.values
            ? shadeText[shade.foreground]
            : "text-transparent select-none"
          : column.kind === "delta"
            ? "text-secondary"
            : "text-primary";
    const face = `${cellFace} ${ink} ${summary ? "font-book" : ""}`;
    const style = shade ? { backgroundColor: shade.background } : undefined;
    const open =
      !summary && source !== null && column.kind === "value" && canOpenCell?.(source, index)
        ? () => onOpenCell?.(source, index)
        : undefined;
    return (
      <td className={cellFrame} key={index} style={valueColumn(index - labelCount)}>
        {open ? (
          <button
            aria-label={`查看明细：${column.label} ${text}`}
            className={`${face} cursor-pointer outline-none`}
            onClick={open}
            style={style}
            type="button"
          >
            {text}
          </button>
        ) : (
          <div className={face} style={style}>
            {text}
          </div>
        )}
      </td>
    );
  };

  const bodyRow = (row: Cell[], key: string, sources: (number | null)[] | null) => (
    <tr className={rowClass} key={key}>
      {labels.map((column, index) => {
        const value = row[index];
        const text = value === null ? "" : formatTableCell(column, value);
        return (
          <th
            className={`${rowHead} ${index === 0 ? frozen : ""} ${
              sources ? "font-normal text-secondary" : "font-book text-primary"
            }`}
            key={column.formatKey}
            scope="row"
            title={text || undefined}
          >
            {text}
          </th>
        );
      })}
      {values.map((column, offset) => {
        const index = labelCount + offset;
        return valueCell(column, index, row[index], sources?.[index] ?? null, sources === null);
      })}
    </tr>
  );

  const matrix = (
    <div className={fill ? "min-h-0 flex-1 overflow-auto" : "overflow-x-auto"}>
      <table
        aria-rowcount={depth + model.rows.length + summaryRows.length}
        className="grid min-h-full"
        style={template}
      >
        <thead
          className={`${groupClass} bg-surface-primary ${fill ? "sticky top-0 z-[2]" : ""}`}
          style={{ gridRow: `span ${depth}` }}
        >
          {headLevels.map((cells, level) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: 表头层级数随列轴固定，层号即稳定身份
            <tr className={rowClass} key={level}>
              {labels.map((column, index) => (
                <th
                  className={`${columnHead} ${index === 0 ? frozen : ""} text-left`}
                  key={column.formatKey}
                  scope="col"
                >
                  {level === depth - 1 ? column.label : ""}
                </th>
              ))}
              {cells.map((cell) => (
                <th
                  className={`${columnHead} text-center`}
                  key={`${cell.key}:${cell.start}`}
                  scope={cell.leaf ? "col" : "colgroup"}
                  style={{ gridColumn: `${labelCount + cell.start + 1} / span ${cell.colSpan}` }}
                  title={cell.label}
                >
                  {cell.label}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody
          className={groupClass}
          style={{ gridRow: `span ${shown.length + summaryRows.length}` }}
        >
          {shown.map((row, index) =>
            bodyRow(row, `row:${index}`, model.sourceRows?.[index] ?? row.map(() => null)),
          )}
          {summaryRows.map((row, index) => bodyRow(row, `summary:${index}`, null))}
        </tbody>
      </table>
    </div>
  );

  return (
    <div className={fill ? "flex min-h-0 flex-1 flex-col" : ""} data-slot="heat-matrix">
      <PlotSlab scene={scene} frame="table">
        {matrix}
      </PlotSlab>
      <RowCountBar
        scene={scene}
        shown={shown.length}
        total={model.rows.length}
        expanded={expanded}
        onToggle={canToggleExpand ? () => setExpanded((previous) => !previous) : undefined}
      />
    </div>
  );
}
