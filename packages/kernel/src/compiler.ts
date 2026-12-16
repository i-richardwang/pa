import type {
  AggregateNode,
  DedupeNode,
  DeriveNode,
  Expr,
  FilterNode,
  JoinNode,
  MeasureSpec,
  OrderSpec,
  ParamDef,
  ScanNode,
  SelectNode,
  SortLimitNode,
  UnionNode,
  WindowNode,
} from "./ir.ts";
import { nodeInputs } from "./ir.ts";
import { paramValueToDate, pointToDate, pointToStartDate, type TimeExpr } from "./temporal.ts";
import {
  CLOCK_LABEL,
  CLOCK_POINT,
  exprScalar,
  SUPPORT_COUNT,
  type CheckedGraph,
  type CheckedNode,
  type RelationType,
} from "./type_checker.ts";
import type { OutputColumn, Scalar, ScalarType } from "./types.ts";

export const MATURITY_COLUMN = "__is_mature";
const CLOCK_CTE = "__clock_points";

export interface CompiledStatement {
  sql: string;
  params: Scalar[];
}

export interface CensorProbe extends CompiledStatement {
  node_id: string;
  amount: number;
  unit: "day" | "month" | "year";
}

export interface PluginStage {
  node_id: string;
  plugin_id: string;
  config: Record<string, unknown>;
  input: CompiledStatement;
  input_scalars: Record<string, ScalarType>;
  table: string;
  columns: { name: string; scalar: ScalarType }[];
  internal: { clock: boolean; support: boolean };
}

export interface CompiledPlan {
  main: CompiledStatement;
  censor_probes: CensorProbe[];
  plugin_stages: PluginStage[];
  output_columns: OutputColumn[];
  /** Output columns returned by `main`, including kernel-internal ones stripped by the gate. */
  select_columns: string[];
  output_scalars: Record<string, ScalarType>;
  support_threshold: number;
}

export const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const pluginTable = (nodeId: string) => `__plugin_${nodeId}`;
const guardCte = (nodeId: string) => `__guard_${nodeId}`;
const CLOCK_POINT_SAFE = quoteIdent(CLOCK_POINT);

const SQL_TYPES: Record<ScalarType, string> = {
  string: "VARCHAR",
  number: "DOUBLE",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP",
};
export const sqlType = (s: ScalarType) => SQL_TYPES[s];

class Builder {
  readonly params: Scalar[] = [];
  private saltIndex?: number;
  constructor(private readonly salt: string) {}
  bind(value: Scalar): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }
  saltRef(): string {
    if (this.saltIndex === undefined) {
      this.params.push(this.salt);
      this.saltIndex = this.params.length;
    }
    return `$${this.saltIndex}`;
  }
}

interface ExprScope {
  col: (name: string) => string;
  clock?: string;
  scalars: (name: string) => ScalarType | undefined;
}

const UNIT_FN = { day: "to_days", month: "to_months", year: "to_years" } as const;

class GraphCompiler {
  private readonly defs: Map<string, ParamDef>;
  private readonly byId: Map<string, CheckedNode>;
  constructor(
    private readonly g: CheckedGraph,
    private readonly b: Builder,
  ) {
    this.defs = new Map(g.param_defs.map((d) => [d.name, d]));
    this.byId = new Map(g.nodes.map((n) => [n.node.id, n]));
  }

  private paramSql(name: string, asTime: boolean, bound: "start" | "end" = "end"): string {
    const def = this.defs.get(name);
    const value = this.g.params[name];
    if (!def || value === undefined) throw new Error(`Unbound parameter ${name}`);
    if (def.type === "date" || def.type === "month" || (asTime && def.type === "year"))
      return `CAST(${this.b.bind(paramValueToDate(def.type, value, bound))} AS DATE)`;
    if (Array.isArray(value)) throw new Error(`List parameter ${name} used outside in_set`);
    return this.b.bind(value as Scalar);
  }

