import { formatCell, formatSignedDelta } from "../compiler/format.ts";
import { VIEW_SCENES, type ViewScene } from "../scene.ts";
import type { TableColumn } from "./ViewModels.ts";

export const INLINE_ROWS = 8;

type HeaderCell = {
  key: string;
  label: string;
  start: number;
  colSpan: number;
  rowSpan: number;
  leaf: boolean;
};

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
