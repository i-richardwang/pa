import type { z } from "zod";
import type { TimeContract } from "./time_contract.ts";
import {
  manifestSchema,
  policiesSchema,
  datasetSchema,
  metricSchema,
  templateSchema,
  type Dataset,
  type Metric,
  type Formula,
  type WhereClause,
} from "./package_members.ts";
export * from "./package_members.ts";
export interface PackageFiles {
  manifest: unknown;
  templates?: readonly unknown[];
  datasets: readonly unknown[];
  metrics: readonly unknown[];
  policies: unknown;
}
function index<T extends { id: string }>(rows: T[], kind: string) {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (map.has(row.id)) throw new Error(`Duplicate ${kind}: ${row.id}`);
    map.set(row.id, row);
  }
  return map;
}
export function requireReference<T>(
  map: ReadonlyMap<string, T>,
  key: string,
  owner = "catalog",
): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`${owner}: unknown reference ${key}`);
  return value;
}
function formulaReferences(f: Formula): string[] {
  if ("metric" in f) return [f.metric];
  return (f.op === "availability_guard" ? [f.value, f.availability] : [f.left, f.right]).flatMap(
    formulaReferences,
  );
}
function formulaValueReferences(f: Formula): string[] {
  if ("metric" in f) return [f.metric];
  if (f.op === "availability_guard") return formulaValueReferences(f.value);
  return [...formulaValueReferences(f.left), ...formulaValueReferences(f.right)];
}
export function dependencies(m: Metric) {
  return [
    ...("formula" in m ? formulaReferences(m.formula) : []),
    ...(m.guards ?? []).map((g) => g.support_metric),
  ];
}
function basis(c: TimeContract): NonNullable<TimeContract["value_basis"]> {
  if (typeof c.window === "object") return "rolling";
  if (c.window === "ytd") return "ytd";
  return c.aggregation === "last" ? "bucket_end" : "whole_bucket";
}
function mergeNamed<T extends { id: string }>(base: T[], own: T[], owner: string) {
  const merged = new Map(base.map((v) => [v.id, v]));
  for (const [key, v] of index(own, owner)) merged.set(key, v);
  return [...merged.values()];
}
export function assembleSemanticPackage(files: PackageFiles) {
  const manifest = manifestSchema.parse(files.manifest),
    policies = policiesSchema.parse(files.policies);
  const sources = index(manifest.time_sources, "time source"),
    domains = index(manifest.domains, "domain"),
    groups = index(manifest.dimension_groups, "dimension group");
  const templates = index(
    (files.templates ?? []).map((v) => templateSchema.parse(v)),
    "template",
  );
  type Template = z.infer<typeof templateSchema>;
  function inherit(
    item: Template,
    seen: string[] = [],
  ): Pick<Template, "dimensions" | "hierarchies"> {
    if (seen.includes(item.id))
      throw new Error(`Template cycle: ${[...seen, item.id].join(" -> ")}`);
    const base = item.extends
      ? inherit(requireReference(templates, item.extends, item.id), [...seen, item.id])
      : { dimensions: [], hierarchies: [] };
    return {
      dimensions: mergeNamed(base.dimensions, item.dimensions, item.id),
      hierarchies: mergeNamed(base.hierarchies, item.hierarchies, item.id),
    };
  }
  for (const t of templates.values()) inherit(t);
  const datasets = index(
    files.datasets.map((v) => {
      const d = datasetSchema.parse(v);
      if (templates.has(d.id)) throw new Error(`Duplicate dataset/template: ${d.id}`);
      return { ...d, ...inherit(d) };
    }),
    "dataset",
  );
  const metrics = index(
    files.metrics.map((v) => metricSchema.parse(v)),
    "metric",
  );
  if (!metrics.size) throw new Error("Missing metrics");
  type Dimension = Dataset["dimensions"][number];
  const dimensions = new Map<string, Dimension>();
  const tree = manifest.org_scope.department_tree;
  const recordSets = new Set<string>();
  for (const domain of domains.values()) requireReference(sources, domain.time_source, domain.id);
  for (const source of sources.values()) {
    if (requireReference(datasets, source.anchor_dataset, source.id).time_source !== source.id)
      throw new Error(`Wrong anchor dataset for ${source.id}`);
    if (source.reference_source) requireReference(sources, source.reference_source, source.id);
  }
  if (manifest.time_sources.filter((s) => s.primary).length > 1)
    throw new Error("Multiple primary time sources");
  for (const source of sources.values()) {
    const seen = new Set<string>([source.id]);
    let parent = source.reference_source;
    while (parent) {
      if (seen.has(parent)) throw new Error(`Time source cycle at ${parent}`);
      seen.add(parent);
      parent = requireReference(sources, parent, source.id).reference_source;
    }
  }
  for (const key of Object.keys(policies.row_level.datasets ?? {}))
    requireReference(datasets, key, "policy");
  index(policies.sensitive_domains, "sensitive scope");
  for (const scope of policies.sensitive_domains)
    for (const domain of scope.domains ?? []) requireReference(domains, domain, scope.id);
  for (const d of datasets.values()) {
    const source = requireReference(sources, d.time_source, d.id);
    if (d.period_mode === "ytd_snapshot" && source.kind !== "calendar")
      throw new Error(`YTD snapshot requires a calendar source: ${d.id}`);
    const local = index(d.dimensions, "dimension");
    const mapping = policies.row_level.datasets?.[d.id] ?? policies.row_level.default_mapping;
    const organization = requireReference(local, mapping.org_scope, d.id);
    const scopeMembers = [
      organization.id,
      manifest.org_scope.primary.dimension,
      ...(tree ? [tree.id_dimension, tree.label_dimension] : []),
    ];
    for (const key of scopeMembers)
      if (local.get(key)?.internal)
        throw new Error(`Organization scope references internal dimension: ${d.id}.${key}`);
    for (const dim of d.dimensions) {
      if (dim.dimension_group) requireReference(groups, dim.dimension_group, dim.id);
      if (dim.entity_label) {
        const target = requireReference(local, dim.entity_label, dim.id);
        if (target.id === dim.id || (!dim.internal && target.internal))
          throw new Error(`Invalid entity label: ${dim.id}`);
      }
      if (!dim.internal) {
        const previous = dimensions.get(dim.id);
        const semanticKey = (v: Dimension) =>
          JSON.stringify({
            type: v.type,
            title: v.title,
            dimension_group: v.dimension_group,
            entity_label: v.entity_label,
            value_order: v.value_order,
            numeric_filterable: v.numeric_filterable,
            dimension_kind: v.dimension_kind ?? "categorical",
          });
        if (previous && !previous.internal && semanticKey(previous) !== semanticKey(dim))
          throw new Error(`Conflicting dimension ${dim.id} in ${d.id}`);
        dimensions.set(dim.id, dim);
      } else if (!dimensions.has(dim.id)) {
        dimensions.set(dim.id, dim);
      }
    }
    for (const h of d.hierarchies)
      for (const member of h.levels) requireReference(local, member, h.id);
    if (source.kind === "observation")
      for (const member of Object.values(source.observation))
        if (member) requireReference(local, member, d.id);
    const r = d.record_set;
    if (r) {
      if (![r.entity_key, r.record_key].every((k) => requireReference(local, k, r.id).internal))
        throw new Error(`Record identity must be internal: ${r.id}`);
      if (recordSets.has(r.id)) throw new Error(`Duplicate record set: ${r.id}`);
      recordSets.add(r.id);
      const protectedColumns = new Set(
        [r.record_key, r.entity_key, ...[...r.fields, ...r.default_order].map((f) => f.member)]
          .map((key) => requireReference(local, key, r.id))
          .filter((dim) => dim.internal)
          .map((dim) => dim.column),
      );
      const path = departmentPathColumn({ manifest, policies }, d);
      for (const column of [organization.column, path, path ? tree?.label_path_column : undefined])
        if (column && protectedColumns.has(column))
          throw new Error(`Organization scope references record column: ${d.id}.${column}`);
      for (const dim of d.dimensions)
        if (!dim.internal && protectedColumns.has(dim.column))
          throw new Error(`Public dimension references record column: ${d.id}.${dim.id}`);
    }
  }
  for (const key of [
    manifest.org_scope.primary.dimension,
    policies.row_level.default_mapping.org_scope,
    ...(tree ? [tree.id_dimension, tree.label_dimension] : []),
  ])
    if (requireReference(dimensions, key, "org_scope").internal)
      throw new Error(`Organization scope references internal dimension: ${key}`);
  const visited = new Set<string>(),
    active = new Set<string>();
  const valueBases = new Map<string, ReturnType<typeof basis>>();
  const axes = new Map<string, string>();
  const axisOfSource = (key: string) =>
    requireReference(sources, key).kind === "calendar" ? "calendar" : `observation:${key}`;
  function visit(m: Metric) {
    if (visited.has(m.id)) return;
    if (active.has(m.id)) throw new Error(`Metric dependency cycle at ${m.id}`);
    active.add(m.id);
    const domain = m.domain ? requireReference(domains, m.domain, m.id) : undefined;
    for (const dim of m.incompatible_dimensions ?? [])
      requireReference(dimensions, dim.dimension, m.id);
    for (const dep of dependencies(m)) visit(requireReference(metrics, dep, m.id));
    const depAxes = new Set(dependencies(m).map((key) => requireReference(axes, key)));
    if (domain) depAxes.add(axisOfSource(domain.time_source));
    if ("dataset" in m)
      depAxes.add(axisOfSource(requireReference(datasets, m.dataset, m.id).time_source));
    if (depAxes.size !== 1) throw new Error(`Inconsistent time axes: ${m.id}`);
    axes.set(m.id, [...depAxes][0]);
    const c = m.time_contract;
    let resolved: ReturnType<typeof basis> = basis(c);
    if ("dataset" in m) {
      const d = requireReference(datasets, m.dataset, m.id);
      if (d.period_mode === "ytd_snapshot") {
        if (c.aggregation !== "last" || c.window !== "ytd" || m.agg.op === "period_average")
          throw new Error(`YTD snapshot requires last + ytd and a single-slice aggregate: ${m.id}`);
      } else if (c.aggregation === "last" && c.window !== "selected") {
        throw new Error(`Monthly last requires the selected window: ${m.id}`);
      }
      if (domain && domain.time_source !== d.time_source)
        throw new Error(`Time source mismatch: ${m.id}`);
      if (m.drilldown && !["count", "count_distinct"].includes(m.agg.op))
        throw new Error(`仅计数指标支持构成记录：${m.title}`);
      if (
        m.drilldown &&
        m.agg.op === "count_distinct" &&
        d.dimensions.find((dim) => dim.id === d.record_set?.entity_key)?.column !== m.agg.column
      )
        throw new Error(`去重指标与构成记录必须使用相同实体键：${m.title}`);
      if (m.drilldown && d.record_set?.id !== m.drilldown.record_set)
        throw new Error(`Unknown record set for ${m.id}`);
      if (c.aggregation === "recompute") throw new Error(`Leaf metric cannot recompute: ${m.id}`);
    } else {
      const refs = formulaReferences(m.formula);
      const values = formulaValueReferences(m.formula);
      const bases = new Set(values.map((key) => valueBases.get(key)));
      if (c.aggregation === "recompute") {
        if (typeof c.window === "object") resolved = "rolling";
        else if (c.window === "ytd") resolved = "ytd";
        else resolved = bases.size === 1 ? requireReference(valueBases, values[0]) : "whole_bucket";
      }
      for (const guard of m.guards ?? []) {
        const seen = new Set<string>();
        const checkValue = (key: string) => {
          if (seen.has(key) || key === guard.support_metric) return;
          seen.add(key);
          const dep = requireReference(metrics, key);
          if (dep.internal) {
            if ("formula" in dep) formulaValueReferences(dep.formula).forEach(checkValue);
          } else if (
            !dep.guards?.some(
              (g) => g.support_metric === guard.support_metric && g.threshold >= guard.threshold,
            )
          ) {
            throw new Error(`Missing minimum_support guard: ${m.id} / ${key}`);
          }
        };
        values.forEach(checkValue);
      }
      for (const key of values) {
        const dep = requireReference(metrics, key, m.id);
        const sameWindow = JSON.stringify(dep.time_contract.window) === JSON.stringify(c.window);
        const stockDenominator =
          dep.time_contract.window === "selected" && dep.time_contract.aggregation === "last";
        if (!sameWindow && !(c.aggregation === "recompute" && stockDenominator))
          throw new Error(`Inconsistent time window: ${m.id} / ${key}`);
        if (c.aggregation !== "recompute" && valueBases.get(key) !== resolved)
          throw new Error(`Inconsistent time basis: ${m.id} / ${key}`);
      }
      if (m.drilldown) {
        const f = m.formula,
          from = m.drilldown.from;
        const valid =
          (from === "numerator" && "op" in f && f.op === "ratio") ||
          (from === "value" && "op" in f && f.op === "availability_guard") ||
          refs.includes(from);
        const target =
          from === "numerator" && "op" in f && f.op === "ratio"
            ? f.left
            : from === "value" && "op" in f && f.op === "availability_guard"
              ? f.value
              : { metric: from };
        if (!valid || !("metric" in target) || !metrics.get(target.metric)?.drilldown)
          throw new Error(`Invalid drilldown source: ${m.id}.${from}`);
      }
    }
    if (c.value_basis && c.value_basis !== resolved)
      throw new Error(`Invalid value_basis: ${m.id}`);
    if (c.time_constraints?.observation_dimension)
      requireReference(dimensions, c.time_constraints.observation_dimension, m.id);
    valueBases.set(m.id, resolved);
    active.delete(m.id);
    visited.add(m.id);
  }
  for (const metric of metrics.values()) visit(metric);
  return {
    manifest,
    policies,
    datasets,
    dimensions,
    metrics,
    valueBases,
    timeSources: sources,
    domains,
  };
}
export type SemanticCatalog = ReturnType<typeof assembleSemanticPackage>;

