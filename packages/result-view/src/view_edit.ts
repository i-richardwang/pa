import {
  activeGroupBy,
  canonical,
  type CardHierarchy,
  cardGrouping,
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  type FilterValue,
  isLocalMetricRef,
  isValidIsoDate,
  type KernelOrgDepartment,
  type KernelOrgDirectoryView,
  MAX_RESULT_ROWS,
  type MetricUse,
  type OutputColumn,
  own,
  regroupable,
  sameMeasureSource,
  type Scalar,
  scalarLabel,
  type ScalarType,
  type ScopedOrgScope,
  type ViewFilter,
  type ViewMetricRef,
} from "@pa/kernel/protocol";
import type { CardHost, DrillHistoryEntry, ViewEditPatch } from "./card_host.ts";

export type { DrillHistoryEntry } from "./card_host.ts";

type Dimensions = readonly CrystalDimensionOption[] | undefined;

type Origin = Pick<MetricUse, "unit_id" | "measure_key">;

export function columnOrigin(payload: CrystalBoxPayload, key: string): Origin | undefined {
  const use = own(payload.reading.uses, key);
  return use && { unit_id: use.unit_id, measure_key: use.measure_key };
}

export const sameOrigin = (a: Origin | undefined, b: Origin | undefined) =>
  a && b ? sameMeasureSource(a, b) : a === b;

export function columnTitle(
  key: string,
  dimensions: Dimensions,
  columns: readonly OutputColumn[],
): string {
  const column = columns.find((c) => c.key === key);
  if (column?.role === "measure") return column.title;
  return dimensions?.find((d) => d.key === key)?.title ?? column?.title ?? key;
}

/**
 * Name of a metric of the view: that of the column it is renamed to, which tells two calls of one
 * metric apart, else the metric's own, in the catalog or in the card.
 */
export function metricTitle(
  ref: ViewMetricRef,
  { reading: { measures, uses } }: Pick<CrystalBoxPayload, "reading">,
  available: NonNullable<CardHost["availableMetrics"]> = [],
): string {
  const local = isLocalMetricRef(ref);
  const useValues = Object.values(uses);
  return (
    measures.find((m) => m.key === ref.as)?.title ??
    (!local ? available.find((m) => m.id === ref.unit_id)?.title : undefined) ??
    useValues.find((use) => use.unit_id === ref.unit_id && Boolean(use.local) === local)?.title ??
    useValues.find((use) => use.unit_id === ref.unit_id)?.title ??
    ref.unit_id
  );
}

/** Replaces the membership filter of a column, keeping every other filter. */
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

export type DrillValue = string | boolean;

export type OrgDrill = {
  column: string;
  next: { key: string; title: string };
  hierarchy?: CardHierarchy;
  candidates?: readonly { key: string; title: string }[];
  allowNull?: true;
};

export type DrillBack = {
  value: string;
  level: string;
  parent: string;
  patch: ViewEditPatch;
};

function effectiveHierarchies(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "hierarchies" | "orgHierarchy">,
): readonly CardHierarchy[] {
  const declared = host.hierarchies ?? payload.controls?.hierarchies;
  if (declared && declared.length > 0) return declared;
  const legacy = host.orgHierarchy ?? payload.controls?.org_hierarchy ?? [];
  return legacy.length >= 2 ? [{ id: "org", title: "组织架构", levels: legacy }] : [];
}

