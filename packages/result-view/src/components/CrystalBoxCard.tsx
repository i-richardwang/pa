import type {
  ClockSpec,
  CrystalBoxPayload,
  KernelCell,
  OutputColumn,
  ParamDef,
  Scalar,
  TrustBadge,
} from "@pa/kernel/protocol";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronDown,
  Maximize2,
  Minimize2,
  Table2,
} from "lucide-react";
import { type FormEvent, useId, useMemo, useState } from "react";
import { compileCrystalChart } from "../compiler/crystal_chart.ts";
import { cellLabel } from "../compiler/format.ts";
import { ViewChartCanvas } from "./EChart.tsx";
import { IconButton } from "./IconButton.tsx";

export type CrystalDrillCell = { coordinates: Record<string, Scalar>; clockLabel?: string };

export interface CrystalBoxCardProps {
  payload: CrystalBoxPayload;
  fullscreen?: boolean;
  onToggleFullscreen?: () => void;
  onDrilldown?: (cell: CrystalDrillCell) => void;
  onEditParam?: (name: string, value: unknown) => void;
  onEditClock?: (clock: ClockSpec) => void;
}

const TRUST: Record<TrustBadge, { label: string; dot: string; tone: string }> = {
  certified: { label: "官方认证", dot: "bg-positive", tone: "text-primary" },
  derived: { label: "基于官方派生", dot: "bg-blue-base", tone: "text-blue-strong" },
  draft: { label: "探索草稿", dot: "bg-yellow-base", tone: "text-yellow-strong" },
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
}: Pick<CrystalBoxCardProps, "payload" | "fullscreen" | "onToggleFullscreen">) {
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
          {payload.trust_badge === "certified" && (
            <span className="text-secondary tabular-nums">v{payload.unit_version}</span>
          )}
        </span>
        <h2 className="truncate font-medium text-base text-primary">{payload.title}</h2>
        {payload.description && <p className="text-secondary text-xs">{payload.description}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <span className="text-secondary text-2xs tabular-nums">
          {clockSummary(payload.clock, payload.meta.clock_points)}
        </span>
        {onToggleFullscreen && (
          <IconButton label={fullscreen ? "退出全屏" : "全屏"} onClick={onToggleFullscreen}>
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </IconButton>
        )}
      </div>
    </header>
  );
}

function DiffBanner({ diff }: { diff: NonNullable<CrystalBoxPayload["diff"]> }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="rounded-lg bg-blue-weaker px-3 py-2 text-blue-strong text-xs">
      <div className="flex items-start justify-between gap-2">
        <p>{diff.summary}</p>
        {diff.changes.length > 0 && (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-book pa-focus"
          >
            查看变更（{diff.changes.length}）
            <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        )}
      </div>
      {open && (
        <ul id={id} className="mt-2 space-y-1">
          {diff.changes.map((c) => (
            <li key={`${c.node_id}|${c.description}`} data-change={c.change}>
              {c.description}
            </li>
          ))}
        </ul>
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

function compareCells(a: Scalar, b: Scalar): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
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
    const factor = sort.direction === "asc" ? 1 : -1;
    return entries.toSorted(
      (a, b) =>
        factor * compareCells(a.row[sort.key]?.value ?? null, b.row[sort.key]?.value ?? null),
    );
  }, [payload.rows, sort]);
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

function parseParam(def: ParamDef, text: string): unknown {
  const trimmed = text.trim();
  switch (def.type) {
    case "number":
    case "year":
      return Number(trimmed);
    case "boolean":
      return trimmed === "true" || trimmed === "是";
    case "string_list":
      return trimmed
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
    case "number_list":
      return trimmed.split(/[,，]/).map((s) => Number(s.trim()));
    default:
      return trimmed;
  }
}

function displayParam(value: unknown): string {
  if (Array.isArray(value)) return value.join("、");
  if (value === undefined || value === null) return "未设置";
  return String(value);
}

function Capsule({
  label,
  value,
  editValue = value,
  onSubmit,
}: {
  label: string;
  value: string;
  editValue?: string;
  onSubmit?: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editValue);
  if (editing && onSubmit)
    return (
      <form
        className={pill}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setEditing(false);
          onSubmit(draft);
        }}
      >
        <span>{label}</span>
        <input
          aria-label={label}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="w-24 bg-transparent text-primary outline-none"
        />
        <button type="submit" className="cursor-pointer font-book text-interactive-base pa-focus">
          应用
        </button>
      </form>
    );
  return (
    <button
      type="button"
      disabled={!onSubmit}
      onClick={() => {
        setDraft(editValue);
        setEditing(true);
      }}
      className={`${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default pa-focus`}
    >
      <span>{label}</span>
      <span className="text-primary tabular-nums">{value}</span>
    </button>
  );
}

