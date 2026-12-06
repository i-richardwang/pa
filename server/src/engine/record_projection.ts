import { requireReference, row, semanticQuery, type RecordsPage } from "@pa/semantic";
import { z } from "zod";
import {
  authorizeCatalog,
  buildDatasetRlsSql,
  canInspect,
  drillLeaf,
  withQueryOrgFilter,
  type Principal,
} from "./access_control.ts";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors.ts";
import { compileQuery } from "./sql_compiler.ts";
import { boundSnapshot, type DuckDbEngine } from "./snapshot_manager.ts";
import {
  bind,
  dimensionSql,
  filterSql,
  ident,
  leafConditions,
  type Params,
} from "./sql_expressions.ts";
import { calendarBounds, calendarPredicate, resolveMetricPeriods } from "./time_plan.ts";

export const projectionSchema = z.strictObject({
  query: semanticQuery,
  metric: z.string().optional(),
  column: z.string().optional(),
  bucket_idx: z.int().nonnegative().optional(),
  cell_coordinates: row,
  summary: z.boolean().optional(),
  expected_as_of: z.string().optional(),
  search: z.string().optional(),
  sort: z.strictObject({ member: z.string(), direction: z.enum(["asc", "desc"]) }).optional(),
  offset: z.int().min(0).max(50_000).default(0),
  limit: z.int().min(1).max(100).default(50),
});
export async function projectRecords(
  engine: DuckDbEngine,
  viewer: Principal,
  input: z.input<typeof projectionSchema>,
  expectedSnapshotFingerprint?: string,
) {
  const snapshot = boundSnapshot(engine, expectedSnapshotFingerprint);
  if (!canInspect(engine.catalog, viewer)) throw new ForbiddenError();
  const parsed = projectionSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.message);
  const opts = parsed.data,
    principal = withQueryOrgFilter(viewer, opts.query.org_filter),
    c = authorizeCatalog(engine.catalog, principal);
  const plan = compileQuery(c, snapshot, principal, opts.query);
  const matches = plan.q.columns.filter(
    (col) =>
      col.kind === "metric" &&
      (opts.column === undefined || col.key === opts.column) &&
      (opts.metric === undefined || col.metric === opts.metric),
  );
  const col = matches[0];
  if (matches.length !== 1 || col.kind !== "metric")
    throw new ValidationError("Select a single metric column");
  const m = requireReference(c.metrics, col.metric);
  const leaf = m.canDrilldown ? drillLeaf(c, m) : undefined;
  if (!leaf) throw new ForbiddenError("Record projection unavailable");
  const d = requireReference(c.datasets, leaf.dataset);
  const rs = d.record_set;
  if (!rs) throw new Error(`Missing record set for ${d.id}`);
  const bucket =
    opts.bucket_idx ??
    opts.cell_coordinates.bucket_idx ??
    (plan.time.axis.length === 1 ? 0 : undefined);
  if (typeof bucket !== "number" || !Number.isInteger(bucket) || !plan.time.axis[bucket])
    throw new ValidationError("Select one result bucket");
  const coords = opts.cell_coordinates;
  if (coords.bucket_idx !== undefined && coords.bucket_idx !== bucket)
    throw new ValidationError("Conflicting result bucket");
  const keys = opts.summary ? [] : plan.dimensions;
  if (opts.summary && (!plan.q.summary || !plan.dimensions.length))
    throw new ValidationError("Grand total unavailable");
  if (
    keys.some((k) => !Object.hasOwn(coords, k)) ||
    Object.keys(coords).some((k) => k !== "bucket_idx" && !keys.includes(k))
  )
    throw new ValidationError("Exact grouping coordinates required");
  for (const key of keys) {
    const { type } = requireReference(c.dimensions, key);
    if (coords[key] !== null && typeof coords[key] !== (type === "date" ? "string" : type))
      throw new ValidationError(`Invalid coordinate type: ${key}`);
  }
  const sort = opts.sort;
  if (sort && !rs.fields.some((f) => f.member === sort.member))
    throw new ValidationError("Invalid record sort member");
  const effective = requireReference(plan.time.byColumn, col.key)[bucket];
  const { scan, reported } = resolveMetricPeriods(leaf, effective);
  const params: Params = [];
  const path = bind(params, requireReference(snapshot.files, d.id));
  const conditions = [
    buildDatasetRlsSql(c, d, principal, params),
    ...leafConditions(leaf, params),
    ...filterSql(d, [...(plan.q.filters ?? []), ...(col.filters ?? [])], params),
  ];
  const source = requireReference(c.timeSources, d.time_source);
  if (source.kind === "observation")
    conditions.push(
      `${dimensionSql(d, source.observation.id_dimension)}=${bind(params, effective.observation?.occurrence?.id ?? null)}`,
    );
  else
    conditions.push(
      calendarPredicate(ident(d.time_columns.period_month), ...calendarBounds(scan, params)),
    );
  const agg = leaf.agg.op === "period_average" ? leaf.agg.value : leaf.agg;
  if ("column" in agg) conditions.push(`${ident(agg.column)} IS NOT NULL`);
  for (const k of keys)
    conditions.push(`${dimensionSql(d, k)} IS NOT DISTINCT FROM ${bind(params, coords[k])}`);
  const fields = rs.fields.map((f) => ({
    ...f,
    title: f.title ?? d.dimensions.find((v) => v.id === f.member)?.title ?? f.member,
  }));
  if (opts.search) {
    const pattern = bind(params, `%${opts.search.replace(/[%_!]/g, (ch) => `!${ch}`)}%`);
    conditions.push(
      "(" +
        fields
          .map((f) => `CAST(${dimensionSql(d, f.member)} AS VARCHAR) ILIKE ${pattern} ESCAPE '!'`)
          .join(" OR ") +
        ")",
    );
  }
  const order = [
    ...(sort ? [sort] : []),
    ...rs.default_order,
    { member: rs.record_key, direction: "asc" },
  ];
  const filtered = `FROM read_parquet(${path}) WHERE ${conditions.filter(Boolean).join(" AND ")}`;
  const entity = dimensionSql(d, rs.entity_key);
  const representativeOrder = [...rs.default_order, { member: rs.record_key, direction: "asc" }]
    .map((o) => `${dimensionSql(d, o.member)} ${o.direction}`)
    .join(",");
  const base =
    agg.op === "count_distinct"
      ? `FROM (SELECT * ${filtered} AND ${entity} IS NOT NULL QUALIFY row_number() OVER (PARTITION BY ${entity} ORDER BY ${representativeOrder})=1) representatives`
      : filtered;
  const checks = [...plan.params];
  const cell = [
    `_bucket=${bind(checks, bucket)}`,
    opts.summary ? "_gid<>0" : "_gid=0",
    `_out${plan.q.columns.indexOf(col)} IS NOT NULL`,
    ...keys.map((k, i) => `_d${i} IS NOT DISTINCT FROM ${bind(checks, coords[k])}`),
  ];
  return engine.run(async (conn) => {
    const exists = await conn.runAndReadAll(
      `SELECT 1 FROM (${plan.sql}) visible WHERE ${cell.join(" AND ")} LIMIT 1`,
      checks,
    );
    if (!exists.currentRowCount) throw new NotFoundError("Cell unavailable");
    const [total] = (
      await conn.runAndReadAll(`SELECT count(*)::DOUBLE AS n ${base}`, params)
    ).getRowObjectsJson();
    const projection = fields.map((f) => `${dimensionSql(d, f.member)} AS ${ident(f.member)}`);
    const sql = `SELECT ${projection} ${base} ORDER BY ${order.map((o) => `${dimensionSql(d, o.member)} ${o.direction}`).join(",")} LIMIT ${bind(params, opts.limit)} OFFSET ${bind(params, opts.offset)}`;
    const rows = (await conn.runAndReadAll(sql, params)).getRowObjectsJson() as RecordsPage["rows"];
    const occurrence = effective.observation?.occurrence;
    const { from, to } = reported;
    const page: RecordsPage = {
      record_set_id: rs.id,
      title: rs.title,
      period_label: occurrence?.title || (from === to ? to : `${from} 至 ${to}`),
      description: rs.description,
      fields,
      rows,
      total_matched: Number(total.n),
      offset: opts.offset,
      limit: opts.limit,
      has_more: opts.offset + rows.length < Number(total.n),
      expected_as_of: opts.expected_as_of,
      data_changed: opts.expected_as_of !== undefined && opts.expected_as_of !== snapshot.asOfMonth,
      data_as_of: snapshot.asOfMonth,
    };
    return {
      ...page,
      resolution: {
        bucket_idx: bucket,
        snapshot_fingerprint: snapshot.fingerprint,
        period_label: occurrence?.id ?? (from === to ? to : `${from}/${to}`),
        summary: opts.summary ?? false,
        cell_coordinates: { ...coords, bucket_idx: bucket },
      },
    };
  });
}
