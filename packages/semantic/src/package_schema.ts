import { z } from "zod";
import { id, label, decimals, predicates, nonNullScalar, valueFormat } from "./primitives.ts";
import { timeContract, type TimeContract } from "./time_contract.ts";

const named = { id, title: label, description: label };
const group = z.strictObject(named);
const observation = z.strictObject({
  id_dimension: id,
  date_dimension: id,
  title_dimension: id.optional(),
});
const sourceFields = {
  id,
  title: label,
  anchor_dataset: id,
  primary: z.boolean().optional(),
  reference_source: id.optional(),
  comparison_policy: z.enum(["calendar", "explicit_only"]).optional(),
};
export const manifestSchema = z.strictObject({
  schema_version: z.literal(2),
  id,
  title: label,
  org_scope: z.strictObject({
    title: label.optional(),
    primary: z.strictObject({ dimension: id, title: label }),
    department_tree: z
      .strictObject({
        id_dimension: id,
        label_dimension: id,
        path_column: id,
        label_path_column: id.optional(),
      })
      .optional(),
  }),
  time_sources: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({ ...sourceFields, kind: z.literal("calendar") }),
        z.strictObject({ ...sourceFields, kind: z.literal("observation"), observation }),
      ]),
    )
    .min(1),
  domains: z.array(group.extend({ time_source: id, synonyms: z.array(label).optional() })).min(1),
  dimension_groups: z.array(group).min(1),
});
const dimension = z
  .strictObject({
    id,
    column: id,
    transform: z
      .strictObject({
        op: z.literal("substr"),
        start: z.int().positive(),
        length: z.int().positive(),
      })
      .optional(),
    type: z.enum(["string", "number", "boolean", "date"]),
    title: label.optional(),
    description: label.optional(),
    dimension_group: id.optional(),
    entity_label: id.optional(),
    value_order: z.array(nonNullScalar).min(1).optional(),
    numeric_filterable: z.boolean().optional(),
    user_note: z.union([z.boolean(), label]).optional(),
    ai_context: label.optional(),
    internal: z.boolean().optional(),
  })
  .refine(
    (d) => d.internal || (d.title && d.description && d.dimension_group),
    "Public dimension requires title, description and dimension_group",
  )
  .refine((d) => !d.numeric_filterable || d.type === "number", "Numeric filter needs number type");
const hierarchy = z.strictObject({ id, title: label.optional(), levels: z.array(id).min(1) });
const recordSet = z.strictObject({
  ...named,
  record_key: id,
  entity_key: id,
  default_order: z.array(z.strictObject({ member: id, direction: z.enum(["asc", "desc"]) })).min(1),
  fields: z.array(z.strictObject({ member: id, title: label.optional() })).min(1),
});
const templateFields = {
  extends: id.optional(),
  dimensions: z.array(dimension).default([]),
  hierarchies: z.array(hierarchy).default([]),
};
export const templateSchema = z.strictObject({ id, ...templateFields });
export const datasetSchema = z.strictObject({
  ...named,
  ...templateFields,
  parquet: z.string().regex(/^[a-z][a-z0-9_]*\.parquet$/),
  time_source: id,
  period_mode: z.enum(["monthly", "ytd_snapshot"]).default("monthly"),
  observation_scope: label,
  time_columns: z.strictObject({ period_month: id, year: id.optional(), month: id.optional() }),
  record_set: recordSet.optional(),
});
export type Dataset = z.infer<typeof datasetSchema>;
export type WhereClause =
  | { column: string; op: "one_of" | "none_of"; value: (string | number | boolean)[] }
  | { column: string; op: "gt" | "gte" | "lt" | "lte"; value: number }
  | { column: string; op: "between"; value: [number, number] }
  | { column: string; op: "is_not_null" }
  | {
      column: string;
      op: "gt_col" | "gte_col" | "lt_col" | "lte_col" | "lte_month_end_col";
      other_column: string;
    }
  | { and: WhereClause[] }
  | { or: WhereClause[] };
const where: z.ZodType<WhereClause> = z.lazy(() =>
  z.union([
    ...predicates("column"),
    z.strictObject({ column: id, op: z.literal("is_not_null") }),
    z.strictObject({
      column: id,
      op: z.enum(["gt_col", "gte_col", "lt_col", "lte_col", "lte_month_end_col"]),
      other_column: id,
    }),
    z.strictObject({ and: z.array(where).min(1) }),
    z.strictObject({ or: z.array(where).min(1) }),
  ]),
);
const conditions = z.union([where, z.array(where).min(1)]).optional();
const countAgg = z.strictObject({ op: z.literal("count"), where: conditions });
const columnAgg = z.strictObject({
  op: z.enum(["count_distinct", "sum", "avg", "min", "max"]),
  column: id,
  where: conditions,
});
const additiveAgg = z.discriminatedUnion("op", [
  countAgg,
  columnAgg.extend({ op: z.literal("sum") }),
]);
const aggregation = z.union([
  countAgg,
  columnAgg,
  z.strictObject({ op: z.literal("period_average"), value: additiveAgg, where: conditions }),
]);
export type Formula =
  | { metric: string; missing?: "null" | "zero" }
  | { op: "ratio" | "add" | "sub" | "mul"; left: Formula; right: Formula }
  | { op: "availability_guard"; value: Formula; availability: Formula };
