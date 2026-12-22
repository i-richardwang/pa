import { anonymousKey, isPersonIdentity } from "./catalog.ts";
import type { RlsPlan } from "./check_context.ts";
import {
  exprColumns,
  measureColumns,
  nodeInputs,
  primaryInput,
  type DeriveNode,
  type Expr,
  type MeasureSpec,
  type WindowExpr,
  type WindowNode,
} from "./ir.ts";
import type { ParamDef } from "../protocol/schema_primitives.ts";
import type { TimeBinding } from "./temporal.ts";
import type { TimeUnit } from "../protocol/schema_primitives.ts";
import { CLOCK_LABEL } from "./expr_check.ts";
import type { CheckedGraph, CheckedNode } from "./check_context.ts";
import type { SuppressionGate } from "./types.ts";
import {
  own,
  type CensoredCount,
  type ExecutionMeta,
  type NarrativeReport,
  type TimeGrain,
} from "../protocol/types.ts";

/** What the names inside a term's IR mean to a reader. */
export interface Scope {
  titles: Record<string, string>;
  /** Columns computed upstream, as the formula that computes them. */
  formulas: Record<string, Term>;
  /** 0/1 helper columns and the condition each one flags. */
  indicators: Record<string, { expr: Expr; title?: string }>;
  /** Subject keys, as what their entity's members are called; persons are counted as 人数. */
  nouns: Record<string, Noun>;
  /** What one row of the source is called. */
  record_noun?: Noun;
  /** Columns holding one value per period, with that period. */
  periods: Record<string, TimeGrain>;
}

export interface Noun {
  label: string;
  person: boolean;
}

/** A reader-facing formula: IR with helper columns, call boundaries and lineage resolved. */
export type Term =
  | { kind: "column"; title: string }
  | { kind: "expr"; expr: Expr; scope: Scope }
  | { kind: "measure"; measure: MeasureSpec; scope: Scope }
  | { kind: "window"; node: WindowNode; fn: WindowExpr; scope: Scope }
  | { kind: "metric"; title: string }
  | { kind: "overall"; term: Term }
  | { kind: "source_column"; source: string; column: string }
  | { kind: "either"; terms: Term[] };

export interface TimeWindow {
  source: string;
  binding: TimeBinding;
  grain: TimeGrain;
}
interface Reads {
  windows?: TimeWindow[];
  org_context?: string;
}
export interface FormulaRef extends Reads {
  unit_id: string;
  version: string;
  status: NarrativeReport["trust_badge"];
  title: string;
  formula: Term;
  children: FormulaRef[];
}
interface Formula extends Reads {
  term: Term;
  refs: FormulaRef[];
}
export interface MetricCaliber extends Formula {
  key: string;
  title: string;
}

interface Clause {
  expr: Expr;
  scope: Scope;
}
export type Tracking =
  | { kind: "dedupe"; columns: string[]; entity: boolean; scope: Scope }
  | { kind: "survival"; source: string }
  | { kind: "horizon"; amount: number; unit: TimeUnit }
  | { kind: "window"; node: WindowNode; scope: Scope };
/** A protection the graph enforces; what it hid (`cells`, `excluded`) is known only after a run. */
export type Gate =
  | { kind: "viewer_scope"; rls: Extract<RlsPlan, { kind: "scoped" }> }
  | { kind: "anonymous"; k: number }
  | { kind: "min_support"; thresholds: number[] }
  | { kind: "suppressed"; thresholds: number[]; cells?: number }
  | {
      kind: "censored";
      node_id: string;
      k: number;
      amount: number;
      unit: TimeUnit;
      excluded?: Pick<CensoredCount, "clock_label" | "count">[];
    };

export type Params = Record<string, { def?: ParamDef; value: unknown }>;

/** Structured caliber of a checked graph; `caliber_text.ts` words it for the card. */
export interface Caliber {
  /** Default inclusion rules of the sources read. */
  scope: Clause[];
  /** `population` narrows who is counted; `result` slices rows already aggregated. */
  filters: (Clause & { stage: "population" | "result" })[];
  /** Sources whose time binding anchors the observation. */
  anchors: TimeWindow[];
  sources: string[];
  tracking: Tracking[];
  gates: Gate[];
}

/** Rows of a strict-anonymous survey are responses unless the catalog names their entity. */
const RESPONSE: Noun = { label: "答卷", person: false };

type Titled = Record<string, { title?: string }>;

function titlesOf(scopes: Titled[]): Record<string, string> {
  const titles: Record<string, string> = { [CLOCK_LABEL]: "观察时点" };
  for (const columns of scopes.toReversed())
    for (const [name, c] of Object.entries(columns)) if (c.title) titles[name] = c.title;
  return titles;
}

