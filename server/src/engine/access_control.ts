import { dependencies, type Dataset, type Metric, type SemanticCatalog } from "@pa/semantic";
import { ForbiddenError } from "./errors.ts";
import { bind, dimensionSql, ident, type Leaf, type Params } from "./sql_expressions.ts";

export type Role = "viewer" | "analyst" | "admin";
export type OrgScope =
  | { kind: "all" }
  | { kind: "scoped"; organizations?: string[]; department_ids?: string[] };
export type Principal = {
  userId: string;
  email: string;
  name: string;
  role: Role;
  orgScope: OrgScope;
  sensitiveScopes: string[];
  orgFilter?: Extract<OrgScope, { kind: "scoped" }>;
};
export type AuthorizedCatalog = Omit<SemanticCatalog, "metrics"> & {
  metrics: Map<string, Metric & { canDrilldown: boolean }>;
  orgScopeSummary: OrgScope;
  visibleDatasets: Set<string>;
  visibleTimeSources: Set<string>;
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
  const metrics: AuthorizedCatalog["metrics"] = new Map();
  const decisions = new Map<string, boolean>();
  function visible(m: Metric): boolean {
    const cached = decisions.get(m.id);
    if (cached !== undefined) return cached;
    const scoped = c.policies.sensitive_domains.filter(
      (s) => s.id !== "restricted_detail" && m.domain && s.domains?.includes(m.domain),
    );
    const rules = scoped.length
      ? scoped
      : c.policies.sensitive_domains.filter((s) => s.id === "restricted_metrics" && !s.domains);
    const allowed =
      p.role === "admin" ||
      (((m.sensitivity !== "restricted" && !scoped.length) || rules.some((s) => granted(s, p))) &&
        dependencies(m).every((id) => visible(c.metrics.get(id)!)));
    decisions.set(m.id, allowed);
    return allowed;
  }
  const detail = c.policies.sensitive_domains.find((s) => s.id === "restricted_detail");
  const detailGranted = canInspect(c, p);
  for (const m of c.metrics.values()) {
    if (!visible(m)) continue;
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
  const visibleTimeSources = new Set([
    ...c.manifest.domains.filter((d) => publicDomains.has(d.id)).map((d) => d.time_source),
    ...[...visibleDatasets].map((id) => c.datasets.get(id)!.time_source),
  ]);
  const dimensionIds = new Set(
    [...visibleDatasets].flatMap((id) =>
      c.datasets
        .get(id)!
        .dimensions.filter((d) => !d.internal)
        .map((d) => d.id),
    ),
  );
  return {
    ...c,
    metrics,
    visibleDatasets,
    visibleTimeSources,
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
    for (const id of dependencies(metric)) visit(c.metrics.get(id)!);
  }
  for (const metric of metrics) visit(metric);
  return datasets;
}
export function scopeColumns(c: SemanticCatalog, d: Dataset) {
  const mapping = c.policies.row_level.datasets?.[d.id] ?? c.policies.row_level.default_mapping;
  return {
    organization: dimensionSql(d, mapping.org_scope),
    path:
      mapping.department_path_column === undefined
        ? c.manifest.org_scope.department_tree?.path_column
        : mapping.department_path_column,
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
  const predicates = [p.orgScope, ...(p.orgFilter ? [p.orgFilter] : [])].map((scope, index) => {
    if (scope.kind === "all") return null;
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
    if (!terms.length && index) return "FALSE";
    if (!terms.length) throw new ForbiddenError("No applicable organization or department scope");
    return `(${terms.join(" OR ")})`;
  });
  return predicates.filter(Boolean).join(" AND ") || null;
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