const formula: z.ZodType<Formula> = z.lazy(() =>
  z.union([
    z.strictObject({ metric: id, missing: z.enum(["null", "zero"]).optional() }),
    z.strictObject({ op: z.enum(["ratio", "add", "sub", "mul"]), left: formula, right: formula }),
    z.strictObject({ op: z.literal("availability_guard"), value: formula, availability: formula }),
  ]),
);
const metricFields = {
  ...named,
  domain: id.optional(),
  format: valueFormat,
  decimals: decimals.optional(),
  time_contract: timeContract,
  capabilities: z.strictObject({ percent_of_total: z.boolean() }).optional(),
  guards: z
    .array(
      z.strictObject({
        kind: z.literal("minimum_support"),
        support_metric: id,
        threshold: z.int().positive(),
      }),
    )
    .optional(),
  incompatible_dimensions: z.array(z.strictObject({ dimension: id, reason: label })).optional(),
  sensitivity: z.literal("restricted").optional(),
  ai_context: label.optional(),
  internal: z.boolean().optional(),
};
export const metricSchema = z
  .union([
    z.strictObject({
      ...metricFields,
      dataset: id,
      agg: aggregation,
      drilldown: z.strictObject({ record_set: id }).optional(),
    }),
    z.strictObject({
      ...metricFields,
      formula,
      drilldown: z.strictObject({ from: id }).optional(),
    }),
  ])
  .refine((m) => m.internal || m.domain, "Public metric requires domain");