/** Every finer hierarchy level a card can drill into, one per active hierarchy chain. */
export function allDrills(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "hierarchies" | "orgHierarchy" | "dimensions" | "membershipOnly">,
): OrgDrill[] {
  const hierarchies = effectiveHierarchies(payload, host);
  const dims = host.dimensions ?? payload.controls?.dimensions;
  if (!host.edit || !hierarchies.length || !regroupable(payload)) return [];
  const membershipOnly = Boolean(host.membershipOnly ?? payload.controls?.membership_only);
  const { fixed, extra, axes } = cardGrouping(payload);
  const drills: OrgDrill[] = [];
  const usedColumns = new Set<string>();
  for (const hierarchy of hierarchies) {
    const { levels } = hierarchy;
    if (levels.length < 2) continue;
    const deepest = Math.max(...axes.map((key) => levels.indexOf(key)));
    if (deepest < 0) continue;
    const column = levels[deepest]!;
    if (usedColumns.has(column)) continue;
    if (fixed.includes(column) || !extra.includes(column)) continue;
    if (dims && !dims.some((d) => d.key === column)) continue;
    const candidates: { key: string; title: string }[] = [];
    for (const key of levels.slice(deepest + 1)) {
      if (axes.includes(key)) continue;
      const next = dims?.find((d) => d.key === key && d.groupable);
      if (next) candidates.push({ key, title: next.title });
    }
    if (candidates.length > 0) {
      usedColumns.add(column);
      const allowNull =
        !membershipOnly &&
        Boolean(hierarchy.level_tiers && own(hierarchy.level_tiers, column)) &&
        (deepest > 0 || Boolean(hierarchy.trimmed_coarser));
      drills.push({
        column,
        next: candidates[0]!,
        ...(hierarchy.level_tiers ? { hierarchy } : {}),
        ...(hierarchy.level_tiers && candidates.length > 1 ? { candidates } : {}),
        ...(allowNull ? { allowNull: true } : {}),
      });
    }
  }
  return drills;
}

/** The finer hierarchy level a card grouped by any declared hierarchy can drill into. */
export function orgDrill(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "hierarchies" | "orgHierarchy" | "dimensions" | "membershipOnly">,
): OrgDrill | undefined {
  return allDrills(payload, host)[0];
}

/** The unit a hierarchy cell names; an unclassified or hidden group leads nowhere. */
export function drillUnit(cell: { raw: Scalar; suppressed?: boolean }): DrillValue | undefined {
  if (cell.suppressed) return undefined;
  if (typeof cell.raw === "string") return cell.raw || undefined;
  if (typeof cell.raw === "boolean") return cell.raw;
  return undefined;
}

/** Whether a null cell on an optional intermediate tier can drill down via `is_null`. */
export function canDrillNullCell(
  cell: { raw: Scalar; suppressed?: boolean },
  drill: OrgDrill | undefined,
): boolean {
  return Boolean(drill?.allowNull) && cell.raw === null && !cell.suppressed;
}

interface CompiledScopeClause {
  orgs: ReadonlySet<string>;
  deptIds: ReadonlySet<string>;
}

interface DirectoryIndex {
  departments: readonly KernelOrgDepartment[];
  byId: ReadonlyMap<string, KernelOrgDepartment>;
  children: ReadonlyMap<string | null, readonly KernelOrgDepartment[]>;
  orgSet: ReadonlySet<string>;
  nodesByTierAndLabel: ReadonlyMap<string, ReadonlyMap<string, readonly KernelOrgDepartment[]>>;
  pathSegments: ReadonlyMap<string, readonly string[]>;
  ancestorIds: ReadonlyMap<string, readonly string[]>;
  scopeByRef: WeakMap<readonly ScopedOrgScope[], ReadonlySet<string>>;
  scopeByKey: Map<string, ReadonlySet<string>>;
}

const SCOPE_CACHE_LIMIT = 32;
const directoryIndexCache = new WeakMap<KernelOrgDirectoryView, DirectoryIndex>();

