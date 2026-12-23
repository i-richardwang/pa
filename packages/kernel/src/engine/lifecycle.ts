import type { DiffCategory, DiffSummary, UnitDiff, UnitDiffEntry } from "../protocol/diff.ts";
import { canonical } from "../protocol/schema_primitives.ts";
import type { Catalog, Publication } from "./catalog.ts";
import {
  nodeInputs,
  parseUnit,
  primaryInput,
  renameNodeRefs,
  rootSource,
  type AnalysisUnit,
  type Expr,
  type GraphNode,
  type RegressionAssertion,
  type UnitResolver,
} from "./ir.ts";
import type { ParamDef, ParamType } from "../protocol/schema_primitives.ts";
import { expandCalls, latestWatermark, linkCalls } from "./linker.ts";
import type { GovernancePolicy } from "./policy_validate.ts";
import { renderDiffSummary } from "./narrator.ts";
import { resolveClockPin, type TimeExpr } from "./temporal.ts";
import type { ClockBinding, ClockSpec } from "../protocol/clock.ts";
import { typeCheck } from "./type_checker.ts";
import {
  diagnostic,
  KernelError,
  own,
  STEP_TITLE,
  type KernelDiagnostic,
  type Scalar,
} from "../protocol/types.ts";
import type { ViewerContext } from "./types.ts";
import {
  expertVoice,
  renderBinding,
  renderExpr,
  renderMeasure,
  UNIT_TEXT,
  type Voice,
} from "./wording.ts";

function lifecycleError(message: string, suggestion: string, node_id = ""): KernelError {
  return new KernelError([diagnostic("LIFECYCLE_INVALID", node_id, message, suggestion)]);
}

type UnitSpace = AnalysisUnit["space"];

/** Versioned unit store. Certified discovery never surfaces personal or project units. */
export class UnitRegistry implements UnitResolver {
  private readonly units = new Map<string, AnalysisUnit[]>();
  private unlisted?: AnalysisUnit;

