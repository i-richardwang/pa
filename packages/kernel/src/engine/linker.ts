import { pointToStartDate } from "../protocol/clock.ts";
import { isValidIsoDate, ISO_DATE_RE, ISO_MONTH_RE } from "../protocol/schema_primitives.ts";
import type { ParamDef } from "../protocol/schema_primitives.ts";
import {
  exprColumns,
  instantiateCall,
  nodeInputs,
  primaryInput,
  renameNodeRefs,
  rootSource,
  topoSort,
  type AnalysisUnit,
  type CallNode,
  type GraphNode,
  type UnitResolver,
} from "./ir.ts";
import { additionalGroups, unitAcceptsGrouping, groupingOf, MAX_CALL_DEPTH } from "./grouping.ts";
import { classifyTimeExpr, paramValueToDate, watermarkDate, type TimeBinding } from "./temporal.ts";
import { diagnostic, KernelError, own, type KernelDiagnostic } from "../protocol/types.ts";

/** The unit a `call` resolved to, with what the call passes it. */
export interface CalledUnit {
  unit_id: string;
  version: string;
  title: string;
  description?: string;
  status: AnalysisUnit["status"];
  /** The declared one, or the only measure it answers with. */
  primary_measure?: string;
  args: CallNode["args"];
  group_by?: CallNode["group_by"];
  /** Keys already supplied by this call or an enclosing call forwarding its dimensions. */
  fixed?: ReadonlySet<string>;
  params: AnalysisUnit["params"];
}

/** Where an inlined node was written: its step in the called unit, and the calls leading there. */
export interface CallOrigin {
  callee: CalledUnit;
  call_path: string[];
  authored_step: string;
  authored_unit: AnalysisUnit;
  forwards_group_by?: true;
}

/** A node of the call-inlined graph; a `call` node remains as an alias of its callee output. */
export interface LinkedNode {
  node: GraphNode;
  origin?: CallOrigin;
  alias_of?: string;
  callee?: CalledUnit;
}

/** Picks `${base}__` when free, or bumps `${base}_2__`, ... so call expansion never collides. */
function pickCallPrefix(
  base: string,
  nodes: readonly GraphNode[],
  used: ReadonlySet<string>,
): string {
  for (let i = 1; ; i++) {
    const prefix = i === 1 ? `${base}__` : `${base}_${i}__`;
    if (nodes.every((n) => !used.has(`${prefix}${n.id}`))) return prefix;
  }
}