function setBounded<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getDirectoryIndex(orgDirectory: KernelOrgDirectoryView): DirectoryIndex {
  const cached = directoryIndexCache.get(orgDirectory);
  if (cached) return cached;

  const { departments } = orgDirectory;
  const byId = new Map<string, KernelOrgDepartment>();
  const children = new Map<string | null, KernelOrgDepartment[]>();
  const nodesByTierAndLabel = new Map<string, Map<string, KernelOrgDepartment[]>>();
  const pathSegments = new Map<string, readonly string[]>();

  const addTierLabel = (tier: string, label: string, node: KernelOrgDepartment) => {
    let byLabel = nodesByTierAndLabel.get(tier);
    if (!byLabel) {
      byLabel = new Map();
      nodesByTierAndLabel.set(tier, byLabel);
    }
    let list = byLabel.get(label);
    if (!list) {
      list = [];
      byLabel.set(label, list);
    }
    list.push(node);
  };

  for (const node of departments) {
    byId.set(node.department_id, node);
    let siblings = children.get(node.parent_id);
    if (!siblings) {
      siblings = [];
      children.set(node.parent_id, siblings);
    }
    siblings.push(node);
    if (node.tier_key) {
      addTierLabel(node.tier_key, node.department_name, node);
      if (node.represents_org !== undefined && node.represents_org !== node.department_name) {
        addTierLabel(node.tier_key, node.represents_org, node);
      }
    }
    pathSegments.set(
      node.department_id,
      node.department_id_path.split("/").filter((segment) => segment.length > 0),
    );
  }

  const ancestorIds = new Map<string, readonly string[]>();
  for (const node of departments) {
    const ids = new Set<string>();
    for (
      let cur: KernelOrgDepartment | undefined = node;
      cur && !ids.has(cur.department_id);
      cur = cur.parent_id !== null ? byId.get(cur.parent_id) : undefined
    ) {
      ids.add(cur.department_id);
    }
    for (const segment of pathSegments.get(node.department_id) ?? []) {
      ids.add(segment);
    }
    ancestorIds.set(node.department_id, [...ids]);
  }

  const index: DirectoryIndex = {
    departments,
    byId,
    children,
    orgSet: new Set(orgDirectory.organizations),
    nodesByTierAndLabel,
    pathSegments,
    ancestorIds,
    scopeByRef: new WeakMap(),
    scopeByKey: new Map(),
  };
  directoryIndexCache.set(orgDirectory, index);
  return index;
}

function nodeDirectlyMatchesCompiledClause(
  node: KernelOrgDepartment,
  clause: CompiledScopeClause,
  index: DirectoryIndex,
): boolean {
  if (
    (node.represents_org !== undefined && clause.orgs.has(node.represents_org)) ||
    (node.organization !== null && clause.orgs.has(node.organization))
  ) {
    return true;
  }
  if (clause.deptIds.size === 0) return false;
  const ids = index.ancestorIds.get(node.department_id);
  if (!ids) return false;
  for (const id of ids) {
    if (clause.deptIds.has(id)) return true;
  }
  return false;
}

/**
 * Department ids that belong to at least one node directly admitted by EVERY scope clause,
 * completed upward along `parent_id` only after intersecting all clauses.
 */
function scopeIntersectingIds(
  scopeClauses: readonly ScopedOrgScope[],
  index: DirectoryIndex,
): ReadonlySet<string> {
  const byRef = index.scopeByRef.get(scopeClauses);
  if (byRef) return byRef;

  const key = canonical(scopeClauses);
  const byKey = index.scopeByKey.get(key);
  if (byKey) {
    index.scopeByRef.set(scopeClauses, byKey);
    return byKey;
  }

  const compiled: CompiledScopeClause[] = scopeClauses.map((clause) => ({
    orgs: new Set(clause.organizations ?? []),
    deptIds: new Set(clause.department_ids ?? []),
  }));
  const intersecting = new Set<string>();
  for (const node of index.departments) {
    if (compiled.every((clause) => nodeDirectlyMatchesCompiledClause(node, clause, index))) {
      intersecting.add(node.department_id);
    }
  }
  for (const id of [...intersecting]) {
    let parentId = index.byId.get(id)?.parent_id ?? null;
    while (parentId !== null && !intersecting.has(parentId)) {
      intersecting.add(parentId);
      parentId = index.byId.get(parentId)?.parent_id ?? null;
    }
  }

  setBounded(index.scopeByKey, key, intersecting, SCOPE_CACHE_LIMIT);
  index.scopeByRef.set(scopeClauses, intersecting);
  return intersecting;
}

