import type {
  AttributionConservation,
  AttributionDimension,
  AttributionSignal,
  AttributionSlice,
  ExplainedDimension,
} from "../protocol/attribution.ts";
import { PROTECTED_REASON } from "../protocol/attribution.ts";
import type { KernelRow, Scalar } from "../protocol/types.ts";
import { parseUnit, type AnalysisUnit, type Expr, type GraphNode, type MeasureSpec } from "./ir.ts";
import type { SuppressionContract } from "./types.ts";

/** Columns a ratio's companion metric adds beside the ratio itself. */
export const RATIO_PARTS = {
  numerator: "attribution_numerator",
  denominator: "attribution_denominator",
} as const;

interface Parts<T> {
  numerator: T;
  denominator: T;
}

/** Where a unit divides two quantities to get one of its measures, and the quantities themselves. */
export type RatioSpec = {
  /** Node computing the ratio. */
  node_id: string;
  /** Projections between that node and the output, which a companion has to widen. */
  selects: string[];
} & (({ level: "expression" } & Parts<Expr>) | ({ level: "aggregate" } & Parts<MeasureSpec>));

/**
 * The quotient an expression stands for, seen through null defaults, guards and constant factors.
 * It is only a candidate: what it yields counts once the numbers bear it out.
 */
function quotient(e: Expr): Parts<Expr> | undefined {
  if (e.kind === "coalesce") {
    const [first, ...rest] = e.args;
    return first && rest.every((x) => x.kind === "lit") ? quotient(first) : undefined;
  }
  if (e.kind === "case_when") {
    const results = [...e.branches.map((b) => b.result), ...(e.else ? [e.else] : [])];
    const computed = results.filter((x) => x.kind !== "lit");
    return computed.length === 1 ? quotient(computed[0]!) : undefined;
  }
  if (e.kind !== "binary") return undefined;
  if (e.op === "/" || e.op === "safe_div") return { numerator: e.left, denominator: e.right };
  if (e.op !== "*") return undefined;
  const [inner, factor] = e.left.kind === "lit" ? [e.right, e.left] : [e.left, e.right];
  const scaled = factor.kind === "lit" ? quotient(inner) : undefined;
  return scaled && { ...scaled, numerator: { ...e, left: scaled.numerator, right: factor } };
}

/** The ratio behind `measure` of `unit`, whose calls are already unfolded; none when it is not one. */
export function extractRatioSpec(unit: AnalysisUnit, measure: string): RatioSpec | undefined {
  const byId = new Map(unit.nodes.map((n) => [n.id, n]));
  const selects: string[] = [];
  let column = measure;
  let id: string | undefined = unit.output;
  while (id) {
    const node: GraphNode | undefined = byId.get(id);
    id = undefined;
    switch (node?.op) {
      case "select": {
        const item = node.columns.find((c) => (c.as ?? c.column) === column);
        if (!item) return undefined;
        selects.push(node.id);
        column = item.column;
        id = node.input;
        break;
      }
      case "derive": {
        const defined = Object.hasOwn(node.columns, column)
          ? node.columns[column]!.expr
          : undefined;
        const parts = defined && quotient(defined);
        if (parts) return { node_id: node.id, selects, level: "expression", ...parts };
        if (defined && defined.kind !== "col") return undefined;
        if (defined) column = defined.name;
        id = node.input;
        break;
      }
      case "filter":
      case "sort_limit":
        id = node.input;
        break;
      case "join":
        id = node.left;
        break;
      case "aggregate":
      case "survey_summarize": {
        const m = Object.hasOwn(node.measures, column) ? node.measures[column] : undefined;
        if (m?.op !== "safe_ratio") return undefined;
        const { numerator, denominator } = m;
        return { node_id: node.id, selects, level: "aggregate", numerator, denominator };
      }
    }
  }
  return undefined;
}

/** `unit` with the two quantities of `ratio` as measures of their own beside everything it shows. */
export function withRatioParts(unit: AnalysisUnit, ratio: RatioSpec): AnalysisUnit {
  const names = [RATIO_PARTS.numerator, RATIO_PARTS.denominator];
  const added = <T>(numerator: T, denominator: T): Record<string, T> => ({
    [RATIO_PARTS.numerator]: numerator,
    [RATIO_PARTS.denominator]: denominator,
  });
  const nodes = unit.nodes.map((node): GraphNode => {
    if (node.op === "select" && ratio.selects.includes(node.id))
      return { ...node, columns: [...node.columns, ...names.map((column) => ({ column }))] };
    if (node.id !== ratio.node_id) return node;
    if (node.op === "derive" && ratio.level === "expression")
      return {
        ...node,
        columns: {
          ...node.columns,
          ...added(
            { expr: ratio.numerator, title: "分子" },
            { expr: ratio.denominator, title: "分母" },
          ),
        },
      };
    if ((node.op === "aggregate" || node.op === "survey_summarize") && ratio.level === "aggregate")
      return {
        ...node,
        measures: { ...node.measures, ...added(ratio.numerator, ratio.denominator) },
      };
    return node;
  });
  return parseUnit({ ...unit, nodes });
}