/** Inlines every `call` in dependency order, or with `opened` only those of these linked ids. */
export function linkCalls(
  unit: AnalysisUnit,
  registry: UnitResolver,
  diags: KernelDiagnostic[],
  options: {
    editable?: boolean;
    opened?: ReadonlySet<string>;
    fixedOf?: ReturnType<typeof groupingOf>;
  } = {},
): LinkedNode[] | undefined {
  const { editable, opened, fixedOf = groupingOf(registry) } = options;
  const used = new Set(unit.nodes.map((n) => n.id));
  return link(unit, [unit.id], new Map());

  function link(
    unit: AnalysisUnit,
    stack: string[],
    origins: Map<string, CallOrigin>,
  ): LinkedNode[] | undefined {
    const { order, diagnostics } = topoSort(unit);
    diags.push(...diagnostics);
    if (diagnostics.length) return undefined;
    const out: LinkedNode[] = [];
    for (const node of order) {
      const origin = origins.get(node.id);
      const linked = { node, ...(origin && { origin }) };
      if (node.op !== "call" || (opened && !opened.has(node.id))) {
        out.push(linked);
        continue;
      }
      const callee = registry.resolve(node.unit_id, node.version);
      const fail = (code: "REFERENCE_UNKNOWN" | "GRAPH_INVALID", message: string, hint: string) =>
        diags.push(diagnostic(code, node.id, message, hint));
      if (!callee) {
        const version = node.version ? ` v${node.version}` : "";
        fail(
          "REFERENCE_UNKNOWN",
          `被调用单元「${node.unit_id}${version}」不存在`,
          "请先在注册表中登记该单元",
        );
        return undefined;
      }
      if (stack.includes(callee.id) || stack.length >= MAX_CALL_DEPTH) {
        fail(
          "GRAPH_INVALID",
          `调用链「${[...stack, callee.id].join(" → ")}」成环或过深`,
          "移除循环调用",
        );
        return undefined;
      }
      const fixed = fixedOf(callee);
      const accepts = unitAcceptsGrouping(callee);
      const forwards = node.group_by === "group_by";
      const groups =
        node.group_by === "group_by" ? node.group_by : additionalGroups(node.group_by ?? [], fixed);
      if (!accepts && (origin?.forwards_group_by || forwards || groups.length)) {
        fail(
          "GRAPH_INVALID",
          `「${callee.title}」不支持动态分组`,
          "省略 group_by 或仅指定指标的固定维度",
        );
        return undefined;
      }
      // Editable recipes have no syntax for changing the scope of a forwarded argument.
      if (editable && forwards && fixed.size) {
        out.push(linked);
        continue;
      }
      const bound = { ...node, group_by: groups };
      const prefix = pickCallPrefix(node.id, callee.nodes, used);
      for (const n of callee.nodes) used.add(`${prefix}${n.id}`);
      const outputId = `${prefix}${callee.output}`;
      const inst = instantiateCall(bound, callee, outputId, prefix);
      diags.push(...inst.diagnostics);
      if (inst.diagnostics.length) return undefined;
      const { id: unit_id, version, title, description, status, params } = callee;
      const summary = description?.trim();
      const called: CalledUnit = {
        unit_id,
        version,
        title,
        ...(summary && summary !== title && { description: summary }),
        status,
        args: bound.args,
        ...(accepts && { group_by: groups }),
        params,
      };
      if (forwards && (fixed.size || origin?.callee.fixed))
        called.fixed = new Set([...(origin?.callee.fixed ?? []), ...fixed]);
      const call_path = [...(origin?.call_path ?? []), origin?.authored_step ?? node.id];
      const inner = link(
        { ...callee, nodes: inst.nodes, output: outputId, params: unit.params },
        [...stack, callee.id],
        // `instantiateCall` keeps the callee's node order.
        new Map(
          callee.nodes.map((n, i) => [
            inst.nodes[i]!.id,
            {
              callee: called,
              call_path,
              authored_step: n.id,
              authored_unit: callee,
              ...(n.op === "call" &&
                n.group_by === "group_by" && { forwards_group_by: true as const }),
            },
          ]),
        ),
      );
      if (!inner) return undefined;
      called.primary_measure = primaryMeasureOf(callee, inner, outputId);
      out.push(...inner, { ...linked, alias_of: outputId, callee: called });
    }
    return out;
  }
}

export interface ExpandedNode {
  node: GraphNode;
  origin?: CallOrigin;
}

/**
 * An editable expansion keeps any call whose binding cannot be expressed in flat steps.
 * Each expanded output takes its call node's id.
 */
export function expandCalls(
  unit: AnalysisUnit,
  registry: UnitResolver,
  opened?: ReadonlySet<string>,
): ExpandedNode[] {
  const diags: KernelDiagnostic[] = [];
  const linked = linkCalls(unit, registry, diags, { editable: true, opened });
  if (!linked) throw new KernelError(diags);
  const callOf = new Map(linked.flatMap((f) => (f.alias_of ? [[f.alias_of, f.node.id]] : [])));
  const final = (id: string): string => {
    let cursor = id;
    while (callOf.has(cursor)) cursor = callOf.get(cursor)!;
    return cursor;
  };
  return linked
    .filter((f) => !f.alias_of)
    .map(({ node, origin }) => ({
      node: renameNodeRefs(node, final),
      ...(origin && { origin }),
    }));
}

