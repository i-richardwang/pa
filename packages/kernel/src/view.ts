import { z } from "zod";
import type { Catalog } from "./catalog.ts";
import {
  DomainSchema,
  instantiateCall,
  OrderSpecSchema,
  parseUnit,
  RegressionAssertionSchema,
  UnitInvariantSchema,
  USER_IDENT_RE,
  type AnalysisUnit,
  type Expr,
  type GraphNode,
  type ParamDef,
  type SelectItem,
  type UnitResolver,
} from "./ir.ts";
import { derivedSummary, unfold } from "./lifecycle.ts";
import { reachableNodes, resolveParams } from "./linker.ts";
import { caliberMetrics } from "./narrator.ts";
import { extractPolicy, policyMeet, type GovernancePolicy } from "./policy.ts";
import { ClockSpecSchema } from "./temporal.ts";
import { typeCheck, type CheckInput } from "./type_checker.ts";
import {
  diagnostic,
  KernelError,
  own,
  type CaliberMetricItem,
  type DiagnosticCode,
  type KernelDiagnostic,
} from "./types.ts";
import { filterExpression, ViewFilterSchema, type ViewFilter } from "./view_filter.ts";

export { ViewFilterSchema, type ViewFilter };
const ident = z.string().regex(USER_IDENT_RE);
export const ViewMetricRefSchema = z.strictObject({
  unit_id: ident,
  version: z.string().min(1).optional(),
  as: ident.optional(),
  params: z.record(ident, z.unknown()).optional(),
});
export type ViewMetricRef = z.infer<typeof ViewMetricRefSchema>;
export const ViewPresentationSchema = z.strictObject({
  default_view: z.enum(["auto", "chart", "table", "kpi"]).optional(),
  sort_by: ident.optional(),
  sort_dir: z.enum(["asc", "desc"]).optional(),
});
export type ViewPresentation = z.infer<typeof ViewPresentationSchema>;
export const ViewSpecSchema = z.strictObject({
  id: ident,
  title: z.string().trim().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  space: z.enum(["personal", "shared", "official"]),
  metrics: z.array(ViewMetricRefSchema).min(1),
  group_by: z
    .array(ident)
    .refine((v) => new Set(v).size === v.length, "分组维度不能重复")
    .optional(),
  filters: z.array(ViewFilterSchema).optional(),
  clock: ClockSpecSchema.optional(),
  sort: z.array(OrderSpecSchema).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  presentation: ViewPresentationSchema.optional(),
  assertions: z.array(RegressionAssertionSchema).optional(),
  invariants: z.array(UnitInvariantSchema).optional(),
});
export type ViewSpec = z.infer<typeof ViewSpecSchema>;

interface ComposeInput extends Partial<Pick<CheckInput, "viewer" | "policy" | "manifest">> {
  view: ViewSpec;
  registry: UnitResolver;
  catalog: Catalog;
}
export interface ComposedView {
  unit: AnalysisUnit;
  params: Record<string, unknown>;
  trust_badge: AnalysisUnit["status"];
  view_spec: ViewSpec;
  metric_contexts: Record<string, string>;
  active_filters: ViewFilter[];
  metric_formulas?: CaliberMetricItem[];
  diff_from_certified?: string;
}

function reject(code: DiagnosticCode, message: string, hint: string): never {
  throw new KernelError([diagnostic(code, "", message, hint)]);
}

function metricParams(unit: AnalysisUnit, ref: ViewMetricRef, groupBy?: string[]) {
  const dims = unit.params.filter((p) => p.type === "dimensions");
  const params = { ...ref.params };
  if (
    dims.length > 1 ||
    dims.some((d) => Object.hasOwn(params, d.name)) ||
    Object.hasOwn(params, "group_by")
  )
    reject(
      "PARAM_INVALID",
      `《${unit.title}》的分组参数不明确`,
      "指标只声明一个 dimensions 参数，分组统一在视图 group_by 中指定",
    );
  if (groupBy && dims[0]) params[dims[0].name] = groupBy;
  const diags: KernelDiagnostic[] = [];
  const { values } = resolveParams(unit.params, params, diags);
  if (diags.length) throw new KernelError(diags);
  return { params, values, dimension: dims[0] };
}

