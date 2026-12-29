import type { MetricSql, SqlBlock } from "../protocol/metric_sql.ts";
import { canonical, type OrderSpec } from "../protocol/schema_primitives.ts";
import { own, type ScalarType } from "../protocol/types.ts";
import { entityKey } from "./catalog.ts";
import type { CheckedGraph, CheckedNode, ScanPlan } from "./check_context.ts";
import { isClock } from "./expr_check.ts";
import {
  type Expr,
  exprColumns,
  exprScalar,
  nodeInputs,
  renameNodeRefs,
  type AggregateNode,
  type DeriveNode,
  type SurveySummarizeNode,
  type AttachSurvivalNode,
  type JoinNode,
  type UnionNode,
  type WindowNode,
} from "./ir.ts";
import { and, date, extreme, literal, ReferenceExpr, shift, type Scope } from "./reference_expr.ts";
import { hidden, masked, protectedAggregate, windowProtection } from "./reference_protection.ts";
import {
  declaredOrder,
  dedupeOrder,
  flagsOf,
  fullJoinKeys,
  groupsByClock,
  horizonEnd,
  joinEquality,
  limitOrder,
  orderColumnSql,
  publishedOrder,
  quoteIdent,
  windowFrame,
} from "./sql_semantics.ts";
import { horizonWatermark, type ClockPoint, type TimeBinding, type TimeExpr } from "./temporal.ts";
import type { RelationType } from "./types.ts";

const BARE_IDENT = /^[a-z_][a-z0-9_]*$/;
export const RESERVED_IDENT = new Set([
  "all",
  "analyse",
  "analyze",
  "and",
  "any",
  "array",
  "as",
  "asc",
  "asymmetric",
  "both",
  "case",
  "cast",
  "check",
  "collate",
  "column",
  "constraint",
  "create",
  "default",
  "deferrable",
  "desc",
  "describe",
  "distinct",
  "do",
  "else",
  "end",
  "except",
  "false",
  "fetch",
  "for",
  "foreign",
  "from",
  "group",
  "having",
  "in",
  "initially",
  "intersect",
  "into",
  "lambda",
  "lateral",
  "leading",
  "limit",
  "not",
  "null",
  "offset",
  "on",
  "only",
  "or",
  "order",
  "pivot",
  "pivot_longer",
  "pivot_wider",
  "placing",
  "primary",
  "qualify",
  "references",
  "returning",
  "select",
  "show",
  "some",
  "summarize",
  "symmetric",
  "table",
  "then",
  "to",
  "trailing",
  "true",
  "union",
  "unique",
  "unpivot",
  "using",
  "variadic",
  "when",
  "where",
  "window",
  "with",
]);
const EXTRA_KEYWORDS = new Set([
  "alter",
  "between",
  "bigint",
  "boolean",
  "by",
  "char",
  "cross",
  "current",
  "current_date",
  "current_time",
  "current_timestamp",
  "current_user",
  "date",
  "day",
  "decimal",
  "delete",
  "div",
  "double",
  "drop",
  "exclude",
  "exists",
  "explain",
  "extract",
  "filter",
  "float",
  "following",
  "full",
  "glob",
  "grant",
  "groups",
  "hour",
  "ilike",
  "index",
  "inner",
  "insert",
  "int",
  "integer",
  "interval",
  "is",
  "isnull",
  "join",
  "left",
  "like",
  "map",
  "merge",
  "minute",
  "mod",
  "month",
  "natural",
  "notnull",
  "nulls",
  "numeric",
  "outer",
  "over",
  "partition",
  "position",
  "preceding",
  "range",
  "recursive",
  "regexp",
  "replace",
  "right",
  "rlike",
  "row",
  "rows",
  "second",
  "session_user",
  "set",
  "similar",
  "smallint",
  "struct",
  "time",
  "timestamp",
  "unbounded",
  "update",
  "user",
  "values",
  "varchar",
  "within",
  "xor",
  "year",
]);
/** Leave plain lowercase snake_case unquoted so SQL stays readable and portable across engines. */
const q = (name: string) =>
  BARE_IDENT.test(name) && !RESERVED_IDENT.has(name) && !EXTRA_KEYWORDS.has(name)
    ? name
    : quoteIdent(name);

type Graph = Pick<CheckedGraph, "nodes" | "output" | "param_defs" | "params"> & {
  viewer: Pick<CheckedGraph["viewer"], "mode">;
};
interface Binding {
  point: ClockPoint;
  context?: string;
  clockContext?: string;
  watermarks?: Record<string, string>;
  canOpenMetric?: (id: string, version: string) => boolean;
}

const ref = (alias: string, name: string) => `${alias}.${q(name)}`;
const named = (value: string, name: string) => `${value} AS ${q(name)}`;
const comment = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
const project = (cols: string[], from: string, indent = "") => {
  const values = cols.length ? cols : ["1 AS _row"];
  return `${indent}SELECT ${values.join(`,\n${indent}       `)}\n${indent}FROM ${from}`;
};
const orderBy = (order: OrderSpec[], rel: RelationType, col: (name: string) => string) => {
  const keys = order
    .filter((o) => !isClock(o.column))
    .map((o) => orderColumnSql(col(o.column), own(rel.columns, o.column), o.direction, literal));
  return keys.length ? `ORDER BY ${keys.join(", ")}` : "";
};
const partition = (by: string[], s: Scope) => {
  const keys = by.filter((n) => !isClock(n)).map(s.col);
  return keys.length ? `PARTITION BY ${keys.join(", ")}` : "";
};

