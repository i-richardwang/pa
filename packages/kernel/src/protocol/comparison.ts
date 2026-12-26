import {
  columnDefinition,
  comparisonPair,
  observationExclusions,
  type ColumnDefinition,
  type AlignedComparison,
  type CrystalBoxPayload,
  type QueryComparison,
  type QueryComparisonDelta,
} from "./card.ts";
import { isPercent, recordedUnit, rawMeasureTitle } from "./format.ts";
import { sameValueUnit } from "./schema_primitives.ts";
import { periodText } from "./period.ts";
import { own, type KernelRow, type OutputColumn, type QuantityKind, type Scalar } from "./types.ts";
import { argumentText, columnTitles, sameMeasureSource } from "./reading.ts";
import { queryOrderSummary, resultFilters, scopeLabel } from "./result_context.ts";
import { versionLabel } from "./view_spec.ts";
import { comparisonDeltaKey, comparisonRowKey, quantitiesCompatible } from "./presentation/spec.ts";
export { quantitiesCompatible };

export const QUANTITY_LABEL: Record<QuantityKind, string> = {
  stock: "存量",
  flow: "流量",
  rate: "比率",
  duration: "时长",
  ordinal: "序数",
  attribute: "属性",
};

type ComparisonOptions = Pick<
  QueryComparison,
  "kind" | "current_label" | "reference_label" | "diffs" | "point_pairs"
>;

const measures = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "measure" && c.scalar === "number");
const dimensions = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "dimension").map((c) => c.key);

/** A title may need its arguments only when read beside a namesake on the other side. */
export function currentColumns({
  columns,
  comparison,
}: Pick<CrystalBoxPayload, "columns" | "comparison">): OutputColumn[] {
  if (!comparison) return columns;
  return columns.map((column) => {
    const title = comparisonPair(comparison, column.key)?.current.title;
    return title && title !== column.title ? { ...column, title } : column;
  });
}

export function clockRangeLabel(points: readonly string[]): string {
  if (!points.length) return "";
  return points.length === 1 ? points[0]! : `${points[0]}..${points.at(-1)}`;
}

type MeasurePair = { m: OutputColumn; other: OutputColumn };

/** A fact stays on the reference, restricted to the columns participating in this comparison. */
function pairedExclusions(reference: CrystalBoxPayload, pairs: MeasurePair[]) {
  const paired = new Set(pairs.map(({ other }) => other.key));
  return observationExclusions(reference).flatMap((gate) => {
    const { columns, selection = [], ...fact } = gate;
    if (!columns.length && !selection.length) return [gate];
    const values = columns.filter((k) => paired.has(k));
    const rows = selection.filter((k) => paired.has(k));
    if (!values.length && !rows.length) return [];
    return [{ ...fact, columns: values, ...(rows.length && { selection: rows }) }];
  });
}

/** The admitted lineage identifies the exact parent version. A shared alias alone proves nothing. */
function derivedFrom(derived: ColumnDefinition, parent: ColumnDefinition) {
  const base = derived.diff?.base;
  return (
    base?.id === parent.unit_id &&
    base.version === parent.version &&
    derived.measure_key === parent.measure_key
  );
}

