import {
  requireReference,
  aggregateColumns,
  dependencies,
  validateQueryFeasibility,
  semanticQuery,
  type CalcOperand,
  type Formula,
  type Metric,
  type TimeContext,
} from "@pa/semantic";
import { buildDatasetRlsSql, type AuthorizedCatalog, type Principal } from "./access_control.ts";
import { ForbiddenError, ValidationError } from "./errors.ts";
import { authorizedTimeContext, type DataSnapshot } from "./snapshot_manager.ts";
import { bind, comparisons, ident, type Params } from "./sql_expressions.ts";
import { aggregateLeg, planGrouping, planLegs } from "./sql_aggregation.ts";
import { planTime } from "./time_plan.ts";

function arithmetic(op: "+" | "-" | "*" | "/" | "pct_diff", left: string, right: string): string {
  if (op === "pct_diff") return arithmetic("/", arithmetic("-", left, right), right);
  return `CAST((${left} ${op} ${op === "/" ? `NULLIF(${right},0)` : right}) AS DOUBLE)`;
}
type Value = { sql: string; hidden: string; supported?: string };
function formula(f: Formula, metric: (id: string) => Value): string {
  if ("metric" in f) {
    const v = metric(f.metric);
    return f.missing === "zero" ? `coalesce(${v.sql},0)` : v.sql;
  }
  if (f.op === "availability_guard")
    return `CASE WHEN ${formula(f.availability, metric)}>0 THEN ${formula(f.value, metric)} END`;
  return arithmetic(
    ({ ratio: "/", add: "+", sub: "-", mul: "*" } as const)[f.op],
    formula(f.left, metric),
    formula(f.right, metric),
  );
}
function evaluate(c: AuthorizedCatalog, m: Metric, aliases: Map<string, string>, p: Params): Value {
  const memo = new Map<string, Value>();
  function visit(id: string): Value {
    const seen = memo.get(id);
    if (seen) return seen;
    const metric = requireReference(c.metrics, id);
    const children = dependencies(metric).map((dep) => visit(dep));
    const supported = children.flatMap((dep) => (dep.supported ? [dep.supported] : []));
    const masks = children.map((dep) => dep.hidden).filter((s) => s !== "FALSE");
    const raw =
      "dataset" in metric ? requireReference(aliases, id) : formula(metric.formula, visit);
    for (const guard of metric.guards ?? []) {
      supported.push(`${visit(guard.support_metric).sql} IS NOT NULL`);
      masks.push(
        `(${raw} IS NOT NULL AND coalesce(${visit(guard.support_metric).sql}<${bind(p, guard.threshold)},FALSE))`,
      );
    }
    const hidden = masks.length ? `(${[...new Set(masks)].join(" OR ")})` : "FALSE";
    const support = [...new Set(supported)].join(" AND ") || undefined;
    const allowed = [
      ...(support ? [support] : []),
      ...(hidden === "FALSE" ? [] : [`NOT ${hidden}`]),
    ].join(" AND ");
    const sql = allowed ? `CASE WHEN ${allowed} THEN ${raw} END` : raw;
    const v = { sql, hidden, supported: support };
    memo.set(id, v);
    return v;
  }
  return visit(m.id);
}

const same = (left: string, right: string, ks: string[]) =>
  ks.map((k) => `${left}.${k} IS NOT DISTINCT FROM ${right}.${k}`).join(" AND ");