/** One quantity, with the ratio's parts when it is one. */
export interface AttributionReading {
  value: number | null;
  numerator?: number | null;
  denominator?: number | null;
}
export type AttributionReadingOf = AttributionReading & { key: Scalar };
/** One side of an attribution: the total and every slice of it by one dimension. */
export interface AttributionSide {
  total: AttributionReading;
  slices: AttributionReadingOf[];
}

const TOLERANCE = 1e-6;
const slack = (total: number) => TOLERANCE * Math.max(1, Math.abs(total));
const sum = (values: Iterable<number>) => {
  let total = 0;
  for (const v of values) total += v;
  return total;
};
const near = (parts: number, total: number) => Math.abs(parts - total) <= slack(total);
const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (value: Scalar) => JSON.stringify(value);

const additive = ({ total, slices }: AttributionSide) =>
  total.value !== null && near(sum(slices.map((s) => s.value ?? 0)), total.value);

/** Both parts of the ratio sum to the total's, and dividing them gives what each row shows. */
function ratioHolds({ total, slices }: AttributionSide): boolean {
  const { value, numerator, denominator } = total;
  if (value === null || numerator == null || denominator == null || denominator <= 0) return false;
  if (!near(numerator / denominator, value)) return false;
  for (const { value: shown, numerator: n, denominator: d } of slices) {
    if ((d ?? 0) < 0 || (!d && Math.abs(n ?? 0) > slack(numerator))) return false;
    if (d && shown !== null && !near((n ?? 0) / d, shown)) return false;
  }
  return (
    near(sum(slices.map((s) => s.numerator ?? 0)), numerator) &&
    near(sum(slices.map((s) => s.denominator ?? 0)), denominator)
  );
}

/** `parts` of `whole` as shares, unless the whole vanishes or parts of both signs would mislead. */
function shares(parts: number[], whole: number, scale: number, sameSign: boolean) {
  const meaningless =
    Math.abs(whole) <= slack(scale) || (sameSign && parts.some((p) => p * whole < 0));
  return parts.map((p) => (meaningless ? null : p / whole));
}

function paired(current: AttributionSide, reference: AttributionSide) {
  const before = new Map(reference.slices.map((s) => [keyOf(s.key), s]));
  const now = new Map(current.slices.map((s) => [keyOf(s.key), s]));
  return [...new Set([...now.keys(), ...before.keys()])].map((key) => {
    const [a, b] = [now.get(key), before.get(key)];
    return { key: (a ?? b)!.key, now: a, before: b };
  });
}

/**
 * Centered Bennet split of `M₁ − M₀` for a ratio: every slice moves the total through its rate and
 * through its weight, both measured against the midpoint, and the parts sum exactly.
 */
function ratioChange(current: AttributionSide, reference: AttributionSide): AttributionSlice[] {
  const [d1, d0] = [current.total.denominator!, reference.total.denominator!];
  const [m1, m0] = [current.total.numerator! / d1, reference.total.numerator! / d0];
  const middle = (m0 + m1) / 2;
  const side = (s: AttributionReading | undefined, total: number) => {
    const d = s?.denominator ?? 0;
    return { active: d > 0, weight: d / total, rate: d > 0 ? (s!.numerator ?? 0) / d : 0 };
  };
  const slices = paired(current, reference).map(({ key, now, before }): AttributionSlice => {
    const [a, b] = [side(now, d1), side(before, d0)];
    const both = a.active && b.active;
    const rate_effect = both ? ((a.weight + b.weight) / 2) * (a.rate - b.rate) : 0;
    const mix_effect = both
      ? (a.weight - b.weight) * ((a.rate + b.rate) / 2 - middle)
      : a.weight * (a.rate - middle) - b.weight * (b.rate - middle);
    const [value, was] = [now?.value ?? null, before?.value ?? null];
    return {
      key,
      status: a.active && !b.active ? "new" : b.active && !a.active ? "vanished" : "active",
      current: value,
      reference: was,
      delta: value === null || was === null ? null : value - was,
      contribution: rate_effect + mix_effect,
      share: null,
      rate_effect,
      mix_effect,
      weight: a.weight,
      reference_weight: b.weight,
    };
  });
  const parts = shares(
    slices.map((s) => s.contribution!),
    m1 - m0,
    m1,
    false,
  );
  return slices.map((s, i) => ({ ...s, share: parts[i]! }));
}

