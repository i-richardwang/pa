import type { CrystalBoxPayload, Scalar, ViewFilter, WorkspaceSource } from "@pa/kernel/protocol";
import type { CrystalDimensionOption } from "@pa/result-view";

const ORG_HIERARCHY = [
  "organization_name",
  "department_t1_name",
  "department_t2_name",
  "department_t3_name",
  "department_name",
] as const;

export { cardSourceIds, dimensionsForCard } from "@pa/kernel/protocol";
export type DrillTargetDimension = {
  columnKey: string;
  nextKey: string;
  nextTitle: string;
};

/**
 * Resolves the next finer org-hierarchy dimension available for one-click org drill-down
 * (e.g. `organization_name` -> `department_t1_name` or `department_name`).
 */
export function nextDrillDimension(
  currentGroupBy: readonly string[],
  available: readonly CrystalDimensionOption[],
): DrillTargetDimension | undefined {
  const availableMap = new Map(available.map((d) => [d.key, d]));
  const hierarchyIndices = currentGroupBy
    .map((key) => ORG_HIERARCHY.indexOf(key as (typeof ORG_HIERARCHY)[number]))
    .filter((idx) => idx >= 0);
  if (hierarchyIndices.length === 0) return undefined;
  const deepest = Math.max(...hierarchyIndices);
  const columnKey = ORG_HIERARCHY[deepest]!;
  for (let i = deepest + 1; i < ORG_HIERARCHY.length; i++) {
    const candidateKey = ORG_HIERARCHY[i]!;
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
  const rest = existing.filter((f) => f.column !== column);
  if (values.length === 0) return rest;
  if (values.length === 1) return [...rest, { column, op: "eq", value: values[0]! }];
  return [...rest, { column, op: "in", values: [...values] }];
}
