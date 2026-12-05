import {
  nextMonth,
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
    throw new ValidationError(e instanceof Error ? e.message : "Invalid time selection");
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
export function planTime(
  c: AuthorizedCatalog,
  q: SemanticQuery,
  context: TimeContext,
  asOf: string,
) {
  const visible = c.manifest.time_sources.filter((s) => c.visibleTimeSources.has(s.id));
  const primary =
    visible.find((s) => s.primary) ?? visible.find((s) => s.kind === "calendar") ?? visible[0];
  if (!primary) throw new ValidationError("Time source unavailable");
  function source(m: Metric) {
    return m.domain
      ? c.manifest.domains.find((d) => d.id === m.domain)!.time_source
      : "dataset" in m
        ? c.datasets.get(m.dataset)!.time_source
        : primary.id;
  }
  const sources = new Set(
    q.columns.flatMap((col) =>
      col.kind === "calc" || (col.kind === "metric" && col.time)
        ? []
        : [source(c.metrics.get(col.metric)!)],
    ),
  );
  if (q.time.kind === "observation" && !sources.size) {
    const candidates = visible.filter((s) => s.kind === "observation");
    for (const col of q.columns)
      if (col.kind !== "calc") {
        const id = source(c.metrics.get(col.metric)!);
        if (candidates.some((s) => s.id === id)) sources.add(id);
      }
    if (!sources.size && candidates.length === 1) sources.add(candidates[0].id);
    if (!sources.size)
      throw new ValidationError("Shared observation axis requires an observation source");
  }
  if (q.time.kind === "observation" && sources.size > 1)
    throw new ValidationError("Shared observation axis requires a single source");
  const shared = sources.size === 1 ? [...sources][0] : primary.id;
  const anchor = context[shared].occurrences
    ? (context[primary.id].actualThrough ?? asOf)
    : (context[shared].actualThrough ?? asOf);
  const axis = buckets(q.time, context[shared], anchor);
  const byColumn = new Map<string, Bucket[]>();
  for (const col of q.columns) {
    if (col.kind === "calc") continue;
    const ctx = context[source(c.metrics.get(col.metric)!)]!;
    if (col.kind === "metric" && col.time) {
      const [fixed] = buckets(
        col.time,
        ctx,
        ctx.occurrences ? anchor : (ctx.actualThrough ?? asOf),
      );
      byColumn.set(
        col.key,
        axis.map(() => fixed),
      );
    } else byColumn.set(col.key, buckets(q.time, ctx, anchor));
  }
  return { axis, byColumn };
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
