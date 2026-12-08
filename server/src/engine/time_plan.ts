import {
  requireReference,
  nextMonth,
  dependencies,
  resolveTimeSpec,
  type Period,
  type Bucket,
  type Wave,
  type SourceContext,
  type TimeContext,
  type Metric,
  type SemanticQuery,
  type TimeSpec,
  type ValueBasis,
} from "@pa/semantic";
import type { AuthorizedCatalog } from "./access_control.ts";
import { ValidationError } from "./errors.ts";
import { bind, type Params } from "./sql_expressions.ts";

function observation(period: Period, occurrence?: Wave): Bucket["observation"] {
  return {
    status: !occurrence
      ? "not_observed"
      : occurrence.date.slice(0, 7) < period.from
        ? "no_release"
        : "observed",
    occurrence,
  };
}
function buckets(time: TimeSpec, context: SourceContext, anchor: string): Bucket[] {
  let resolved: ReturnType<typeof resolveTimeSpec<Wave>>;
  try {
    resolved = resolveTimeSpec(time, { as_of_month: anchor, occurrences: context.occurrences });
  } catch (e) {
    throw new ValidationError(
      e instanceof Error ? e.message : "时间范围无效，请检查 time 参数设置",
    );
  }
  const result: Bucket[] = [];
  if (resolved.kind === "observation") {
    const add = (wave: Wave | undefined, kind: Bucket["kind"]) => {
      const month =
        time.kind === "observation" && time.selection.kind === "as_of"
          ? time.selection.date.slice(0, 7)
          : (wave?.date.slice(0, 7) ?? anchor);
      const period = { from: month, to: month };
      result.push({ ...period, kind, observation: observation(period, wave) });
    };
    for (const wave of resolved.occurrences) add(wave, "primary");
    if (
      !result.length &&
      time.kind === "observation" &&
      time.selection.kind !== "trend" &&
      time.selection.kind !== "last_n" &&
      time.selection.kind !== "occurrences"
    )
      add(undefined, "primary");
    if (resolved.comparison) add(resolved.comparison, "comparison");
  } else {
    for (const kind of ["primary", "comparison"] as const) {
      for (const p of (kind === "primary" ? resolved.buckets : resolved.comparison) ?? []) {
        const wave = context.occurrences?.findLast((w) => w.date.slice(0, 7) <= p.to);
        result.push({
          ...p,
          kind,
          ...(context.occurrences ? { observation: observation(p, wave) } : {}),
        });
      }
    }
  }
  return result;
}
type SharedTime = { axis: Bucket[]; anchor: string };

function primarySource(c: AuthorizedCatalog) {
  const visible = c.manifest.time_sources.filter((s) => c.visibleTimeSources.has(s.id));
  const primary =
    visible.find((s) => s.primary) ?? visible.find((s) => s.kind === "calendar") ?? visible[0];
  if (!primary) throw new ValidationError("当前账号没有可用的时间源，请联系管理员确认目录权限");
  return primary;
}

function resolveSharedTime(
  c: AuthorizedCatalog,
  q: SemanticQuery,
  context: TimeContext,
  asOf: string,
  primary: string,
  source: (m: Metric) => string,
): SharedTime {
  const sources = new Set(
    q.columns.flatMap((col) =>
      col.kind === "calc" || (col.kind === "metric" && col.time)
        ? []
        : [source(requireReference(c.metrics, col.metric))],
    ),
  );
  if (q.time.kind === "observation" && !sources.size) {
    const candidates = c.manifest.time_sources.filter(
      (s) => s.kind === "observation" && c.queryTimeSources.has(s.id),
    );
    for (const col of q.columns)
      if (col.kind !== "calc") {
        const id = source(requireReference(c.metrics, col.metric));
        if (candidates.some((s) => s.id === id)) sources.add(id);
      }
    if (!sources.size && candidates.length === 1) sources.add(candidates[0].id);
    if (!sources.size)
      throw ValidationError.at({
        code: "observation_unavailable",
        field: "time",
        message: "time.kind 为 observation 时需要包含支持观测期次的指标",
        suggestion: "请选择支持观测期次的指标，或将 time 改为日历时间。",
      });
  }
  if (q.time.kind === "observation" && sources.size > 1)
    throw ValidationError.at({
      code: "observation_source_conflict",
      field: "time",
      message: "共享观测期次轴不支持同时查询来自不同观测时间源的指标",
      suggestion: "请拆分为分别查询，或改用日历时间轴。",
    });
  const shared = sources.size === 1 ? [...sources][0] : primary;
  const anchor = context[shared].occurrences
    ? (context[primary].actualThrough ?? asOf)
    : (context[shared].actualThrough ?? asOf);
  return { axis: buckets(q.time, context[shared], anchor), anchor };
}

function wholeRangeAxis(axis: readonly Bucket[]): Bucket[] {
  return (["primary", "comparison"] as const).flatMap((kind) => {
    const [first, ...rest] = axis.filter((bucket) => bucket.kind === kind);
    if (!first) return [];
    const last = rest.at(-1);
    if (!last) return [{ ...first }];
    const period = { from: first.from, to: last.to };
    return [
      {
        ...period,
        kind,
        ...(last.observation && { observation: observation(period, last.observation.occurrence) }),
      },
    ];
  });
}

