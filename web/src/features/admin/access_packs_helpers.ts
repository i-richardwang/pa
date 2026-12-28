import {
  grantedFields,
  normalizeAccessPackSources,
  type SourceFieldGrant,
  hasRecords,
  recordColumns,
  type AccessPack,
  type AccessPackInput,
  type AccessPackSources,
  type AccessPackUpdateInput,
  type AdminCatalogColumn,
  type AdminCatalogSource,
} from "@pa/server/console-protocol";

export type AccessPackCatalogState =
  | { status: "loading" }
  | { status: "failed"; error: unknown; retry: () => void }
  | { status: "ready"; sources: readonly AdminCatalogSource[] };

export interface AccessPackForm {
  name: string;
  description: string;
  sources: AccessPackSources;
}

export interface StaleSourceRuleDetail {
  sourceId: string;
  sourceTitle: string;
  staleColumns: string[];
  unsupportedDrilldown: boolean;
  stalePiiColumns: string[];
  staleRecordColumns?: string[];
}

export interface StaleAccessPackRules {
  hasStaleRules: boolean;
  unknownSources: string[];
  sourceIssues: StaleSourceRuleDetail[];
}

export const EMPTY_ACCESS_PACK_FORM: AccessPackForm = {
  name: "",
  description: "",
  sources: {},
};

/** Live catalog sources configurable in access packs (`entity_survival` is auto-attached by entity). */
export function configurableCatalogSources(
  catalogSources: readonly AdminCatalogSource[],
): AdminCatalogSource[] {
  return catalogSources.filter((source) => source.role !== "entity_survival");
}

/** Every non-PII column accepted by the server in `rule.columns` (structural/hidden included). */
export function validStoredColumns(source: AdminCatalogSource): AdminCatalogColumn[] {
  return source.columns.filter((col) => !col.pii);
}

/** Structural fields already allow analysis. They only need a control on tables with records. */
export function selectableBusinessColumns(source: AdminCatalogSource): AdminCatalogColumn[] {
  return source.columns.filter(
    (col) =>
      !col.pii && !col.identity && !col.hidden && (source.supports_drilldown || !col.structural),
  );
}

