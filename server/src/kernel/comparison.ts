import type {
  BaselineDeltaEntry,
  CrystalBoxPayload,
  QueryComparison,
  KernelRow,
  QuantityKind,
  Scalar,
} from "@pa/kernel";
import { ANALYZE_ROW_CAP } from "./agent_format.ts";

const quantities: Record<QuantityKind, string> = {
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
  "kind" | "current_label" | "reference_label" | "diff"
>;

const measures = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "measure" && c.scalar === "number");
const dimensions = (p: CrystalBoxPayload) =>
  p.columns.filter((c) => c.role === "dimension").map((c) => c.key);

function indexRows(p: CrystalBoxPayload, keys: string[], byIndex: boolean) {
  const index = new Map<string, KernelRow | null>();
  const points = byIndex ? new Map(p.meta.clock_points.map((label, i) => [label, i])) : undefined;
  const clocked = p.columns.some((c) => c.role === "clock");
  for (const row of p.rows) {
    if (keys.some((k) => !row[k] || row[k]?.suppressed)) continue;
    const label = row.__clock_label?.value;
    const clock = points ? points.get(String(label)) : label;
    if (clocked && (clock == null || row.__clock_label?.suppressed)) continue;
    const key = JSON.stringify([...keys.map((k) => row[k]?.value), clock]);
    // Ambiguous projected keys cannot support a one-to-one comparison.
    index.set(key, index.has(key) ? null : row);
  }
  return index;
}

export function alignComparison(
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  options: ComparisonOptions,
  { maxDeltas = ANALYZE_ROW_CAP, includeOverall = true } = {},
): QueryComparison {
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
    note = `${side}结果为空（0 行），请用 lookup 核对筛选值或组织全名（也可能受组织权限裁剪），禁止将空结果报为 0`;
  } else if (hasClock(current) !== hasClock(reference))
    note = "两侧观察时点结构不同（单期 vs 多期），无法逐行对齐对比";
  else if (!sameDimensions) note = "两侧分组维度不同，无法逐行对齐对比";
  else if (!pairs.length) note = "两侧没有可配对的数值指标列";
  else if (conflict) {
    const label = (q?: QuantityKind) => (q ? quantities[q] : "未标注");
    note = `两侧指标量纲不同（${label(conflict.m.quantity)} vs ${label(conflict.other.quantity)}），不能直接相减对比`;
  } else if (hasClock(current)) {
    const points = new Set(reference.meta.clock_points);
    if (!current.meta.clock_points.some((label) => points.has(label))) {
      if (current.meta.clock_points.length !== reference.meta.clock_points.length)
        note = "两侧观察时点无交集且期数不同，无法逐期对齐对比";
      else alignClockByIndex = true;
    }
  }
  let suppressed_delta_count = 0;
  function compare(row: KernelRow, base: KernelRow, key_values: Record<string, Scalar>) {
    return pairs.flatMap(({ m, other }) => {
      const a = row[m.key],
        b = base[other.key];
      if (a?.suppressed || b?.suppressed) {
        suppressed_delta_count++;
        return [];
      }
      if (typeof a?.value !== "number" || typeof b?.value !== "number") return [];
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
          quantity: m.quantity,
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
  let truncated = false;
  if (!note) {
    let matched = false;
    let sharedKey = false;
    const refs = indexRows(reference, keys, alignClockByIndex);
    for (const [key, row] of indexRows(current, keys, alignClockByIndex)) {
      const base = refs.get(key);
      if (base !== undefined) sharedKey = true;
      if (!row || !base) continue;
      matched = true;
      for (const entry of compare(
        row,
        base,
        Object.fromEntries(keys.map((k) => [k, row[k]!.value])),
      )) {
        if (deltas.length < maxDeltas) deltas.push(entry);
        else truncated = true;
      }
    }
    if (!matched)
      note =
        keys.length && !sharedKey
          ? "两侧分组键值无交集，无法逐行对齐；跨组织或跨单值对比请将 group_by 设为 [] 或改按共有维度分组"
          : "两侧没有可唯一对齐的行，无法逐行对比";
  }
  const overall =
    includeOverall && !note && current.overall_row && reference.overall_row
      ? compare(current.overall_row, reference.overall_row, {})
      : undefined;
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
    ...(truncated && { truncated }),
  };
}

export function alignBaselineDeltas(derived: CrystalBoxPayload, baseline: CrystalBoxPayload) {
  const { comparable, deltas, suppressed_delta_count } = alignComparison(
    derived,
    baseline,
    { kind: "baseline", current_label: derived.title, reference_label: baseline.title },
    { maxDeltas: Infinity, includeOverall: false },
  );
  return {
    comparable,
    suppressed_delta_count,
    deltas: deltas.map(
      (d): BaselineDeltaEntry => ({
        key_values:
          d.clock_label === undefined
            ? d.key_values
            : { ...d.key_values, __clock_label: d.clock_label },
        measure_key: d.measure_key,
        measure_title: d.measure_title,
        ...(d.quantity && { quantity: d.quantity }),
        baseline_value: d.reference_value,
        derived_value: d.current_value,
        diff: d.diff,
        pct_change: d.pct_change,
      }),
    ),
  };
}
