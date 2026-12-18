import {
  agentHandoff,
  type BaselineComparison,
  type CaliberFormulaRef,
  type CaliberCard,
  type ClockSpec,
  type CrystalAgentHandoff,
  type CrystalBoxPayload,
  type KernelCell,
  type OutputColumn,
  type ParamDef,
  type Scalar,
  TRUST_BADGE_LABEL,
  type TrustBadge,
} from "@pa/kernel/protocol";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronDown,
  CircleDot,
  Download,
  GitCompareArrows,
  Maximize2,
  Minimize2,
  Sparkles,
  Table2,
  TrendingUp,
  X,
} from "lucide-react";
import { type FormEvent, type KeyboardEvent, useId, useMemo, useState } from "react";
import { compileCrystalChart } from "../compiler/crystal_chart.ts";
import {
  CLOCK_PLACEHOLDER,
  clockValue,
  formatDelta,
  lastClockPoint,
  type ParsedInput,
  paramPlaceholder,
  parseClockText,
  parseParamText,
  TREND_MONTHS,
  trailingMonths,
  trendAnchor,
} from "../compiler/crystal_live.ts";
import { cellLabel } from "../compiler/format.ts";
import { ActionButton } from "./ActionButton.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { IconButton } from "./IconButton.tsx";
import { LoadingMark } from "./LoadingMark.tsx";

export type { CrystalAgentHandoff };
export type CrystalDrillCell = { coordinates: Record<string, Scalar>; clockLabel?: string };

export interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onDrilldown?: (cell: CrystalDrillCell) => void;
  onEditParam?: (name: string, value: unknown) => void;
  onEditClock?: (clock: ClockSpec) => void;
  /** A host request for this card is in flight; the current result stays on screen. */
  busy?: boolean;
  actionError?: string | null;
  onDismissActionError?: () => void;
  actionNotice?: string | null;
  baseline?: BaselineComparison | null;
  baselineLoading?: boolean;
  baselineError?: string | null;
  /** Toggles the certified-baseline comparison of a derived card. */
  onCompareBaseline?: () => void;
  onAskAgent?: (context: CrystalAgentHandoff) => void;
  onExportCsv?: () => void;
}

const TRUST: Record<TrustBadge, { label: string; dot: string; tone: string }> = {
  certified: { label: TRUST_BADGE_LABEL.certified, dot: "bg-positive", tone: "text-primary" },
  derived: { label: TRUST_BADGE_LABEL.derived, dot: "bg-blue-base", tone: "text-blue-strong" },
  draft: { label: TRUST_BADGE_LABEL.draft, dot: "bg-yellow-base", tone: "text-yellow-strong" },
};
const SUPPRESSED_TITLE = "样本量低于匿名保护阈值，已隐藏";
const GRAIN_LABEL = { week: "按周", month: "按月", quarter: "按季", year: "按年" } as const;
const pill =
  "inline-flex items-center gap-1 rounded-full border border-trans-10 px-2 py-0.5 text-2xs text-secondary";

export function clockSummary(clock: ClockSpec, points: string[]): string {
  switch (clock.kind) {
    case "point":
      return `观察时点 ${clock.at}`;
    case "latest":
      return points[0] ? `最新观察时点 ${points[0]}` : "最新观察时点";
    case "series":
      return clock.points.length > 3
        ? `观察时点 ${clock.points[0]} … ${clock.points.at(-1)}（${clock.points.length} 个）`
        : `观察时点 ${clock.points.join("、")}`;
    case "range":
      return `${clock.from} 至 ${clock.to}（${GRAIN_LABEL[clock.grain]}）`;
  }
}

