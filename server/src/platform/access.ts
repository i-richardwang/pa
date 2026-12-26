import {
  type AnalysisViewer,
  analysisAccessSubsumes,
  type Catalog,
  type CheckedGraph,
  clausesWithin,
  type DrilldownSourceAccess,
  type DrilldownViewer,
  type GovernancePolicy,
  governs,
  type OrgClause,
  own,
  projectCatalogForViewer,
  safeSliceDimensions,
  type SourcePolicy,
  type SourceSpec,
  structuralColumns,
  type VisibleSourceProjection,
} from "@pa/kernel";
import type { OrgScope, SourceRole, ViewSpec } from "@pa/kernel/protocol";
import { z } from "zod";
import {
  type AccessPack,
  type AccessPackSources,
  type AccessPackSummary,
  type Role,
  RoleSchema,
} from "../protocol/accounts.ts";
import type { AdminCatalogSource } from "../protocol/workspace.ts";
import { ValidationError } from "./errors.ts";
import { orgClauses, type Principal } from "./principal.ts";

/** What narrows a caller's grant for one read: the organization scope of the view being read. */
export type ViewScope = Pick<ViewSpec, "org_scope">;
/** Discovery reads no view, so it sees the caller's whole grant. */
export const WHOLE_GRANT: ViewScope = Object.freeze({});

const DRILLABLE_ROLES = new Set<SourceRole>(["entity_state", "entity_event", "process_event"]);
const ROLE_RANK: Record<Role, number> = { user: 0, admin: 1 };

/** Whether a governed source supports controlled entity-record drilldown. */
export function isDrillableSource(
  source: Pick<SourceSpec, "role">,
  policy: Pick<SourcePolicy, "privacy_tier">,
): boolean {
  return DRILLABLE_ROLES.has(source.role) && policy.privacy_tier !== "strict_anonymous";
}

/** Full live catalog schema metadata (no row data) for admin access-pack configuration. */
export function buildAdminCatalogSources(
  catalog: Catalog,
  policy: GovernancePolicy,
): AdminCatalogSource[] {
  const out: AdminCatalogSource[] = [];
  for (const [id, source] of Object.entries(catalog.sources)) {
    const p = own(policy.sources, id);
    if (!p || !governs(source, p)) continue;
    const structural = new Set(structuralColumns(source));
    const columns = Object.entries(source.columns).flatMap(([name, spec]) => {
      const cp = own(p.columns, name);
      if (!cp) return [];
      return [
        {
          name,
          title: spec.title,
          scalar: spec.scalar,
          pii: cp.pii,
          structural: structural.has(name),
          ...(spec.hidden !== undefined && { hidden: spec.hidden }),
          ...(spec.description !== undefined && { description: spec.description }),
        },
      ];
    });
    const slices = safeSliceDimensions(source, p);
    out.push({
      id: source.id,
      title: source.title,
      role: source.role,
      privacy_tier: p.privacy_tier,
      time_grain: source.time_grain,
      supports_drilldown: isDrillableSource(source, p),
      ...(p.k_anonymity > 0 && { k_anonymity: p.k_anonymity }),
      ...(slices.length > 0 && { safe_slice_dimensions: slices }),
      columns,
    });
  }
  return out;
}

/** Validates and normalizes `sources` against live catalog schema metadata. */
export function validateAccessPackSources(
  raw: AccessPackSources,
  catalogSources: readonly AdminCatalogSource[],
): AccessPackSources {
  const byId = new Map(catalogSources.map((s) => [s.id, s]));
  const normalized: AccessPackSources = {};
  for (const sourceId of Object.keys(raw).sort()) {
    const rule = raw[sourceId]!;
    const source = byId.get(sourceId);
    if (!source) throw new ValidationError(`未知数据源「${sourceId}」`);
    if (source.role === "entity_survival")
      throw new ValidationError(
        `数据源「${sourceId}」为全局存续流，由系统按实体自动配套，不能手工配置`,
      );
    const colsByName = new Map(source.columns.map((c) => [c.name, c]));
    for (const col of rule.columns) {
      const meta = colsByName.get(col);
      if (!meta) throw new ValidationError(`数据源「${sourceId}」不存在列「${col}」`);
      if (meta.pii)
        throw new ValidationError(
          `列「${col}」为实名（PII）列，不能加入 columns，请在开启下钻后配置到 drilldown_pii_columns`,
        );
    }
    const columns = [...new Set(rule.columns)].sort();
    const drilldown = rule.drilldown === true;
    if (drilldown && !source.supports_drilldown)
      throw new ValidationError(`数据源「${sourceId}」不支持实名明细下钻`);
    const piiColumns = [...new Set(rule.drilldown_pii_columns ?? [])].sort();
    if (piiColumns.length > 0 && !drilldown)
      throw new ValidationError(`数据源「${sourceId}」未开启下钻，不能配置 drilldown_pii_columns`);
    for (const piiCol of piiColumns) {
      const meta = colsByName.get(piiCol);
      if (!meta) throw new ValidationError(`数据源「${sourceId}」不存在列「${piiCol}」`);
      if (!meta.pii)
        throw new ValidationError(
          `列「${piiCol}」不是实名（PII）列，不能放入 drilldown_pii_columns`,
        );
    }
    normalized[sourceId] = {
      columns,
      ...(drilldown ? { drilldown: true } : {}),
      ...(piiColumns.length > 0 ? { drilldown_pii_columns: piiColumns } : {}),
    };
  }
  return normalized;
}

