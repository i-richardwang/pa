import type { AlignedComparison, CrystalBoxPayload, QueryComparison } from "./card.ts";
import { periodText } from "./period.ts";
import type { KernelRow, QuantityKind, Scalar } from "./types.ts";
export const QUANTITY_LABEL: Record<QuantityKind, string> = {
  stock: "存量",
  flow: "流量",
  rate: "比率",
  duration: "时长",
  ordinal: "序数",
  attribute: "属性",
};

export function quantitiesCompatible(a?: QuantityKind, b?: QuantityKind) {
  if (a === b) return true;
  if (a && b) return false;
  const known = a ?? b;
  return known !== "rate" && known !== "duration" && known !== "ordinal";
}

type ComparisonOptions = Pick<
  QueryComparison,
  "kind" | "current_label" | "reference_label" | "diffs"
>;

const measures = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "measure" && c.scalar === "number");
const dimensions = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "dimension").map((c) => c.key);

/** The rows of `p` by projected key; `hidden` counts those whose own key is protected. */
function indexRows(p: CrystalBoxPayload, keys: string[], byIndex: boolean) {
  const index = new Map<string, KernelRow[]>();
  let hidden = 0;
  const points = byIndex ? new Map(p.meta.clock_points.map((label, i) => [label, i])) : undefined;
  const clocked = p.columns.some((c) => c.role === "clock");
  for (const row of p.rows) {
    if (keys.some((k) => row[k]?.suppressed)) {
      hidden++;
      continue;
    }
    if (keys.some((k) => !row[k])) continue;
    const label = row.__clock_label?.value;
    const clock = points ? points.get(String(label)) : label;
    if (clocked && (clock == null || row.__clock_label?.suppressed)) continue;
    const key = JSON.stringify([...keys.map((k) => row[k]?.value), clock]);
    index.set(key, [...(index.get(key) ?? []), row]);
  }
  return { index, hidden };
}

/**
 * Whether a top-N limit may have cut `p`, at any clock point. A group missing from such a side is
 * not known to be absent from the data.
 */
function capped({ rows, view_spec: { limit } }: CrystalBoxPayload): boolean {
  if (limit === undefined) return false;
  const shown = new Map<Scalar | undefined, number>();
  return rows.some((row) => {
    const clock = row.__clock_label?.value;
    const count = (shown.get(clock) ?? 0) + 1;
    shown.set(clock, count);
    return count >= limit;
  });
}

/** A longer side of a comparison is named by its part in it. */
const MAX_SIDE_LABEL = 14;

/** What the columns of either side of a comparison are headed by. */
export function comparisonSides({
  kind,
  current_label,
  reference_label,
}: Pick<QueryComparison, "kind" | "current_label" | "reference_label">) {
  const short = (label: string, otherwise: string) => {
    const text = periodText(label);
    return [...text].length <= MAX_SIDE_LABEL ? text : otherwise;
  };
  return {
    current: short(current_label, "当前"),
    reference: kind === "baseline" ? "官方" : short(reference_label, "对照"),
  };
}

type ComparisonGaps = Pick<
  QueryComparison,
  | "unmatched_current_count"
  | "unmatched_reference_count"
  | "ambiguous_key_count"
  | "unpaired_value_count"
>;

/**
 * What a comparison read but could not subtract, in one sentence; nothing when it covers every row.
 * A row on one side only is not called new or gone: protection withholds whole rows too.
 */
export function comparisonGaps(
  gaps: ComparisonGaps,
  current = "当前",
  reference = "对照",
): string | undefined {
  const parts = [
    gaps.unmatched_current_count && `${gaps.unmatched_current_count} 项仅${current}有`,
    gaps.unmatched_reference_count && `${gaps.unmatched_reference_count} 项仅${reference}有`,
    gaps.unpaired_value_count && `${gaps.unpaired_value_count} 个数值有一侧为空`,
    gaps.ambiguous_key_count && `${gaps.ambiguous_key_count} 行分组重复`,
  ].filter(Boolean);
  return parts.length ? `另有 ${parts.join("、")}，未计算差值。` : undefined;
}