function and(expressions: Expr[]): Expr {
  return expressions.reduce((left, right) => ({ kind: "binary", op: "and", left, right }));
}

function injectFilters(
  unit: AnalysisUnit,
  catalog: Catalog,
  policy: GovernancePolicy,
  filters: ViewFilter[],
  groups: string[],
): AnalysisUnit {
  if (!filters.length) return unit;
  const graph = unit.nodes.map((node) => ({ node }));
  const reachable = reachableNodes(graph, unit.output);
  // Shared reads can feed both numerator and denominator. Filter those dimensions after aggregation.
  const totals = new Set<string>();
  for (const n of unit.nodes) {
    if (
      reachable.has(n.id) &&
      (n.op === "aggregate" || n.op === "survey_summarize") &&
      !n.group_by.length &&
      !n.group_by_param
    )
      for (const id of reachableNodes(graph, n.id)) totals.add(id);
  }
  const supported = new Set<string>();
  const late = new Set<ViewFilter>();
  const ids = new Set(unit.nodes.map((n) => n.id));
  const fresh = (base: string) => {
    let id = base;
    while (ids.has(id)) id += "_";
    ids.add(id);
    return id;
  };
  const nodes: GraphNode[] = [];
  for (const n of unit.nodes) {
    if ((n.op !== "scan" && n.op !== "survey_summarize") || !reachable.has(n.id)) {
      nodes.push(n);
      continue;
    }
    const src = own(catalog.sources, n.source);
    const add: Expr[] = [];
    for (const f of filters) {
      if (!src || src.role === "entity_survival" || !own(src.columns, f.column)) continue;
      supported.add(f.column);
      if (totals.has(n.id) && groups.includes(f.column)) {
        if (n.op === "survey_summarize") {
          const sp = own(policy.sources, src.id);
          if (f.op === "neq" || !sp || !sp.strict_slice_keys.includes(f.column))
            reject(
              "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
              `强匿名问卷不支持按「${f.column}」进行该筛选`,
              "请使用安全切片维度的等值或枚举筛选",
            );
        }
        late.add(f);
      } else add.push(filterExpression(f));
    }
    if (!add.length) nodes.push(n);
    else if (n.op === "survey_summarize")
      nodes.push({ ...n, where: and(n.where ? [n.where, ...add] : add) });
    else {
      const input = fresh(`${n.id}__source`);
      nodes.push({ ...n, id: input }, { id: n.id, op: "filter", input, predicate: and(add) });
    }
  }
  for (const f of filters)
    if (!supported.has(f.column))
      reject(
        "REFERENCE_UNKNOWN",
        `指标《${unit.title}》不支持按「${f.column}」筛选`,
        "请选用该指标数据源包含的字段",
      );
  const output = late.size ? fresh("view_slice") : unit.output;
  if (late.size)
    nodes.push({
      id: output,
      op: "filter",
      input: unit.output,
      predicate: and([...late].map(filterExpression)),
    });
  return { ...unit, nodes, output };
}

// A schema probe only supplies projection metadata. Execution always checks the resulting unit
// under the actual viewer, live policy, publication and clock.
function projectionContext(input: ComposeInput, view: ViewSpec) {
  const { catalog, registry, policy, viewer, manifest } = input;
  const sources = Object.values(catalog.sources);
  return {
    catalog,
    registry,
    policy,
    require_aggregated: true,
    viewer: viewer ?? {
      viewer_id: "view_schema",
      authorized_orgs: [],
      capabilities: {
        pii_drilldown: false,
        sensitivities: sources.flatMap((s) => [
          ...(s.sensitivity ?? []),
          ...Object.values(s.columns).flatMap((c) => c.sensitivity ?? []),
        ]),
      },
    },
    manifest: manifest ?? {
      vintage: "schema",
      published_at: "",
      watermarks: Object.fromEntries(sources.map((s) => [s.id, "9999-12-31"])),
    },
    clock: manifest
      ? (view.clock ?? { kind: "latest" as const })
      : view.clock && view.clock.kind !== "latest"
        ? view.clock
        : { kind: "point" as const, at: "2000-01-01" },
  };
}

