import type {
  AccessPack,
  AccessPackInput,
  AccessPackSources,
  AccessPackUpdateInput,
  AdminCatalogColumn,
  AdminCatalogSource,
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

/** Business columns shown as selectable checkboxes on a source (structural, hidden and PII excluded). */
export function selectableBusinessColumns(source: AdminCatalogSource): AdminCatalogColumn[] {
  return source.columns.filter((col) => !col.pii && !col.structural && !col.hidden);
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
    const unsupportedDrilldown = rule.drilldown === true && !source.supports_drilldown;
    const piiNames = new Set(drilldownPiiColumns(source).map((c) => c.name));
    const rawPii = rule.drilldown_pii_columns ?? [];
    const stalePiiColumns =
      rule.drilldown === true && source.supports_drilldown
        ? sortedUnique(rawPii.filter((name) => !piiNames.has(name)))
        : sortedUnique(rawPii);

    if (staleColumns.length > 0 || unsupportedDrilldown || stalePiiColumns.length > 0) {
      sourceIssues.push({
        sourceId,
        sourceTitle: source.title,
        staleColumns,
        unsupportedDrilldown,
        stalePiiColumns,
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
    if (issue.unsupportedDrilldown) {
      parts.push("该表不再支持实名明细下钻");
    }
    if (issue.stalePiiColumns.length > 0) {
      parts.push(`已失效实名字段（${issue.stalePiiColumns.join("、")}）`);
    }
    lines.push(`${issue.sourceTitle}：${parts.join("；")}`);
  }
  return lines;
}

/**
 * Strips dropped/offline columns, PII columns accidentally placed in `columns`, unknown or
 * `entity_survival` sources, and drilldown flags on non-drillable sources.
 */
export function normalizeAccessPackSources(
  raw: AccessPackSources,
  catalogSources: readonly AdminCatalogSource[],
): AccessPackSources {
  const byId = new Map(configurableCatalogSources(catalogSources).map((s) => [s.id, s]));
  const normalized: AccessPackSources = {};

  for (const sourceId of Object.keys(raw).sort()) {
    const rule = raw[sourceId];
    if (!rule) continue;
    const source = byId.get(sourceId);
    if (!source) continue;

    const validNames = new Set(validStoredColumns(source).map((c) => c.name));
    const columns = sortedUnique(rule.columns.filter((name) => validNames.has(name)));

    const drilldown = rule.drilldown === true && source.supports_drilldown;
    const piiNames = new Set(drilldownPiiColumns(source).map((c) => c.name));
    const piiColumns = drilldown
      ? sortedUnique((rule.drilldown_pii_columns ?? []).filter((name) => piiNames.has(name)))
      : [];

    normalized[sourceId] = {
      columns,
      ...(drilldown ? { drilldown: true } : {}),
      ...(piiColumns.length > 0 ? { drilldown_pii_columns: piiColumns } : {}),
    };
  }
  return normalized;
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

export function togglePackColumn(
  sources: AccessPackSources,
  sourceId: string,
  columnName: string,
  checked: boolean,
): AccessPackSources {
  const rule = sources[sourceId];
  if (!rule) return sources;
  const nextColumns = checked
    ? sortedUnique([...rule.columns, columnName])
    : rule.columns.filter((name) => name !== columnName);
  return {
    ...sources,
    [sourceId]: {
      ...rule,
      columns: nextColumns,
    },
  };
}

export function selectAllPackColumns(
  sources: AccessPackSources,
  source: AdminCatalogSource,
): AccessPackSources {
  const rule = sources[source.id];
  if (!rule) return sources;
  return {
    ...sources,
    [source.id]: {
      ...rule,
      columns: sortedUnique([
        ...rule.columns,
        ...selectableBusinessColumns(source).map((c) => c.name),
      ]),
    },
  };
}

export function clearPackColumns(
  sources: AccessPackSources,
  sourceId: string,
  source: AdminCatalogSource,
): AccessPackSources {
  const rule = sources[sourceId];
  if (!rule) return sources;
  const selectable = new Set(selectableBusinessColumns(source).map((c) => c.name));
  return {
    ...sources,
    [sourceId]: {
      ...rule,
      columns: rule.columns.filter((name) => !selectable.has(name)),
    },
  };
}

export function togglePackDrilldown(
  sources: AccessPackSources,
  source: AdminCatalogSource,
  enabled: boolean,
): AccessPackSources {
  const rule = sources[source.id];
  if (!rule || !source.supports_drilldown) return sources;
  if (!enabled) {
    return {
      ...sources,
      [source.id]: {
        columns: rule.columns,
      },
    };
  }
  return {
    ...sources,
    [source.id]: {
      ...rule,
      drilldown: true,
    },
  };
}

export function togglePackPiiColumn(
  sources: AccessPackSources,
  sourceId: string,
  columnName: string,
  checked: boolean,
): AccessPackSources {
  const rule = sources[sourceId];
  if (!rule?.drilldown) return sources;
  const current = rule.drilldown_pii_columns ?? [];
  const nextPii = checked
    ? sortedUnique([...current, columnName])
    : current.filter((name) => name !== columnName);
  const { drilldown_pii_columns: _, ...base } = rule;
  return {
    ...sources,
    [sourceId]: nextPii.length > 0 ? { ...base, drilldown_pii_columns: nextPii } : base,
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
  scopeText: string;
  drilldownText: string;
}

export function summarizeAccessPack(
  pack: Pick<AccessPack, "sources">,
  catalogSources?: readonly AdminCatalogSource[],
): AccessPackDisplaySummary {
  const byId =
    catalogSources !== undefined
      ? new Map(configurableCatalogSources(catalogSources).map((s) => [s.id, s]))
      : null;

  let sourceCount = 0;
  let columnCount = 0;
  const sourceTitles: string[] = [];
  const drilldownTitles: string[] = [];

  for (const sourceId of Object.keys(pack.sources).sort()) {
    const rule = pack.sources[sourceId];
    if (!rule) continue;
    if (byId) {
      const meta = byId.get(sourceId);
      if (!meta) continue;
      sourceCount += 1;
      sourceTitles.push(meta.title);
      const selectable = new Set(selectableBusinessColumns(meta).map((c) => c.name));
      columnCount += new Set(rule.columns.filter((col) => selectable.has(col))).size;
      if (rule.drilldown === true && meta.supports_drilldown) {
        drilldownTitles.push(meta.title);
      }
    } else {
      sourceCount += 1;
      sourceTitles.push(sourceId);
      columnCount += new Set(rule.columns).size;
      if (rule.drilldown === true) {
        drilldownTitles.push(sourceId);
      }
    }
  }

  const drilldownCount = drilldownTitles.length;
  return {
    sourceCount,
    columnCount,
    sourceTitles,
    drilldownCount,
    drilldownTitles,
    scopeText: sourceCount === 0 ? "未配置数据表" : `${sourceCount} 张表 · ${columnCount} 个字段`,
    drilldownText: drilldownCount > 0 ? `可下钻 ${drilldownCount} 张表` : "仅聚合",
  };
}

export function summarizePackInline(
  pack: Pick<AccessPack, "sources">,
  catalogSources?: readonly AdminCatalogSource[],
): string {
  const summary = summarizeAccessPack(pack, catalogSources);
  if (summary.sourceCount === 0) return "未配置数据表";
  return `${summary.sourceCount} 张表 · ${summary.drilldownText}`;
}
