import { ListIcon, XIcon } from "lucide-react";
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

// 圆点至少跨两行：第二行为空行，与 gap-y-0.5 一起把单行读数撑到 26px。
function Marker({ color, lines, sole }: { color?: string; lines: number; sole: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={chartMarkerClass(sole ? "lead" : "row")}
      style={{
        gridRow: `span ${Math.max(2, lines)}`,
        ...(color ? { backgroundColor: color } : {}),
      }}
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
      <Marker color={row.color} lines={2 + subs.length} sole />
      <span title={row.value} className="truncate font-book text-lg text-primary tabular-nums">
        {row.value}
      </span>
      <span className="truncate text-tertiary text-xs">{row.name}</span>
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
    <div className="grid grid-cols-[12px_1fr_min-content] grid-rows-1 gap-x-1.5 gap-y-0.5 py-1">
      <Marker color={row.color} lines={1 + subs.length} sole={false} />
      <span className="truncate text-secondary text-xs">{row.name}</span>
      <span title={row.value} className="truncate text-right text-primary text-xs tabular-nums">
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

export const READOUT_RECORDS_ACTION = "查看构成记录";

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
    const point = row.point;
    const openable = pinned && point && onRowClick && (canOpenRow?.(point) ?? true);
    return {
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
      row: {
        ...row,
        color: row.color ? themedColor(row.color, dark) : undefined,
      },
      open: openable && point ? () => onRowClick?.(point) : undefined,
    };
  });
  // 单行读数的下钻放进底部操作区；多行读数逐行点击下钻到对应系列。
  const action = sole ? rows[0]?.open : undefined;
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
      {model.header && (
        <div
          className={`truncate px-4 pt-3 pb-0.5 text-primary text-xs ${
            pinned && onClose ? "pr-10" : ""
          }`.trim()}
        >
          {model.header}
        </div>
      )}
      <div className="flex flex-col divide-y-0.5 divide-trans-15">
        <div className={`flex flex-col px-4 py-2 ${COLUMN_GRID[columns - 1]}`.trim()}>
          {rows.map(({ key, row, open }) => {
            const body = sole ? <SoleRow row={row} /> : <SeriesRow row={row} />;
            if (!pinned) {
              return <div key={key}>{body}</div>;
            }
            // 无明细的行也渲染为 button，保证键盘聚焦时仍能触发系列高亮
            return (
              <button
                className={`block w-full rounded-md border-0 bg-transparent p-0 text-left pa-focus ${
                  open && !sole ? "cursor-pointer hover:bg-trans-2" : ""
                }`.trim()}
                key={key}
                onBlur={() => onRowHover?.(null)}
                onClick={sole ? undefined : open}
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
        {action && (
          <div className="flex flex-col p-2" data-slot="readout-actions">
            <button
              className="group flex min-h-[18px] w-full cursor-pointer items-center gap-x-1.5 rounded-md border-0 bg-transparent px-2 py-1.5 hover:bg-trans-5 pa-focus"
              onClick={action}
              type="button"
            >
              <ListIcon aria-hidden="true" className="size-3 shrink-0 text-secondary" />
              <span className="min-w-0 flex-1 truncate pb-px text-left text-primary text-xs">
                {READOUT_RECORDS_ACTION}
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
