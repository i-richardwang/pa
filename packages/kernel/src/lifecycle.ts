import type { Catalog, PublicationManifest } from "./catalog.ts";
import {
  instantiateCall,
  nodeInputs,
  parseUnit,
  primaryInput,
  renameNodeRefs,
  rootSource,
  topoSort,
  type AnalysisUnit,
  type DerivedColumn,
  type Expr,
  type GraphNode,
  type JoinKeyPair,
  type MeasureSpec,
  type OrgAttribution,
  type ParamDef,
  type ParamType,
  type RegressionAssertion,
  type UnitResolver,
} from "./ir.ts";
import {
  rawNames,
  renderBinding,
  renderDiffSummary,
  renderExpr,
  renderMeasure,
} from "./narrator.ts";
import {
  resolveClockPin,
  type ClockSpec,
  type SavedArtifactSpec,
  type TimeExpr,
} from "./temporal.ts";
import { typeCheck } from "./type_checker.ts";
import {
  diagnostic,
  KernelError,
  type KernelDiagnostic,
  type Scalar,
  type ViewerContext,
} from "./types.ts";

function lifecycleError(message: string, suggestion: string, node_id = ""): KernelError {
  return new KernelError([diagnostic("LIFECYCLE_INVALID", node_id, message, suggestion)]);
}

export type UnitSpace = AnalysisUnit["space"];

/** Versioned unit store. Certified discovery never surfaces personal or project units. */
export class UnitRegistry implements UnitResolver {
  private readonly units = new Map<string, AnalysisUnit[]>();

  register(input: AnalysisUnit): AnalysisUnit {
    const unit = parseUnit(input);
    if ((unit.status === "certified") !== (unit.space === "certified"))
      throw lifecycleError(
        `单元《${unit.title}》的状态「${unit.status}」与空间「${unit.space}」不匹配`,
        "认证单元只能位于 certified 空间，草稿与派生单元只能位于 personal / project 空间",
      );
    const versions = this.units.get(unit.id) ?? [];
    if (versions.some((v) => v.version === unit.version))
      throw lifecycleError(
        `单元「${unit.id}」的版本 ${unit.version} 已存在`,
        "已登记版本不可变，请递增版本号",
      );
    if (versions.length && versions[0]!.space !== unit.space)
      throw lifecycleError(
        `单元「${unit.id}」已登记在「${versions[0]!.space}」空间`,
        "请使用新的单元 ID",
      );
    this.units.set(unit.id, [...versions, unit]);
    return unit;
  }

  resolve(unitId: string, version?: string): AnalysisUnit | undefined {
    const versions = this.units.get(unitId);
    if (!versions) return undefined;
    return version ? versions.find((v) => v.version === version) : versions.at(-1);
  }

  versions(unitId: string): string[] {
    return (this.units.get(unitId) ?? []).map((v) => v.version);
  }

  listCertified(): AnalysisUnit[] {
    return [...this.units.values()].map((v) => v.at(-1)!).filter((u) => u.status === "certified");
  }

  listSpace(space: UnitSpace): AnalysisUnit[] {
    return [...this.units.values()].map((v) => v.at(-1)!).filter((u) => u.space === space);
  }
}

const MAX_DEPTH = 8;

