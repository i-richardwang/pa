import { XIcon } from "lucide-react";
import { chartMarkerClass, themedColor } from "../chart_config.ts";
import type { ReadoutModel, ReadoutRow } from "../compiler/readout.ts";
import { IconButton } from "./IconButton.tsx";
import type { ChartRecordPoint } from "./ViewModels.ts";

const COLUMN_TIERS = [
  "min-w-[200px] max-w-[300px]",
  "min-w-[400px] max-w-[500px]",
  "min-w-[600px] max-w-[700px]",
  "min-w-[800px] max-w-[900px]",
] as const;
const ROWS_PER_COLUMN = 17;
const COLUMN_GRID = [
  "",
  "grid grid-cols-2 gap-x-4",
  "grid grid-cols-3 gap-x-4",
  "grid grid-cols-4 gap-x-4",
];

function columnCount(rows: number): number {
  return Math.min(COLUMN_TIERS.length, Math.max(1, Math.ceil(rows / ROWS_PER_COLUMN)));
}

function Marker({ color, span, sole }: { color?: string; span: number; sole: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={chartMarkerClass(sole ? "lead" : "row")}
      style={{ gridRow: `span ${span}`, ...(color ? { backgroundColor: color } : {}) }}
    />
  );
}

function subReadings(row: ReadoutRow): { kind: "secondary" | "delta"; text: string }[] {
  const list: { kind: "secondary" | "delta"; text: string }[] = [];
  if (row.secondary !== undefined) list.push({ kind: "secondary", text: row.secondary });
  if (row.delta !== undefined) list.push({ kind: "delta", text: row.delta });
  return list;
}

function SoleRow({ row }: { row: ReadoutRow }) {
  const subs = subReadings(row);
  return (
    <div className="grid grid-cols-[12px_auto] gap-x-1.5 gap-y-0.5 py-1">
      <Marker color={row.color} span={2 + subs.length} sole />
      <span title={row.value} className="truncate font-book text-lg text-primary tabular-nums">
        {row.value}
      </span>
      <span className="truncate text-tertiary text-2xs">{row.name}</span>
      {subs.map((sub) => (
        <span key={sub.kind} className="truncate text-secondary text-2xs tabular-nums">
          {sub.text}
        </span>
      ))}
    </div>
  );
}

function SeriesRow({ row }: { row: ReadoutRow }) {
  const subs = subReadings(row);
  return (
    <div className="grid grid-cols-[12px_1fr_min-content] gap-x-1.5 gap-y-0.5 py-1">
      <Marker color={row.color} span={1 + subs.length} sole={false} />
      <span className="truncate text-secondary text-2xs">{row.name}</span>
      <span title={row.value} className="truncate text-right text-primary text-2xs tabular-nums">
        {row.value}
      </span>
      {subs.map((sub) => (
        <span
          key={sub.kind}
          className="col-start-3 truncate text-right text-secondary text-2xs tabular-nums"
        >
          {sub.text}
        </span>
      ))}
    </div>
  );
}

export function ReadoutCard({
  model,
  dark,
  pinned = false,
  onClose,
  onRowHover,
  onRowClick,
  canOpenRow,
}: {
  model: ReadoutModel;
  dark: boolean;
  pinned?: boolean;
  onClose?: () => void;
  onRowHover?: (series: number | null) => void;
  onRowClick?: (point: ChartRecordPoint) => void;
  canOpenRow?: (point: ChartRecordPoint) => boolean;
}) {
  const columns = columnCount(model.rows.length);
  const sole = model.rows.length === 1;
  const seenNames = new Map<string, number>();
  const rows = model.rows.map((row) => {
    const baseKey = row.series !== undefined ? `s:${row.series}` : `n:${row.name}`;
    const count = seenNames.get(baseKey) ?? 0;
    seenNames.set(baseKey, count + 1);
    return {
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
      row: {
        ...row,
        color: row.color ? themedColor(row.color, dark) : undefined,
      },
    };
  });
  return (
    <div
      className={`pa-popup-surface pa-popup-surface-card relative flex flex-col overflow-hidden ${COLUMN_TIERS[columns - 1]}`}
    >
      {pinned && onClose && (
        <div className="absolute top-1.5 right-1.5">
          <IconButton label="关闭读数卡" onClick={onClose}>
            <XIcon />
          </IconButton>
        </div>
      )}
      {/* mr-5 为右上角绝对定位的关闭按钮预留空间 */}
      {model.header && (
        <div className="mr-5 truncate px-4 pt-3 pb-0.5 text-primary text-xs">{model.header}</div>
      )}
      <div className={`px-4 py-2 ${COLUMN_GRID[columns - 1]}`.trim()}>
        {rows.map(({ key, row }) => {
          const body = sole ? <SoleRow row={row} /> : <SeriesRow row={row} />;
          if (!pinned) {
            return <div key={key}>{body}</div>;
          }
          // 无明细的行也渲染为 button，保证键盘聚焦时仍能触发系列高亮
          const point = row.point;
          const openable = point && onRowClick && (canOpenRow?.(point) ?? true);
          const open = openable && point ? () => onRowClick?.(point) : undefined;
          return (
            <button
              className={`block w-full rounded-md border-0 bg-transparent p-0 text-left pa-focus ${
                open ? "cursor-pointer hover:bg-trans-2" : ""
              }`.trim()}
              key={key}
              onBlur={() => onRowHover?.(null)}
              onClick={open}
              onFocus={() => onRowHover?.(row.series ?? null)}
              onMouseEnter={() => onRowHover?.(row.series ?? null)}
              onMouseLeave={() => onRowHover?.(null)}
              type="button"
            >
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
}