  time(t: TimeExpr, s: ExprScope, bound: "start" | "end" = "end"): string {
    switch (t.kind) {
      case "clock":
        if (!s.clock) throw new Error("Clock-relative time compiled without a clock");
        return s.clock;
      case "start_of_year":
        return `CAST(date_trunc('year', ${this.time(t.of, s, "end")}) AS DATE)`;
      case "end_of_year":
        return `make_date(year(${this.time(t.of, s, "end")}), 12, 31)`;
      case "start_of_month":
        return `CAST(date_trunc('month', ${this.time(t.of, s, "end")}) AS DATE)`;
      case "end_of_month":
        return `last_day(${this.time(t.of, s, "end")})`;
      case "shift":
      case "shift_event":
        return `CAST(${this.time(t.of, s, bound)} + ${UNIT_FN[t.unit]}(${t.amount}) AS DATE)`;
      case "event_col":
        return `CAST(${s.col(t.column)} AS DATE)`;
      case "literal_date":
        return `CAST(${this.b.bind(t.value)} AS DATE)`;
      case "literal_month":
      case "literal_year":
        return `CAST(${this.b.bind(bound === "start" ? pointToStartDate(t.value) : pointToDate(t.value))} AS DATE)`;
      case "param_ref":
        return this.paramSql(t.param, true, bound);
    }
  }

  expr(e: Expr, s: ExprScope): string {
    const sub = (x: Expr) => this.expr(x, s);
    switch (e.kind) {
      case "lit":
        if (e.value === null) return "NULL";
        if (e.scalar === "date") return `CAST(${this.b.bind(e.value)} AS DATE)`;
        return this.b.bind(e.value);
      case "col":
        return s.col(e.name);
      case "param":
        return this.paramSql(e.name, false);
      case "binary": {
        const ops = { "+": "+", "-": "-", "*": "*", "/": "/", and: "AND", or: "OR" } as const;
        const cmp = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
        if (e.op === "safe_div")
          return `(CAST(${sub(e.left)} AS DOUBLE) / NULLIF(${sub(e.right)}, 0))`;
        if (e.op in ops) return `(${sub(e.left)} ${ops[e.op as keyof typeof ops]} ${sub(e.right)})`;
        const lt = exprScalar(e.left, s.scalars, this.defs);
        const rt = exprScalar(e.right, s.scalars, this.defs);
        const hasDate = lt === "date" || rt === "date";
        const side = (x: Expr) => (hasDate ? `CAST(${sub(x)} AS DATE)` : sub(x));
        return `(${side(e.left)} ${cmp[e.op as keyof typeof cmp]} ${side(e.right)})`;
      }
      case "unary":
        if (e.op === "not") return `(NOT ${sub(e.arg)})`;
        return `(${sub(e.arg)} ${e.op === "is_null" ? "IS NULL" : "IS NOT NULL"})`;
      case "in_set": {
        const values = e.values.flatMap((v) => {
          if (v.kind === "param" && Array.isArray(this.g.params[v.name]))
            return (this.g.params[v.name] as Scalar[]).map((x) => this.b.bind(x));
          return [sub(v)];
        });
        return `(${sub(e.arg)} IN (${values.join(", ")}))`;
      }
      case "contains":
        return `contains(CAST(${sub(e.arg)} AS VARCHAR), CAST(${sub(e.value)} AS VARCHAR))`;
      case "case_when":
        return `(CASE ${e.branches.map((br) => `WHEN ${sub(br.when)} THEN ${sub(br.result)}`).join(" ")}${e.else ? ` ELSE ${sub(e.else)}` : ""} END)`;
      case "coalesce":
        return `coalesce(${e.args.map(sub).join(", ")})`;
      case "date_diff":
        return `date_sub('${e.unit}', CAST(${sub(e.from)} AS DATE), CAST(${sub(e.to)} AS DATE))`;
      case "date_trunc":
        return `CAST(date_trunc('${e.unit}', ${sub(e.arg)}) AS DATE)`;
      case "extract":
        return `${e.part}(${sub(e.arg)})`;
      case "time_eval":
        return this.time(e.time, s);
    }
  }