function nodeMatchesCoarserFilters(
  node: KernelOrgDepartment,
  filters: readonly ViewFilter[],
  hierarchy: CardHierarchy,
  drillColumn: string,
  byId: ReadonlyMap<string, KernelOrgDepartment>,
): boolean {
  if (filters.length === 0) return true;
  const levelTiers = hierarchy.level_tiers;
  if (!levelTiers) return true;
  const currentIndex = hierarchy.levels.indexOf(drillColumn);
  if (currentIndex <= 0) return true;
  const coarser = new Set(hierarchy.levels.slice(0, currentIndex));
  const topColumn = hierarchy.levels[0];

  for (const f of filters) {
    if (!coarser.has(f.column)) continue;
    const requiredTier = own(levelTiers, f.column);
    if (!requiredTier) continue;
    if (f.op !== "eq" && f.op !== "in" && f.op !== "is_null") continue;

    let foundTier = false;
    let matchedTier = false;
    const allowed =
      f.op === "eq"
        ? typeof f.value === "string"
          ? new Set([f.value])
          : new Set<string>()
        : f.op === "in"
          ? new Set(f.values.filter((v): v is string => typeof v === "string"))
          : undefined;

    const visited = new Set<string>([node.department_id]);
    let parentId = node.parent_id;
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId);
      const ancestor = byId.get(parentId);
      if (!ancestor) break;
      if (ancestor.tier_key === requiredTier) {
        foundTier = true;
        if (
          allowed &&
          (allowed.has(ancestor.department_name) ||
            (ancestor.represents_org !== undefined && allowed.has(ancestor.represents_org)))
        ) {
          matchedTier = true;
        }
        break;
      }
      parentId = ancestor.parent_id;
    }

    if (f.op === "is_null") {
      if (foundTier) return false;
      continue;
    }
    if (foundTier) {
      if (!matchedTier) return false;
      continue;
    }
    // Pruned partial directories may omit the root org node while retaining `organization`.
    if (f.column === topColumn && node.organization !== null && allowed?.has(node.organization)) {
      continue;
    }
    return false;
  }
  return true;
}

/**
 * Resolves the target level for clicking one cell in a drillable hierarchy: narrows candidate
 * directory nodes by `org_scope` and coarser filters, and skips optional intermediate tiers only
 * when every matched node agrees on the same deeper target.
 */
export function resolveDrillTarget(
  payload: CrystalBoxPayload,
  drill: OrgDrill,
  value: DrillValue | null,
  orgDirectory?: KernelOrgDirectoryView,
): { key: string; title: string } {
  if (typeof value !== "string") return drill.next;
  const levelTiers = drill.hierarchy?.level_tiers;
  const candidates = drill.candidates;
  if (!levelTiers || !candidates || candidates.length < 2 || !orgDirectory?.departments.length) {
    return drill.next;
  }
  const fromTier = own(levelTiers, drill.column);
  if (!fromTier) return drill.next;

  const index = getDirectoryIndex(orgDirectory);
  const rawCandidates = index.nodesByTierAndLabel.get(fromTier)?.get(value);
  if (!rawCandidates?.length) return drill.next;

  const scopeClauses = payload.view_spec.org_scope ?? [];
  const intersecting =
    scopeClauses.length > 0 ? scopeIntersectingIds(scopeClauses, index) : undefined;
  const filters = payload.view_spec.filters ?? [];
  const matched = rawCandidates.filter(
    (d) =>
      (!intersecting || intersecting.has(d.department_id)) &&
      nodeMatchesCoarserFilters(d, filters, drill.hierarchy!, drill.column, index.byId),
  );
  if (matched.length === 0) return drill.next;

  const firstTier = own(levelTiers, candidates[0]!.key);
  let agreedTarget: { key: string; title: string } | undefined;

  for (const node of matched) {
    const descendantTiers = new Set<string>();
    const visited = new Set<string>([node.department_id]);
    const queue = [node.department_id];
    let head = 0;
    let foundFirstTier = false;
    while (head < queue.length && !foundFirstTier) {
      const id = queue[head++]!;
      for (const child of index.children.get(id) ?? []) {
        if (visited.has(child.department_id)) continue;
        visited.add(child.department_id);
        if (intersecting && !intersecting.has(child.department_id)) continue;
        if (child.tier_key) {
          descendantTiers.add(child.tier_key);
          if (firstTier && child.tier_key === firstTier) {
            foundFirstTier = true;
            break;
          }
        }
        queue.push(child.department_id);
      }
    }

    let nodeTarget = drill.next;
    if (descendantTiers.size > 0 && firstTier && !descendantTiers.has(firstTier)) {
      for (const candidate of candidates.slice(1)) {
        const tier = own(levelTiers, candidate.key);
        if (tier && descendantTiers.has(tier)) {
          nodeTarget = candidate;
          break;
        }
      }
    }

    if (agreedTarget === undefined) {
      agreedTarget = nodeTarget;
    } else if (agreedTarget.key !== nodeTarget.key) {
      return drill.next;
    }
  }

  return agreedTarget ?? drill.next;
}

