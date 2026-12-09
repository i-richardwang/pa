import {
  requireReference,
  completeGroupingDimensions,
  rankingGrain,
  dependencies,
  type Bucket,
  type Dataset,
  type Metric,
  type SemanticQuery,
} from "@pa/semantic";
import type { AuthorizedCatalog } from "./access_control.ts";
import { ValidationError } from "./errors.ts";
import type { DataSnapshot } from "./snapshot_manager.ts";
import {
  aggregateSql,
  bind,
  dimensionSql,
  filterSql,
  ident,
  type Leaf,
  type Params,
} from "./sql_expressions.ts";
import { calendarBounds, calendarPredicate, resolveMetricPeriods } from "./time_plan.ts";

type Column = SemanticQuery["columns"][number];
type Measure = Exclude<Column, { kind: "calc" }>;
type Leg = {
  dataset: Dataset;
  periodMetric: Leaf;
  buckets: Bucket[];
  filters: NonNullable<SemanticQuery["filters"]>;
  leaves: Map<string, { m: Leaf; alias: string }>;
};
function collect(c: AuthorizedCatalog, m: Metric, found = new Map<string, Metric>()) {
  if (!found.has(m.id)) {
    found.set(m.id, m);
    for (const id of dependencies(m)) collect(c, requireReference(c.metrics, id), found);
  }
  return found;
}
function bucketTable(leg: Leg, snap: DataSnapshot, p: Params) {
  const rows = leg.buckets.map((b, i) => {
    const { scan } = resolveMetricPeriods(leg.periodMetric, b);
    const index = bind(p, i);
    const [from, until] = calendarBounds(scan, p);
    const wave = bind(p, b.observation?.occurrence?.id ?? null);
    const released = !b.observation || !!b.observation.occurrence;
    const available =
      released &&
      (leg.dataset.period_mode !== "ytd_snapshot" ||
        snap.snapshotMonths.get(leg.dataset.id)?.has(scan.to) === true);
    return `(${index}::INTEGER,${from},${until},${wave}::VARCHAR,${available})`;
  });
  const sql = rows.length
    ? `VALUES ${rows.join(",")}`
    : "SELECT NULL::INTEGER,NULL::DATE,NULL::DATE,NULL::VARCHAR,NULL::BOOLEAN WHERE FALSE";
  return `(${sql}) b(_bucket,_from,_until,_wave,_available)`;
}

