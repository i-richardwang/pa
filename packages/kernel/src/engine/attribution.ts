import {
  type AttributionDimension,
  type AttributionSlice,
  type DimensionName,
  isSameSign,
  PROTECTED_REASON,
} from "../protocol/attribution.ts";
import type { KernelRow, Scalar } from "../protocol/types.ts";
import type { SuppressionContract } from "./types.ts";
export * from "./attribution_plan.ts";

export interface AttributionReading {
  value: number | null;
  numerator?: number | null;
  denominator?: number | null;
}
type Slice = AttributionReading & { key: Scalar };
export interface AttributionSide {
  total: AttributionReading;
  slices: Slice[];
}
type Family = { kind: "additive" } | { kind: "weighted_ratio"; denominator_title: string };

const TAU = 128 * Number.EPSILON;

const withinTolerance = (a: number, b: number, scale: number) =>
  Number.isFinite(scale) && Math.abs(a - b) <= TAU * scale;

export function sameAttributionValue(
  a: number,
  b: number,
  scale = Math.max(Math.abs(a), Math.abs(b)),
) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (Number.isInteger(a) && Number.isInteger(b)) return a === b && Number.isSafeInteger(a);
  return withinTolerance(a, b, scale);
}
function sum(values: readonly number[]) {
  let total = 0,
    correction = 0;
  for (const value of values) {
    const next = total + value;
    correction += Math.abs(total) >= Math.abs(value) ? total - next + value : value - next + total;
    total = next;
  }
  return total + correction;
}
const keyOf = (s: { key: Scalar }) => JSON.stringify(s.key);
const size = (s: AttributionSlice) => Math.abs("deviation" in s ? s.deviation : s.contribution);
function ranked<T extends AttributionSlice>(slices: T[]) {
  return slices.sort((a, b) => size(b) - size(a) || (keyOf(a) < keyOf(b) ? -1 : 1));
}
function scaleOf(parts: number[], total: number) {
  return Math.max(Math.abs(total), sum(parts.map(Math.abs)));
}

// Subtraction can cancel nearly all significant digits. Keep the scale before it.
function verifiedScale({ total, slices }: AttributionSide, family: Family): number | undefined {
  if (total.value === null || !slices.length || new Set(slices.map(keyOf)).size !== slices.length)
    return;
  if (family.kind === "additive") {
    if (
      slices.some(
        ({ value }) => value === null || (Number.isInteger(value) && !Number.isSafeInteger(value)),
      )
    )
      return;
    const parts = slices.map((s) => s.value!);
    const scale = scaleOf(parts, total.value);
    return sameAttributionValue(sum(parts), total.value, scale) ? scale : undefined;
  }
  const { numerator, denominator } = total;
  if (
    numerator == null ||
    denominator == null ||
    denominator <= 0 ||
    !sameAttributionValue(numerator / denominator, total.value)
  )
    return;
  for (const { value, numerator: n, denominator: d } of slices) {
    if (d == null || d < 0) return;
    if (d === 0) {
      // SUM of an empty set is NULL. Its count is zero and the group has no weight.
      if ((n !== 0 && n !== null) || (value !== 0 && value !== null)) return;
    } else if (n == null || value === null || !sameAttributionValue(n / d, value)) return;
  }
  const matches = (parts: number[], whole: number) =>
    sameAttributionValue(sum(parts), whole, scaleOf(parts, whole));
  if (
    !matches(
      slices.map((s) => s.numerator ?? 0),
      numerator,
    ) ||
    !matches(
      slices.map((s) => s.denominator!),
      denominator,
    )
  )
    return;
  return scaleOf(
    slices.map((s) => (s.denominator! / denominator) * (s.value ?? 0)),
    total.value,
  );
}