export function drillPatch(
  payload: CrystalBoxPayload,
  drill: OrgDrill,
  value: DrillValue | null,
  orgDirectory?: KernelOrgDirectoryView,
) {
  const target = resolveDrillTarget(payload, drill, value, orgDirectory).key;
  const existing = payload.view_spec.filters ?? [];
  const rest = existing.filter(
    (f) => f.column !== drill.column || (f.op !== "eq" && f.op !== "in" && f.op !== "is_null"),
  );
  const pinned: ViewFilter =
    value === null
      ? { column: drill.column, op: "is_null" }
      : { column: drill.column, op: "eq", value };
  return {
    group_by: activeGroupBy(payload).map((key) => (key === drill.column ? target : key)),
    filters: [...rest, pinned],
  } satisfies ViewEditPatch;
}

function sameViewFilter(a: ViewFilter, b: ViewFilter): boolean {
  if (a.column !== b.column || a.op !== b.op) return false;
  if ("value" in a && "value" in b) return a.value === b.value;
  if ("values" in a && "values" in b) {
    return a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
  }
  return true;
}

/** Keeps drill history entries whose applied filter and grouping chain still match `payload`. */
export function pruneDrillHistory(
  history: readonly DrillHistoryEntry[],
  payload: CrystalBoxPayload,
): DrillHistoryEntry[] {
  if (history.length === 0) return [];
  const groupBy = activeGroupBy(payload);
  const filters = payload.view_spec.filters ?? [];
  const expectedByHierarchy = new Map<string, Set<string>>();
  const keptReversed: DrillHistoryEntry[] = [];

  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    if (!filters.some((f) => sameViewFilter(f, entry.appliedFilter))) continue;
    if (entry.kind === "filter") {
      keptReversed.push(entry);
      continue;
    }
    let expected = expectedByHierarchy.get(entry.hierarchyId);
    if (!expected) {
      expected = new Set(groupBy);
      expectedByHierarchy.set(entry.hierarchyId, expected);
    }
    if (!expected.has(entry.toColumn)) continue;
    keptReversed.push(entry);
    expected.delete(entry.toColumn);
    expected.add(entry.fromColumn);
  }
  return keptReversed.reverse();
}

/** Records a drill step together with the column's original filters so returning restores them losslessly. */
export function recordDrillHistory(
  history: readonly DrillHistoryEntry[],
  payload: CrystalBoxPayload,
  drill: OrgDrill,
  value: DrillValue | null,
  host?: Pick<CardHost, "hierarchies" | "orgHierarchy" | "dimensions" | "orgDirectory">,
): DrillHistoryEntry[] {
  const target = resolveDrillTarget(payload, drill, value, host?.orgDirectory);
  const existing = payload.view_spec.filters ?? [];
  const previousColumnFilters = existing.filter(
    (f) => f.column === drill.column && (f.op === "eq" || f.op === "in" || f.op === "is_null"),
  );
  const appliedFilter: ViewFilter =
    value === null
      ? { column: drill.column, op: "is_null" }
      : { column: drill.column, op: "eq", value };
  const hierarchies = host ? effectiveHierarchies(payload, host) : [];
  const hierarchyId =
    drill.hierarchy?.id ??
    hierarchies.find((h) => h.levels.includes(drill.column) && h.levels.includes(target.key))?.id ??
    drill.column;
  const dims = host?.dimensions ?? payload.controls?.dimensions;
  const fromTitle = columnTitle(drill.column, dims, payload.columns);
  const entry: DrillHistoryEntry = {
    hierarchyId,
    fromColumn: drill.column,
    toColumn: target.key,
    valueLabel: value === null ? `直属（无${fromTitle}）` : scalarLabel(value),
    previousColumnFilters,
    appliedFilter,
  };
  return [...pruneDrillHistory(history, payload), entry];
}

