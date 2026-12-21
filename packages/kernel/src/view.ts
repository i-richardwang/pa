import { ViewSpecSchema, type ViewMetricRef, type ViewSpec } from "./view_spec.ts";
import type { Catalog } from "./catalog.ts";
import {
  instantiateCall,
  nodeInputs,
  renameNodeRefs,
  parseUnit,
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
import { typeCheck, type CheckInput } from "./type_checker.ts";
import {
  diagnostic,
  KernelError,
  own,
  type CaliberMetricItem,
  type DiagnosticCode,
  type KernelDiagnostic,
} from "./types.ts";
import { filterExpression, type ViewFilter } from "./view_filter.ts";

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
  dimensions: string[],
): AnalysisUnit {
  if (!filters.length) return unit;
  const byId = new Map(unit.nodes.map((n) => [n.id, n]));
  const ids = new Set(byId.keys());
  function fresh(base: string) {
    let id = base;
    while (ids.has(id)) id += "_";
    ids.add(id);
    return id;
  }
  const cohort = new Map<string, boolean>();
  function aggregated(id: string): boolean {
    const node = byId.get(id)!;
    if (!cohort.has(id))
      cohort.set(
        id,
        node.op === "aggregate" ||
          node.op === "survey_summarize" ||
          (node.op === "scan" && own(catalog.sources, node.source)?.role === "org_aggregate") ||
          nodeInputs(node).some(aggregated),
      );
    return cohort.get(id)!;
  }
  // An entity lookup observes outcomes. Only the attributed branch defines membership.
  function anchor(n: GraphNode) {
    if (n.op === "join" && ["left", "semi", "anti"].includes(n.join_type) && !aggregated(n.id))
      return n.org_attribution?.mode === "right" ? "right" : "left";
  }
  const anchors = new Set<string>();
  const lookups = new Set<string>();
  const graph = unit.nodes.map((node) => ({ node }));
  function visit(id: string) {
    if (anchors.has(id)) return;
    anchors.add(id);
    const n = byId.get(id)!;
    const side = anchor(n);
    if (n.op === "join" && side) {
      for (const key of reachableNodes(graph, side === "left" ? n.right : n.left)) lookups.add(key);
      visit(n[side]);
    } else for (const input of nodeInputs(n)) visit(input);
  }
  visit(unit.output);
  const reads = unit.nodes.filter(
    (n) => anchors.has(n.id) && (n.op === "scan" || n.op === "survey_summarize"),
  );
  const totals = unit.nodes.some(
    (n) =>
      anchors.has(n.id) &&
      (n.op === "aggregate" || n.op === "survey_summarize") &&
      !n.group_by.length &&
      !n.group_by_param,
  );
  const late: Expr[] = [];
  const early = new Map<string, Expr[]>();
  for (const f of filters) {
    const targets = reads.filter((n) => {
      if (n.op !== "scan" && n.op !== "survey_summarize") return false;
      const src = own(catalog.sources, n.source);
      if (
        n.op === "survey_summarize" &&
        (dimensions.includes(f.column) || (src && own(src.columns, f.column))) &&
        ((f.op !== "eq" && f.op !== "in") ||
          !own(policy.sources, n.source)?.strict_slice_keys.includes(f.column))
      )
        reject(
          "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
          `强匿名问卷不支持按「${f.column}」进行该筛选`,
          "请使用安全切片维度的等值或枚举筛选",
        );
      return src && src.role !== "entity_survival" && own(src.columns, f.column);
    });
    const predicate = filterExpression(f);
    if (dimensions.includes(f.column) && aggregated(unit.output) && (totals || !targets.length)) {
      late.push(predicate);
    } else if (!targets.length) {
      reject(
        "REFERENCE_UNKNOWN",
        `指标《${unit.title}》不支持按「${f.column}」筛选`,
        "请选用主队列字段或汇总输出维度",
      );
    } else for (const n of targets) early.set(n.id, [...(early.get(n.id) ?? []), predicate]);
  }
  // A self-join can share a scan or an entire prefix. Preserve the original lookup path.
  const mapped = new Map<string, string>();
  for (const n of unit.nodes)
    if (anchors.has(n.id) && lookups.has(n.id)) mapped.set(n.id, fresh(`${n.id}__anchor`));
  const nodes: GraphNode[] = [];
  const remap = (id: string) => mapped.get(id) ?? id;
  for (const n of unit.nodes) {
    if (lookups.has(n.id)) nodes.push(n);
    if (!anchors.has(n.id)) continue;
    const shared = lookups.has(n.id);
    const id = mapped.get(n.id) ?? n.id;
    const where = early.get(n.id);
    const side = anchor(n);
    if (n.op === "scan" && where) {
      const input = shared ? n.id : fresh(`${n.id}__source`);
      if (!shared) nodes.push({ ...n, id: input });
      nodes.push({ id, op: "filter", input, predicate: and(where) });
    } else if (n.op === "survey_summarize" && where) {
      nodes.push({ ...n, id, where: and(n.where ? [n.where, ...where] : where) });
    } else if (n.op === "join" && side) {
      nodes.push({ ...n, id, [side]: remap(n[side]) });
    } else {
      nodes.push({ ...renameNodeRefs(n, remap, false), id });
    }
  }
  const baseOutput = remap(unit.output);
  const output = late.length ? fresh("view_slice") : baseOutput;
  if (late.length)
    nodes.push({ id: output, op: "filter", input: baseOutput, predicate: and(late) });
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
        dimensions,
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