function monthlyAverage(m: Leaf) {
  return m.time_contract.aggregation === "average" && m.agg.op !== "period_average";
}
export function planLegs(c: AuthorizedCatalog, q: SemanticQuery, byColumn: Map<string, Bucket[]>) {
  const legs = new Map<string, Leg>(),
    aliases = new Map<string, Map<string, string>>();
  const measures = q.columns.filter((col): col is Measure => col.kind !== "calc");
  let serial = 0;
  for (const col of measures) {
    const mapping = new Map<string, string>();
    aliases.set(col.key, mapping);
    const buckets = requireReference(byColumn, col.key);
    const filters = [...(q.filters ?? []), ...(col.kind === "metric" ? (col.filters ?? []) : [])];
    for (const m of collect(c, requireReference(c.metrics, col.metric)).values()) {
      if (
        buckets.some((b) => m.time_contract.time_constraints?.grain === "month" && b.from !== b.to)
      )
        throw ValidationError.at({
          code: "month_required",
          field: "time",
          message: `「${m.title}」要求按月分桶，所选主期间或对比期间包含非单月期间`,
          suggestion: "请选择单月或按月分桶的时间设置。",
        });
      if (
        buckets.some(
          (b) =>
            (m.time_contract.window === "ytd" || m.time_contract.time_constraints?.year_scoped) &&
            b.from.slice(0, 4) !== b.to.slice(0, 4),
        )
      )
        throw ValidationError.at({
          code: "year_required",
          field: "time",
          message: `「${m.title}」要求汇总期间位于同一自然年内`,
          suggestion: "请按年分桶或选择同一自然年内的期间。",
        });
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
        leg = {
          periodMetric: m,
          dataset: requireReference(c.datasets, m.dataset),
          buckets,
          filters,
          leaves: new Map(),
        };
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
export function planGrouping(
  c: AuthorizedCatalog,
  q: SemanticQuery,
  datasets: Dataset[],
  measures: Measure[],
) {
  const hierarchies = datasets.flatMap((d) => d.hierarchies);
  const dimensions = completeGroupingDimensions(q, c.dimensions, hierarchies);
  const dimKeys = dimensions.map((_, i) => `_d${i}`);
  const labels = dimensions.flatMap((id, i) => {
    const label = c.dimensions.get(id)?.entity_label;
    return label && !dimensions.includes(label) ? [{ id: label, dim: i }] : [];
  });
  const grand = 2 ** dimKeys.length - 1;
  const bit = (i: number) => 1 << (dimKeys.length - i - 1);
  const sort = q.sort;
  const rankingLevel =
    sort?.kind === "dimension" ? sort.limit && sort.dimension : sort?.limit?.level;
  const rankingDimensions = rankingLevel
    ? rankingGrain(rankingLevel, dimensions, hierarchies)
    : dimensions;
  const rankingMask = dimensions.reduce(
    (mask, id, i) => (rankingDimensions.includes(id) ? mask : mask | bit(i)),
    0,
  );
  const rankingKeys = dimKeys.filter((_, i) => !(rankingMask & bit(i)));
  const outputMasks = [...new Set([0, ...(q.summary ? [grand] : [])])];
  // Ranking at a coarser grain recomputes metrics from their leaf aggregations.
  const numerators = new Set([...outputMasks, ...(sort?.kind === "column" ? [rankingMask] : [])]);
  const masks = new Set(numerators);
  for (const col of measures)
    if (col.kind === "percent_of_total")
      for (const mask of numerators) masks.add(mask | bit(dimensions.indexOf(col.over_dimension)));
  const groups = [...masks].map(
    (mask) => `(${["_bucket", ...dimKeys.filter((_, i) => !(mask & bit(i)))].join(", ")})`,
  );
  const gid = dimKeys.length ? `CAST(GROUPING(${dimKeys}) AS INTEGER)` : "0";
  const keys = ["_bucket", ...dimKeys, "_gid"];
  return {
    dimensions,
    dimKeys,
    labels,
    grand,
    detail: 0,
    dimensionBit: bit,
    rankingMask,
    rankingKeys,
    numerators: [...numerators],
    outputMasks,
    groups,
    gid,
    keys,
  };
}
export function aggregateLeg(
  c: AuthorizedCatalog,
  snap: DataSnapshot,
  leg: Leg,
  i: number,
  datasetIndex: number,
  grouping: ReturnType<typeof planGrouping>,
  params: Params,
) {
  const d = leg.dataset,
    period = ident(d.time_columns.period_month);
  const { dimensions, dimKeys, labels, gid, groups, grand, keys } = grouping;
  const source = requireReference(c.timeSources, d.time_source);
  const bucket = bucketTable(leg, snap, params);
  const pred =
    source.kind === "observation"
      ? `${dimensionSql(d, source.observation.id_dimension)}=b._wave`
      : calendarPredicate(period, "b._from", "b._until");
  const conditions = ["b._available", pred, ...filterSql(d, leg.filters, params)];
  const dimSelect = dimensions.map((id, j) => `${dimensionSql(d, id)} AS ${dimKeys[j]}`);
  const labelSelect = labels.map((l, j) => {
    const alias = `_label${i}_${j}`;
    const value = dimensionSql(d, l.id);
    return `CASE WHEN ${dimKeys[l.dim]} IS NOT NULL AND count(${value})>0 THEN struct_pack(stamp:=max(${period}) FILTER(WHERE ${value} IS NOT NULL), label:=arg_max(${value},${period} ORDER BY ${value})) END AS ${alias}`;
  });
  const availability =
    source.kind === "observation"
      ? "max(b._wave) IS NOT NULL"
      : d.period_mode === "ytd_snapshot"
        ? "bool_or(b._available)"
        : undefined;
  const aggs = [...leg.leaves.values()].map(({ m, alias }) => {
    const expr = aggregateSql(m, period, params);
    return `${availability ? `CASE WHEN ${availability} THEN ${expr} END` : expr} AS ${alias}`;
  });
  const select = ["_bucket", ...dimSelect, `${gid} AS _gid`, ...labelSelect, ...aggs];
  const monthly = monthlyAverage(leg.periodMetric);
  const ctes = [
    `${monthly ? `months${i}` : `leg${i}`} AS (SELECT ${select.join(", ")} FROM ${bucket} LEFT JOIN fact${datasetIndex} ON ${conditions.join(" AND ")} GROUP BY ${monthly ? `date_trunc('month', ${period}), ` : ""}GROUPING SETS (${groups.join(",")}) ${dimKeys.length ? `HAVING count(${period})>0 OR ${gid}=${grand}` : ""})`,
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
