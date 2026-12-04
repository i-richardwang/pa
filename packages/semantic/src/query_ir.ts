import { z } from "zod";
import { id, label, decimals, predicates, valueFormat } from "./primitives.ts";
import { timeSpec, type TimeSpec } from "./time_contract.ts";
import { type SemanticCatalog, type Metric, dependencies } from "./package_schema.ts";

const filter = z.union(predicates("dimension"));
const filters = z.array(filter).optional();
const columnTime = timeSpec.refine(
  (t) =>
    !("compare" in t && t.compare) &&
    !("grain" in t && t.grain && t.grain !== "total") &&
    !(
      t.kind === "observation" &&
      (t.selection.kind === "trend" ||
        (t.selection.kind === "occurrence" && t.selection.compare_id))
    ),
  "Column time must select one period",
);
const output = { key: id, title: label.optional() };
const queryColumn = z.discriminatedUnion("kind", [
  z.strictObject({
    ...output,
    kind: z.literal("metric"),
    metric: id,
    time: columnTime.optional(),
    filters,
  }),
  z.strictObject({
    ...output,
    kind: z.literal("percent_of_total"),
    metric: id,
    over_dimension: id,
  }),
  z.strictObject({
    ...output,
    title: label,
    kind: z.literal("calc"),
    expr: z.strictObject({ op: z.enum(["+", "-", "*", "/"]), left: id, right: id }),
    format: valueFormat.optional(),
    decimals: decimals.optional(),
  }),
]);
export const semanticQuery = z.strictObject({
  dimensions: z.array(id).optional(),
  time: timeSpec,
  filters,
  columns: z.array(queryColumn).min(1),
  having: z
    .array(
      z.strictObject({
        column: id,
        op: z.enum(["gt", "gte", "lt", "lte", "eq"]),
        value: z.number(),
      }),
    )
    .optional(),
  sort: z
    .strictObject({
      by: id,
      dimension: id.optional(),
      direction: z.enum(["asc", "desc"]),
      limit: z.int().positive().optional(),
    })
    .optional(),
  summary: z.literal("grand_total").optional(),
});
export type SemanticQuery = z.infer<typeof semanticQuery>;
export interface Diagnostic {
  code: string;
  field: string;
  message: string;
  suggestion: string;
}
function monthBuckets(t: TimeSpec) {
  return (
    t.kind === "month" ||
    t.kind === "latest_month" ||
    ("grain" in t && t.grain === "month") ||
    (t.kind === "range" && t.from === t.to) ||
    (t.kind === "trailing" && t.count === 1 && t.unit === "month")
  );
}
export function validateQueryFeasibility(catalog: SemanticCatalog, input: unknown): Diagnostic[] {
  const parsed = semanticQuery.safeParse(input);
  if (!parsed.success)
    return parsed.error.issues.map((i) => ({
      code: "invalid_query",
      field: i.path.join("."),
      message: i.message,
      suggestion: "Use the declared query field and value type.",
    }));
  const q = parsed.data,
    problems: Diagnostic[] = [];
  const issue = (code: string, field: string, message: string, suggestion: string) =>
    problems.push({ code, field, message, suggestion });
  const dims = q.dimensions ?? [],
    columns = new Map(q.columns.map((c) => [c.key, c]));
  if (new Set(dims).size !== dims.length)
    issue(
      "duplicate_dimension",
      "dimensions",
      "Repeated grouping dimension",
      "Select each dimension once.",
    );
  if (columns.size !== q.columns.length)
    issue("duplicate_column", "columns", "Repeated column key", "Give every column a unique key.");
  function checkDimension(key: string, field: string) {
    const d = catalog.dimensions.get(key);
    if (!d || d.internal)
      issue(
        "unknown_dimension",
        field,
        `Unavailable dimension: ${key}`,
        "Select a visible dimension.",
      );
    return d;
  }
  for (const key of dims) checkDimension(key, "dimensions");
  function checkFilters(selected: z.infer<typeof filters>, field: string) {
    for (const f of selected ?? []) {
      const d = checkDimension(f.dimension, field);
      if (!d || d.internal) continue;
      if (f.op === "one_of" || f.op === "none_of") {
        if (f.value.some((v) => typeof v !== (d.type === "date" ? "string" : d.type)))
          issue("filter_type", field, `Wrong value type for ${d.id}`, `Supply ${d.type} values.`);
      } else if (!d.numeric_filterable)
        issue(
          "numeric_filter_unavailable",
          field,
          `Range filter unavailable for ${d.id}`,
          "Use an enumerated filter or a numeric-filterable dimension.",
        );
    }
  }
  checkFilters(q.filters, "filters");
  const visited = new Set<string>(),
    active = new Set<string>();
  function checkCalc(key: string) {
    if (visited.has(key)) return;
    if (active.has(key)) {
      issue("column_cycle", key, `Calculation cycle at ${key}`, "Remove the circular reference.");
      return;
    }
    const c = columns.get(key);
    if (!c) {
      issue(
        "unknown_column",
        key,
        `Unknown column: ${key}`,
        "Reference a column key from this query.",
      );
      return;
    }
    if (c.kind === "calc") {
      active.add(key);
      checkCalc(c.expr.left);
      checkCalc(c.expr.right);
      active.delete(key);
    }
    visited.add(key);
  }
  for (const [i, c] of q.columns.entries()) {
    const field = `columns.${i}`;
    if (c.kind === "calc") {
      checkCalc(c.key);
      continue;
    }
    const m = catalog.metrics.get(c.metric);
    if (!m || m.internal) {
      issue("unknown_metric", field, `Unavailable metric: ${c.metric}`, "Select a visible metric.");
      continue;
    }
    const local = c.kind === "metric" ? c.filters : undefined;
    checkFilters(local, `${field}.filters`);
    const members = new Set([
      ...dims,
      ...[...(q.filters ?? []), ...(local ?? [])].map((f) => f.dimension),
    ]);
    const t = (c.kind === "metric" && c.time) || q.time;
    if (
      c.kind === "percent_of_total" &&
      (!m.capabilities?.percent_of_total || !dims.includes(c.over_dimension))
    )
      issue(
        "percent_of_total_unavailable",
        field,
        "The metric or grouping does not support this percentage.",
        "Select an enabled metric and a grouped denominator dimension.",
      );
    const checked = new Set<string>();
    function checkMetric(metric: Metric) {
      if (checked.has(metric.id)) return;
      checked.add(metric.id);
      for (const d of metric.incompatible_dimensions ?? [])
        if (members.has(d.dimension))
          issue(
            "incompatible_dimension",
            field,
            d.reason,
            `Remove ${d.dimension} or select another metric.`,
          );
      if ("dataset" in metric) {
        const ds = catalog.datasets.get(metric.dataset)!;
        for (const key of members)
          if (!ds.dimensions.some((d) => d.id === key && !d.internal))
            issue(
              "dimension_unavailable",
              field,
              `${key} unavailable on ${ds.id}`,
              "Select a dimension shared by all components.",
            );
        const src = catalog.manifest.time_sources.find((s) => s.id === ds.time_source)!;
        if (t.kind === "observation" && src.kind !== "observation")
          issue(
            "observation_unavailable",
            field,
            `${metric.id} uses calendar time`,
            "Use a calendar period.",
          );
        if (
          (src.kind === "observation" || src.comparison_policy === "explicit_only") &&
          "compare" in t &&
          typeof t.compare === "string"
        )
          issue(
            "explicit_comparison_required",
            field,
            "This time source requires explicit comparisons.",
            "Select an occurrence or a custom baseline.",
          );
      }
      const constraints = metric.time_contract.time_constraints;
      if (constraints?.grain === "month" && !monthBuckets(t))
        issue(
          "month_required",
          field,
          `${metric.id} requires monthly buckets`,
          "Choose a month or monthly grain.",
        );
      if (
        (constraints?.year_scoped || metric.time_contract.window === "ytd") &&
        t.kind === "range" &&
        t.grain === "total" &&
        t.from.slice(0, 4) !== t.to.slice(0, 4)
      )
        issue(
          "year_required",
          field,
          "The selected total spans natural years.",
          "Use annual buckets or one natural year.",
        );
      if (
        constraints?.comparison === "explicit_only" &&
        "compare" in t &&
        typeof t.compare === "string"
      )
        issue(
          "explicit_comparison_required",
          field,
          "Explicit comparison required.",
          "Use a custom baseline.",
        );
      for (const dep of dependencies(metric)) checkMetric(catalog.metrics.get(dep)!);
    }
    checkMetric(m);
  }
  for (const h of q.having ?? [])
    if (!columns.has(h.column))
      issue("unknown_column", "having", `Unknown column: ${h.column}`, "Use a query column key.");
  if (
    q.sort &&
    (q.sort.by === "dimension"
      ? !dims.includes(q.sort.dimension ?? "")
      : !columns.has(q.sort.by) || q.sort.dimension !== undefined)
  )
    issue(
      "invalid_sort",
      "sort",
      "Unknown sort target",
      "Select a grouped dimension or a query column.",
    );
  return problems;
}