/** Recursively expands `call` nodes; the callee output takes the call node's id. */
export function unfold(unit: AnalysisUnit, registry: UnitResolver): AnalysisUnit {
  // Namespaces follow the original call path so a renamed callee output never collides.
  const expand = (
    nodes: GraphNode[],
    namespaces: Map<string, string>,
    stack: string[],
  ): GraphNode[] => {
    const out: GraphNode[] = [];
    for (const node of nodes) {
      if (node.op !== "call") {
        out.push(node);
        continue;
      }
      const callee = registry.resolve(node.unit_id, node.version);
      if (!callee)
        throw new KernelError([
          diagnostic(
            "REFERENCE_UNKNOWN",
            node.id,
            `被调用单元「${node.unit_id}」不存在`,
            "请先登记该单元",
          ),
        ]);
      if (stack.includes(callee.id) || stack.length >= MAX_DEPTH)
        throw new KernelError([
          diagnostic("GRAPH_INVALID", node.id, "调用链成环或过深", "移除循环调用"),
        ]);
      const prefix = namespaces.get(node.id) ?? `${node.id}__`;
      const inst = instantiateCall(node, callee, node.id, prefix);
      if (inst.diagnostics.length) throw new KernelError(inst.diagnostics);
      const inner = new Map(
        callee.nodes
          .filter((n) => n.op === "call")
          .map((n) => [
            n.id === callee.output ? node.id : `${prefix}${n.id}`,
            `${prefix}${n.id}__`,
          ]),
      );
      out.push(...expand(inst.nodes, inner, [...stack, callee.id]));
    }
    return out;
  };
  return parseUnit({ ...unit, nodes: expand(unit.nodes, new Map(), [unit.id]) });
}

export interface LiftParamSpec {
  name: string;
  type: ParamType;
  title: string;
  /** Literal value to lift; every matching literal (optionally within `node_ids`) becomes the param. */
  value: Scalar;
  node_ids?: string[];
}

export interface ValidationContext {
  catalog: Catalog;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: PublicationManifest;
  sample_params?: Record<string, unknown>;
}

export interface CrystallizeOptions {
  id?: string;
  title?: string;
  version: string;
  lift_params: LiftParamSpec[];
  assertions?: RegressionAssertion[];
  validation: ValidationContext;
}

function liftLiterals(node: GraphNode, spec: LiftParamSpec): { node: GraphNode; count: number } {
  let count = 0;
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (typeof value !== "object" || value === null || key === "config") return value;
    const v = value as Record<string, unknown>;
    if (v.kind === "lit" && v.value === spec.value) {
      count++;
      return { kind: "param", name: spec.name } satisfies Expr;
    }
    const timeMatch =
      (v.kind === "literal_year" && spec.type === "year") ||
      (v.kind === "literal_month" && spec.type === "month") ||
      (v.kind === "literal_date" && spec.type === "date");
    if (timeMatch && v.value === spec.value) {
      count++;
      return { kind: "param_ref", param: spec.name } satisfies TimeExpr;
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
  };
  return { node: walk(node) as GraphNode, count };
}

export type LifecycleResult =
  | { ok: true; unit: AnalysisUnit }
  | { ok: false; diagnostics: KernelDiagnostic[] };

/** Lifts literals into typed params, seals the unit as certified, and proves it type-checks. */
export function crystallize(draft: AnalysisUnit, options: CrystallizeOptions): LifecycleResult {
  let nodes = draft.nodes;
  const params: ParamDef[] = [...draft.params];
  const diagnostics: KernelDiagnostic[] = [];
  for (const spec of options.lift_params) {
    if (params.some((p) => p.name === spec.name)) {
      diagnostics.push(
        diagnostic("LIFECYCLE_INVALID", "", `参数「${spec.name}」已存在`, "请换一个参数名"),
      );
      continue;
    }
    let total = 0;
    nodes = nodes.map((node) => {
      if (spec.node_ids && !spec.node_ids.includes(node.id)) return node;
      const lifted = liftLiterals(node, spec);
      total += lifted.count;
      return lifted.node;
    });
    if (!total)
      diagnostics.push(
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          `未在草稿中找到可提升为参数「${spec.name}」的字面量 ${String(spec.value)}`,
          "请核对 value 与 type 是否与草稿中的字面量一致",
        ),
      );
    params.push({ name: spec.name, type: spec.type, title: spec.title, default: spec.value });
  }
  if (diagnostics.length) return { ok: false, diagnostics };
  const unit: AnalysisUnit = {
    ...draft,
    id: options.id ?? draft.id,
    title: options.title ?? draft.title,
    version: options.version,
    status: "certified",
    space: "certified",
    params,
    nodes,
    ...(options.assertions ? { assertions: options.assertions } : {}),
  };
  const v = options.validation;
  const checked = typeCheck({
    unit,
    catalog: v.catalog,
    registry: v.registry,
    viewer: v.viewer,
    clock: v.clock,
    manifest: v.manifest,
    params: v.sample_params,
  });
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  return { ok: true, unit: checked.checked.unit };
}