function change(
  current: AttributionSide,
  reference: AttributionSide,
  conserved: boolean,
): AttributionSlice[] {
  const slices = paired(current, reference).map(({ key, now, before }): AttributionSlice => {
    const [value, was] = [now?.value ?? null, before?.value ?? null];
    const delta = value === null || was === null ? null : value - was;
    return {
      key,
      status: !before ? "new" : !now ? "vanished" : "active",
      current: value,
      reference: was,
      // A group one side lacks held none of an additive total there.
      delta: conserved ? (value ?? 0) - (was ?? 0) : delta,
      contribution: conserved ? (value ?? 0) - (was ?? 0) : null,
      share: null,
    };
  });
  if (!conserved) return slices;
  const [m1, m0] = [current.total.value!, reference.total.value!];
  const parts = shares(
    slices.map((s) => s.contribution!),
    m1 - m0,
    m1,
    false,
  );
  return slices.map((s, i) => ({ ...s, share: parts[i]! }));
}

function structure(
  { total, slices }: AttributionSide,
  conservation: AttributionConservation,
): AttributionSlice[] {
  const ratio = conservation === "ratio_bennet";
  const whole = ratio ? total.numerator! / total.denominator! : total.value!;
  const parts = slices.map((s) =>
    ratio ? (s.numerator ?? 0) / total.denominator! : (s.value ?? 0),
  );
  const share = shares(parts, whole, whole, true);
  return slices.map((s, i): AttributionSlice => {
    const base = { key: s.key, status: "active" as const, current: s.value };
    if (conservation === "non_partitioning") return { ...base, contribution: null, share: null };
    const conserved = { ...base, contribution: parts[i]!, share: share[i]! };
    if (!ratio) return conserved;
    const d = s.denominator ?? 0;
    const weight = d / total.denominator!;
    const deviation = d > 0 ? weight * ((s.numerator ?? 0) / d - whole) : 0;
    return { ...conserved, deviation, weight };
  });
}

/** What a slice is ranked by: its part of the whole, or what it shows when nothing sums. */
const sizeOf = ({ deviation, contribution, reference, delta, current }: AttributionSlice) =>
  Math.abs(deviation ?? contribution ?? (reference === undefined ? current : delta) ?? 0);

/** What each slice of a change adds beyond its part of a shift that moves all of them alike. */
function excess(slices: readonly AttributionSlice[], ratio: boolean): number[] {
  const sizes = slices.map((s) =>
    ratio ? s.weight! + s.reference_weight! : Math.abs(s.current ?? 0) + Math.abs(s.reference ?? 0),
  );
  const [whole, delta] = [sum(sizes), sum(slices.map((s) => s.contribution!))];
  return slices.map((s, i) => s.contribution! - (whole ? sizes[i]! / whole : 0) * delta);
}

/** What a dimension tells about the total, or about its change, read off every slice of it. */
function signalOf(
  slices: readonly AttributionSlice[],
  conservation: AttributionConservation,
  change: boolean,
): AttributionSignal | null {
  if (conservation === "non_partitioning") return null;
  const ratio = conservation === "ratio_bennet";
  if (change || ratio) {
    const gaps = change ? excess(slices, ratio) : slices.map((s) => s.deviation!);
    // The gaps cancel out, so half their sizes is all that is pulled one way.
    return { kind: "divergence", value: sum(gaps.map(Math.abs)) / 2 };
  }
  const held = slices.map((s) => Math.abs(s.contribution!));
  const [count, whole] = [held.length, sum(held)];
  if (count <= 1 || whole === 0) return { kind: "concentration", value: 0 };
  const even = 1 / count;
  const herfindahl = sum(held.map((part) => (part / whole) ** 2));
  return { kind: "concentration", value: Math.max(0, (herfindahl - even) / (1 - even)) };
}

/**
 * Splits a total, or its change from `reference`, by one dimension under the strongest law the
 * numbers obey on every side. A ratio whose rates also happen to sum, as when one slice holds all of
 * it, is still a ratio: its dimensions are then all measured in the same unit.
 */