export function formatKernelValue(
  value: Scalar,
  column: Pick<OutputColumn, "scalar" | "quantity">,
) {
  if (value === null) return cellLabel(null);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "number") return value;
  if (column.quantity === "rate")
    return `${(value * 100).toLocaleString("zh-CN", { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString("zh-CN", { maximumFractionDigits: Number.isInteger(value) ? 0 : 2 });
}

function TrustHeader({
  payload,
  fullscreen,
  onToggleFullscreen,
  busy,
  onExportCsv,
}: Pick<
  CrystalBoxCardProps,
  "payload" | "fullscreen" | "onToggleFullscreen" | "busy" | "onExportCsv"
>) {
  const trust = TRUST[payload.trust_badge];
  return (
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <span
          data-trust={payload.trust_badge}
          className={`inline-flex items-center gap-1.5 font-book text-2xs ${trust.tone}`}
        >
          <span aria-hidden="true" className={`size-2 rounded-full ${trust.dot}`} />
          {trust.label}
          {payload.trust_badge === "certified" && !payload.view_spec && (
            <span className="text-secondary tabular-nums">v{payload.unit_version}</span>
          )}
        </span>
        <h2 className="truncate font-medium text-base text-primary">{payload.title}</h2>
        {payload.description && <p className="text-secondary text-xs">{payload.description}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {busy && (
          <span role="status" className="inline-flex items-center gap-1 text-secondary text-2xs">
            <LoadingMark size="small" decorative className="w-auto" />
            正在重算…
          </span>
        )}
        <span className="text-secondary text-2xs tabular-nums">
          {clockSummary(payload.clock, payload.meta.clock_points)}
        </span>
        {onExportCsv && (
          <ActionButton onClick={onExportCsv} disabled={busy}>
            <Download />
            导出 CSV
          </ActionButton>
        )}
        {onToggleFullscreen && (
          <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
      </div>
    </header>
  );
}

const textButton =
  "inline-flex shrink-0 cursor-pointer items-center gap-1 font-book pa-focus disabled:cursor-default disabled:opacity-50";

function DiffBanner({
  diff,
  baselineOpen,
  baselinePanelId,
  busy,
  onCompareBaseline,
}: {
  diff: CrystalBoxPayload["diff"];
  baselineOpen: boolean;
  baselinePanelId: string;
  busy?: boolean;
  onCompareBaseline?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const changes = diff?.changed ? diff.changes : [];
  return (
    <section className="rounded-lg bg-blue-weaker px-3 py-2 text-blue-strong text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0">{diff?.changed ? diff.summary : "基于官方口径派生"}</p>
        <div className="flex shrink-0 items-center gap-3">
          {changes.length > 0 && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
              className={textButton}
            >
              查看变更（{changes.length}）
              <ChevronDown
                className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`}
              />
            </button>
          )}
          {onCompareBaseline && (
            <button
              type="button"
              aria-expanded={baselineOpen}
              aria-controls={baselinePanelId}
              disabled={busy}
              onClick={onCompareBaseline}
              className={textButton}
            >
              <GitCompareArrows className="size-3.5" />
              {baselineOpen ? "收起官方基线" : "对比官方基线"}
            </button>
          )}
        </div>
      </div>
      {open && (
        <ul id={id} className="mt-2 space-y-1">
          {changes.map((c) => (
            <li key={`${c.node_id}|${c.description}`} data-change={c.change}>
              {c.description}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function keyLabel(
  keys: Record<string, Scalar>,
  columns: readonly OutputColumn[],
): string | undefined {
  const parts = columns.flatMap((c) =>
    Object.hasOwn(keys, c.key) ? [formatKernelValue(keys[c.key] ?? null, c)] : [],
  );
  return parts.length ? parts.join(" · ") : undefined;
}

function BaselinePanel({
  id,
  payload,
  baseline,
  loading,
  error,
}: {
  id: string;
  payload: CrystalBoxPayload;
  baseline?: BaselineComparison | null;
  loading?: boolean;
  error?: string | null;
}) {
  const columns = new Map(payload.columns.map((c) => [c.key, c]));
  const keyed = payload.columns.some((c) => c.role !== "measure");
  return (
    <section
      id={id}
      aria-label="官方基线对比"
      data-baseline="panel"
      className="space-y-2 rounded-lg border border-trans-10 px-3 py-2 text-xs"
    >
      {baseline && (
        <p className="flex flex-wrap items-center gap-x-1.5 text-secondary">
          <span aria-hidden="true" className="size-2 rounded-full bg-positive" />
          <span className="text-primary">
            官方 v{baseline.parent.version}《{baseline.parent.title}》
          </span>
          <span>对比</span>
          <span aria-hidden="true" className="size-2 rounded-full bg-blue-base" />
          <span className="text-primary">当前派生</span>
        </p>
      )}
      {loading && (
        <p role="status" className="text-secondary">
          正在运行官方基线…
        </p>
      )}
      {error && (
        <p role="alert" className="text-negative">
          {error}
        </p>
      )}
      {baseline && baseline.deltas.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <table className="w-full border-collapse tabular-nums">
            <thead className="text-secondary">
              <tr>
                {keyed && <th className="py-1 pr-3 text-left font-book">分组</th>}
                <th className="py-1 pr-3 text-left font-book">指标</th>
                <th className="py-1 pr-3 text-right font-book">官方</th>
                <th className="py-1 pr-3 text-right font-book">当前派生</th>
                <th className="py-1 pr-3 text-right font-book">差值</th>
                <th className="py-1 text-right font-book">变化</th>
              </tr>
            </thead>
            <tbody>
              {baseline.deltas.map((d) => {
                const column = columns.get(d.measure_key) ?? {
                  scalar: "number" as const,
                  quantity: d.quantity,
                };
                const delta = formatDelta(d);
                const group = keyLabel(d.key_values, payload.columns);
                return (
                  <tr
                    key={`${JSON.stringify(d.key_values)}|${d.measure_key}`}
                    data-delta={d.measure_key}
                    className="border-trans-10 border-t text-primary"
                  >
                    {keyed && <td className="py-1 pr-3">{cellLabel(group)}</td>}
                    <td className="py-1 pr-3">{d.measure_title}</td>
                    <td className="py-1 pr-3 text-right">
                      {formatKernelValue(d.baseline_value, column)}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      {formatKernelValue(d.derived_value, column)}
                    </td>
                    <td className="py-1 pr-3 text-right font-book">{delta.diff}</td>
                    <td className="py-1 text-right text-secondary">{cellLabel(delta.change)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {baseline && baseline.deltas.length === 0 && baseline.suppressed_delta_count === 0 && (
        <p className="text-secondary">派生结果与官方基线的分组维度不同，无法逐项对齐差值。</p>
      )}
      {baseline && baseline.suppressed_delta_count > 0 && (
        <p data-baseline="suppressed" className="text-secondary">
          另有 {baseline.suppressed_delta_count} 个单元格因最小样本量保护未计算差值。
        </p>
      )}
    </section>
  );
}

function GovernanceStrip({ payload }: { payload: CrystalBoxPayload }) {
  const marks = Object.entries(payload.narrative.effective_dates).flatMap(([key, value]) => {
    const source = /^「(.+)」数据截至$/.exec(key)?.[1];
    return source ? [`${source} ${value}`] : [];
  });
  const watermarks = marks.length
    ? marks
    : Object.entries(payload.effective_watermarks).map(([k, v]) => `${k} ${v}`);
  const suppressed = payload.meta.suppressed_cell_count;
  const censored = payload.meta.censored_counts.reduce((n, c) => n + (c.count ?? 0), 0);
  const censorHidden = payload.meta.censored_counts.some((c) => c.suppressed);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={pill}>
        数据水位：{cellLabel(watermarks.join("；"))} · 版本 {payload.publication_version}
      </span>
      {suppressed > 0 && (
        <span className={pill} data-governance="suppressed">
          已按最小样本量隐藏 {suppressed} 个单元格
        </span>
      )}
      {censored > 0 && (
        <span className={pill} data-governance="censored">
          已排除 {censored} 条未满观察窗样本
        </span>
      )}
      {censorHidden && (
        <span className={pill} data-governance="censored">
          少于最小样本量的未满观察窗样本数已隐藏
        </span>
      )}
    </div>
  );
}

function ValueCell({
  cell,
  column,
  onDrill,
}: {
  cell: KernelCell | undefined;
  column: OutputColumn;
  onDrill?: () => void;
}) {
  if (cell?.suppressed)
    return (
      <span title={SUPPRESSED_TITLE} data-suppressed="true" className="text-tertiary">
        —
      </span>
    );
  const text = formatKernelValue(cell?.value ?? null, column);
  if (!onDrill || cell?.value === null || cell?.value === undefined)
    return <span className={cell?.value === null ? "text-tertiary" : undefined}>{text}</span>;
  return (
    <button
      type="button"
      onClick={onDrill}
      title="查看构成记录"
      className="cursor-pointer rounded-xs text-interactive-base underline-offset-2 hover:underline pa-focus"
    >
      {text}
    </button>
  );
}

/** Cell coordinates keyed by the kernel's drilldown dimensions, not every dimension column. */
function drillCell(row: Record<string, KernelCell>, payload: CrystalBoxPayload): CrystalDrillCell {
  const columns: OutputColumn[] = payload.columns;
  const dims = new Set(
    payload.drilldown_dimensions ?? columns.filter((c) => c.role === "dimension").map((c) => c.key),
  );
  const coordinates: Record<string, Scalar> = {};
  let clockLabel: string | undefined;
  for (const c of columns) {
    const value = row[c.key]?.value ?? null;
    if (dims.has(c.key)) coordinates[c.key] = value;
    else if (c.role === "clock" && typeof value === "string") clockLabel = value;
  }
  return clockLabel === undefined ? { coordinates } : { coordinates, clockLabel };
}

function KpiStage({
  payload,
  onDrill,
}: {
  payload: CrystalBoxPayload;
  onDrill?: (cell: CrystalDrillCell) => void;
}) {
  const row = payload.rows[0] ?? {};
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
      {payload.columns.map((c) => (
        <div key={c.key} className="rounded-lg border border-trans-10 px-3 py-2">
          <div className="text-secondary text-2xs">{c.title}</div>
          <div className="font-book text-2xl text-primary tabular-nums">
            <ValueCell
              cell={row[c.key]}
              column={c}
              onDrill={onDrill ? () => onDrill(drillCell(row, payload)) : undefined}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

type Sort = { key: string; direction: "asc" | "desc" } | null;

function compareCells(a: Scalar, b: Scalar, orderedValues?: readonly string[]): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (orderedValues?.length && typeof a === "string" && typeof b === "string") {
    const ia = orderedValues.indexOf(a);
    const ib = orderedValues.indexOf(b);
    if (ia >= 0 || ib >= 0) {
      const ra = ia >= 0 ? ia : orderedValues.length;
      const rb = ib >= 0 ? ib : orderedValues.length;
      if (ra !== rb) return ra - rb;
    }
  }
  return String(a).localeCompare(String(b), "zh-CN");
}

function TableStage({
  payload,
  onDrill,
}: {
  payload: CrystalBoxPayload;
  onDrill?: (cell: CrystalDrillCell) => void;
}) {
  const [sort, setSort] = useState<Sort>(null);
  const rows = useMemo(() => {
    const entries = payload.rows.map((row, position) => ({ row, position }));
    if (!sort) return entries;
    const orderedValues = payload.columns.find((c) => c.key === sort.key)?.ordered_values;
    const factor = sort.direction === "asc" ? 1 : -1;
    return entries.toSorted(
      (a, b) =>
        factor *
        compareCells(a.row[sort.key]?.value ?? null, b.row[sort.key]?.value ?? null, orderedValues),
    );
  }, [payload.columns, payload.rows, sort]);
  const toggle = (key: string) =>
    setSort((s) =>
      s?.key !== key
        ? { key, direction: "desc" }
        : s.direction === "desc"
          ? { key, direction: "asc" }
          : null,
    );
  return (
    <div className="max-h-[28rem] overflow-auto rounded-lg border border-trans-10">
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead className="sticky top-0 bg-surface-secondary">
          <tr>
            {payload.columns.map((c) => {
              const numeric = c.role === "measure";
              const active = sort?.key === c.key ? sort.direction : undefined;
              return (
                <th
                  key={c.key}
                  aria-sort={
                    active === "asc" ? "ascending" : active === "desc" ? "descending" : undefined
                  }
                  className={`px-3 py-2 font-book text-secondary ${numeric ? "text-right" : "text-left"}`}
                >
                  <button
                    type="button"
                    onClick={() => toggle(c.key)}
                    className="inline-flex cursor-pointer items-center gap-1 pa-focus"
                  >
                    {c.title}
                    {active === "asc" && <ArrowUp className="size-3" />}
                    {active === "desc" && <ArrowDown className="size-3" />}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, position }) => (
            <tr key={position} className="border-trans-10 border-t">
              {payload.columns.map((c) => (
                <td
                  key={c.key}
                  className={`px-3 py-1.5 text-primary ${c.role === "measure" ? "text-right" : "text-left"}`}
                >
                  <ValueCell
                    cell={row[c.key]}
                    column={c}
                    onDrill={
                      onDrill && c.role === "measure"
                        ? () => onDrill(drillCell(row, payload))
                        : undefined
                    }
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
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

/** Clock, one-click trend expansion and parameter capsules, edited in place without an agent. */
function CapsuleBar({
  payload,
  busy,
  onEditParam,
  onEditClock,
  onAskAgent,
}: Pick<CrystalBoxCardProps, "payload" | "busy" | "onEditParam" | "onEditClock" | "onAskAgent">) {
  const anchor = trendAnchor(payload);
  const collapsible = payload.clock.kind === "range" || payload.clock.kind === "series";
  const lastPoint = lastClockPoint(payload);
  return (
    <div data-capsules="live" className="flex flex-wrap items-center gap-1.5">
      <Capsule
        label="观察时点"
        value={clockValue(payload)}
        editValue={lastPoint ?? ""}
        placeholder={CLOCK_PLACEHOLDER}
        disabled={busy}
        parse={parseClockText}
        onSubmit={onEditClock ? (clock) => onEditClock(clock as ClockSpec) : undefined}
      />
      {onEditClock &&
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
      {onEditClock && collapsible && lastPoint && (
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
      {payload.param_defs.map((def: ParamDef) => {
        const current = payload.params[def.name] ?? def.default;
        return (
          <Capsule
            key={def.name}
            label={def.title}
            value={displayParam(current)}
            editValue={Array.isArray(current) ? current.join(", ") : undefined}
            placeholder={paramPlaceholder(def)}
            disabled={busy}
            parse={(text) => parseParamText(def, text)}
            onSubmit={onEditParam ? (value) => onEditParam(def.name, value) : undefined}
          />
        );
      })}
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

function caliberMeta(item: { source?: string; time_window?: string; org_context?: string }) {
  return [item.source, item.time_window, item.org_context].filter(Boolean).join(" · ");
}

function FormulaRef({ item }: { item: CaliberFormulaRef }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const meta = caliberMeta(item);
  return (
    <div className="min-w-0">
      <button
        type="button"
        className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <span aria-hidden="true" className={`size-1.5 rounded-full ${TRUST[item.status].dot}`} />
        {item.title}
        <ChevronDown className={open ? "size-3 rotate-180" : "size-3"} />
      </button>
      {open && (
        <div id={id} className="mt-1 space-y-1 border-trans-10 border-l pl-3">
          <p className="text-primary">
            <span className="mr-1.5 font-mono text-2xs text-secondary">v{item.version}</span>
            {item.summary}
          </p>
          {meta && <p className="text-2xs text-secondary">{meta}</p>}
          {item.children?.map((child) => (
            <FormulaRef key={`${child.unit_id}@${child.version}:${child.summary}`} item={child} />
          ))}
        </div>
      )}
    </div>
  );
}

function ReaderCaliber({ caliber }: { caliber: CaliberCard }) {
  return (
    <>
      {caliber.diff_highlight && (
        <p className="rounded-lg bg-blue-weaker px-3 py-2 text-blue-strong">
          {caliber.diff_highlight}
        </p>
      )}
      {caliber.metrics.length > 0 && (
        <section className="space-y-2.5">
          <h4 className="font-book text-primary">指标公式</h4>
          {caliber.metrics.map((metric) => {
            const origin = [metric.source, metric.time_window].filter(Boolean).join(" · ");
            return (
              <div key={metric.key} className="space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-book text-primary">{metric.title}</span>
                  {origin && <span className="text-2xs text-secondary">{origin}</span>}
                  {metric.org_context && <span className={pill}>{metric.org_context}</span>}
                </div>
                <p>{metric.formula}</p>
                {metric.refs.length > 0 && (
                  <div className="flex flex-wrap items-start gap-1">
                    {metric.refs.map((item) => (
                      <FormulaRef
                        key={`${item.unit_id}@${item.version}:${item.summary}`}
                        item={item}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}
      {!!caliber.exploration_stages?.length && (
        <section className="space-y-1.5">
          <h4 className="font-book text-primary">探索过程</h4>
          {caliber.exploration_stages.map(({ stage, detail }) => (
            <p key={stage + detail}>
              <span className={`${pill} mr-2`}>{stage}</span>
              {detail}
            </p>
          ))}
        </section>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
        {caliber.scope.length > 0 && (
          <>
            <dt>统计范围</dt>
            <dd>{caliber.scope.join("、")}</dd>
          </>
        )}
        {caliber.filters.length > 0 && (
          <>
            <dt>当前筛选</dt>
            <dd>{caliber.filters.join("、")}</dd>
          </>
        )}
        <dt>时间与归属</dt>
        <dd>{caliber.time_and_org}</dd>
      </dl>
      {caliber.notices.length > 0 && (
        <section className="rounded-lg bg-surface-secondary p-2">
          <h4 className="font-book text-primary">治理提醒</h4>
          {caliber.notices.map((notice) => (
            <p key={notice}>{notice}</p>
          ))}
        </section>
      )}
    </>
  );
}

function CaliberDrawer({ payload }: Pick<CrystalBoxCardProps, "payload">) {
  const [open, setOpen] = useState(false);
  const [expertOpen, setExpertOpen] = useState(false);
  const expertId = useId();
  const [recipeOpen, setRecipeOpen] = useState(false);
  const id = useId();
  const recipeId = useId();
  const numberedSteps = useMemo(() => {
    const counts = new Map<string, number>();
    return payload.narrative.steps.map((text) => {
      const seen = (counts.get(text) ?? 0) + 1;
      counts.set(text, seen);
      return { key: `${text}#${seen}`, text };
    });
  }, [payload.narrative.steps]);
  const recipeJson = useMemo(
    () => (open && expertOpen && recipeOpen ? JSON.stringify(payload.hybrid_unit, null, 2) : ""),
    [payload.hybrid_unit, open, expertOpen, recipeOpen],
  );
  return (
    <section className="border-trans-10 border-t pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="inline-flex cursor-pointer items-center gap-1.5 font-book text-primary text-xs pa-focus"
      >
        口径说明
        <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={id} className="space-y-3 pt-2 text-secondary text-xs leading-relaxed">
          <ReaderCaliber caliber={payload.narrative.caliber} />
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1 font-book text-primary pa-focus"
            aria-expanded={expertOpen}
            aria-controls={expertId}
            onClick={() => setExpertOpen(!expertOpen)}
          >
            专家血缘与计算配方
            <ChevronDown className={expertOpen ? "size-3 rotate-180" : "size-3"} />
          </button>
          {expertOpen && (
            <div id={expertId} className="space-y-2">
              <ol className="list-decimal space-y-1 pl-5 text-secondary text-xs">
                {numberedSteps.map((step) => (
                  <li key={step.key}>{step.text}</li>
                ))}
              </ol>
              <button
                type="button"
                aria-expanded={recipeOpen}
                aria-controls={recipeId}
                onClick={() => setRecipeOpen((v) => !v)}
                className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
              >
                查看计算配方
                <ChevronDown
                  className={`size-3 transition-transform ${recipeOpen ? "rotate-180" : ""}`}
                />
              </button>
              {recipeOpen && (
                <pre
                  id={recipeId}
                  className="max-h-64 overflow-auto rounded-lg border border-trans-10 bg-surface-secondary p-3 font-mono text-2xs text-secondary"
                >
                  {recipeJson}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ActionFeedback({
  error,
  notice,
  onDismiss,
}: {
  error?: string | null;
  notice?: string | null;
  onDismiss?: () => void;
}) {
  if (error)
    return (
      <div
        role="alert"
        className="flex items-start justify-between gap-2 rounded-lg bg-negative-surface px-3 py-2 text-negative text-xs"
      >
        <p className="min-w-0">{error}</p>
        {onDismiss && (
          <button
            type="button"
            aria-label="关闭提示"
            onClick={onDismiss}
            className="shrink-0 cursor-pointer rounded-xs pa-focus [&_svg]:size-3.5"
          >
            <X />
          </button>
        )}
      </div>
    );
  if (notice)
    return (
      <p role="status" className="text-secondary text-xs">
        {notice}
      </p>
    );
  return null;
}

/** Crystal-Box result card: trust level, certified diff, governance strip, chart/table and caliber. */
export function CrystalBoxCard({
  payload,
  fullscreen = false,
  onToggleFullscreen,
  onDrilldown,
  onEditParam,
  onEditClock,
  busy = false,
  actionError,
  onDismissActionError,
  actionNotice,
  baseline,
  baselineLoading = false,
  baselineError,
  onCompareBaseline,
  onAskAgent,
  onExportCsv,
}: CrystalBoxCardProps) {
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");
  const [measureKey, setMeasureKey] = useState<string | undefined>(undefined);
  const baselinePanelId = useId();
  const compiled = useMemo(() => compileCrystalChart(payload, measureKey), [payload, measureKey]);
  const onDrill = payload.can_drilldown && !busy ? onDrilldown : undefined;
  const scalar = payload.rows.length === 1 && payload.columns.every((c) => c.role === "measure");
  const showChart = !scalar && compiled !== null && viewMode === "chart";
  const compareBaseline = payload.trust_badge === "derived" ? onCompareBaseline : undefined;
  const baselineOpen =
    compareBaseline !== undefined && (!!baseline || baselineLoading || !!baselineError);
  const editable = onEditClock || onEditParam || onAskAgent || payload.param_defs.length > 0;
  return (
    <article
      aria-busy={busy}
      className="flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary"
    >
      <TrustHeader
        payload={payload}
        fullscreen={fullscreen}
        onToggleFullscreen={onToggleFullscreen}
        busy={busy}
        onExportCsv={onExportCsv}
      />
      <ActionFeedback error={actionError} notice={actionNotice} onDismiss={onDismissActionError} />
      {(payload.diff?.changed || compareBaseline) && (
        <DiffBanner
          diff={payload.diff}
          baselineOpen={baselineOpen}
          baselinePanelId={baselinePanelId}
          busy={busy}
          onCompareBaseline={compareBaseline}
        />
      )}
      {baselineOpen && (
        <BaselinePanel
          id={baselinePanelId}
          payload={payload}
          baseline={baseline}
          loading={baselineLoading}
          error={baselineError}
        />
      )}
      <GovernanceStrip payload={payload} />
      {editable && (
        <CapsuleBar
          payload={payload}
          busy={busy}
          onEditParam={onEditParam}
          onEditClock={onEditClock}
          onAskAgent={onAskAgent}
        />
      )}
      <div className={`transition-opacity ${busy ? "opacity-60" : ""}`}>
        {payload.rows.length === 0 ? (
          <p className="py-6 text-center text-secondary text-xs">当前条件下没有结果</p>
        ) : scalar ? (
          <KpiStage payload={payload} onDrill={onDrill} />
        ) : (
          <div className="space-y-2">
            {compiled && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {compiled.measureOptions.map((m) => {
                    const active = m.key === compiled.activeMeasureKey;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setMeasureKey(m.key)}
                        className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-2xs pa-focus ${
                          active
                            ? "border-trans-20 bg-surface-secondary font-book text-primary"
                            : "border-trans-10 text-secondary hover:bg-trans-5"
                        }`}
                      >
                        {m.title}
                      </button>
                    );
                  })}
                </div>
                <fieldset
                  aria-label="视图切换"
                  className="m-0 inline-flex rounded-lg border border-trans-10 bg-surface-secondary p-0.5 text-2xs"
                >
                  <button
                    type="button"
                    aria-pressed={viewMode === "chart"}
                    onClick={() => setViewMode("chart")}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 pa-focus ${
                      viewMode === "chart"
                        ? "bg-surface-primary font-book text-primary"
                        : "text-secondary hover:text-primary"
                    }`}
                  >
                    <BarChart3 className="size-3.5" />
                    图表
                  </button>
                  <button
                    type="button"
                    aria-pressed={viewMode === "table"}
                    onClick={() => setViewMode("table")}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 pa-focus ${
                      viewMode === "table"
                        ? "bg-surface-primary font-book text-primary"
                        : "text-secondary hover:text-primary"
                    }`}
                  >
                    <Table2 className="size-3.5" />
                    表格
                  </button>
                </fieldset>
              </div>
            )}
            {showChart ? (
              <div data-stage="chart" data-chart-form={compiled.chart.form}>
                <ViewChartCanvas
                  chart={compiled.chart}
                  scene="card"
                  onPointClick={
                    onDrill
                      ? (point) => {
                          const row = payload.rows[point.row];
                          if (row) onDrill(drillCell(row, payload));
                        }
                      : undefined
                  }
                  canOpenPoint={
                    onDrill
                      ? (point) => point.row >= 0 && point.row < payload.rows.length
                      : undefined
                  }
                />
              </div>
            ) : (
              <TableStage payload={payload} onDrill={onDrill} />
            )}
          </div>
        )}
      </div>
      <CaliberDrawer payload={payload} />
    </article>
  );
}
