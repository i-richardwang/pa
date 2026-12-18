import type {
  CrystalBoxPayload,
  OrgScope,
  OrgSelection,
  Scalar,
  ViewFilter,
} from "@pa/kernel/protocol";
import { type CrystalDimensionOption, LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftIcon, BuildingIcon, ChevronRightIcon, FilterIcon, XIcon } from "lucide-react";
import { type ReactElement, useId, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import {
  dimensionValuesQueryOptions,
  orgDirectoryQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import {
  Badge,
  Button,
  Checkbox,
  Input,
  OrgTree,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
} from "#/ui/index";
import { cardSourceIds, dimensionsForCard, upsertViewFilter } from "./dimension_catalog";
import { orgOverrideLabel } from "./studio_model";

export type DrillStep = {
  fromColumn: string;
  fromTitle: string;
  value: string;
  toTitle: string;
  prevGroupBy: string[];
  prevFilters: ViewFilter[];
};

function existingValuesFor(filters: readonly ViewFilter[], column: string): Scalar[] {
  const found = filters.find((f) => f.column === column);
  if (!found) return [];
  if (found.op === "eq") return [found.value];
  if (found.op === "in") return [...found.values];
  return [];
}

function formatScalarLabel(value: Scalar): string {
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function DimensionFilterPopover({
  payload,
  dimensions,
  sourceIds,
  orgOverride,
  disabled,
  onApply,
}: {
  payload: CrystalBoxPayload;
  dimensions: readonly CrystalDimensionOption[];
  sourceIds: readonly string[];
  orgOverride: OrgScope | null;
  disabled: boolean;
  onApply: (filters: ViewFilter[]) => void;
}): ReactElement {
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [activeDim, setActiveDim] = useState<CrystalDimensionOption | null>(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Scalar[]>([]);

  const activeFilters = payload.view_spec?.filters ?? [];
  const selectedColumn = activeDim?.key ?? "";

  const valuesQuery = useQuery({
    ...dimensionValuesQueryOptions({
      source_ids: sourceIds.length > 0 ? [...sourceIds] : ["_none"],
      column: selectedColumn || "_none",
      ...(orgOverride?.kind === "scoped" && { org_override: orgOverride }),
    }),
    enabled: open && Boolean(selectedColumn) && sourceIds.length > 0 && !activeDim?.ordered_values,
  });

  const candidateValues = useMemo<Scalar[]>(() => {
    if (!activeDim) return [];
    if (activeDim.ordered_values?.length) return [...activeDim.ordered_values];
    return valuesQuery.data ?? [];
  }, [activeDim, valuesQuery.data]);

  const needle = search.trim().toLowerCase();
  const visibleValues = useMemo(
    () =>
      needle
        ? candidateValues.filter((v) => formatScalarLabel(v).toLowerCase().includes(needle))
        : candidateValues,
    [candidateValues, needle],
  );

  function selectDimension(dim: CrystalDimensionOption): void {
    setActiveDim(dim);
    setSearch("");
    setPicked(existingValuesFor(activeFilters, dim.key));
  }

  function toggleValue(val: Scalar): void {
    setPicked((prev) =>
      prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
    );
  }

  function commit(): void {
    if (!activeDim) return;
    onApply(upsertViewFilter(activeFilters, activeDim.key, picked));
    setOpen(false);
    setActiveDim(null);
  }

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setActiveDim(null);
          setSearch("");
        }
      }}
      open={open}
    >
      <PopoverTrigger render={<Button disabled={disabled} size="xs" variant="secondary" />}>
        <FilterIcon aria-hidden="true" />
        添加筛选
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72 p-2.5">
        {!activeDim ? (
          <div className="flex flex-col gap-1">
            <p className="px-2 pb-1 font-book text-2xs text-secondary">选择要筛选的维度</p>
            <ScrollArea className="max-h-64" scrollFade>
              <div className="flex flex-col gap-0.5">
                {dimensions.map((dim) => {
                  const count = existingValuesFor(activeFilters, dim.key).length;
                  return (
                    <button
                      className="flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-primary hover:bg-trans-5 pa-focus"
                      key={dim.key}
                      onClick={() => selectDimension(dim)}
                      type="button"
                    >
                      <span className="truncate">{dim.title}</span>
                      <span className="flex items-center gap-1">
                        {count > 0 ? <Badge>{count}</Badge> : null}
                        <ChevronRightIcon aria-hidden="true" className="size-3.5 text-tertiary" />
                      </span>
                    </button>
                  );
                })}
              </div>
            </ScrollArea>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Button onClick={() => setActiveDim(null)} size="xs" variant="tertiary">
                <ArrowLeftIcon aria-hidden="true" />
                {activeDim.title}
              </Button>
              {picked.length > 0 ? (
                <Button onClick={() => setPicked([])} size="xs" variant="tertiary">
                  清空
                </Button>
              ) : null}
            </div>
            <Input
              aria-label={`搜索${activeDim.title}取值`}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`搜索${activeDim.title}…`}
              size="sm"
              type="search"
              value={search}
            />
            {valuesQuery.isPending && !activeDim.ordered_values ? (
              <LoadingMark className="py-6" />
            ) : visibleValues.length === 0 ? (
              <p className="py-4 text-center text-2xs text-secondary">暂无可选取值</p>
            ) : (
              <ScrollArea className="max-h-56" scrollFade>
                <div className="flex flex-col gap-0.5 pr-1">
                  {visibleValues.map((val, idx) => {
                    const label = formatScalarLabel(val);
                    const checked = picked.includes(val);
                    const inputId = `${baseId}-val-${idx}`;
                    return (
                      <label
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs text-primary hover:bg-trans-5"
                        htmlFor={inputId}
                        key={`${typeof val}:${label}`}
                      >
                        <Checkbox
                          checked={checked}
                          id={inputId}
                          onCheckedChange={() => toggleValue(val)}
                        />
                        <span className="min-w-0 truncate">{label}</span>
                      </label>
                    );
                  })}
                </div>
              </ScrollArea>
            )}
            <div className="flex items-center justify-end gap-1.5 border-trans-10 border-t pt-2">
              <Button onClick={() => setOpen(false)} size="xs" variant="tertiary">
                取消
              </Button>
              <Button onClick={commit} size="xs" variant="primary">
                应用筛选
              </Button>
            </div>
          </div>
        )}
      </PopoverPopup>
    </Popover>
  );
}

