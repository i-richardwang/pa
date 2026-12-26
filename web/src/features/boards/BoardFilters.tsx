import { type OrgSelection, periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { BuildingIcon, CalendarIcon, DiffIcon, HistoryIcon, XIcon } from "lucide-react";
import { type ComponentProps, type ReactElement, type ReactNode, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { orgDirectoryQueryOptions } from "#/queries";
import { Button, MonthPicker, OrgTree, Popover, PopoverPopup, PopoverTrigger } from "#/ui/index";
import {
  type BoardViewport,
  EMPTY_VIEWPORT,
  onlyOrgName,
  orgScopeSize,
  viewportSize,
} from "./board_model";

const PILL =
  "inline-flex h-9 min-w-0 items-center rounded-[10px] border border-trans-10 bg-surface-control text-xs shadow-control hover:border-trans-15 md:h-7 md:rounded-[7px] dark:border-trans-5 dark:hover:border-trans-10";
const PILL_BUTTON =
  "pa-focus inline-flex h-full min-w-0 cursor-pointer items-center gap-1.5 px-2.5 md:px-2 [&_svg]:size-3.5 [&_svg]:shrink-0";

/** One condition: its name while off, and what it is set to with a way to clear it while on. */
function FilterPill({
  value,
  clearLabel,
  onClear,
  children,
}: {
  value: string | null;
  clearLabel: string;
  onClear: () => void;
  /** The control that opens the condition's picker, given the value it is set to. */
  children: (value: ReactNode) => ReactNode;
}): ReactElement {
  return (
    <span className={cn(PILL, value && "pr-1")}>
      {children(
        value ? (
          <span className="max-w-48 truncate rounded-sm bg-blue-weaker px-1.5 py-0.5 text-blue-strong tabular-nums">
            {value}
          </span>
        ) : null,
      )}
      {value ? (
        <button
          aria-label={clearLabel}
          className="pa-focus inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-tertiary hover:text-primary md:size-4 [&_svg]:size-3"
          onClick={onClear}
          type="button"
        >
          <XIcon aria-hidden="true" />
        </button>
      ) : null}
    </span>
  );
}

function TogglePill({
  pressed,
  className,
  ...props
}: ComponentProps<"button"> & { pressed: boolean }): ReactElement {
  return (
    <button
      aria-pressed={pressed}
      className={cn(
        PILL,
        PILL_BUTTON,
        "h-9 md:h-7",
        pressed && "border-trans-blue bg-blue-weaker text-blue-strong dark:border-trans-blue",
        className,
      )}
      type="button"
      {...props}
    />
  );
}

/** Narrows every view at once: an organization within the caller's grant, a month, a comparison, latest data. */
export function BoardFilters({
  viewport,
  asOf,
  offersLatest,
  onChange,
}: {
  viewport: BoardViewport;
  /** The month with the newest data, shown by default. */
  asOf: string | null;
  /** Whether some view may lag the latest data. */
  offersLatest: boolean;
  onChange: (next: BoardViewport) => void;
}): ReactElement {
  const directory = useQuery(orgDirectoryQueryOptions);
  const [monthOpen, setMonthOpen] = useState(false);
  const selection: OrgSelection = viewport.org?.kind === "scoped" ? viewport.org : {};
  const orgs = orgScopeSize(viewport.org);
  return (
    // biome-ignore lint/a11y/useSemanticElements: 本组是筛选按钮而非表单控件，用 fieldset 会让读屏器误报为表单
    <div aria-label="筛选" className="flex flex-wrap items-center gap-1.5" role="group">
      <Popover>
        <FilterPill
          clearLabel="清除组织筛选"
          onClear={() => onChange({ ...viewport, org: null })}
          value={
            orgs > 0
              ? (onlyOrgName(viewport.org, directory.data?.departments) ?? `已选 ${orgs} 个`)
              : null
          }
        >
          {(value) => (
            <PopoverTrigger className={cn(PILL_BUTTON, "rounded-[inherit]")}>
              <BuildingIcon aria-hidden="true" />
              组织
              {value}
            </PopoverTrigger>
          )}
        </FilterPill>
        <PopoverPopup align="start" className="w-80 max-w-[calc(100vw-2rem)] p-2">
          <OrgTree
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
        </PopoverPopup>
      </Popover>
      <Popover onOpenChange={setMonthOpen} open={monthOpen}>
        <FilterPill
          clearLabel="清除时点筛选"
          onClear={() => onChange({ ...viewport, month: null })}
          value={viewport.month && periodText(viewport.month)}
        >
          {(value) => (
            <PopoverTrigger className={cn(PILL_BUTTON, "rounded-[inherit]")}>
              <CalendarIcon aria-hidden="true" />
              时点
              {value}
            </PopoverTrigger>
          )}
        </FilterPill>
        <PopoverPopup align="start" aria-label="观察月份" className="w-64 p-2">
          <MonthPicker
            latest={asOf ?? undefined}
            onValueChange={(month) => {
              onChange({ ...viewport, month: month || null });
              setMonthOpen(false);
            }}
            value={viewport.month ?? ""}
          />
        </PopoverPopup>
      </Popover>
      <TogglePill
        onClick={() => onChange({ ...viewport, compare: viewport.compare ? undefined : "yoy" })}
        pressed={viewport.compare !== undefined}
      >
        <DiffIcon aria-hidden="true" />
        {viewport.compare === "mom" ? "环比" : "同比"}
      </TogglePill>
      {viewport.compare && <span className="text-xs text-secondary">已有对照的视图保留原对照</span>}
      {offersLatest ? (
        <TogglePill
          onClick={() => onChange({ ...viewport, latest: !viewport.latest })}
          pressed={viewport.latest}
        >
          <HistoryIcon aria-hidden="true" />
          预览最新数据
        </TogglePill>
      ) : null}
      {viewportSize(viewport) > 1 ? (
        <Button onClick={() => onChange(EMPTY_VIEWPORT)} size="xs" variant="tertiary-subtle">
          全部清除
        </Button>
      ) : null}
    </div>
  );
}
