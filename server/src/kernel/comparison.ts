import type { CrystalBoxPayload, QueryComparison, KernelRow, Scalar } from "@pa/kernel";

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
  const points = new Map(p.meta.clock_points.map((label, i) => [label, i]));
  const clocked = p.columns.some((c) => c.role === "clock");
  for (const row of p.rows) {
    if (keys.some((k) => !row[k] || row[k]?.suppressed)) continue;
    const label = row.__clock_label?.value;
    const clock = byIndex ? points.get(String(label)) : label;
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
): QueryComparison {
  const alignClockByIndex = options.kind === "yoy" || options.kind === "mom";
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
  if (sameDimensions) {
    const refs = indexRows(reference, keys, alignClockByIndex);
    for (const [key, row] of indexRows(current, keys, alignClockByIndex)) {
      const base = refs.get(key);
      if (!row || !base) continue;
      for (const entry of compare(
        row,
        base,
        Object.fromEntries(keys.map((k) => [k, row[k]!.value])),
      )) {
        if (deltas.length < 200) deltas.push(entry);
        else truncated = true;
      }
    }
  }
  const overall =
    current.overall_row &&
    reference.overall_row &&
    compare(current.overall_row, reference.overall_row, {});
  let note: string | undefined;
  if (!sameDimensions) note = "两侧分组维度不同，无法逐行对齐对比";
  else if (!pairs.length) note = "两侧没有可配对的数值指标列";
  else if (!reference.rows.length && current.rows.length)
    note =
      "对照侧结果为空（0 行），请用 lookup 核对筛选值或组织全名（也可能受组织权限裁剪），禁止将对照侧报为 0";
  else if (
    current.rows.length &&
    reference.rows.length &&
    !deltas.length &&
    !suppressed_delta_count
  )
    note =
      "两侧分组键值无交集，无法逐行对齐（例如按组织分组却分别限定了不同组织）；跨组织或跨单值对比请将 group_by 设为 [] 或改按共有维度分组";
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
