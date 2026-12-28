import { type OrgSelection, periodText } from "@pa/kernel/protocol";
import type { BoardView } from "@pa/server/console-protocol";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, CheckIcon, DiffIcon, HistoryIcon, XIcon } from "lucide-react";
import { type ComponentProps, type ReactElement, type RefObject, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { orgDirectoryQueryOptions, tileRunQueryOptions } from "#/queries";
import {
  Button,
  ListToolGroup,
  Magpie,
  MonthPicker,
  OrgTree,
  Popover,
  PopoverTrigger,
  PopoverPopup,
} from "#/ui/index";
import {
  type BoardViewport,
  type ViewTile,
  EMPTY_VIEWPORT,
  onlyOrgName,
  orgScopeSize,
  tileRunInput,
  viewportSize,
} from "./board_model";

function FilterButton({
  anchor,
  label,
  disabled,
  value,
  onClear,
  children,
  open,
  onOpenChange,
  popupLabel,
}: {
  anchor: RefObject<HTMLFieldSetElement | null>;
  label: string;
  disabled: boolean;
  value: string | null;
  onClear: () => void;
  children: ReactElement;
  popupLabel: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-w-0 items-center last:shrink-0">
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger
          disabled={disabled}
          render={
            <Magpie.Button
              ref={trigger}
              className="min-w-0 shrink! @max-sm/page:px-1.5"
              variant="ghost"
              size="sm"
            />
          }
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <span className={value ? "sr-only" : undefined}>{label}</span>
            {value && (
              <span className="max-w-40 truncate tabular-nums" title={value}>
                {value}
              </span>
            )}
            <ChevronDownIcon
              className={
                value
                  ? "hidden size-3 shrink-0 text-secondary @sm/page:block"
                  : "size-3 shrink-0 text-secondary"
              }
              aria-hidden="true"
            />
          </span>
        </PopoverTrigger>
        <PopoverPopup anchor={anchor} aria-label={popupLabel} className="p-4">
          {children}
        </PopoverPopup>
      </Popover>
      {value ? (
        <Magpie.IconButton
          disabled={disabled}
          label={`清除${label}筛选`}
          icon={<XIcon />}
          onClick={() => {
            trigger.current?.focus({ preventScroll: true });
            onClear();
          }}
          size="sm"
        />
      ) : null}
    </div>
  );
}

/** Observe each tile's existing run only while the chooser is open. Never issue an extra query. */
function BoardOrgTree({
  board,
  viewport,
  ...props
}: { board: BoardView; viewport: BoardViewport } & ComponentProps<typeof OrgTree>) {
  const client = useQueryClient();
  const tiles = board.tiles.filter(
    (tile): tile is ViewTile => tile.kind === "artifact" && tile.available,
  );
  const sourceGroups = useQueries({
    queries: tiles.map((tile) => ({
      ...tileRunQueryOptions(tileRunInput(board.id, tile.id, viewport)),
      enabled: false,
    })),
    combine: (runs) => {
      const groups = runs.map((run, index) => {
        const sources = run.data?.payload.controls?.org_sources;
        if (sources || !viewport.org) return sources;
        // A tile that rejects the current scope has no payload. Keep its unfiltered choices available.
        const tile = tiles[index]!;
        const base = tileRunInput(board.id, tile.id, { ...viewport, org: null });
        const previous = client.getQueryData(tileRunQueryOptions(base).queryKey);
        return previous?.artifact_id === tile.artifact_id
          ? previous.payload.controls?.org_sources
          : undefined;
      });
      return groups.every((group) => group !== undefined) ? groups : undefined;
    },
  });
  return <OrgTree {...props} sourceGroups={sourceGroups} />;
}

/** Narrows every view at once: an organization within the caller's grant, a month, a comparison, latest data. */
export function BoardFilters({
  board,
  viewport,
  asOf,
  offersLatest,
  summaryOnly,
  editing,
  onChange,
}: {
  board: BoardView;
  viewport: BoardViewport;
  /** The month with the newest data, shown by default. */
  asOf: string | null;
  /** Whether some view may lag the latest data. */
  offersLatest: boolean;
  summaryOnly: boolean;
  editing: boolean;
  onChange: (next: BoardViewport) => void;
}): ReactElement | null {
  const directory = useQuery(orgDirectoryQueryOptions);
  const filterGroup = useRef<HTMLFieldSetElement>(null);
  const comparisonTrigger = useRef<HTMLButtonElement>(null);
  const [monthOpen, setMonthOpen] = useState(false);
  const selection: OrgSelection = viewport.org?.kind === "scoped" ? viewport.org : {};
  const orgs = orgScopeSize(viewport.org);
  const organization =
    orgs > 0 ? (onlyOrgName(viewport.org, directory.data?.departments) ?? `${orgs} 个组织`) : null;
  const month = viewport.month && periodText(viewport.month);
  const comparison = viewport.compare === "mom" ? "环比" : "同比";
  if (summaryOnly && !editing) {
    const conditions = [
      organization,
      month && `观察月 ${month}`,
      viewport.compare && `${comparison}（已有对照的视图保留原对照）`,
    ].filter(Boolean);
    return conditions.length > 0 ? (
      <p className="flex min-h-9 items-center wrap-anywhere text-caption text-secondary">
        {conditions.join(" · ")}
      </p>
    ) : null;
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: 本组是筛选按钮而非表单控件，用 fieldset 会让读屏器误报为表单
    <div
      aria-label="筛选"
      aria-disabled={editing}
      title={editing ? "完成编辑后可调整筛选" : undefined}
      className="flex flex-wrap items-center gap-1.5 pt-2"
      role="group"
    >
      <ListToolGroup label="组织与时点" ref={filterGroup}>
        <FilterButton
          anchor={filterGroup}
          disabled={editing}
          label="组织"
          popupLabel="筛选组织"
          onClear={() => onChange({ ...viewport, org: null })}
          value={organization}
        >
          <div className="w-72 max-w-full">
            <BoardOrgTree
              board={board}
              viewport={viewport}
              directory={directory.data}
              error={errorText(directory.error) ?? undefined}
              isLoading={directory.isPending}
              maxHeightClassName="max-h-72"
              onChange={(next) => {
                const org = { kind: "scoped" as const, ...next };
                onChange({ ...viewport, org: orgScopeSize(org) > 0 ? org : null });
              }}
              value={{
                organizations: selection.organizations,
                department_ids: selection.department_ids,
              }}
            />
          </div>
        </FilterButton>
        <FilterButton
          anchor={filterGroup}
          disabled={editing}
          label="时点"
          popupLabel="观察月份"
          open={monthOpen}
          onOpenChange={setMonthOpen}
          onClear={() => onChange({ ...viewport, month: null })}
          value={month}
        >
          <div className="w-60 max-w-full">
            <MonthPicker
              latest={asOf ?? undefined}
              onValueChange={(month) => {
                onChange({ ...viewport, month: month || null });
                setMonthOpen(false);
              }}
              value={viewport.month ?? ""}
            />
          </div>
        </FilterButton>
      </ListToolGroup>
      <Magpie.Button
        disabled={editing}
        ref={comparisonTrigger}
        aria-pressed={Boolean(viewport.compare)}
        icon={viewport.compare ? <CheckIcon /> : <DiffIcon />}
        onClick={() => onChange({ ...viewport, compare: viewport.compare ? undefined : "yoy" })}
        variant="ghost"
        size="sm"
      >
        {comparison}
      </Magpie.Button>
      {offersLatest ? (
        <Magpie.Button
          disabled={editing}
          aria-pressed={viewport.latest}
          icon={viewport.latest ? <CheckIcon /> : <HistoryIcon />}
          onClick={() => onChange({ ...viewport, latest: !viewport.latest })}
          variant="ghost"
          size="sm"
        >
          预览最新数据
        </Magpie.Button>
      ) : null}
      {viewportSize(viewport) > 1 ? (
        <Button
          disabled={editing}
          onClick={() => {
            comparisonTrigger.current?.focus({ preventScroll: true });
            onChange(EMPTY_VIEWPORT);
          }}
          size="xs"
          variant="tertiary-subtle"
        >
          全部清除
        </Button>
      ) : null}
      {viewport.compare ? (
        <span className="text-micro text-secondary">已有对照的视图保留原对照</span>
      ) : null}
    </div>
  );
}
