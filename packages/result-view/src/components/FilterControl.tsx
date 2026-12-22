import {
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  type FilterValue,
  MAX_DIMENSION_CANDIDATES,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { ArrowLeft, Check, ChevronRight, Filter, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import {
  buildFilter,
  columnTitle,
  FILTER_BOUND_HINT,
  FILTER_VALUE_HINT,
  type FilterMode,
  filterLabel,
  filterMode,
  filterModes,
  filterValues,
  isMembershipMode,
  isRangeMode,
  parseFilterValue,
  parseFilterValues,
  scalarLabel,
} from "../view_edit.ts";
import {
  CheckRow,
  ControlPopup,
  field,
  menuItem,
  PopupFooter,
  pill,
  primaryButton,
  quietButton,
  SearchField,
  Segmented,
} from "./control_kit.tsx";
import { LoadingMark } from "./LoadingMark.tsx";

type Candidates = {
  /** `null` while they are being read. */
  values: FilterValue[] | null;
  error: string | null;
  /** The list may leave values out, so one can also be typed. */
  partial: boolean;
};

/** Values a membership filter can pick from: declared, boolean, or asked of the host. */
function useCandidates(
  dimension: CrystalDimensionOption | undefined,
  listValues: CardHost["listDimensionValues"],
): Candidates | undefined {
  const fetcher = useRef(listValues);
  fetcher.current = listValues;
  const [fetched, setFetched] = useState<(Candidates & { column: string }) | null>(null);
  const declared = dimension?.ordered_values?.length
    ? dimension.ordered_values
    : dimension?.scalar === "boolean"
      ? [true, false]
      : undefined;
  const column =
    dimension?.scalar === "string" && !declared && listValues ? dimension.key : undefined;
  useEffect(() => {
    const list = fetcher.current;
    if (!column || !list) return;
    const controller = new AbortController();
    setFetched({ column, values: null, error: null, partial: false });
    list(column, controller.signal).then(
      (values) => {
        if (!controller.signal.aborted)
          setFetched({
            column,
            values: values.filter((v) => v !== null),
            error: null,
            partial: values.length >= MAX_DIMENSION_CANDIDATES,
          });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setFetched({
            column,
            values: [],
            error: error instanceof Error && error.message ? error.message : "无法读取可选取值",
            partial: true,
          });
      },
    );
    return () => controller.abort();
  }, [column]);
  if (declared) return { values: [...declared], error: null, partial: false };
  if (!column) return undefined;
  return fetched?.column === column ? fetched : { values: null, error: null, partial: false };
}

function dimensionOf(
  column: string,
  host: CardHost,
  payload: CrystalBoxPayload,
  sample?: FilterValue,
): CrystalDimensionOption {
  return (
    host.dimensions?.find((d) => d.key === column) ?? {
      key: column,
      title: columnTitle(column, host.dimensions, payload.columns),
      scalar:
        typeof sample === "number" ? "number" : typeof sample === "boolean" ? "boolean" : "string",
      groupable: false,
    }
  );
}

/** Two steps in one popup: pick a column, then say which of its values to keep. */
export function FilterEditor({
  payload,
  host,
  initial,
  applyLabel,
  onApply,
  onCancel,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  initial?: ViewFilter;
  applyLabel: string;
  onApply: (filter: ViewFilter) => void;
  onCancel: () => void;
}) {
  const start = initial ? filterValues(initial) : [];
  const [dimension, setDimension] = useState(
    initial && dimensionOf(initial.column, host, payload, start[0]),
  );
  const [mode, setMode] = useState<FilterMode>(initial ? filterMode(initial) : "include");
  const [picked, setPicked] = useState<FilterValue[]>(start);
  const [text, setText] = useState(start.map(String).join(", "));
  const [unlisted, setUnlisted] = useState("");
  const [search, setSearch] = useState("");
  const candidates = useCandidates(dimension, host.listDimensionValues);

  if (!dimension) {
    const options = host.dimensions ?? [];
    const needle = search.trim().toLowerCase();
    const shown = options.filter((d) => `${d.title} ${d.key}`.toLowerCase().includes(needle));
    return (
      <div className="flex flex-col gap-1">
        <p className="px-2 pb-1 font-book text-2xs text-secondary">选择要筛选的列</p>
        {options.length > 8 && <SearchField label="搜索列" value={search} onChange={setSearch} />}
        <div className="max-h-64 space-y-0.5 overflow-y-auto">
          {shown.map((option) => (
            <button
              key={option.key}
              type="button"
              className={menuItem}
              onClick={() => {
                setDimension(option);
                setSearch("");
              }}
            >
              <span className="truncate">{option.title}</span>
              <ChevronRight className="size-3.5 shrink-0 text-tertiary" />
            </button>
          ))}
          {shown.length === 0 && (
            <p className="py-3 text-center text-2xs text-secondary">没有可筛选的列</p>
          )}
        </div>
      </div>
    );
  }

  const modes = filterModes(dimension, !!host.membershipOnly);
  const list = isMembershipMode(mode) ? candidates : undefined;
  // A bound on declared values is one of them: nothing else has a place in their order.
  const bounds = isRangeMode(mode) ? dimension.ordered_values : undefined;
  const bound = picked.length === 1 && bounds?.find((value) => value === picked[0]);
  const parse = (raw: string) => parseFilterValues(dimension.scalar, raw) ?? [];
  const typed = isRangeMode(mode)
    ? [parseFilterValue(dimension.scalar, text)].filter((v) => v !== undefined)
    : parse(text);
  const values = list
    ? [...new Set([...picked, ...(list.partial ? parse(unlisted) : [])])]
    : bounds
      ? bound
        ? [bound]
        : []
      : typed;
  const filter = buildFilter(dimension.key, mode, values);
  // A picked value stays in sight even when the list leaves it out.
  const rows = [
    ...picked.filter((v) => list?.values && !list.values.includes(v)),
    ...(list?.values ?? []),
  ];
  const needle = search.trim().toLowerCase();
  const visible = rows.filter((v) => scalarLabel(v).toLowerCase().includes(needle));
  const valueLabel = isRangeMode(mode) ? `${dimension.title}边界` : `${dimension.title}取值`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={`${quietButton} inline-flex items-center gap-1 text-primary`}
          onClick={() => {
            setDimension(undefined);
            setPicked([]);
            setText("");
            setUnlisted("");
            setSearch("");
            setMode("include");
          }}
        >
          <ArrowLeft className="size-3" />
          {dimension.title}
        </button>
        {list && picked.length > 0 && (
          <button type="button" className={quietButton} onClick={() => setPicked([])}>
            清空
          </button>
        )}
      </div>
      {modes.length > 1 && (
        <Segmented
          label="筛选方式"
          value={mode}
          options={modes.map((m) => ({ value: m.mode, label: m.label }))}
          onChange={setMode}
        />
      )}
      {rows.length > 8 && (
        <SearchField
          label={`搜索${dimension.title}取值`}
          placeholder={`搜索${dimension.title}…`}
          value={search}
          onChange={setSearch}
        />
      )}
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (filter) onApply(filter);
        }}
      >
        {list ? (
          <>
            {list.error && (
              <p role="alert" className="py-1 text-2xs text-negative">
                {list.error}
              </p>
            )}
            {list.values === null ? (
              <LoadingMark className="py-6" />
            ) : visible.length > 0 ? (
              <div className="max-h-56 space-y-0.5 overflow-y-auto">
                {visible.map((value) => (
                  <CheckRow
                    key={`${typeof value}:${value}`}
                    checked={picked.includes(value)}
                    onToggle={() =>
                      setPicked((prev) =>
                        prev.includes(value) ? prev.filter((v) => v !== value) : [...prev, value],
                      )
                    }
                  >
                    {scalarLabel(value)}
                  </CheckRow>
                ))}
              </div>
            ) : (
              !list.error && (
                <p className="py-3 text-center text-2xs text-secondary">暂无可选取值</p>
              )
            )}
            {list.partial && (
              <label className="grid gap-1 text-2xs text-secondary">
                {list.error
                  ? "直接输入取值"
                  : `仅列出前 ${MAX_DIMENSION_CANDIDATES} 项，其余可直接输入`}
                <input
                  aria-label={`输入${valueLabel}`}
                  placeholder={FILTER_VALUE_HINT[dimension.scalar]}
                  value={unlisted}
                  onChange={(e) => setUnlisted(e.target.value)}
                  className={field}
                />
              </label>
            )}
          </>
        ) : bounds ? (
          <fieldset
            aria-label={valueLabel}
            className="m-0 max-h-56 space-y-0.5 overflow-y-auto border-0 p-0"
          >
            {bounds.map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={value === bound}
                className={menuItem}
                onClick={() => setPicked([value])}
              >
                <span className="truncate">{value}</span>
                {value === bound && <Check className="size-3.5 shrink-0 text-positive" />}
              </button>
            ))}
          </fieldset>
        ) : (
          mode !== "is_null" &&
          mode !== "is_not_null" && (
            <input
              aria-label={valueLabel}
              aria-invalid={text.trim() !== "" && values.length === 0}
              placeholder={
                isRangeMode(mode)
                  ? FILTER_BOUND_HINT[dimension.scalar]
                  : FILTER_VALUE_HINT[dimension.scalar]
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
              className={field}
            />
          )
        )}
        <PopupFooter note={list && values.length > 0 ? `已选 ${values.length} 项` : undefined}>
          <button type="button" className={quietButton} onClick={onCancel}>
            取消
          </button>
          <button type="submit" className={primaryButton} disabled={!filter}>
            {applyLabel}
          </button>
        </PopupFooter>
      </form>
    </div>
  );
}

