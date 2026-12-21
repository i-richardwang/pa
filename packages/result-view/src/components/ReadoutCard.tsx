import { SUPPRESSED_TITLE } from "./ValueCell.tsx";
import { ChevronRightIcon, ListIcon, XIcon } from "lucide-react";
import { useId } from "react";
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
function Marker({ color, sole }: { color?: string; sole: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={chartMarkerClass(sole ? "lead" : "row")}
      style={{
        gridRow: "span 2",
        ...(color ? { backgroundColor: color } : {}),
      }}
    />
  );
}

const SIGN_TONE = ["text-chart-negative", "text-primary", "text-chart-positive"] as const;

function ComparisonReading({ row }: { row: ReadoutRow }) {
  const compared = row.compared!;
  return (
    <div className="grid grid-cols-[12px_1fr] gap-x-1.5 py-1 text-xs">
      <Marker color={row.color} sole={false} />
      <span className="truncate text-secondary">{row.name}</span>
      <div className="col-start-2 mt-1 grid grid-cols-3 gap-3 text-right text-2xs tabular-nums">
        <div className="whitespace-nowrap">
          <span className="block text-secondary">当期</span>
          {row.value}
        </div>
        <div className="whitespace-nowrap">
          <span className="block text-secondary">对照</span>
          {compared.reference}
        </div>
        <div
          className={`whitespace-nowrap ${SIGN_TONE[compared.sign + 1]}`}
          data-delta-sign={compared.sign}
        >
          <span className="block text-secondary">差值</span>
          {compared.diff}
          {compared.change && <span className="ml-1">({compared.change})</span>}
        </div>
      </div>
    </div>
  );
}
function SoleRow({ row }: { row: ReadoutRow }) {
  return (
    <div className="grid grid-cols-[12px_auto] gap-x-1.5 gap-y-0.5 py-1">
      <Marker color={row.color} sole />
      <span title={row.value} className="truncate font-book text-lg text-primary tabular-nums">
        {row.value}
      </span>
      <span className="truncate text-tertiary text-xs">{row.name}</span>
    </div>
  );
}

function SeriesRow({ row }: { row: ReadoutRow }) {
  return (
    <div className="grid grid-cols-[12px_1fr_min-content] grid-rows-1 gap-x-1.5 gap-y-0.5 py-1">
      <Marker color={row.color} sole={false} />
      <span className="truncate text-secondary text-xs">{row.name}</span>
      <span title={row.value} className="truncate text-right text-primary text-xs tabular-nums">
        {row.value}
      </span>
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
}: {
  model: ReadoutModel;
  dark: boolean;
  pinned?: boolean;
  onClose?: () => void;
  onRowHover?: (series: number | null) => void;
  onRowClick?: (point: ChartRecordPoint) => void;
}) {
  const columns = columnCount(model.rows.length);
  const sole = model.rows.length === 1;
  const seenNames = new Map<string, number>();
  const rows = model.rows.map((row) => {
    const baseKey = row.series !== undefined ? `s:${row.series}` : `n:${row.name}`;
    const count = seenNames.get(baseKey) ?? 0;
    seenNames.set(baseKey, count + 1);
    const point = row.point;
    const openable = pinned && point && onRowClick;
    return {
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
      row: {
        ...row,
        color: row.color ? themedColor(row.color, dark) : undefined,
      },
      open: openable && point ? () => onRowClick?.(point) : undefined,
    };
  });
  const hintId = useId();
  const action = sole ? rows[0]?.open : undefined;
  const showHint = !sole && rows.some(({ open }) => open);
  const rowLayout = showHint
    ? "grid grid-cols-[minmax(0,1fr)_0.75rem] items-center gap-x-1"
    : "block";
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
            const body = row.compared ? (
              <ComparisonReading row={row} />
            ) : sole ? (
              <SoleRow row={row} />
            ) : (
              <SeriesRow row={row} />
            );
            if (!pinned) {
              return (
                <div key={key} title={row.suppressed ? SUPPRESSED_TITLE : undefined}>
                  {body}
                </div>
              );
            }
            const hoverProps = {
              title: row.suppressed ? SUPPRESSED_TITLE : undefined,
              onBlur: () => onRowHover?.(null),
              onFocus: () => onRowHover?.(row.series ?? null),
              onMouseEnter: () => onRowHover?.(row.series ?? null),
              onMouseLeave: () => onRowHover?.(null),
            };
            if (open && !sole) {
              return (
                <button
                  aria-describedby={hintId}
                  className={`group -mx-1.5 cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0 text-left pa-focus hover:bg-trans-5 focus-visible:bg-trans-5 ${rowLayout}`}
                  key={key}
                  onClick={open}
                  type="button"
                  {...hoverProps}
                >
                  {body}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-3 text-tertiary group-hover:text-secondary group-focus-visible:text-secondary"
                  />
                </button>
              );
            }
            return (
              <div
                className={`w-full rounded-md text-left pa-focus ${rowLayout}`}
                key={key}
                // biome-ignore lint/a11y/noNoninteractiveTabindex: 保留键盘聚焦以高亮对应系列，不冒充可点击按钮
                tabIndex={0}
                {...hoverProps}
              >
                {body}
              </div>
            );
          })}
        </div>
        {!pinned && onRowClick && model.rows.some((row) => row.point) && (
          <p className="px-4 py-2 text-2xs text-secondary">点击固定读数后可查看明细</p>
        )}
        {showHint && (
          <div
            id={hintId}
            data-slot="readout-hint"
            className="flex items-center gap-1.5 px-4 py-2 text-2xs text-tertiary"
          >
            <ListIcon aria-hidden="true" className="size-3 shrink-0 text-tertiary" />
            点击系列查看构成记录
          </div>
        )}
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