function plainScope(scopes: Titled[]): Scope {
  return { titles: titlesOf(scopes), formulas: {}, indicators: {}, nouns: {}, periods: {} };
}

export function boundParams(g: CheckedGraph): Params {
  return Object.fromEntries(
    Object.entries(g.params).map(([name, value]) => [
      name,
      { def: g.param_defs.find((d) => d.name === name), value },
    ]),
  );
}

function binaryIndicator(expr: Expr): Expr | undefined {
  if (expr.kind !== "case_when" || expr.branches.length !== 1) return undefined;
  const br = expr.branches[0]!;
  const truthy = br.result.kind === "lit" && (br.result.value === 1 || br.result.value === true);
  const falsy =
    !expr.else ||
    (expr.else.kind === "lit" &&
      (expr.else.value === 0 || expr.else.value === false || expr.else.value === null));
  return truthy && falsy ? br.when : undefined;
}

export function metricCalibers(g: CheckedGraph): MetricCaliber[] {
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const labels = g.catalog.entity_labels ?? {};
  const cache = new Map<string, Formula>();

  function reads(start: CheckedNode): Reads {
    const seen = new Set<string>();
    const windows: TimeWindow[] = [];
    function visit(c: CheckedNode) {
      if (seen.has(c.node.id)) return;
      seen.add(c.node.id);
      for (const id of c.alias_of ? [c.alias_of] : nodeInputs(c.node)) visit(byId.get(id)!);
      if (c.scan && "time" in c.node) {
        const { title, time_grain } = c.scan.source;
        windows.push({ source: title, binding: c.node.time, grain: time_grain });
      }
    }
    visit(start);
    return {
      ...(windows.length && { windows }),
      ...(start.type.org_context && { org_context: start.type.org_context }),
    };
  }

  function indicatorsOf(c: CheckedNode): Scope["indicators"] {
    const found: Scope["indicators"] = {};
    const collect = (cols: DeriveNode["columns"] | undefined) => {
      for (const [name, def] of Object.entries(cols ?? {})) {
        const when = binaryIndicator(def.expr);
        if (when) found[name] = { expr: when, title: def.title };
      }
    };
    if (c.node.op === "survey_summarize") collect(c.node.answer_derive);
    if (c.node.op === "aggregate") {
      let cur = byId.get(c.node.input);
      const seen = new Set<string>();
      while (cur && !seen.has(cur.node.id)) {
        seen.add(cur.node.id);
        if (cur.node.op === "derive") collect(cur.node.columns);
        if (cur.node.op === "aggregate" || cur.node.op === "scan") break;
        const nextId: string | undefined = cur.alias_of ?? primaryInput(cur.node);
        cur = nextId ? byId.get(nextId) : undefined;
      }
    }
    return found;
  }

  /** The period of a measure the aggregate below `c` grouped by its source's own period. */
  function periodOf(c: CheckedNode, col: string): TimeGrain | undefined {
    if (c.node.op !== "aggregate") return undefined;
    const up = byId.get(c.node.input);
    if (up?.node.op !== "aggregate" || !own(up.node.measures, col)) return undefined;
    const roles = up.node.group_by.map((k) => own(up.type.columns, k)?.grain_role);
    return roles.find((role) => role?.kind === "period")?.grain;
  }

  function trace(id: string, key: string): Formula {
    const token = `${id}.${key}`;
    const cached = cache.get(token);
    if (cached) return cached;
    const result = describe(byId.get(id)!, key);
    cache.set(token, result);
    return result;
  }

  /** The formula of IR at `c` reading `names`, with what the upstream formulas of those cite. */
  function resolve(c: CheckedNode, names: string[], term: (scope: Scope) => Term): Formula {
    const node = c.node;
    const survey = node.op === "survey_summarize" ? c.scan!.source : undefined;
    const scopes: Titled[] = c.input_types.map((t) => t.columns);
    if (node.op === "survey_summarize") scopes.push(node.answer_derive ?? {}, survey!.columns);
    const noun = (name: string): Noun | undefined => {
      if (survey) {
        const id = own(survey.columns, name)?.identity;
        const label = id && id.class !== "reference_key" && own(labels, id.entity);
        return label ? { label, person: isPersonIdentity(id) } : undefined;
      }
      const id = own(c.input_types[0]?.columns ?? {}, name)?.identity;
      const label = id?.subject && own(labels, id.entity);
      return label ? { label, person: id.person } : undefined;
    };
    const scope: Scope = { ...plainScope(scopes), indicators: indicatorsOf(c) };
    const refs = new Map<string, FormulaRef>();
    const upstream = new Map<string, Reads>();
    for (const name of new Set(names)) {
      const counted = noun(name);
      if (counted) scope.nouns[name] = counted;
      const period = periodOf(c, name);
      if (period) scope.periods[name] = period;
      if (!("input" in node)) continue;
      const up = trace(node.input, name);
      if (up.term.kind === "column") continue;
      scope.formulas[name] = up.term;
      for (const ref of up.refs)
        refs.set(JSON.stringify([ref.unit_id, ref.version, ref.title, ref.formula]), ref);
      if (!up.refs.length && up.windows) {
        const { windows, org_context } = up;
        upstream.set(JSON.stringify(windows), { windows, ...(org_context && { org_context }) });
      }
    }
    const respondent = survey && anonymousKey(survey);
    if (respondent) scope.record_noun = noun(respondent) ?? RESPONSE;
    const org = c.type.org_context ? { org_context: c.type.org_context } : {};
    const cited = [...refs.values()];
    const [only] = upstream.values();
    return {
      term: term(scope),
      refs: cited,
      ...(cited.length ? org : upstream.size === 1 ? { ...only, ...org } : reads(c)),
    };
  }

  function describe(c: CheckedNode, key: string): Formula {
    const node = c.node;
    const column = own(c.type.columns, key);
    const plain: Formula = { term: { kind: "column", title: column?.title ?? key }, refs: [] };
    if (c.alias_of && c.callee) {
      if (column?.role !== "measure") return plain;
      const { unit_id, version, status, title, args } = c.callee;
      const child = trace(c.alias_of, key);
      const overall = Object.values(args).some(
        (arg) => arg.kind === "dimensions" && !arg.columns.length,
      );
      const wrap = (term: Term): Term =>
        overall && term.kind !== "overall" ? { kind: "overall", term } : term;
      return {
        term: wrap({ kind: "metric", title }),
        refs: [
          {
            unit_id,
            version,
            status,
            title,
            formula: wrap(child.term),
            ...(!child.refs.length && child.windows && { windows: child.windows }),
            ...(child.org_context && { org_context: child.org_context }),
            children: child.refs,
          },
        ],
      };
    }
    if (node.op === "select") {
      const source = node.columns.find((item) => (item.as ?? item.column) === key);
      if (source) return trace(node.input, source.column);
    }
    if (node.op === "join") {
      const right = c.join?.right_columns.find((x) => x.to === key);
      return right ? trace(node.right, right.from) : trace(node.left, key);
    }
    if (node.op === "attach_survival") {
      const right = c.join?.right_columns.find((x) => x.to === key);
      const source = c.scan!.source;
      if (right)
        return {
          term: {
            kind: "source_column",
            source: source.title,
            column: own(source.columns, right.from)?.title ?? right.from,
          },
          refs: [],
          ...reads(c),
        };
    }
    if (node.op === "union") {
      const inputs = node.inputs.map((id) => trace(id, key));
      if (inputs.every((i) => i.term.kind === "column")) return plain;
      return {
        term: { kind: "either", terms: inputs.map((i) => i.term) },
        refs: inputs.flatMap((i) => i.refs),
        ...reads(c),
      };
    }
    if (node.op === "aggregate" || node.op === "survey_summarize") {
      const measure = own(node.measures, key);
      if (measure)
        return resolve(c, measureColumns(measure), (scope) => ({
          kind: "measure",
          measure,
          scope,
        }));
    }
    if (node.op === "derive" && column?.role === "measure") {
      const d = own(node.columns, key);
      if (d)
        return resolve(c, exprColumns(d.expr), (scope) => ({ kind: "expr", expr: d.expr, scope }));
    }
    if (node.op === "window") {
      const fn = own(node.functions, key);
      const names = [...node.partition_by, ...node.order_by.map((o) => o.column)];
      if (fn)
        return resolve(c, fn.column ? [...names, fn.column] : names, (scope) => ({
          kind: "window",
          node,
          fn,
          scope,
        }));
    }
    if ("input" in node && !own(node.op === "derive" ? node.columns : {}, key))
      return trace(node.input, key);
    return plain;
  }

  return g.output_columns
    .filter((col) => col.role === "measure")
    .map(({ key, title }) => {
      const traced = trace(g.unit.output, key);
      const [only] = traced.refs;
      // A view's lone call reads as the metric's own formula, not as its title again.
      const term = traced.term.kind === "overall" ? traced.term.term : traced.term;
      if (!only || traced.refs.length > 1 || term.kind !== "metric")
        return { key, title, ...traced };
      const { formula, windows, org_context, children } = only;
      return {
        key,
        title,
        term: formula,
        refs: children,
        ...(windows && { windows }),
        ...(org_context && { org_context }),
      };
    });
}