export function decompose(
  current: AttributionSide,
  reference: AttributionSide | undefined,
  topN: number,
): Pick<ExplainedDimension, "conservation" | "signal" | "slices" | "total_slices" | "truncated"> {
  const sides = reference ? [current, reference] : [current];
  const conservation: AttributionConservation = sides.every(ratioHolds)
    ? "ratio_bennet"
    : sides.every(additive)
      ? "additive"
      : "non_partitioning";
  const all = !reference
    ? structure(current, conservation)
    : conservation === "ratio_bennet"
      ? ratioChange(current, reference)
      : change(current, reference, conservation === "additive");
  const ranked = all.toSorted((a, b) => sizeOf(b) - sizeOf(a) || byKey(keyOf(a.key), keyOf(b.key)));
  return {
    conservation,
    signal: signalOf(all, conservation, reference !== undefined),
    slices: ranked.slice(0, topN),
    total_slices: ranked.length,
    truncated: ranked.length > topN,
  };
}

/** A grouped or total run, with what its check says it hides. */
export interface AttributionRun {
  rows: KernelRow[];
  suppressed_cell_count: number;
  suppression: SuppressionContract;
}

export interface MeasuredColumns {
  measure: string;
  numerator?: string;
  denominator?: string;
}

const suppressed = ({ rows, suppressed_cell_count }: AttributionRun) =>
  suppressed_cell_count > 0 || rows.some((r) => Object.values(r).some((c) => c.suppressed));

function reading(row: KernelRow, columns: MeasuredColumns): AttributionReading {
  const number = (key: string | undefined) => {
    const value = key === undefined ? undefined : row[key]?.value;
    return typeof value === "number" ? value : null;
  };
  const { measure, numerator, denominator } = columns;
  return {
    value: number(measure),
    ...(numerator && denominator
      ? { numerator: number(numerator), denominator: number(denominator) }
      : {}),
  };
}

export type AttributionTotal = AttributionReading & { value: number };

/** The total of a run without grouping; none when it is hidden or has no number. */
export function attributionTotal(
  run: AttributionRun,
  columns: MeasuredColumns,
): AttributionTotal | undefined {
  if (run.rows.length !== 1 || suppressed(run)) return undefined;
  const { value, ...parts } = reading(run.rows[0]!, columns);
  return value === null ? undefined : { ...parts, value };
}

/** One side of a dimension: its grouped run beside the total the groups should add up to. */
export interface MeasuredSide {
  total: AttributionReading;
  run: AttributionRun;
  columns: MeasuredColumns;
}

/**
 * One dimension of an attribution. A run that hides a cell yields nothing but that fact: naming the
 * rest, or how much it lacks to the total, would give the hidden group away. A run that may have
 * dropped small groups altogether counts only when the slices shown prove complete.
 */
export function attributeDimension(input: {
  dimension: { key: string; title: string };
  current: MeasuredSide;
  reference?: MeasuredSide;
  top_n: number;
}): AttributionDimension {
  const { dimension, current, reference, top_n } = input;
  const runs = [current.run, ...(reference ? [reference.run] : [])];
  const withheld = { ...dimension, status: "protected" as const, reason: PROTECTED_REASON };
  if (runs.some(suppressed)) return withheld;
  const side = ({ total, run, columns }: MeasuredSide): AttributionSide => ({
    total,
    slices: run.rows.map((row) => ({
      key: row[dimension.key]?.value ?? null,
      ...reading(row, columns),
    })),
  });
  const split = decompose(side(current), reference && side(reference), top_n);
  const mayDrop = runs.some((r) => r.suppression.gates.some((g) => g.having_min_support));
  if (mayDrop && split.conservation === "non_partitioning") return withheld;
  return { ...dimension, status: "explained", ...split };
}

const RANK = { explained: 0, protected: 2, skipped: 3 } as const;

/**
 * Explained dimensions first, the strongest signal leading; ones that conserve nothing after those
 * that do, and equals by key.
 */
export function rankDimensions(dimensions: readonly AttributionDimension[]) {
  const rank = (d: AttributionDimension) =>
    d.status === "explained" && !d.signal ? 1 : RANK[d.status];
  const strength = (d: AttributionDimension) =>
    d.status === "explained" ? (d.signal?.value ?? 0) : 0;
  return dimensions.toSorted(
    (a, b) => rank(a) - rank(b) || strength(b) - strength(a) || byKey(a.key, b.key),
  );
}