  clone(): UnitRegistry {
    const registry = new UnitRegistry();
    for (const [id, versions] of this.units) registry.units.set(id, versions);
    registry.unlisted = this.unlisted;
    return registry;
  }
  /** A copy that also resolves `unit`, which stays unregistered: discovery never lists it. */
  overlay(unit: AnalysisUnit): UnitRegistry {
    const registry = this.clone();
    registry.unlisted = unit;
    return registry;
  }
  register(input: AnalysisUnit): AnalysisUnit {
    const unit = parseUnit(input);
    if ((unit.status === "certified") !== (unit.space === "certified"))
      throw lifecycleError(
        `单元「${unit.title}」的状态「${unit.status}」与空间「${unit.space}」不匹配`,
        "认证单元只能位于 certified 空间，草稿与派生单元只能位于 personal / project 空间",
      );
    const floating = unit.nodes.find((n) => n.op === "call" && !n.version);
    if (unit.status === "certified" && floating)
      throw lifecycleError(
        "认证单元内的 call 必须显式锁定被调用单元的版本号",
        "请在 call 上写明 version，或通过 crystallize 自动锁定",
        floating.id,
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
    const versions = this.unlisted?.id === unitId ? [this.unlisted] : this.units.get(unitId);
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

/** Recursively expands `call` nodes; the callee output takes the call node's id. */
export function unfold(unit: AnalysisUnit, registry: UnitResolver): AnalysisUnit {
  const diagnostics: KernelDiagnostic[] = [];
  const nodes = expandCalls(unit, registry, diagnostics);
  if (!nodes) throw new KernelError(diagnostics);
  return parseUnit({ ...unit, nodes });
}

/** Machine-independent logical table mapping: keeps relative paths intact and strips publication prefixes from absolute paths. */
function stableTableRef(ref: string): string {
  const normalized = ref.replaceAll("\\", "/");
  const absolute = normalized.startsWith("/") || /^[A-Za-z]:\//.test(normalized);
  if (!absolute) return normalized;
  const versioned = /^.*?\/versions\/[^/]+\/(.+)$/.exec(normalized);
  if (versioned) return versioned[1]!;
  return normalized.split("/").at(-1)!;
}

/**
 * Canonical logic closure of a unit: its fully unfolded graph, params and output plus the specs
 * of every catalog source it reads. Equal closures compute equal results on equal data. Column
 * storage types are verified facts of that data, not logic, so stamping them never drifts a digest.
 */
export function logicClosure(unit: AnalysisUnit, registry: UnitResolver, catalog: Catalog) {
  const full = unfold(unit, registry);
  const read = full.nodes.flatMap(
    (n) => (n.op === "attach_survival" ? n.source : rootSource(n)) ?? [],
  );
  const sources = [...new Set(read)].toSorted().map((id) => {
    const spec = own(catalog.sources, id);
    if (!spec) return [id, null] as const;
    const { logical_table_ref, columns, ...rest } = spec;
    const logical = Object.entries(columns).map(([name, { physical_type: _, ...c }]) => [name, c]);
    return [
      id,
      {
        ...rest,
        table_ref: logical_table_ref ?? stableTableRef(spec.table_ref),
        columns: Object.fromEntries(logical),
      },
    ] as const;
  });
  return canonical({
    params: full.params,
    nodes: full.nodes,
    output: full.output,
    ...(full.primary_measure && { primary_measure: full.primary_measure }),
    sources: Object.fromEntries(sources),
  });
}

/** Pins every `call` in `unit` to the exact callee version it currently resolves to. */
export function pinUnitCalls(unit: AnalysisUnit, registry: UnitResolver): AnalysisUnit {
  return {
    ...unit,
    nodes: unit.nodes.map((n) => {
      if (n.op !== "call" || n.version) return n;
      const callee = registry.resolve(n.unit_id);
      return callee ? { ...n, version: callee.version } : n;
    }),
  };
}

/** Pins every `call` to the exact certified callee version it resolves to today. */
function pinCalls(
  nodes: GraphNode[],
  registry: UnitResolver,
  diagnostics: KernelDiagnostic[],
): GraphNode[] {
  return nodes.map((n) => {
    if (n.op !== "call") return n;
    const callee = registry.resolve(n.unit_id, n.version);
    if (!callee)
      diagnostics.push(
        diagnostic("REFERENCE_UNKNOWN", n.id, `被调用单元「${n.unit_id}」不存在`, "请先登记该单元"),
      );
    else if (callee.status !== "certified")
      diagnostics.push(
        diagnostic(
          "LIFECYCLE_INVALID",
          n.id,
          `认证单元只能调用认证口径，「${callee.title}」仍是${callee.status === "draft" ? "草稿" : "派生"}`,
          "请先结晶被调用单元，或把其步骤直接并入本单元",
        ),
      );
    return callee ? { ...n, version: callee.version } : n;
  });
}

interface LiftParamSpec {
  name: string;
  type: ParamType;
  title: string;
  /** Literal value to lift; every matching literal (optionally within `node_ids`) becomes the param. */
  value: Scalar;
  node_ids?: string[];
}

export interface ValidationContext {
  catalog: Catalog;
  policy?: GovernancePolicy;
  registry: UnitResolver;
  viewer: ViewerContext;
  clock: ClockSpec;
  manifest: Publication;
  sample_params?: Record<string, unknown>;
}

interface CrystallizeOptions {
  domain?: string;
  primary_measure?: string;
  id?: string;
  title?: string;
  version: string;
  lift_params: LiftParamSpec[];
  assertions?: RegressionAssertion[];
  validation: ValidationContext;
}

function liftLiterals(node: GraphNode, spec: LiftParamSpec): { node: GraphNode; count: number } {
  let count = 0;
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk);
    if (typeof value !== "object" || value === null) return value;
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
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return { node: walk(node) as GraphNode, count };
}

type LifecycleResult =
  | { ok: true; unit: AnalysisUnit }
  | { ok: false; diagnostics: KernelDiagnostic[] };

/**
 * Lifts literals into typed params, pins every call to its certified callee version, seals the
 * unit as certified, and proves it type-checks.
 */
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
  nodes = pinCalls(nodes, options.validation.registry, diagnostics);
  if (diagnostics.length) return { ok: false, diagnostics };
  const unit: AnalysisUnit = {
    ...draft,
    id: options.id ?? draft.id,
    title: options.title ?? draft.title,
    ...(options.domain !== undefined && { domain: options.domain }),
    ...(options.primary_measure !== undefined && { primary_measure: options.primary_measure }),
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
    policy: v.policy,
    registry: v.registry,
    viewer: v.viewer,
    clock: v.clock,
    manifest: v.manifest,
    params: v.sample_params,
  });
  if (!checked.ok) return { ok: false, diagnostics: checked.diagnostics };
  return { ok: true, unit: checked.checked.unit };
}

