import { monthLabel } from "@pa/result-view";
import {
  allowedGrainsForTime,
  timeCompareOf,
  timeGrainOf,
  withTimeCompare,
  withCalendarGrain,
  type CatalogDto,
  type OrgSelection,
  type TimeSpec,
  type Wave,
} from "@pa/semantic";
import {
  BookmarkCheckIcon,
  Building2Icon,
  CalendarIcon,
  GitCompareArrowsIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { type ReactElement, useMemo, useState } from "react";
import {
  Badge,
  Button,
  MonthPickerDialog,
  MonthRangePickerDialog,
  OrgTree,
  Popover,
  PopoverListPanel,
  PopoverListRow,
  PopoverPopup,
  PopoverTrigger,
  PopupSection,
  popoverListCheck,
  ToggleGroup,
  ToggleGroupItem,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import { collectCatalogWaves } from "#/lib/catalog_waves";
import {
  defaultCustomComparisonRange,
  formatComparisonLabel,
  formatTimeSummary,
  GRAIN_LABELS,
} from "#/ui/kit/time_presentation";
import { type BoardFilterState, formatOrgFilterSummary } from "./board_filters";

const TRAILING_MONTH_PRESETS = [6, 12, 24] as const;

type PickerKind = "single_month" | "month_range" | "custom_compare" | null;

type BoardFiltersBarProps = {
  filters: BoardFilterState;
  onChange: (next: BoardFilterState) => void;
  catalog?: CatalogDto;
  catalogLoading?: boolean;
  catalogError?: unknown;
  showOrgFilter: boolean;
  matchesDefault: boolean;
  onReset?: () => void;
  canSaveAsDefault?: boolean;
  savingDefaults?: boolean;
  onSaveAsDefault?: () => void;
  mode?: "view" | "edit";
};

function isTrailingPreset(spec: TimeSpec | null, unit: "month" | "year", count: number): boolean {
  return spec?.kind === "trailing" && spec.unit === unit && spec.count === count;
}

function isObservationWave(spec: TimeSpec | null, waveId: string): boolean {
  return (
    spec?.kind === "observation" &&
    spec.selection.kind === "occurrence" &&
    spec.selection.id === waveId
  );
}

export function BoardFiltersBar({
  filters,
  onChange,
  catalog,
  catalogLoading = false,
  catalogError,
  showOrgFilter,
  matchesDefault,
  onReset,
  canSaveAsDefault = false,
  savingDefaults = false,
  onSaveAsDefault,
  mode = "view",
}: BoardFiltersBarProps): ReactElement {
  const [timeOpen, setTimeOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [orgOpen, setOrgOpen] = useState(false);
  const [picker, setPicker] = useState<PickerKind>(null);

  const anchorMonth = catalog?.as_of_month ?? "2026-01";
  const waves = useMemo<Wave[]>(() => collectCatalogWaves(catalog, "descending"), [catalog]);
  const grains = useMemo(() => allowedGrainsForTime(filters.time), [filters.time]);
  const activeGrain = timeGrainOf(filters.time);
  const activeCompare = timeCompareOf(filters.time);

  const orgSelectionCount = filters.organizations.length + filters.department_ids.length;
  const orgSummary = formatOrgFilterSummary(filters, catalog?.org_directory);
  const timeSummary = formatTimeSummary(filters.time, { waves, surface: "board" });

  function setTime(next: TimeSpec | null): void {
    onChange({ ...filters, time: next });
  }

  function pickTimeAndClose(next: TimeSpec | null): void {
    setTime(next);
    setTimeOpen(false);
  }

  function handleOrgChange(selection: OrgSelection): void {
    onChange({
      ...filters,
      organizations: selection.organizations ?? [],
      department_ids: selection.department_ids ?? [],
    });
  }

  const singleMonthValue =
    filters.time?.kind === "month"
      ? filters.time.month
      : filters.time?.kind === "range"
        ? filters.time.to
        : anchorMonth;

  const rangeValue =
    filters.time?.kind === "range"
      ? { from: filters.time.from, to: filters.time.to }
      : { from: `${anchorMonth.slice(0, 4)}-01`, to: anchorMonth };

  const customCompareValue = defaultCustomComparisonRange(filters.time, anchorMonth, "board_range");

  const currentTimeTooltip = catalog?.as_of_month
    ? `${timeSummary} · 数据截至 ${monthLabel(catalog.as_of_month)}`
    : timeSummary;

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-xl border border-trans-10 bg-surface-tertiary px-3 py-2"
      data-slot="board-filters-bar"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Popover onOpenChange={setTimeOpen} open={timeOpen}>
          <Tooltip disableHoverablePopup>
            <TooltipTrigger render={<span className="inline-flex min-w-0" />}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label="全局时间筛选"
                    className="max-w-full"
                    variant={filters.time ? "default" : "subtle"}
                  />
                }
              >
                <CalendarIcon aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
                <span className="truncate">{timeSummary}</span>
              </PopoverTrigger>
            </TooltipTrigger>
            <TooltipPopup>{currentTimeTooltip}</TooltipPopup>
          </Tooltip>

          <PopoverPopup align="start" width="list">
            <PopoverListPanel>
              <PopupSection>
                <PopoverListRow
                  onClick={() => pickTimeAndClose(null)}
                  selected={filters.time === null}
                  trailing={popoverListCheck(filters.time === null)}
                >
                  保持报告默认
                </PopoverListRow>
              </PopupSection>

              <PopupSection label="单月">
                <PopoverListRow
                  detail={catalog?.as_of_month}
                  onClick={() => pickTimeAndClose({ kind: "latest_month" })}
                  selected={filters.time?.kind === "latest_month"}
                  trailing={popoverListCheck(filters.time?.kind === "latest_month")}
                >
                  最新月份
                </PopoverListRow>
                <PopoverListRow
                  detail={filters.time?.kind === "month" ? filters.time.month : undefined}
                  onClick={() => {
                    setTimeOpen(false);
                    setPicker("single_month");
                  }}
                  selected={filters.time?.kind === "month"}
                  trailing={popoverListCheck(filters.time?.kind === "month")}
                >
                  指定月份…
                </PopoverListRow>
              </PopupSection>

              <PopupSection label="滚动与累计">
                <PopoverListRow
                  onClick={() => pickTimeAndClose({ kind: "ytd", grain: "month" })}
                  selected={filters.time?.kind === "ytd"}
                  trailing={popoverListCheck(filters.time?.kind === "ytd")}
                >
                  年初至今
                </PopoverListRow>
                {TRAILING_MONTH_PRESETS.map((count) => {
                  const selected = isTrailingPreset(filters.time, "month", count);
                  return (
                    <PopoverListRow
                      key={`trailing-m-${count}`}
                      onClick={() =>
                        pickTimeAndClose({
                          kind: "trailing",
                          count,
                          unit: "month",
                          grain: "month",
                        })
                      }
                      selected={selected}
                      trailing={popoverListCheck(selected)}
                    >
                      最近 {count} 个月
                    </PopoverListRow>
                  );
                })}
                <PopoverListRow
                  onClick={() =>
                    pickTimeAndClose({
                      kind: "trailing",
                      count: 2,
                      unit: "year",
                      grain: "year",
                    })
                  }
                  selected={isTrailingPreset(filters.time, "year", 2)}
                  trailing={popoverListCheck(isTrailingPreset(filters.time, "year", 2))}
                >
                  最近 2 年
                </PopoverListRow>
              </PopupSection>

              <PopupSection label="自定义区间">
                <PopoverListRow
                  detail={
                    filters.time?.kind === "range"
                      ? `${filters.time.from} – ${filters.time.to}`
                      : undefined
                  }
                  onClick={() => {
                    setTimeOpen(false);
                    setPicker("month_range");
                  }}
                  selected={filters.time?.kind === "range"}
                  trailing={popoverListCheck(filters.time?.kind === "range")}
                >
                  月份区间…
                </PopoverListRow>
              </PopupSection>

              {waves.length > 0 || filters.time?.kind === "observation" ? (
                <PopupSection label="观测期次">
                  <PopoverListRow
                    onClick={() =>
                      pickTimeAndClose({ kind: "observation", selection: { kind: "latest" } })
                    }
                    selected={
                      filters.time?.kind === "observation" &&
                      filters.time.selection.kind === "latest"
                    }
                    trailing={popoverListCheck(
                      filters.time?.kind === "observation" &&
                        filters.time.selection.kind === "latest",
                    )}
                  >
                    最新观测期次
                  </PopoverListRow>
                  {([3, 5] as const).map((count) => {
                    const selected =
                      filters.time?.kind === "observation" &&
                      filters.time.selection.kind === "last_n" &&
                      filters.time.selection.count === count;
                    return (
                      <PopoverListRow
                        key={`obs-last-${count}`}
                        onClick={() =>
                          pickTimeAndClose({
                            kind: "observation",
                            selection: { kind: "last_n", count },
                          })
                        }
                        selected={selected}
                        trailing={popoverListCheck(selected)}
                      >
                        最近 {count} 次观测
                      </PopoverListRow>
                    );
                  })}
                  {waves.map((wave) => {
                    const selected = isObservationWave(filters.time, wave.id);
                    return (
                      <PopoverListRow
                        detail={wave.date}
                        key={wave.id}
                        onClick={() =>
                          pickTimeAndClose({
                            kind: "observation",
                            selection: { kind: "occurrence", id: wave.id },
                          })
                        }
                        selected={selected}
                        trailing={popoverListCheck(selected)}
                      >
                        {wave.title}
                      </PopoverListRow>
                    );
                  })}
                </PopupSection>
              ) : null}
            </PopoverListPanel>
          </PopoverPopup>
        </Popover>

        {filters.time ? (
          <Button
            aria-label="清除时间筛选"
            onClick={() => setTime(null)}
            size="icon-xs"
            variant="subtle"
          >
            <XIcon aria-hidden="true" />
          </Button>
        ) : null}

        {filters.time && grains.length > 0 && activeGrain ? (
          <ToggleGroup
            aria-label="时间粒度"
            bordered
            columns={grains.length}
            onValueChange={(values) => {
              const picked = grains.find((grain) => grain === values[0]);
              if (picked && picked !== activeGrain && filters.time) {
                setTime(withCalendarGrain(filters.time, picked));
              }
            }}
            value={[activeGrain]}
          >
            {grains.map((grain) => (
              <ToggleGroupItem className="px-2 text-2xs" key={grain} value={grain}>
                {GRAIN_LABELS[grain]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        ) : null}

        {filters.time && filters.time.kind !== "observation" ? (
          <Popover onOpenChange={setCompareOpen} open={compareOpen}>
            <PopoverTrigger
              render={
                <Button
                  aria-label="同期比较"
                  className="max-w-full"
                  variant={activeCompare ? "default" : "subtle"}
                />
              }
            >
              <GitCompareArrowsIcon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-secondary"
              />
              <span className="truncate">{formatComparisonLabel(filters.time, "board")}</span>
            </PopoverTrigger>
            <PopoverPopup align="start" width="list">
              <PopoverListPanel>
                <PopoverListRow
                  onClick={() => {
                    if (filters.time) {
                      setTime(withTimeCompare(filters.time, undefined));
                    }
                    setCompareOpen(false);
                  }}
                  selected={!activeCompare}
                  trailing={popoverListCheck(!activeCompare)}
                >
                  不比较
                </PopoverListRow>
                {filters.time.kind !== "ytd" ? (
                  <PopoverListRow
                    onClick={() => {
                      if (filters.time) {
                        setTime(withTimeCompare(filters.time, "previous_period"));
                      }
                      setCompareOpen(false);
                    }}
                    selected={activeCompare === "previous_period"}
                    trailing={popoverListCheck(activeCompare === "previous_period")}
                  >
                    {filters.time.kind === "month" || filters.time.kind === "latest_month"
                      ? "与上月比较"
                      : "与上一期比较"}
                  </PopoverListRow>
                ) : null}
                <PopoverListRow
                  onClick={() => {
                    if (filters.time) {
                      setTime(withTimeCompare(filters.time, "previous_year"));
                    }
                    setCompareOpen(false);
                  }}
                  selected={activeCompare === "previous_year"}
                  trailing={popoverListCheck(activeCompare === "previous_year")}
                >
                  {filters.time.kind === "month" || filters.time.kind === "latest_month"
                    ? "与去年同月比较"
                    : "与去年同期比较"}
                </PopoverListRow>
                <PopoverListRow
                  onClick={() => {
                    setCompareOpen(false);
                    setPicker("custom_compare");
                  }}
                  selected={typeof activeCompare === "object"}
                  trailing={popoverListCheck(typeof activeCompare === "object")}
                >
                  自定义基准期…
                </PopoverListRow>
              </PopoverListPanel>
            </PopoverPopup>
          </Popover>
        ) : null}

        {showOrgFilter ? (
          <div className="flex items-center gap-1">
            <Popover onOpenChange={setOrgOpen} open={orgOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label="全局组织筛选"
                    className="max-w-full"
                    variant={orgSelectionCount > 0 ? "default" : "subtle"}
                  />
                }
              >
                <Building2Icon aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
                <span className="truncate">{orgSummary}</span>
                {orgSelectionCount > 0 ? (
                  <Badge className="ms-0.5" variant="default">
                    {orgSelectionCount}
                  </Badge>
                ) : null}
              </PopoverTrigger>
              <PopoverPopup align="start" className="w-[min(calc(100vw-2rem),360px)] p-4">
                <OrgTree
                  directory={catalog?.org_directory}
                  error={catalogError}
                  isLoading={catalogLoading}
                  maxHeightClassName="max-h-64"
                  onChange={handleOrgChange}
                  value={{
                    organizations: filters.organizations,
                    department_ids: filters.department_ids,
                  }}
                />
              </PopoverPopup>
            </Popover>
            {orgSelectionCount > 0 ? (
              <Button
                aria-label="清除组织筛选"
                onClick={() => handleOrgChange({ organizations: [], department_ids: [] })}
                size="icon-xs"
                variant="subtle"
              >
                <XIcon aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {mode === "view" && !matchesDefault ? (
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          {onReset ? (
            <Button onClick={onReset} size="compact" variant="subtle">
              <RotateCcwIcon aria-hidden="true" />
              恢复默认
            </Button>
          ) : null}
          {canSaveAsDefault && onSaveAsDefault ? (
            <Button
              loading={savingDefaults}
              onClick={onSaveAsDefault}
              size="compact"
              variant="default"
            >
              <BookmarkCheckIcon aria-hidden="true" />
              将当前筛选存为默认
            </Button>
          ) : null}
        </div>
      ) : null}

      <MonthPickerDialog
        current={catalog?.as_of_month}
        label="选择月份"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={(month) => setTime({ kind: "month", month })}
        open={picker === "single_month"}
        value={singleMonthValue}
      />

      <MonthRangePickerDialog
        current={catalog?.as_of_month}
        fromLabel="起始月份"
        label="选择月份区间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={({ from, to }) =>
          setTime({
            kind: "range",
            from,
            to,
            grain: activeGrain ?? "month",
          })
        }
        open={picker === "month_range"}
        toLabel="结束月份"
        value={rangeValue}
      />

      <MonthRangePickerDialog
        current={catalog?.as_of_month}
        fromLabel="基准起始月"
        label="选择基准对比期间"
        onOpenChange={(open) => {
          if (!open) setPicker(null);
        }}
        onValueChange={({ from, to }) => {
          if (filters.time) {
            setTime(withTimeCompare(filters.time, { kind: "custom", from, to }));
          }
        }}
        open={picker === "custom_compare"}
        toLabel="基准结束月"
        value={customCompareValue}
      />
    </div>
  );
}
