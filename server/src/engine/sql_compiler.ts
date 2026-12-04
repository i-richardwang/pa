import {
  aggregateColumns,
  dependencies,
  validateQueryFeasibility,
  semanticQuery,
  type Dataset,
  type Formula,
  type Metric,
  type SemanticQuery,
} from "@pa/semantic";
import { buildDatasetRlsSql, type AuthorizedCatalog, type Principal } from "./access_control.ts";
import { ValidationError } from "./errors.ts";
import { visibleTimeContext, scopedTimeContext, type DataSnapshot } from "./snapshot_manager.ts";
import {
  aggregateSql,
  bind,
  comparisons,
  dimensionSql,
  filterSql,
  ident,
  type Leaf,
  type Params,
} from "./sql_expressions.ts";
import { evaluationPeriod, planTime, type Bucket } from "./time_plan.ts";

type Column = SemanticQuery["columns"][number];
type Measure = Exclude<Column, { kind: "calc" }>;
type Leg = {
  dataset: Dataset;
  buckets: Bucket[];
  filters: NonNullable<SemanticQuery["filters"]>;
  leaves: Map<string, { m: Leaf; alias: string }>;
};
function collect(c: AuthorizedCatalog, m: Metric, found = new Map<string, Metric>()) {
  if (!found.has(m.id)) {
    found.set(m.id, m);
    for (const id of dependencies(m)) collect(c, c.metrics.get(id)!, found);
  }
  return found;
}
function arithmetic(op: "+" | "-" | "*" | "/" | "pct_diff", left: string, right: string): string {
  if (op === "pct_diff") return arithmetic("/", arithmetic("-", left, right), right);
  return `CAST((${left} ${op} ${op === "/" ? `NULLIF(${right},0)` : right}) AS DOUBLE)`;
}
type Value = { sql: string; hidden: string };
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
    const metric = c.metrics.get(id)!;
    const masks = dependencies(metric)
      .map((dep) => visit(dep).hidden)
      .filter((s) => s !== "FALSE");
    for (const guard of metric.guards ?? [])
      masks.push(`coalesce(${visit(guard.support_metric).sql},0)<${bind(p, guard.threshold)}`);
    const hidden = masks.length ? `(${[...new Set(masks)].join(" OR ")})` : "FALSE";
    const raw = "dataset" in metric ? aliases.get(id)! : formula(metric.formula, visit);
    const sql = hidden === "FALSE" ? raw : `CASE WHEN NOT ${hidden} THEN ${raw} END`;
    const v = { sql, hidden };
    memo.set(id, v);
    return v;
  }
  return visit(m.id);
}

function groupingDimensions(c: AuthorizedCatalog, selected: string[], datasets: Dataset[]) {
  const dims = new Set<string>();
  for (const key of selected) {
    if (!c.dimensions.get(key)!.entity_label) {
      for (const d of datasets)
        for (const h of d.hierarchies) {
          const idx = h.levels.indexOf(key);
          for (const ancestor of h.levels.slice(0, Math.max(0, idx))) dims.add(ancestor);
        }
    }
    dims.add(key);
  }
  for (const d of datasets)
    for (const key of dims) {
      if (!d.dimensions.some((v) => v.id === key && !v.internal))
        throw new ValidationError(`Grouping level unavailable: ${key}`);
    }
  return [...dims];
}
function bucketTable(leg: Leg, p: Params) {
  const first = leg.leaves.values().next().value!.m;
  const rows = leg.buckets.map((b, i) => {
    const { from, to } = evaluationPeriod(first, b);
    return `(${bind(p, i)}::INTEGER,${bind(p, `${from}-01`)}::DATE,${bind(p, `${to}-01`)}::DATE,${bind(p, b.observation?.occurrence?.id ?? null)}::VARCHAR)`;
  });
  const sql = rows.length
    ? `VALUES ${rows.join(",")}`
    : "SELECT NULL::INTEGER,NULL::DATE,NULL::DATE,NULL::VARCHAR WHERE FALSE";
  return `(${sql}) b(_bucket,_from,_to,_wave)`;
}

