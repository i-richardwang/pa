import type {
  CrystalDimensionOption,
  CrystalBoxPayload,
  Scalar,
  ViewFilter,
  WorkspaceSource,
} from "@pa/kernel/protocol";

export { cardSourceIds, dimensionsForCard } from "@pa/kernel/protocol";
export type DrillTargetDimension = {
  columnKey: string;
  nextKey: string;
  nextTitle: string;
};

export function nextDrillDimension(
  currentGroupBy: readonly string[],
  available: readonly CrystalDimensionOption[],
  sources: readonly Pick<WorkspaceSource, "org_hierarchy">[] = [],
): DrillTargetDimension | undefined {
  const hierarchy =
    sources.map((s) => s.org_hierarchy ?? []).sort((a, b) => b.length - a.length)[0] ?? [];
  const availableMap = new Map(available.map((d) => [d.key, d]));
  const hierarchyIndices = currentGroupBy
    .map((key) => hierarchy.indexOf(key))
    .filter((idx) => idx >= 0);
  if (hierarchyIndices.length === 0) return undefined;
  const deepest = Math.max(...hierarchyIndices);
  const columnKey = hierarchy[deepest]!;
  for (let i = deepest + 1; i < hierarchy.length; i++) {
    const candidateKey = hierarchy[i]!;
    if (currentGroupBy.includes(candidateKey)) continue;
    const found = availableMap.get(candidateKey);
    if (found) return { columnKey, nextKey: found.key, nextTitle: found.title };
  }
  return undefined;
}

/** Active grouping dimension keys of a card payload (ViewSpec or certified dimensions param). */
export function activeGroupBy(payload: CrystalBoxPayload): string[] {
  if (payload.view_spec?.group_by !== undefined) return [...payload.view_spec.group_by];
  const dimParam = payload.param_defs.find((p) => p.type === "dimensions");
  if (dimParam) {
    const raw = payload.params[dimParam.name] ?? dimParam.default;
    if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  }
  return payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
}

/** Human-readable Chinese title of a source ID from workspace metadata. */
export function resolveSourceTitle(sourceId: string, sources: readonly WorkspaceSource[]): string {
  return sources.find((s) => s.id === sourceId)?.title ?? sourceId;
}

/** Human-readable Chinese title of a column key across visible workspace sources. */
export function resolveDimensionTitle(
  columnKey: string,
  sources: readonly WorkspaceSource[],
): string {
  for (const source of sources) {
    const col = source.columns.find((c) => c.name === columnKey);
    if (col) return col.title;
  }
  return columnKey;
}

/** Replaces or appends an equality/in filter for a column while preserving unrelated filters. */
export function upsertViewFilter(
  existing: readonly ViewFilter[],
  column: string,
  values: readonly Scalar[],
): ViewFilter[] {
  const rest = existing.filter((f) => f.column !== column || (f.op !== "eq" && f.op !== "in"));
  if (values.length === 0) return rest;
  if (values.length === 1) return [...rest, { column, op: "eq", value: values[0]! }];
  return [...rest, { column, op: "in", values: [...values] }];
}