const REFINING = new Set(["filter", "select", "derive", "dedupe", "attach_survival"]);

/** Words a diff for people: names resolve to titles and a step is called by what it does. */
interface ReaderVoice extends Voice {
  source(id: string): string;
}

function nodeTitle(n: GraphNode | undefined, fallback: string, voice?: ReaderVoice): string {
  if (!n) return fallback;
  if (n.label) return n.label;
  const source = rootSource(n);
  if (!voice) return source ?? n.id;
  return source ? voice.source(source) : STEP_TITLE[n.op];
}

/** A column goes by its title where every source that has one of that name agrees on it. */
function readerVoice(catalog: Catalog, units: readonly AnalysisUnit[]): ReaderVoice {
  const titles = new Map<string, Set<string>>();
  for (const { columns } of Object.values(catalog.sources))
    for (const [name, { title }] of Object.entries(columns))
      titles.set(name, (titles.get(name) ?? new Set()).add(title ?? name));
  const params = new Map(units.flatMap((u) => u.params.map((p) => [p.name, p.title] as const)));
  const voice = expertVoice({
    column: (name) => {
      const known = [...(titles.get(name) ?? [])];
      return `「${known.length === 1 ? known[0] : name}」`;
    },
    param: (name) => `参数「${params.get(name) ?? name}」`,
  });
  return { ...voice, source: (id) => own(catalog.sources, id)?.title ?? id };
}
const columnName = (name: string, voice?: Voice) => (voice ? voice.column(name).text : name);
const defaultText = ({ type, default: value }: ParamDef, voice?: Voice) =>
  voice && type === "dimensions" && Array.isArray(value)
    ? value.map((name) => columnName(String(name), voice)).join("、") || "整体"
    : JSON.stringify(value);
const paramName = (name: string, voice?: Voice) => (voice ? voice.param(name) : `param(${name})`);