function FilterChip({
  payload,
  host,
  index,
}: {
  payload: CrystalBoxPayload;
  host: CardHost;
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const filters = payload.view_spec.filters ?? [];
  const filter = filters[index]!;
  const title = columnTitle(filter.column, host.dimensions, payload.columns);
  const label = filterLabel(filter, title);
  const edit = host.edit;
  if (!edit)
    return (
      <span
        data-filter-chip={filter.column}
        className={`${pill} bg-surface-secondary text-primary`}
      >
        <span className="truncate">{label}</span>
      </span>
    );
  return (
    <span data-filter-chip={filter.column} className="inline-flex max-w-full items-center gap-0.5">
      <ControlPopup
        icon={<Filter />}
        label={label}
        popupLabel={`编辑筛选 ${title}`}
        open={open}
        onOpenChange={setOpen}
        disabled={host.busy}
      >
        <FilterEditor
          payload={payload}
          host={host}
          initial={filter}
          applyLabel="应用筛选"
          onCancel={() => setOpen(false)}
          onApply={(next) => {
            setOpen(false);
            edit({ filters: filters.map((f, i) => (i === index ? next : f)) });
          }}
        />
      </ControlPopup>
      <button
        type="button"
        disabled={host.busy}
        aria-label={`移除筛选 ${title}`}
        onClick={() => edit({ filters: filters.filter((_, i) => i !== index) })}
        className="grid size-5 cursor-pointer place-items-center rounded-full text-secondary hover:bg-trans-5 hover:text-primary disabled:cursor-default disabled:opacity-50 pa-focus"
      >
        <X className="size-3" />
      </button>
    </span>
  );
}

/** The view's filters as editable chips, and a pill that adds one. */
export function FilterControl({ payload, host }: { payload: CrystalBoxPayload; host: CardHost }) {
  const [open, setOpen] = useState(false);
  const filters = payload.view_spec.filters ?? [];
  const edit = host.edit;
  const texts = filters.map((filter) => JSON.stringify(filter));
  return (
    <>
      {texts.map((text, index) => (
        <FilterChip
          // Two filters may read alike; the later one is told apart by how many came before it.
          key={JSON.stringify([text, texts.slice(0, index).filter((t) => t === text).length])}
          payload={payload}
          host={host}
          index={index}
        />
      ))}
      {edit && (host.dimensions?.length ?? 0) > 0 && (
        <ControlPopup
          icon={<Filter />}
          label="添加筛选"
          popupLabel="添加筛选"
          open={open}
          onOpenChange={setOpen}
          disabled={host.busy}
        >
          <FilterEditor
            payload={payload}
            host={host}
            applyLabel="应用筛选"
            onCancel={() => setOpen(false)}
            onApply={(next) => {
              setOpen(false);
              edit({ filters: [...filters, next] });
            }}
          />
        </ControlPopup>
      )}
    </>
  );
}