export function aggregateColumns(m: Extract<Metric, { dataset: string }>): Set<string> {
  const result = new Set<string>();
  const collectWhere = (clause: WhereClause) => {
    if ("and" in clause) for (const child of clause.and) collectWhere(child);
    else if ("or" in clause) for (const child of clause.or) collectWhere(child);
    else {
      result.add(clause.column);
      if ("other_column" in clause) result.add(clause.other_column);
    }
  };
  for (const agg of m.agg.op === "period_average" ? [m.agg, m.agg.value] : [m.agg]) {
    if ("column" in agg) result.add(agg.column);
    for (const f of [agg.where ?? []].flat()) collectWhere(f);
  }
  return result;
}

export function departmentPathColumn(
  catalog: Pick<SemanticCatalog, "manifest" | "policies">,
  d: Dataset,
) {
  const mapping =
    catalog.policies.row_level.datasets?.[d.id] ?? catalog.policies.row_level.default_mapping;
  return mapping.department_path_column === undefined
    ? catalog.manifest.org_scope.department_tree?.path_column
    : mapping.department_path_column;
}

export function referencedColumns(catalog: SemanticCatalog, d: Dataset): Set<string> {
  const path = departmentPathColumn(catalog, d);
  const labels = catalog.manifest.org_scope.department_tree?.label_path_column;
  const result = new Set([
    ...d.dimensions.map((v) => v.column),
    ...Object.values(d.time_columns),
    ...(path ? [path] : []),
    ...(path && labels ? [labels] : []),
  ]);
  for (const m of catalog.metrics.values()) {
    if ("dataset" in m && m.dataset === d.id)
      for (const column of aggregateColumns(m)) result.add(column);
  }
  return result;
}
