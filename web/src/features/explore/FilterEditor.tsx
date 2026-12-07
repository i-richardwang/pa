import type { CatalogDto } from "@pa/semantic";
import { useQuery } from "@tanstack/react-query";
import { ChevronRightIcon, MinusIcon, SearchIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { getErrorMessage } from "#/lib/errors";
import { dimensionValuesQueryOptions } from "#/queries";
import {
  Button,
  INSPECTOR_ROW_INDENT_CLASS,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InspectorRow,
  NotebookCellItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipPopup,
  TooltipTrigger,
} from "#/ui/index";
import {
  ENUMERATED_FILTER_OPS,
  FILTER_OP_LABELS,
  type FilterOperator,
  type FilterScalar,
  isEnumeratedOp,
  NUMERIC_FILTER_OPS,
  type QueryFilter,
} from "./draft";

const VALUES_CLASS = cn(INSPECTOR_ROW_INDENT_CLASS, "px-2");

type CatalogDimension = CatalogDto["dimensions"][number];

type CandidateOption = {
  value: FilterScalar;
  label: string;
};

function parseTypedScalar(
  raw: string,
  dimType: CatalogDimension["type"] | undefined,
): FilterScalar | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (dimType === "number") {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  if (dimType === "boolean") {
    if (trimmed === "true" || trimmed === "是" || trimmed === "1") return true;
    if (trimmed === "false" || trimmed === "否" || trimmed === "0") return false;
    return null;
  }
  return trimmed;
}

function formatScalarLabel(value: FilterScalar, options: readonly CandidateOption[]): string {
  const matched = options.find((opt) => opt.value === value);
  if (matched) return matched.label;
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

function normalizeFilterForOperator(filter: QueryFilter, nextOp: FilterOperator): QueryFilter {
  if (nextOp === filter.op) return filter;
  if (isEnumeratedOp(nextOp)) {
    const existing = isEnumeratedOp(filter.op) && Array.isArray(filter.value) ? filter.value : [];
    return { dimension: filter.dimension, op: nextOp, value: existing };
  }
  if (nextOp === "between") {
    const base =
      filter.op === "between"
        ? filter.value
        : typeof filter.value === "number" && Number.isFinite(filter.value)
          ? ([filter.value, filter.value] as [number, number])
          : ([0, 100] as [number, number]);
    return { dimension: filter.dimension, op: "between", value: base };
  }
  const single =
    filter.op === "between"
      ? filter.value[0]
      : typeof filter.value === "number" && Number.isFinite(filter.value)
        ? filter.value
        : 0;
  return { dimension: filter.dimension, op: nextOp, value: single };
}

function FilterRow({
  filter,
  dimension,
  onChange,
  onRemove,
  defaultOpen,
}: {
  filter: QueryFilter;
  dimension: CatalogDimension | undefined;
  onChange: (next: QueryFilter) => void;
  onRemove: () => void;
  defaultOpen: boolean;
}): React.ReactElement {
  const title = dimension?.title ?? "筛选条件";
  const enumerated = isEnumeratedOp(filter.op);
  const selectedValues = enumerated && Array.isArray(filter.value) ? filter.value : [];
  const [open, setOpen] = useState(defaultOpen || (enumerated && selectedValues.length === 0));
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const valuesQuery = useQuery({
    ...dimensionValuesQueryOptions({
      dimension: filter.dimension,
      ...(search ? { search } : {}),
      limit: 200,
    }),
    enabled: Boolean(dimension) && enumerated && open,
  });

  const candidateOptions = useMemo<CandidateOption[]>(() => {
    const rawValues = valuesQuery.data?.values ?? [];
    const waveField = valuesQuery.data?.wave_field ?? "id";
    const list: CandidateOption[] = [];
    const seen = new Set<string>();
    for (const item of rawValues) {
      if (item === null || item === undefined) continue;
      let val: FilterScalar;
      let label: string;
      if (typeof item === "object") {
        val = waveField === "date" ? item.date : waveField === "title" ? item.title : item.id;
        label = item.title ? `${item.title}（${item.date}）` : item.date;
      } else {
        val = item;
        label = typeof item === "boolean" ? (item ? "是" : "否") : String(item);
      }
      const dedupeKey = `${typeof val}:${String(val)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      list.push({ value: val, label });
    }
    return list;
  }, [valuesQuery.data]);

  const remainingCandidates = useMemo(
    () => candidateOptions.filter((opt) => !selectedValues.includes(opt.value)),
    [candidateOptions, selectedValues],
  );

  const allowedOps: readonly FilterOperator[] = dimension?.numeric_filterable
    ? [...ENUMERATED_FILTER_OPS, ...NUMERIC_FILTER_OPS]
    : ENUMERATED_FILTER_OPS;

  const addValue = (val: FilterScalar) => {
    if (!enumerated || selectedValues.includes(val)) return;
    onChange({
      dimension: filter.dimension,
      op: filter.op,
      value: [...selectedValues, val],
    } as QueryFilter);
    setTyped("");
  };

  const removeValue = (val: FilterScalar) => {
    if (!enumerated) return;
    onChange({
      dimension: filter.dimension,
      op: filter.op,
      value: selectedValues.filter((item) => item !== val),
    } as QueryFilter);
  };

  const renderChip = (val: FilterScalar) => {
    const label = formatScalarLabel(val, candidateOptions);
    return (
      <NotebookCellItem
        className="cursor-default"
        key={`${typeof val}:${String(val)}`}
        render={<span />}
        right={
          <button
            aria-label={`移除取值 ${label}`}
            className="inline-flex cursor-pointer items-center text-secondary hover:text-primary"
            onClick={() => removeValue(val)}
            type="button"
          >
            <XIcon aria-hidden="true" className="size-3 shrink-0" />
          </button>
        }
      >
        {label}
      </NotebookCellItem>
    );
  };

  const lowDraft =
    filter.op === "between"
      ? Number.isFinite(filter.value[0])
        ? String(filter.value[0])
        : ""
      : !enumerated && Number.isFinite(filter.value)
        ? String(filter.value)
        : "";
  const highDraft =
    filter.op === "between" && Number.isFinite(filter.value[1]) ? String(filter.value[1]) : "";

  return (
    <div data-slot="filter-row">
      <Select
        onValueChange={(next) => {
          if (typeof next === "string" && next in FILTER_OP_LABELS) {
            onChange(normalizeFilterForOperator(filter, next as FilterOperator));
            setOpen(true);
          }
        }}
        value={filter.op}
      >
        <InspectorRow
          actions={
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    aria-label={`移除 ${title} 筛选`}
                    className="text-secondary"
                    onClick={onRemove}
                    size="icon-sm"
                    variant="subtle"
                  />
                }
              >
                <MinusIcon />
              </TooltipTrigger>
              <TooltipPopup>移除</TooltipPopup>
            </Tooltip>
          }
          icon={
            <ChevronRightIcon
              aria-hidden="true"
              className={cn("transition-transform duration-200", open && "rotate-90")}
            />
          }
          label={
            <button
              aria-expanded={open}
              className="pa-focus max-w-full cursor-pointer truncate rounded-sm text-left"
              onClick={() => setOpen((prev) => !prev)}
              type="button"
            >
              {title}
            </button>
          }
        >
          <SelectTrigger
            aria-label={`${title} 筛选条件`}
            className="w-auto justify-end"
            size="sm"
            variant="ghost"
          >
            <SelectValue>{FILTER_OP_LABELS[filter.op]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {allowedOps.map((op) => (
              <SelectItem key={op} value={op}>
                {FILTER_OP_LABELS[op]}
              </SelectItem>
            ))}
          </SelectPopup>
        </InspectorRow>
      </Select>

      {open ? (
        <div className={cn(VALUES_CLASS, "flex flex-col gap-1.5 pb-2")}>
          {enumerated ? (
            <>
              {selectedValues.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedValues.map(renderChip)}
                </div>
              ) : null}
              <InputGroup className="text-xs">
                <InputGroupInput
                  aria-label={`${title} 筛选取值`}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      const parsed = parseTypedScalar(typed, dimension?.type);
                      if (parsed !== null) addValue(parsed);
                    }
                  }}
                  placeholder="搜索或输入取值后回车"
                  size="sm"
                  type="search"
                  value={typed}
                />
                <InputGroupAddon>
                  <SearchIcon aria-hidden="true" />
                </InputGroupAddon>
              </InputGroup>
              {valuesQuery.isError ? (
                <p className="px-1 text-negative text-2xs">
                  {getErrorMessage(valuesQuery.error, "加载维度取值失败")}
                </p>
              ) : (
                <div className="-mx-2 max-h-40 overflow-y-auto">
                  {valuesQuery.isPending ? (
                    <p className="px-2 py-1.5 text-secondary text-2xs">正在加载候选取值…</p>
                  ) : remainingCandidates.length > 0 ? (
                    remainingCandidates.map((opt) => (
                      <InspectorRow
                        key={`${typeof opt.value}:${String(opt.value)}`}
                        label={opt.label}
                        onClick={() => addValue(opt.value)}
                      />
                    ))
                  ) : (
                    <p className="px-2 py-1.5 text-secondary text-2xs">
                      {search ? "没有匹配的取值，按回车可直接添加" : "没有更多候选取值"}
                    </p>
                  )}
                  {valuesQuery.data?.truncated ? (
                    <p className="px-2 py-1 text-tertiary text-2xs">
                      候选值较多，请输入关键词进一步筛选
                    </p>
                  ) : null}
                </div>
              )}
            </>
          ) : filter.op === "between" ? (
            <div className="flex items-center gap-1.5">
              <Input
                aria-label={`${title} 区间下界`}
                inputMode="decimal"
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  const nextLow = raw === "" ? Number.NaN : Number(raw);
                  onChange({
                    dimension: filter.dimension,
                    op: "between",
                    value: [nextLow, filter.value[1]],
                  });
                }}
                placeholder="下界"
                size="sm"
                type="number"
                value={lowDraft}
              />
              <span className="shrink-0 text-tertiary text-2xs">至</span>
              <Input
                aria-label={`${title} 区间上界`}
                inputMode="decimal"
                onChange={(event) => {
                  const raw = event.target.value.trim();
                  const nextHigh = raw === "" ? Number.NaN : Number(raw);
                  onChange({
                    dimension: filter.dimension,
                    op: "between",
                    value: [filter.value[0], nextHigh],
                  });
                }}
                placeholder="上界"
                size="sm"
                type="number"
                value={highDraft}
              />
            </div>
          ) : (
            <Input
              aria-label={`${title} 筛选数值`}
              inputMode="decimal"
              onChange={(event) => {
                if (filter.op === "one_of" || filter.op === "none_of") {
                  return;
                }
                const raw = event.target.value.trim();
                const nextNum = raw === "" ? Number.NaN : Number(raw);
                onChange({
                  dimension: filter.dimension,
                  op: filter.op,
                  value: nextNum,
                });
              }}
              placeholder="输入数值"
              size="sm"
              type="number"
              value={lowDraft}
            />
          )}
        </div>
      ) : enumerated && selectedValues.length > 0 ? (
        <div className={cn(VALUES_CLASS, "flex flex-wrap items-center gap-1.5 pb-1.5")}>
          {selectedValues.map(renderChip)}
        </div>
      ) : !enumerated ? (
        <div className={cn(VALUES_CLASS, "pb-1.5 text-secondary text-2xs tabular-nums")}>
          {filter.op === "between" ? `${lowDraft || "—"} 至 ${highDraft || "—"}` : lowDraft || "—"}
        </div>
      ) : null}
    </div>
  );
}

export function FilterEditor({
  filters,
  catalog,
  onChange,
}: {
  filters: readonly QueryFilter[];
  catalog: CatalogDto;
  onChange: (next: QueryFilter[]) => void;
}): React.ReactElement {
  const dimensionById = useMemo(
    () => new Map(catalog.dimensions.map((dim) => [dim.id, dim])),
    [catalog.dimensions],
  );

  const keyedFilters = useMemo(() => {
    const counts = new Map<string, number>();
    return filters.map((filter, index) => {
      const seq = (counts.get(filter.dimension) ?? 0) + 1;
      counts.set(filter.dimension, seq);
      return { filter, index, key: `${filter.dimension}#${seq}` };
    });
  }, [filters]);

  return (
    <>
      {keyedFilters.map(({ filter, index, key }) => (
        <FilterRow
          defaultOpen={
            (filter.op === "one_of" || filter.op === "none_of") && filter.value.length === 0
          }
          dimension={dimensionById.get(filter.dimension)}
          filter={filter}
          key={key}
          onChange={(next) => onChange(filters.map((item, at) => (at === index ? next : item)))}
          onRemove={() => onChange(filters.filter((_, at) => at !== index))}
        />
      ))}
    </>
  );
}
