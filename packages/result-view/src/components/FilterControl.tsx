import { useRowFocus } from "./use_panel_navigation.ts";
import { readerError } from "./reader_error.ts";
import {
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  filterFieldTitle,
  resultFilters,
  type FilterValue,
  scalarLabel,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CardHost } from "../card_host.ts";
import {
  buildFilter,
  columnTitle,
  FILTER_BOUND_HINT,
  FILTER_VALUE_HINT,
  type FilterMode,
  filterMode,
  filterModes,
  filterValues,
  isMembershipMode,
  isRangeMode,
  parseFilterValue,
  parseFilterValues,
} from "../view_edit.ts";
import {
  CheckRow,
  chip,
  conditionFrame,
  ClearCondition,
  ControlPopup,
  field,
  ListNote,
  menuItem,
  PanelBack,
  PopupFooter,
  primaryButton,
  quietButton,
  SearchField,
  Segmented,
} from "./control_kit.tsx";
import type { ControlProps, PanelProps } from "./controls/control_props.ts";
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
    void (async () => {
      try {
        const { values, truncated } = await list(column, controller.signal);
        if (!controller.signal.aborted)
          setFetched({
            column,
            values: values.filter((v) => v !== null),
            error: null,
            partial: truncated,
          });
      } catch (error) {
        if (!controller.signal.aborted)
          setFetched({
            column,
            values: [],
            error: readerError(error, "无法读取可选取值"),
            partial: true,
          });
      }
    })();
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
  const known = (host.dimensions ?? payload.controls?.dimensions)?.find((d) => d.key === column);
  const fact = payload.run_facts.view_filters.find(({ filter }) => filter.column === column);
  const title =
    fact?.title ?? known?.title ?? columnTitle(column, host.dimensions, payload.columns);
  if (known) return { ...known, title, value_unit: fact?.value_unit ?? known.value_unit };
  return {
    key: column,
    title,
    value_unit: fact?.value_unit,
    scalar:
      fact?.value_unit || typeof sample === "number"
        ? "number"
        : typeof sample === "boolean"
          ? "boolean"
          : "string",
    groupable: false,
  };
}