/** Columns of each node that hold an aggregated value, by node id. */
function measureColumnsOf(linked: readonly LinkedNode[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const { node, alias_of } of linked) {
    const of = (id: string) => out.get(id) ?? new Set<string>();
    const measured = new Set<string>();
    const pass = (id: string) => {
      for (const name of of(id)) measured.add(name);
    };
    if (alias_of) pass(alias_of);
    switch (node.op) {
      case "aggregate":
      case "survey_summarize":
        for (const name of Object.keys(node.measures)) measured.add(name);
        break;
      case "derive":
        pass(node.input);
        for (const [name, { expr }] of Object.entries(node.columns))
          if (exprColumns(expr).some((c) => of(node.input).has(c))) measured.add(name);
        break;
      case "window":
        pass(node.input);
        for (const [name, { column }] of Object.entries(node.functions))
          if (column && of(node.input).has(column)) measured.add(name);
        break;
      case "select":
        for (const { column, as } of node.columns)
          if (of(node.input).has(column)) measured.add(as ?? column);
        break;
      case "join":
        pass(node.left);
        if (node.join_type === "semi" || node.join_type === "anti") break;
        for (const name of of(node.right)) {
          const key =
            !node.right_prefix && node.on.some((p) => p.left === name && p.right === name);
          if (!key) measured.add(`${node.right_prefix ?? ""}${name}`);
        }
        break;
      default:
        for (const input of nodeInputs(node)) pass(input);
    }
    out.set(node.id, measured);
  }
  return out;
}

/** The measure a unit answers with: the one it declares, or the only one its output holds. */
export function primaryMeasureOf(
  unit: Pick<AnalysisUnit, "primary_measure">,
  linked: readonly LinkedNode[],
  output: string,
): string | undefined {
  if (unit.primary_measure) return unit.primary_measure;
  const measures = [...(measureColumnsOf(linked).get(output) ?? [])];
  return measures.length === 1 ? measures[0] : undefined;
}

/** The catalog source whose watermark anchors the observation clock: the output's root read. */
export function anchorSource(linked: LinkedNode[], output: string): string | undefined {
  const byId = new Map(linked.map((f) => [f.node.id, f]));
  let cursor: string | undefined = output;
  for (let hops = 0; cursor && hops < 10_000; hops++) {
    const f = byId.get(cursor);
    if (!f) return undefined;
    const source = rootSource(f.node);
    if (source) return source;
    cursor = f.alias_of ?? primaryInput(f.node);
  }
  return undefined;
}

/** `latest_on_or_before` and `all_history` reads never require the clock period itself. */
function clockExact(time: TimeBinding): boolean {
  if (time.mode === "at") return classifyTimeExpr(time.point) === "clock_rel";
  return time.mode === "during" && classifyTimeExpr(time.to) === "clock_rel";
}

/** Every node id reachable upstream from `output` (including through aliases). */
export function reachableNodes(linked: LinkedNode[], output: string): Set<string> {
  const byId = new Map(linked.map((f) => [f.node.id, f]));
  const seen = new Set<string>();
  const visit = (id: string) => {
    const f = byId.get(id);
    if (!f || seen.has(id)) return;
    seen.add(id);
    for (const input of f.alias_of ? [f.alias_of] : nodeInputs(f.node)) visit(input);
  };
  visit(output);
  return seen;
}