function contributions<T extends { key: Scalar; contribution: number }>(
  rows: T[],
  whole: number,
  scale: number,
  family: Family,
) {
  const parts = rows.map((s) => s.contribution);
  if (!sameAttributionValue(sum(parts), whole, scale)) return;
  const positive_total = sum(parts.filter((p) => p > 0)),
    negative_total = sum(parts.filter((p) => p < 0));
  if (
    family.kind === "additive" &&
    parts.every(Number.isInteger) &&
    ![...parts, positive_total, negative_total, whole].every(Number.isSafeInteger)
  )
    return;
  const totals = { positive_total, negative_total };
  const shares =
    isSameSign(totals) && Math.abs(whole) > TAU * scale ? parts.map((p) => p / whole) : [];
  const show =
    shares.length > 0 &&
    shares.every((s) => Number.isFinite(s) && s >= 0 && s <= 1) &&
    Math.abs(sum(shares) - 1) <= Math.sqrt(Number.EPSILON);
  const slices = rows.map((s, i) => ({ ...s, share: show ? shares[i]! : null }));
  return { ...totals, slices };
}

function paired(current: AttributionSide, reference: AttributionSide) {
  const previous = new Map(reference.slices.map((s) => [keyOf(s), s]));
  const now = new Map(current.slices.map((s) => [keyOf(s), s]));
  return [...new Set([...now.keys(), ...previous.keys()])].map((k) => {
    const a = now.get(k),
      b = previous.get(k);
    return { key: (a ?? b)!.key, a, b, current: a?.value ?? null, reference: b?.value ?? null };
  });
}
function presence(current: boolean, reference: boolean) {
  return current && !reference
    ? ("new" as const)
    : reference && !current
      ? ("vanished" as const)
      : ("active" as const);
}

export function decompose(
  dimension: DimensionName,
  family: Family,
  current: AttributionSide,
  reference?: AttributionSide,
): AttributionDimension {
  const failed = {
    ...dimension,
    status: "unconserved" as const,
    reason: "分组无法严格加总为整体，可能有跨组重复、缺失值或部分时期缺席。",
  };
  const nowScale = verifiedScale(current, family);
  const beforeScale = reference ? verifiedScale(reference, family) : 0;
  if (nowScale === undefined || beforeScale === undefined) return failed;
  const scale = nowScale + beforeScale;
  if (!Number.isFinite(scale)) return failed;
  const base = { ...dimension, status: "explained" as const };
  const total = current.total.value!;
  if (!reference) {
    if (family.kind === "additive") {
      const data = contributions(
        current.slices.map(({ key, value }) => ({ key, contribution: value! })),
        total,
        scale,
        family,
      );
      return data
        ? { ...base, kind: "additive_structure", ...data, slices: ranked(data.slices) }
        : failed;
    }
    const slices = current.slices.map(({ key, value, denominator }) => {
      const weight = denominator! / current.total.denominator!;
      const gap = value === null ? null : value - total;
      return { key, current: value, weight, gap, deviation: gap === null ? 0 : weight * gap };
    });
    if (!sameAttributionValue(sum(slices.map((s) => s.deviation)), 0, scale)) return failed;
    return {
      ...base,
      kind: "weighted_deviation",
      denominator_title: family.denominator_title,
      slices: ranked(slices),
    };
  }
  const delta = total - reference.total.value!;
  const pairs = paired(current, reference);
  if (family.kind === "additive") {
    const data = contributions(
      pairs.map(({ a, b, ...row }) => ({
        ...row,
        status: presence(!!a, !!b),
        contribution: (a ? a.value! : 0) - (b ? b.value! : 0),
      })),
      delta,
      scale,
      family,
    );
    return data
      ? { ...base, kind: "additive_change", ...data, slices: ranked(data.slices) }
      : failed;
  }
  const midpoint = (total + reference.total.value!) / 2;
  const rows = pairs.map(({ a, b, ...row }) => {
    const weight = (a?.denominator ?? 0) / current.total.denominator!;
    const reference_weight = (b?.denominator ?? 0) / reference.total.denominator!;
    // With no rate observed on one side, only the weight moved.
    const now = weight ? a!.value! : (b?.value ?? 0);
    const before = reference_weight ? b!.value! : now;
    const gap = now - midpoint,
      referenceGap = before - midpoint;
    // Factor the shared weight out of w·gap − w₀·gap₀ before subtracting nearly equal products.
    const common = Math.min(weight, reference_weight);
    const contribution =
      common * (now - before) +
      (weight - common) * gap -
      (reference_weight - common) * referenceGap;
    const rate_effect = ((weight + reference_weight) / 2) * (now - before);
    const mix_effect = (weight - reference_weight) * ((gap + referenceGap) / 2);
    return {
      ...row,
      status: presence(weight > 0, reference_weight > 0),
      weight,
      reference_weight,
      rate_effect,
      mix_effect,
      contribution,
    };
  });
  const rate_effect_total = sum(rows.map((s) => s.rate_effect)),
    mix_effect_total = sum(rows.map((s) => s.mix_effect));
  const effects = rows.map((s) => Math.abs(s.rate_effect) + Math.abs(s.mix_effect));
  const data = contributions(rows, delta, scale, family);
  if (
    !data ||
    !rows.every(({ rate_effect, mix_effect, contribution }, i) =>
      withinTolerance(
        rate_effect + mix_effect,
        contribution,
        Math.max(Math.abs(contribution), effects[i]!),
      ),
    ) ||
    !withinTolerance(rate_effect_total + mix_effect_total, delta, scale + sum(effects))
  )
    return failed;
  return {
    ...base,
    kind: "weighted_change",
    ...data,
    midpoint,
    denominator_title: family.denominator_title,
    rate_effect_total,
    mix_effect_total,
    slices: ranked(data.slices),
  };
}

