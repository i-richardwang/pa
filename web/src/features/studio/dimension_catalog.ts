import {
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  type FilterValue,
  isValidIsoDate,
  type ViewFilter,
  type WorkspaceSource,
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
  values: readonly FilterValue[],
): ViewFilter[] {
  const rest = existing.filter((f) => f.column !== column || (f.op !== "eq" && f.op !== "in"));
  if (values.length === 0) return rest;
  if (values.length === 1) return [...rest, { column, op: "eq", value: values[0]! }];
  return [...rest, { column, op: "in", values: [...values] }];
}

/** Scalars with a natural order: their columns take range filters as well as value lists. */
export type OrderedScalar = "number" | "date" | "timestamp";
const ORDERED_SCALARS: ReadonlySet<string> = new Set(["number", "date", "timestamp"]);

/**
 * Columns every source of a card declares with the same ordered scalar. A source's own time
 * column is left out because the observation clock already governs it, and nothing is offered
 * over strict-anonymous sources.
 */
export function orderedColumns(
  sources: readonly WorkspaceSource[],
): { key: string; title: string; scalar: OrderedScalar }[] {
  if (sources.some((s) => s.privacy_tier === "strict_anonymous")) return [];
  return (sources[0]?.columns ?? []).flatMap((c) =>
    ORDERED_SCALARS.has(c.scalar) &&
    sources.every((s) =>
      s.columns.some(
        (d) =>
          d.name === c.name &&
          d.scalar === c.scalar &&
          !d.hidden &&
          !d.identity &&
          d.name !== s.time_column,
      ),
    )
      ? [{ key: c.name, title: c.title, scalar: c.scalar as OrderedScalar }]
      : [],
  );
}

const MINUTE_PRECISION_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** One typed bound of an ordered column as a filter value; `undefined` when it is not one. */
export function parseFilterBound(scalar: OrderedScalar, raw: string): number | string | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (scalar === "number") return Number.isFinite(Number(text)) ? Number(text) : undefined;
  const spaced = text.replace("T", " ");
  const value = MINUTE_PRECISION_RE.test(spaced) ? `${spaced}:00` : spaced;
  if (!isValidIsoDate(value) || (scalar === "date" && value.length > 10)) return undefined;
  return value;
}

/** A comma-separated list of bounds; `undefined` unless every item is a value of the scalar. */
export function parseFilterBounds(
  scalar: OrderedScalar,
  raw: string,
): (number | string)[] | undefined {
  const values = raw.split(/[,，]/).map((item) => parseFilterBound(scalar, item));
  return values.every((v) => v !== undefined) ? [...new Set(values)] : undefined;
}