/** Builds a lossless drill-back patch from a recorded history entry, removing only `appliedFilter` and restoring `previousColumnFilters`. */
export function drillBackFromHistory(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "hierarchies" | "orgHierarchy" | "dimensions">,
  entry: DrillHistoryEntry,
): DrillBack | undefined {
  const dims = host.dimensions ?? payload.controls?.dimensions;
  const { required, axes } = cardGrouping(payload);
  const groupBy = activeGroupBy(payload);
  const filters = payload.view_spec.filters ?? [];
  if (entry.kind === "filter") {
    if (!filters.some((f) => sameViewFilter(f, entry.appliedFilter))) return;
    return {
      parent: "原范围",
      level: columnTitle(entry.appliedFilter.column, dims, payload.columns),
      value: entry.valueLabel,
      patch: {
        require_same_org_scope: true,
        filters: filters.filter((f) => !sameViewFilter(f, entry.appliedFilter)),
      },
    };
  }
  if (!groupBy.includes(entry.toColumn) || required.includes(entry.toColumn)) return undefined;
  if (axes.includes(entry.fromColumn)) return undefined;
  if (dims && !dims.some((d) => d.key === entry.fromColumn && d.groupable)) return undefined;
  if (!filters.some((f) => sameViewFilter(f, entry.appliedFilter))) return undefined;

  const restored = filters.filter((f) => !sameViewFilter(f, entry.appliedFilter));
  for (const prev of entry.previousColumnFilters) {
    if (!restored.some((f) => sameViewFilter(f, prev))) {
      restored.push(prev);
    }
  }
  const parentTitle = columnTitle(entry.fromColumn, dims, payload.columns);
  return {
    value: entry.valueLabel,
    level: columnTitle(entry.toColumn, dims, payload.columns),
    parent: parentTitle,
    patch: {
      group_by: groupBy.map((key) => (key === entry.toColumn ? entry.fromColumn : key)),
      filters: restored,
    },
  };
}

/**
 * Every way back up from drilled hierarchy levels: prefers valid recorded drill history for
 * lossless filter restoration, falling back to inferring from the view's deepest drilled level.
 */
