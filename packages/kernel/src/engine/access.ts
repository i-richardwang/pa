import type { CardHierarchy } from "../protocol/card.ts";
import type { OrgScope, OrgScopeLevel } from "../protocol/org.ts";
import { isCategorical, type ValueUnit } from "../protocol/schema_primitives.ts";
import {
  own,
  type PrivacyTier,
  type QuantityKind,
  type ScalarType,
  type SourceRole,
  type TimeGrain,
} from "../protocol/types.ts";
import { orgScopeLevel, structuralColumns, type Catalog } from "./catalog.ts";
import { projectHierarchies, projectHierarchyLevels } from "./controls.ts";
import { formatExpr } from "./expr_parser.ts";
import { safeSliceDimensions } from "./instructions.ts";
import type { GovernancePolicy, SourcePolicy } from "./policy_validate.ts";
import { clauseOf, governs, implicitScanColumns, rlsFor } from "./source_read.ts";
import type { AnalysisViewer, OrgClause } from "./types.ts";

export interface VisibleColumnCapabilities {
  name: string;
  title: string;
  scalar: ScalarType;
  hidden?: boolean;
  groupable: boolean;
  filterable: boolean;
  enumerable: boolean;
  display_order?: number;
  description?: string;
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
  ordered_values?: readonly string[];
  identity?: "entity_key" | "reference_key" | "anonymous_key";
}

export interface VisibleSourceProjection {
  id: string;
  title: string;
  description?: string;
  role: SourceRole;
  privacy_tier: PrivacyTier;
  time_column: string;
  time_grain: TimeGrain;
  default_predicate?: string;
  org_context?: string;
  org_scope_level?: OrgScopeLevel;
  org_hierarchy?: string[];
  hierarchies?: CardHierarchy[];
  k_anonymity?: number;
  safe_slice_dimensions?: string[];
  columns: VisibleColumnCapabilities[];
}

/**
 * Projects the catalog and live governance policy to the exact sources, columns and field
 * capabilities visible to an `AnalysisViewer`. Unauthorized sources, unauthorized columns and all
 * PII columns vanish completely without leaking withheld metadata.
 */
export function projectCatalogForViewer(
  catalog: Catalog,
  policy: GovernancePolicy,
  viewer: AnalysisViewer,
): {
  sources: VisibleSourceProjection[];
  effectivePolicy: GovernancePolicy;
} {
  const sources: VisibleSourceProjection[] = [];
  const effectiveSources: Record<string, SourcePolicy> = {};

  for (const [id, source] of Object.entries(catalog.sources)) {
    const p = own(policy.sources, id);
    if (!p || !governs(source, p)) continue;
    if (viewer.sources !== "all" && own(viewer.sources, id) === undefined) continue;

    const implicit = implicitScanColumns(
      { source, policy: p },
      { mode: "all_history" },
      rlsFor(viewer, source),
    );
    const implicitReadable = implicit.every((c) => {
      const g = own(p.columns, c);
      return !!g && !g.pii;
    });
    if (!implicitReadable) continue;

    const allowedCols =
      viewer.sources === "all"
        ? undefined
        : new Set([...structuralColumns(source), ...(own(viewer.sources, id) ?? [])]);

    const visibleEntries = Object.entries(source.columns).flatMap(([name, spec]) => {
      const g = own(p.columns, name);
      if (!g || g.pii) return [];
      if (allowedCols && !allowedCols.has(name)) return [];
      return [[name, spec, g] as const];
    });
    const kept = new Set(visibleEntries.map(([name]) => name));
    const keep = (xs: readonly string[]) => xs.filter((k) => kept.has(k));
    const effectiveSourcePolicy: SourcePolicy = {
      ...p,
      public_group_keys: keep(p.public_group_keys),
      strict_slice_keys: keep(p.strict_slice_keys),
      strict_answer_keys: keep(p.strict_answer_keys),
      columns: Object.fromEntries(visibleEntries.map(([name, , g]) => [name, g])),
    };

    const slices = safeSliceDimensions(source, effectiveSourcePolicy);
    const safeSlices = new Set(slices);

    const columns: VisibleColumnCapabilities[] = visibleEntries.map(([name, col, g]) => {
      const identity = col.identity?.class ?? g.personal_identity?.class;
      const visibleDim = !col.hidden && !identity;
      const safeForTier = p.privacy_tier !== "strict_anonymous" || safeSlices.has(name);
      const categorical = isCategorical(col.scalar);
      return {
        name,
        title: col.title,
        scalar: col.scalar,
        ...(col.hidden !== undefined && { hidden: col.hidden }),
        groupable:
          visibleDim && name !== source.time_column && col.groupable !== false && safeForTier,
        filterable: visibleDim && name !== source.time_column && safeForTier,
        enumerable: source.role !== "entity_survival" && visibleDim && categorical && safeForTier,
        ...(col.display_order !== undefined && { display_order: col.display_order }),
        ...(col.description !== undefined && { description: col.description }),
        ...(col.quantity !== undefined && { quantity: col.quantity }),
        ...(col.value_unit !== undefined && { value_unit: col.value_unit }),
        ...(col.ordered_values !== undefined && { ordered_values: col.ordered_values }),
        ...(identity !== undefined && { identity }),
      };
    });

    const groupableColumns = new Set(columns.filter((c) => c.groupable).map((c) => c.name));
    const sourceHierarchies = projectHierarchies(catalog.hierarchies, groupableColumns);
    const orgHierarchy = source.org_scope?.hierarchy
      ? projectHierarchyLevels(source.org_scope.hierarchy, groupableColumns)
      : undefined;

    sources.push({
      id: source.id,
      title: source.title,
      ...(source.description !== undefined && { description: source.description }),
      role: source.role,
      privacy_tier: p.privacy_tier,
      time_column: source.time_column,
      time_grain: source.time_grain,
      ...(source.default_predicate && {
        default_predicate: formatExpr(source.default_predicate),
      }),
      ...(source.org_scope && {
        org_context: source.org_scope.context_label,
        org_scope_level: orgScopeLevel(source),
      }),
      ...(orgHierarchy !== undefined && { org_hierarchy: orgHierarchy }),
      ...(sourceHierarchies.length > 0 && { hierarchies: sourceHierarchies }),
      ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
      ...(slices.length > 0 && { safe_slice_dimensions: slices }),
      columns,
    });
    effectiveSources[id] = effectiveSourcePolicy;
  }

  return { sources, effectivePolicy: { sources: effectiveSources } };
}