export function compileQuery(
  c: AuthorizedCatalog,
  snap: DataSnapshot,
  principal: Principal,
  input: unknown,
  rowLimit?: number,
  totalsOf?: { time: ReturnType<typeof planTime>; timeContext: TimeContext },
) {
  const diagnostics = validateQueryFeasibility(c, input, {
    as_of_month: totalsOf?.time.anchor ?? snap.asOfMonth,
  });
  if (diagnostics[0]?.code === "invalid_query")
    throw new ValidationError(diagnostics[0].message, diagnostics);
  const q = semanticQuery.parse(input);
  if (q.columns.some((col) => col.kind !== "calc" && c.scopeBlockedMetrics.has(col.metric)))
    throw new ForbiddenError("No applicable organization or department scope");
  if (diagnostics.length) throw new ValidationError(diagnostics[0].message, diagnostics);
  const params: Params = [],
    ctes: string[] = [];
  const timeContext = totalsOf?.timeContext ?? authorizedTimeContext(c, snap, principal);
  const time = planTime(
    c,
    q,
    timeContext,
    snap.asOfMonth,
    snap.datasetThrough,
    snap.snapshotMonths,
    totalsOf?.time,
  );
  const { legs, aliases, measures } = planLegs(c, q, time.byColumn);
  const datasets = [...new Set(legs.map((l) => l.dataset))];
  const grouping = totalsOf
    ? planGrouping(c, { ...q, dimensions: [], summary: undefined, sort: undefined }, [], [])
    : planGrouping(c, q, datasets, measures);
  const {
    dimensions,
    dimKeys,
    labels,
    detail,
    dimensionBit,
    rankingMask,
    rankingKeys,
    numerators,
    outputMasks,
    keys,
  } = grouping;
  for (const [i, d] of datasets.entries()) {
    const applicable = legs.filter((leg) => leg.dataset === d);
    const source = requireReference(c.timeSources, d.time_source);
    const members = new Set([
      ...dimensions,
      ...labels.map((label) => label.id),
      ...applicable.flatMap((leg) => leg.filters.map((f) => f.dimension)),
    ]);
    if (source.kind === "observation") members.add(source.observation.id_dimension);
    const physical = new Set([
      d.time_columns.period_month,
      ...d.dimensions.filter((dim) => members.has(dim.id)).map((dim) => dim.column),
    ]);
    for (const leg of applicable)
      for (const { m } of leg.leaves.values())
        for (const col of aggregateColumns(m)) physical.add(col);
    const rls = buildDatasetRlsSql(c, d, principal, params);
    const projection = [...physical].map(ident).join(", ");
    ctes.push(`fact${i} AS ${applicable.length > 1 ? "MATERIALIZED" : ""} (
      SELECT ${projection} FROM read_parquet(${bind(params, requireReference(snap.files, d.id))})
      ${rls ? `WHERE ${rls}` : ""})`);
  }
  let aligned = "";
  for (const [i, leg] of legs.entries()) {
    ctes.push(...aggregateLeg(c, snap, leg, i, datasets.indexOf(leg.dataset), grouping, params));
    if (!aligned) {
      aligned = `leg${i}`;
      continue;
    }
    const right = `leg${i}`,
      next = `aligned${i}`,
      exclude = keys.join(",");
    ctes.push(
      `${next} AS (SELECT ${keys.map((k) => `coalesce(a.${k},b.${k}) AS ${k}`).join(",")}, a.* EXCLUDE(${exclude}), b.* EXCLUDE(${exclude}) FROM ${aligned} a FULL OUTER JOIN ${right} b ON ${same("a", "b", keys)})`,
    );
    aligned = next;
  }
  const values = measures.map((col) => {
    const v = evaluate(
      c,
      requireReference(c.metrics, col.metric),
      requireReference(aliases, col.key),
      params,
    );
    const absent = requireReference(time.byColumn, col.key).flatMap((b, i) =>
      b.observation && !b.observation.occurrence ? [bind(params, i)] : [],
    );
    if (!absent.length) return v;
    const released = `_bucket NOT IN (${absent.join(",")})`;
    return {
      sql: `CASE WHEN ${released} THEN ${v.sql} END`,
      hidden: `(${released} AND ${v.hidden})`,
    };
  });
  ctes.push(
    `metrics AS (SELECT ${keys}, ${[
      ...labels.map((_, i) => {
        const picked =
          legs.length === 1 ? `_label0_${i}` : `greatest(${legs.map((_, j) => `_label${j}_${i}`)})`;
        return `(${picked}).label AS _label${i}`;
      }),
      ...values.flatMap((v, i) => [`${v.sql} AS _m${i}`, `${v.hidden} AS _h${i}`]),
    ].join(",")} FROM ${aligned})`,
  );
  const joins: string[] = [];
  const masks: string[] = [];
  const fractions = measures.map((col, i) => {
    if (col.kind !== "percent_of_total") {
      masks.push(`a._h${i} AS _masked${i}`);
      return `a._m${i}`;
    }
    if (totalsOf) {
      masks.push(`a._h${i} AS _masked${i}`);
      return arithmetic("/", `a._m${i}`, `a._m${i}`);
    }
    const j = dimensions.indexOf(col.over_dimension),
      den = `den${i}`;
    joins.push(
      `LEFT JOIN metrics ${den} ON ${same("a", den, ["_bucket", ...dimKeys.filter((_, idx) => idx !== j)])} AND ${den}._gid=(a._gid | ${dimensionBit(j)})`,
    );
    masks.push(`(COALESCE(a._h${i}, FALSE) OR COALESCE(${den}._h${i}, FALSE)) AS _masked${i}`);
    return arithmetic("/", `a._m${i}`, `${den}._m${i}`);
  });
  ctes.push(
    `shares AS (SELECT a.*, ${masks.join(",")}, ${fractions.map((sql, i) => `${sql} AS _v${i}`).join(",")} FROM metrics a ${joins.join(" ")} WHERE a._gid IN (${numerators}))`,
  );
  const cols = new Map(
    q.columns.map((col, i) => [col.key, { col, alias: `_out${i}`, mask: `_hidden${i}` }]),
  );
  const colAlias = (key: string) => requireReference(cols, key).alias;
  const projections = new Map<string, string>();
  const maskFor = (value: CalcOperand) =>
    typeof value === "string" ? requireReference(cols, value).mask : "FALSE";
  const operand = (value: CalcOperand) =>
    typeof value === "string" ? projectColumn(value) : bind(params, value.literal);
  function projectColumn(key: string): string {
    const { col, alias, mask } = requireReference(cols, key);
    if (!projections.has(key)) {
      const i = col.kind === "calc" ? -1 : measures.indexOf(col);
      const sql =
        col.kind === "calc"
          ? arithmetic(col.expr.op, operand(col.expr.left), operand(col.expr.right))
          : `_v${i}`;
      const hidden =
        col.kind === "calc"
          ? `(${maskFor(col.expr.left)} OR ${maskFor(col.expr.right)})`
          : `_masked${i}`;
      projections.set(key, `${sql} AS ${alias}, ${hidden} AS ${mask}`);
    }
    return alias;
  }
  for (const col of q.columns) projectColumn(col.key);
  ctes.push(`computed AS (SELECT *, ${[...projections.values()].join(", ")} FROM shares)`);
  let rows = "computed";
  const missingBuckets = time.axis.flatMap((b, i) =>
    b.observation?.status === "no_release" && !b.observation.occurrence ? [i] : [],
  );
  if (dimKeys.length && missingBuckets.length) {
    // 未发布的桶只沿用已出现的分组坐标，避免把无数据的分类当作真实零值。
    const visibleKeys = [...dimKeys, ...labels.map((_, i) => `_label${i}`)];
    const fields = [
      ...dimKeys,
      ...labels.map((_, i) => `first(_label${i} ORDER BY _bucket DESC) AS _label${i}`),
    ];
    ctes.push(
      `coordinates AS (SELECT ${fields} FROM computed WHERE _gid=0 AND _bucket NOT IN (${missingBuckets}) GROUP BY ${dimKeys})`,
    );
    const values = [...cols.values()].flatMap(({ alias, mask }) => [
      `NULL::DOUBLE AS ${alias}`,
      `FALSE AS ${mask}`,
    ]);
    ctes.push(
      `all_periods AS (SELECT * FROM computed UNION ALL BY NAME SELECT b._bucket,0 AS _gid,${visibleKeys},${values} FROM coordinates d CROSS JOIN (VALUES ${missingBuckets.map((i) => `(${i})`).join(",")}) b(_bucket) WHERE NOT EXISTS (SELECT 1 FROM computed c WHERE c._gid=0 AND c._bucket=b._bucket AND ${same("d", "c", dimKeys)}))`,
    );
    rows = "all_periods";
  }
  const having = (q.having ?? []).map((h) => {
    const { alias, mask } = requireReference(cols, h.column);
    const predicate =
      "value" in h
        ? `${alias} ${comparisons[h.op]} ${bind(params, h.value)}`
        : `${alias} ${h.op === "is_null" ? "IS NULL" : "IS NOT NULL"}`;
    return `NOT ${mask} AND (${predicate})`;
  });
  ctes.push(
    `eligible AS (SELECT * FROM ${rows} WHERE _gid IN (${outputMasks}) ${having.length ? `AND (_gid<>${detail} OR (${having.join(" AND ")}))` : ""})`,
  );
  function orderDimension(i: number, prefix = "") {
    const col = `${prefix}${dimKeys[i]}`;
    const list = requireReference(c.dimensions, dimensions[i]).value_order;
    return list
      ? `CASE ${col} ${list.map((v, idx) => `WHEN ${bind(params, v)} THEN ${idx}`).join(" ")} ELSE ${list.length} END`
      : col;
  }
  const sort = totalsOf ? undefined : q.sort;
  let from = "eligible e";
  if (sort && dimensions.length) {
    let source: string, ranking: string;
    if (sort.kind === "dimension") {
      const primary = time.axis.flatMap((b, i) => (b.kind === "primary" ? [i] : []));
      ctes.push(
        `primary_coordinates AS (SELECT DISTINCT ${rankingKeys} FROM eligible WHERE _gid=${detail} AND ${primary.length ? `_bucket IN (${primary})` : "FALSE"})`,
      );
      source = "primary_coordinates";
      ranking = orderDimension(dimensions.indexOf(sort.dimension));
    } else {
      const anchor = bind(
        params,
        time.axis.findLastIndex((b) => b.kind === "primary"),
      );
      const candidates = rankingMask
        ? `computed g WHERE g._bucket=${anchor} AND g._gid=${rankingMask}
          AND EXISTS (SELECT 1 FROM eligible d WHERE d._bucket=g._bucket AND d._gid=${detail} AND ${same("d", "g", rankingKeys)})`
        : `eligible WHERE _bucket=${anchor} AND _gid=${detail}`;
      ctes.push(`rank_candidates AS (SELECT * FROM ${candidates})`);
      source = "rank_candidates";
      ranking = colAlias(sort.column);
    }
    ctes.push(
      `ranked AS (SELECT ${rankingKeys},row_number() OVER(ORDER BY ${ranking} ${sort.direction} NULLS LAST,${rankingKeys}) AS _rank FROM ${source})`,
    );
    from += ` LEFT JOIN ranked r ON e._gid=${detail} AND ${same("e", "r", rankingKeys)}`;
    if (sort.limit)
      from += ` WHERE e._gid<>${detail} OR r._rank<=${bind(params, sort.limit.count)}`;
  }
  const order = dimKeys.flatMap((k, i) =>
    c.dimensions.get(dimensions[i])?.value_order ? [orderDimension(i, "e."), `e.${k}`] : [`e.${k}`],
  );
  const output = [
    ...keys,
    ...labels.map((_, i) => `_label${i}`),
    ...q.columns.map((col) => colAlias(col.key)),
    ...Array.from(cols.values(), (c) => c.mask),
  ].map((k) => (k === "_gid" ? `CAST(e._gid<>${detail} AS INTEGER) AS _gid` : `e.${k}`));
  if (rowLimit !== undefined) output.push("CAST(count(*) OVER() AS DOUBLE) AS _size");
  const ordering = [
    "e._bucket",
    "e._gid",
    ...(sort && dimensions.length ? ["r._rank NULLS LAST"] : []),
    ...order,
  ];
  const limit = rowLimit === undefined ? "" : `LIMIT ${bind(params, rowLimit + 1)}`;
  const sql = `WITH ${ctes.join(",\n")}
    SELECT ${output.join(", ")} FROM ${from}
    ORDER BY ${ordering.join(", ")} ${limit}`;
  return {
    sql,
    params,
    q,
    dimensions,
    labels,
    time,
    timeContext,
    datasets,
  };
}