  private scope(alias: string, rel: RelationType, clocked: boolean): ExprScope {
    return {
      col: (name) => `${alias}.${quoteIdent(name)}`,
      clock: clocked ? `${alias}.${quoteIdent(CLOCK_POINT)}` : undefined,
      scalars: (name) =>
        rel.columns[name]?.scalar ??
        (name === CLOCK_POINT ? "date" : name === CLOCK_LABEL ? "string" : undefined),
    };
  }

  /** `FROM` source for a single-input node, cross joining the clock when required. */
  private from(inputId: string, cross: boolean | undefined): string {
    if (!cross) return `${quoteIdent(inputId)} AS i`;
    return `(SELECT cp.${quoteIdent(CLOCK_POINT)}, cp.${quoteIdent(CLOCK_LABEL)}, x.* FROM ${quoteIdent(inputId)} AS x CROSS JOIN ${CLOCK_CTE} AS cp) AS i`;
  }

  private order(order: OrderSpec[], alias: string, reverse = false, rel?: RelationType): string {
    return order
      .map((o) => {
        const asc = o.direction === "asc" ? !reverse : reverse;
        const raw = `${alias}.${quoteIdent(o.column)}`;
        const expr =
          rel?.has_support && rel.columns[o.column]?.k_protected
            ? `CASE WHEN ${alias}.${quoteIdent(SUPPORT_COUNT)} IS NULL OR ${alias}.${quoteIdent(SUPPORT_COUNT)} < ${rel.k_anonymity} THEN NULL ELSE ${raw} END`
            : raw;
        return `${expr} ${asc ? "ASC" : "DESC"} NULLS LAST`;
      })
      .join(", ");
  }

  private partition(cols: string[], alias: string, clocked: boolean): string {
    const all = [...(clocked ? [CLOCK_POINT] : []), ...cols.filter((c) => c !== CLOCK_POINT)];
    return all.length
      ? `PARTITION BY ${all.map((c) => `${alias}.${quoteIdent(c)}`).join(", ")}`
      : "";
  }

  private truncate(grain: string, sql: string): string {
    if (grain === "month" || grain === "year")
      return `CAST(date_trunc('${grain}', ${sql}) AS DATE)`;
    return `CAST(${sql} AS DATE)`;
  }