export type GraphPatch =
  | { kind: "insert_filter"; after: string; id: string; predicate: Expr; label?: string }
  | {
      kind: "insert_semi_join";
      after: string;
      id: string;
      right_nodes: GraphNode[];
      right: string;
      on: JoinKeyPair[];
      anti?: boolean;
      label?: string;
    }
  | {
      kind: "insert_derive";
      after: string;
      id: string;
      columns: Record<string, DerivedColumn>;
      label?: string;
    }
  | { kind: "replace_param"; param: string; default: unknown }
  | { kind: "set_group_by"; node: string; group_by: string[] }
  | { kind: "set_org_attribution"; node: string; org_attribution: OrgAttribution }
  | { kind: "add_measure"; node: string; name: string; measure: MeasureSpec };

export interface ForkOptions {
  id: string;
  title: string;
  version?: string;
  space?: "personal" | "project";
  parent_version?: string;
}

function insertAfter(
  unit: AnalysisUnit,
  after: string,
  inserted: GraphNode,
  extra: GraphNode[] = [],
): AnalysisUnit {
  const ids = new Set(unit.nodes.map((n) => n.id));
  if (!ids.has(after)) throw lifecycleError(`补丁目标节点「${after}」不存在`, "请检查 after");
  for (const n of [inserted, ...extra])
    if (ids.has(n.id))
      throw lifecycleError(`补丁新节点「${n.id}」与已有节点重名`, "请换一个节点 ID");
  const nodes = unit.nodes.map((n) =>
    renameNodeRefs(n, (id) => (id === after ? inserted.id : id), false),
  );
  return {
    ...unit,
    nodes: [...nodes, ...extra, inserted],
    output: unit.output === after ? inserted.id : unit.output,
  };
}

function patchNode(unit: AnalysisUnit, id: string, fn: (n: GraphNode) => GraphNode): AnalysisUnit {
  if (!unit.nodes.some((n) => n.id === id))
    throw lifecycleError(`补丁目标节点「${id}」不存在`, "请检查 node");
  return { ...unit, nodes: unit.nodes.map((n) => (n.id === id ? fn(n) : n)) };
}

function patchSummary(p: GraphPatch): string {
  switch (p.kind) {
    case "insert_filter":
      return `在「${p.after}」后新增筛选：${renderExpr(p.predicate)}`;
    case "insert_semi_join":
      return `在「${p.after}」后${p.anti ? "剔除" : "仅保留"}在「${p.label ?? p.right}」中存在的记录`;
    case "insert_derive":
      return `在「${p.after}」后新增计算字段：${Object.keys(p.columns).join("、")}`;
    case "replace_param":
      return `参数「${p.param}」默认值改为 ${JSON.stringify(p.default)}`;
    case "set_group_by":
      return `「${p.node}」分组改为 ${p.group_by.join("、") || "整体"}`;
    case "set_org_attribution":
      return `「${p.node}」组织归属改为 ${p.org_attribution.mode}`;
    case "add_measure":
      return `「${p.node}」新增指标「${p.name}」`;
  }
}