function parseClockInput(text: string, fallback: string): ClockSpec {
  const trimmed = text.trim();
  const monthRange = /^(\d{4}-\d{2})\s*(?:\.\.|~|至)\s*(\d{4}-\d{2})$/.exec(trimmed);
  if (monthRange)
    return { kind: "range", from: monthRange[1]!, to: monthRange[2]!, grain: "month" };
  const weekRange = /^(\d{4}-\d{2}-\d{2})\s*(?:\.\.|~|至)\s*(\d{4}-\d{2}-\d{2})$/.exec(trimmed);
  if (weekRange) return { kind: "range", from: weekRange[1]!, to: weekRange[2]!, grain: "week" };
  return { kind: "point", at: trimmed || fallback };
}

function CaliberDrawer({
  payload,
  onEditParam,
  onEditClock,
}: Pick<CrystalBoxCardProps, "payload" | "onEditParam" | "onEditClock">) {
  const [open, setOpen] = useState(false);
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
    () => (recipeOpen ? JSON.stringify(payload.hybrid_unit, null, 2) : ""),
    [payload.hybrid_unit, recipeOpen],
  );
  const clockValue =
    payload.clock.kind === "point" ? payload.clock.at : (payload.meta.clock_points.at(-1) ?? "");
  return (
    <section className="border-trans-10 border-t pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="inline-flex cursor-pointer items-center gap-1.5 font-book text-primary text-xs pa-focus"
      >
        透明口径步骤
        <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={id} className="space-y-3 pt-2">
          <ol className="list-decimal space-y-1 pl-5 text-secondary text-xs">
            {numberedSteps.map((step) => (
              <li key={step.key}>{step.text}</li>
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-1.5">
            <Capsule
              label="观察时点"
              value={clockSummary(payload.clock, payload.meta.clock_points)}
              editValue={clockValue}
              onSubmit={
                onEditClock ? (text) => onEditClock(parseClockInput(text, clockValue)) : undefined
              }
            />
            {payload.param_defs.map((def) => (
              <Capsule
                key={def.name}
                label={def.title}
                value={displayParam(payload.params[def.name] ?? def.default)}
                onSubmit={
                  onEditParam ? (text) => onEditParam(def.name, parseParam(def, text)) : undefined
                }
              />
            ))}
            <button
              type="button"
              aria-expanded={recipeOpen}
              aria-controls={recipeId}
              onClick={() => setRecipeOpen((v) => !v)}
              className={`${pill} ml-auto cursor-pointer hover:bg-trans-5 pa-focus`}
            >
              查看计算配方
              <ChevronDown
                className={`size-3 transition-transform ${recipeOpen ? "rotate-180" : ""}`}
              />
            </button>
          </div>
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
    </section>
  );
}

/** Crystal-Box result card: trust level, certified diff, governance strip, chart/table and caliber. */
export function CrystalBoxCard({
  payload,
  fullscreen = false,
  onToggleFullscreen,
  onDrilldown,
  onEditParam,
  onEditClock,
}: CrystalBoxCardProps) {
  const [viewMode, setViewMode] = useState<"chart" | "table">("chart");
  const [measureKey, setMeasureKey] = useState<string | undefined>(undefined);
  const compiled = useMemo(() => compileCrystalChart(payload, measureKey), [payload, measureKey]);
  const onDrill = payload.can_drilldown ? onDrilldown : undefined;
  const scalar = payload.rows.length === 1 && payload.columns.every((c) => c.role === "measure");
  const showChart = !scalar && compiled !== null && viewMode === "chart";
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary">
      <TrustHeader
        payload={payload}
        fullscreen={fullscreen}
        onToggleFullscreen={onToggleFullscreen}
      />
      {payload.diff?.changed && <DiffBanner diff={payload.diff} />}
      <GovernanceStrip payload={payload} />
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
                  onDrill ? (point) => point.row >= 0 && point.row < payload.rows.length : undefined
                }
              />
            </div>
          ) : (
            <TableStage payload={payload} onDrill={onDrill} />
          )}
        </div>
      )}
      <CaliberDrawer payload={payload} onEditParam={onEditParam} onEditClock={onEditClock} />
    </article>
  );
}
