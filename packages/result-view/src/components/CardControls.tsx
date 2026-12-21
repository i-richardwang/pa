import {
  describeFilter,
  agentHandoff,
  type CrystalDimensionOption,
  type ClockSpec,
  type OutputColumn,
  type ParamDef,
  type Scalar,
  type ViewFilter,
} from "@pa/kernel/protocol";
import {
  Check,
  ChevronDown,
  CircleDot,
  Layers,
  Plus,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useMemo, useState } from "react";
import { DEFAULT_TREND_SERIES, MAX_TREND_SERIES } from "../compiler/crystal_chart.ts";
import {
  CLOCK_PLACEHOLDER,
  clockValue,
  lastClockPoint,
  type ParsedInput,
  paramPlaceholder,
  parseClockText,
  parseParamText,
  TREND_MONTHS,
  trailingMonths,
  trendAnchor,
} from "../compiler/crystal_live.ts";
import { ActionButton } from "./ActionButton.tsx";

import { CardPopup, pill } from "./CardPopup.tsx";
import type { CrystalBoxCardProps } from "./CrystalBoxCard.tsx";

export function SeriesPicker({
  allSeries,
  selectedSeries,
  onChange,
}: {
  allSeries: readonly string[];
  selectedSeries: readonly string[];
  onChange: (next: string[] | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [keyword, setKeyword] = useState("");
  const selectedSet = new Set(selectedSeries);
  const needle = keyword.trim().toLowerCase();
  const visible = needle
    ? allSeries.filter((name) => name.toLowerCase().includes(needle))
    : allSeries;

  function toggle(name: string): void {
    if (selectedSet.has(name)) {
      if (selectedSeries.length <= 1) return;
      onChange(selectedSeries.filter((s) => s !== name));
    } else if (selectedSeries.length < MAX_TREND_SERIES) {
      onChange([...selectedSeries, name]);
    }
  }

  return (
    <CardPopup
      open={open}
      onOpenChange={setOpen}
      className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
      label="选择趋势对比项"
      trigger={
        <>
          <SlidersHorizontal className="size-3" />
          对比项 {selectedSeries.length}/{allSeries.length}
        </>
      }
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="font-book text-2xs text-primary">最多同时对比 {MAX_TREND_SERIES} 项</span>
        <button
          type="button"
          onClick={() => onChange(undefined)}
          className="cursor-pointer text-2xs text-interactive-base hover:underline pa-focus"
        >
          重置前 {DEFAULT_TREND_SERIES} 项
        </button>
      </div>
      <input
        type="search"
        aria-label="搜索对比项"
        value={keyword}
        onChange={(e) => setKeyword(e.target.value)}
        placeholder="搜索名称…"
        className="mb-2 w-full rounded-md border border-trans-10 bg-surface-secondary px-2 py-1 text-2xs text-primary outline-none placeholder:text-tertiary"
      />
      <div className="max-h-56 space-y-0.5 overflow-y-auto">
        {visible.map((name) => {
          const checked = selectedSet.has(name);
          const disabled =
            (!checked && selectedSeries.length >= MAX_TREND_SERIES) ||
            (checked && selectedSeries.length <= 1);
          return (
            <button
              key={name}
              type="button"
              aria-pressed={checked}
              disabled={disabled}
              onClick={() => toggle(name)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-2xs text-primary hover:bg-trans-5 disabled:cursor-default disabled:opacity-45 pa-focus"
            >
              <span
                aria-hidden="true"
                className={`grid size-3.5 shrink-0 place-items-center rounded-xs border ${
                  checked
                    ? "border-interactive-base bg-interactive-base text-surface-primary"
                    : "border-trans-20"
                }`}
              >
                {checked && <Check className="size-2.5" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </button>
          );
        })}
        {visible.length === 0 && (
          <p className="py-3 text-center text-2xs text-secondary">没有匹配项</p>
        )}
      </div>
    </CardPopup>
  );
}

function displayParam(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.join("、") : "整体";
  if (value === undefined || value === null) return "未设置";
  return String(value);
}

function Capsule({
  label,
  value,
  editValue = value,
  placeholder,
  disabled,
  parse,
  onSubmit,
}: {
  label: string;
  value: string;
  editValue?: string;
  placeholder?: string;
  disabled?: boolean;
  parse: (text: string) => ParsedInput<unknown>;
  onSubmit?: (value: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editValue);
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  if (editing && onSubmit && !disabled)
    return (
      <form
        className={`${pill} flex-wrap`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          const parsed = parse(draft);
          if (!parsed.ok) {
            setHint(parsed.hint);
            return;
          }
          setEditing(false);
          onSubmit(parsed.value);
        }}
      >
        <span>{label}</span>
        <input
          aria-label={label}
          aria-invalid={hint !== null}
          aria-describedby={hint ? hintId : undefined}
          value={draft}
          placeholder={placeholder}
          onChange={(event) => {
            setDraft(event.target.value);
            setHint(null);
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setEditing(false);
          }}
          className="w-28 bg-transparent text-primary outline-none placeholder:text-tertiary"
        />
        <button type="submit" className="cursor-pointer font-book text-interactive-base pa-focus">
          应用
        </button>
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="cursor-pointer text-secondary pa-focus"
        >
          取消
        </button>
        {hint && (
          <span id={hintId} role="alert" className="basis-full text-negative">
            {hint}
          </span>
        )}
      </form>
    );
  return (
    <button
      type="button"
      disabled={!onSubmit || disabled}
      onClick={() => {
        setDraft(editValue);
        setHint(null);
        setEditing(true);
      }}
      className={`${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default pa-focus`}
    >
      <span>{label}</span> <span className="text-primary tabular-nums">{value}</span>
    </button>
  );
}

const trendPill = `${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default disabled:opacity-50 pa-focus [&_svg]:size-3`;

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function resolveDimTitle(
  key: string,
  options: readonly CrystalDimensionOption[] | undefined,
  columns: readonly OutputColumn[],
): string {
  return (
    options?.find((d) => d.key === key)?.title ?? columns.find((c) => c.key === key)?.title ?? key
  );
}

function formatFilterChip(
  filter: ViewFilter,
  options: readonly CrystalDimensionOption[] | undefined,
  columns: readonly OutputColumn[],
): string {
  const title = resolveDimTitle(filter.column, options, columns);
  const fmtVal = (v: Scalar) =>
    v === null ? "空" : typeof v === "boolean" ? (v ? "是" : "否") : String(v);
  if (filter.op === "eq") return `${title}：${fmtVal(filter.value)}`;
  if (filter.op === "neq") return `${title} ≠ ${fmtVal(filter.value)}`;
  if (filter.op === "in") return `${title}：${filter.values.map(fmtVal).join("、")}`;
  return describeFilter(filter, title, fmtVal);
}

function DimensionCapsule({
  label,
  current,
  options,
  columns,
  disabled,
  onCommit,
}: {
  label: string;
  current: readonly string[];
  options: readonly CrystalDimensionOption[];
  columns: readonly OutputColumn[];
  disabled?: boolean;
  onCommit: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>([...current]);
  const [multiDirty, setMultiDirty] = useState(false);
  const displayValue =
    current.length === 0
      ? "整体"
      : current.map((key) => resolveDimTitle(key, options, columns)).join(" × ");

  function toggleOpen(next: boolean) {
    if (next) {
      setDraft([...current]);
      setMultiDirty(false);
    }
    setOpen(next);
  }
  function applySingle(next: string[]): void {
    setOpen(false);
    setMultiDirty(false);
    onCommit(next);
  }

  function toggleMulti(key: string): void {
    setMultiDirty(true);
    setDraft((prev) => {
      if (prev.includes(key)) return prev.filter((k) => k !== key);
      if (prev.length >= 3) return prev;
      return [...prev, key];
    });
  }

  return (
    <CardPopup
      open={open}
      onOpenChange={toggleOpen}
      disabled={disabled}
      className={`${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default pa-focus`}
      label="选择分组维度"
      trigger={
        <>
          <Layers className="size-3" />
          <span>{label}</span>
          <span className="text-primary">{displayValue}</span>
          <ChevronDown className={`size-3 transition-transform ${open ? "rotate-180" : ""}`} />
        </>
      }
    >
      <p className="px-2 pb-1.5 text-2xs text-tertiary">点名称立即切换，点右侧 + 可叠加二维透视</p>
      <button
        type="button"
        onClick={() => applySingle([])}
        className={`mb-1 flex w-full cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-left text-xs pa-focus ${
          current.length === 0 && !multiDirty
            ? "bg-surface-secondary font-book text-primary"
            : "text-secondary hover:bg-trans-5 hover:text-primary"
        }`}
      >
        <span>整体（不分组）</span>
        {current.length === 0 && !multiDirty && <Check className="size-3.5 text-positive" />}
      </button>
      <div className="max-h-56 space-y-0.5 overflow-y-auto border-trans-10 border-t pt-1">
        {options.map((opt) => {
          const idx = draft.indexOf(opt.key);
          const selected = idx >= 0;
          const isOnlyCurrent = !multiDirty && current.length === 1 && current[0] === opt.key;
          return (
            <div
              key={opt.key}
              className={`flex items-center gap-1 rounded-md pr-1 ${
                isOnlyCurrent || (multiDirty && selected)
                  ? "bg-surface-secondary"
                  : "hover:bg-trans-5"
              }`}
            >
              <button
                type="button"
                onClick={() => applySingle([opt.key])}
                className="flex min-w-0 flex-1 cursor-pointer items-center justify-between px-2 py-1.5 text-left text-xs text-primary pa-focus"
              >
                <span className="truncate">{opt.title}</span>
                {isOnlyCurrent && <Check className="size-3.5 shrink-0 text-positive" />}
              </button>
              <button
                type="button"
                aria-pressed={selected}
                aria-label={`叠加维度 ${opt.title}`}
                title={selected ? "取消叠加此维度" : "叠加为多维交叉"}
                onClick={() => toggleMulti(opt.key)}
                className={`grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm border text-2xs pa-focus ${
                  selected
                    ? "border-interactive-base bg-interactive-base text-surface-primary"
                    : "border-trans-15 text-secondary hover:border-trans-20 hover:text-primary"
                }`}
              >
                {selected ? idx + 1 : <Plus className="size-3" />}
              </button>
            </div>
          );
        })}
      </div>
      {multiDirty && (
        <div className="mt-2 flex items-center justify-between gap-2 border-trans-10 border-t pt-2">
          <span className="text-2xs text-secondary">
            {draft.length === 0 ? "整体" : `已选 ${draft.length} 个维度`}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setMultiDirty(false);
              }}
              className="cursor-pointer px-1.5 py-0.5 text-2xs text-secondary hover:text-primary pa-focus"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => applySingle(draft)}
              className="cursor-pointer rounded-md bg-interactive-base px-2.5 py-1 font-book text-2xs text-surface-primary pa-focus"
            >
              应用
            </button>
          </div>
        </div>
      )}
    </CardPopup>
  );
}

/** Clock, one-click trend expansion, Chinese dimension picker, filter pills and scalar params. */
export function CardControls({
  payload,
  busy,
  dimensionOptions,
  onEditGroupBy,
  activeFilters,
  onRemoveFilter,
  clockControl,
  onEditParam,
  onEditClock,
  onAskAgent,
}: Pick<
  CrystalBoxCardProps,
  | "payload"
  | "busy"
  | "dimensionOptions"
  | "onEditGroupBy"
  | "activeFilters"
  | "onRemoveFilter"
  | "clockControl"
  | "onEditParam"
  | "onEditClock"
  | "onAskAgent"
>) {
  const anchor = trendAnchor(payload);
  const collapsible = payload.clock.kind === "range" || payload.clock.kind === "series";
  const lastPoint = lastClockPoint(payload);
  const dimParam = payload.param_defs.find((def) => def.type === "dimensions");
  const currentGroupBy = useMemo(() => {
    if (payload.view_spec?.group_by !== undefined) return payload.view_spec.group_by;
    if (dimParam) return asStringArray(payload.params[dimParam.name] ?? dimParam.default);
    return payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
  }, [payload.view_spec?.group_by, dimParam, payload.params, payload.columns]);
  const commitGroupBy =
    onEditGroupBy ??
    (dimParam && onEditParam ? (next: string[]) => onEditParam(dimParam.name, next) : undefined);
  const showRichDimensionPicker = Boolean(
    commitGroupBy && dimensionOptions && dimensionOptions.length > 0,
  );
  const filters = activeFilters ?? payload.view_spec?.filters ?? [];
  const otherParams = showRichDimensionPicker
    ? payload.param_defs.filter((def) => def.name !== dimParam?.name)
    : payload.param_defs;

  return (
    <div data-capsules="live" className="flex flex-wrap items-center gap-1.5">
      {clockControl ?? (
        <Capsule
          label="观察时点"
          value={clockValue(payload)}
          editValue={lastPoint ?? ""}
          placeholder={CLOCK_PLACEHOLDER}
          disabled={busy}
          parse={parseClockText}
          onSubmit={onEditClock ? (clock) => onEditClock(clock as ClockSpec) : undefined}
        />
      )}
      {!clockControl &&
        onEditClock &&
        anchor &&
        TREND_MONTHS.map((months) => (
          <button
            key={months}
            type="button"
            disabled={busy}
            onClick={() => onEditClock(trailingMonths(anchor, months))}
            className={trendPill}
          >
            <TrendingUp />近 {months} 月趋势
          </button>
        ))}
      {!clockControl && onEditClock && collapsible && lastPoint && (
        <button
          type="button"
          disabled={busy}
          onClick={() => onEditClock({ kind: "point", at: lastPoint })}
          className={trendPill}
        >
          <CircleDot />
          切回单点
        </button>
      )}
      {showRichDimensionPicker && commitGroupBy && dimensionOptions && (
        <DimensionCapsule
          label={dimParam?.title ?? "分组维度"}
          current={currentGroupBy}
          options={dimensionOptions}
          columns={payload.columns}
          disabled={busy}
          onCommit={commitGroupBy}
        />
      )}
      {otherParams.map((def: ParamDef) => {
        const current = payload.params[def.name] ?? def.default;
        const display =
          def.type === "dimensions"
            ? asStringArray(current).length
              ? asStringArray(current)
                  .map((k) => resolveDimTitle(k, dimensionOptions, payload.columns))
                  .join(" × ")
              : "整体"
            : displayParam(current);
        return (
          <Capsule
            key={def.name}
            label={def.title}
            value={display}
            editValue={Array.isArray(current) ? current.join(", ") : undefined}
            placeholder={paramPlaceholder(def)}
            disabled={busy}
            parse={(text) => parseParamText(def, text)}
            onSubmit={onEditParam ? (value) => onEditParam(def.name, value) : undefined}
          />
        );
      })}
      {filters.map((filter, index) => (
        <span
          key={`${filter.column}:${filter.op}:${JSON.stringify(filter)}`}
          data-filter-chip={filter.column}
          className={`${pill} bg-surface-secondary text-primary`}
        >
          <span>{formatFilterChip(filter, dimensionOptions, payload.columns)}</span>
          {onRemoveFilter && (
            <button
              type="button"
              disabled={busy}
              aria-label={`移除筛选 ${resolveDimTitle(filter.column, dimensionOptions, payload.columns)}`}
              onClick={() => onRemoveFilter(index)}
              className="cursor-pointer rounded-xs text-secondary hover:text-primary pa-focus"
            >
              <X className="size-3" />
            </button>
          )}
        </span>
      ))}
      {onAskAgent && (
        <span className="ml-auto">
          <ActionButton onClick={() => onAskAgent(agentHandoff(payload))} disabled={busy}>
            <Sparkles />让 Agent 调整
          </ActionButton>
        </span>
      )}
    </div>
  );
}
