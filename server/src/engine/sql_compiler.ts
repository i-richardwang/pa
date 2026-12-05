import {
  requireReference,
  aggregateColumns,
  dependencies,
  validateQueryFeasibility,
  semanticQuery,
  type Formula,
  type Metric,
} from "@pa/semantic";
import { buildDatasetRlsSql, type AuthorizedCatalog, type Principal } from "./access_control.ts";
import { ValidationError } from "./errors.ts";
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
  totalsOnly = false,
) {
  const diagnostics = validateQueryFeasibility(c, input, { as_of_month: snap.asOfMonth });
  if (diagnostics.length) throw new ValidationError(diagnostics[0].message, diagnostics);
  const q = semanticQuery.parse(input),
    params: Params = [],
    ctes: string[] = [];
  const timeContext = authorizedTimeContext(c, snap, principal);
  const time = planTime(
    c,
    q,
    timeContext,
    snap.asOfMonth,
    snap.datasetThrough,
    snap.snapshotMonths,
    !totalsOnly,
  );
  const { legs, aliases, measures } = planLegs(c, q, time.byColumn);
  const datasets = [...new Set(legs.map((l) => l.dataset))];
  const grouping = totalsOnly
    ? planGrouping(c, { ...q, dimensions: [], summary: undefined }, [], [])
    : planGrouping(c, q, datasets, measures);
  const { dimensions, dimKeys, labels, grand, detail, denominator, keys } = grouping;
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
    if (totalsOnly) {
      masks.push(`a._h${i} AS _masked${i}`);
      return arithmetic("/", `a._m${i}`, `a._m${i}`);
    }
    const j = dimensions.indexOf(col.over_dimension),
      den = `den${i}`;
    joins.push(
      `LEFT JOIN metrics ${den} ON ${same("a", den, ["_bucket", ...dimKeys.filter((_, idx) => idx !== j)])} AND ${den}._gid=CASE WHEN a._gid=${grand} THEN ${grand} ELSE ${denominator(j)} END`,
    );
    masks.push(`(COALESCE(a._h${i}, FALSE) OR COALESCE(${den}._h${i}, FALSE)) AS _masked${i}`);
    return arithmetic("/", `a._m${i}`, `${den}._m${i}`);
  });
  ctes.push(
    `shares AS (SELECT a.*, ${masks.join(",")}, ${fractions.map((sql, i) => `${sql} AS _v${i}`).join(",")} FROM metrics a ${joins.join(" ")} WHERE a._gid=${detail} ${q.summary ? `OR a._gid=${grand}` : ""})`,
  );
  const cols = new Map(
    q.columns.map((col, i) => [col.key, { col, alias: `_out${i}`, mask: `_hidden${i}` }]),
  );
  const colAlias = (key: string) => requireReference(cols, key).alias;
  const projections = new Map<string, string>();
  function projectColumn(key: string): string {
    const { col, alias, mask } = requireReference(cols, key);
    if (!projections.has(key)) {
      const i = col.kind === "calc" ? -1 : measures.indexOf(col);
      const sql =
        col.kind === "calc"
          ? arithmetic(col.expr.op, projectColumn(col.expr.left), projectColumn(col.expr.right))
          : `_v${i}`;
      const hidden =
        col.kind === "calc"
          ? `(${requireReference(cols, col.expr.left).mask} OR ${requireReference(cols, col.expr.right).mask})`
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
  const having = (q.having ?? []).map(
    (h) => `${colAlias(h.column)} ${comparisons[h.op]} ${bind(params, h.value)}`,
  );
  ctes.push(
    `eligible AS (SELECT * FROM ${rows} ${having.length ? `WHERE _gid<>${detail} OR (${having.join(" AND ")})` : ""})`,
  );
  function orderDimension(i: number, prefix = "") {
    const col = `${prefix}${dimKeys[i]}`;
    const list = requireReference(c.dimensions, dimensions[i]).value_order;
    return list
      ? `CASE ${col} ${list.map((v, idx) => `WHEN ${bind(params, v)} THEN ${idx}`).join(" ")} ELSE ${list.length} END`
      : col;
  }
  const sort = totalsOnly ? undefined : q.sort,
    anchor = time.axis.findLastIndex((b) => b.kind === "primary");
  const ranking =
    sort?.dimension !== undefined
      ? orderDimension(dimensions.indexOf(sort.dimension))
      : sort
        ? colAlias(sort.by)
        : "";
  let from = "eligible e";
  if (sort && dimensions.length) {
    ctes.push(
      `ranked AS (SELECT ${dimKeys},row_number() OVER(ORDER BY ${ranking} ${sort.direction} NULLS LAST,${dimKeys}) AS _rank FROM eligible WHERE _bucket=${bind(params, anchor)} AND _gid=${detail})`,
    );
    from += ` LEFT JOIN ranked r ON e._gid=${detail} AND ${same("e", "r", dimKeys)}`;
    if (sort.limit) from += ` WHERE e._gid<>${detail} OR r._rank<=${bind(params, sort.limit)}`;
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