/** Governed non-PII source ids, column names and certified metric ids linkable from glossary terms. */
export function collectKnownCatalogMembers(
  catalog: Catalog,
  policy: GovernancePolicy,
  certifiedUnitIds: Iterable<string>,
): Set<string> {
  const ids = new Set<string>();
  for (const [id, source] of Object.entries(catalog.sources)) {
    const p = own(policy.sources, id);
    if (!p || !governs(source, p)) continue;
    ids.add(id);
    for (const [colName, colPolicy] of Object.entries(p.columns)) {
      if (!colPolicy.pii && own(source.columns, colName)) ids.add(colName);
    }
  }
  for (const unitId of certifiedUnitIds) ids.add(unitId);
  return ids;
}

/** Compact summary of an access pack intersected with the live catalog's valid sources. */
export function summarizeAccessPack(
  pack: Pick<AccessPack, "id" | "name" | "description" | "sources">,
  catalogSources: readonly Pick<AdminCatalogSource, "id" | "role" | "supports_drilldown">[],
): AccessPackSummary {
  const byId = new Map(catalogSources.map((s) => [s.id, s]));
  let source_count = 0;
  const drilldown_sources: string[] = [];
  for (const [sourceId, rule] of Object.entries(pack.sources)) {
    const meta = byId.get(sourceId);
    if (!meta || meta.role === "entity_survival") continue;
    source_count++;
    if (rule.drilldown === true && meta.supports_drilldown) drilldown_sources.push(sourceId);
  }
  drilldown_sources.sort();
  return {
    id: pack.id,
    name: pack.name,
    ...(pack.description !== undefined && { description: pack.description }),
    source_count,
    drilldown_sources,
  };
}

const OrgClausesSchema = z.array(
  z.strictObject({ orgs: z.array(z.string()), dept_ids: z.array(z.string()) }),
);

/** Persisted viewer footprint of a stored aggregate run; never carries drilldown flags. */
export interface RecordedRunViewer {
  viewer_id: string;
  org_clauses: OrgClause[];
  accessed_sources: Record<string, string[]>;
}
export const RecordedRunViewerSchema: z.ZodType<RecordedRunViewer> = z.strictObject({
  viewer_id: z.string(),
  org_clauses: OrgClausesSchema,
  accessed_sources: z.record(z.string(), z.array(z.string())),
});

/** Persisted session grant snapshot; excludes drilldown so revoking drilldown never locks AI chat. */
export interface EffectiveGrantSnapshot {
  viewer_id: string;
  role: Role;
  org_clauses: OrgClause[];
  sources: "all" | Record<string, string[]>;
}
export const EffectiveGrantSnapshotSchema: z.ZodType<EffectiveGrantSnapshot> = z.strictObject({
  viewer_id: z.string(),
  role: RoleSchema,
  org_clauses: OrgClausesSchema,
  sources: z.union([z.literal("all"), z.record(z.string(), z.array(z.string()))]),
});

function parseRecorded<T>(schema: z.ZodType<T>, json: string): T | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return undefined;
  }
  return schema.safeParse(raw).data;
}

export const recordedRunViewer = (json: string): RecordedRunViewer | undefined =>
  parseRecorded(RecordedRunViewerSchema, json);
export const recordedGrantSnapshot = (json: string): EffectiveGrantSnapshot | undefined =>
  parseRecorded(EffectiveGrantSnapshotSchema, json);

export interface CatalogProjection {
  readonly sources: readonly VisibleSourceProjection[];
  readonly effectivePolicy: GovernancePolicy;
}