function monthlyAverage(m: Leaf) {
  return m.time_contract.aggregation === "average" && m.agg.op !== "period_average";
}
function planLegs(c: AuthorizedCatalog, q: SemanticQuery, byColumn: Map<string, Bucket[]>) {
  const legs = new Map<string, Leg>(),
    aliases = new Map<string, Map<string, string>>();
  const measures = q.columns.filter((col): col is Measure => col.kind !== "calc");
  let serial = 0;
  for (const col of measures) {
    const mapping = new Map<string, string>();
    aliases.set(col.key, mapping);
    const buckets = byColumn.get(col.key)!;
    const filters = [...(q.filters ?? []), ...(col.kind === "metric" ? (col.filters ?? []) : [])];
    for (const m of collect(c, c.metrics.get(col.metric)!).values()) {
      if (
        buckets.some((b) => m.time_contract.time_constraints?.grain === "month" && b.from !== b.to)
      )
        throw new ValidationError(`${m.id} requires monthly comparison buckets`);
      if (
        buckets.some(
          (b) =>
            (m.time_contract.window === "ytd" || m.time_contract.time_constraints?.year_scoped) &&
            b.from.slice(0, 4) !== b.to.slice(0, 4),
        )
      )
        throw new ValidationError(`${m.id} requires buckets within a natural year`);
      if (!("dataset" in m)) continue;
      const key = JSON.stringify([
        m.dataset,
        buckets,
        m.time_contract.window,
        m.time_contract.aggregation === "last",
        monthlyAverage(m),
        filters,
      ]);
      let leg = legs.get(key);
      if (!leg) {
        leg = { dataset: c.datasets.get(m.dataset)!, buckets, filters, leaves: new Map() };
        legs.set(key, leg);
      }
      let leaf = leg.leaves.get(m.id);
      if (!leaf) {
        leaf = { m, alias: `_leaf${serial++}` };
        leg.leaves.set(m.id, leaf);
      }
      mapping.set(m.id, leaf.alias);
    }
  }
  return { legs: [...legs.values()], aliases, measures };
}
function planGrouping(
  c: AuthorizedCatalog,
  q: SemanticQuery,
  datasets: Dataset[],
  measures: Measure[],
) {
  const dimensions = groupingDimensions(c, q.dimensions ?? [], datasets);
  if (dimensions.length !== (q.dimensions?.length ?? 0)) {
    const diagnostics = validateQueryFeasibility(c, { ...q, dimensions });
    if (diagnostics.length)
      throw new ValidationError("Incompatible hierarchy grouping", diagnostics);
  }
  const dimKeys = dimensions.map((_, i) => `_d${i}`);
  const labels = dimensions.flatMap((id, i) => {
    const label = c.dimensions.get(id)?.entity_label;
    return label && !dimensions.includes(label) ? [{ id: label, dim: i }] : [];
  });
  const outputKeys = [
    "bucket_idx",
    ...dimensions,
    ...new Set(labels.map((l) => l.id)),
    ...q.columns.map((v) => v.key),
  ];
  if (new Set(outputKeys).size !== outputKeys.length)
    throw new ValidationError("Duplicate result field");
  const grandMask = (1n << BigInt(dimKeys.length)) - 1n;
  const bit = (i: number) => 1n << BigInt(dimKeys.length - i - 1);
  const masks = new Set([
    0n,
    ...(q.summary ? [grandMask] : []),
    ...measures
      .filter((m) => m.kind === "percent_of_total")
      .map((m) => bit(dimensions.indexOf(m.over_dimension))),
  ]);
  const groups = [...masks].map(
    (mask) => `(${["_bucket", ...dimKeys.filter((_, i) => !(mask & bit(i)))].join(", ")})`,
  );
  // Each GROUPING mask stays within DuckDB INTEGER even for wide grouping keys.
  const chunks = Array.from({ length: Math.ceil(dimKeys.length / 31) }, (_, i) =>
    dimKeys.slice(i * 31, i * 31 + 31),
  );
  const pack = (parts: string[]) =>
    parts.length > 1 ? `[${parts.join(", ")}]` : (parts[0] ?? "0");
  const maskSql = (mask: bigint) =>
    pack(
      chunks.map((chunk, i) =>
        String(
          (mask >> BigInt(dimKeys.length - i * 31 - chunk.length)) &
            ((1n << BigInt(chunk.length)) - 1n),
        ),
      ),
    );
  const gid = pack(chunks.map((chunk) => `CAST(GROUPING(${chunk}) AS INTEGER)`));
  const grand = maskSql(grandMask),
    detail = maskSql(0n);
  const keys = ["_bucket", ...dimKeys, "_gid"];
  return {
    dimensions,
    dimKeys,
    labels,
    grand,
    detail,
    denominator: (i: number) => maskSql(bit(i)),
    groups,
    gid,
    keys,
  };
}
const same = (left: string, right: string, ks: string[]) =>
  ks.map((k) => `${left}.${k} IS NOT DISTINCT FROM ${right}.${k}`).join(" AND ");