export function allDrillBacks(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "hierarchies" | "orgHierarchy" | "dimensions">,
  drillHistory?: readonly DrillHistoryEntry[],
): DrillBack[] {
  if (!host.edit) return [];
  const history = drillHistory?.length ? pruneDrillHistory(drillHistory, payload) : [];
  const filter = history.findLast((e) => e.kind === "filter");
  const back = filter && drillBackFromHistory(payload, host, filter);
  const backs: DrillBack[] = back ? [back] : [];
  if (!regroupable(payload)) return backs;
  const hierarchies = effectiveHierarchies(payload, host);
  const dims = host.dimensions ?? payload.controls?.dimensions;
  const { required, axes } = cardGrouping(payload);
  const groupBy = activeGroupBy(payload);
  const filters = payload.view_spec.filters ?? [];
  const activeHistory = history.filter((e) => e.kind !== "filter");
  const usedLevels = new Set<string>();
  for (const { id, levels } of hierarchies) {
    const historyEntry =
      activeHistory.findLast(
        (entry) =>
          entry.hierarchyId === id &&
          groupBy.includes(entry.toColumn) &&
          !usedLevels.has(entry.toColumn),
      ) ??
      activeHistory.findLast(
        (entry) =>
          levels.includes(entry.fromColumn) &&
          levels.includes(entry.toColumn) &&
          groupBy.includes(entry.toColumn) &&
          !usedLevels.has(entry.toColumn),
      );
    if (historyEntry) {
      const fromHistory = drillBackFromHistory(payload, host, historyEntry);
      if (fromHistory) {
        usedLevels.add(historyEntry.toColumn);
        backs.push(fromHistory);
        continue;
      }
    }

    let level: string | undefined;
    let deepestIndex = 0;
    for (const key of groupBy) {
      const index = levels.indexOf(key);
      if (index > deepestIndex && !required.includes(key) && !usedLevels.has(key)) {
        deepestIndex = index;
        level = key;
      }
    }
    if (!level) continue;
    for (const parent of levels.slice(0, deepestIndex).toReversed()) {
      const pinned = filters.find(
        (f) => f.column === parent && (f.op === "eq" || f.op === "is_null"),
      );
      if (!pinned || axes.includes(parent)) continue;
      if (dims && !dims.some((d) => d.key === parent && d.groupable)) continue;
      usedLevels.add(level);
      const parentTitle = columnTitle(parent, dims, payload.columns);
      backs.push({
        value: pinned.op === "eq" ? scalarLabel(pinned.value) : `直属（无${parentTitle}）`,
        level: columnTitle(level, dims, payload.columns),
        parent: parentTitle,
        patch: {
          group_by: groupBy.map((key) => (key === level ? parent : key)),
          filters: filters.filter((f) => f !== pinned),
        },
      });
      break;
    }
  }
  return backs;
}

/**
 * The way back up from a drilled card, read from the view itself: it is grouped by a finer
 * hierarchy level and pinned to one value (or `is_null`) of any coarser ancestor level.
 */
export function orgDrillBack(
  payload: CrystalBoxPayload,
  host: Pick<CardHost, "edit" | "hierarchies" | "orgHierarchy" | "dimensions">,
  drillHistory?: readonly DrillHistoryEntry[],
): DrillBack | undefined {
  return allDrillBacks(payload, host, drillHistory)[0];
}

/**
 * Names a view's organization scope. One clause is named by its one unit or the count of them;
 * several, such as a tile's own scope under a board viewport, read as their intersection.
 */
export function orgScopeLabel(
  scope: readonly ScopedOrgScope[] | undefined,
  labels: Readonly<Record<string, string>> = {},
): string {
  if (!scope?.length) return "全部可见范围";
  return scope
    .map(({ organizations: orgs = [], department_ids: ids = [] }) => {
      const total = orgs.length + ids.length;
      if (total === 0) return "空范围";
      const only = orgs[0] ?? (ids[0] && own(labels, ids[0]));
      return total === 1 && only ? only : `已选 ${total} 个组织范围`;
    })
    .join(" ∩ ");
}

/** How a filter is edited: membership collapses `eq`/`in` and `neq`/`not_in` by value count. */
export type FilterMode =
  | "include"
  | "exclude"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "is_null"
  | "is_not_null";

const RANGE_MODES = ["gt", "gte", "lt", "lte"] as const;
type Order = "number" | "temporal" | "declared";
const MODE_LABELS: Record<Order | "common", Partial<Record<FilterMode, string>>> = {
  common: { include: "只看", exclude: "排除", is_null: "为空", is_not_null: "非空" },
  number: { gt: "大于", gte: "大于等于", lt: "小于", lte: "小于等于" },
  temporal: { gt: "晚于", gte: "不早于", lt: "早于", lte: "不晚于" },
  declared: { gt: "高于", gte: "不低于", lt: "低于", lte: "不高于" },
};

export const isRangeMode = (mode: FilterMode): mode is (typeof RANGE_MODES)[number] =>
  (RANGE_MODES as readonly string[]).includes(mode);
export const isMembershipMode = (mode: FilterMode) => mode === "include" || mode === "exclude";

/**
 * Filter modes a column takes, in menu order. A range needs an order: a number's, a date's, or the
 * one its values are declared in.
 */