function measurePairs(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  kind: QueryComparison["kind"],
) {
  const left = measures(current);
  const right = measures(reference);
  const named = new Map(right.map((c) => [c.key, c]));
  const pairs: MeasurePair[] = [];
  const unpaired: string[] = [];
  for (const m of left) {
    const other =
      named.get(m.key) ?? (left.length === 1 && right.length === 1 ? right[0] : undefined);
    if (other && ((kind !== "run" && kind !== "peer") || related(m, other))) {
      pairs.push(pair(m, other));
      named.delete(other.key);
    } else unpaired.push(m.title);
  }
  return {
    pairs,
    ...(unpaired.length || named.size
      ? {
          unpaired_measures: {
            current: unpaired,
            reference: [...named.values()].map((m) => m.title),
          },
        }
      : {}),
  };

  // Reading the two columns side by side may reveal an ambiguity neither side had on its own.
  function pair(m: OutputColumn, other: OutputColumn): MeasurePair {
    if (m.title === other.title && (kind === "run" || kind === "peer")) {
      const a = own(current.reading.uses, m.key);
      const b = own(reference.reading.uses, other.key);
      if (a && b) {
        const [left, right] = columnTitles([a, b]);
        if (left && right && left !== right)
          return { m: { ...m, title: left }, other: { ...other, title: right } };
      }
    }
    return { m, other };
  }

  function related(m: OutputColumn, other: OutputColumn) {
    const a = columnDefinition(current, m.key);
    const b = columnDefinition(reference, other.key);
    return a && b && (sameMeasureSource(a, b) || derivedFrom(a, b) || derivedFrom(b, a));
  }
}

/** Read both sides under their own bindings. The numeric alignment is also the pairing for words. */
function differenceLabels(
  left: CrystalBoxPayload,
  right: CrystalBoxPayload,
  { pairs, unpaired_measures }: ReturnType<typeof measurePairs>,
) {
  const current: string[] = [],
    reference: string[] = [];
  function add(a: string, b: string) {
    if (a === b) return;
    current.push(a);
    reference.push(b);
  }
  const filters = (c: CrystalBoxPayload) =>
    resultFilters(c)
      .map(({ label }) => label)
      .join("、") || "无筛选";
  const groups = (c: CrystalBoxPayload) =>
    c.columns
      .filter((col) => col.role === "dimension")
      .map((col) => col.title)
      .join("、") || "整体";
  add(scopeLabel(left) || "全部授权组织", scopeLabel(right) || "全部授权组织");
  add(filters(left), filters(right));
  add(clockRangeLabel(left.meta.clock_points), clockRangeLabel(right.meta.clock_points));
  add(groups(left), groups(right));
  // Local order alone changes no membership. A ranked slice does.
  if (
    !left.view_spec.compare_to &&
    (left.view_spec.limit !== undefined || right.view_spec.limit !== undefined)
  ) {
    const range = (card: CrystalBoxPayload) =>
      card.view_spec.limit === undefined
        ? "不限条数"
        : queryOrderSummary(
            card.view_spec,
            (key) => card.columns.find((c) => c.key === key)?.title ?? key,
          )!;
    add(range(left), range(right));
  }

  let byMeasure = current.length === 0;
  const described = new Set<string>();
  for (const { m, other } of pairs) {
    const a = own(left.reading.uses, m.key),
      b = own(right.reading.uses, other.key);
    if (!a || !b || !sameMeasureSource(a, b)) {
      byMeasure = false;
      if (a && b && a.title !== b.title) add(a.title, b.title);
      else add(m.title, other.title);
      continue;
    }
    const calls = JSON.stringify([a.site.step, b.site.step]);
    if (described.has(calls)) continue;
    described.add(calls);
    const [va, vb] = [versionLabel(a), versionLabel(b)];
    if (va !== vb) {
      byMeasure = false;
      add(`${a.title} ${va}`, `${b.title} ${vb}`);
    }
    for (const name of new Set([...Object.keys(a.bound_args), ...Object.keys(b.bound_args)])) {
      const x = own(a.bound_args, name),
        y = own(b.bound_args, name);
      if (x?.type === "dimensions" || y?.type === "dimensions" || x?.value === y?.value) continue;
      if (m.title === other.title) byMeasure = false;
      // The column title can already contain the argument that this label spells out.
      const label = (title: string, arg: typeof x) =>
        `${pairs.length > 1 ? `${title} · ` : ""}${arg?.title ?? x?.title ?? y?.title ?? name}=${argumentText(arg?.value)}`;
      add(label(a.measure_title ?? a.title, x), label(b.measure_title ?? b.title, y));
    }
  }
  const labelsByMeasure = byMeasure && current.length > 0;
  if (!pairs.length)
    add(
      measures(left)
        .map((m) => m.title)
        .join("、"),
      measures(right)
        .map((m) => m.title)
        .join("、"),
    );
  if (!current.length) add(left.publication_version, right.publication_version);
  // A whole result's title can name measures that the comparison left out.
  if (!current.length && !unpaired_measures) add(left.title, right.title);
  return {
    current_label: current.join(" · ") || "当前",
    reference_label: reference.join(" · ") || "对照",
    ...(labelsByMeasure && { labels_by_measure: true as const }),
  };
}