export function planTime(
  c: AuthorizedCatalog,
  q: SemanticQuery,
  context: TimeContext,
  asOf: string,
  datasetThrough: ReadonlyMap<string, string | null>,
  snapshotMonths: ReadonlyMap<string, ReadonlySet<string>>,
  totalsOf?: SharedTime,
) {
  const primary = primarySource(c).id;
  function source(m: Metric) {
    return m.domain
      ? requireReference(c.domains, m.domain).time_source
      : "dataset" in m
        ? requireReference(c.datasets, m.dataset).time_source
        : primary;
  }
  const { axis, anchor } = totalsOf
    ? { axis: wholeRangeAxis(totalsOf.axis), anchor: totalsOf.anchor }
    : resolveSharedTime(c, q, context, asOf, primary, source);
  const cutoffMemo = new Map<string, string>();
  function cutoff(m: Metric): string {
    const cached = cutoffMemo.get(m.id);
    if (cached !== undefined) return cached;
    const dates = dependencies(m).map((id) => cutoff(requireReference(c.metrics, id)));
    if ("dataset" in m) {
      const ds = requireReference(c.datasets, m.dataset);
      const ctx = context[ds.time_source];
      dates.push(requireReference(datasetThrough, ds.id) ?? "");
      if (ctx.occurrences) dates.push(ctx.availableThrough ?? "");
    }
    const date = dates.sort()[0] ?? "";
    cutoffMemo.set(m.id, date);
    return date;
  }
  const snapshotDeps = new Map<string, Set<ReadonlySet<string>>>();
  function requiredSnapshots(metric: Metric): Set<ReadonlySet<string>> {
    const known = snapshotDeps.get(metric.id);
    if (known) return known;
    const ids = new Set(
      dependencies(metric).flatMap((id) => [...requiredSnapshots(requireReference(c.metrics, id))]),
    );
    const months = "dataset" in metric ? snapshotMonths.get(metric.dataset) : undefined;
    if (months) ids.add(months);
    snapshotDeps.set(metric.id, ids);
    return ids;
  }
  const byColumn = new Map<string, Bucket[]>();
  let hasPublishedPrimary = false;
  for (const col of q.columns) {
    if (col.kind === "calc") continue;
    const metric = requireReference(c.metrics, col.metric);
    const ctx = context[source(metric)];
    const fixed = col.kind === "metric" && col.time;
    const fixedBucket = fixed
      ? buckets(fixed, ctx, ctx.occurrences ? anchor : (ctx.actualThrough ?? asOf))[0]
      : undefined;
    const periods = axis.map(({ from, to, kind, observation: observed }) => {
      if (fixedBucket) return fixedBucket;
      const period: Bucket = { from, to, kind };
      if (q.time.kind === "observation") return { ...period, observation: observed };
      if (!ctx.occurrences) return period;
      const wave = ctx.occurrences.findLast((w) => w.date.slice(0, 7) <= to);
      return { ...period, observation: observation(period, wave) };
    });
    const end = cutoff(metric);
    const cutoffs = [...requiredSnapshots(metric)];
    byColumn.set(
      col.key,
      periods.map((b, i) => {
        const noObservations = ctx.occurrences?.length === 0;
        // A released wave remains the as-of value through the publication month.
        const waveMonth = b.observation?.occurrence?.date.slice(0, 7);
        const through = waveMonth && waveMonth <= end && end < asOf ? asOf : end;
        if (axis[i].kind === "primary" && (b.from <= through || noObservations))
          hasPublishedPrimary = true;
        return (b.to > through && !noObservations) || cutoffs.some((months) => !months.has(b.to))
          ? { ...b, observation: { status: "no_release" } }
          : b;
      }),
    );
  }
  if (!totalsOf && axis.length && !hasPublishedPrimary) {
    const diagnostics = q.columns.flatMap((col, i) => {
      if (col.kind === "calc") return [];
      const m = requireReference(c.metrics, col.metric),
        end = cutoff(m);
      return [
        {
          code: "time_range_unavailable",
          field: `columns.${i}.time`,
          message: `「${m.title}」在所选期间尚未发布数据。`,
          suggestion: end ? `请选择 ${end} 或更早的月份。` : "请选择已有数据的指标。",
        },
      ];
    });
    throw new ValidationError(diagnostics[0].message, diagnostics);
  }
  for (const [i, b] of axis.entries()) {
    if (
      [...byColumn.values()].every(
        (periods) =>
          periods[i].observation?.status === "no_release" && !periods[i].observation?.occurrence,
      )
    )
      b.observation = { status: "no_release" };
  }
  return { axis, byColumn, anchor };
}
function reportedPeriod(m: Metric, b: Bucket, basis?: ValueBasis): Period {
  const month = b.observation?.occurrence?.date.slice(0, 7);
  if (month) return { from: month, to: month };
  const { window, aggregation } = m.time_contract;
  if (typeof window === "object") {
    const date = new Date(`${b.to}-01T00:00:00Z`);
    date.setUTCMonth(date.getUTCMonth() - window.rolling_months + 1);
    return { from: date.toISOString().slice(0, 7), to: b.to };
  }
  if (window === "ytd") return { from: `${b.to.slice(0, 4)}-01`, to: b.to };
  return { from: aggregation === "last" || basis === "bucket_end" ? b.to : b.from, to: b.to };
}

export function resolveMetricPeriods(m: Metric, b: Bucket, basis?: ValueBasis) {
  const reported = reportedPeriod(m, b, basis);
  const scan =
    !b.observation?.occurrence && m.time_contract.aggregation === "last"
      ? { from: b.to, to: b.to }
      : reported;
  return { scan, reported };
}

export function calendarBounds({ from, to }: Period, params: Params): [string, string] {
  return [`${bind(params, `${from}-01`)}::DATE`, `${bind(params, `${nextMonth(to)}-01`)}::DATE`];
}

export function calendarPredicate(column: string, from: string, until: string): string {
  return `${column} >= ${from} AND ${column} < ${until}`;
}