/**
 * Studio exploration toolbar above the stage: OrgTree scope filter, governed dimension filters,
 * and org drill-down breadcrumb.
 */
export function StudioScopeBar({
  payload,
  orgOverride,
  onOrgOverrideChange,
  onFiltersChange,
  drillTrail,
  onDrillBack,
  busy,
}: {
  payload: CrystalBoxPayload | null;
  orgOverride: OrgScope | null;
  onOrgOverrideChange: (next: OrgScope | null) => void;
  onFiltersChange: (filters: ViewFilter[]) => void;
  drillTrail: readonly DrillStep[];
  onDrillBack: () => void;
  busy: boolean;
}): ReactElement {
  const directory = useQuery(orgDirectoryQueryOptions);
  const workspace = useQuery(workspaceQueryOptions);
  const selection: OrgSelection = orgOverride?.kind === "scoped" ? orgOverride : {};

  const dimensions = useMemo(
    () => (payload ? dimensionsForCard(payload, workspace.data?.sources ?? []) : []),
    [payload, workspace.data?.sources],
  );
  const sourceIds = useMemo(
    () => (payload ? cardSourceIds(payload, workspace.data?.sources ?? []) : []),
    [payload, workspace.data?.sources],
  );
  const canFilter = Boolean(
    payload && (payload.view_spec || payload.trust_badge === "certified") && dimensions.length > 0,
  );
  const currentDrill = drillTrail.at(-1);

  return (
    <section
      aria-label="探索筛选栏"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-trans-10 bg-surface-primary px-3 py-2"
    >
      <Popover>
        <PopoverTrigger render={<Button disabled={busy} size="xs" variant="secondary" />}>
          <BuildingIcon aria-hidden="true" />
          {orgOverrideLabel(orgOverride)}
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-80">
          <OrgTree
            directory={directory.data}
            error={errorText(directory.error) ?? undefined}
            isLoading={directory.isPending}
            maxHeightClassName="max-h-72"
            onChange={(next) => {
              const count = (next.organizations?.length ?? 0) + (next.department_ids?.length ?? 0);
              onOrgOverrideChange(count > 0 ? { kind: "scoped", ...next } : null);
            }}
            value={{
              organizations: selection.organizations,
              department_ids: selection.department_ids,
            }}
          />
        </PopoverPopup>
      </Popover>

      {orgOverride?.kind === "scoped" ? (
        <Button
          disabled={busy}
          onClick={() => onOrgOverrideChange(null)}
          size="xs"
          variant="tertiary"
        >
          <XIcon aria-hidden="true" />
          清除组织范围
        </Button>
      ) : null}

      {canFilter && payload ? (
        <DimensionFilterPopover
          dimensions={dimensions}
          disabled={busy}
          onApply={onFiltersChange}
          orgOverride={orgOverride}
          payload={payload}
          sourceIds={sourceIds}
        />
      ) : null}

      {currentDrill ? (
        <div className="ml-auto flex flex-wrap items-center gap-1.5 text-2xs">
          <Badge>
            {currentDrill.value} · 按{currentDrill.toTitle}
          </Badge>
          <Button disabled={busy} onClick={onDrillBack} size="xs" variant="secondary">
            <ArrowLeftIcon aria-hidden="true" />
            返回{currentDrill.fromTitle}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
