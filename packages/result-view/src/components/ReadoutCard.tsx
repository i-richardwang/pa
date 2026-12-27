import { SUPPRESSED_TITLE } from "./ValueCell.tsx";
import { ChevronRightIcon, ListIcon, Table2, XIcon } from "lucide-react";
import { useId } from "react";
import { themedColor } from "../chart_config.ts";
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
function SeriesRow({ row }: { row: ReadoutRow }) {
  const { compared } = row;
  return (
    <div className="grid grid-cols-[12px_minmax(0,1fr)_auto] items-center gap-x-1.5 py-0.5 text-xs leading-5 tabular-nums">
      {row.color ? <Marker color={row.color} mark={row.mark ?? "bar"} /> : <span />}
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
export const READOUT_LOCATE_ACTION = "在表中定位";

export function ReadoutCard({
  model,
  dark,
  pinned = false,
  onClose,
  onRowHover,
  onRowClick,
  onLocatePoint,
}: {
  model: ReadoutModel;
  dark: boolean;
  pinned?: boolean;
  onClose?: () => void;
  onRowHover?: (series: number | null) => void;
  onRowClick?: (point: ChartRecordPoint) => void;
  onLocatePoint?: (point: ChartRecordPoint) => void;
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
    const address = row.locate ?? point;
    const locate = pinned && address && onLocatePoint ? () => onLocatePoint(address) : undefined;
    return {
      key: count === 0 ? baseKey : `${baseKey}#${count}`,
      row: {
        ...row,
        color: row.color ? themedColor(row.color, dark) : undefined,
      },
      open,
      locate,
    };
  });
  const hintId = useId();
  const soleOpen = sole ? rows[0]?.open : undefined;
  const soleLocate = sole ? rows[0]?.locate : undefined;
  const hasDrill = !sole && rows.some(({ open }) => open);
  const hasLocate = !sole && rows.some(({ locate }) => locate);
  const showHint = hasDrill || hasLocate;
  const rowLayout = showHint
    ? "grid grid-cols-[minmax(0,1fr)_0.75rem] items-center gap-x-1"
    : "block";
  const canOpen = onRowClick && model.rows.some((row) => row.point);
  const canLocate = onLocatePoint && model.rows.some((row) => row.point || row.locate);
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
          {rows.map(({ key, row, open, locate }) => {
            const body = sole && !row.compared ? <SoleRow row={row} /> : <SeriesRow row={row} />;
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
            const primary = open ?? locate;
            if (primary && !sole) {
              const rowBtn = (
                <button
                  aria-describedby={hintId}
                  className={`group -mx-1.5 cursor-pointer rounded-md border-0 bg-transparent px-1.5 py-0 text-left pa-focus hover:bg-trans-5 focus-visible:bg-trans-5 ${rowLayout} ${open && locate ? "min-w-0 flex-1" : "w-full"}`}
                  key={open && locate ? undefined : key}
                  onClick={primary}
                  type="button"
                  {...hoverProps}
                  title={open ? READOUT_RECORDS_ACTION : READOUT_LOCATE_ACTION}
                >
                  {body}
                  <ChevronRightIcon
                    aria-hidden="true"
                    className="size-3 text-tertiary group-hover:text-secondary group-focus-visible:text-secondary"
                  />
                </button>
              );
              if (open && locate) {
                return (
                  <div key={key} className="flex items-center gap-0.5">
                    {rowBtn}
                    <button
                      type="button"
                      aria-label={`${READOUT_LOCATE_ACTION}：${row.name}`}
                      title={READOUT_LOCATE_ACTION}
                      onClick={locate}
                      className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm text-tertiary hover:bg-trans-5 hover:text-primary pa-focus"
                    >
                      <Table2 aria-hidden="true" className="size-3" />
                    </button>
                  </div>
                );
              }
              return rowBtn;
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
        {!pinned && (canOpen || canLocate) && (
          <p className="px-3 py-2 text-2xs text-secondary">
            {canOpen ? "点击固定读数后可查看明细" : "点击固定读数后可在表中定位"}
          </p>
        )}
        {showHint && (
          <div
            id={hintId}
            data-slot="readout-hint"
            className="flex items-center gap-1.5 px-3 py-2 text-2xs text-secondary"
          >
            {hasDrill ? (
              <>
                <ListIcon aria-hidden="true" className="size-3 shrink-0 text-tertiary" />
                {rows.some((r) => !r.open && r.locate)
                  ? "点击系列查看构成记录或在表中定位"
                  : "点击系列查看构成记录"}
              </>
            ) : (
              <>
                <Table2 aria-hidden="true" className="size-3 shrink-0 text-tertiary" />
                点击系列在表中定位
              </>
            )}
          </div>
        )}
        {(soleOpen || soleLocate) && (
          <div className="flex flex-col p-2" data-slot="readout-actions">
            {soleOpen && (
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
            )}
            {soleLocate && (
              <button
                className="group flex min-h-[18px] w-full cursor-pointer items-center gap-x-1.5 rounded-md border-0 bg-transparent px-2 py-1.5 hover:bg-trans-5 pa-focus"
                onClick={soleLocate}
                type="button"
              >
                <Table2 aria-hidden="true" className="size-3 shrink-0 text-secondary" />
                <span className="min-w-0 flex-1 truncate pb-px text-left text-primary text-xs">
                  {READOUT_LOCATE_ACTION}
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