export interface AttributionRun {
  rows: KernelRow[];
  suppression: SuppressionContract;
}
export interface MeasuredColumns {
  measure: string;
  numerator?: string;
  denominator?: string;
}
const suppressed = ({ rows }: AttributionRun, keys: readonly (string | undefined)[]) => {
  const watched = keys.filter((k): k is string => k !== undefined);
  return rows.some((row) => watched.some((k) => row[k]?.suppressed));
};
function reading(row: KernelRow, columns: MeasuredColumns): AttributionReading {
  function number(key: string) {
    const value = row[key]?.value;
    return typeof value === "number" ? value : null;
  }
  const { measure, numerator, denominator } = columns;
  return {
    value: number(measure),
    ...(numerator &&
      denominator && { numerator: number(numerator), denominator: number(denominator) }),
  };
}
export type AttributionTotal = AttributionReading & { value: number };
export function attributionTotal(
  run: AttributionRun,
  columns: MeasuredColumns,
): AttributionTotal | undefined {
  if (
    run.rows.length !== 1 ||
    suppressed(run, [columns.measure, columns.numerator, columns.denominator])
  )
    return;
  const { value, ...parts } = reading(run.rows[0]!, columns);
  return value === null ? undefined : { value, ...parts };
}
export interface MeasuredSide {
  total: AttributionReading;
  run: AttributionRun;
  columns: MeasuredColumns;
}

export function attributeDimension({
  dimension,
  family,
  current,
  reference,
}: {
  dimension: DimensionName;
  family: Family;
  current: MeasuredSide;
  reference?: MeasuredSide;
}): AttributionDimension {
  // Totals cannot prove completeness: dropped groups may cancel or carry zero.
  for (const side of [current, reference]) {
    if (
      side &&
      (suppressed(side.run, [
        dimension.key,
        side.columns.measure,
        side.columns.numerator,
        side.columns.denominator,
      ]) ||
        side.run.suppression.gates.some((g) => g.having_min_support))
    )
      return { ...dimension, status: "protected", reason: PROTECTED_REASON };
  }
  const side = ({ total, run, columns }: MeasuredSide): AttributionSide => ({
    total,
    slices: run.rows.map((row) => ({
      key: row[dimension.key]?.value ?? null,
      ...reading(row, columns),
    })),
  });
  return decompose(dimension, family, side(current), reference && side(reference));
}