/** Single compiled server-side authorization surface for one principal on one publication. */
export interface EffectiveAccess {
  readonly isAdmin: boolean;
  readonly openMode: boolean;
  readonly orgScope: OrgScope;
  readableSourceIds(): ReadonlySet<string>;
  drilldownSourceIds(): string[];
  analysisViewer(view?: ViewScope): AnalysisViewer;
  drilldownViewer(view?: ViewScope): DrilldownViewer;
  canDrilldownSource(sourceId: string): boolean;
  canDrilldownGraph(checked: CheckedGraph): boolean;
  projectCatalog(): CatalogProjection;
  grantSnapshot(): EffectiveGrantSnapshot;
  subsumesRun(recorded: RecordedRunViewer, catalog?: Catalog, view?: ViewScope): boolean;
  subsumesSession(recorded: EffectiveGrantSnapshot, catalog?: Catalog): boolean;
}

const cloneClauses = (clauses: readonly OrgClause[]): OrgClause[] =>
  clauses.map((c) => ({ orgs: [...c.orgs], dept_ids: [...c.dept_ids] }));

/**
 * Compiles one immutable `EffectiveAccess` from `principal`, assigned `packs` and live
 * `catalog`/`policy`. Only explicit `openMode` (no-auth local dev) grants `"all"`; in
 * authenticated mode, `admin` and `user` hold zero implicit data privileges.
 */
