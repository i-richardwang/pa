import {
  comparisonPair,
  deltasByRow,
  periodText,
  type KernelRow,
  type CrystalBoxPayload,
  type QueryComparison,
} from "@pa/kernel/protocol";

/** A shared comparison label cannot identify two different measures carried under the same key. */
export function distinctReference(comparison: QueryComparison | undefined, key: string) {
  const pair = comparison && comparisonPair(comparison, key);
  return pair && pair.reference.title !== pair.current.title ? pair.reference.title : undefined;
}

/** A figure or chart identifies the reference locally. A table names each pair in its header. */
export function comparisonNames(comparison: QueryComparison, key?: string) {
  const other = key && distinctReference(comparison, key);
  if (comparison.labels_by_measure) return { current: "当前", reference: other || "对照" };
  const { current_label: current, reference_label: label } = comparison;
  return { current, reference: other ? `${other} · ${periodText(label)}` : label };
}

export function comparisonLookup(payload: CrystalBoxPayload) {
  const paired = deltasByRow(payload);
  return (row: KernelRow, key: string) =>
    row[key]?.suppressed ? undefined : paired(row)?.get(key);
}
