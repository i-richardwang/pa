import { type OrgSelection, periodText } from "@pa/kernel/protocol";
import { useQuery } from "@tanstack/react-query";
import { BuildingIcon, CalendarIcon, CheckIcon, DiffIcon, HistoryIcon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { orgDirectoryQueryOptions } from "#/queries";
import {
  Button,
  Magpie,
  MonthPicker,
  OrgTree,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "#/ui/index";
import {
  type BoardViewport,
  EMPTY_VIEWPORT,
  onlyOrgName,
  orgScopeSize,
  viewportSize,
} from "./board_model";

function FilterButton({
  label,
  icon,
  value,
  onClear,
}: {
  label: string;
  icon: ReactNode;
  value: string | null;
  onClear: () => void;
}): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex min-w-0 items-center">
      <PopoverTrigger ref={trigger} render={<Magpie.Button icon={icon} size="pill" />}>
        <span className="flex items-center gap-1.5">
          {label}
          {value ? (
            <span
              className="max-w-[min(10rem,40cqw)] truncate text-secondary tabular-nums"
              title={value}
            >
              {value}
            </span>
          ) : null}
        </span>
      </PopoverTrigger>
      {value ? (
        <Button
          aria-label={`清除${label}筛选`}
          onClick={() => {
            trigger.current?.focus({ preventScroll: true });
            onClear();
          }}
          size="icon-sm"
          variant="tertiary-subtle"
        >
          <XIcon aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

/** Narrows every view at once: an organization within the caller's grant, a month, a comparison, latest data. */
export function BoardFilters({
  viewport,
  asOf,
  offersLatest,
  presenting,
  onChange,
}: {
  viewport: BoardViewport;
  /** The month with the newest data, shown by default. */
  asOf: string | null;
  /** Whether some view may lag the latest data. */
  offersLatest: boolean;
  presenting: boolean;
  onChange: (next: BoardViewport) => void;
}): ReactElement | null {
  const directory = useQuery(orgDirectoryQueryOptions);
  const [monthOpen, setMonthOpen] = useState(false);
  const selection: OrgSelection = viewport.org?.kind === "scoped" ? viewport.org : {};
  const orgs = orgScopeSize(viewport.org);
  const organization =
    orgs > 0 ? (onlyOrgName(viewport.org, directory.data?.departments) ?? `${orgs} 个组织`) : null;
  const month = viewport.month && periodText(viewport.month);
  const comparison = viewport.compare === "mom" ? "环比" : "同比";
  if (presenting) {
    const conditions = [
      organization,
      month && `观察月 ${month}`,
      viewport.compare && `${comparison}（已有对照的视图保留原对照）`,
    ].filter(Boolean);
    return conditions.length > 0 ? (
      <p className="wrap-anywhere text-caption text-ink-soft">{conditions.join(" · ")}</p>
    ) : null;
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: 本组是筛选按钮而非表单控件，用 fieldset 会让读屏器误报为表单
    <div aria-label="筛选" className="flex flex-wrap items-center gap-1.5" role="group">
      <Popover>
        <FilterButton
          icon={<BuildingIcon />}
          label="组织"
          onClear={() => onChange({ ...viewport, org: null })}
          value={organization}
        />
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
        <FilterButton
          icon={<CalendarIcon />}
          label="时点"
          onClear={() => onChange({ ...viewport, month: null })}
          value={month}
        />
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
      <Magpie.Button
        aria-pressed={Boolean(viewport.compare)}
        icon={viewport.compare ? <CheckIcon /> : <DiffIcon />}
        onClick={() => onChange({ ...viewport, compare: viewport.compare ? undefined : "yoy" })}
        size="pill"
      >
        {comparison}
      </Magpie.Button>
      {offersLatest ? (
        <Magpie.Button
          aria-pressed={viewport.latest}
          icon={viewport.latest ? <CheckIcon /> : <HistoryIcon />}
          onClick={() => onChange({ ...viewport, latest: !viewport.latest })}
          size="pill"
        >
          预览最新数据
        </Magpie.Button>
      ) : null}
      {viewportSize(viewport) > 1 ? (
        <Button onClick={() => onChange(EMPTY_VIEWPORT)} size="xs" variant="tertiary-subtle">
          全部清除
        </Button>
      ) : null}
      {viewport.compare ? (
        <span className="text-micro text-secondary">已有对照的视图保留原对照</span>
      ) : null}
    </div>
  );
}