function applyPatch(unit: AnalysisUnit, p: GraphPatch): AnalysisUnit {
  switch (p.kind) {
    case "insert_filter":
      return insertAfter(unit, p.after, {
        id: p.id,
        op: "filter",
        input: p.after,
        predicate: p.predicate,
        ...(p.label ? { label: p.label } : {}),
      });
    case "insert_semi_join":
      return insertAfter(
        unit,
        p.after,
        {
          id: p.id,
          op: "join",
          left: p.after,
          right: p.right,
          join_type: p.anti ? "anti" : "semi",
          on: p.on,
          ...(p.label ? { label: p.label } : {}),
        },
        p.right_nodes,
      );
    case "insert_derive":
      return insertAfter(unit, p.after, {
        id: p.id,
        op: "derive",
        input: p.after,
        columns: p.columns,
        ...(p.label ? { label: p.label } : {}),
      });
    case "replace_param":
      if (!unit.params.some((d) => d.name === p.param))
        throw lifecycleError(`参数「${p.param}」不存在`, "请检查 param");
      return {
        ...unit,
        params: unit.params.map((d) => (d.name === p.param ? { ...d, default: p.default } : d)),
      };
    case "set_group_by":
      return patchNode(unit, p.node, (n) => {
        if (n.op !== "aggregate" && n.op !== "survey_summarize")
          throw lifecycleError(
            `「${p.node}」不是汇总节点`,
            "set_group_by 只能作用于 aggregate 或 survey_summarize",
          );
        return { ...n, group_by: p.group_by };
      });
    case "set_org_attribution":
      return patchNode(unit, p.node, (n) => {
        if (n.op !== "join")
          throw lifecycleError(`「${p.node}」不是关联节点`, "set_org_attribution 只能作用于 join");
        return { ...n, org_attribution: p.org_attribution };
      });
    case "add_measure":
      return patchNode(unit, p.node, (n) => {
        if (n.op !== "aggregate" && n.op !== "survey_summarize")
          throw lifecycleError(
            `「${p.node}」不是汇总节点`,
            "add_measure 只能作用于 aggregate 或 survey_summarize",
          );
        if (n.measures[p.name]) throw lifecycleError(`指标「${p.name}」已存在`, "请换一个指标名");
        return { ...n, measures: { ...n.measures, [p.name]: p.measure } };
      });
  }
}

/** Forks a certified unit into a derived white-box copy with structured patches applied. */
export function fork(
  parentId: string,
  patches: GraphPatch[],
  registry: UnitRegistry,
  options: ForkOptions,
): AnalysisUnit {
  const parent = registry.resolve(parentId, options.parent_version);
  if (!parent) throw lifecycleError(`父单元「${parentId}」不存在`, "请检查 parentId 与版本");
  if (parent.status !== "certified")
    throw lifecycleError(`父单元《${parent.title}》不是认证口径`, "只能从认证单元派生");
  let unit = unfold(parent, registry);
  for (const p of patches) unit = applyPatch(unit, p);
  const { order, diagnostics } = topoSort(unit);
  if (diagnostics.length) throw new KernelError(diagnostics);
  return parseUnit({
    ...unit,
    nodes: order,
    id: options.id,
    title: options.title,
    version: options.version ?? "1",
    status: "derived",
    space: options.space ?? "personal",
    assertions: undefined,
    lineage: {
      parent_id: parent.id,
      parent_version: parent.version,
      patch_summary: patches.map(patchSummary),
    },
  });
}

export type DiffCategory =
  | "filter"
  | "join"
  | "derive"
  | "measure"
  | "group_by"
  | "org_attribution"
  | "param"
  | "time_binding"
  | "output"
  | "node";

export interface UnitDiffEntry {
  change: "added" | "removed" | "modified";
  category: DiffCategory;
  node_id: string;
  description: string;
}

export interface UnitDiff {
  base: { id: string; version: string; title: string };
  entries: UnitDiffEntry[];
  unchanged_steps: number;
  summary: string;
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).toSorted(([a], [b]) => a.localeCompare(b)))
      : x,
  );

const REFINING = new Set(["filter", "select", "derive", "dedupe", "attach_survival"]);

function nodeTitle(n: GraphNode | undefined, fallback: string): string {
  if (!n) return fallback;
  return n.label ?? rootSource(n) ?? n.id;
}