export function compileEffectiveAccess(
  principal: Principal,
  packs: readonly Pick<AccessPack, "sources">[],
  catalog: Catalog,
  policy: GovernancePolicy,
): EffectiveAccess {
  const isAdmin = principal.role === "admin";
  const openMode = principal.openMode === true;
  const orgScope = principal.orgScope;
  const baseClauses = orgClauses(orgScope);

  let analysisSources: AnalysisViewer["sources"];
  let drilldownSources: DrilldownViewer["sources"];
  const drilldownSet = new Set<string>();

  if (openMode) {
    analysisSources = "all";
    drilldownSources = "all";
  } else {
    const analysisMap = new Map<string, Set<string>>();
    const drilldownPiiMap = new Map<string, Set<string>>();

    for (const pack of packs) {
      for (const [sourceId, rule] of Object.entries(pack.sources)) {
        const source = own(catalog.sources, sourceId);
        const p = own(policy.sources, sourceId);
        if (!source || !p || !governs(source, p) || source.role === "entity_survival") continue;

        let cols = analysisMap.get(sourceId);
        if (!cols) {
          cols = new Set<string>();
          analysisMap.set(sourceId, cols);
        }
        for (const col of rule.columns) {
          const cp = own(p.columns, col);
          if (own(source.columns, col) && cp && !cp.pii) cols.add(col);
        }

        if (rule.drilldown === true && isDrillableSource(source, p)) {
          drilldownSet.add(sourceId);
          let piiCols = drilldownPiiMap.get(sourceId);
          if (!piiCols) {
            piiCols = new Set<string>();
            drilldownPiiMap.set(sourceId, piiCols);
          }
          for (const piiCol of rule.drilldown_pii_columns ?? []) {
            const cp = own(p.columns, piiCol);
            if (own(source.columns, piiCol) && cp?.pii) piiCols.add(piiCol);
          }
        }
      }
    }

    // Auto-attach entity_survival sources whose entity matches at least one granted source.
    const grantedEntities = new Set<string>();
    for (const sourceId of analysisMap.keys()) {
      const entity = own(catalog.sources, sourceId)?.entity;
      if (entity) grantedEntities.add(entity);
    }
    const drillableEntities = new Set<string>();
    for (const sourceId of drilldownSet) {
      const entity = own(catalog.sources, sourceId)?.entity;
      if (entity) drillableEntities.add(entity);
    }

    const survivalColumns = new Map<string, string[]>();
    for (const [id, source] of Object.entries(catalog.sources)) {
      if (source.role !== "entity_survival" || !source.entity) continue;
      if (!grantedEntities.has(source.entity)) continue;
      const p = own(policy.sources, id);
      if (!p || !governs(source, p)) continue;
      const cols = Object.keys(source.columns)
        .filter((c) => {
          const cp = own(p.columns, c);
          return !!cp && !cp.pii;
        })
        .sort();
      analysisMap.set(id, new Set(cols));
      if (drillableEntities.has(source.entity)) survivalColumns.set(id, cols);
    }

    const sortedAnalysis: Record<string, readonly string[]> = {};
    for (const id of [...analysisMap.keys()].sort()) {
      sortedAnalysis[id] = [...analysisMap.get(id)!].sort();
    }
    analysisSources = sortedAnalysis;

    const sortedDrilldown: Record<string, DrilldownSourceAccess> = {};
    for (const id of [...drilldownSet].sort()) {
      sortedDrilldown[id] = {
        columns: sortedAnalysis[id] ?? [],
        pii_columns: [...(drilldownPiiMap.get(id) ?? [])].sort(),
      };
    }
    for (const [id, cols] of [...survivalColumns.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    )) {
      sortedDrilldown[id] = { columns: cols, pii_columns: [] };
    }
    drilldownSources = sortedDrilldown;
  }

  const baseAnalysisViewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: principal.userId,
    org_clauses: baseClauses,
    sources: analysisSources,
  };
  const baseDrilldownViewer: DrilldownViewer = {
    mode: "drilldown",
    viewer_id: principal.userId,
    org_clauses: baseClauses,
    sources: drilldownSources,
  };

  let cachedProjection: CatalogProjection | undefined;
  let cachedReadableIds: ReadonlySet<string> | undefined;

  const projectCatalog = (): CatalogProjection => {
    if (!cachedProjection) {
      cachedProjection = projectCatalogForViewer(catalog, policy, baseAnalysisViewer);
    }
    return cachedProjection;
  };

  const readableSourceIds = (): ReadonlySet<string> => {
    if (!cachedReadableIds) {
      cachedReadableIds = new Set(projectCatalog().sources.map((s) => s.id));
    }
    return cachedReadableIds;
  };

  const canDrilldownSource = (sourceId: string): boolean => {
    if (!readableSourceIds().has(sourceId)) return false;
    if (openMode) {
      const source = own(catalog.sources, sourceId);
      const p = own(policy.sources, sourceId);
      return !!source && !!p && isDrillableSource(source, p);
    }
    return drilldownSet.has(sourceId);
  };

  const drilldownSourceIds = (): string[] => {
    if (openMode) {
      return [...readableSourceIds()].filter(canDrilldownSource).sort();
    }
    return [...drilldownSet].filter((id) => readableSourceIds().has(id)).sort();
  };

  const analysisViewer = (view: ViewScope = WHOLE_GRANT): AnalysisViewer =>
    view.org_scope?.length
      ? {
          mode: "analysis",
          viewer_id: principal.userId,
          org_clauses: orgClauses(orgScope, view.org_scope),
          sources: analysisSources,
        }
      : baseAnalysisViewer;

  const drilldownViewer = (view: ViewScope = WHOLE_GRANT): DrilldownViewer =>
    view.org_scope?.length
      ? {
          mode: "drilldown",
          viewer_id: principal.userId,
          org_clauses: orgClauses(orgScope, view.org_scope),
          sources: drilldownSources,
        }
      : baseDrilldownViewer;

  const canDrilldownGraph = (checked: CheckedGraph): boolean => {
    const out = checked.output.type;
    const lineage = out.layer === "cohort" ? out.drill_source : undefined;
    if (!lineage) return false;
    const pre = checked.nodes.find((c) => c.node.id === lineage.pre_node_id);
    if (!pre) return false;
    const required = pre.type.sources.filter(
      (id) => own(checked.catalog.sources, id)?.role !== "entity_survival",
    );
    return required.length > 0 && required.every((id) => canDrilldownSource(id));
  };

  const grantSnapshot = (): EffectiveGrantSnapshot => ({
    viewer_id: principal.userId,
    role: principal.role,
    org_clauses: cloneClauses(baseClauses),
    sources:
      analysisSources === "all"
        ? "all"
        : Object.fromEntries(Object.entries(analysisSources).map(([k, v]) => [k, [...v]])),
  });

  const subsumesRun = (
    recorded: RecordedRunViewer,
    cat: Catalog = catalog,
    view: ViewScope = WHOLE_GRANT,
  ): boolean => {
    if (recorded.viewer_id !== principal.userId) return false;
    return analysisAccessSubsumes(analysisViewer(view), recorded, cat);
  };

  const subsumesSession = (recorded: EffectiveGrantSnapshot, cat: Catalog = catalog): boolean => {
    if (recorded.viewer_id !== principal.userId) return false;
    if (ROLE_RANK[principal.role] < ROLE_RANK[recorded.role]) return false;
    if (!clausesWithin(recorded.org_clauses, baseAnalysisViewer.org_clauses)) return false;
    if (baseAnalysisViewer.sources === "all") return true;
    if (recorded.sources === "all") return false;
    return analysisAccessSubsumes(
      baseAnalysisViewer,
      { org_clauses: recorded.org_clauses, accessed_sources: recorded.sources },
      cat,
    );
  };

  return {
    isAdmin,
    openMode,
    orgScope,
    readableSourceIds,
    drilldownSourceIds,
    analysisViewer,
    drilldownViewer,
    canDrilldownSource,
    canDrilldownGraph,
    projectCatalog,
    grantSnapshot,
    subsumesRun,
    subsumesSession,
  };
}