/** Differences indexed by their current row, shared by cards, exports and the agent. */
export function deltasByRow(payload: CrystalBoxPayload) {
  const keys = dimensions(payload);
  const clock = payload.columns.find((c) => c.role === "clock")?.key;
  const index = new Map<string, Map<string, QueryComparisonDelta>>();
  for (const delta of payload.comparison?.deltas ?? []) {
    const key = comparisonDeltaKey(keys, clock, delta.key_values, delta.clock_label);
    const paired = index.get(key) ?? new Map<string, QueryComparisonDelta>();
    index.set(key, paired.set(delta.measure_key, delta));
  }
  return (row: KernelRow): ReadonlyMap<string, QueryComparisonDelta> | undefined => {
    const key = comparisonRowKey(keys, clock, row);
    return key === undefined ? undefined : index.get(key);
  };
}

/** The rows of `p` by projected key; `hidden` counts those whose own key is protected. */
function indexRows(p: CrystalBoxPayload, keys: string[], points?: Map<string, string>) {
  const index = new Map<string, KernelRow[]>();
  let hidden = 0;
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

function shortSide(label: string) {
  const text = periodText(label);
  return [...text].length <= MAX_SIDE_LABEL ? text : undefined;
}

/** What the columns of either side of a comparison are headed by. */
export function comparisonSides({
  kind,
  current_label,
  reference_label,
  labels_by_measure,
}: Pick<QueryComparison, "kind" | "current_label" | "reference_label" | "labels_by_measure">) {
  if (labels_by_measure) return { current: "当前", reference: "对照" };
  return {
    current: shortSide(current_label) ?? "当前",
    reference: kind === "baseline" ? "官方" : (shortSide(reference_label) ?? "对照"),
  };
}

type ComparisonGaps = Pick<
  QueryComparison,
  | "unpaired_measures"
  | "unmatched_current_count"
  | "unmatched_reference_count"
  | "unmatched_limited_count"
  | "ambiguous_key_count"
  | "unpaired_value_count"
>;

/**
 * What a comparison read but could not subtract, in one sentence.
 * A row on one side only is not called new or gone: protection withholds whole rows too.
 */
export function comparisonGaps(
  gaps: ComparisonGaps,
  current = "当前",
  reference = "对照",
): string | undefined {
  const missing = gaps.unpaired_measures;
  const parts = [
    missing?.current.length && `${current}的「${missing.current.join("」「")}」未配对`,
    missing?.reference.length && `${reference}的「${missing.reference.join("」「")}」未配对`,
    gaps.unmatched_current_count && `${gaps.unmatched_current_count} 项仅${current}有`,
    gaps.unmatched_reference_count && `${gaps.unmatched_reference_count} 项仅${reference}有`,
    gaps.unmatched_limited_count &&
      `${gaps.unmatched_limited_count} 项未在另一侧的排名范围内找到对应行`,
    gaps.unpaired_value_count && `${gaps.unpaired_value_count} 个数值有一侧为空`,
    gaps.ambiguous_key_count && `${gaps.ambiguous_key_count} 行分组重复`,
  ].filter(Boolean);
  return parts.length ? `另有 ${parts.join("、")}，未计算差值。` : undefined;
}

export function alignComparison(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  options:
    | ComparisonOptions
    | { kind: "run" | "peer"; point_pairs?: QueryComparison["point_pairs"] },
): AlignedComparison {
  const point_pairs =
    options.point_pairs ??
    current.meta.clock_points.map((current_label) => ({
      current_label,
      reference_label: current_label,
    }));
  const referenceLabels = new Map(point_pairs.map((p) => [p.reference_label, p.current_label]));
  const currentDims = dimensions(current);
  const referenceDims = dimensions(reference);
  const referenceKeys = new Set(referenceDims);
  const sameDimensions =
    currentDims.length === referenceDims.length && currentDims.every((k) => referenceKeys.has(k));
  const keys = sameDimensions ? currentDims : [];
  const pairing = measurePairs(current, reference, options.kind);
  const { pairs, unpaired_measures } = pairing;
  const labels =
    "current_label" in options
      ? options
      : { kind: options.kind, ...differenceLabels(current, reference, pairing) };
  const exclusions = pairedExclusions(reference, pairs);
  const conflict = pairs.find(({ m, other }) => !quantitiesCompatible(m.quantity, other.quantity));
  const unitConflict = pairs.find(
    ({ m, other }) => !sameValueUnit(recordedUnit(m), recordedUnit(other)),
  );
  const hasClock = (p: CrystalBoxPayload) => p.columns.some((c) => c.role === "clock");
  let note: string | undefined;
  let structurally_incompatible = false;
  if (hasClock(current) !== hasClock(reference)) {
    structurally_incompatible = true;
    note = "两侧观察时点结构不同（单期 vs 多期），无法逐行对齐对比";
  } else if (!sameDimensions) {
    structurally_incompatible = true;
    note = "两侧分组维度不同，无法逐行对齐对比";
  } else if (!pairs.length) {
    structurally_incompatible = true;
    note = "两侧没有可配对的数值指标列";
  } else if (conflict) {
    structurally_incompatible = true;
    const label = (q?: QuantityKind) => (q ? QUANTITY_LABEL[q] : "未标注");
    note = `两侧指标量纲不同（${label(conflict.m.quantity)} vs ${label(conflict.other.quantity)}），不能直接相减对比`;
  } else if (unitConflict) {
    structurally_incompatible = true;
    const describe = (column: OutputColumn) =>
      isPercent(column)
        ? `${column.title}（%）`
        : column.value_unit
          ? rawMeasureTitle(column)
          : `${column.title}（单位未声明）`;
    note = `两侧数值单位无法对齐，不能直接相减（${describe(unitConflict.m)} 与 ${describe(unitConflict.other)}）`;
  } else if (hasClock(current)) {
    const [points, base] = [current.meta.clock_points, reference.meta.clock_points];
    const currentLabels = new Set(point_pairs.map((p) => p.current_label));
    if (
      points.length !== base.length ||
      point_pairs.length !== points.length ||
      points.some((label) => !currentLabels.has(label)) ||
      base.some((label) => !referenceLabels.has(label))
    ) {
      structurally_incompatible = true;
      note = `两侧观察期数不同（${points.length} 期 vs ${base.length} 期），缺少一一对应的时点配对`;
    }
  }
  if (!note && (!current.rows.length || !reference.rows.length)) {
    const side = current.rows.length ? "对照侧" : reference.rows.length ? "当前侧" : "两侧";
    note = `${side}结果为空（0 行），无法对比；可能是筛选值未命中，或受组织权限裁剪`;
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
          measure_title: m.title,
          ...(m.quantity && { quantity: m.quantity }),
          ...(m.value_unit && { value_unit: m.value_unit }),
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
  const reference_rows: (KernelRow | null)[] = current.rows.map(() => null);
  const reference_only: KernelRow[] = [];
  const positions = new Map(current.rows.map((row, i) => [row, i]));
  const valuesOf = (row: KernelRow): KernelRow =>
    Object.fromEntries(
      pairs.flatMap(({ m, other }) => (row[other.key] ? [[m.key, row[other.key]!]] : [])),
    );
  if (!structurally_incompatible) {
    let matched = false;
    let sharedKey = false;
    let ambiguous = 0;
    let currentOnly = 0;
    let referenceOnly = 0;
    const rows = indexRows(current, keys);
    const refs = indexRows(reference, keys, referenceLabels);
    for (const key of new Set([...rows.index.keys(), ...refs.index.keys()])) {
      const [row, ...moreRows] = rows.index.get(key) ?? [];
      const [base, ...moreBases] = refs.index.get(key) ?? [];
      if (row && base) sharedKey = true;
      // Repeated projected keys cannot support a one-to-one comparison.
      if (moreRows.length || moreBases.length)
        ambiguous += moreRows.length + moreBases.length + Number(!!row) + Number(!!base);
      else if (!base) currentOnly++;
      else if (!row) {
        referenceOnly++;
        const label = base.__clock_label?.value;
        reference_only.push({
          ...Object.fromEntries(keys.map((key) => [key, base[key]!])),
          ...(typeof label === "string" && {
            __clock_label: { value: referenceLabels.get(label)! },
          }),
          ...valuesOf(base),
        });
      } else {
        reference_rows[positions.get(row)!] = valuesOf(base);
        matched = true;
        deltas.push(...compare(row, base, Object.fromEntries(keys.map((k) => [k, row[k]!.value]))));
      }
    }
    // Rows under a hidden key cannot be told apart, so the two sides may hold the same ones.
    suppressed_delta_count += Math.max(rows.hidden, refs.hidden) * pairs.length;
    if (currentOnly && !capped(reference)) gaps.unmatched_current_count = currentOnly;
    if (referenceOnly && !capped(current)) gaps.unmatched_reference_count = referenceOnly;
    const limited =
      (gaps.unmatched_current_count ? 0 : currentOnly) +
      (gaps.unmatched_reference_count ? 0 : referenceOnly);
    if (limited) gaps.unmatched_limited_count = limited;
    if (ambiguous) gaps.ambiguous_key_count = ambiguous;
    if (unpaired_value_count) gaps.unpaired_value_count = unpaired_value_count;
    if (!matched && !note)
      note =
        keys.length && !sharedKey
          ? "两侧分组键值无交集，无法逐行对齐；可改为不分组，或按两侧共有的维度分组后再对比"
          : "两侧没有可唯一对齐的行，无法逐行对比";
  }
  const overall =
    !structurally_incompatible && current.overall_row && reference.overall_row
      ? compare(current.overall_row, reference.overall_row, {})
      : undefined;
  if (!note && !deltas.length)
    note = !gaps.unpaired_value_count
      ? "可对齐的数值都受最小样本量保护而隐藏，无法计算差值"
      : suppressed_delta_count
        ? "可对齐的数值受最小样本量保护或有一侧为空，无法计算差值"
        : "可对齐的数值至少有一侧为空，无法计算差值";
  return {
    ...labels,
    point_pairs,
    ...(!structurally_incompatible && {
      reference_rows,
      ...(reference_only.length && !capped(current) && { reference_only }),
      ...((current.view_spec.limit === undefined || current.overall_row) &&
        reference.overall_row && { reference_overall: valuesOf(reference.overall_row) }),
    }),
    comparable: !note,
    ...(structurally_incompatible && { structurally_incompatible: true as const }),
    ...(note && { note }),
    reference_row_count: reference.rows.length,
    measure_pairs: pairs.map(({ m, other }) => ({
      current: { key: m.key, title: m.title },
      reference: { key: other.key, title: other.title },
    })),
    ...(unpaired_measures && { unpaired_measures }),
    ...(exclusions.length && { reference_exclusions: exclusions }),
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
