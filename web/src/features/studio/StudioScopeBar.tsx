import { describeFilter, type ViewMetricRef } from "@pa/kernel/protocol";
import type { RerunCardInput } from "#/queries";
import { certifiedUnitsQueryOptions, personalMetricsQueryOptions } from "#/queries";
import type {
  CrystalBoxPayload,
  CrystalDimensionOption,
  FilterValue,
  OrgScope,
  OrgSelection,
  Scalar,
  ViewFilter,
} from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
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
  ListControlCategory,
  Button,
  Checkbox,
  Input,
  OrgTree,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
} from "#/ui/index";
import {
  cardSourceIds,
  dimensionsForCard,
  type OrderedScalar,
  orderedColumns,
  parseFilterBound,
  parseFilterBounds,
} from "./dimension_catalog";
import { orgOverrideLabel } from "./studio_model";

export type DrillStep = {
  fromColumn: string;
  fromTitle: string;
  value: string;
  toTitle: string;
  prevGroupBy: string[];
  prevFilters: ViewFilter[];
};

function existingValuesFor(filters: readonly ViewFilter[], column: string): FilterValue[] {
  const found = filters.find((f) => f.column === column && (f.op === "eq" || f.op === "in"));
  if (!found) return [];
  if (found.op === "eq") return [found.value];
  if (found.op === "in") return [...found.values];
  return [];
}

const RANGE_LABELS = {
  number: { gt: "大于", gte: "大于等于", lt: "小于", lte: "小于等于" },
  temporal: { gt: "晚于", gte: "不早于", lt: "早于", lte: "不晚于" },
} as const;

const BOUND_INPUTS: Record<
  OrderedScalar,
  { type: string; label: string; placeholder?: string; listLabel: string; listPlaceholder: string }
> = {
  number: {
    type: "number",
    label: "数值边界",
    listLabel: "数值列表",
    listPlaceholder: "输入数值，多项用逗号分隔",
  },
  date: {
    type: "date",
    label: "日期边界",
    listLabel: "日期列表",
    listPlaceholder: "输入日期 YYYY-MM-DD，多项用逗号分隔",
  },
  timestamp: {
    type: "text",
    label: "时间边界",
    placeholder: "YYYY-MM-DD 或 YYYY-MM-DD HH:MM:SS",
    listLabel: "时间列表",
    listPlaceholder: "输入 YYYY-MM-DD HH:MM:SS，多项用逗号分隔",
  },
};

/** A saved range filter stays editable even when its column is not offered for new filters. */
function rangeScalarOf(filter: ViewFilter): OrderedScalar | undefined {
  if (!(filter.op in RANGE_LABELS.number) || !("value" in filter)) return undefined;
  return typeof filter.value === "number" ? "number" : "timestamp";
}