export function alignComparison(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  options: ComparisonOptions,
): AlignedComparison {
  let alignClockByIndex = options.kind === "yoy" || options.kind === "mom";
  const currentDims = dimensions(current);
  const referenceDims = dimensions(reference);
  const referenceKeys = new Set(referenceDims);
  const sameDimensions =
    currentDims.length === referenceDims.length && currentDims.every((k) => referenceKeys.has(k));
  const keys = sameDimensions ? currentDims : [];
  const left = measures(current),
    right = measures(reference);
  const pairs = left.flatMap((m) => {
    const other =
      right.find((c) => c.key === m.key) ??
      (left.length === 1 && right.length === 1 ? right[0] : undefined);
    return other ? [{ m, other }] : [];
  });
  const conflict = pairs.find(({ m, other }) => !quantitiesCompatible(m.quantity, other.quantity));
  const hasClock = (p: CrystalBoxPayload) => p.columns.some((c) => c.role === "clock");
  let note: string | undefined;
  if (!current.rows.length || !reference.rows.length) {
    const side = current.rows.length ? "对照侧" : reference.rows.length ? "当前侧" : "两侧";
    note = `${side}结果为空（0 行），无法对比；可能是筛选值未命中，或受组织权限裁剪`;
  } else if (hasClock(current) !== hasClock(reference))
    note = "两侧观察时点结构不同（单期 vs 多期），无法逐行对齐对比";
  else if (!sameDimensions) note = "两侧分组维度不同，无法逐行对齐对比";
  else if (!pairs.length) note = "两侧没有可配对的数值指标列";
  else if (conflict) {
    const label = (q?: QuantityKind) => (q ? QUANTITY_LABEL[q] : "未标注");
    note = `两侧指标量纲不同（${label(conflict.m.quantity)} vs ${label(conflict.other.quantity)}），不能直接相减对比`;
  } else if (hasClock(current)) {
    const [points, base] = [current.meta.clock_points, reference.meta.clock_points];
    alignClockByIndex ||= !points.some((label) => base.includes(label));
    if (alignClockByIndex && points.length !== base.length)
      note = `两侧观察期数不同（${points.length} 期 vs ${base.length} 期），无法按次序逐期对齐对比`;
  }
  let suppressed_delta_count = 0;
  let unpaired_value_count = 0;
  function compare(row: KernelRow, base: KernelRow, key_values: Record<string, Scalar>) {
    return pairs.flatMap(({ m, other }) => {
      const a = row[m.key],
        b = base[other.key];
      if (a?.suppressed || b?.suppressed) {
        suppressed_delta_count++;
        return [];
      }
      if (typeof a?.value !== "number" || typeof b?.value !== "number") {
        unpaired_value_count++;
        return [];
      }
      const diff = a.value - b.value;
      return [
        {
          key_values,
          ...(typeof row.__clock_label?.value === "string" &&
            typeof base.__clock_label?.value === "string" && {
              clock_label: row.__clock_label.value,
              reference_clock_label: base.__clock_label.value,
            }),
          measure_key: m.key,
          ...(other.key !== m.key && { reference_measure_key: other.key }),
          measure_title: m.title,
          ...(m.quantity && { quantity: m.quantity }),
          ...(other.key !== m.key && { reference_measure_title: other.title }),
          current_value: a.value,
          reference_value: b.value,
          diff,
          pct_change: b.value === 0 ? null : diff / Math.abs(b.value),
        },
      ];
    });
  }
  const deltas: ReturnType<typeof compare> = [];
  const gaps: ComparisonGaps = {};
  if (!note) {
    let matched = false;
    let sharedKey = false;
    let ambiguous = 0;
    let currentOnly = 0;
    let referenceOnly = 0;
    const rows = indexRows(current, keys, alignClockByIndex);
    const refs = indexRows(reference, keys, alignClockByIndex);
    for (const key of new Set([...rows.index.keys(), ...refs.index.keys()])) {
      const [row, ...moreRows] = rows.index.get(key) ?? [];
      const [base, ...moreBases] = refs.index.get(key) ?? [];
      if (row && base) sharedKey = true;
      // Repeated projected keys cannot support a one-to-one comparison.
      if (moreRows.length || moreBases.length)
        ambiguous += moreRows.length + moreBases.length + Number(!!row) + Number(!!base);
      else if (!base) currentOnly++;
      else if (!row) referenceOnly++;
      else {
        matched = true;
        deltas.push(...compare(row, base, Object.fromEntries(keys.map((k) => [k, row[k]!.value]))));
      }
    }
    // Rows under a hidden key cannot be told apart, so the two sides may hold the same ones.
    suppressed_delta_count += Math.max(rows.hidden, refs.hidden) * pairs.length;
    if (currentOnly && !capped(reference)) gaps.unmatched_current_count = currentOnly;
    if (referenceOnly && !capped(current)) gaps.unmatched_reference_count = referenceOnly;
    if (ambiguous) gaps.ambiguous_key_count = ambiguous;
    if (unpaired_value_count) gaps.unpaired_value_count = unpaired_value_count;
    if (!matched)
      note =
        keys.length && !sharedKey
          ? "两侧分组键值无交集，无法逐行对齐；可改为不分组，或按两侧共有的维度分组后再对比"
          : "两侧没有可唯一对齐的行，无法逐行对比";
  }
  const overall =
    !note && current.overall_row && reference.overall_row
      ? compare(current.overall_row, reference.overall_row, {})
      : undefined;
  if (!note && !deltas.length)
    note = !gaps.unpaired_value_count
      ? "可对齐的数值都受最小样本量保护而隐藏，无法计算差值"
      : suppressed_delta_count
        ? "可对齐的数值受最小样本量保护或有一侧为空，无法计算差值"
        : "可对齐的数值至少有一侧为空，无法计算差值";
  return {
    ...options,
    comparable: !note,
    ...(note && { note }),
    reference_row_count: reference.rows.length,
    ...(reference.publication_version !== current.publication_version && {
      reference_publication_version: reference.publication_version,
    }),
    formula: "current - reference" as const,
    reference_run_id: reference.run_id,
    reference_clock: reference.clock,
    deltas,
    ...(overall?.length && { overall_delta: overall }),
    suppressed_delta_count,
    ...gaps,
  };
}
