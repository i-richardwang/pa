import type { MetricSql, SqlBlock } from "../protocol/metric_sql.ts";
import type { OrderSpec } from "../protocol/schema_primitives.ts";
import { own, type ScalarType } from "../protocol/types.ts";
import { entityKey } from "./catalog.ts";
import type { CheckedGraph, CheckedNode, ScanPlan } from "./check_context.ts";
import { isClock } from "./expr_check.ts";
import {
  type Expr,
  exprScalar,
  type AggregateNode,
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

/** Render consumers first. Every column reference adds one demand to the producing step, so a
 * shared input sees all its consumers before its projection is chosen. */
class Renderer {
  private readonly live = new Map<string, Set<string>>();
  private readonly names = new Map<string, string>();
  private readonly x: ReferenceExpr;
  private readonly byId: Map<string, CheckedNode>;
  private readonly output: string;
  private readonly alias = new Map<string, string>();
  constructor(
    private readonly graph: Graph,
    private readonly binding: Binding,
  ) {
    this.x = new ReferenceExpr(binding.point, graph.param_defs, graph.params);
    this.byId = new Map(graph.nodes.map((c) => [c.node.id, c]));
    const used = new Set(
      graph.nodes.flatMap((c) => (c.scan ? [c.scan.source.id.toLowerCase()] : [])),
    );
    for (const c of graph.nodes.toReversed()) {
      if (c.alias_of) this.alias.set(c.alias_of, this.alias.get(c.node.id) ?? c.node.id);
    }
    this.output = graph.nodes.find(
      (c) => (this.alias.get(c.node.id) ?? c.node.id) === graph.output.node.id && !c.alias_of,
    )!.node.id;
    for (const c of graph.nodes) {
      const id = c.node.id;
      this.live.set(id, new Set());
      if (!c.alias_of) this.names.set(id, q(alloc(used, this.alias.get(id) ?? id)));
    }
    for (const c of graph.nodes)
      if (c.alias_of) this.names.set(c.node.id, this.names.get(c.alias_of)!);
    this.live.set(graph.output.node.id, new Set(Object.keys(graph.output.type.columns)));
  }

  private scope(id: string, alias = "i"): Scope {
    const rel = this.byId.get(id)!.type;
    return {
      col: (name) => {
        const constant = this.x.clock(name);
        if (constant) return constant;
        this.live.get(id)!.add(name);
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

  private source(plan: ScanPlan, b: TimeBinding, pad: string, predicate?: Expr) {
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
    if (predicate) tests.push(this.x.expr(predicate, raw, pad));
    return `${q(src.id)} AS s${tests.length ? `\n${pad}WHERE ${and(tests, `${pad}  `)}` : ""}`;
  }

  private scan(plan: ScanPlan, b: TimeBinding, live: Set<string>, pad: string) {
    const cols = plan.projected.filter((p) => live.has(p.name)).map((p) => ref("s", p.name));
    return project(cols, this.source(plan, b, pad), pad);
  }

  private surveyInput(plan: ScanPlan, n: SurveySummarizeNode, pad: string) {
    const raw = this.raw(plan, "s");
    const derived = n.answer_derive;
    if (!derived || !Object.keys(derived).length)
      return { scope: raw, from: () => this.source(plan, n.time, pad, n.where) };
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
      const source = this.source(plan, n.time, inside, n.where);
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
    const { scope: s, from } =
      n.op === "survey_summarize"
        ? this.surveyInput(c.scan!, n, pad)
        : { scope: this.scope(n.input), from: () => `${this.names.get(n.input)} AS i` };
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

  private join(c: CheckedNode, n: JoinNode | AttachSurvivalNode, names: string[], pad: string) {
    const plan = c.join!;
    const left = n.op === "join" ? n.left : n.input;
    const type = n.op === "join" ? n.join_type : "left";
    const keys =
      n.op === "join"
        ? n.on
        : [{ left: n.entity_col, right: entityKey(c.scan!.source)! }, ...(n.extra_on ?? [])];
    const l = this.scope(left, "l");
    const survival = new Set<string>();
    const right =
      n.op === "join"
        ? this.scope(n.right, "r").col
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
    const cols = names.map((name) => {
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
        ? this.names.get(n.right)
        : `(\n${this.scan(c.scan!, n.time, survival, `${pad}  `)}\n${pad})`;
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
        const s = this.scope(id);
        const cols = visible.map(s.col);
        for (const flag of flags)
          cols.push(named(flag.branches[i]!.map(s.col).join(" OR ") || "FALSE", flag.name));
        return project(cols, `${this.names.get(id)} AS i`, inside);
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
    switch (n.op) {
      case "scan":
        return this.scan(c.scan!, n.time, live, pad);
      case "survey_summarize":
      case "aggregate":
        return this.aggregate(c, n, names, pad);
      case "join":
      case "attach_survival":
        return this.join(c, n, names, pad);
      case "union":
        return this.union(c, n, names, pad);
      case "call": {
        const input = this.live.get(c.alias_of!)!;
        for (const name of names) input.add(name);
        return;
      }
    }
    const s = this.scope(n.input);
    const from = `${this.names.get(n.input)} AS i`;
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
    const order = rel.unique_keys.some((key) => !key.length)
      ? []
      : (publishedOrder(output, this.byId) ??
        columns.map((column): OrderSpec => ({ column, direction: "asc" })));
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
    const scope = this.scope(output.node.id, "result");
    let gate = false;
    const projection = columns.map((name) => {
      const flags = own(rel.columns, name)?.suppression_flags?.filter((f) => !inline(name, f));
      if (!flags?.length) return scope.col(name);
      gate = true;
      return named(masked(scope.col(name), flags, scope), name);
    });
    const inputs: object[] = c.input_types.map((t) => t.columns);
    if (c.scan) inputs.push(c.scan.source.columns);
    const shadows = (name: string) => inputs.some((cols) => Object.hasOwn(cols, name));
    const ambiguous =
      order.some((o) => own(rel.columns, o.column)?.ordered_values?.length) ||
      (n.op === "select" && n.columns.some((x) => x.as && x.as !== x.column && shadows(x.as))) ||
      ((n.op === "aggregate" || n.op === "survey_summarize") &&
        Object.keys(n.measures).some(shadows)) ||
      (c.join && columns.some((key) => inputs.every((cols) => Object.hasOwn(cols, key))));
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

  render(): MetricSql {
    const publication = this.publication();
    const sql = new Map<string, string>();
    for (const c of this.graph.nodes.toReversed()) {
      const id = c.node.id;
      const text = this.node(c, id === this.output ? publication.pad : "  ");
      if (text) sql.set(id, text);
    }
    const blocks: SqlBlock[] = [];
    const seenCalls = new Set<string>();
    for (const c of this.graph.nodes) {
      const id = c.node.id;
      const body = sql.get(id);
      if (!body) continue;
      const path = c.origin?.call_path ?? [];
      const sites = path.map((step, i) => ({ step, ...(i && { via: path.slice(0, i) }) }));
      sites.push({ step: c.origin?.authored_step ?? id, ...(path.length && { via: path }) });
      const header: string[] = [];
      let metric: SqlBlock["metric"];
      if (!blocks.length && id !== this.output) header.push("WITH");
      const call = path[0];
      if (call && !seenCalls.has(call)) {
        seenCalls.add(call);
        const { unit_id, version, title } = this.byId.get(call)!.callee!;
        if (this.binding.canOpenMetric?.(unit_id, version)) {
          metric = { id: unit_id, version };
          header.push(`-- ${call} · ${comment(title)} (${unit_id} v${comment(version)})`);
        } else header.push(`-- ${call}`);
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