function formatScalarLabel(value: Scalar): string {
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function DimensionFilterPopover({
  index,
  anonymous,
  orderedScalars,
  slice,
  payload,
  dimensions,
  sourceIds,
  orgOverride,
  disabled,
  onApply,
}: {
  index?: number;
  anonymous: boolean;
  orderedScalars: ReadonlyMap<string, OrderedScalar>;
  slice?: boolean;
  payload: CrystalBoxPayload;
  dimensions: readonly CrystalDimensionOption[];
  sourceIds: readonly string[];
  orgOverride: OrgScope | null;
  disabled: boolean;
  onApply: (filters: ViewFilter[]) => void;
}): ReactElement {
  const [op, setOp] = useState("eq");
  const [bound, setBound] = useState("");
  const membership = op === "eq" || op === "neq";
  const unary = op === "is_null" || op === "is_not_null";
  const baseId = useId();
  const [open, setOpen] = useState(false);
  const [activeDim, setActiveDim] = useState<CrystalDimensionOption | null>(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<FilterValue[]>([]);

  const activeFilters = payload.view_spec?.filters ?? [];
  const filter = index === undefined ? undefined : activeFilters[index];
  const selectedColumn = activeDim?.key ?? "";

  const ordered =
    orderedScalars.get(selectedColumn) ??
    (filter?.column === selectedColumn ? rangeScalarOf(filter) : undefined);
  const typedValues = ordered ? parseFilterBounds(ordered, bound) : undefined;
  const typedBound = ordered ? parseFilterBound(ordered, bound) : undefined;
  const selectedValues = ordered ? (typedValues ?? []) : picked;
  const valuesQuery = useQuery({
    ...dimensionValuesQueryOptions({
      source_ids: sourceIds.length > 0 ? [...sourceIds] : ["_none"],
      column: selectedColumn || "_none",
      ...(orgOverride?.kind === "scoped" && { org_override: orgOverride }),
    }),
    enabled:
      open &&
      membership &&
      !ordered &&
      Boolean(selectedColumn) &&
      sourceIds.length > 0 &&
      !activeDim?.ordered_values,
  });

  const candidateValues = useMemo<FilterValue[]>(() => {
    if (!activeDim) return [];
    if (activeDim.ordered_values?.length) return [...activeDim.ordered_values];
    return (valuesQuery.data ?? []).filter((v) => v !== null);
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
    setPicked([]);
    setBound("");
    setOp("eq");
  }

  function toggleValue(val: FilterValue): void {
    setPicked((prev) =>
      prev.includes(val) ? prev.filter((item) => item !== val) : [...prev, val],
    );
  }

  function commit(): void {
    if (!activeDim) return;
    const column = activeDim.key;
    let next: ViewFilter;
    if (op === "is_null" || op === "is_not_null") next = { column, op };
    else if (op === "gt" || op === "gte" || op === "lt" || op === "lte") {
      if (typedBound === undefined) return;
      next = { column, op, value: typedBound };
    } else if (selectedValues.length === 1)
      next = { column, op: op === "eq" ? "eq" : "neq", value: selectedValues[0]! };
    else next = { column, op: op === "eq" ? "in" : "not_in", values: selectedValues };
    onApply(
      index === undefined
        ? [...activeFilters, next]
        : activeFilters.map((v, i) => (i === index ? next : v)),
    );
    setOpen(false);
    setActiveDim(null);
  }

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (next && filter) {
          setActiveDim(
            dimensions.find((d) => d.key === filter.column) ?? {
              key: filter.column,
              title: filter.column,
            },
          );
          setOp(filter.op === "in" ? "eq" : filter.op === "not_in" ? "neq" : filter.op);
          setPicked("values" in filter ? filter.values : "value" in filter ? [filter.value] : []);
          setBound(
            "values" in filter
              ? filter.values.join(", ")
              : "value" in filter
                ? String(filter.value)
                : "",
          );
        }
        if (!next) {
          setActiveDim(null);
          setSearch("");
        }
      }}
      open={open}
    >
      <PopoverTrigger render={<Button disabled={disabled} size="xs" variant="secondary" />}>
        <FilterIcon aria-hidden="true" />
        {filter
          ? describeFilter(
              filter,
              dimensions.find((d) => d.key === filter.column)?.title ?? filter.column,
              formatScalarLabel,
            )
          : slice
            ? "切片对照"
            : "添加筛选"}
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
            <ListControlCategory
              aria-label="筛选方式"
              value={op}
              onValueChange={setOp}
              options={Object.entries({
                eq: "包含",
                ...(!anonymous && {
                  neq: "排除",
                  ...(ordered && RANGE_LABELS[ordered === "number" ? "number" : "temporal"]),
                  is_null: "为空",
                  is_not_null: "非空",
                }),
              }).map(([value, label]) => ({ value, label }))}
            />
            {unary ? null : ordered && membership ? (
              <Input
                aria-invalid={bound.trim() !== "" && !typedValues}
                aria-label={BOUND_INPUTS[ordered].listLabel}
                placeholder={BOUND_INPUTS[ordered].listPlaceholder}
                value={bound}
                onChange={(e) => setBound(e.target.value)}
              />
            ) : ordered ? (
              <Input
                aria-invalid={bound.trim() !== "" && typedBound === undefined}
                aria-label={BOUND_INPUTS[ordered].label}
                placeholder={BOUND_INPUTS[ordered].placeholder}
                type={BOUND_INPUTS[ordered].type}
                value={bound}
                onChange={(e) => setBound(e.target.value)}
              />
            ) : (
              <>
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
              </>
            )}
            <div className="flex items-center justify-end gap-1.5 border-trans-10 border-t pt-2">
              <Button onClick={() => setOpen(false)} size="xs" variant="tertiary">
                取消
              </Button>
              <Button
                disabled={membership ? !selectedValues.length : !unary && typedBound === undefined}
                onClick={commit}
                size="xs"
                variant="primary"
              >
                {slice ? "应用对照" : "应用筛选"}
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
  onRerun,
  onMetrics,
  payload,
  orgOverride,
  onOrgOverrideChange,
  onFiltersChange,
  drillTrail,
  onDrillBack,
  busy,
}: {
  onRerun: (edit: Omit<RerunCardInput, "run_id">) => void;
  onMetrics: (refs: ViewMetricRef[]) => void;
  payload: CrystalBoxPayload;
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
  const canFilter = dimensions.length > 0;
  const active = workspace.data?.sources.filter((s) => sourceIds.includes(s.id)) ?? [];
  const anonymous = active.some((s) => s.privacy_tier === "strict_anonymous");
  const ordered = sourceIds.length === active.length ? orderedColumns(active) : [];
  const filters = payload.view_spec?.filters ?? [];
  const props = {
    anonymous,
    orderedScalars: new Map(ordered.map((c) => [c.key, c.scalar])),
    dimensions: [...dimensions, ...ordered],
    disabled: busy,
    orgOverride,
    payload,
    sourceIds,
  };
  const currentDrill = drillTrail.at(-1);

  return (
    <section aria-label="探索筛选栏" className="contents">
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

      <ListControlCategory
        aria-label={payload.comparison?.kind === "peer" ? "切片对照中" : "对比模式"}
        value={payload.comparison?.kind ?? "none"}
        onValueChange={(v) => {
          if (!busy && v !== "peer") onRerun({ compare_to: v === "none" ? undefined : v });
        }}
        options={[
          { value: "none", label: "无对比" },
          { value: "yoy", label: "同比" },
          { value: "mom", label: "环比" },
          ...(payload.comparison?.kind === "peer" ? [{ value: "peer", label: "切片对照" }] : []),
        ]}
      />
      {(canFilter || ordered.length > 0) && (
        <>
          <DimensionFilterPopover
            {...props}
            slice
            onApply={(rows) => onRerun({ compare_to: { filters: rows.slice(-1) } })}
          />
          <DimensionFilterPopover {...props} onApply={onFiltersChange} />
        </>
      )}
      {filters.map((f, i) => (
        <span
          className="inline-flex items-center gap-1"
          key={JSON.stringify(f)}
          data-filter-chip={f.column}
        >
          <DimensionFilterPopover {...props} index={i} onApply={onFiltersChange} />
          <button
            type="button"
            disabled={busy}
            aria-label={`移除筛选 ${props.dimensions.find((d) => d.key === f.column)?.title ?? f.column}`}
            onClick={() => onFiltersChange(filters.filter((_, j) => j !== i))}
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <QueryOptions payload={payload} busy={busy} onMetrics={onMetrics} onRerun={onRerun} />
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

function QueryOptions({
  payload,
  busy,
  onMetrics,
  onRerun,
}: Pick<Parameters<typeof StudioScopeBar>[0], "payload" | "busy" | "onMetrics" | "onRerun">) {
  const v = payload.view_spec;
  const sort = v?.sort?.[0];
  const [column, setColumn] = useState(sort?.column ?? "");
  const [direction, setDirection] = useState(sort?.direction ?? "desc");
  const [limit, setLimit] = useState(String(v?.limit ?? ""));
  const units = useQuery(certifiedUnitsQueryOptions);
  const personal = useQuery(personalMetricsQueryOptions);
  const choices = [...(units.data ?? []), ...(personal.data ?? [])];
  const [refs, setRefs] = useState<ViewMetricRef[]>(
    v?.metrics ?? [{ unit_id: payload.unit_id, params: payload.params }],
  );
  const [needle, setNeedle] = useState("");
  return (
    <>
      <Popover>
        <PopoverTrigger render={<Button size="xs" variant="secondary" disabled={busy} />}>
          排序与 Top N{v?.limit ? ` · 前 ${v.limit}` : ""}
        </PopoverTrigger>
        <PopoverPopup className="grid w-60 gap-3 p-3 text-xs">
          <ListControlCategory
            aria-label="排序列"
            value={column}
            onValueChange={setColumn}
            options={[
              { value: "", label: "默认顺序" },
              ...payload.columns.map((c) => ({ value: c.key, label: c.title })),
            ]}
          />
          <ListControlCategory
            aria-label="排序方向"
            value={direction}
            onValueChange={setDirection}
            options={[
              { value: "desc", label: "降序" },
              { value: "asc", label: "升序" },
            ]}
          />
          <Input
            aria-label="前 N 项"
            type="number"
            min={1}
            max={200}
            placeholder="全部（1–200）"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
          <Button
            disabled={!!limit && (!Number.isInteger(Number(limit)) || +limit < 1 || +limit > 200)}
            onClick={() =>
              onRerun({ sort: column ? [{ column, direction }] : [], limit: limit ? +limit : null })
            }
          >
            应用排序
          </Button>
        </PopoverPopup>
      </Popover>
      <Popover>
        <PopoverTrigger render={<Button size="xs" variant="secondary" disabled={busy} />}>
          增减指标
        </PopoverTrigger>
        <PopoverPopup className="grid w-72 gap-2 p-3 text-xs">
          {refs.map((r, i) => (
            <div className="flex items-center gap-2" key={r.as ?? r.unit_id}>
              <span className="flex-1 truncate">
                {choices.find((m) => m.id === r.unit_id)?.title ?? r.unit_id}
              </span>
              <button
                type="button"
                aria-label="上移指标"
                disabled={!i}
                onClick={() => {
                  const next = refs.slice();
                  next.splice(i, 1);
                  next.splice(i - 1, 0, r);
                  setRefs(next);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label="移除指标"
                onClick={() => setRefs(refs.filter((_, j) => i !== j))}
              >
                ×
              </button>
            </div>
          ))}
          <Input
            aria-label="搜索可添加指标"
            placeholder="搜索指标"
            value={needle}
            onChange={(e) => setNeedle(e.target.value)}
          />
          <div className="grid max-h-52 overflow-y-auto">
            {choices
              .filter((c) => {
                const q = needle.trim().toLowerCase();
                return (
                  !refs.some((r) => r.unit_id === c.id) &&
                  (!q || `${c.title} ${c.id}`.toLowerCase().includes(q))
                );
              })
              .map((c) => (
                <Button
                  key={c.id}
                  size="xs"
                  variant="tertiary"
                  className="justify-start"
                  onClick={() => setRefs([...refs, { unit_id: c.id }])}
                >
                  ＋ {c.title}
                </Button>
              ))}
          </div>
          <Button disabled={!refs.length} onClick={() => onMetrics(refs)}>
            更新指标
          </Button>
        </PopoverPopup>
      </Popover>
    </>
  );
}