/** Every row `inner` admits is admitted by `outer`, decided on the grants alone. */
export function clauseWithin(inner: OrgClause, outer: OrgClause): boolean {
  return (
    inner.orgs.every((o) => outer.orgs.includes(o)) &&
    inner.dept_ids.every((d) => outer.dept_ids.includes(d))
  );
}

/**
 * Whether each clause of `outer` contains some clause of `inner`, so that the conjunction of
 * `inner` is at least as narrow; a grant that cannot be proven contained fails closed.
 */
export function clausesWithin(inner: readonly OrgClause[], outer: readonly OrgClause[]): boolean {
  return outer.every((o) => inner.some((i) => clauseWithin(i, o)));
}

/** Everything `inner` grants of the organization, `outer` grants too. */
export function orgScopeWithin(inner: OrgScope, outer: OrgScope): boolean {
  const toClauses = (scope: OrgScope): OrgClause[] =>
    scope.kind === "all" ? [] : [clauseOf(scope)];
  return clausesWithin(toClauses(inner), toClauses(outer));
}

export interface RecordedAnalysisAccess {
  readonly org_clauses: readonly OrgClause[];
  readonly accessed_sources: Readonly<Record<string, readonly string[]>>;
}

/**
 * Whether `current` holds at least the organization scope and source/column grants needed to read
 * a result whose checked graph depended on `recorded`. When `catalog` is supplied, non-PII
 * structural columns of each granted source are admitted identically to `readSource`.
 */
export function analysisAccessSubsumes(
  current: AnalysisViewer,
  recorded: RecordedAnalysisAccess,
  catalog?: Catalog,
): boolean {
  if (!clausesWithin(recorded.org_clauses, current.org_clauses)) return false;
  if (current.sources === "all") return true;
  for (const [sourceId, cols] of Object.entries(recorded.accessed_sources)) {
    const granted = own(current.sources, sourceId);
    if (!granted) return false;
    const source = catalog ? own(catalog.sources, sourceId) : undefined;
    const allowed = new Set([
      ...granted,
      ...(source ? structuralColumns(source).filter((c) => !own(source.columns, c)?.pii) : []),
    ]);
    if (!cols.every((c) => allowed.has(c))) return false;
  }
  return true;
}
