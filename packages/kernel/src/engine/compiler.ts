import { entityKey, type SourceSpec } from "./catalog.ts";
import {
  type AggregateNode,
  type AttachSurvivalNode,
  type DedupeNode,
  type DeriveNode,
  type Expr,
  type FilterNode,
  type JoinKeyPair,
  type JoinNode,
  type MeasureSpec,
  type SelectNode,
  type SortLimitNode,
  type SurveySummarizeNode,
  type UnionNode,
  type WindowNode,
  exprScalar,
  nodeInputs,
  primaryInput,
  renameNodeRefs,
} from "./ir.ts";
import type { OrderSpec, ParamDef } from "../protocol/schema_primitives.ts";
import { ISO_DATE_RE } from "../protocol/schema_primitives.ts";
import type { SuppressionCondition } from "./suppression.ts";
import {
  isPeriodEdge,
  paramValueToDate,
  periodEdge,
  pointToDate,
  pointToStartDate,
  type HorizonGuard,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { TimeUnit } from "../protocol/schema_primitives.ts";
import { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";
import type { CheckedGraph, CheckedNode, ScanPlan } from "./check_context.ts";
import {
  type TimeGrain,
  own,
  type OutputColumn,
  type Scalar,
  type ScalarType,
} from "../protocol/types.ts";
import type { RelationType } from "./types.ts";

/** A wave is an irregular observation identified by its own day, like a `day` period. */
export function truncatePeriodSql(grain: TimeGrain, sql: string): string {
  return grain === "day" || grain === "wave"
    ? `CAST(${sql} AS DATE)`
    : `CAST(date_trunc('${grain}', ${sql}) AS DATE)`;
}

/** Last day of the period a value falls in, so values of different grains order on one calendar. */
export function periodEndSql(grain: TimeGrain, sql: string): string {
  const start = truncatePeriodSql(grain, sql);
  return grain === "day" || grain === "wave"
    ? start
    : `CAST(${start} + INTERVAL 1 ${grain} - INTERVAL 1 DAY AS DATE)`;
}

const MATURITY_COLUMN = "__is_mature";
const CLOCK_CTE = "__clock_points";
const CLOCK_EXACT = "__clock_exact";

export interface CompiledStatement {
  sql: string;
  params: Scalar[];
}

interface CensorProbe extends CompiledStatement {
  node_id: string;
  amount: number;
  unit: TimeUnit;
  /** Set when the guarded stream is k-protected: counts below it are a small-n side channel. */
  k_anonymity?: number;
}

export interface CompiledPlan {
  main: CompiledStatement;
  censor_probes: CensorProbe[];
  output_columns: OutputColumn[];
  /** Output columns returned by `main`, including kernel-internal ones stripped by the gate. */
  select_columns: string[];
  output_scalars: Record<string, ScalarType>;
  /** Output column key -> the `__k_sup_*` flags that mask it. */
  column_suppression: Record<string, string[]>;
}

export const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** FROM-clause SQL of a catalog `table_ref`: a bound Parquet path or a quoted DuckDB table name. */
export const tableSql = (ref: string, bind: (path: string) => string): string =>
  ref.endsWith(".parquet")
    ? `read_parquet(${bind(ref)})`
    : ref.split(".").map(quoteIdent).join(".");
const guardCte = (nodeId: string) => `__guard_${nodeId}`;
const CLOCK_POINT_SAFE = quoteIdent(CLOCK_POINT);

/** NULL also counts: an unmatched left-join row has no proven support. */
function masked(flags: string[] | undefined, alias: string, sql: string): string {
  if (!flags?.length) return sql;
  const hidden = flags.map((f) => `${alias}.${quoteIdent(f)} IS DISTINCT FROM FALSE`).join(" OR ");
  return `CASE WHEN ${hidden} THEN NULL ELSE (${sql}) END`;
}

/** Every `__k_sup_*` column a relation's SQL carries; only the cohort layer has any. */
const flagsOf = (rel: RelationType | undefined) =>
  rel?.layer === "cohort" ? rel.suppression_flags : [];

const anySuppressed = (flags: string[], alias: string) =>
  flags.map((f) => `coalesce(${alias}.${quoteIdent(f)}, FALSE)`).join(" OR ");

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

// Identifiers cannot contain NUL. Literal values (including paths) are always bound separately.
class LocalBuilder {
  readonly params: Scalar[] = [];
  bind(value: Scalar) {
    const index = this.params.push(value) - 1;
    return `\0P${index}\0`;
  }
  saltRef() {
    return "\0S\0";
  }
  materialize(sql: string, outer: Builder): string {
    const refs = this.params.map((value) => outer.bind(value));
    return sql.replace(/\0(S|P[0-9]+)\0/g, (_, token: string) =>
      token === "S" ? outer.saltRef() : refs[Number(token.slice(1))]!,
    );
  }
}

interface ExprScope {
  col: (name: string) => string;
  clock?: string;
  /** SQL boolean: the clock point was given as an exact day rather than a month or coarser. */
  clockExact?: string;
  scalars: (name: string) => ScalarType | undefined;
}

const UNIT_FN = { day: "to_days", month: "to_months", year: "to_years" } as const;

type GraphInputs = Pick<CheckedGraph, "nodes" | "params" | "param_defs" | "clock">;
const NO_GRAPH: GraphInputs = {
  nodes: [],
  params: {},
  param_defs: [],
  clock: { spec: { kind: "latest" }, points: [], vectorized: false },
};

class GraphCompiler {
  private readonly aliasMap = new Map<string, string>();
  private readonly helperCtes: string[] = [];
  private readonly latestAnchors = new Map<string, string>();
  resolve(id: string): string {
    return this.aliasMap.get(id) ?? id;
  }
  private b: Pick<Builder, "bind" | "saltRef">;
  private readonly defs: Map<string, ParamDef>;
  private readonly byId: Map<string, CheckedNode>;
  constructor(
    private readonly g: GraphInputs,
    private readonly outer: Builder,
  ) {
    this.b = outer;
    this.defs = new Map(g.param_defs.map((d) => [d.name, d]));
    this.byId = new Map(g.nodes.map((n) => [n.node.id, n]));
  }

  bindValue(value: Scalar): string {
    return this.b.bind(value);
  }

  private paramSql(name: string, asTime: boolean, bound: "start" | "end" = "end"): string {
    const def = this.defs.get(name);
    const value = own(this.g.params, name);
    if (!def || value === undefined) throw new Error(`Unbound parameter ${name}`);
    if (def.type === "date" || def.type === "month" || (asTime && def.type === "year"))
      return `CAST(${this.b.bind(paramValueToDate(def.type, value, bound))} AS DATE)`;
    if (Array.isArray(value)) throw new Error(`List parameter ${name} used outside in_set`);
    return this.b.bind(value as Scalar);
  }

  time(t: TimeExpr, s: ExprScope, bound: "start" | "end" = "end"): string {
    if (isPeriodEdge(t)) {
      const { edge, grain } = periodEdge(t.kind);
      const start = `date_trunc('${grain}', ${this.time(t.of, s, "end")})`;
      return edge === "start"
        ? `CAST(${start} AS DATE)`
        : `CAST(${start} + INTERVAL 1 ${grain} - INTERVAL 1 DAY AS DATE)`;
    }
    switch (t.kind) {
      case "clock":
        if (!s.clock) throw new Error("Clock-relative time compiled without a clock");
        return s.clock;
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

  /**
   * Edge of the days a point denotes on a wave source: a day-precise point is that day, while a
   * month or coarser point (a `2026-03` clock, month literal or month parameter) is its calendar
   * month. Precision follows the innermost anchor, so a shifted month clock stays a month.
   */
  private waveEdge(
    t: TimeExpr,
    s: ExprScope,
    edge: "start" | "end",
    resolve: "start" | "end",
  ): string {
    let anchor = t;
    while ("of" in anchor) anchor = anchor.of;
    const point = this.time(t, s, resolve);
    const exact =
      anchor.kind === "clock"
        ? s.clockExact
        : anchor.kind === "param_ref"
          ? String(this.defs.get(anchor.param)?.type === "date")
          : String(anchor.kind === "literal_date");
    if (exact === "true") return point;
    const month =
      edge === "start" ? `CAST(date_trunc('month', ${point}) AS DATE)` : `last_day(${point})`;
    return exact === "false" ? month : `CASE WHEN ${exact} THEN ${point} ELSE ${month} END`;
  }

  expr(e: Expr, s: ExprScope): string {
    const sub = (x: Expr) => this.expr(x, s);
    switch (e.kind) {
      case "lit":
        if (e.value === null) return "NULL";
        if (e.scalar === "date" || e.scalar === "timestamp")
          return `CAST(${this.b.bind(e.value)} AS ${sqlType(e.scalar)})`;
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
        // Casting a timestamp operand to DATE would drop its time of day.
        const cast =
          lt === "timestamp" || rt === "timestamp"
            ? "TIMESTAMP"
            : lt === "date" || rt === "date"
              ? "DATE"
              : undefined;
        const side = (x: Expr) => (cast ? `CAST(${sub(x)} AS ${cast})` : sub(x));
        return `(${side(e.left)} ${cmp[e.op as keyof typeof cmp]} ${side(e.right)})`;
      }
      case "unary":
        if (e.op === "not") return `(NOT ${sub(e.arg)})`;
        return `(${sub(e.arg)} ${e.op === "is_null" ? "IS NULL" : "IS NOT NULL"})`;
      case "in_set": {
        const values = e.values.flatMap((v) => {
          if (v.kind === "param" && Array.isArray(own(this.g.params, v.name)))
            return (own(this.g.params, v.name) as Scalar[]).map((x) => this.b.bind(x));
          return [sub(v)];
        });
        return `(${sub(e.arg)} IN (${values.join(", ")}))`;
      }
      case "contains":
        return `contains(CAST(${sub(e.arg)} AS VARCHAR), CAST(${sub(e.value)} AS VARCHAR))`;
      case "case_when": {
        const value = this.branchValue(e, s);
        const whens = e.branches.map((br) => `WHEN ${sub(br.when)} THEN ${value(br.result)}`);
        return `(CASE ${whens.join(" ")}${e.else ? ` ELSE ${value(e.else)}` : ""} END)`;
      }
      case "coalesce":
        return `coalesce(${e.args.map(this.branchValue(e, s)).join(", ")})`;
      case "date_diff":
        return `date_sub('${e.unit}', CAST(${sub(e.from)} AS DATE), CAST(${sub(e.to)} AS DATE))`;
      case "date_trunc":
        return truncatePeriodSql(e.unit, `CAST(${sub(e.arg)} AS DATE)`);
      case "extract":
        return `${e.part}(CAST(${sub(e.arg)} AS DATE))`;
      case "time_eval":
        return this.time(e.time, s);
    }
  }

  /** Branches typed as dates may be bound strings; cast them so every branch shares one type. */
  private branchValue(e: Expr, s: ExprScope): (x: Expr) => string {
    const t = exprScalar(e, s.scalars, this.defs);
    const cast = t === "date" ? "DATE" : t === "timestamp" ? "TIMESTAMP" : undefined;
    return (x) => (cast ? `CAST(${this.expr(x, s)} AS ${cast})` : this.expr(x, s));
  }

  private scope(alias: string, rel: RelationType, clocked: boolean): ExprScope {
    return {
      col: (name) => `${alias}.${quoteIdent(name)}`,
      clock: clocked ? `${alias}.${quoteIdent(CLOCK_POINT)}` : undefined,
      scalars: (name) =>
        own(rel.columns, name)?.scalar ??
        (name === CLOCK_POINT ? "date" : name === CLOCK_LABEL ? "string" : undefined),
    };
  }

  /** `FROM` source for a single-input node, cross joining the clock when required. */
  private from(inputId: string, cross: boolean | undefined): string {
    if (!cross) return `${quoteIdent(inputId)} AS i`;
    return `(SELECT cp.${quoteIdent(CLOCK_POINT)}, cp.${quoteIdent(CLOCK_LABEL)}, x.* FROM ${quoteIdent(inputId)} AS x CROSS JOIN ${CLOCK_CTE} AS cp) AS i`;
  }

  private order(order: OrderSpec[], alias: string, reverse = false): string {
    return order
      .map((o) => {
        const asc = o.direction === "asc" ? !reverse : reverse;
        return `${alias}.${quoteIdent(o.column)} ${asc ? "ASC" : "DESC"} NULLS LAST`;
      })
      .join(", ");
  }

  private partition(cols: string[], alias: string, clocked: boolean): string {
    const all = [...(clocked ? [CLOCK_POINT] : []), ...cols.filter((c) => c !== CLOCK_POINT)];
    return all.length
      ? `PARTITION BY ${all.map((c) => `${alias}.${quoteIdent(c)}`).join(", ")}`
      : "";
  }

  /** Governed source read: time binding, RLS, default predicate and pseudonymized projection. */
  scan(plan: ScanPlan, binding: TimeBinding): string {
    const src = plan.source;
    const table = tableSql(src.table_ref, (path) => this.b.bind(path));
    const clocked = plan.clock_relative;
    const clock = clocked
      ? { clock: `cp.${quoteIdent(CLOCK_POINT)}`, clockExact: `cp.${quoteIdent(CLOCK_EXACT)}` }
      : {};
    const s: ExprScope = {
      col: (name) => `s.${quoteIdent(name)}`,
      ...clock,
      scalars: (name) => own(src.columns, name)?.scalar,
    };
    const wave = src.time_grain === "wave";
    const lower = (t: TimeExpr, resolve: "start" | "end") =>
      wave
        ? this.waveEdge(t, s, "start", resolve)
        : truncatePeriodSql(src.time_grain, this.time(t, s, resolve));
    const upper = (t: TimeExpr, scope: ExprScope) =>
      wave
        ? this.waveEdge(t, scope, "end", "end")
        : truncatePeriodSql(src.time_grain, this.time(t, scope, "end"));
    const tcol = truncatePeriodSql(src.time_grain, `s.${quoteIdent(src.time_column)}`);
    const where: string[] = [];
    let latestJoin = "";
    if (binding.mode === "at")
      where.push(
        wave
          ? `${tcol} BETWEEN ${lower(binding.point, "end")} AND ${upper(binding.point, s)}`
          : `${tcol} = ${upper(binding.point, s)}`,
      );
    else if (binding.mode === "during")
      where.push(`${tcol} BETWEEN ${lower(binding.from, "start")} AND ${upper(binding.to, s)}`);
    else if (binding.mode === "latest_on_or_before") {
      const prev = this.b;
      const anchorLocal = new LocalBuilder();
      this.b = anchorLocal;
      const anchorTable = tableSql(src.table_ref, (path) => this.b.bind(path));
      const inner = truncatePeriodSql(src.time_grain, `s2.${quoteIdent(src.time_column)}`);
      const s2Scope: ExprScope = {
        col: (name) => `s2.${quoteIdent(name)}`,
        ...clock,
        scalars: (name) => own(src.columns, name)?.scalar,
      };
      const point = upper(binding.point, s2Scope);
      const defaultPred = src.default_predicate
        ? ` AND ${this.expr(src.default_predicate, s2Scope)}`
        : "";
      const anchorSql = clocked
        ? `SELECT cp.${quoteIdent(CLOCK_POINT)} AS cpk, max(${inner}) AS latest FROM ${anchorTable} AS s2 CROSS JOIN ${CLOCK_CTE} AS cp WHERE ${inner} <= ${point}${defaultPred} GROUP BY 1`
        : `SELECT max(${inner}) AS latest FROM ${anchorTable} AS s2 WHERE ${inner} <= ${point}${defaultPred}`;
      this.b = prev;
      const anchorKey = JSON.stringify([anchorSql, anchorLocal.params]);
      let anchorName = this.latestAnchors.get(anchorKey);
      if (!anchorName) {
        anchorName = `__latest_${this.latestAnchors.size}`;
        this.latestAnchors.set(anchorKey, anchorName);
        this.helperCtes.push(
          `${quoteIdent(anchorName)} AS (${anchorLocal.materialize(anchorSql, this.outer)})`,
        );
      }
      latestJoin = clocked
        ? ` JOIN ${quoteIdent(anchorName)} AS lt ON lt.cpk = cp.${quoteIdent(CLOCK_POINT)} AND ${tcol} = lt.latest`
        : ` JOIN ${quoteIdent(anchorName)} AS lt ON ${tcol} = lt.latest`;
    }
    if (src.default_predicate) where.push(this.expr(src.default_predicate, s));
    if (plan.rls.kind === "scoped") {
      const scope = src.org_scope!;
      const path = scope.dept_path_column && `s.${quoteIdent(scope.dept_path_column)}`;
      // Keep in step with `orgClauseAdmits`: one parenthesized disjunction per clause, ANDed.
      for (const clause of plan.rls.clauses) {
        const grants = [
          ...(clause.orgs.length
            ? [
                `s.${quoteIdent(scope.org_column)} IN (${clause.orgs.map((o) => this.b.bind(o)).join(", ")})`,
              ]
            : []),
          ...clause.dept_ids.map((id) => `strpos(${path}, '/' || ${this.b.bind(id)} || '/') > 0`),
          ...clause.dept_paths.map((prefix) => `starts_with(${path}, ${this.b.bind(prefix)})`),
        ];
        where.push(grants.length ? `(${grants.join(" OR ")})` : "FALSE");
      }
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
      ...flagsOf(c.type),
    ].map((col) => `i.${quoteIdent(col)} AS ${quoteIdent(col)}`);
    const cols = node.columns.map(
      (item) => `i.${quoteIdent(item.column)} AS ${quoteIdent(item.as ?? item.column)}`,
    );
    return `SELECT ${[...internal, ...cols].join(", ")} FROM ${this.from(node.input, false)}`;
  }

  derive(c: CheckedNode, node: DeriveNode): string {
    const s = this.scope("i", c.input_types[0]!, c.type.clocked);
    const cols = Object.entries(node.columns).map(
      ([name, d]) =>
        `${masked(own(c.type.columns, name)?.suppression_flags, "i", this.expr(d.expr, s))} AS ${quoteIdent(name)}`,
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
      const sql = `${call} OVER (${part}${order}${frame})`;
      return `${masked(own(c.type.columns, name)?.suppression_flags, "i", sql)} AS ${quoteIdent(name)}`;
    });
    return `SELECT i.*, ${cols.join(", ")} FROM ${this.from(node.input, false)}`;
  }

  /** `keep` restricts every aggregated row, e.g. to rows whose inherited flags are all FALSE. */
  private measure(m: MeasureSpec, s: ExprScope, keep?: string): string {
    if (m.op === "safe_ratio")
      return `(CAST(${this.measure(m.numerator, s, keep)} AS DOUBLE) / NULLIF(${this.measure(m.denominator, s, keep)}, 0))`;
    const col = (name: string) => s.col(name);
    const conds = [...(m.where ? [this.expr(m.where, s)] : []), ...(keep ? [keep] : [])];
    const filter = conds.length ? ` FILTER (WHERE ${conds.join(" AND ")})` : "";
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
    }
  }

  private suppressed(cond: SuppressionCondition, s: ExprScope): string {
    switch (cond.kind) {
      case "below_k": {
        const preds = cond.predicates.map((p) =>
          p.kind === "where" ? `(${this.expr(p.expr, s)})` : `${s.col(p.column)} IS NOT NULL`,
        );
        const count = cond.support_key ? `count(DISTINCT ${s.col(cond.support_key)})` : "count(*)";
        const filter = preds.length ? ` FILTER (WHERE ${preds.join(" AND ")})` : "";
        return `(NOT (${count}${filter} >= ${cond.k}))`;
      }
      case "residual": {
        const any = anySuppressed(cond.flags, "i");
        const ref = cond.column ? s.col(cond.column) : "*";
        return `(bool_or(${any}) AND (count(${ref}) FILTER (WHERE NOT (${any})) = 0))`;
      }
      case "any":
        return `(${cond.parts.map((p) => this.suppressed(p, s)).join(" OR ")})`;
    }
  }

  /**
   * Masks k-protected measures inside the grouping node's own CTE: raw values exist only in the
   * inner query, so no downstream operator can order, filter or join on them.
   */
  private summarize(
    c: CheckedNode,
    from: string,
    s: ExprScope,
    groupBy: string[],
    measures: Record<string, MeasureSpec>,
  ): string {
    const groups = [
      ...(c.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
      ...groupBy.filter((g) => g !== CLOCK_POINT && g !== CLOCK_LABEL),
    ];
    const plan = c.suppression;
    const keys = groups.map((g) => `i.${quoteIdent(g)}`);
    const inner = [
      ...groups.map((g) => `i.${quoteIdent(g)} AS ${quoteIdent(g)}`),
      ...Object.entries(measures).map(([name, m]) => {
        const exclude = (plan && own(plan.measures, name)?.exclude) ?? [];
        const keep = exclude.length ? `NOT (${anySuppressed(exclude, "i")})` : undefined;
        return `${this.measure(m, s, keep)} AS ${quoteIdent(name)}`;
      }),
      ...(plan?.flags ?? []).map(
        (f) => `${this.suppressed(f.condition, s)} AS ${quoteIdent(f.name)}`,
      ),
    ];
    // Groups keyed by non-public values below k are dropped: masking would still publish the key.
    const support = plan?.min_support;
    const having = support
      ? ` HAVING count(DISTINCT ${s.col(support.key)}) >= ${Number(support.k)}`
      : "";
    const grouped = `SELECT ${inner.join(", ")} FROM ${from}${keys.length ? ` GROUP BY ${keys.join(", ")}` : ""}${having}`;
    if (!plan?.flags.length) return grouped;
    const outer = [
      ...groups.map((g) => `a.${quoteIdent(g)} AS ${quoteIdent(g)}`),
      ...Object.keys(measures).map((name) => {
        const flag = own(plan.measures, name)?.flag;
        const value = `a.${quoteIdent(name)}`;
        return `${flag ? `CASE WHEN a.${quoteIdent(flag)} THEN NULL ELSE ${value} END` : value} AS ${quoteIdent(name)}`;
      }),
      ...plan.flags.map((f) => `a.${quoteIdent(f.name)} AS ${quoteIdent(f.name)}`),
    ];
    return `SELECT ${outer.join(", ")} FROM (${grouped}) AS a`;
  }

  aggregate(c: CheckedNode, node: AggregateNode): string {
    const s = this.scope("i", c.input_types[0]!, c.type.clocked);
    const from = this.from(node.input, c.cross_clock);
    return this.summarize(c, from, s, node.group_by, node.measures);
  }

  /** Strict-anonymous read summarized in one CTE: answer rows never leave it. */
  surveySummarize(c: CheckedNode, node: SurveySummarizeNode): string {
    const plan = c.scan!;
    const derived = node.answer_derive ?? {};
    const baseScalars = (name: string): ScalarType | undefined =>
      own(plan.source.columns, name)?.scalar ??
      (name === CLOCK_POINT ? "date" : name === CLOCK_LABEL ? "string" : undefined);
    const scalars = (name: string): ScalarType | undefined => {
      const d = own(derived, name);
      const t = d ? exprScalar(d.expr, baseScalars, this.defs) : baseScalars(name);
      return t && t !== "null" ? t : undefined;
    };
    const scope = (alias: string): ExprScope => ({
      col: (name) => `${alias}.${quoteIdent(name)}`,
      clock: plan.clock_relative ? `${alias}.${CLOCK_POINT_SAFE}` : undefined,
      scalars,
    });
    const answers = Object.entries(derived).map(
      ([name, d]) => `${this.expr(d.expr, scope("r"))} AS ${quoteIdent(name)}`,
    );
    const rows = `SELECT ${["r.*", ...answers].join(", ")} FROM (${this.scan(plan, node.time)}) AS r`;
    const where = node.where ? ` WHERE ${this.expr(node.where, scope("w"))}` : "";
    const from = `(SELECT w.* FROM (${rows}) AS w${where}) AS i`;
    return this.summarize(c, from, scope("i"), node.group_by, node.measures);
  }

  private clockedSide(leftId: string, cross?: boolean): string {
    return cross
      ? `(SELECT cp.${quoteIdent(CLOCK_POINT)}, cp.${quoteIdent(CLOCK_LABEL)}, x.* FROM ${quoteIdent(leftId)} AS x CROSS JOIN ${CLOCK_CTE} AS cp)`
      : quoteIdent(leftId);
  }

  /** Equi-join of a left relation with `right` SQL; a horizon guard reads the left via its CTE. */
  private joinSql(
    c: CheckedNode,
    leftId: string,
    right: string,
    keys: JoinKeyPair[],
    type: JoinNode["join_type"],
  ): string {
    const plan = c.join!;
    const guard = quoteIdent(guardCte(c.node.id));
    const maturity = quoteIdent(MATURITY_COLUMN);
    const left = !plan.horizon
      ? this.clockedSide(leftId, plan.cross_left)
      : plan.horizon.flag
        ? `(SELECT * EXCLUDE (${maturity}), ${maturity} AS ${quoteIdent(plan.horizon.flag)} FROM ${guard})`
        : `(SELECT * EXCLUDE (${maturity}) FROM ${guard} WHERE ${maturity})`;
    const equality = type === "full" ? "IS NOT DISTINCT FROM" : "=";
    const conds = keys.map((p) => `l.${quoteIdent(p.left)} ${equality} r.${quoteIdent(p.right)}`);
    if (plan.align_clock) conds.push(`l.${CLOCK_POINT_SAFE} = r.${CLOCK_POINT_SAFE}`);
    const on = conds.length ? conds.join(" AND ") : "TRUE";
    if (type === "semi" || type === "anti") {
      const r = c.input_types[1];
      const rightRowFlags = r?.layer === "cohort" ? r.row_suppression_flags : [];
      const visible = rightRowFlags.length
        ? `${on} AND NOT (${anySuppressed(rightRowFlags, "r")})`
        : on;
      return `SELECT l.* FROM ${left} AS l WHERE ${type === "anti" ? "NOT " : ""}EXISTS (SELECT 1 FROM ${right} AS r WHERE ${visible})`;
    }
    const leftCols = ["l.*"];
    if (type === "full") {
      const pairs = new Map(keys.map((p) => [p.left, p.right]));
      if (plan.align_clock) {
        pairs.set(CLOCK_POINT, CLOCK_POINT);
        pairs.set(CLOCK_LABEL, CLOCK_LABEL);
      }
      const l = c.input_types[0]!;
      leftCols.length = 0;
      for (const name of [
        ...(plan.align_clock ? [CLOCK_POINT, CLOCK_LABEL] : []),
        ...Object.keys(l.columns),
        ...flagsOf(l),
      ]) {
        const other = pairs.get(name);
        const col = quoteIdent(name);
        leftCols.push(other ? `coalesce(l.${col}, r.${quoteIdent(other)}) AS ${col}` : `l.${col}`);
      }
    }
    const cols = [
      ...leftCols,
      ...plan.right_columns.map((rc) => `r.${quoteIdent(rc.from)} AS ${quoteIdent(rc.to)}`),
      ...plan.right_flags.map((f) => `r.${quoteIdent(f.from)} AS ${quoteIdent(f.to)}`),
    ];
    return `SELECT ${cols.join(", ")} FROM ${left} AS l ${type === "inner" ? "JOIN" : type === "full" ? "FULL OUTER JOIN" : "LEFT JOIN"} ${right} AS r ON ${on}`;
  }

  join(c: CheckedNode, node: JoinNode): string {
    return this.joinSql(
      c,
      node.left,
      this.clockedSide(node.right, c.join!.cross_right),
      node.on,
      node.join_type,
    );
  }

  /** Left join of the governed survival read onto the scoped entity rows, key by key. */
  attachSurvival(c: CheckedNode, node: AttachSurvivalNode): string {
    const plan = c.scan!;
    const keys = [
      { left: node.entity_col, right: entityKey(plan.source)! },
      ...(node.extra_on ?? []),
    ];
    return this.joinSql(c, node.input, `(${this.scan(plan, node.time)})`, keys, "left");
  }

  /** Maturity of each left row: the horizon has elapsed by the observation point and watermark. */
  guard(c: CheckedNode, g: HorizonGuard): string {
    const plan = c.join!;
    const left = this.clockedSide(this.resolve(primaryInput(c.node)!), plan.cross_left);
    const horizon = `x.${quoteIdent(CLOCK_POINT)}`;
    const observed = plan.horizon?.watermark
      ? `least(${horizon}, CAST(${this.b.bind(plan.horizon.watermark)} AS DATE))`
      : horizon;
    return `SELECT x.*, coalesce(CAST(x.${quoteIdent(g.anchor_col)} + ${UNIT_FN[g.unit]}(${g.amount}) AS DATE) <= ${observed}, FALSE) AS ${quoteIdent(MATURITY_COLUMN)} FROM ${left} AS x`;
  }

  union(c: CheckedNode, node: UnionNode): string {
    const cols = [
      ...(c.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
      ...Object.keys(c.type.columns),
    ].map((col) => `i.${quoteIdent(col)}`);
    return node.inputs
      .map((id, i) => {
        const flags = (c.union_flags ?? []).map((f) => {
          const branch = f.branches[i] ?? [];
          // Keep SQL 3-valued OR (TRUE > NULL > FALSE) so unmatched LEFT JOIN NULL flags survive union.
          const expr =
            branch.length === 0
              ? "FALSE"
              : branch.length === 1
                ? `i.${quoteIdent(branch[0]!)}`
                : `(${branch.map((name) => `i.${quoteIdent(name)}`).join(" OR ")})`;
          return `${expr} AS ${quoteIdent(f.name)}`;
        });
        return `SELECT ${[...cols, ...flags].join(", ")} FROM ${this.from(id, c.union_cross?.[i])}`;
      })
      .join(node.mode === "all" ? " UNION ALL " : " UNION ");
  }

  sortLimit(c: CheckedNode, node: SortLimitNode): string {
    const order = this.order(node.order_by, "i");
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
        return this.scan(c.scan!, n.time);
      case "survey_summarize":
        return this.surveySummarize(c, n);
      case "attach_survival":
        return this.attachSurvival(c, n);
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
      for (const input of nodeInputs(c.node)) visit(input);
    };
    ids.forEach(visit);
    return seen;
  }

  /** Fuses 2+ survey_summarize nodes sharing one governed scan, filter and grouping into one CTE. */
  private fuseSurveys(needed: Set<string>): Map<string, string> {
    const groups = new Map<string, CheckedNode[]>();
    for (const c of this.g.nodes) {
      if (!needed.has(c.node.id) || c.node.op !== "survey_summarize") continue;
      const node = c.node;
      const plan = c.scan!;
      const local = new LocalBuilder();
      const prev = this.b;
      this.b = local;
      const scanSql = this.scan(plan, node.time);
      const baseScope: ExprScope = {
        col: (name) => `w.${quoteIdent(name)}`,
        clock: plan.clock_relative ? `w.${CLOCK_POINT_SAFE}` : undefined,
        scalars: (name) =>
          own(plan.source.columns, name)?.scalar ??
          (name === CLOCK_POINT ? "date" : name === CLOCK_LABEL ? "string" : undefined),
      };
      const whereSql = node.where ? this.expr(node.where, baseScope) : "";
      this.b = prev;
      const key = JSON.stringify([
        scanSql,
        whereSql,
        local.params,
        c.type.clocked,
        node.group_by,
        c.suppression?.min_support ?? null,
      ]);
      const list = groups.get(key) ?? [];
      list.push(c);
      groups.set(key, list);
    }
    const fusedProjection = new Map<string, string>();
    let fusedIndex = 0;
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const first = members[0]!;
      const firstNode = first.node as SurveySummarizeNode;
      const plan = first.scan!;
      const cteName = `__survey_${fusedIndex++}`;
      const local = new LocalBuilder();
      const prev = this.b;
      this.b = local;
      const baseScalars = (name: string): ScalarType | undefined =>
        own(plan.source.columns, name)?.scalar ??
        (name === CLOCK_POINT ? "date" : name === CLOCK_LABEL ? "string" : undefined);
      const answers: string[] = [];
      const groupCols = [
        ...(first.type.clocked ? [CLOCK_POINT, CLOCK_LABEL] : []),
        ...firstNode.group_by.filter((g) => g !== CLOCK_POINT && g !== CLOCK_LABEL),
      ];
      const innerCols: string[] = groupCols.map((g) => `i.${quoteIdent(g)} AS ${quoteIdent(g)}`);
      const outerCols: string[] = groupCols.map((g) => `a.${quoteIdent(g)} AS ${quoteIdent(g)}`);
      const memberProjections: { id: string; sql: string }[] = [];
      for (const [mIdx, member] of members.entries()) {
        const node = member.node as SurveySummarizeNode;
        const derived = node.answer_derive ?? {};
        const derivedAlias = new Map<string, string>();
        const scalars = (name: string): ScalarType | undefined => {
          const d = own(derived, name);
          const t = d ? exprScalar(d.expr, baseScalars, this.defs) : baseScalars(name);
          return t && t !== "null" ? t : undefined;
        };
        const rawScope: ExprScope = {
          col: (name) => `r.${quoteIdent(name)}`,
          clock: plan.clock_relative ? `r.${CLOCK_POINT_SAFE}` : undefined,
          scalars,
        };
        for (const [name, d] of Object.entries(derived)) {
          const alias = `__ad_${mIdx}_${name}`;
          derivedAlias.set(name, alias);
          answers.push(`${this.expr(d.expr, rawScope)} AS ${quoteIdent(alias)}`);
        }
        const memberScope: ExprScope = {
          col: (name) => `i.${quoteIdent(derivedAlias.get(name) ?? name)}`,
          clock: plan.clock_relative ? `i.${CLOCK_POINT_SAFE}` : undefined,
          scalars,
        };
        const sPlan = member.suppression;
        const projCols: string[] = groupCols.map((g) => `s.${quoteIdent(g)} AS ${quoteIdent(g)}`);
        for (const [name, m] of Object.entries(node.measures)) {
          const alias = `__m_${mIdx}_${name}`;
          const exclude = (sPlan && own(sPlan.measures, name)?.exclude) ?? [];
          const keep = exclude.length ? `NOT (${anySuppressed(exclude, "i")})` : undefined;
          innerCols.push(`${this.measure(m, memberScope, keep)} AS ${quoteIdent(alias)}`);
          const flag = sPlan && own(sPlan.measures, name)?.flag;
          const flagAlias = flag ? `__f_${mIdx}_${flag}` : undefined;
          outerCols.push(
            `${flagAlias ? `CASE WHEN a.${quoteIdent(flagAlias)} THEN NULL ELSE a.${quoteIdent(alias)} END` : `a.${quoteIdent(alias)}`} AS ${quoteIdent(alias)}`,
          );
          projCols.push(`s.${quoteIdent(alias)} AS ${quoteIdent(name)}`);
        }
        for (const f of sPlan?.flags ?? []) {
          const flagAlias = `__f_${mIdx}_${f.name}`;
          innerCols.push(
            `${this.suppressed(f.condition, memberScope)} AS ${quoteIdent(flagAlias)}`,
          );
          outerCols.push(`a.${quoteIdent(flagAlias)} AS ${quoteIdent(flagAlias)}`);
          projCols.push(`s.${quoteIdent(flagAlias)} AS ${quoteIdent(f.name)}`);
        }
        memberProjections.push({
          id: member.node.id,
          sql: `SELECT ${projCols.join(", ")} FROM ${quoteIdent(cteName)} AS s`,
        });
      }
      const rows = `SELECT ${["r.*", ...answers].join(", ")} FROM (${this.scan(plan, firstNode.time)}) AS r`;
      const whereScope: ExprScope = {
        col: (name) => `w.${quoteIdent(name)}`,
        clock: plan.clock_relative ? `w.${CLOCK_POINT_SAFE}` : undefined,
        scalars: baseScalars,
      };
      const where = firstNode.where ? ` WHERE ${this.expr(firstNode.where, whereScope)}` : "";
      const from = `(SELECT w.* FROM (${rows}) AS w${where}) AS i`;
      const keys = groupCols.map((g) => `i.${quoteIdent(g)}`);
      const support = first.suppression?.min_support;
      const having = support
        ? ` HAVING count(DISTINCT i.${quoteIdent(support.key)}) >= ${Number(support.k)}`
        : "";
      const grouped = `SELECT ${innerCols.join(", ")} FROM ${from}${keys.length ? ` GROUP BY ${keys.join(", ")}` : ""}${having}`;
      const fusedSql = `SELECT ${outerCols.join(", ")} FROM (${grouped}) AS a`;
      this.b = prev;
      this.helperCtes.push(
        `${quoteIdent(cteName)} AS (${local.materialize(fusedSql, this.outer)})`,
      );
      for (const { id, sql } of memberProjections) fusedProjection.set(id, sql);
    }
    return fusedProjection;
  }

  private isIdentitySelect(c: CheckedNode): boolean {
    if (c.node.op !== "select") return false;
    const input = c.input_types[0];
    if (!input || c.type.clocked !== input.clocked) return false;
    const inKeys = Object.keys(input.columns);
    if (inKeys.length !== c.node.columns.length) return false;
    const inFlags = flagsOf(input);
    const outFlags = flagsOf(c.type);
    if (inFlags.length !== outFlags.length || inFlags.some((f, i) => outFlags[i] !== f))
      return false;
    return c.node.columns.every(
      (item, i) => (item.as ?? item.column) === item.column && inKeys[i] === item.column,
    );
  }

  withClause(needed: Set<string>, extra?: () => string): string {
    const points = this.g.clock.points
      .map(
        (p) =>
          `(CAST(${this.b.bind(p.date)} AS DATE), ${this.b.bind(p.label)}, ${ISO_DATE_RE.test(p.label)})`,
      )
      .join(", ");
    const ctes: string[] = [];
    const emitted = new Map<string, string>();
    const fusedSurveys = this.fuseSurveys(needed);
    for (const original of this.g.nodes) {
      const id = original.node.id;
      if (!needed.has(id)) continue;
      const c = {
        ...original,
        node: renameNodeRefs(original.node, (ref) => this.resolve(ref), false),
        alias_of: original.alias_of && this.resolve(original.alias_of),
      };
      const horizon = horizonOf(c);
      if (horizon) {
        if (horizon) ctes.push(`${quoteIdent(guardCte(id))} AS (${this.guard(c, horizon)})`);
        ctes.push(`${quoteIdent(id)} AS (${this.node(c)})`);
        continue;
      }
      if (c.alias_of) {
        this.aliasMap.set(id, c.alias_of);
        continue;
      }
      if (this.isIdentitySelect(c)) {
        this.aliasMap.set(id, (c.node as SelectNode).input);
        continue;
      }
      const local = new LocalBuilder();
      this.b = local;
      const sql = fusedSurveys.get(id) ?? this.node(c);
      this.b = this.outer;
      const key = JSON.stringify([sql, local.params]);
      const canonical = emitted.get(key);
      if (canonical) {
        this.aliasMap.set(id, canonical);
        continue;
      }
      emitted.set(key, id);
      ctes.push(`${quoteIdent(id)} AS (${local.materialize(sql, this.outer)})`);
    }
    if (extra) ctes.push(extra());
    const header = [
      `${CLOCK_CTE}(${quoteIdent(CLOCK_POINT)}, ${quoteIdent(CLOCK_LABEL)}, ${quoteIdent(CLOCK_EXACT)}) AS (VALUES ${points})`,
      ...this.helperCtes,
    ];
    return `WITH ${[...header, ...ctes].join(",\n")}\n`;
  }
}

function horizonOf(c: CheckedNode): HorizonGuard | undefined {
  const n = c.node;
  return n.op === "join" || n.op === "attach_survival" ? n.horizon_guard : undefined;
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

/**
 * A source's own rows for reads outside a compiled graph: its table aliased `s`, narrowed by
 * `default_predicate`. No clock, row-level security or projection applies.
 */
export function sourceRowsSql(source: SourceSpec): CompiledStatement {
  const b = new Builder("");
  const table = tableSql(source.table_ref, (path) => b.bind(path));
  const where = source.default_predicate
    ? ` WHERE ${new GraphCompiler(NO_GRAPH, b).expr(source.default_predicate, {
        col: (name) => `s.${quoteIdent(name)}`,
        scalars: (name) => own(source.columns, name)?.scalar,
      })}`
    : "";
  return { sql: `${table} AS s${where}`, params: b.params };
}

function scalarsOf(rel: RelationType): Record<string, ScalarType> {
  const out: Record<string, ScalarType> = Object.fromEntries(
    Object.entries(rel.columns).map(([k, c]) => [k, c.scalar]),
  );
  if (rel.clocked) {
    out[CLOCK_POINT] = "date";
    out[CLOCK_LABEL] = "string";
  }
  for (const f of flagsOf(rel)) out[f] = "boolean";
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
    ...flagsOf(rel),
  ];
  const defaultOrder = (gc: GraphCompiler): string => {
    const entries = Object.entries(rel.columns);
    if (!entries.some(([, c]) => c.ordered_values?.length)) return "ALL";
    return [
      ...(rel.clocked ? [`o.${CLOCK_POINT_SAFE} ASC`] : []),
      ...entries.map(([name, c]) => {
        const col = `o.${quoteIdent(name)}`;
        if (!c.ordered_values?.length) return `${col} ASC NULLS LAST`;
        const cases = c.ordered_values
          .map((v, idx) => `WHEN ${gc.bindValue(v)} THEN ${idx}`)
          .join(" ");
        return `CASE ${col} ${cases} ELSE ${c.ordered_values.length} END ASC, ${col} ASC NULLS LAST`;
      }),
    ].join(", ");
  };
  const resolveOutputOrder = (gc: GraphCompiler): string => {
    // Preserve upstream sort_limit ordering through row-preserving operators and select renames.
    const byId = new Map(g.nodes.map((n) => [n.node.id, n]));
    let cur = byId.get(gc.resolve(outputId));
    const renameStack: Map<string, string>[] = [];
    for (let guard = 0; cur && guard < 16; guard++) {
      if (cur.alias_of) {
        cur = byId.get(gc.resolve(cur.alias_of));
        continue;
      }
      if (cur.node.op === "select") {
        const map = new Map<string, string>();
        for (const item of cur.node.columns) {
          if (!map.has(item.column)) map.set(item.column, item.as ?? item.column);
        }
        renameStack.push(map);
        cur = byId.get(gc.resolve(cur.node.input));
        continue;
      }
      const op = cur.node.op;
      if (op === "derive" || op === "filter" || op === "window") {
        cur = byId.get(gc.resolve(cur.node.input));
        continue;
      }
      if (cur.node.op === "sort_limit") {
        const mapped: { col: string; direction: "asc" | "desc" }[] = [];
        for (const o of cur.node.order_by) {
          let name: string | undefined = o.column;
          for (let i = renameStack.length - 1; i >= 0 && name; i--) {
            name = renameStack[i]!.get(name);
          }
          if (!name || !own(rel.columns, name)) return defaultOrder(gc);
          mapped.push({ col: name, direction: o.direction });
        }
        return [
          ...(rel.clocked ? [`o.${CLOCK_POINT_SAFE} ASC`] : []),
          ...mapped.map(
            ({ col, direction }) =>
              `o.${quoteIdent(col)} ${direction === "asc" ? "ASC" : "DESC"} NULLS LAST`,
          ),
        ].join(", ");
      }
      break;
    }
    return defaultOrder(gc);
  };
  const main = statement(g, salt, (gc) => {
    const needed = gc.ancestors([outputId]);
    const withSql = gc.withClause(needed);
    const order = resolveOutputOrder(gc);
    return `${withSql}SELECT ${select.map((c) => `o.${quoteIdent(c)}`).join(", ")} FROM ${quoteIdent(gc.resolve(outputId))} AS o ORDER BY ${order}`;
  });
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const reachable = new Set<string>();
  const markReachable = (id: string) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    const c = byId.get(id);
    if (!c) return;
    for (const input of c.alias_of ? [c.alias_of] : nodeInputs(c.node)) markReachable(input);
  };
  markReachable(outputId);
  const censor_probes: CensorProbe[] = [];
  for (const c of g.nodes) {
    if (!reachable.has(c.node.id)) continue;
    const n = c.node;
    const horizon = horizonOf(c);
    if (horizon?.policy === "exclude_immature") {
      const kGuard = c.type.layer === "entity" ? c.type.k_guard : undefined;
      const probe = statement(g, salt, (gc) => {
        const needed = gc.ancestors([primaryInput(n)!]);
        const guard = quoteIdent(guardCte(n.id));
        const body = () => `${guard} AS (${gc.guard(c, horizon)})`;
        const distinct = kGuard
          ? `, count(DISTINCT ${guard}.${quoteIdent(kGuard.key)}) AS distinct_n`
          : "";
        return `${gc.withClause(needed, body)}SELECT ${guard}.${CLOCK_POINT_SAFE} AS p, ${guard}.${quoteIdent(CLOCK_LABEL)} AS label, count(*) AS n${distinct} FROM ${guard} WHERE NOT ${quoteIdent(MATURITY_COLUMN)} GROUP BY 1, 2 ORDER BY 1`;
      });
      censor_probes.push({
        ...probe,
        node_id: n.id,
        amount: horizon.amount,
        unit: horizon.unit,
        ...(kGuard && { k_anonymity: kGuard.k }),
      });
    }
  }
  return {
    main,
    censor_probes,
    output_columns: g.output_columns,
    select_columns: select,
    output_scalars: scalarsOf(rel),
    column_suppression: Object.fromEntries(
      Object.entries(rel.columns)
        .filter(([, col]) => col.suppression_flags?.length)
        .map(([key, col]) => [key, col.suppression_flags!]),
    ),
  };
}
