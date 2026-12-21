import {
  agentHandoff,
  type BaselineComparison,
  type QueryComparison,
  type QueryComparisonDelta,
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
  type ViewFilter,
} from "@pa/kernel/protocol";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Check,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Download,
  GitCompareArrows,
  Grid3X3,
  Layers,
  Maximize2,
  Minimize2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Table2,
  TrendingUp,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  compileCrystalChart,
  compileCrystalMatrix,
  type CompiledCrystalMatrix,
  DEFAULT_TOP_CATEGORIES,
  DEFAULT_TREND_SERIES,
  MAX_TREND_SERIES,
} from "../compiler/crystal_chart.ts";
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
import { useDismiss } from "../theme/dismiss.ts";
import { ActionButton } from "./ActionButton.tsx";
import { ViewChartCanvas } from "./EChart.tsx";
import { IconButton } from "./IconButton.tsx";
import { LoadingMark } from "./LoadingMark.tsx";

export type { CrystalAgentHandoff };
export type CrystalDrillCell = { coordinates: Record<string, Scalar>; clockLabel?: string };

export interface CrystalDimensionOption {
  key: string;
  title: string;
  ordered_values?: readonly string[];
}

export interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  /** `tile`: lightweight executive mode for dashboard/report tiles (no double frame/header/vintage spam). */
  variant?: "default" | "tile";
  /** In `tile` variant, controls whether the interactive CapsuleBar is revealed. */
  showControls?: boolean;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onDrilldown?: (cell: CrystalDrillCell) => void;
  onEditParam?: (name: string, value: unknown) => void;
  onEditClock?: (clock: ClockSpec) => void;
  /** Available Chinese grouping dimensions for this card; falls back to payload columns when omitted. */
  dimensionOptions?: readonly CrystalDimensionOption[];
  /** Unified group-by edit handler supporting both certified single metrics and multi-metric Views. */
  onEditGroupBy?: (groupBy: string[]) => void;
  /** Active view filters rendered as Chinese chips on the card. */
  activeFilters?: readonly ViewFilter[];
  onRemoveFilter?: (index: number) => void;
  /** Enables clicking an org-hierarchy dimension value to drill into its next child level. */
  drillableDimension?: { columnKey: string; nextTitle: string };
  onDrillGroup?: (columnKey: string, value: string) => void;
  /** Optional rich clock picker control (e.g. visual month/range picker supplied by the web console). */
  clockControl?: ReactNode;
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