function addedDescription(
  n: GraphNode,
  byId: Map<string, GraphNode>,
): { category: DiffCategory; text: string } {
  switch (n.op) {
    case "filter":
      return { category: "filter", text: `+ 新增限定条件：${renderExpr(n.predicate)}` };
    case "join": {
      const right = nodeTitle(byId.get(n.right), n.right);
      const keys = n.on
        .map((p) => (p.left === p.right ? p.left : `${p.left}=${p.right}`))
        .join("、");
      if (n.join_type === "semi")
        return {
          category: "join",
          text: `+ 新增限定条件：仅保留在「${right}」中存在的记录（按 ${keys} 匹配）`,
        };
      if (n.join_type === "anti")
        return {
          category: "join",
          text: `+ 新增排除条件：剔除在「${right}」中存在的记录（按 ${keys} 匹配）`,
        };
      return { category: "join", text: `+ 新增关联「${right}」（按 ${keys} 匹配）` };
    }
    case "attach_survival":
      return {
        category: "join",
        text: `+ 按「${n.entity_col}」补充存续流「${n.source}」的状态${n.horizon_guard ? `（观测期 ${n.horizon_guard.amount} ${n.horizon_guard.unit}）` : ""}`,
      };
    case "select":
      return {
        category: "node",
        text: `+ 裁剪输出字段：${n.columns.map((c) => (c.as ? `${c.column} → ${c.as}` : c.column)).join("、")}`,
      };
    case "derive":
      return {
        category: "derive",
        text: `+ 新增计算字段：${Object.entries(n.columns)
          .map(([k, d]) => `「${d.title ?? k}」= ${renderExpr(d.expr)}`)
          .join("；")}`,
      };
    default:
      return { category: "node", text: `+ 新增步骤「${nodeTitle(n, n.id)}」` };
  }
}

/** Nodes that read a catalog source under a time binding. */
const readerOf = (n: GraphNode) =>
  n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival" ? n : undefined;
/** Nodes that group rows into measures. */
const cubeOf = (n: GraphNode) =>
  n.op === "aggregate" || n.op === "survey_summarize" ? n : undefined;

function modifiedEntries(a: GraphNode, b: GraphNode): UnitDiffEntry[] {
  const id = a.id;
  const title = nodeTitle(a, id);
  const entry = (category: DiffCategory, description: string): UnitDiffEntry => ({
    change: "modified",
    category,
    node_id: id,
    description,
  });
  if (a.op !== b.op) return [entry("node", `~ 步骤「${title}」类型改为 ${b.op}`)];
  if (a.op === "filter" && b.op === "filter")
    return [
      entry("filter", `~ 修改限定条件：${renderExpr(a.predicate)} → ${renderExpr(b.predicate)}`),
    ];
  const out: UnitDiffEntry[] = [];
  const [ra, rb] = [readerOf(a), readerOf(b)];
  if (ra && rb && canonical(ra.time) !== canonical(rb.time))
    out.push(
      entry(
        "time_binding",
        `~ 调整「${title}」时间口径：${renderBinding(ra.time)} → ${renderBinding(rb.time)}`,
      ),
    );
  const [ca, cb] = [cubeOf(a), cubeOf(b)];
  if (ca && cb) {
    if (canonical(ca.group_by) !== canonical(cb.group_by))
      out.push(
        entry(
          "group_by",
          `~ 修改分组维度：${ca.group_by.join("、") || "整体"} → ${cb.group_by.join("、") || "整体"}`,
        ),
      );
    for (const [k, m] of Object.entries(cb.measures)) {
      const old = ca.measures[k];
      if (!old)
        out.push({
          ...entry("measure", `+ 新增指标「${m.title ?? k}」= ${renderMeasure(m, rawNames)}`),
          change: "added",
        });
      else if (canonical(old) !== canonical(m))
        out.push(
          entry(
            "measure",
            `~ 修改指标「${m.title ?? k}」：${renderMeasure(old)} → ${renderMeasure(m)}`,
          ),
        );
    }
    for (const [k, m] of Object.entries(ca.measures))
      if (!cb.measures[k])
        out.push({ ...entry("measure", `- 删除指标「${m.title ?? k}」`), change: "removed" });
  }
  if (
    a.op === "join" &&
    b.op === "join" &&
    canonical(a.org_attribution) !== canonical(b.org_attribution)
  )
    out.push(
      entry(
        "org_attribution",
        `~ 「${title}」组织归属：${a.org_attribution?.mode ?? "未声明"} → ${b.org_attribution?.mode ?? "未声明"}`,
      ),
    );
  const rest = (n: GraphNode) =>
    canonical({
      ...n,
      label: undefined,
      time: undefined,
      group_by: undefined,
      measures: undefined,
      org_attribution: undefined,
    });
  if (rest(a) !== rest(b))
    out.push(
      a.op === "join" || a.op === "attach_survival"
        ? entry("join", `~ 修改关联「${title}」的方式或匹配键`)
        : ra
          ? entry("node", `~ 调整「${title}」数据源或读取条件`)
          : entry(a.op === "derive" ? "derive" : "node", `~ 修改步骤「${title}」`),
    );
  return out;
}