function aggregateLeg(
  c: AuthorizedCatalog,
  leg: Leg,
  i: number,
  datasetIndex: number,
  grouping: ReturnType<typeof planGrouping>,
  params: Params,
) {
  const d = leg.dataset,
    period = ident(d.time_columns.period_month);
  const { dimensions, dimKeys, labels, gid, groups, grand, keys } = grouping;
  const source = c.manifest.time_sources.find((s) => s.id === d.time_source)!;
  const bucket = bucketTable(leg, params);
  const pred =
    source.kind === "observation"
      ? `${dimensionSql(d, source.observation.id_dimension)}=b._wave`
      : `${period} BETWEEN b._from AND b._to`;
  const conditions = [pred, ...filterSql(d, leg.filters, params)];
  const dimSelect = dimensions.map((id, j) => `${dimensionSql(d, id)} AS ${dimKeys[j]}`);
  const labelSelect = labels.map((l, j) => {
    const alias = `_label${i}_${j}`;
    const value = dimensionSql(d, l.id);
    return `CASE WHEN ${dimKeys[l.dim]} IS NOT NULL AND count(${value})>0 THEN struct_pack(stamp:=max(${period}) FILTER(WHERE ${value} IS NOT NULL), label:=arg_max(${value},${period})) END AS ${alias}`;
  });
  const aggs = [...leg.leaves.values()].map(({ m, alias }) => {
    const expr = aggregateSql(m, period, params);
    return `${source.kind === "observation" ? `CASE WHEN max(b._wave) IS NOT NULL THEN ${expr} END` : expr} AS ${alias}`;
  });
  const select = ["_bucket", ...dimSelect, `${gid} AS _gid`, ...labelSelect, ...aggs];
  const monthly = monthlyAverage(leg.leaves.values().next().value!.m);
  const ctes = [
    `${monthly ? `months${i}` : `leg${i}`} AS (SELECT ${select.join(", ")} FROM ${bucket} LEFT JOIN fact${datasetIndex} ON ${conditions.join(" AND ")} GROUP BY ${monthly ? `${period}, ` : ""}GROUPING SETS (${groups.join(",")}) ${dimKeys.length ? `HAVING count(${period})>0 OR ${gid}=${grand}` : ""})`,
  ];
  if (monthly) {
    const values = [...leg.leaves.values()].map(
      ({ alias }) => `CAST(avg(${alias}) AS DOUBLE) AS ${alias}`,
    );
    const latestLabels = labels.map((_, j) => `max(_label${i}_${j}) AS _label${i}_${j}`);
    ctes.push(
      `leg${i} AS (SELECT ${[...keys, ...latestLabels, ...values].join(", ")} FROM months${i} GROUP BY ${keys})`,
    );
  }
  return ctes;
}