/** `branch`: right-branch nodes added with a join; their predicates qualify its description. */
function addedDescription(
  n: GraphNode,
  byId: Map<string, GraphNode>,
  branch: GraphNode[],
  voice?: ReaderVoice,
): { category: DiffCategory; text: string } {
  switch (n.op) {
    case "filter":
      return { category: "filter", text: `+ 新增限定条件：${renderExpr(n.predicate, voice)}` };
    case "join": {
      const right = nodeTitle(byId.get(n.right), n.right, voice);
      const keyParts = [
        ...(n.on_param ? [paramName(n.on_param, voice)] : []),
        ...n.on.map((p) =>
          p.left === p.right
            ? columnName(p.left, voice)
            : `${columnName(p.left, voice)}=${columnName(p.right, voice)}`,
        ),
      ];
      const matchText = keyParts.length ? `按 ${keyParts.join("、")} 匹配` : "按观察时点对齐";
      const preds = branch.flatMap((b) =>
        b.op === "filter" ? [renderExpr(b.predicate, voice)] : [],
      );
      const where = preds.length ? `（条件：${preds.join(" 且 ")}）` : "";
      if (n.join_type === "semi")
        return {
          category: "join",
          text: `+ 新增限定条件：仅保留在「${right}」${where}中存在的记录（${matchText}）`,
        };
      if (n.join_type === "anti")
        return {
          category: "join",
          text: `+ 新增排除条件：剔除在「${right}」${where}中存在的记录（${matchText}）`,
        };
      return { category: "join", text: `+ 新增关联「${right}」${where}（${matchText}）` };
    }
    case "attach_survival":
      return {
        category: "join",
        text: `+ 按${voice ? columnName(n.entity_col, voice) : `「${n.entity_col}」`}补充存续流「${voice?.source(n.source) ?? n.source}」的状态${n.horizon_guard ? `（观测期 ${n.horizon_guard.amount} ${UNIT_TEXT[n.horizon_guard.unit]}）` : ""}`,
      };
    case "select": {
      const items = [
        ...(n.columns_param ? [paramName(n.columns_param, voice)] : []),
        ...n.columns.map((c) =>
          c.as && !voice ? `${c.column} → ${c.as}` : columnName(c.column, voice),
        ),
      ];
      return { category: "node", text: `+ 裁剪输出字段：${items.join("、")}` };
    }
    case "derive":
      return {
        category: "derive",
        text: `+ 新增计算字段：${Object.entries(n.columns)
          .map(([k, d]) => `「${d.title ?? k}」= ${renderExpr(d.expr, voice)}`)
          .join("；")}`,
      };
    default:
      return { category: "node", text: `+ 新增步骤「${nodeTitle(n, n.id, voice)}」` };
  }
}

/** Nodes that read a catalog source under a time binding. */
const readerOf = (n: GraphNode) =>
  n.op === "scan" || n.op === "survey_summarize" || n.op === "attach_survival" ? n : undefined;
/** Nodes that group rows into measures. */
const cubeOf = (n: GraphNode) =>
  n.op === "aggregate" || n.op === "survey_summarize" ? n : undefined;

