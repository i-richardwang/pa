import type {
  CrystalBoxPayload,
  Scalar,
  ViewFilter,
  WorkspaceColumn,
  WorkspaceSource,
} from "@pa/kernel/protocol";
import type { CrystalDimensionOption } from "@pa/result-view";

const ORG_HIERARCHY = [
  "organization_name",
  "department_t1_name",
  "department_t2_name",
  "department_t3_name",
  "department_name",
] as const;

const HIDDEN_TECHNICAL_COLUMNS = new Set([
  "department_id",
  "department_id_path",
  "org_id",
  "employee_id",
  "respondent_id",
]);

const DIMENSION_ORDER_PRIORITY = new Map<string, number>([
  ["organization_name", 1],
  ["department_t1_name", 2],
  ["department_t2_name", 3],
  ["department_t3_name", 4],
  ["department_name", 5],
  ["job_family_name", 10],
  ["job_level_band", 11],
  ["job_title", 12],
  ["work_location", 20],
  ["tenure_band", 21],
  ["age_band", 22],
  ["gender", 23],
  ["employment_type", 24],
  ["leave_type", 25],
  ["legal_entity_name", 30],
]);

function isGroupableColumn(source: WorkspaceSource, col: WorkspaceColumn): boolean {
  if (col.identity) return false;
  if (col.name === source.time_column) return false;
  if (col.scalar !== "string" && col.scalar !== "boolean") return false;
  if (HIDDEN_TECHNICAL_COLUMNS.has(col.name)) return false;
  if (source.privacy_tier === "strict_anonymous") {
    return Boolean(source.safe_slice_dimensions?.includes(col.name));
  }
  return true;
}

/** Non-survival source IDs read by a card run. */
export function cardSourceIds(
  payload: Pick<CrystalBoxPayload, "effective_watermarks">,
  sources: readonly WorkspaceSource[],
): string[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  return Object.keys(payload.effective_watermarks).filter(
    (id) => byId.get(id)?.role !== "entity_survival",
  );
}

/**
 * Common Chinese grouping/filtering dimensions supported by every non-survival source of a card.
 * Respects `strict_anonymous` safe_slice_dimensions and viewer withheld columns.
 */
export function dimensionsForCard(
  payload: Pick<CrystalBoxPayload, "effective_watermarks" | "columns">,
  sources: readonly WorkspaceSource[],
): CrystalDimensionOption[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const activeSources = cardSourceIds(payload, sources)
    .map((id) => byId.get(id))
    .filter((s): s is WorkspaceSource => s !== undefined);
  if (activeSources.length === 0) {
    return payload.columns
      .filter((c) => c.role === "dimension")
      .map((c) => ({
        key: c.key,
        title: c.title,
        ...(c.ordered_values && { ordered_values: c.ordered_values }),
      }));
  }

  let shared: Map<string, CrystalDimensionOption> | null = null;
  for (const source of activeSources) {
    const next = new Map<string, CrystalDimensionOption>();
    for (const col of source.columns) {
      if (!isGroupableColumn(source, col)) continue;
      if (shared && !shared.has(col.name)) continue;
      const existing = shared?.get(col.name);
      next.set(col.name, {
        key: col.name,
        title: existing?.title ?? col.title,
        ...(existing?.ordered_values
          ? { ordered_values: existing.ordered_values }
          : col.ordered_values
            ? { ordered_values: col.ordered_values }
            : {}),
      });
    }
    shared = next;
  }

  return [...(shared?.values() ?? [])].toSorted((a, b) => {
    const pa = DIMENSION_ORDER_PRIORITY.get(a.key) ?? 100;
    const pb = DIMENSION_ORDER_PRIORITY.get(b.key) ?? 100;
    if (pa !== pb) return pa - pb;
    return a.title.localeCompare(b.title, "zh-CN");
  });
}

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