export function compileQuery(
  c: AuthorizedCatalog,
  snap: DataSnapshot,
  principal: Principal,
  input: unknown,
  rowLimit?: number,
) {
  const diagnostics = validateQueryFeasibility(c, input);
  if (diagnostics.length) throw new ValidationError("Invalid semantic query", diagnostics);
  const q = semanticQuery.parse(input),
    params: Params = [],
    ctes: string[] = [];
  const timeContext = scopedTimeContext(snap, principal);
  const time = planTime(c, q, timeContext, snap.asOfMonth);
  const { legs, aliases, measures } = planLegs(c, q, time.byColumn);
  const datasets = [...new Set(legs.map((l) => l.dataset))];
  const grouping = planGrouping(c, q, datasets, measures);
  const { dimensions, dimKeys, labels, grand, detail, denominator, keys } = grouping;
  for (const [i, d] of datasets.entries()) {
    const applicable = legs.filter((leg) => leg.dataset === d);
    const source = c.manifest.time_sources.find((s) => s.id === d.time_source)!;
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
      SELECT ${projection} FROM read_parquet(${bind(params, snap.files.get(d.id)!)})
      ${rls ? `WHERE ${rls}` : ""})`);
  }
  let aligned = "";
  for (const [i, leg] of legs.entries()) {
    ctes.push(...aggregateLeg(c, leg, i, datasets.indexOf(leg.dataset), grouping, params));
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
    const v = evaluate(c, c.metrics.get(col.metric)!, aliases.get(col.key)!, params);
    const absent = time.byColumn
      .get(col.key)!
      .flatMap((b, i) => (b.observation?.status === "not_observed" ? [bind(params, i)] : []));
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
  const colAlias = (key: string) => cols.get(key)!.alias;
  const projections = new Map<string, string>();
  function projectColumn(key: string): string {
    const { col, alias, mask } = cols.get(key)!;
    if (!projections.has(key)) {
      const i = col.kind === "calc" ? -1 : measures.indexOf(col);
      const sql =
        col.kind === "calc"
          ? arithmetic(col.expr.op, projectColumn(col.expr.left), projectColumn(col.expr.right))
          : `_v${i}`;
      const hidden =
        col.kind === "calc"
          ? `(${cols.get(col.expr.left)!.mask} OR ${cols.get(col.expr.right)!.mask})`
          : `_masked${i}`;
      projections.set(key, `${sql} AS ${alias}, ${hidden} AS ${mask}`);
    }
    return alias;
  }
  for (const col of q.columns) projectColumn(col.key);
  ctes.push(`computed AS (SELECT *, ${[...projections.values()].join(", ")} FROM shares)`);
  const having = (q.having ?? []).map(
    (h) => `${colAlias(h.column)} ${comparisons[h.op]} ${bind(params, h.value)}`,
  );
  ctes.push(
    `eligible AS (SELECT * FROM computed ${having.length ? `WHERE _gid<>${detail} OR (${having.join(" AND ")})` : ""})`,
  );
  function orderDimension(i: number, prefix = "") {
    const col = `${prefix}${dimKeys[i]}`;
    const list = c.dimensions.get(dimensions[i])!.value_order;
    return list
      ? `CASE ${col} ${list.map((v, idx) => `WHEN ${bind(params, v)} THEN ${idx}`).join(" ")} ELSE ${list.length} END`
      : col;
  }
  const sort = q.sort,
    anchor = time.axis.findLastIndex((b) => b.kind === "primary");
  const ranking =
    sort?.by === "dimension"
      ? orderDimension(dimensions.indexOf(sort.dimension!))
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
  const order = dimKeys.map((_, i) => orderDimension(i, "e."));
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
    timeContext: visibleTimeContext(c, timeContext),
    datasets,
  };
}