export function caliberOf(g: CheckedGraph, meta?: ExecutionMeta): Caliber {
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const aggregated = new Map<string, boolean>();
  /** Whether rows reaching `c` were already summarized by this graph. */
  function summarized(c: CheckedNode): boolean {
    const known = aggregated.get(c.node.id);
    if (known !== undefined) return known;
    const result =
      c.node.op === "aggregate" ||
      c.node.op === "survey_summarize" ||
      (c.alias_of ? [c.alias_of] : nodeInputs(c.node)).some((id) => summarized(byId.get(id)!));
    aggregated.set(c.node.id, result);
    return result;
  }
  const caliber: Caliber = {
    scope: [],
    filters: [],
    anchors: [],
    sources: [],
    tracking: [],
    gates: [],
  };
  const conjuncts = (expr: Expr): Expr[] =>
    expr.kind === "binary" && expr.op === "and"
      ? [...conjuncts(expr.left), ...conjuncts(expr.right)]
      : [expr];
  for (const c of g.nodes) {
    const node = c.node;
    const src = c.scan?.source;
    const scope = plainScope(src ? [src.columns] : c.input_types.map((t) => t.columns));
    if (src && "time" in node) {
      if (src.role !== "entity_survival") {
        caliber.sources.push(src.title);
        if (node.time.mode !== "all_history")
          caliber.anchors.push({ source: src.title, binding: node.time, grain: src.time_grain });
      }
      for (const expr of src.default_predicate ? conjuncts(src.default_predicate) : [])
        caliber.scope.push({ expr, scope });
      if (c.scan?.rls.kind === "scoped")
        caliber.gates.push({ kind: "viewer_scope", rls: c.scan.rls });
    }
    if (node.op === "filter") {
      const stage = c.type.layer === "cohort" && summarized(c) ? "result" : "population";
      for (const expr of conjuncts(node.predicate)) caliber.filters.push({ stage, expr, scope });
    }
    if (node.op === "survey_summarize") {
      for (const expr of node.where ? conjuncts(node.where) : [])
        caliber.filters.push({ stage: "population", expr, scope });
      caliber.gates.push({ kind: "anonymous", k: c.scan!.k_anonymity });
    }
    if (node.op === "dedupe") {
      const entity = node.partition_by.every((col) => {
        const cls = own(c.input_types[0]!.columns, col)?.identity?.class;
        return cls === "entity_key" || cls === "join_only_pseudonym";
      });
      caliber.tracking.push({ kind: "dedupe", columns: node.partition_by, entity, scope });
    }
    if (node.op === "attach_survival")
      caliber.tracking.push({ kind: "survival", source: src!.title });
    if (
      (node.op === "join" || node.op === "attach_survival") &&
      node.horizon_guard?.policy === "exclude_immature"
    ) {
      const { amount, unit } = node.horizon_guard;
      caliber.tracking.push({ kind: "horizon", amount, unit });
    }
    if (node.op === "window") caliber.tracking.push({ kind: "window", node, scope });
  }
  const { gates } = g.suppression;
  const thresholds = (enforced: SuppressionGate[]) =>
    [...new Set(enforced.map((gate) => gate.k))].sort((a, b) => a - b);
  const dropping = thresholds(gates.filter((gate) => gate.having_min_support));
  if (dropping.length) caliber.gates.push({ kind: "min_support", thresholds: dropping });
  const out = g.output.type;
  if (out.layer === "cohort" && out.suppression_flags.length)
    caliber.gates.push({
      kind: "suppressed",
      thresholds: thresholds(gates.filter((gate) => gate.masked_columns.length)),
      ...(meta && { cells: meta.suppressed_cell_count }),
    });
  for (const { node } of g.nodes) {
    if (node.op !== "join" && node.op !== "attach_survival") continue;
    if (node.horizon_guard?.policy !== "exclude_immature") continue;
    const { amount, unit } = node.horizon_guard;
    caliber.gates.push({
      kind: "censored",
      node_id: node.id,
      k: gates.find((gate) => gate.node_id === node.id)?.k ?? 0,
      amount,
      unit,
      ...(meta && { excluded: meta.censored_counts.filter((x) => x.node_id === node.id) }),
    });
  }
  return caliber;
}