/** Two steps in one popup: pick a column, then say which of its values to keep. */
export function FilterEditor({
  payload,
  host,
  initial,
  applyLabel,
  onApply,
  onCancel,
  onCompareAll,
  navigation,
}: {
  navigation?: ReactNode;
  payload: CrystalBoxPayload;
  host: CardHost;
  initial?: ViewFilter;
  applyLabel: string;
  onApply: (filter: ViewFilter) => void;
  onCancel: () => void;
  onCompareAll?: (column: string) => void;
}) {
  const { rowRef, restore } = useRowFocus();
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
    const options = host.dimensions ?? payload.controls?.dimensions ?? [];
    const needle = search.trim().toLowerCase();
    const shown = options.filter((d) =>
      `${filterFieldTitle(d)} ${d.key}`.toLowerCase().includes(needle),
    );
    return (
      <div className="flex flex-col gap-1">
        {navigation}
        {(!navigation || initial || onCompareAll) && (
          <p className="px-2 pb-1 font-book text-2xs text-secondary">
            {onCompareAll && payload.view_spec.filters?.length
              ? "选择对照要替换的列，保留其他列的筛选"
              : "选择要筛选的列"}
          </p>
        )}
        {options.length > 8 && <SearchField label="搜索列" value={search} onChange={setSearch} />}
        <div data-searchable={options.length > 8 || undefined} className="space-y-0.5">
          {shown.map((option) => (
            <button
              key={option.key}
              ref={rowRef(option.key)}
              type="button"
              className={menuItem}
              onClick={() => {
                if (initial) restore("back");
                setDimension(option);
                setSearch("");
                if (!onCompareAll) return;
                const current = payload.view_spec.filters?.filter((f) => f.column === option.key);
                if (current?.length !== 1) return;
                const prior = current[0]!;
                const values = filterValues(prior);
                setMode(filterMode(prior));
                setPicked(values);
                setText(values.map(scalarLabel).join(", "));
              }}
            >
              <span className="wrap-anywhere">{filterFieldTitle(option)}</span>
              <ChevronRight className="size-3.5 shrink-0 text-tertiary" />
            </button>
          ))}
          {shown.length === 0 && <ListNote>{needle ? "没有匹配的列" : "没有可筛选的列"}</ListNote>}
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
  const title = filterFieldTitle(dimension);
  const changeField = () => {
    restore(dimension.key);
    setDimension(undefined);
    setPicked([]);
    setText("");
    setUnlisted("");
    setSearch("");
    setMode("include");
  };
  const valueLabel = isRangeMode(mode) ? `${title}边界` : `${title}取值`;

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (filter) onApply(filter);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          {initial ? (
            <>
              {navigation}
              <button
                type="button"
                ref={rowRef("back")}
                aria-label={`更换筛选字段，当前为${title}`}
                className={`${quietButton} inline-flex min-w-0 items-center gap-1 text-primary`}
                onClick={changeField}
              >
                <span className="wrap-anywhere">{title}</span>
                <ChevronDown className="size-3 shrink-0" />
              </button>
            </>
          ) : (
            <PanelBack label="筛选字段" title={title} onBack={changeField} />
          )}
        </div>
        {list && (picked.length > 0 || unlisted) && (
          <button
            type="button"
            className={`${quietButton} shrink-0`}
            onClick={() => {
              setPicked([]);
              setUnlisted("");
            }}
          >
            清空选择
          </button>
        )}
      </div>
      {onCompareAll && payload.view_spec.filters?.some((f) => f.column === dimension.key) && (
        <button type="button" className={menuItem} onClick={() => onCompareAll(dimension.key)}>
          对照侧不限{title}
        </button>
      )}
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
      {list ? (
        <>
          {list.error && (
            <p role="alert" className="py-1 text-2xs text-negative">
              {list.error}
            </p>
          )}
          {list.values === null ? (
            <LoadingMark label="正在读取筛选选项" className="py-6" />
          ) : (
            <div data-searchable={rows.length > 8 || undefined} className="space-y-0.5">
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
              {!visible.length && !list.error && (
                <ListNote>{needle ? "没有匹配的取值" : "暂无可选取值"}</ListNote>
              )}
            </div>
          )}
          {list.partial && (
            <label className="grid gap-1 text-2xs text-secondary">
              {list.error ? "直接输入取值" : `仅列出前 ${list.values?.length} 项，其余可直接输入`}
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
        <fieldset aria-label={valueLabel} className="space-y-0.5 m-0 border-0 p-0">
          {bounds.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === bound}
              className={menuItem}
              onClick={() => setPicked([value])}
            >
              <span className="truncate">{value}</span>
              {value === bound && <Check className="size-3.5 shrink-0 text-blue-base" />}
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
      <PopupFooter
        note={
          list && values.length > 0
            ? `${mode === "exclude" ? "排除" : "只看"} ${values.length} 项`
            : dimension.scalar === "number"
              ? "汇总前按明细筛选"
              : undefined
        }
      >
        <button type="button" className={quietButton} onClick={onCancel}>
          取消
        </button>
        <button type="submit" className={primaryButton} disabled={!filter}>
          {applyLabel}
        </button>
      </PopupFooter>
    </form>
  );
}

function FilterChip({
  payload,
  host,
  index,
  entry: { filter, title, label },
}: ControlProps & { index: number; entry: ReturnType<typeof resultFilters>[number] }) {
  const [open, setOpen] = useState(false);
  const filters = payload.view_spec.filters;
  const edit = filters && host.edit;
  if (!edit)
    return (
      <span data-filter-chip={filter.column} className={chip} title={label}>
        <span className="wrap-anywhere text-primary">{label}</span>
      </span>
    );
  return (
    <span
      data-filter-chip={filter.column}
      title={label}
      className={`inline-flex max-w-full items-center rounded-md ${conditionFrame}`}
    >
      <ControlPopup
        plain
        label="筛选"
        hideLabel
        value={label}
        popupLabel={`编辑筛选 ${title}`}
        open={open}
        onOpenChange={setOpen}
        disabled={host.busy}
      >
        {(navigation) => (
          <FilterEditor
            navigation={navigation}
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
        )}
      </ControlPopup>
      <ClearCondition
        disabled={host.busy}
        label={`移除筛选 ${title}`}
        onClear={() => edit({ filters: filters.filter((_, i) => i !== index) })}
      />
    </span>
  );
}

/** The view's filters, each as a chip that edits it. */
export function FilterChips(props: ControlProps) {
  const counts = new Map<string, number>();
  return resultFilters(props.payload, props.host.dimensions).map((entry, index) => {
    // Editing a value should keep the trigger that receives focus after recomputation.
    const { column } = entry.filter;
    const count = counts.get(column) ?? 0;
    counts.set(column, count + 1);
    return <FilterChip key={`${column}:${count}`} {...props} entry={entry} index={index} />;
  });
}

/** Adds one filter to those the view has. */
export function FilterPanel({ payload, host, edit, navigation, close }: PanelProps) {
  return (
    <FilterEditor
      payload={payload}
      host={host}
      applyLabel="应用筛选"
      navigation={navigation}
      onCancel={close}
      onApply={(next) => {
        close();
        edit({ filters: [...(payload.view_spec.filters ?? []), next] });
      }}
    />
  );
}