function modifiedEntries(
  a: GraphNode,
  b: GraphNode,
  rawAfter: GraphNode,
  voice?: ReaderVoice,
): UnitDiffEntry[] {
  const id = a.id;
  const title = nodeTitle(a, id, voice);
  const entry = (category: DiffCategory, description: string): UnitDiffEntry => ({
    change: "modified",
    category,
    node_id: id,
    description,
    before: a,
    after: rawAfter,
  });
  if (a.op !== b.op)
    return [
      entry("node", `~ 步骤「${title}」类型改为${voice ? `「${STEP_TITLE[b.op]}」` : ` ${b.op}`}`),
    ];
  const out: UnitDiffEntry[] = [];
  if (a.op === "filter" && b.op === "filter" && canonical(a.predicate) !== canonical(b.predicate))
    out.push(
      entry(
        "filter",
        `~ 修改限定条件：${renderExpr(a.predicate, voice)} → ${renderExpr(b.predicate, voice)}`,
      ),
    );
  if (
    a.op === "survey_summarize" &&
    b.op === "survey_summarize" &&
    canonical(a.where) !== canonical(b.where)
  )
    out.push(
      !a.where && b.where
        ? {
            ...entry("filter", `+ 新增问卷切片条件：${renderExpr(b.where, voice)}`),
            change: "added",
          }
        : a.where && !b.where
          ? {
              ...entry("filter", `- 移除问卷切片条件：${renderExpr(a.where, voice)}`),
              change: "removed",
            }
          : entry(
              "filter",
              `~ 修改问卷切片条件：${renderExpr(a.where!, voice)} → ${renderExpr(b.where!, voice)}`,
            ),
    );
  const [ia, ib] = [nodeInputs(a), nodeInputs(b)];
  if (canonical(ia) !== canonical(ib))
    out.push(
      entry(
        "node",
        voice
          ? `~ 「${title}」所用的数据有调整`
          : `~ 「${title}」的上游改为「${ib.join("、")}」（原为「${ia.join("、")}」）`,
      ),
    );
  const [ra, rb] = [readerOf(a), readerOf(b)];
  if (ra && rb && canonical(ra.time) !== canonical(rb.time))
    out.push(
      entry(
        "time_binding",
        `~ 调整「${title}」时间口径：${renderBinding(ra.time, voice)} → ${renderBinding(rb.time, voice)}`,
      ),
    );
  const [ca, cb] = [cubeOf(a), cubeOf(b)];
  if (ca && cb) {
    const groupText = (c: typeof ca) =>
      [
        ...(c.group_by_param ? [paramName(c.group_by_param, voice)] : []),
        ...c.group_by.map((name) => columnName(name, voice)),
      ].join("、") || "整体";
    if (
      canonical(ca.group_by) !== canonical(cb.group_by) ||
      ca.group_by_param !== cb.group_by_param
    )
      out.push(entry("group_by", `~ 修改分组维度：${groupText(ca)} → ${groupText(cb)}`));
    for (const [k, m] of Object.entries(cb.measures)) {
      const old = own(ca.measures, k);
      if (!old)
        out.push({
          ...entry("measure", `+ 新增指标「${m.title ?? k}」= ${renderMeasure(m, voice)}`),
          change: "added",
        });
      else if (canonical(old) !== canonical(m))
        out.push(
          entry(
            "measure",
            `~ 修改指标「${m.title ?? k}」：${renderMeasure(old, voice)} → ${renderMeasure(m, voice)}`,
          ),
        );
    }
    for (const [k, m] of Object.entries(ca.measures))
      if (!own(cb.measures, k))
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
        voice
          ? `~ 「${title}」的组织归属方式有调整`
          : `~ 「${title}」组织归属：${a.org_attribution?.mode ?? "未声明"} → ${b.org_attribution?.mode ?? "未声明"}`,
      ),
    );
  const rest = (n: GraphNode) =>
    canonical({
      ...n,
      label: undefined,
      time: undefined,
      group_by: undefined,
      group_by_param: undefined,
      measures: undefined,
      org_attribution: undefined,
      predicate: undefined,
      where: undefined,
      input: undefined,
      left: undefined,
      right: undefined,
      inputs: undefined,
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

export function summarizeDiff(diff: UnitDiff): DiffSummary {
  return {
    base: diff.base,
    changed: diff.entries.length > 0,
    summary: diff.summary,
    changes: diff.entries,
    unchanged_steps: diff.unchanged_steps,
  };
}

export function derivedSummary(
  unit: AnalysisUnit,
  registry: UnitResolver,
  catalog: Catalog,
): string | undefined {
  if (unit.status !== "derived" || !unit.lineage) return undefined;
  const parent = registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
  return parent
    ? diffUnits(parent, unit, registry, catalog).summary
    : unit.lineage.patch_summary?.join("，");
}

/**
 * Structural diff of two units in unfolded canonical form plus a one-line Chinese summary. With a
 * `catalog` it is worded for readers; without one it names columns as the units do.
 */
export function diffUnits(
  baseUnit: AnalysisUnit,
  derivedUnit: AnalysisUnit,
  registry: UnitResolver,
  catalog?: Catalog,
): UnitDiff {
  const voice = catalog && readerVoice(catalog, [baseUnit, derivedUnit]);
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
  // Right-branch nodes added with a join stay in `entries`, grouped under that join.
  const absorbedBy = new Map<string, string>();
  for (const n of added) {
    if (n.op !== "join") continue;
    const stack = [n.right];
    while (stack.length) {
      const id = stack.pop()!;
      if (!addedIds.has(id) || absorbedBy.has(id)) continue;
      absorbedBy.set(id, n.id);
      stack.push(...nodeInputs(derivedById.get(id)!));
    }
  }
  const rewiredBy = new Map<
    string,
    { node_id: string; before_inputs: string[]; after_inputs: string[] }[]
  >();
  const baseConsumers = new Map<string, Set<string>>();
  for (const a of base.nodes)
    for (const inp of nodeInputs(a))
      baseConsumers.set(inp, new Set([...(baseConsumers.get(inp) ?? []), a.id]));
  const touchedBase = new Set<string>();
  const baseModEntries: UnitDiffEntry[] = [];
  for (const a of base.nodes) {
    const b = derivedById.get(a.id);
    if (!b) {
      touchedBase.add(a.id);
      baseModEntries.push({
        change: "removed",
        category: "node",
        node_id: a.id,
        description: `- 删除步骤「${nodeTitle(a, a.id, voice)}」`,
        before: a,
      });
      continue;
    }
    const comparable = renameNodeRefs(b, through, false);
    const [ia, ib] = [nodeInputs(a), nodeInputs(b)];
    if (canonical(ia) !== canonical(ib)) {
      for (const inp of new Set(ib.filter((x) => addedIds.has(x) && through(x) !== x))) {
        const list = rewiredBy.get(inp) ?? [];
        list.push({ node_id: a.id, before_inputs: ia, after_inputs: ib });
        rewiredBy.set(inp, list);
      }
    }
    const strip = (n: GraphNode) => canonical({ ...n, label: undefined });
    if (strip(a) === strip(comparable)) continue;
    touchedBase.add(a.id);
    baseModEntries.push(...modifiedEntries(a, comparable, b, voice));
  }
  const entries: UnitDiffEntry[] = [];
  for (const n of added) {
    const join = absorbedBy.get(n.id);
    const branch = added.filter((x) => absorbedBy.get(x.id) === n.id);
    const d = addedDescription(n, derivedById, branch, voice);
    const rewired = rewiredBy.get(n.id);
    const parent = primaryInput(n);
    const baseParent = parent ? through(parent) : undefined;
    const allParentConsumers = baseParent
      ? (baseConsumers.get(baseParent) ?? new Set())
      : new Set<string>();
    const partial =
      !!rewired?.length && allParentConsumers.size > 1 && rewired.length < allParentConsumers.size;
    const scopeNote = partial
      ? `（仅作用于「${rewired!.map((r) => nodeTitle(baseById.get(r.node_id), r.node_id, voice)).join("、")}」）`
      : "";
    entries.push({
      change: "added",
      category: d.category,
      node_id: n.id,
      description: `${d.text}${scopeNote}`,
      after: n,
      ...(join && { group_with: join }),
      ...(rewired?.length && { rewired }),
    });
  }
  entries.push(...baseModEntries);
  if (through(derived.output) !== base.output)
    entries.push({
      change: "modified",
      category: "output",
      node_id: derived.output,
      description: `~ 输出改为「${nodeTitle(derivedById.get(derived.output), derived.output, voice)}」`,
      before: base.output,
      after: derived.output,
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
        after: p,
      });
    else if (canonical(old) !== canonical(p))
      entries.push({
        change: "modified",
        category: "param",
        node_id: "",
        description: `~ 参数「${p.title}」默认值：${defaultText(old, voice)} → ${defaultText(p, voice)}`,
        before: old,
        after: p,
      });
  }
  for (const p of base.params)
    if (!derived.params.some((d) => d.name === p.name))
      entries.push({
        change: "removed",
        category: "param",
        node_id: "",
        description: `- 删除参数「${p.title}」`,
        before: p,
      });
  return {
    base: { id: baseUnit.id, version: baseUnit.version, title: baseUnit.title },
    entries,
    unchanged_steps: base.nodes.length - touchedBase.size,
    summary: renderDiffSummary(
      baseUnit,
      entries.flatMap((e) => (e.group_with ? [] : [e.description])),
    ),
  };
}

/** Resolves a trailing clock pin against the watermark `latest` would resolve to for `unit`. */
export function resolveArtifactClock(
  pin: ClockBinding,
  unit: AnalysisUnit,
  registry: UnitResolver,
  manifest: Publication,
): ClockSpec {
  if (pin.mode === "fixed" || pin.spec.kind === "latest") return resolveClockPin(pin, undefined);
  const diagnostics: KernelDiagnostic[] = [];
  const linked = linkCalls(unit, registry, diagnostics);
  if (!linked) throw new KernelError(diagnostics);
  return resolveClockPin(pin, latestWatermark(linked, unit.output, manifest.watermarks));
}
