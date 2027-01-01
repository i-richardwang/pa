import { SUPPRESSED_TITLE } from "./ValueCell.tsx";
import { ChevronRightIcon, ListIcon, XIcon } from "lucide-react";
import { useId } from "react";
import type { ChartInk } from "../chart_config.ts";
import type { ReadoutModel, ReadoutRow } from "../compiler/readout.ts";
import { IconButton } from "./IconButton.tsx";
import { Marker } from "./Marker.tsx";
import type { ChartRecordPoint } from "./ViewModels.ts";
import { SIGN_TONE } from "./sign_tone.ts";

const COLUMN_TIERS = [
  "min-w-[172px] max-w-[300px]",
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

function SoleRow({ row }: { row: ReadoutRow }) {
  return (
    <div className="py-1">
      <span
        title={row.value}
        className="block truncate font-book text-lg text-primary leading-6 tabular-nums"
      >
        {row.value}
      </span>
      <span className="block truncate text-secondary text-xs">{row.name}</span>
    </div>
  );
}

/** A series and its reading; a compared one says below what it is read against. */
function SeriesRow({ row, ink }: { row: ReadoutRow; ink: ChartInk }) {
  const { compared } = row;
  return (
    <div className="grid grid-cols-[12px_minmax(0,1fr)_auto] items-center gap-x-1.5 py-0.5 text-xs leading-5 tabular-nums">
      {row.series !== undefined ? (
        <Marker color={ink.series(row.series)} mark={row.mark ?? "bar"} />
      ) : (
        <span />
      )}
      <span className="truncate text-gray-stronger">{row.name}</span>
      <span title={row.value} className="truncate pl-2.5 text-right font-book text-primary">
        {row.value}
      </span>
      {compared && (
        <>
          <span className="col-start-2 truncate text-2xs text-secondary">
            对照 {compared.reference}
          </span>
          <span
            className={`pl-2.5 text-right text-2xs ${SIGN_TONE[compared.sign]}`}
            data-delta-sign={compared.sign}
          >
            {compared.diff}
            {compared.change && `（${compared.change}）`}
          </span>
        </>
      )}
    </div>
  );
}

export const READOUT_RECORDS_ACTION = "查看构成记录";

export function ReadoutCard({
  model,
  ink,
  pinned = false,
  onClose,
  onRowHover,
  onRowClick,
}: {
  model: ReadoutModel;
  ink: ChartInk;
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
    const open = pinned && point && onRowClick ? () => onRowClick(point) : undefined;
    return {
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
      row,
      open,
    };
  });
  const hintId = useId();
  const soleOpen = sole ? rows[0]?.open : undefined;
  const hasDrill = !sole && rows.some(({ open }) => open);
  const rowLayout = hasDrill
    ? "grid grid-cols-[minmax(0,1fr)_0.75rem] items-center gap-x-1"
    : "block";
  const canOpen = onRowClick && model.rows.some((row) => row.point);
  return (
    <div
      className={`pa-popup-surface pa-popup-surface-card relative flex max-h-full flex-col overflow-y-auto overflow-x-hidden ${COLUMN_TIERS[columns - 1]}`}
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
          data-slot="readout-title"
          className={`truncate px-3 pt-2 text-xs leading-5 text-secondary ${
            pinned && onClose ? "pr-10" : ""
          }`.trim()}
        >
          {model.header}
        </div>
      )}
      <div className="flex flex-col divide-y divide-trans-10">
        <div className={`flex flex-col px-3 pt-1 pb-2 ${COLUMN_GRID[columns - 1]}`.trim()}>
          {rows.map(({ key, row, open }) => {
            const body =
              sole && !row.compared ? <SoleRow row={row} /> : <SeriesRow row={row} ink={ink} />;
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
                  className={`group -mx-1.5 cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0 text-left pa-focus hover:bg-trans-5 focus-visible:bg-trans-5 ${rowLayout} w-full`}
                  key={key}
                  onClick={open}
                  type="button"
                  {...hoverProps}
                  title={READOUT_RECORDS_ACTION}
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
        {!pinned && canOpen && (
          <p className="px-3 py-2 text-2xs text-secondary">点击固定读数后可查看明细</p>
        )}
        {hasDrill && (
          <div
            id={hintId}
            data-slot="readout-hint"
            className="flex items-center gap-1.5 px-3 py-2 text-2xs text-secondary"
          >
            <ListIcon aria-hidden="true" className="size-3 shrink-0 text-tertiary" />
            点击系列查看构成记录
          </div>
        )}
        {soleOpen && (
          <div className="flex flex-col p-2" data-slot="readout-actions">
            <button
              className="group flex min-h-[18px] w-full cursor-pointer items-center gap-x-1.5 rounded-md border-0 bg-transparent px-2 py-1.5 hover:bg-trans-5 pa-focus"
              onClick={soleOpen}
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