/** PII columns selectable for controlled cell drilldown on a source. */
export function drilldownPiiColumns(source: AdminCatalogSource): AdminCatalogColumn[] {
  return source.columns.filter((col) => col.pii);
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** Inspects pack rules against the live catalog without mutating or dropping anything. */
export function inspectStaleAccessPackRules(
  raw: AccessPackSources,
  catalogSources: readonly AdminCatalogSource[],
): StaleAccessPackRules {
  const byId = new Map(configurableCatalogSources(catalogSources).map((s) => [s.id, s]));
  const unknownSources: string[] = [];
  const sourceIssues: StaleSourceRuleDetail[] = [];

  for (const sourceId of Object.keys(raw).sort()) {
    const rule = raw[sourceId];
    if (!rule) continue;
    const source = byId.get(sourceId);
    if (!source) {
      unknownSources.push(sourceId);
      continue;
    }

    const validNames = new Set(validStoredColumns(source).map((c) => c.name));
    const staleColumns = sortedUnique(rule.columns.filter((name) => !validNames.has(name)));
    const unsupportedDrilldown = hasRecords(rule) && !source.supports_drilldown;
    const staleRecordColumns = sortedUnique(
      recordColumns(rule).filter((name) => !rule.columns.includes(name)),
    );
    const piiNames = new Set(drilldownPiiColumns(source).map((c) => c.name));
    const rawPii = rule.drilldown_pii_columns ?? [];
    const stalePiiColumns = source.supports_drilldown
      ? sortedUnique(rawPii.filter((name) => !piiNames.has(name)))
      : sortedUnique(rawPii);

    if (
      staleColumns.length ||
      unsupportedDrilldown ||
      stalePiiColumns.length ||
      staleRecordColumns.length
    ) {
      sourceIssues.push({
        sourceId,
        sourceTitle: source.title,
        staleColumns,
        unsupportedDrilldown,
        stalePiiColumns,
        ...(staleRecordColumns.length && { staleRecordColumns }),
      });
    }
  }

  return {
    hasStaleRules: unknownSources.length > 0 || sourceIssues.length > 0,
    unknownSources,
    sourceIssues,
  };
}

/** Human-readable lines describing stale or offline access-pack rules. */
export function formatStaleAccessPackSummary(stale: StaleAccessPackRules): string[] {
  const lines: string[] = [];
  if (stale.unknownSources.length > 0) {
    lines.push(`已下线或不可配置的数据表：${stale.unknownSources.join("、")}`);
  }
  for (const issue of stale.sourceIssues) {
    const parts: string[] = [];
    if (issue.staleColumns.length > 0) {
      parts.push(`已失效业务字段（${issue.staleColumns.join("、")}）`);
    }
    if (issue.staleRecordColumns?.length) {
      parts.push(`已失效明细字段（${issue.staleRecordColumns.join("、")}）`);
    }
    if (issue.unsupportedDrilldown) {
      parts.push("该表不支持查看明细");
    }
    if (issue.stalePiiColumns.length > 0) {
      parts.push(`已失效实名字段（${issue.stalePiiColumns.join("、")}）`);
    }
    lines.push(`${issue.sourceTitle}：${parts.join("；")}`);
  }
  return lines;
}

/** Initializes editor state directly from the persisted pack without silently dropping stale rules. */
export function createAccessPackForm(pack: AccessPack | null): AccessPackForm {
  if (!pack) {
    return { name: "", description: "", sources: {} };
  }
  return {
    name: pack.name,
    description: pack.description ?? "",
    sources: structuredClone(pack.sources),
  };
}

export function togglePackSource(
  sources: AccessPackSources,
  source: AdminCatalogSource,
  enabled: boolean,
): AccessPackSources {
  if (source.role === "entity_survival") return sources;
  if (!enabled) {
    if (!(source.id in sources)) return sources;
    const { [source.id]: _, ...rest } = sources;
    return rest;
  }
  if (source.id in sources) return sources;
  return {
    ...sources,
    [source.id]: { columns: [] },
  };
}

export type FieldAccess = "none" | "analysis" | "records";

/** Freeze the pack's own record grants before changing analysis columns, including for old packs. */
export function setFieldAccess(
  sources: AccessPackSources,
  source: AdminCatalogSource,
  fields: readonly AdminCatalogColumn[],
  access: FieldAccess,
): AccessPackSources {
  const rule = sources[source.id];
  if (!rule || (access === "records" && !source.supports_drilldown)) return sources;
  const columns = new Set(rule.columns);
  const records = new Set(recordColumns(rule));
  const pii = new Set(rule.drilldown_pii_columns);
  for (const field of fields) {
    const { name } = field;
    if (field.pii) {
      if (access === "records") pii.add(name);
      else pii.delete(name);
      continue;
    }
    if (access === "records") {
      columns.add(name);
      records.add(name);
    } else {
      if (field.structural && !field.identity && !records.has(name)) continue;
      records.delete(name);
      if (access === "analysis" && !field.identity && !field.structural) columns.add(name);
      else columns.delete(name);
    }
  }
  return {
    ...sources,
    [source.id]: {
      columns: [...columns],
      ...(records.size > 0 && { record_columns: [...records] }),
      ...(pii.size > 0 && { drilldown_pii_columns: [...pii] }),
    },
  };
}

export function buildCreateAccessPackInput(
  form: AccessPackForm,
  catalogSources: readonly AdminCatalogSource[],
): AccessPackInput {
  const description = form.description.trim();
  return {
    name: form.name.trim(),
    ...(description ? { description } : {}),
    sources: normalizeAccessPackSources(form.sources, catalogSources),
  };
}

export function hasAccessPackChanges(
  editing: Pick<AccessPack, "name" | "description">,
  form: AccessPackForm,
  sourcesDirty: boolean,
): boolean {
  if (sourcesDirty) return true;
  const nextName = form.name.trim();
  const nextDescription = form.description.trim();
  const currentDescription = (editing.description ?? "").trim();
  return nextName !== editing.name || nextDescription !== currentDescription;
}

export function buildUpdateAccessPackInput(
  editing: Pick<AccessPack, "revision" | "name" | "description">,
  form: AccessPackForm,
  options: {
    includeSources: boolean;
    catalogSources?: readonly AdminCatalogSource[];
  },
): AccessPackUpdateInput {
  const nextName = form.name.trim();
  const nextDescription = form.description.trim();
  const currentDescription = (editing.description ?? "").trim();
  const nameChanged = nextName !== editing.name;
  const descriptionChanged = nextDescription !== currentDescription;

  if (options.includeSources) {
    if (!options.catalogSources) {
      throw new Error("更新数据表规则需要已加载的目录元数据");
    }
    return {
      revision: editing.revision,
      ...(nameChanged ? { name: nextName } : {}),
      ...(descriptionChanged ? { description: nextDescription } : {}),
      sources: normalizeAccessPackSources(form.sources, options.catalogSources),
    };
  }

  return {
    revision: editing.revision,
    ...(nameChanged ? { name: nextName } : {}),
    ...(descriptionChanged ? { description: nextDescription } : {}),
  };
}

export interface AccessPackDisplaySummary {
  sourceCount: number;
  columnCount: number;
  sourceTitles: string[];
  drilldownCount: number;
  drilldownTitles: string[];
  hasPersonalDetails: boolean;
  scopeText: string;
  drilldownText: string;
}

export function summarizeAccessPack(
  pack: Pick<AccessPack, "sources">,
  catalogSources: readonly AdminCatalogSource[] = [],
): AccessPackDisplaySummary {
  return summarizeGrants(grantedFields([pack], catalogSources), catalogSources);
}

export function summarizeGrants(
  grants: ReadonlyMap<string, SourceFieldGrant>,
  catalogSources: readonly AdminCatalogSource[],
): AccessPackDisplaySummary {
  let columnCount = 0;
  const sourceTitles: string[] = [];
  const drilldownTitles: string[] = [];
  let hasPersonalDetails = false;
  for (const source of catalogSources) {
    const grant = grants.get(source.id);
    if (!grant) continue;
    sourceTitles.push(source.title);
    columnCount += source.columns.filter(
      (col) =>
        grant.records.has(col.name) ||
        grant.pii.has(col.name) ||
        (!col.hidden && !col.identity && !col.structural && grant.analysis.has(col.name)),
    ).length;
    if (grant.records.size || grant.pii.size) drilldownTitles.push(source.title);
    if (grant.pii.size) hasPersonalDetails = true;
  }
  const sourceCount = sourceTitles.length;
  const drilldownCount = drilldownTitles.length;
  return {
    sourceCount,
    columnCount,
    sourceTitles,
    drilldownCount,
    drilldownTitles,
    hasPersonalDetails,
    scopeText: sourceCount === 0 ? "未配置数据表" : `${sourceCount} 张表 · ${columnCount} 个字段`,
    drilldownText: drilldownCount > 0 ? `${drilldownCount} 张表可查明细` : "仅汇总",
  };
}