export type Metric = z.infer<typeof metricSchema>;
const mapping = z.strictObject({ org_scope: id, department_path_column: id.nullable().optional() });
export const policiesSchema = z.strictObject({
  row_level: z.strictObject({
    default_mapping: mapping,
    datasets: z.record(id, mapping).optional(),
  }),
  sensitive_domains: z.array(
    z.strictObject({
      id,
      title: label,
      description: label.optional(),
      domains: z.array(id).optional(),
      allowed_roles: z.array(z.enum(["viewer", "analyst", "admin"])).optional(),
    }),
  ),
});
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
function need<T>(map: Map<string, T>, key: string, owner: string): T {
  const value = map.get(key);
  if (value === undefined) throw new Error(`${owner}: unknown reference ${key}`);
  return value;
}
export function formulaReferences(f: Formula): string[] {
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
      ? inherit(need(templates, item.extends, item.id), [...seen, item.id])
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
  const dimensions = new Map<string, z.infer<typeof dimension>>();
  const tree = manifest.org_scope.department_tree;
  const recordSets = new Set<string>();
  for (const domain of domains.values()) need(sources, domain.time_source, domain.id);
  for (const source of sources.values()) {
    if (need(datasets, source.anchor_dataset, source.id).time_source !== source.id)
      throw new Error(`Wrong anchor dataset for ${source.id}`);
    if (source.reference_source) need(sources, source.reference_source, source.id);
  }
  if (manifest.time_sources.filter((s) => s.primary).length > 1)
    throw new Error("Multiple primary time sources");
  for (const source of sources.values()) {
    const seen = new Set<string>([source.id]);
    let parent = source.reference_source;
    while (parent) {
      if (seen.has(parent)) throw new Error(`Time source cycle at ${parent}`);
      seen.add(parent);
      parent = need(sources, parent, source.id).reference_source;
    }
  }
  for (const key of Object.keys(policies.row_level.datasets ?? {})) need(datasets, key, "policy");
  index(policies.sensitive_domains, "sensitive scope");
  for (const scope of policies.sensitive_domains)
    for (const domain of scope.domains ?? []) need(domains, domain, scope.id);
  for (const d of datasets.values()) {
    const source = need(sources, d.time_source, d.id);
    if (d.period_mode === "ytd_snapshot" && source.kind !== "calendar")
      throw new Error(`YTD snapshot requires a calendar source: ${d.id}`);
    const local = index(d.dimensions, "dimension");
    const mapping = policies.row_level.datasets?.[d.id] ?? policies.row_level.default_mapping;
    const organization = need(local, mapping.org_scope, d.id);
    const scopeMembers = [
      organization.id,
      manifest.org_scope.primary.dimension,
      ...(tree ? [tree.id_dimension, tree.label_dimension] : []),
    ];
    for (const key of scopeMembers)
      if (local.get(key)?.internal)
        throw new Error(`Organization scope references internal dimension: ${d.id}.${key}`);
    for (const dim of d.dimensions) {
      if (dim.dimension_group) need(groups, dim.dimension_group, dim.id);
      if (dim.entity_label) {
        const target = need(local, dim.entity_label, dim.id);
        if (target.id === dim.id || (!dim.internal && target.internal))
          throw new Error(`Invalid entity label: ${dim.id}`);
      }
      if (!dim.internal) {
        const previous = dimensions.get(dim.id);
        const semanticKey = (v: z.infer<typeof dimension>) =>
          JSON.stringify({
            type: v.type,
            title: v.title,
            dimension_group: v.dimension_group,
            entity_label: v.entity_label,
            value_order: v.value_order,
            numeric_filterable: v.numeric_filterable,
          });
        if (previous && !previous.internal && semanticKey(previous) !== semanticKey(dim))
          throw new Error(`Conflicting dimension ${dim.id} in ${d.id}`);
        dimensions.set(dim.id, dim);
      } else if (!dimensions.has(dim.id)) {
        dimensions.set(dim.id, dim);
      }
    }
    for (const h of d.hierarchies) for (const member of h.levels) need(local, member, h.id);
    if (source.kind === "observation")
      for (const member of Object.values(source.observation)) if (member) need(local, member, d.id);
    const r = d.record_set;
    if (r) {
      if (![r.entity_key, r.record_key].every((k) => need(local, k, r.id).internal))
        throw new Error(`Record identity must be internal: ${r.id}`);
      if (recordSets.has(r.id)) throw new Error(`Duplicate record set: ${r.id}`);
      recordSets.add(r.id);
      const protectedColumns = new Set(
        [r.record_key, r.entity_key, ...[...r.fields, ...r.default_order].map((f) => f.member)]
          .map((key) => need(local, key, r.id))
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
    if (need(dimensions, key, "org_scope").internal)
      throw new Error(`Organization scope references internal dimension: ${key}`);
  const visited = new Set<string>(),
    active = new Set<string>();
  const valueBases = new Map<string, ReturnType<typeof basis>>();
  const axes = new Map<string, string>();
  const axisOfSource = (key: string) =>
    sources.get(key)!.kind === "calendar" ? "calendar" : `observation:${key}`;
  function visit(m: Metric) {
    if (visited.has(m.id)) return;
    if (active.has(m.id)) throw new Error(`Metric dependency cycle at ${m.id}`);
    active.add(m.id);
    const domain = m.domain ? need(domains, m.domain, m.id) : undefined;
    for (const dim of m.incompatible_dimensions ?? []) need(dimensions, dim.dimension, m.id);
    for (const dep of dependencies(m)) visit(need(metrics, dep, m.id));
    const depAxes = new Set(dependencies(m).map((key) => axes.get(key)!));
    if (domain) depAxes.add(axisOfSource(domain.time_source));
    if ("dataset" in m) depAxes.add(axisOfSource(need(datasets, m.dataset, m.id).time_source));
    if (depAxes.size !== 1) throw new Error(`Inconsistent time axes: ${m.id}`);
    axes.set(m.id, [...depAxes][0]);
    const c = m.time_contract;
    let resolved: ReturnType<typeof basis> = basis(c);
    if ("dataset" in m) {
      const d = need(datasets, m.dataset, m.id);
      if (d.period_mode === "ytd_snapshot") {
        if (c.aggregation !== "last" || c.window !== "ytd" || m.agg.op === "period_average")
          throw new Error(`YTD snapshot requires last + ytd and a single-slice aggregate: ${m.id}`);
      } else if (c.aggregation === "last" && c.window !== "selected") {
        throw new Error(`Monthly last requires the selected window: ${m.id}`);
      }
      if (domain && domain.time_source !== d.time_source)
        throw new Error(`Time source mismatch: ${m.id}`);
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
        else resolved = bases.size === 1 ? valueBases.get(values[0])! : "whole_bucket";
      }
      for (const guard of m.guards ?? []) {
        const seen = new Set<string>();
        const checkValue = (key: string) => {
          if (seen.has(key) || key === guard.support_metric) return;
          seen.add(key);
          const dep = metrics.get(key)!;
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
        const dep = need(metrics, key, m.id);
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
        if (!valid) throw new Error(`Invalid drilldown source: ${m.id}.${from}`);
      }
    }
    if (c.value_basis && c.value_basis !== resolved)
      throw new Error(`Invalid value_basis: ${m.id}`);
    if (c.time_constraints?.observation_dimension)
      need(dimensions, c.time_constraints.observation_dimension, m.id);
    valueBases.set(m.id, resolved);
    active.delete(m.id);
    visited.add(m.id);
  }
  for (const metric of metrics.values()) visit(metric);
  return { manifest, policies, datasets, dimensions, metrics, valueBases };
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