  scan(c: CheckedNode, node: ScanNode): string {
    const plan = c.scan!;
    const src = plan.source;
    const table = src.table_ref.endsWith(".parquet")
      ? `read_parquet(${this.b.bind(src.table_ref)})`
      : src.table_ref.split(".").map(quoteIdent).join(".");
    const clocked = plan.clock_relative;
    const s: ExprScope = {
      col: (name) => `s.${quoteIdent(name)}`,
      clock: clocked ? `cp.${quoteIdent(CLOCK_POINT)}` : undefined,
      scalars: (name) => src.columns[name]?.scalar,
    };
    const tcol = this.truncate(src.time_grain, `s.${quoteIdent(src.time_column)}`);
    const where: string[] = [];
    let latestJoin = "";
    const binding = node.time;
    if (binding.mode === "at")
      where.push(`${tcol} = ${this.truncate(src.time_grain, this.time(binding.point, s))}`);
    else if (binding.mode === "during")
      where.push(
        `${tcol} BETWEEN ${this.truncate(src.time_grain, this.time(binding.from, s, "start"))} AND ${this.truncate(src.time_grain, this.time(binding.to, s, "end"))}`,
      );
    else if (binding.mode === "latest_on_or_before") {
      const inner = this.truncate(src.time_grain, `s2.${quoteIdent(src.time_column)}`);
      const point = this.truncate(src.time_grain, this.time(binding.point, s));
      const s2Scope: ExprScope = {
        col: (name) => `s2.${quoteIdent(name)}`,
        clock: clocked ? `cp.${quoteIdent(CLOCK_POINT)}` : undefined,
        scalars: (name) => src.columns[name]?.scalar,
      };
      const defaultPred = src.default_predicate
        ? ` AND ${this.expr(src.default_predicate, s2Scope)}`
        : "";
      latestJoin = clocked
        ? ` JOIN (SELECT cp.${quoteIdent(CLOCK_POINT)} AS cpk, max(${inner}) AS latest FROM ${table} AS s2 CROSS JOIN ${CLOCK_CTE} AS cp WHERE ${inner} <= ${point}${defaultPred} GROUP BY 1) AS lt ON lt.cpk = cp.${quoteIdent(CLOCK_POINT)} AND ${tcol} = lt.latest`
        : ` JOIN (SELECT max(${inner}) AS latest FROM ${table} AS s2 WHERE ${inner} <= ${point}${defaultPred}) AS lt ON ${tcol} = lt.latest`;
    }
    if (src.default_predicate) where.push(this.expr(src.default_predicate, s));
    if (plan.rls.kind === "scoped") {
      const scope = src.org_scope!;
      const grants: string[] = [];
      if (plan.rls.orgs.length)
        grants.push(
          `s.${quoteIdent(scope.org_column)} IN (${plan.rls.orgs.map((o) => this.b.bind(o)).join(", ")})`,
        );
      if (scope.dept_path_column)
        for (const prefix of plan.rls.dept_paths)
          grants.push(
            `starts_with(s.${quoteIdent(scope.dept_path_column)}, ${this.b.bind(prefix)})`,
          );
      where.push(grants.length ? `(${grants.join(" OR ")})` : "FALSE");
    }
    const projection = plan.projected.map(({ name, pseudonym }) =>
      pseudonym
        ? `sha256(${this.b.saltRef()} || ':' || CAST(s.${quoteIdent(name)} AS VARCHAR)) AS ${quoteIdent(name)}`
        : `s.${quoteIdent(name)} AS ${quoteIdent(name)}`,
    );
    const clockCols = clocked
      ? [
          `cp.${quoteIdent(CLOCK_POINT)} AS ${quoteIdent(CLOCK_POINT)}`,
          `cp.${quoteIdent(CLOCK_LABEL)} AS ${quoteIdent(CLOCK_LABEL)}`,
        ]
      : [];
    return `SELECT ${[...clockCols, ...projection].join(", ")} FROM ${table} AS s${clocked ? ` CROSS JOIN ${CLOCK_CTE} AS cp` : ""}${latestJoin}${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  }

  filter(c: CheckedNode, node: FilterNode): string {
    const s = this.scope("i", c.input_types[0]!, c.type.clocked);
    return `SELECT i.* FROM ${this.from(node.input, c.cross_clock)} WHERE ${this.expr(node.predicate, s)}`;
  }

  select(c: CheckedNode, node: SelectNode): string {
    const internal = [
      ...(c.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
      ...(c.type.has_support ? [SUPPORT_COUNT] : []),
    ].map((col) => `i.${quoteIdent(col)} AS ${quoteIdent(col)}`);
    const cols = node.columns.map(
      (item) => `i.${quoteIdent(item.column)} AS ${quoteIdent(item.as ?? item.column)}`,
    );
    return `SELECT ${[...internal, ...cols].join(", ")} FROM ${this.from(node.input, false)}`;
  }

  derive(c: CheckedNode, node: DeriveNode): string {
    const s = this.scope("i", c.input_types[0]!, c.type.clocked);
    const cols = Object.entries(node.columns).map(
      ([name, d]) => `${this.expr(d.expr, s)} AS ${quoteIdent(name)}`,
    );
    return `SELECT i.*, ${cols.join(", ")} FROM ${this.from(node.input, c.cross_clock)}`;
  }

  dedupe(c: CheckedNode, node: DedupeNode): string {
    const order = node.order_by.length
      ? ` ORDER BY ${this.order(node.order_by, "i", node.keep === "last")}`
      : "";
    return `SELECT i.* FROM ${this.from(node.input, false)} QUALIFY row_number() OVER (${this.partition(node.partition_by, "i", c.type.clocked)}${order}) = 1`;
  }

  window(c: CheckedNode, node: WindowNode): string {
    const part = this.partition(node.partition_by, "i", c.type.clocked);
    const order = node.order_by.length ? ` ORDER BY ${this.order(node.order_by, "i")}` : "";
    const cols = Object.entries(node.functions).map(([name, w]) => {
      const col = w.column ? `i.${quoteIdent(w.column)}` : "";
      const call =
        w.fn === "lag" || w.fn === "lead"
          ? `${w.fn}(${col}, ${w.offset ?? 1})`
          : w.fn === "count"
            ? `count(${col || "*"})`
            : `${w.fn}(${col})`;
      const frameKind =
        w.frame ?? (w.fn === "first_value" || w.fn === "last_value" ? "partition" : undefined);
      const frame =
        frameKind === "running"
          ? " ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW"
          : frameKind === "partition"
            ? " ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING"
            : "";
      return `${call} OVER (${part}${order}${frame}) AS ${quoteIdent(name)}`;
    });
    return `SELECT i.*, ${cols.join(", ")} FROM ${this.from(node.input, false)}`;
  }

  private measure(m: MeasureSpec, s: ExprScope): string {
    const col = (name: string | undefined) => s.col(name!);
    const filter = m.where ? ` FILTER (WHERE ${this.expr(m.where, s)})` : "";
    switch (m.op) {
      case "count":
        return `count(${m.column ? col(m.column) : "*"})${filter}`;
      case "count_distinct":
        return `count(DISTINCT ${col(m.column)})${filter}`;
      case "sum":
      case "avg":
      case "min":
      case "max":
        return `${m.op}(${col(m.column)})${filter}`;
      case "quantile":
        return `quantile_cont(${col(m.column)}, ${Number(m.quantile)})${filter}`;
      case "corr":
        return `corr(${col(m.column)}, ${col(m.column_b)})${filter}`;
      case "safe_ratio":
        return `(CAST(${this.measure(m.numerator!, s)} AS DOUBLE) / NULLIF(${this.measure(m.denominator!, s)}, 0))`;
    }
  }

  aggregate(c: CheckedNode, node: AggregateNode): string {
    const input = c.input_types[0]!;
    const s = this.scope("i", input, c.type.clocked);
    const groups = [
      ...(c.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
      ...node.group_by.filter((g) => g !== CLOCK_POINT && g !== CLOCK_LABEL),
    ];
    const measures = Object.entries(node.measures).map(
      ([name, m]) => `${this.measure(m, s)} AS ${quoteIdent(name)}`,
    );
    const support = c.support;
    if (support)
      measures.push(
        `${support.kind === "distinct" ? `count(DISTINCT i.${quoteIdent(support.column)})` : support.kind === "count" ? "count(*)" : `min(i.${quoteIdent(SUPPORT_COUNT)})`} AS ${quoteIdent(SUPPORT_COUNT)}`,
      );
    const keys = groups.map((g) => `i.${quoteIdent(g)}`);
    const select = [...groups.map((g) => `i.${quoteIdent(g)} AS ${quoteIdent(g)}`), ...measures];
    return `SELECT ${select.join(", ")} FROM ${this.from(node.input, c.cross_clock)}${keys.length ? ` GROUP BY ${keys.join(", ")}` : ""}`;
  }

  private clockedLeft(c: CheckedNode, node: JoinNode): string {
    return c.join!.cross_left
      ? `(SELECT cp.${quoteIdent(CLOCK_POINT)}, cp.${quoteIdent(CLOCK_LABEL)}, x.* FROM ${quoteIdent(node.left)} AS x CROSS JOIN ${CLOCK_CTE} AS cp)`
      : quoteIdent(node.left);
  }

  join(c: CheckedNode, node: JoinNode): string {
    const plan = c.join!;
    const [L, R] = c.input_types as [RelationType, RelationType];
    const guard = quoteIdent(guardCte(node.id));
    const maturity = quoteIdent(MATURITY_COLUMN);
    const left = !plan.horizon
      ? this.clockedLeft(c, node)
      : plan.horizon.flag
        ? `(SELECT * EXCLUDE (${maturity}), ${maturity} AS ${quoteIdent(plan.horizon.flag)} FROM ${guard})`
        : `(SELECT * EXCLUDE (${maturity}) FROM ${guard} WHERE ${maturity})`;
    const conds = node.on.map((p) => `l.${quoteIdent(p.left)} = r.${quoteIdent(p.right)}`);
    if (plan.align_clock) conds.push(`l.${CLOCK_POINT_SAFE} = r.${CLOCK_POINT_SAFE}`);
    const on = conds.length ? conds.join(" AND ") : "TRUE";
    if (node.join_type === "semi" || node.join_type === "anti")
      return `SELECT l.* FROM ${left} AS l WHERE ${node.join_type === "anti" ? "NOT " : ""}EXISTS (SELECT 1 FROM ${quoteIdent(node.right)} AS r WHERE ${on})`;
    const support = quoteIdent(SUPPORT_COUNT);
    const cols = [
      plan.support === "least" && L.has_support ? `l.* EXCLUDE (${support})` : "l.*",
      ...plan.right_columns.map((rc) => `r.${quoteIdent(rc.from)} AS ${quoteIdent(rc.to)}`),
    ];
    if (plan.support === "least") cols.push(`least(l.${support}, r.${support}) AS ${support}`);
    else if (plan.support === "right" && R.has_support) cols.push(`r.${support} AS ${support}`);
    return `SELECT ${cols.join(", ")} FROM ${left} AS l ${node.join_type === "inner" ? "JOIN" : "LEFT JOIN"} ${quoteIdent(node.right)} AS r ON ${on}`;
  }

  guard(c: CheckedNode, node: JoinNode): string {
    const plan = c.join!;
    const g = node.horizon_guard!;
    const left = this.clockedLeft(c, node);
    const horizon = `x.${quoteIdent(CLOCK_POINT)}`;
    const observed = plan.horizon?.watermark
      ? `least(${horizon}, CAST(${this.b.bind(plan.horizon.watermark)} AS DATE))`
      : horizon;
    return `SELECT x.*, coalesce(CAST(x.${quoteIdent(g.anchor_col)} + ${UNIT_FN[g.unit]}(${g.amount}) AS DATE) <= ${observed}, FALSE) AS ${quoteIdent(MATURITY_COLUMN)} FROM ${left} AS x`;
  }

  union(c: CheckedNode, node: UnionNode): string {
    const cols = Object.keys(c.type.columns);
    const internal = [
      ...(c.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
      ...(c.type.has_support ? [SUPPORT_COUNT] : []),
    ];
    const list = [...internal, ...cols].map(quoteIdent).join(", ");
    return node.inputs
      .map((id, i) => `SELECT ${list} FROM ${this.from(id, c.union_cross?.[i])}`)
      .join(node.mode === "all" ? " UNION ALL " : " UNION ");
  }

  sortLimit(c: CheckedNode, node: SortLimitNode): string {
    const order = this.order(node.order_by, "i", false, c.input_types[0]);
    if (!node.limit) return `SELECT i.* FROM ${this.from(node.input, false)}`;
    if (c.type.clocked)
      return `SELECT i.* FROM ${this.from(node.input, false)} QUALIFY row_number() OVER (PARTITION BY i.${quoteIdent(CLOCK_POINT)} ORDER BY ${order}) <= ${node.limit}`;
    return `SELECT i.* FROM ${this.from(node.input, false)} ORDER BY ${order} LIMIT ${node.limit}`;
  }

  node(c: CheckedNode): string {
    if (c.alias_of) return `SELECT * FROM ${quoteIdent(c.alias_of)}`;
    const n = c.node;
    switch (n.op) {
      case "scan":
        return this.scan(c, n);
      case "filter":
        return this.filter(c, n);
      case "select":
        return this.select(c, n);
      case "derive":
        return this.derive(c, n);
      case "dedupe":
        return this.dedupe(c, n);
      case "join":
        return this.join(c, n);
      case "window":
        return this.window(c, n);
      case "aggregate":
        return this.aggregate(c, n);
      case "union":
        return this.union(c, n);
      case "sort_limit":
        return this.sortLimit(c, n);
      case "transform_plugin":
        return `SELECT * FROM ${quoteIdent(pluginTable(n.id))}`;
      case "call":
        throw new Error("call nodes compile as aliases");
    }
  }

  ancestors(ids: string[]): Set<string> {
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const c = this.byId.get(id);
      if (!c) return;
      if (c.alias_of) visit(c.alias_of);
      // Plugin outputs are materialized tables; their upstream belongs to the plugin stage.
      if (c.node.op === "transform_plugin") return;
      for (const input of nodeInputs(c.node)) visit(input);
    };
    ids.forEach(visit);
    return seen;
  }

  withClause(needed: Set<string>, extra: string[] = []): string {
    const points = this.g.clock.points
      .map((p) => `(CAST(${this.b.bind(p.date)} AS DATE), ${this.b.bind(p.label)})`)
      .join(", ");
    const ctes = [
      `${CLOCK_CTE}(${quoteIdent(CLOCK_POINT)}, ${quoteIdent(CLOCK_LABEL)}) AS (VALUES ${points})`,
    ];
    for (const c of this.g.nodes) {
      if (!needed.has(c.node.id)) continue;
      if (c.node.op === "join" && c.join?.horizon)
        ctes.push(`${quoteIdent(guardCte(c.node.id))} AS (${this.guard(c, c.node)})`);
      ctes.push(`${quoteIdent(c.node.id)} AS (${this.node(c)})`);
    }
    return `WITH ${[...ctes, ...extra].join(",\n")}\n`;
  }
}

function statement(
  g: CheckedGraph,
  salt: string,
  build: (gc: GraphCompiler) => string,
): CompiledStatement {
  const b = new Builder(salt);
  const sql = build(new GraphCompiler(g, b));
  return { sql, params: b.params };
}

function scalarsOf(rel: RelationType): Record<string, ScalarType> {
  const out: Record<string, ScalarType> = Object.fromEntries(
    Object.entries(rel.columns).map(([k, c]) => [k, c.scalar]),
  );
  if (rel.clocked) {
    out[CLOCK_POINT] = "date";
    out[CLOCK_LABEL] = "string";
  }
  if (rel.has_support) out[SUPPORT_COUNT] = "number";
  return out;
}

/** Compiles a checked graph; `salt` is bound as a parameter and never inlined into SQL text. */
export function compileGraph(g: CheckedGraph, salt: string): CompiledPlan {
  const out = g.output;
  const rel = out.type;
  const outputId = out.node.id;
  const select = [
    ...(rel.clocked ? [CLOCK_POINT] : []),
    ...(rel.clocked && g.clock.vectorized ? [CLOCK_LABEL] : []),
    ...Object.keys(rel.columns),
    ...(rel.has_support ? [SUPPORT_COUNT] : []),
  ];
  const resolveOutputOrder = (): string => {
    // Preserve upstream sort_limit ordering even when followed by select projections/renames.
    const byId = new Map(g.nodes.map((n) => [n.node.id, n]));
    let cur: CheckedNode | undefined = out;
    const renameStack: Map<string, string>[] = [];
    for (let guard = 0; cur && guard < 16; guard++) {
      if (cur.alias_of) {
        cur = byId.get(cur.alias_of);
        continue;
      }
      if (cur.node.op === "select") {
        const map = new Map<string, string>();
        for (const item of cur.node.columns) {
          if (!map.has(item.column)) map.set(item.column, item.as ?? item.column);
        }
        renameStack.push(map);
        cur = byId.get(cur.node.input);
        continue;
      }
      if (cur.node.op === "sort_limit") {
        const mapped: { col: string; direction: "asc" | "desc" }[] = [];
        for (const o of cur.node.order_by) {
          let name: string | undefined = o.column;
          for (let i = renameStack.length - 1; i >= 0 && name; i--) {
            name = renameStack[i]!.get(name);
          }
          if (!name || !rel.columns[name]) return "ALL";
          mapped.push({ col: name, direction: o.direction });
        }
        return [
          ...(rel.clocked ? [`o.${CLOCK_POINT_SAFE} ASC`] : []),
          ...mapped.map(({ col, direction }) => {
            const raw = `o.${quoteIdent(col)}`;
            const expr =
              rel.has_support && rel.columns[col]?.k_protected
                ? `CASE WHEN o.${quoteIdent(SUPPORT_COUNT)} IS NULL OR o.${quoteIdent(SUPPORT_COUNT)} < ${rel.k_anonymity} THEN NULL ELSE ${raw} END`
                : raw;
            return `${expr} ${direction === "asc" ? "ASC" : "DESC"} NULLS LAST`;
          }),
        ].join(", ");
      }
      break;
    }
    return "ALL";
  };
  const main = statement(g, salt, (gc) => {
    const needed = gc.ancestors([outputId]);
    const order = resolveOutputOrder();
    return `${gc.withClause(needed)}SELECT ${select.map((c) => `o.${quoteIdent(c)}`).join(", ")} FROM ${quoteIdent(outputId)} AS o ORDER BY ${order}`;
  });
  const censor_probes: CensorProbe[] = [];
  const plugin_stages: PluginStage[] = [];
  for (const c of g.nodes) {
    const n = c.node;
    if (n.op === "join" && n.horizon_guard?.policy === "exclude_immature") {
      const probe = statement(g, salt, (gc) => {
        const needed = gc.ancestors([n.left]);
        const guard = quoteIdent(guardCte(n.id));
        const body = `${guard} AS (${gc.guard(c, n)})`;
        return `${gc.withClause(needed, [body])}SELECT ${guard}.${CLOCK_POINT_SAFE} AS p, ${guard}.${quoteIdent(CLOCK_LABEL)} AS label, count(*) AS n FROM ${guard} WHERE NOT ${quoteIdent(MATURITY_COLUMN)} GROUP BY 1, 2 ORDER BY 1`;
      });
      censor_probes.push({
        ...probe,
        node_id: n.id,
        amount: n.horizon_guard.amount,
        unit: n.horizon_guard.unit,
      });
    }
    if (n.op === "transform_plugin") {
      const input = c.input_types[0]!;
      const stmt = statement(g, salt, (gc) => {
        const needed = gc.ancestors([n.input]);
        return `${gc.withClause(needed)}SELECT * FROM ${quoteIdent(n.input)}`;
      });
      plugin_stages.push({
        node_id: n.id,
        plugin_id: n.plugin_id,
        config: n.config ?? {},
        input: stmt,
        input_scalars: scalarsOf(input),
        table: pluginTable(n.id),
        columns: Object.entries(c.type.columns).map(([name, col]) => ({
          name,
          scalar: col.scalar,
        })),
        internal: { clock: c.type.clocked, support: c.type.has_support },
      });
    }
  }
  return {
    main,
    censor_probes,
    plugin_stages,
    output_columns: g.output_columns,
    select_columns: select,
    output_scalars: scalarsOf(rel),
    support_threshold: rel.has_support ? rel.k_anonymity : 0,
  };
}