function alloc(used: Set<string>, base: string) {
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}_${i}`;
  used.add(name.toLowerCase());
  return name;
}

interface FusedScan {
  scan: CheckedNode;
  predicates: Expr[];
}

function sameRelativeOrder(subset: readonly string[], superset: readonly string[]): boolean {
  let cursor = 0;
  for (const name of subset) {
    const at = superset.indexOf(name, cursor);
    if (at < 0) return false;
    cursor = at + 1;
  }
  return true;
}

/** Render consumers first. Every column reference adds one demand to the producing step, so a
 * shared input sees all its consumers before its projection is chosen. */
class Renderer {
  private readonly live = new Map<string, Set<string>>();
  private readonly names = new Map<string, string>();
  private readonly x: ReferenceExpr;
  private readonly byId: Map<string, CheckedNode>;
  private readonly alias = new Map<string, string>();
  private readonly canon = new Map<string, string>();
  private readonly members = new Map<string, CheckedNode[]>();
  private readonly fusedScan = new Map<string, FusedScan>();
  private readonly aggScan = new Map<string, FusedScan>();
  private readonly fusedJoin = new Map<string, CheckedNode>();
  private readonly fusedInto = new Set<string>();
  private readonly reachable = new Set<string>();
  private readonly output: string;
  private readonly outputOrder: OrderSpec[];

  constructor(
    private readonly graph: Graph,
    private readonly binding: Binding,
  ) {
    this.x = new ReferenceExpr(binding.point, graph.param_defs, graph.params);
    this.byId = new Map(graph.nodes.map((c) => [c.node.id, c]));
    for (const c of graph.nodes.toReversed()) {
      if (c.alias_of) this.alias.set(c.alias_of, this.alias.get(c.node.id) ?? c.node.id);
    }
    const rawOutput = graph.nodes.find(
      (c) => (this.alias.get(c.node.id) ?? c.node.id) === graph.output.node.id && !c.alias_of,
    )!.node.id;
    const outRel = graph.output.type;
    this.outputOrder = outRel.unique_keys.some((key) => !key.length)
      ? []
      : (publishedOrder(graph.output, this.byId) ??
        Object.keys(outRel.columns).map((column): OrderSpec => ({ column, direction: "asc" })));

    this.output = this.plan(rawOutput);

    const used = new Set(
      graph.nodes.flatMap((c) => (c.scan ? [c.scan.source.id.toLowerCase()] : [])),
    );
    for (const c of graph.nodes) {
      const id = c.node.id;
      if (this.canon.get(id) !== id || !this.reachable.has(id) || this.fusedInto.has(id)) continue;
      this.live.set(id, new Set());
      if (id !== this.output) this.names.set(id, q(alloc(used, this.alias.get(id) ?? id)));
    }
    this.live.set(this.output, new Set(Object.keys(graph.output.type.columns)));
  }

  private resolve(id: string): string {
    const next = this.canon.get(id);
    if (!next || next === id) return id;
    const root = this.resolve(next);
    this.canon.set(id, root);
    return root;
  }

  private horizonKey(c: CheckedNode, n: JoinNode | AttachSurvivalNode) {
    const guard = n.horizon_guard;
    if (!guard) return undefined;
    const watermark = this.binding.watermarks
      ? horizonWatermark(
          n.op === "join" ? c.input_types[1]!.sources : [c.scan!.source.id],
          this.binding.watermarks,
        )
      : c.join?.horizon?.watermark;
    return { ...guard, watermark, flag: c.join?.horizon?.flag };
  }

  private cseKey(c: CheckedNode): unknown {
    const {
      id: _id,
      label: _label,
      ...body
    } = renameNodeRefs(c.node, (ref) => this.resolve(ref), false);
    const n = c.node;
    return {
      body,
      clocked: c.type.clocked,
      suppression: c.suppression,
      row_flags: c.type.layer === "cohort" ? c.type.row_suppression_flags : undefined,
      cols: Object.entries(c.type.columns).map(([k, v]) => [
        k,
        v.scalar,
        v.suppression_flags,
        v.ordered_values,
      ]),
      ...(c.scan && {
        projected: c.scan.projected.map((p) => p.name),
        default_predicate: c.scan.source.default_predicate,
      }),
      ...((n.op === "aggregate" || n.op === "survey_summarize") && {
        groups_by_clock: groupsByClock(c),
      }),
      ...((n.op === "join" || n.op === "attach_survival") && {
        eq: joinEquality(c, n.op === "join" ? n.join_type : "left"),
        horizon: this.horizonKey(c, n),
        right_columns: c.join!.right_columns,
        right_flags: c.join!.right_flags,
      }),
      ...(n.op === "union" && { union_flags: c.union_flags }),
      ...(n.op === "dedupe" && { order: dedupeOrder(n) }),
      ...(n.op === "window" && { window_flags: c.window_flags }),
      ...(n.op === "sort_limit" && { order: n.limit ? limitOrder(c, n.order_by) : n.order_by }),
    };
  }

  private countRefs(root: string): Map<string, number> {
    const refs = new Map<string, number>();
    const visited = new Set<string>();
    const visit = (id: string) => {
      const target = this.resolve(id);
      if (visited.has(target)) return;
      visited.add(target);
      const c = this.byId.get(target)!;
      for (const inp of nodeInputs(c.node)) {
        const dep = this.resolve(inp);
        refs.set(dep, (refs.get(dep) ?? 0) + 1);
        visit(dep);
      }
    };
    visit(root);
    return refs;
  }

  private forwardNode(from: string, to: string) {
    this.canon.set(from, to);
    const moved = this.members.get(from);
    if (moved) {
      this.members.get(to)!.push(...moved);
      this.members.delete(from);
    }
    if (!this.alias.has(to) && this.alias.has(from)) this.alias.set(to, this.alias.get(from)!);
  }

  private absorb(input: string, into: string) {
    this.fusedInto.add(input);
    const prev = this.members.get(input);
    if (prev) {
      prev.push(...this.members.get(into)!);
      this.members.set(into, prev);
      this.members.delete(input);
    }
  }

  private canFuseJoinDerive(d: CheckedNode, j: CheckedNode): boolean {
    if (d.node.op !== "derive" || j.node.op !== "join") return false;
    if (j.node.join_type === "semi" || j.node.join_type === "anti") return false;
    const horizonFlag = j.join?.horizon?.flag;
    const fullKeys = fullJoinKeys(j.node.join_type === "full" ? j.node.on : [], false);
    const fullUse = new Map<string, number>();
    for (const key of fullKeys.keys())
      if (Object.hasOwn(d.type.columns, key) && !own(d.node.columns, key)) fullUse.set(key, 1);
    for (const [name, col] of Object.entries(d.node.columns)) {
      const cols = [
        ...exprColumns(col.expr),
        ...(own(d.type.columns, name)?.suppression_flags ?? []),
      ];
      for (const dep of cols) {
        if (horizonFlag && dep === horizonFlag) return false;
        if (fullKeys.has(dep)) {
          const count = (fullUse.get(dep) ?? 0) + 1;
          if (count > 1) return false;
          fullUse.set(dep, count);
        }
      }
    }
    return true;
  }

  /** Pass 1: conservative structural CSE. Pass 2: pure-subset select & un-limited sort elision.
   * Pass 3: single-consumer scan/filter/aggregate and join/derive fusion. */
  private plan(rawOutput: string): string {
    const seen = new Map<string, string>();
    for (const c of this.graph.nodes) {
      const id = c.node.id;
      if (c.alias_of) {
        const target = this.resolve(c.alias_of);
        this.canon.set(id, target);
        this.members.get(target)!.push(c);
        continue;
      }
      const key = canonical(this.cseKey(c));
      const existing = seen.get(key);
      if (existing) {
        this.canon.set(id, existing);
        this.members.get(existing)!.push(c);
      } else {
        seen.set(key, id);
        this.canon.set(id, id);
        this.members.set(id, [c]);
      }
    }

    let output = this.resolve(rawOutput);
    // Elide un-limited sort_limit first so output settles before checking output-preserving select rules.
    for (const c of this.graph.nodes) {
      const id = c.node.id;
      if (this.canon.get(id) !== id) continue;
      const n = c.node;
      if (n.op !== "sort_limit" || n.limit) continue;
      const input = this.resolve(n.input);
      if (output === id && (this.countRefs(output).get(input) ?? 0) !== 1) continue;
      this.forwardNode(id, input);
      if (output === id) output = input;
    }
    for (const c of this.graph.nodes) {
      const id = c.node.id;
      if (this.canon.get(id) !== id) continue;
      const n = c.node;
      if (n.op !== "select") continue;
      const names = new Set<string>();
      const pure = n.columns.every((item) => {
        if ((item.as ?? item.column) !== item.column || names.has(item.column)) return false;
        names.add(item.column);
        return true;
      });
      if (!pure) continue;
      const input = this.resolve(n.input);
      if (output === id) {
        const producer = this.byId.get(input)!;
        const producedOrder =
          producer.node.op === "scan"
            ? producer.scan!.projected.map((p) => p.name)
            : Object.keys(producer.type.columns);
        if (
          (this.countRefs(output).get(input) ?? 0) !== 1 ||
          (producer.node.op === "union" && producer.node.mode === "distinct") ||
          !sameRelativeOrder(Object.keys(c.type.columns), producedOrder)
        )
          continue;
        this.forwardNode(id, input);
        output = input;
      } else {
        this.forwardNode(id, input);
      }
    }

    const markReachable = (id: string) => {
      const target = this.resolve(id);
      if (this.reachable.has(target)) return;
      this.reachable.add(target);
      for (const inp of nodeInputs(this.byId.get(target)!.node)) markReachable(inp);
    };
    markReachable(output);
    const refs = this.countRefs(output);

    const scanUpstream = (id: string): FusedScan | undefined => {
      const fused = this.fusedScan.get(id);
      if (fused) return fused;
      const node = this.byId.get(id)!;
      return node.node.op === "scan" ? { scan: node, predicates: [] } : undefined;
    };

    for (const c of this.graph.nodes) {
      const id = c.node.id;
      if (this.canon.get(id) !== id || !this.reachable.has(id)) continue;
      const n = c.node;
      if (n.op === "filter") {
        const input = this.resolve(n.input);
        const upstream = scanUpstream(input);
        if (upstream && (refs.get(input) ?? 0) === 1 && input !== output) {
          upstream.predicates.push(n.predicate);
          this.fusedScan.set(id, upstream);
          this.fusedScan.delete(input);
          this.absorb(input, id);
        }
      } else if (n.op === "aggregate") {
        const input = this.resolve(n.input);
        const upstream = scanUpstream(input);
        if (upstream && (refs.get(input) ?? 0) === 1 && input !== output) {
          this.aggScan.set(id, upstream);
          this.fusedScan.delete(input);
          this.absorb(input, id);
        }
      } else if (n.op === "derive") {
        const input = this.resolve(n.input);
        const upstream = this.byId.get(input)!;
        if (
          (refs.get(input) ?? 0) === 1 &&
          input !== output &&
          this.canFuseJoinDerive(c, upstream)
        ) {
          this.fusedJoin.set(id, upstream);
          this.absorb(input, id);
        }
      }
    }
    return output;
  }

  private scope(id: string, alias = "i"): Scope {
    const target = this.resolve(id);
    const rel = this.byId.get(target)!.type;
    return {
      col: (name) => {
        const constant = this.x.clock(name);
        if (constant) return constant;
        this.live.get(target)!.add(name);
        return ref(alias, name);
      },
      scalar: (name) => own(rel.columns, name)?.scalar,
      ordered: declaredOrder(rel.columns),
    };
  }

  private raw(plan: ScanPlan, alias: string): Scope {
    const allowed = new Set(plan.projected.map((p) => p.name));
    const columns = plan.source.columns;
    return {
      col: (name) => {
        const clock = this.x.clock(name);
        if (clock) return clock;
        if (!allowed.has(name)) throw new Error("Reference outside analysis projection");
        return ref(alias, name);
      },
      scalar: (name) => own(columns, name)?.scalar,
      ordered: declaredOrder(columns),
    };
  }

  private source(plan: ScanPlan, b: TimeBinding, pad: string, predicates: readonly Expr[] = []) {
    const { source: src } = plan;
    const g = src.time_grain;
    const raw = this.raw(plan, "s");
    const truncate = (sql: string) =>
      g === "wave" || g === "day" ? sql : `DATE_TRUNC('${g}', ${sql})`;
    const observed = (s: Scope) => {
      const col = s.col(src.time_column);
      return truncate(s.scalar(src.time_column) === "date" ? col : `CAST(${col} AS DATE)`);
    };
    const edge = (t: TimeExpr, side: "start" | "end") => this.x.edge(t, raw, side, g).text;
    const defaults = (s: Scope) =>
      src.default_predicate ? [this.x.expr(src.default_predicate, s)] : [];
    const where: string[] = [];
    if (b.mode === "at") {
      const end = edge(b.point, "end");
      const start = g === "wave" ? edge(b.point, "start") : end;
      where.push(`${observed(raw)} ${start === end ? `= ${end}` : `BETWEEN ${start} AND ${end}`}`);
    } else if (b.mode === "during") {
      const { from, to } = b;
      const year =
        g !== "week" &&
        from.kind === "start_of_year" &&
        to.kind === "end_of_year" &&
        from.of.kind === "param_ref" &&
        to.of.kind === "param_ref" &&
        from.of.param === to.of.param &&
        this.x.defs.get(from.of.param)?.type === "year" &&
        from.of.param;
      where.push(
        year
          ? `EXTRACT(YEAR FROM ${raw.col(src.time_column)}) = ${this.x.expr({ kind: "param", name: year }, raw).text}`
          : `${observed(raw)} BETWEEN ${edge(from, "start")} AND ${edge(to, "end")}`,
      );
    } else if (b.mode === "latest_on_or_before") {
      const sub = this.raw(plan, "prior");
      const inner = observed(sub);
      const conditions = [`${inner} <= ${edge(b.point, "end")}`, ...defaults(sub)];
      where.push(
        `${observed(raw)} = (\n${pad}  SELECT MAX(${inner})\n${pad}  FROM ${q(src.id)} AS prior\n${pad}  WHERE ${and(conditions, `${pad}    `)}\n${pad})`,
      );
    }
    const tests = [...where, ...defaults(raw)];
    for (const predicate of predicates) tests.push(this.x.expr(predicate, raw, pad));
    return `${q(src.id)} AS s${tests.length ? `\n${pad}WHERE ${and(tests, `${pad}  `)}` : ""}`;
  }

  private scan(
    plan: ScanPlan,
    b: TimeBinding,
    selected: readonly string[],
    pad: string,
    predicates: readonly Expr[] = [],
  ) {
    const cols = selected.map((name) => ref("s", name));
    return project(cols, this.source(plan, b, pad, predicates), pad);
  }

  private surveyInput(plan: ScanPlan, n: SurveySummarizeNode, pad: string) {
    const raw = this.raw(plan, "s");
    const derived = n.answer_derive;
    const predicates = n.where ? [n.where] : [];
    if (!derived || !Object.keys(derived).length)
      return { scope: raw, from: () => this.source(plan, n.time, pad, predicates) };
    const needed = new Set<string>();
    const scope: Scope = {
      ...raw,
      col: (name) => {
        const clock = this.x.clock(name);
        if (clock) return clock;
        needed.add(name);
        return ref("s", name);
      },
      scalar: (name): ScalarType | undefined => {
        const d = own(derived, name);
        if (!d) return raw.scalar(name);
        const t = exprScalar(d.expr, raw.scalar, this.x.defs);
        return t === "null" ? undefined : t;
      },
    };
    // Only after the measures and their support predicates have requested all their inputs.
    const from = () => {
      const inside = `${pad}  `;
      const answers = [...needed].map((name) => {
        const d = own(derived, name);
        return d ? named(this.x.expr(d.expr, raw, `${inside}       `).text, name) : raw.col(name);
      });
      const source = this.source(plan, n.time, inside, predicates);
      return `(\n${project(answers, source, inside)}\n${pad}) AS s`;
    };
    return { scope, from };
  }

  private aggregate(
    c: CheckedNode,
    n: AggregateNode | SurveySummarizeNode,
    names: string[],
    pad: string,
  ) {
    const inline = n.op === "aggregate" ? this.aggScan.get(c.node.id) : undefined;
    const { scope: s, from } =
      n.op === "survey_summarize"
        ? this.surveyInput(c.scan!, n, pad)
        : inline
          ? {
              scope: this.raw(inline.scan.scan!, "s"),
              from: () =>
                this.source(
                  inline.scan.scan!,
                  (inline.scan.node as { time: TimeBinding }).time,
                  pad,
                  inline.predicates,
                ),
            }
          : {
              scope: this.scope(n.input),
              from: () => `${this.names.get(this.resolve(n.input))} AS i`,
            };
    const keys = new Map(
      n.group_by
        .filter((k) => !isClock(k))
        .map((k) => [
          k,
          masked(s.col(k), own(c.input_types[0]?.columns ?? {}, k)?.suppression_flags, s),
        ]),
    );
    const cols = names.map((name) => {
      const key = keys.get(name);
      if (key) return key === s.col(name) ? key : named(key, name);
      return named(
        protectedAggregate(c, name, own(n.measures, name), s, this.x, `${pad}       `),
        name,
      );
    });
    // Even when the consumer only counts rows, an ungrouped aggregate must still produce one.
    if (!cols.length && !keys.size) cols.push("COUNT(*) AS _row");
    const having: string[] = [];
    if (!keys.size && groupsByClock(c)) having.push("COUNT(*) > 0");
    const min = c.suppression?.min_support;
    if (min) having.push(`COUNT(DISTINCT ${s.col(min.key)}) >= ${min.k}`);
    return [
      project(cols, from(), pad),
      ...(keys.size ? [`${pad}GROUP BY ${[...keys.values()].join(", ")}`] : []),
      ...(having.length ? [`${pad}HAVING ${and(having)}`] : []),
    ].join("\n");
  }

  private join(
    c: CheckedNode,
    n: JoinNode | AttachSurvivalNode,
    names: string[],
    pad: string,
    derive?: { node: CheckedNode; spec: DeriveNode },
  ) {
    const plan = c.join!;
    const left = this.resolve(n.op === "join" ? n.left : n.input);
    const type = n.op === "join" ? n.join_type : "left";
    const keys =
      n.op === "join"
        ? n.on
        : [{ left: n.entity_col, right: entityKey(c.scan!.source)! }, ...(n.extra_on ?? [])];
    const l = this.scope(left, "l");
    const survival = new Set<string>();
    const rightId = n.op === "join" ? this.resolve(n.right) : undefined;
    const right =
      n.op === "join"
        ? this.scope(rightId!, "r").col
        : (name: string) => {
            survival.add(name);
            return ref("r", name);
          };
    const pairs = fullJoinKeys(type === "full" ? keys : [], false);
    const sourced = new Map(
      [...plan.right_columns, ...plan.right_flags].map((p) => [p.to, p.from]),
    );
    const conditions = keys.map(
      (p) => `${l.col(p.left)} ${joinEquality(c, type)} ${right(p.right)}`,
    );
    const guard = n.horizon_guard;
    const mature = () => {
      const point = this.x.observation.date;
      const watermark = this.binding.watermarks
        ? horizonWatermark(
            n.op === "join" ? c.input_types[1]!.sources : [c.scan!.source.id],
            this.binding.watermarks,
          )
        : plan.horizon?.watermark;
      const end = horizonEnd(date(point), watermark, date, point);
      return `COALESCE(${shift(l.col(guard!.anchor_col), guard!.amount, guard!.unit)} <= ${end}, FALSE)`;
    };
    const joinValue = (name: string) => {
      if (name === plan.horizon?.flag) return mature();
      const other = pairs.get(name);
      if (other) return `COALESCE(${l.col(name)}, ${right(other)})`;
      const src = sourced.get(name);
      return src ? right(src) : l.col(name);
    };
    const jScope: Scope = {
      col: (name) => this.x.clock(name) ?? joinValue(name),
      scalar: (name) => own(c.type.columns, name)?.scalar,
      ordered: declaredOrder(c.type.columns),
    };
    const cols = names.map((name) => {
      const d = derive && own(derive.spec.columns, name);
      if (d)
        return named(
          masked(
            this.x.expr(d.expr, jScope, `${pad}       `).text,
            own(derive.node.type.columns, name)?.suppression_flags,
            jScope,
          ),
          name,
        );
      const value = joinValue(name);
      return value === ref("l", name) || value === ref("r", name) ? value : named(value, name);
    });
    let from = `${this.names.get(left)} AS l`;
    if (guard?.policy === "exclude_immature") {
      const test = mature();
      const required = [...this.live.get(left)!].map(l.col);
      from = `(\n${project(required, from, `${pad}  `)}\n${pad}  WHERE ${test}\n${pad}) AS l`;
    }
    const sql = project(cols, from, pad);
    const other =
      n.op === "join"
        ? this.names.get(rightId!)
        : `(\n${this.scan(
            c.scan!,
            n.time,
            c.scan!.projected.filter((p) => survival.has(p.name)).map((p) => p.name),
            `${pad}  `,
          )}\n${pad})`;
    if (type === "semi" || type === "anti") {
      const input = c.input_types[1]!;
      if (input.layer === "cohort" && input.row_suppression_flags.length) {
        const flags = hidden(input.row_suppression_flags, { ...l, col: right });
        conditions.push(`NOT (${flags})`);
      }
      return `${sql}\n${pad}WHERE ${type === "anti" ? "NOT " : ""}EXISTS (SELECT 1 FROM ${other} AS r WHERE ${conditions.join(" AND ") || "TRUE"})`;
    }
    const op = type === "left" ? "LEFT JOIN" : type === "full" ? "FULL OUTER JOIN" : "INNER JOIN";
    return `${sql}\n${pad}${op} ${other} AS r\n${pad}  ON ${conditions.join(" AND ") || "TRUE"}`;
  }

  private union(c: CheckedNode, n: UnionNode, names: string[], pad: string) {
    const distinct = n.mode === "distinct";
    const flags = (c.union_flags ?? []).filter((f) => names.includes(f.name));
    const visible = Object.keys(c.type.columns).filter((name) => distinct || names.includes(name));
    const fold = distinct && flags.length > 0;
    const inside = fold ? `${pad}  ` : pad;
    const branches = n.inputs
      .map((id, i) => {
        const target = this.resolve(id);
        const s = this.scope(target);
        const cols = visible.map(s.col);
        for (const flag of flags)
          cols.push(named(flag.branches[i]!.map(s.col).join(" OR ") || "FALSE", flag.name));
        return project(cols, `${this.names.get(target)} AS i`, inside);
      })
      .join(`\n${inside}UNION${!distinct || fold ? " ALL" : ""}\n`);
    if (!fold) return branches;
    const keys = visible.map((name) => ref("u", name));
    const cols = [
      ...keys,
      ...flags.map((f) => {
        const value = ref("u", f.name);
        return named(
          `CASE WHEN MAX(CASE WHEN ${value} THEN 1 ELSE 0 END) = 1 THEN TRUE WHEN COUNT(${value}) < COUNT(*) THEN NULL ELSE FALSE END`,
          f.name,
        );
      }),
    ];
    return `${project(cols, `(\n${branches}\n${pad}) AS u`, pad)}\n${pad}GROUP BY ${keys.join(", ")}`;
  }

  private window(c: CheckedNode, n: WindowNode, names: string[], s: Scope) {
    const part = partition(n.partition_by, s);
    const order = orderBy(n.order_by, c.input_types[0]!, s.col);
    const flags = new Map(Object.entries(c.window_flags ?? {}).map(([name, f]) => [f.name, name]));
    return names.map((key) => {
      const name = flags.get(key) ?? key;
      const w = own(n.functions, name);
      if (!w) return s.col(key);
      const over = ` OVER (${[part, order, windowFrame(w).trim()].filter(Boolean).join(" ")})`;
      const copy = (arg: string) =>
        `${w.fn.toUpperCase()}(${arg}${w.fn === "lag" || w.fn === "lead" ? `, ${w.offset ?? 1}` : ""})`;
      const { row, test } = windowProtection(c, name, w.fn, s, part, over, copy);
      if (name !== key) return named(`(${test})`, key);
      const col = w.column ? s.col(w.column) : w.fn === "count" ? "*" : "";
      const value =
        w.fn === "min" || w.fn === "max"
          ? extreme(w.fn, col, s.ordered(w.column!), over)
          : copy(col) + over;
      return named(
        masked(test ? `CASE WHEN ${test} THEN NULL ELSE ${value} END` : value, row, s),
        key,
      );
    });
  }

  private node(c: CheckedNode, pad: string) {
    const n = c.node;
    const live = this.live.get(n.id)!;
    const names = [...Object.keys(c.type.columns), ...flagsOf(c.type)].filter((k) => live.has(k));
    const fused = this.fusedScan.get(n.id);
    if (fused)
      return this.scan(
        fused.scan.scan!,
        (fused.scan.node as { time: TimeBinding }).time,
        names,
        pad,
        fused.predicates,
      );
    const joined = this.fusedJoin.get(n.id);
    if (joined && n.op === "derive")
      return this.join(joined, joined.node as JoinNode, names, pad, { node: c, spec: n });
    switch (n.op) {
      case "scan":
        return this.scan(c.scan!, n.time, names, pad);
      case "survey_summarize":
      case "aggregate":
        return this.aggregate(c, n, names, pad);
      case "join":
      case "attach_survival":
        return this.join(c, n, names, pad);
      case "union":
        return this.union(c, n, names, pad);
      case "call":
        return;
    }
    const s = this.scope(n.input);
    const from = `${this.names.get(this.resolve(n.input))} AS i`;
    const select = (cols: string[]) => project(cols, from, pad);
    switch (n.op) {
      case "filter":
        return `${select(names.map(s.col))}\n${pad}WHERE ${this.x.expr(n.predicate, s, pad).text}`;
      case "select": {
        const items = new Map(n.columns.map((item) => [item.as ?? item.column, item.column]));
        return select(
          names.map((name) => {
            const source = items.get(name) ?? name;
            const value = s.col(source);
            return source === name ? value : named(value, name);
          }),
        );
      }
      case "derive":
        return select(
          names.map((name) => {
            const d = own(n.columns, name);
            return d
              ? named(
                  masked(
                    this.x.expr(d.expr, s, `${pad}       `).text,
                    own(c.type.columns, name)?.suppression_flags,
                    s,
                  ),
                  name,
                )
              : s.col(name);
          }),
        );
      case "window":
        return select(this.window(c, n, names, s));
      case "dedupe": {
        const by = partition(n.partition_by, s);
        const order = orderBy(dedupeOrder(n), c.input_types[0]!, s.col);
        const rn = alloc(new Set(names.map((name) => name.toLowerCase())), "_rn");
        const rank = named(`ROW_NUMBER() OVER (${[by, order].filter(Boolean).join(" ")})`, rn);
        const inner = project([...names.map(s.col), rank], from, `${pad}  `);
        return `${project(
          names.map((k) => ref("d", k)),
          `(\n${inner}\n${pad}) AS d`,
          pad,
        )}\n${pad}WHERE ${ref("d", rn)} = 1`;
      }
      case "sort_limit": {
        const order = n.limit ? limitOrder(c, n.order_by) : n.id === this.output ? [] : n.order_by;
        const sort = orderBy(order, c.input_types[0]!, s.col);
        return (
          select(names.map(s.col)) +
          (sort ? `\n${pad}${sort}` : "") +
          (n.limit ? `\n${pad}LIMIT ${n.limit}` : "")
        );
      }
    }
  }

  /** Bind presentation to output names. LIMIT has its own order, which chooses membership. */
  private publication() {
    const { output } = this.graph;
    const rel = output.type;
    const c = this.byId.get(this.output)!;
    const n = c.node;
    const columns = Object.keys(rel.columns);
    const order = this.outputOrder;
    const sorted = orderBy(order, rel, q);
    const limited = n.op === "sort_limit" && n.limit;
    const inline = (name: string, flag: string) => {
      if (n.op === "derive" && own(n.columns, name)) return true;
      if (n.op === "window" && own(n.functions, name)) return true;
      const condition = c.suppression?.flags.find((f) => f.name === flag)?.condition;
      return (
        condition?.kind === "below_k" ||
        condition?.kind === "group_key" ||
        (condition?.kind === "any" && condition.parts.every((p) => p.kind === "below_k"))
      );
    };
    const scope = this.scope(this.output, "result");
    let gate = false;
    const projection = columns.map((name) => {
      const flags = own(rel.columns, name)?.suppression_flags?.filter((f) => !inline(name, f));
      if (!flags?.length) return scope.col(name);
      gate = true;
      return named(masked(scope.col(name), flags, scope), name);
    });
    const joined = this.fusedJoin.get(this.output);
    const aggInline = this.aggScan.get(this.output);
    const inputs: object[] = (joined ?? c).input_types.map((t) => t.columns);
    if (c.scan) inputs.push(c.scan.source.columns);
    if (aggInline) inputs.push(aggInline.scan.scan!.source.columns);
    const shadows = (name: string) => inputs.some((cols) => Object.hasOwn(cols, name));
    const ambiguous =
      order.some((o) => own(rel.columns, o.column)?.ordered_values?.length) ||
      (n.op === "select" && n.columns.some((x) => x.as && x.as !== x.column && shadows(x.as))) ||
      (n.op === "derive" && Object.keys(n.columns).some(shadows)) ||
      ((n.op === "aggregate" || n.op === "survey_summarize") &&
        Object.keys(n.measures).some(shadows)) ||
      ((c.join || joined) &&
        columns.some((key) => inputs.every((cols) => Object.hasOwn(cols, key))));
    const same = limited && sorted === orderBy(limitOrder(c, n.order_by), rel, q);
    const outer = gate || (!!sorted && (ambiguous || (limited && !same)));
    const sort = outer ? orderBy(order, rel, scope.col) : same ? "" : sorted;
    return {
      pad: outer ? "  " : "",
      finish: (body: string) =>
        (outer ? project(projection, `(\n${body}\n) AS result`) : body) +
        (sort ? `\n${sort}` : "") +
        ";",
    };
  }

  private blockSites(nodes: readonly CheckedNode[]): NonNullable<SqlBlock["sites"]> {
    const seen = new Set<string>();
    const out: NonNullable<SqlBlock["sites"]> = [];
    const add = (step: string, via?: string[]) => {
      const key = `${(via ?? []).join(".")}/${step}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ step, ...(via?.length && { via }) });
    };
    for (const c of nodes) {
      const path = c.origin?.call_path ?? [];
      for (let i = 0; i < path.length; i++) add(path[i]!, i ? path.slice(0, i) : undefined);
      add(c.origin?.authored_step ?? c.node.id, path.length ? path : undefined);
    }
    return out;
  }

  render(): MetricSql {
    const publication = this.publication();
    const emittedIds: string[] = [];
    for (const c of this.graph.nodes) {
      const id = c.node.id;
      if (this.canon.get(id) === id && this.reachable.has(id) && !this.fusedInto.has(id))
        emittedIds.push(id);
    }
    const sql = new Map<string, string>();
    for (const id of emittedIds.toReversed()) {
      const c = this.byId.get(id)!;
      const text = this.node(c, id === this.output ? publication.pad : "  ");
      if (text) sql.set(id, text);
    }
    const ownersOf = (id: string) => {
      let local = false;
      const calls = new Set<string>();
      for (const m of this.members.get(id) ?? []) {
        if (m.alias_of) continue;
        const call = m.origin?.call_path[0];
        if (call) calls.add(call);
        else local = true;
      }
      return { local, calls: [...calls] };
    };
    const exclusiveCalls = new Set(
      emittedIds.flatMap((id) => {
        if (!sql.has(id)) return [];
        const { local, calls } = ownersOf(id);
        return !local && calls.length === 1 ? [calls[0]!] : [];
      }),
    );
    const canOpen = (call: string) => {
      const { unit_id, version } = this.byId.get(call)!.callee!;
      return !!this.binding.canOpenMetric?.(unit_id, version);
    };
    const blocks: SqlBlock[] = [];
    const seenCalls = new Set<string>();
    for (const id of emittedIds) {
      const body = sql.get(id);
      if (!body) continue;
      const c = this.byId.get(id)!;
      const group = this.members.get(id) ?? [c];
      const sites = this.blockSites(group);
      const header: string[] = [];
      let metric: SqlBlock["metric"];
      if (!blocks.length && id !== this.output) header.push("WITH");
      const { local, calls } = ownersOf(id);
      const announce =
        !local && calls.length === 1
          ? !seenCalls.has(calls[0]!)
            ? calls[0]
            : undefined
          : (() => {
              const shared = calls.filter(
                (call) => !exclusiveCalls.has(call) && !seenCalls.has(call),
              );
              return shared.find(canOpen) ?? shared[0];
            })();
      if (announce) {
        seenCalls.add(announce);
        const { unit_id, version, title } = this.byId.get(announce)!.callee!;
        if (this.binding.canOpenMetric?.(unit_id, version)) {
          metric = { id: unit_id, version };
          header.push(`-- ${announce} · ${comment(title)} (${unit_id} v${comment(version)})`);
        } else header.push(`-- ${announce}`);
      }
      if (c.node.label) header.push(`-- ${comment(c.node.label)}`);
      const last = id === this.output;
      const next = blocks.length + 2 < sql.size;
      if (last) header.push(publication.finish(body));
      else header.push(`${this.names.get(id)} AS (\n${body}\n)${next ? "," : ""}`);
      blocks.push({ text: header.join("\n"), sites, ...(metric && { metric }) });
    }
    const missing = [...this.x.missing].sort().map((p) => `:${p}`);
    const context = [
      this.x.usedClock && this.binding.clockContext,
      this.binding.context,
      missing.length ? `需填写参数 ${missing.join("、")}` : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
    return { blocks, ...(context && { context }) };
  }
}

/** The checked graph supplies the resolved arguments, grouping and horizon watermarks. The point
 * belongs to the whole execution, which can have a different latest date than this metric. */
export function renderMetricSql(graph: Graph, binding: Binding): MetricSql {
  if (graph.viewer.mode !== "analysis")
    throw new Error("Only analysis definitions can be displayed");
  return new Renderer(graph, binding).render();
}