/** Structural diff of two units in unfolded canonical form plus a one-line Chinese summary. */
export function diffUnits(
  baseUnit: AnalysisUnit,
  derivedUnit: AnalysisUnit,
  registry: UnitResolver,
): UnitDiff {
  const base = unfold(baseUnit, registry);
  const derived = unfold(derivedUnit, registry);
  const baseById = new Map(base.nodes.map((n) => [n.id, n]));
  const derivedById = new Map(derived.nodes.map((n) => [n.id, n]));
  const added = derived.nodes.filter((n) => !baseById.has(n.id));
  const addedIds = new Set(added.map((n) => n.id));
  // Inserted refinements rewire their consumers; resolve through them before comparing.
  const through = (id: string): string => {
    let cursor = id;
    for (let i = 0; i < derived.nodes.length && addedIds.has(cursor); i++) {
      const n = derivedById.get(cursor)!;
      const isRefining =
        REFINING.has(n.op) ||
        (n.op === "join" && (n.join_type === "semi" || n.join_type === "anti"));
      if (!isRefining) break;
      cursor = primaryInput(n)!;
    }
    return cursor;
  };
  const absorbed = new Set<string>();
  for (const n of added) {
    if (n.op !== "join") continue;
    const stack = [n.right];
    while (stack.length) {
      const id = stack.pop()!;
      if (!addedIds.has(id) || absorbed.has(id)) continue;
      absorbed.add(id);
      stack.push(...nodeInputs(derivedById.get(id)!));
    }
  }
  const entries: UnitDiffEntry[] = [];
  for (const n of added) {
    if (absorbed.has(n.id)) continue;
    const d = addedDescription(n, derivedById);
    entries.push({ change: "added", category: d.category, node_id: n.id, description: d.text });
  }
  const touchedBase = new Set<string>();
  for (const a of base.nodes) {
    const b = derivedById.get(a.id);
    if (!b) {
      touchedBase.add(a.id);
      entries.push({
        change: "removed",
        category: "node",
        node_id: a.id,
        description: `- 删除步骤「${nodeTitle(a, a.id)}」`,
      });
      continue;
    }
    const comparable = renameNodeRefs(b, through, false);
    const strip = (n: GraphNode) => canonical({ ...n, label: undefined });
    if (strip(a) === strip(comparable)) continue;
    touchedBase.add(a.id);
    entries.push(...modifiedEntries(a, comparable));
  }
  if (through(derived.output) !== base.output)
    entries.push({
      change: "modified",
      category: "output",
      node_id: derived.output,
      description: `~ 输出改为「${nodeTitle(derivedById.get(derived.output), derived.output)}」`,
    });
  const baseParams = new Map(base.params.map((p) => [p.name, p]));
  for (const p of derived.params) {
    const old = baseParams.get(p.name);
    if (!old)
      entries.push({
        change: "added",
        category: "param",
        node_id: "",
        description: `+ 新增参数「${p.title}」`,
      });
    else if (canonical(old) !== canonical(p))
      entries.push({
        change: "modified",
        category: "param",
        node_id: "",
        description: `~ 参数「${p.title}」默认值：${JSON.stringify(old.default)} → ${JSON.stringify(p.default)}`,
      });
  }
  for (const p of base.params)
    if (!derived.params.some((d) => d.name === p.name))
      entries.push({
        change: "removed",
        category: "param",
        node_id: "",
        description: `- 删除参数「${p.title}」`,
      });
  const unchanged = base.nodes.length - touchedBase.size;
  return {
    base: { id: baseUnit.id, version: baseUnit.version, title: baseUnit.title },
    entries,
    unchanged_steps: unchanged,
    summary: renderDiffSummary(
      baseUnit,
      entries.map((e) => e.description),
      unchanged,
    ),
  };
}

