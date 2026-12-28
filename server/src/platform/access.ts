import {
  type AnalysisViewer,
  analysisAccessSubsumes,
  type Catalog,
  clausesWithin,
  type DrilldownSourceAccess,
  type DrilldownViewer,
  type GovernancePolicy,
  governs,
  type OrgClause,
  orgScopeLevel,
  own,
  projectCatalogForViewer,
  safeSliceDimensions,
  isDrillableSource,
  structuralColumns,
  type VisibleSourceProjection,
} from "@pa/kernel";
import type { OrgScope, ViewSpec } from "@pa/kernel/protocol";
import { z } from "zod";
import {
  type AccessPack,
  type AccessPackSources,
  type AccessPackSummary,
  type Role,
  RoleSchema,
  recordColumns,
  grantedFields,
  normalizeAccessPackSources,
  hasRecords,
} from "../protocol/accounts.ts";
import type { AdminCatalogSource } from "../protocol/workspace.ts";
import { ValidationError } from "./errors.ts";
import { orgClauses, type Principal } from "./principal.ts";

/** What narrows a caller's grant for one read: the organization scope of the view being read. */
export type ViewScope = Pick<ViewSpec, "org_scope">;
/** Discovery reads no view, so it sees the caller's whole grant. */
export const WHOLE_GRANT: ViewScope = Object.freeze({});

const ROLE_RANK: Record<Role, number> = { user: 0, admin: 1 };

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
          ...(cp.personal_identity && { identity: true }),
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
      ...(source.org_scope && { org_scope_level: orgScopeLevel(source) }),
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
          `列「${col}」为实名（PII）列，不能加入 columns，请配置到 drilldown_pii_columns`,
        );
    }
    if (rule.drilldown !== undefined && rule.record_columns !== undefined)
      throw new ValidationError("请使用 record_columns 指定明细字段，不能同时声明 drilldown");
    if (recordColumns(rule).some((name) => !rule.columns.includes(name)))
      throw new ValidationError(`数据源「${sourceId}」的明细字段必须同时包含在 columns 中`);
    if ((rule.drilldown || hasRecords(rule)) && !source.supports_drilldown)
      throw new ValidationError(`数据源「${sourceId}」不支持实名明细下钻`);
    const piiColumns = rule.drilldown_pii_columns ?? [];
    if (piiColumns.length > 0 && rule.drilldown === false)
      throw new ValidationError(`数据源「${sourceId}」未开启下钻，不能配置 drilldown_pii_columns`);
    for (const piiCol of piiColumns) {
      const meta = colsByName.get(piiCol);
      if (!meta) throw new ValidationError(`数据源「${sourceId}」不存在列「${piiCol}」`);
      if (!meta.pii)
        throw new ValidationError(
          `列「${piiCol}」不是实名（PII）列，不能放入 drilldown_pii_columns`,
        );
    }
  }
  return normalizeAccessPackSources(raw, catalogSources);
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
  catalogSources: readonly AdminCatalogSource[],
): AccessPackSummary {
  const grants = grantedFields([pack], catalogSources);
  const drilldown_sources = [...grants]
    .filter(([, fields]) => fields.records.size || fields.pii.size)
    .map(([id]) => id)
    .sort();
  return {
    id: pack.id,
    name: pack.name,
    ...(pack.description !== undefined && { description: pack.description }),
    source_count: grants.size,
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
  drilldownViewerForClauses(clauses: readonly OrgClause[], view: ViewScope): DrilldownViewer;
  canDrilldownSource(sourceId: string, view?: ViewScope): boolean;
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

  if (openMode) {
    analysisSources = "all";
    drilldownSources = "all";
  } else {
    const grants = grantedFields(packs, buildAdminCatalogSources(catalog, policy));
    const sortedAnalysis: Record<string, readonly string[]> = {};
    const sortedDrilldown: Record<string, DrilldownSourceAccess> = {};
    const grantedEntities = new Set<string>();
    for (const id of [...grants.keys()].sort()) {
      const { analysis, records, pii } = grants.get(id)!;
      const entity = catalog.sources[id]!.entity;
      sortedAnalysis[id] = [...analysis].sort();
      if (entity) grantedEntities.add(entity);
      if (!records.size && !pii.size) continue;
      sortedDrilldown[id] = { columns: [...records].sort(), pii_columns: [...pii].sort() };
    }

    // Survival may supply a cohort's status for statistics. No pack grants its individual values.
    for (const [id, source] of Object.entries(catalog.sources)) {
      if (source.role !== "entity_survival" || !source.entity) continue;
      if (!grantedEntities.has(source.entity)) continue;
      const p = own(policy.sources, id);
      if (!p || !governs(source, p)) continue;
      sortedAnalysis[id] = Object.keys(source.columns)
        .filter((c) => own(p.columns, c)?.pii === false)
        .sort();
    }
    analysisSources = sortedAnalysis;
    drilldownSources = sortedDrilldown;
  }

  const baseAnalysisViewer: AnalysisViewer = {
    mode: "analysis",
    viewer_id: principal.userId,
    org_clauses: baseClauses,
    sources: analysisSources,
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

  // A view's organization selection identifies members just like a filter. Mandatory
  // account restrictions stay in the scan and do not grant or require a visible column.
  const canDrilldownSource = (sourceId: string, view: ViewScope = WHOLE_GRANT): boolean => {
    if (!readableSourceIds().has(sourceId)) return false;
    const source = own(catalog.sources, sourceId);
    const p = own(policy.sources, sourceId);
    if (!source || !p || !isDrillableSource(source, p)) return false;
    if (drilldownSources === "all") return true;
    const grant = own(drilldownSources, sourceId);
    if (!grant) return false;
    const org = source.org_scope;
    if (!org || !view.org_scope) return true;
    const department = org.dept_label_column ?? org.dept_id_column;
    return view.org_scope.every(
      (clause) =>
        (!clause.organizations?.length || grant.columns.includes(org.org_column)) &&
        (!clause.department_ids?.length || (!!department && grant.columns.includes(department))),
    );
  };

  const drilldownSourceIds = () =>
    [...readableSourceIds()].filter((id) => canDrilldownSource(id)).sort();

  const analysisViewer = (view: ViewScope = WHOLE_GRANT): AnalysisViewer =>
    view.org_scope?.length
      ? {
          mode: "analysis",
          viewer_id: principal.userId,
          org_clauses: orgClauses(orgScope, view.org_scope),
          sources: analysisSources,
        }
      : baseAnalysisViewer;

  const drilldownViewerForClauses = (
    clauses: readonly OrgClause[],
    view: ViewScope,
  ): DrilldownViewer => ({
    mode: "drilldown",
    viewer_id: principal.userId,
    org_clauses: cloneClauses(clauses),
    sources:
      drilldownSources === "all"
        ? "all"
        : Object.fromEntries(
            Object.entries(drilldownSources).filter(([id]) => canDrilldownSource(id, view)),
          ),
  });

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
    drilldownViewerForClauses,
    canDrilldownSource,
    projectCatalog,
    grantSnapshot,
    subsumesRun,
    subsumesSession,
  };
}