/** Every source reachable upstream of `output`, deduplicated and lexically ordered. */
export function reachableSources(linked: LinkedNode[], output: string): string[] {
  const reachable = reachableNodes(linked, output);
  const sources = new Set<string>();
  for (const { node: n } of linked) {
    if (!reachable.has(n.id)) continue;
    if (n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival")
      sources.add(n.source);
  }
  return [...sources].toSorted();
}

/** Sources upstream of `output` read exactly at a clock projection, deduplicated and ordered. */
export function clockAnchorSources(linked: LinkedNode[], output: string): string[] {
  const reachable = reachableNodes(linked, output);
  const sources = new Set<string>();
  for (const { node: n } of linked) {
    if (!reachable.has(n.id)) continue;
    if (
      (n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival") &&
      clockExact(n.time)
    )
      sources.add(n.source);
  }
  return [...sources].toSorted();
}

/**
 * Deterministic tie-breaker for watermarks resolving to the same date (e.g. "2026-11" vs
 * "2026-11-30"): prefers the finer-grained spelling (later period start), then lexical order.
 */
function compareTiedWatermarks(a: string, b: string): number {
  const startDiff = pointToStartDate(b).localeCompare(pointToStartDate(a));
  if (startDiff !== 0) return startDiff;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Order-independent watermark selection:
 * - When any source is read at an exact clock projection, picks the earliest date among those
 *   sources (the last period every one of them has published), failing if any lacks a watermark.
 * - When no source requires an exact clock projection (e.g. `latest_on_or_before(clock)` or
 *   `all_history`), picks the latest date across all reachable sources with a watermark so no
 *   source is truncated by an older peer.
 * Same-date ties of differing granularity resolve deterministically without consulting column order.
 */
export function latestWatermarkFromSets(
  exactSources: readonly string[],
  allSources: readonly string[],
  watermarks: Record<string, string>,
): string | undefined {
  const anchors = [...new Set(exactSources)].toSorted();
  if (anchors.length) {
    const missing = anchors.filter((s) => !own(watermarks, s));
    if (missing.length)
      throw new KernelError([
        diagnostic(
          "CLOCK_INVALID",
          "",
          `数据源「${missing.join("、")}」缺少水位线，无法解析最新观察时点`,
          "请先发布这些数据源的水位线，或改用固定观察时点",
        ),
      ]);
    const marks = [...new Set(anchors.map((s) => own(watermarks, s)!))];
    const earliest = marks.map(watermarkDate).toSorted()[0]!;
    return marks.filter((m) => watermarkDate(m) === earliest).toSorted(compareTiedWatermarks)[0];
  }
  const marks = [
    ...new Set(
      [...new Set(allSources)].flatMap((s) => {
        const mark = own(watermarks, s);
        return mark ? [mark] : [];
      }),
    ),
  ];
  if (!marks.length) return undefined;
  const latest = marks.map(watermarkDate).toSorted().at(-1)!;
  return marks.filter((m) => watermarkDate(m) === latest).toSorted(compareTiedWatermarks)[0];
}

/**
 * Watermark `latest` resolves to for a linked graph, completely independent of metric order.
 */
export function latestWatermark(
  linked: LinkedNode[],
  output: string,
  watermarks: Record<string, string>,
): string | undefined {
  return latestWatermarkFromSets(
    clockAnchorSources(linked, output),
    reachableSources(linked, output),
    watermarks,
  );
}

export interface ResolvedParams {
  /** A parameter a definition leaves open is absent here, and stands for itself wherever it is read. */
  values: Record<string, unknown>;
  /** Time params as inclusive end / start dates for time evaluation. */
  ends: Record<string, string>;
  starts: Record<string, string>;
}

const TIME_PARAM_TYPES = new Set(["date", "month", "year"]);

export function isTimeParam(def: ParamDef): boolean {
  return TIME_PARAM_TYPES.has(def.type);
}

export function resolveParams(
  defs: ParamDef[],
  provided: Record<string, unknown> | undefined,
  diags: KernelDiagnostic[],
): ResolvedParams {
  const out: ResolvedParams = { values: {}, ends: {}, starts: {} };
  const invalid = (message: string, hint: string) =>
    diags.push(diagnostic("PARAM_INVALID", "", message, hint));
  const known = new Set(defs.map((d) => d.name));
  for (const name of Object.keys(provided ?? {}))
    if (!known.has(name))
      diags.push(
        diagnostic(
          "REFERENCE_UNKNOWN",
          "",
          `传入了未声明的参数「${name}」`,
          `已声明参数：${[...known].join("、")}`,
        ),
      );
  for (const def of defs) {
    const value = own(provided ?? {}, def.name) ?? def.default;
    if (value === undefined) {
      if (!provided) continue;
      invalid(`参数「${def.title}」缺少取值且无默认值`, `请传入「${def.name}」`);
    } else if (!paramValueValid(def, value))
      invalid(`参数「${def.title}」的取值与类型 ${def.type} 不符`, "请按参数类型传值");
    else {
      out.values[def.name] = value;
      if (!isTimeParam(def)) continue;
      const type = def.type as "date" | "month" | "year";
      out.ends[def.name] = paramValueToDate(type, value, "end");
      out.starts[def.name] = paramValueToDate(type, value, "start");
    }
  }
  return out;
}

function paramValueValid(def: ParamDef, value: unknown): boolean {
  const list = (t: string) =>
    Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === t);
  switch (def.type) {
    case "string":
    case "boolean":
      return typeof value === def.type;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "year":
      return Number.isInteger(value) && (value as number) >= 1900 && (value as number) <= 2200;
    case "month":
      return typeof value === "string" && ISO_MONTH_RE.test(value);
    case "date":
      return typeof value === "string" && ISO_DATE_RE.test(value) && isValidIsoDate(value);
    case "string_list":
      return list("string");
    case "number_list":
      return list("number");
  }
}