export function filterModes(
  { scalar, ordered_values }: Pick<CrystalDimensionOption, "scalar" | "ordered_values">,
  membershipOnly: boolean,
): { mode: FilterMode; label: string }[] {
  const order: Order | undefined =
    scalar === "number"
      ? "number"
      : scalar === "date" || scalar === "timestamp"
        ? "temporal"
        : ordered_values?.length
          ? "declared"
          : undefined;
  const label = (mode: FilterMode) =>
    MODE_LABELS.common[mode] ?? (order && MODE_LABELS[order][mode]) ?? mode;
  const modes: FilterMode[] = membershipOnly
    ? ["include"]
    : ["include", "exclude", ...(order ? RANGE_MODES : []), "is_null", "is_not_null"];
  return modes.map((mode) => ({ mode, label: label(mode) }));
}

export function filterMode(filter: ViewFilter): FilterMode {
  if (filter.op === "eq" || filter.op === "in") return "include";
  if (filter.op === "neq" || filter.op === "not_in") return "exclude";
  return filter.op;
}

export function filterValues(filter: ViewFilter): FilterValue[] {
  if ("values" in filter) return [...filter.values];
  return "value" in filter ? [filter.value] : [];
}

const MINUTE_PRECISION_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/** One typed value of a column as a filter value; `undefined` when the text is not one. */
export function parseFilterValue(scalar: ScalarType, raw: string): FilterValue | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (scalar === "string") return text;
  if (scalar === "boolean")
    return text === "是" || text === "true"
      ? true
      : text === "否" || text === "false"
        ? false
        : undefined;
  if (scalar === "number") return Number.isFinite(Number(text)) ? Number(text) : undefined;
  const spaced = text.replace("T", " ");
  const value = MINUTE_PRECISION_RE.test(spaced) ? `${spaced}:00` : spaced;
  if (!isValidIsoDate(value) || (scalar === "date" && value.length > 10)) return undefined;
  return value;
}

/** A comma-separated list of values; `undefined` unless every item is a value of the scalar. */
export function parseFilterValues(scalar: ScalarType, raw: string): FilterValue[] | undefined {
  const values = raw.split(/[,，、]/).map((item) => parseFilterValue(scalar, item));
  return values.every((v) => v !== undefined) ? [...new Set(values)] : undefined;
}

export const FILTER_VALUE_HINT: Record<ScalarType, string> = {
  string: "输入取值，多项用逗号分隔",
  boolean: "是 / 否",
  number: "输入数值，多项用逗号分隔",
  date: "YYYY-MM-DD，多项用逗号分隔",
  timestamp: "YYYY-MM-DD HH:MM:SS，多项用逗号分隔",
};

export const FILTER_BOUND_HINT: Record<ScalarType, string> = {
  string: "",
  boolean: "",
  number: "输入数值",
  date: "YYYY-MM-DD",
  timestamp: "YYYY-MM-DD 或 YYYY-MM-DD HH:MM:SS",
};

/** The filter a finished edit stands for; `undefined` while it is incomplete. */
export function buildFilter(
  column: string,
  mode: FilterMode,
  values: readonly FilterValue[],
): ViewFilter | undefined {
  if (mode === "is_null" || mode === "is_not_null") return { column, op: mode };
  if (isRangeMode(mode)) {
    const bound = values[0];
    return values.length === 1 && typeof bound !== "boolean" && bound !== undefined
      ? { column, op: mode, value: bound }
      : undefined;
  }
  if (values.length === 0) return undefined;
  if (values.length === 1)
    return { column, op: mode === "include" ? "eq" : "neq", value: values[0]! };
  return { column, op: mode === "include" ? "in" : "not_in", values: [...values] };
}

/** An existing limit must stay visible and removable even after the last grouping goes away. */
export function sortable(payload: CrystalBoxPayload): boolean {
  const view = payload.view_spec;
  return (
    view.limit !== undefined ||
    (payload.columns.some((c) => c.role === "dimension") &&
      (payload.rows.length > 1 || Boolean(view.sort?.length)))
  );
}

/** Top N text as a limit: `null` for all rows, `undefined` when it is not a valid count. */
export function parseLimit(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= 1 && value <= MAX_RESULT_ROWS ? value : undefined;
}