export interface ArtifactDriftReport {
  artifact_id: string;
  logic:
    | { status: "following"; unit_id: string; resolved_version: string; latest_version: string }
    | { status: "current"; unit_id: string; resolved_version: string; latest_version: string }
    | {
        status: "drifted";
        unit_id: string;
        resolved_version: string;
        latest_version: string;
        diff: UnitDiff;
      };
  vintage:
    | { status: "following" | "current"; resolved_vintage: string; current_vintage: string }
    | { status: "drifted"; resolved_vintage: string; current_vintage: string };
  /** Clock resolution is reported for transparency and never counted as drift. */
  clock: { mode: "relative" | "fixed"; resolved: ClockSpec };
}

function anchorOf(unit: AnalysisUnit): string | undefined {
  const byId = new Map(unit.nodes.map((n) => [n.id, n]));
  let cursor: string | undefined = unit.output;
  for (let i = 0; cursor && i <= unit.nodes.length; i++) {
    const n = byId.get(cursor);
    if (!n) return undefined;
    const source = rootSource(n);
    if (source) return source;
    cursor = primaryInput(n);
  }
  return undefined;
}

/** Reports logic and vintage drift of a saved artifact independently of its clock pin. */
export function checkArtifactDrift(
  artifact: SavedArtifactSpec,
  registry: UnitRegistry,
  manifest: PublicationManifest,
): ArtifactDriftReport {
  const pin = artifact.logic_pin;
  const latest = registry.resolve(pin.unit_id);
  if (!latest) throw lifecycleError(`制品引用的单元「${pin.unit_id}」不存在`, "请检查 logic_pin");
  let logic: ArtifactDriftReport["logic"];
  if (pin.mode === "follow")
    logic = {
      status: "following",
      unit_id: pin.unit_id,
      resolved_version: latest.version,
      latest_version: latest.version,
    };
  else {
    const pinned = registry.resolve(pin.unit_id, pin.version);
    if (!pinned)
      throw lifecycleError(`制品锁定的版本 ${pin.version} 不存在`, "请检查 logic_pin.version");
    logic =
      pinned.version === latest.version
        ? {
            status: "current",
            unit_id: pin.unit_id,
            resolved_version: pinned.version,
            latest_version: latest.version,
          }
        : {
            status: "drifted",
            unit_id: pin.unit_id,
            resolved_version: pinned.version,
            latest_version: latest.version,
            diff: diffUnits(pinned, latest, registry),
          };
  }
  const vp = artifact.vintage_pin;
  const vintage: ArtifactDriftReport["vintage"] =
    vp.mode === "latest"
      ? {
          status: "following",
          resolved_vintage: manifest.vintage,
          current_vintage: manifest.vintage,
        }
      : {
          status: vp.vintage === manifest.vintage ? "current" : "drifted",
          resolved_vintage: vp.vintage,
          current_vintage: manifest.vintage,
        };
  return {
    artifact_id: artifact.id,
    logic,
    vintage,
    clock: {
      mode: artifact.clock_pin.mode,
      resolved: resolveArtifactClock(artifact.clock_pin, latest, registry, manifest),
    },
  };
}

/** Resolves a clock pin for `unit` against the watermark of its anchor source in `manifest`. */
export function resolveArtifactClock(
  pin: SavedArtifactSpec["clock_pin"],
  unit: AnalysisUnit,
  registry: UnitResolver,
  manifest: PublicationManifest,
): ClockSpec {
  const anchor = anchorOf(unfold(unit, registry));
  return resolveClockPin(pin, anchor ? manifest.watermarks[anchor] : undefined);
}
