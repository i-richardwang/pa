import {
  requireReference,
  departmentPathColumn,
  dependencies,
  type Dataset,
  type OrgScope,
  type OrgSelection,
  type PrincipalDto,
  type Metric,
  type SemanticCatalog,
} from "@pa/semantic";
import { ForbiddenError } from "./errors.ts";
import { bind, dimensionSql, ident, type Leaf, type Params } from "./sql_expressions.ts";

export type Principal = PrincipalDto & {
  orgFilter?: Extract<OrgScope, { kind: "scoped" }>;
};

export function withQueryOrgFilter(p: Principal, selection?: OrgSelection): Principal {
  return selection?.organizations?.length || selection?.department_ids?.length
    ? { ...p, orgFilter: { kind: "scoped", ...selection } }
    : p;
}
export type AuthorizedCatalog = Omit<SemanticCatalog, "metrics"> & {
  metrics: Map<string, Metric & { canDrilldown: boolean }>;
  orgScopeSummary: OrgScope;
  visibleDatasets: Set<string>;
  visibleTimeSources: Set<string>;
  queryTimeSources: Set<string>;
  scopeBlockedMetrics: Set<string>;
};

function granted(rule: SemanticCatalog["policies"]["sensitive_domains"][number], p: Principal) {
  return (
    p.sensitiveScopes.includes(rule.id) &&
    (!rule.allowed_roles || rule.allowed_roles.includes(p.role))
  );
}
export function canInspect(c: SemanticCatalog, p: Principal) {
  return (
    p.role === "admin" ||
    c.policies.sensitive_domains.some((s) => s.id === "restricted_detail" && granted(s, p))
  );
}
export function drillLeaf(c: SemanticCatalog, m: Metric): Leaf | undefined {
  if (!m.drilldown) return;
  if ("dataset" in m)
    return c.datasets.get(m.dataset)?.record_set?.id === m.drilldown.record_set ? m : undefined;
  const from = m.drilldown.from;
  const f = m.formula;
  const target =
    from === "numerator" && "op" in f && f.op === "ratio"
      ? f.left
      : from === "value" && "op" in f && f.op === "availability_guard"
        ? f.value
        : { metric: from };
  const dep = "metric" in target && c.metrics.get(target.metric);
  return dep ? drillLeaf(c, dep) : undefined;
}
export function authorizeCatalog(c: SemanticCatalog, p: Principal): AuthorizedCatalog {
  const datasets = new Map([...c.datasets].filter(([, d]) => supportsDatasetScope(c, d, p)));
  const metrics: AuthorizedCatalog["metrics"] = new Map();
  const scopeBlockedMetrics = new Set<string>();
  const sensitivityDecisions = new Map<string, boolean>();
  const scopeDecisions = new Map<string, boolean>();
  function scopeAllows(m: Metric): boolean {
    const cached = scopeDecisions.get(m.id);
    if (cached !== undefined) return cached;
    const allowed =
      (!("dataset" in m) || datasets.has(m.dataset)) &&
      dependencies(m).every((id) => scopeAllows(requireReference(c.metrics, id)));
    scopeDecisions.set(m.id, allowed);
    return allowed;
  }
  function sensitivityAllows(m: Metric): boolean {
    const cached = sensitivityDecisions.get(m.id);
    if (cached !== undefined) return cached;
    const scoped = c.policies.sensitive_domains.filter(
      (s) => s.id !== "restricted_detail" && m.domain && s.domains?.includes(m.domain),
    );
    const rules = scoped.length
      ? scoped
      : c.policies.sensitive_domains.filter((s) => s.id === "restricted_metrics" && !s.domains);
    const allowed =
      (p.role === "admin" ||
        (m.sensitivity !== "restricted" && !scoped.length) ||
        rules.some((s) => granted(s, p))) &&
      dependencies(m).every((id) => sensitivityAllows(requireReference(c.metrics, id)));
    sensitivityDecisions.set(m.id, allowed);
    return allowed;
  }
  const detail = c.policies.sensitive_domains.find((s) => s.id === "restricted_detail");
  const detailGranted = canInspect(c, p);
  for (const m of c.metrics.values()) {
    if (!sensitivityAllows(m)) continue;
    if (!scopeAllows(m)) {
      if (!m.internal) scopeBlockedMetrics.add(m.id);
      continue;
    }
    const leaf = drillLeaf(c, m);
    const recordDomain = leaf?.domain ?? m.domain;
    const domainGranted =
      p.role === "admin" ||
      !detail?.domains ||
      (!!recordDomain && detail.domains.includes(recordDomain));
    metrics.set(m.id, { ...m, canDrilldown: detailGranted && domainGranted && !!leaf });
  }
  const publicMetrics = [...metrics.values()].filter((m) => !m.internal);
  const visibleDatasets = metricDatasets(c, publicMetrics);
  const publicDomains = new Set(publicMetrics.map((m) => m.domain));
  const queryTimeSources = new Set([
    ...c.manifest.domains.filter((d) => publicDomains.has(d.id)).map((d) => d.time_source),
    ...[...visibleDatasets].map((id) => requireReference(c.datasets, id).time_source),
  ]);
  const visibleTimeSources = new Set(queryTimeSources);
  for (const id of visibleTimeSources) {
    const reference = requireReference(c.timeSources, id).reference_source;
    if (reference) visibleTimeSources.add(reference);
  }
  const dimensionIds = new Set(
    [...visibleDatasets].flatMap((id) =>
      requireReference(c.datasets, id)
        .dimensions.filter((d) => !d.internal)
        .map((d) => d.id),
    ),
  );
  return {
    ...c,
    metrics,
    datasets,
    timeSources: new Map([...c.timeSources].filter(([id]) => visibleTimeSources.has(id))),
    visibleDatasets,
    visibleTimeSources,
    queryTimeSources,
    scopeBlockedMetrics,
    dimensions: new Map([...c.dimensions].filter(([id]) => dimensionIds.has(id))),
    orgScopeSummary: p.orgScope,
  };
}
export function metricDatasets(c: SemanticCatalog, metrics: Iterable<Metric>) {
  const datasets = new Set<string>(),
    visited = new Set<string>();
  function visit(metric: Metric) {
    if (visited.has(metric.id)) return;
    visited.add(metric.id);
    if ("dataset" in metric) datasets.add(metric.dataset);
    for (const id of dependencies(metric)) visit(requireReference(c.metrics, id));
  }
  for (const metric of metrics) visit(metric);
  return datasets;
}
export function scopeColumns(c: SemanticCatalog, d: Dataset) {
  const mapping = c.policies.row_level.datasets?.[d.id] ?? c.policies.row_level.default_mapping;
  return {
    organization: dimensionSql(d, mapping.org_scope),
    path: departmentPathColumn(c, d),
  };
}
export function supportsDatasetScope(c: SemanticCatalog, d: Dataset, p: Principal) {
  return (
    p.orgScope.kind === "all" ||
    !!p.orgScope.organizations?.length ||
    (!!p.orgScope.department_ids?.length && !!scopeColumns(c, d).path)
  );
}
export function buildDatasetRlsSql(c: SemanticCatalog, d: Dataset, p: Principal, params: Params) {
  const filters: string[] = [];
  for (const scope of [p.orgScope, p.orgFilter]) {
    if (!scope || scope.kind === "all") continue;
    const { organization, path } = scopeColumns(c, d);
    const terms: string[] = [];
    if (scope.organizations?.length)
      terms.push(
        `${organization} IN (${scope.organizations.map((v) => bind(params, v)).join(", ")})`,
      );
    for (const id of scope.department_ids ?? []) {
      if (!id || id.includes("/")) throw new ForbiddenError("Invalid department scope");
      if (path) terms.push(`CONTAINS(CAST(${ident(path)} AS VARCHAR), ${bind(params, `/${id}/`)})`);
    }
    if (!terms.length && scope === p.orgScope)
      throw new ForbiddenError("No applicable organization or department scope");
    filters.push(terms.length ? `(${terms.join(" OR ")})` : "FALSE");
  }
  return filters.join(" AND ") || null;
}

export function scopeIncludes(scope: OrgScope, organization: unknown, path: unknown) {
  return (
    scope.kind === "all" ||
    (typeof organization === "string" && scope.organizations?.includes(organization)) ||
    (typeof path === "string" &&
      scope.department_ids?.some((id) => id && !id.includes("/") && path.includes(`/${id}/`))) ||
    false
  );
}