export function composeView(input: ComposeInput): ComposedView {
  const parsed = ViewSpecSchema.safeParse(input.view);
  if (!parsed.success)
    reject(
      "PARAM_INVALID",
      `视图字段「${parsed.error.issues[0]?.path.join(".")}」不合法`,
      "请检查指标引用、分组和筛选条件",
    );
  const view = parsed.data;
  const { catalog, registry } = input;
  const filters = view.filters ?? [];
  const refs = view.metrics.map((ref) => {
    const unit = registry.resolve(ref.unit_id, ref.version);
    if (!unit) reject("REFERENCE_UNKNOWN", `找不到指标「${ref.unit_id}」`, "请核对指标标识和版本");
    return { ref, unit };
  });
  const meta = {
    view_spec: view,
    active_filters: filters,
    metric_contexts: {} as Record<string, string>,
  };
  const first = refs[0]!;
  const sorted = !!view.sort?.length || view.limit !== undefined;
  if (refs.length === 1 && !filters.length && !first.ref.as && !sorted) {
    const { params, values, dimension } = metricParams(first.unit, first.ref, view.group_by);
    if (!dimension && view.group_by !== undefined) {
      const check = typeCheck({
        ...projectionContext(input, view),
        unit: first.unit,
        params: values,
      });
      if (!check.ok) throw new KernelError(check.diagnostics);
      const fixed = check.checked.output_columns
        .filter((c) => c.role === "dimension")
        .map((c) => c.key);
      const requested = new Set(view.group_by);
      if (requested.size !== fixed.length || fixed.some((key) => !requested.has(key)))
        reject(
          "PARAM_INVALID",
          `《${first.unit.title}》固定分组维度为 ${JSON.stringify(fixed)}`,
          "请移除 group_by 或使用指标的固定分组维度",
        );
    }
    return { ...meta, unit: first.unit, params, trust_badge: first.unit.status };
  }
  const status = refs.some((r) => r.unit.status === "draft")
    ? "draft"
    : refs.some((r) => r.unit.status === "derived")
      ? "derived"
      : "certified";
  const context = projectionContext(input, view);
  const inlinePolicy = extractPolicy(catalog);
  const effectivePolicy = input.policy ? policyMeet(inlinePolicy, input.policy) : inlinePolicy;
  const nodes: GraphNode[] = [];
  const defs: ParamDef[] = [];
  const params: Record<string, unknown> = {};
  const measures: string[] = [];
  const metric_formulas: CaliberMetricItem[] = [];
  let groups = view.group_by;
  let output = "";
  for (const [i, { unit, ref }] of refs.entries()) {
    const { values, dimension } = metricParams(unit, ref, groups);
    const check = typeCheck({ ...context, unit, params: values });
    if (!check.ok) throw new KernelError(check.diagnostics);
    const checked = check.checked;
    const type = checked.output.type;
    const dimensions = checked.output_columns
      .filter((c) => c.role === "dimension")
      .map((c) => c.key);
    groups ??= dimension ? (own(values, dimension.name) as string[]) : dimensions;
    const keys = groups;
    const extraDimensions = dimensions.some((k) => !keys.includes(k));
    if (
      keys.some((k) => own(type.columns, k)?.role !== "dimension") ||
      (extraDimensions && !type.unique_keys.some((key) => key.every((k) => keys.includes(k))))
    )
      reject(
        "PARAM_INVALID",
        `《${unit.title}》的输出分组与视图不一致`,
        "请为全部指标选择相同的分组维度",
      );
    const projected = checked.output_columns.filter(
      (c) => c.role === "measure" && (!unit.primary_measure || unit.primary_measure === c.key),
    );
    if (!projected.length && !(sorted && refs.length === 1 && keys.length))
      reject("GRAPH_INVALID", `《${unit.title}》没有可展示的度量列`, "请保留至少一个汇总指标");
    if (ref.as && projected.length !== 1)
      reject(
        "PARAM_INVALID",
        `《${unit.title}》没有唯一可重命名的主指标`,
        "请指定 primary_measure 或移除 as",
      );
    const id = `m_${i}`;
    const columns: SelectItem[] = keys.map((column) => ({ column }));
    for (const m of projected) {
      const key = ref.as ?? m.key;
      if (keys.includes(key) || measures.includes(key))
        reject("COLUMN_CONFLICT", `输出指标列「${key}」重名`, "请用 as 为每个指标设置不同的列名");
      measures.push(key);
      if (type.org_context) meta.metric_contexts[key] = type.org_context;
      columns.push({
        column: m.key,
        ...(ref.as && { as: ref.as }),
        ...(m.title !== own(type.columns, m.key)?.title && { title: m.title }),
      });
    }
    if (filters.length || refs.length === 1) {
      for (const m of caliberMetrics(checked))
        if (!unit.primary_measure || unit.primary_measure === m.key)
          metric_formulas.push({ ...m, key: ref.as ?? m.key });
    }
    const args = Object.fromEntries(
      unit.params.map((p) => {
        if (p.type === "dimensions")
          return [p.name, { kind: "dimensions", columns: keys } as const];
        const name = `${id}_${p.name}`;
        params[name] = own(values, p.name);
        defs.push({ ...p, name });
        return [p.name, { kind: "param", name } as const];
      }),
    );
    if (!filters.length) {
      const callId = `${id}_call`;
      nodes.push(
        { id: callId, op: "call", unit_id: unit.id, version: unit.version, args },
        { id, op: "select", input: callId, columns },
      );
    } else {
      const branch = injectFilters(
        unfold(unit, registry),
        catalog,
        effectivePolicy,
        filters,
        groups,
      );
      const expanded = instantiateCall(
        { id, op: "call", unit_id: unit.id, args },
        branch,
        `${id}__${branch.output}`,
      );
      if (expanded.diagnostics.length) throw new KernelError(expanded.diagnostics);
      nodes.push(...expanded.nodes, {
        id,
        op: "select",
        input: `${id}__${branch.output}`,
        columns,
      });
    }
    if (!i) output = id;
    else {
      const joined = `aligned_${i}`;
      nodes.push({
        id: joined,
        op: "join",
        left: output,
        right: id,
        join_type: "full",
        on: groups.map((left) => ({ left, right: left })),
        org_attribution: { mode: "left" },
      });
      output = joined;
    }
  }
  const columns = [...(groups ?? []), ...measures];
  nodes.push({
    id: "result",
    op: "select",
    input: output,
    columns: columns.map((column) => ({ column })),
  });
  if (sorted) {
    for (const { column } of view.sort ?? [])
      if (!columns.includes(column))
        reject(
          "REFERENCE_UNKNOWN",
          `排序列「${column}」不在视图输出中`,
          "请使用输出的分组列或指标列名（含别名）",
        );
    nodes.push({
      id: "sorted",
      op: "sort_limit",
      input: "result",
      order_by: view.sort?.length
        ? view.sort
        : [{ column: measures[0] ?? columns[0]!, direction: measures.length ? "desc" : "asc" }],
      ...(view.limit !== undefined && { limit: view.limit }),
    });
  }
  const unit = parseUnit({
    id: view.id,
    title: view.title,
    ...(view.domain && { domain: view.domain }),
    ...(view.description !== undefined && { description: view.description }),
    version: "1",
    status,
    space: status === "certified" ? "certified" : view.space === "shared" ? "project" : "personal",
    nodes,
    params: defs,
    output: sorted ? "sorted" : "result",
    ...(view.assertions && { assertions: view.assertions }),
    ...(view.invariants && { invariants: view.invariants }),
  });
  const check = typeCheck({ ...context, unit, params });
  if (!check.ok) throw new KernelError(check.diagnostics);
  const diff =
    status === "derived"
      ? refs.flatMap(({ unit }) => derivedSummary(unit, registry) ?? []).join("；")
      : undefined;
  return {
    ...meta,
    unit,
    params,
    trust_badge: status,
    ...(metric_formulas.length && { metric_formulas }),
    ...(diff && { diff_from_certified: diff }),
  };
}