function ComparisonTable({
  payload,
  currentLabel,
  referenceLabel,
  deltas,
  overallDelta = [],
  suppressed,
}: {
  payload: CrystalBoxPayload;
  currentLabel: string;
  referenceLabel: string;
  deltas: QueryComparisonDelta[];
  overallDelta?: QueryComparisonDelta[];
  suppressed: number;
}) {
  const columns = new Map(payload.columns.map((c) => [c.key, c]));
  const keyed = overallDelta.length > 0 || deltas.some((d) => Object.keys(d.key_values).length > 0);
  const rows = [
    ...overallDelta.map((d) => ({ d, overall: true })),
    ...deltas.map((d) => ({ d, overall: false })),
  ];
  return (
    <>
      {rows.length > 0 && (
        <div className="max-h-64 overflow-auto">
          <table className="w-full border-collapse tabular-nums">
            <thead className="text-secondary">
              <tr>
                {keyed && <th className="py-1 pr-3 text-left font-book">分组</th>}
                <th className="py-1 pr-3 text-left font-book">指标</th>
                <th className="py-1 pr-3 text-right font-book">{referenceLabel}</th>
                <th className="py-1 pr-3 text-right font-book">{currentLabel}</th>
                <th className="py-1 pr-3 text-right font-book">差值</th>
                <th className="py-1 text-right font-book">变化</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ d, overall }) => {
                const column = columns.get(d.measure_key) ?? {
                  scalar: "number" as const,
                  quantity: d.quantity,
                };
                const delta = formatDelta(d);
                const group = overall ? "整体" : keyLabel(d.key_values, payload.columns);
                return (
                  <tr
                    key={JSON.stringify([overall, d.key_values, d.measure_key, d.clock_label])}
                    data-delta={d.measure_key}
                    className={
                      overall
                        ? "border-trans-10 border-t bg-surface-secondary font-book text-primary"
                        : "border-trans-10 border-t text-primary"
                    }
                  >
                    {keyed && <td className="py-1 pr-3">{cellLabel(group)}</td>}
                    <td className="py-1 pr-3">
                      {d.reference_measure_title && d.reference_measure_title !== d.measure_title
                        ? `${d.reference_measure_title} → ${d.measure_title}`
                        : d.measure_title}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      {d.reference_clock_label && (
                        <span className="block text-secondary">{d.reference_clock_label}</span>
                      )}
                      {formatKernelValue(d.reference_value, column)}
                    </td>
                    <td className="py-1 pr-3 text-right">
                      {d.clock_label && (
                        <span className="block text-secondary">{d.clock_label}</span>
                      )}
                      {formatKernelValue(d.current_value, column)}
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
      {suppressed > 0 && (
        <p data-baseline="suppressed" className="text-secondary">
          另有 {suppressed} 个单元格因最小样本量保护未计算差值。
        </p>
      )}
    </>
  );
}
const comparisonTitles: Record<QueryComparison["kind"], string> = {
  yoy: "同比",
  mom: "环比",
  baseline: "官方基线对比",
  latest: "版本对比",
  run: "历史运行对比",
  peer: "切片对比",
};
function ComparisonPanel({
  payload,
  comparison: c,
}: {
  payload: CrystalBoxPayload;
  comparison: QueryComparison;
}) {
  const title = comparisonTitles[c.kind];
  return (
    <section
      aria-label={title}
      data-comparison={c.kind}
      className="space-y-2 rounded-lg border border-trans-10 px-3 py-2 text-xs"
    >
      <p className="flex flex-wrap items-baseline gap-x-2 text-secondary">
        <strong className="font-book text-primary">{title}</strong>
        <span>
          {c.current_label} − {c.reference_label}
        </span>
        <span>
          对照 {c.reference_row_count} 行
          {c.reference_publication_version && ` · 版本 ${c.reference_publication_version}`}
        </span>
      </p>
      {!c.comparable && <p className="text-secondary">{c.note ?? "两侧结果无法逐行对齐"}</p>}
      <ComparisonTable
        payload={payload}
        currentLabel={[...c.current_label].length <= 14 ? c.current_label : "当前"}
        referenceLabel={[...c.reference_label].length <= 14 ? c.reference_label : "对照"}
        deltas={c.deltas}
        overallDelta={c.overall_delta}
        suppressed={c.suppressed_delta_count}
      />
      {c.truncated && <p className="text-secondary">仅显示前 {c.deltas.length} 项差值。</p>}
    </section>
  );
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
      {baseline && (
        <ComparisonTable
          payload={payload}
          currentLabel="当前派生"
          referenceLabel="官方"
          deltas={baseline.deltas.map(({ baseline_value, derived_value, ...d }) => ({
            ...d,
            reference_value: baseline_value,
            current_value: derived_value,
          }))}
          suppressed={baseline.suppressed_delta_count}
        />
      )}
      {baseline && baseline.deltas.length === 0 && baseline.suppressed_delta_count === 0 && (
        <p className="text-secondary">派生结果与官方基线的分组维度不同，无法逐项对齐差值。</p>
      )}
    </section>
  );
}

function GovernanceStrip({
  payload,
  compact = false,
}: {
  payload: CrystalBoxPayload;
  compact?: boolean;
}) {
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
  if (compact && suppressed === 0 && censored === 0 && !censorHidden) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!compact && (
        <span className={pill}>
          数据水位：{cellLabel(watermarks.join("；"))} · 版本 {payload.publication_version}
        </span>
      )}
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
  compact = false,
  onDrill,
}: {
  payload: CrystalBoxPayload;
  compact?: boolean;
  onDrill?: (cell: CrystalDrillCell) => void;
}) {
  const row = payload.rows[0] ?? {};
  if (compact && payload.columns.length === 1) {
    const c = payload.columns[0]!;
    return (
      <div className="py-1">
        <div className="text-secondary text-xs">{c.title}</div>
        <div className="mt-1 font-medium text-3xl text-primary tabular-nums tracking-tight">
          <ValueCell
            cell={row[c.key]}
            column={c}
            onDrill={onDrill ? () => onDrill(drillCell(row, payload)) : undefined}
          />
        </div>
      </div>
    );
  }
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
  drillableDimension,
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  onDrill?: (cell: CrystalDrillCell) => void;
  drillableDimension?: { columnKey: string; nextTitle: string };
  onDrillGroup?: (columnKey: string, value: string) => void;
}) {
  const [sort, setSort] = useState<Sort>(null);
  const singleClock =
    payload.columns.every((c) => c.role !== "clock") || payload.meta.clock_points.length <= 1;
  const dims = useMemo(
    () => payload.columns.filter((c) => c.role === "dimension"),
    [payload.columns],
  );
  const primaryMeasure = useMemo(() => {
    const measures = payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");
    return measures.find((m) => m.key === payload.primary_measure) ?? measures[0];
  }, [payload.columns, payload.primary_measure]);

  const rows = useMemo(() => {
    const entries = payload.rows.map((row, position) => ({ row, position }));
    if (sort) {
      const orderedValues = payload.columns.find((c) => c.key === sort.key)?.ordered_values;
      const factor = sort.direction === "asc" ? 1 : -1;
      return entries.toSorted(
        (a, b) =>
          factor *
          compareCells(
            a.row[sort.key]?.value ?? null,
            b.row[sort.key]?.value ?? null,
            orderedValues,
          ),
      );
    }
    if (payload.view_spec?.sort?.length) return entries;
    if (singleClock && dims.length === 1) {
      const dim = dims[0]!;
      if (dim.ordered_values?.length) {
        return entries.toSorted((a, b) =>
          compareCells(
            a.row[dim.key]?.value ?? null,
            b.row[dim.key]?.value ?? null,
            dim.ordered_values,
          ),
        );
      }
      if (primaryMeasure) {
        return entries.toSorted((a, b) => {
          const va = a.row[primaryMeasure.key]?.suppressed
            ? null
            : (a.row[primaryMeasure.key]?.value ?? null);
          const vb = b.row[primaryMeasure.key]?.suppressed
            ? null
            : (b.row[primaryMeasure.key]?.value ?? null);
          if (va === null && vb === null)
            return compareCells(a.row[dim.key]?.value ?? null, b.row[dim.key]?.value ?? null);
          if (va === null) return 1;
          if (vb === null) return -1;
          const cmp = compareCells(vb, va);
          return cmp !== 0
            ? cmp
            : compareCells(a.row[dim.key]?.value ?? null, b.row[dim.key]?.value ?? null);
        });
      }
    }
    return entries;
  }, [
    payload.columns,
    payload.rows,
    payload.view_spec?.sort?.length,
    sort,
    singleClock,
    dims,
    primaryMeasure,
  ]);

  const overallRow =
    singleClock &&
    dims.length >= 1 &&
    payload.rows.length >= (payload.view_spec?.limit !== undefined ? 1 : 2)
      ? payload.overall_row
      : undefined;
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
              {payload.columns.map((c) => {
                const rawVal = row[c.key]?.value;
                const canDrillOrg =
                  onDrillGroup &&
                  drillableDimension?.columnKey === c.key &&
                  typeof rawVal === "string" &&
                  rawVal.length > 0;
                return (
                  <td
                    key={c.key}
                    className={`px-3 py-1.5 text-primary ${c.role === "measure" ? "text-right" : "text-left"}`}
                  >
                    {canDrillOrg ? (
                      <button
                        type="button"
                        title={`下钻查看「${rawVal}」下级${drillableDimension.nextTitle}`}
                        onClick={() => onDrillGroup(c.key, rawVal)}
                        className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
                      >
                        <span>{rawVal}</span>
                        <ChevronRight
                          aria-hidden="true"
                          className="size-3 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                        />
                      </button>
                    ) : (
                      <ValueCell
                        cell={row[c.key]}
                        column={c}
                        onDrill={
                          onDrill && c.role === "measure"
                            ? () => onDrill(drillCell(row, payload))
                            : undefined
                        }
                      />
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        {overallRow && (
          <tfoot className="sticky bottom-0 bg-surface-secondary font-book">
            <tr className="border-trans-15 border-t">
              {payload.columns.map((c, colIndex) => (
                <td
                  key={c.key}
                  className={`px-3 py-1.5 text-primary ${c.role === "measure" ? "text-right" : "text-left"}`}
                >
                  {colIndex === 0 ? (
                    "整体"
                  ) : c.role === "measure" ? (
                    <ValueCell cell={overallRow[c.key]} column={c} />
                  ) : (
                    <span className="text-tertiary">—</span>
                  )}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function MatrixStage({
  payload,
  matrix,
  onDrill,
  drillableDimension,
  onDrillGroup,
}: {
  payload: CrystalBoxPayload;
  matrix: CompiledCrystalMatrix;
  onDrill?: (cell: CrystalDrillCell) => void;
  drillableDimension?: { columnKey: string; nextTitle: string };
  onDrillGroup?: (columnKey: string, value: string) => void;
}) {
  const canDrillRow = Boolean(onDrillGroup && drillableDimension?.columnKey === matrix.rowDim.key);
  return (
    <div
      data-stage="matrix"
      className="max-h-[28rem] overflow-auto rounded-lg border border-trans-10"
    >
      <table className="w-full border-collapse text-xs tabular-nums">
        <thead className="sticky top-0 z-10 bg-surface-secondary">
          <tr>
            <th className="sticky left-0 z-20 bg-surface-secondary px-3 py-2 text-left font-book text-secondary">
              {matrix.rowDim.title} \ {matrix.colDim.title}
            </th>
            {matrix.colLabels.map((label) => (
              <th
                key={label}
                className="whitespace-nowrap px-3 py-2 text-right font-book text-secondary"
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((r) => (
            <tr key={r.label} className="border-trans-10 border-t hover:bg-trans-2">
              <td className="sticky left-0 bg-surface-primary px-3 py-1.5 text-left font-book text-primary">
                {canDrillRow && drillableDimension && r.label !== "未分类" ? (
                  <button
                    type="button"
                    title={`下钻查看「${r.label}」下级${drillableDimension.nextTitle}`}
                    onClick={() => onDrillGroup?.(matrix.rowDim.key, r.label)}
                    className="group inline-flex cursor-pointer items-center gap-0.5 rounded-xs text-primary hover:text-interactive-base pa-focus"
                  >
                    <span>{r.label}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="size-3 text-tertiary opacity-0 transition-opacity group-hover:opacity-100"
                    />
                  </button>
                ) : (
                  r.label
                )}
              </td>
              {r.cells.map((entry, colIdx) => {
                const sourceRow = entry.rowIndex >= 0 ? payload.rows[entry.rowIndex] : undefined;
                return (
                  <td
                    key={matrix.colLabels[colIdx]}
                    className="whitespace-nowrap px-3 py-1.5 text-right text-primary"
                  >
                    <ValueCell
                      cell={entry.cell}
                      column={matrix.activeMeasure}
                      onDrill={
                        onDrill && sourceRow
                          ? () => onDrill(drillCell(sourceRow, payload))
                          : undefined
                      }
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SeriesPicker({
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
  const boxRef = useRef<HTMLDivElement>(null);
  useDismiss(open, boxRef, () => setOpen(false));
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
    <div ref={boxRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
      >
        <SlidersHorizontal className="size-3" />
        对比项 {selectedSeries.length}/{allSeries.length}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="选择趋势对比项"
          className="absolute right-0 z-30 mt-1.5 w-64 rounded-lg border border-trans-10 bg-surface-primary p-2.5 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="font-book text-2xs text-primary">
              最多同时对比 {MAX_TREND_SERIES} 项
            </span>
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
        </div>
      )}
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
  return title;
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
  const boxRef = useRef<HTMLDivElement>(null);
  useDismiss(open, boxRef, () => {
    setOpen(false);
    setMultiDirty(false);
  });

  const displayValue =
    current.length === 0
      ? "整体"
      : current.map((key) => resolveDimTitle(key, options, columns)).join(" × ");

  function toggleOpen(): void {
    if (disabled) return;
    if (!open) {
      setDraft([...current]);
      setMultiDirty(false);
    }
    setOpen((v) => !v);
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
    <div ref={boxRef} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={toggleOpen}
        className={`${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default pa-focus`}
      >
        <Layers className="size-3" />
        <span>{label}</span>
        <span className="text-primary">{displayValue}</span>
        <ChevronDown className={`size-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label="选择分组维度"
          className="absolute left-0 z-30 mt-1.5 w-64 rounded-lg border border-trans-10 bg-surface-primary p-2 shadow-lg"
        >
          <p className="px-2 pb-1.5 text-2xs text-tertiary">
            点名称立即切换，点右侧 + 可叠加二维透视
          </p>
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
        </div>
      )}
    </div>
  );
}

/** Clock, one-click trend expansion, Chinese dimension picker, filter pills and scalar params. */
function CapsuleBar({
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
    commitGroupBy &&
      dimensionOptions &&
      dimensionOptions.length > 0 &&
      (dimParam || payload.view_spec),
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
  variant = "default",
  showControls,
  fullscreen = false,
  onToggleFullscreen,
  onDrilldown,
  onEditParam,
  onEditClock,
  dimensionOptions,
  onEditGroupBy,
  activeFilters,
  onRemoveFilter,
  drillableDimension,
  onDrillGroup,
  clockControl,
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
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [selectedSeries, setSelectedSeries] = useState<string[] | undefined>(undefined);
  const baselinePanelId = useId();
  const compiled = useMemo(
    () => compileCrystalChart(payload, { measureKey, showAllCategories, selectedSeries }),
    [payload, measureKey, showAllCategories, selectedSeries],
  );
  const matrix = useMemo(
    () => (compiled === null ? compileCrystalMatrix(payload, measureKey) : null),
    [compiled, payload, measureKey],
  );
  const onDrill = payload.can_drilldown && !busy ? onDrilldown : undefined;
  const scalar = payload.rows.length === 1 && payload.columns.every((c) => c.role === "measure");
  const showChart = !scalar && compiled !== null && viewMode === "chart";
  const showMatrix = !scalar && compiled === null && matrix !== null && viewMode === "chart";
  const stageMeasureOptions = compiled?.measureOptions ?? matrix?.measureOptions ?? [];
  const stageActiveMeasureKey = compiled?.activeMeasureKey ?? matrix?.activeMeasure.key;
  const singleDim = payload.columns.filter((c) => c.role === "dimension");
  const canDrillRankLabel = Boolean(
    onDrillGroup &&
      drillableDimension &&
      singleDim.length === 1 &&
      singleDim[0]?.key === drillableDimension.columnKey,
  );
  const compareBaseline =
    payload.trust_badge === "derived" && payload.comparison?.kind !== "baseline"
      ? onCompareBaseline
      : undefined;
  const baselineOpen =
    compareBaseline !== undefined && (!!baseline || baselineLoading || !!baselineError);
  const isTile = variant === "tile";
  const editable =
    (showControls ?? !isTile) &&
    Boolean(
      onEditClock ||
        onEditParam ||
        onEditGroupBy ||
        clockControl ||
        onAskAgent ||
        payload.param_defs.length > 0 ||
        (activeFilters ?? payload.view_spec?.filters ?? []).length > 0,
    );
  return (
    <article
      aria-busy={busy}
      data-trust={isTile ? payload.trust_badge : undefined}
      className={
        isTile
          ? "flex flex-col gap-2.5 text-primary"
          : "flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary"
      }
    >
      {!isTile && (
        <TrustHeader
          payload={payload}
          fullscreen={fullscreen}
          onToggleFullscreen={onToggleFullscreen}
          busy={busy}
          onExportCsv={onExportCsv}
        />
      )}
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
      {payload.comparison && <ComparisonPanel payload={payload} comparison={payload.comparison} />}
      {baselineOpen && (
        <BaselinePanel
          id={baselinePanelId}
          payload={payload}
          baseline={baseline}
          loading={baselineLoading}
          error={baselineError}
        />
      )}
      <GovernanceStrip payload={payload} compact={isTile} />
      {editable && (
        <CapsuleBar
          payload={payload}
          busy={busy}
          dimensionOptions={dimensionOptions}
          onEditGroupBy={onEditGroupBy}
          activeFilters={activeFilters}
          onRemoveFilter={onRemoveFilter}
          clockControl={clockControl}
          onEditParam={onEditParam}
          onEditClock={onEditClock}
          onAskAgent={onAskAgent}
        />
      )}
      <div className={`transition-opacity ${busy ? "opacity-60" : ""}`}>
        {payload.rows.length === 0 ? (
          <p className="py-6 text-center text-secondary text-xs">当前条件下没有结果</p>
        ) : scalar ? (
          <KpiStage payload={payload} compact={isTile} onDrill={onDrill} />
        ) : (
          <div className="space-y-2">
            {(compiled || matrix) && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {stageMeasureOptions.map((m) => {
                    const active = m.key === stageActiveMeasureKey;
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
                <div className="flex flex-wrap items-center gap-2">
                  {showChart && compiled.allSeriesNames && compiled.selectedSeriesNames && (
                    <SeriesPicker
                      allSeries={compiled.allSeriesNames}
                      selectedSeries={compiled.selectedSeriesNames}
                      onChange={setSelectedSeries}
                    />
                  )}
                  {showChart &&
                    compiled.totalCategories &&
                    compiled.totalCategories > DEFAULT_TOP_CATEGORIES && (
                      <button
                        type="button"
                        onClick={() => setShowAllCategories((v) => !v)}
                        className={`${pill} cursor-pointer hover:bg-trans-5 pa-focus`}
                      >
                        {showAllCategories
                          ? `收起为前 ${DEFAULT_TOP_CATEGORIES} 项`
                          : `展示全部 ${compiled.totalCategories} 项（当前前 ${compiled.shownCategories} 项）`}
                      </button>
                    )}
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
                      {compiled ? (
                        <>
                          <BarChart3 className="size-3.5" />
                          图表
                        </>
                      ) : (
                        <>
                          <Grid3X3 className="size-3.5" />
                          透视表
                        </>
                      )}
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
                      {compiled ? "表格" : "明细表"}
                    </button>
                  </fieldset>
                </div>
              </div>
            )}
            {showChart ? (
              <div data-stage="chart" data-chart-form={compiled.chart.form}>
                <ViewChartCanvas
                  chart={compiled.chart}
                  scene={isTile ? "tile" : "card"}
                  maxHeight={showAllCategories ? 480 : undefined}
                  onLabelClick={
                    canDrillRankLabel && drillableDimension && onDrillGroup
                      ? (label) => onDrillGroup(drillableDimension.columnKey, label)
                      : undefined
                  }
                  labelClickTitle={
                    canDrillRankLabel && drillableDimension
                      ? `下钻查看下级${drillableDimension.nextTitle}`
                      : undefined
                  }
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
            ) : showMatrix ? (
              <MatrixStage
                payload={payload}
                matrix={matrix}
                onDrill={onDrill}
                drillableDimension={drillableDimension}
                onDrillGroup={onDrillGroup}
              />
            ) : (
              <TableStage
                payload={payload}
                onDrill={onDrill}
                drillableDimension={drillableDimension}
                onDrillGroup={onDrillGroup}
              />
            )}
          </div>
        )}
      </div>
      <CaliberDrawer payload={payload} />
    </article>
  );
}
