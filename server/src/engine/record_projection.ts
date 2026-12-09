import { recordCell, requireReference, semanticQuery, type RecordsPage } from "@pa/semantic";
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

export const projectionSchema = recordCell.extend({
  query: semanticQuery,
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
  const opts = projectionSchema.parse(input),
    principal = withQueryOrgFilter(viewer, opts.query.org_filter),
    c = authorizeCatalog(engine.catalog, principal);
  const plan = compileQuery(c, snapshot, principal, opts.query);
  const col = plan.q.columns.find((candidate) => candidate.key === opts.column);
  if (col?.kind !== "metric")
    throw ValidationError.at({
      code: "invalid_column",
      field: "column",
      message: "column 必须指定查询结果中的单个指标列",
      suggestion: "请将 column 设为查询结果中指标列的 key。",
    });
  const m = requireReference(c.metrics, col.metric);
  const leaf = m.canDrilldown ? drillLeaf(c, m) : undefined;
  if (!leaf) throw new ForbiddenError("该指标不支持或当前账号无权查看构成记录");
  const d = requireReference(c.datasets, leaf.dataset);
  const rs = d.record_set;
  if (!rs) throw new Error(`Missing record set for ${d.id}`);
  const { bucket_idx, ...coords } = opts.cell_coordinates;
  const bucket = bucket_idx ?? (plan.time.axis.length === 1 ? 0 : undefined);
  if (bucket === undefined || bucket >= plan.time.axis.length)
    throw ValidationError.at({
      code: "invalid_bucket",
      field: "cell_coordinates.bucket_idx",
      message: "cell_coordinates.bucket_idx 缺失或超出结果的期间范围",
      suggestion: "请从单元格所在结果行复制 bucket_idx。",
    });
  const keys = opts.summary ? [] : plan.dimensions;
  if (opts.summary && (!plan.q.summary || !plan.dimensions.length))
    throw ValidationError.at({
      code: "summary_unavailable",
      field: "summary",
      message: "当前查询未包含总计行，无法按 summary 定位总计单元格",
      suggestion:
        '仅在分组查询启用 summary: "grand_total" 时传入 summary: true，否则移除 summary 并填写分组坐标。',
    });
  if (opts.summary && Object.keys(coords).length)
    throw ValidationError.at({
      code: "invalid_coordinates",
      field: "cell_coordinates",
      message: "定位总计单元格时 cell_coordinates 只能包含 bucket_idx",
      suggestion: "请移除 cell_coordinates 中的分组维度取值。",
    });
  if (
    keys.some((k) => !Object.hasOwn(coords, k)) ||
    Object.keys(coords).some((k) => !keys.includes(k))
  )
    throw ValidationError.at({
      code: "invalid_coordinates",
      field: "cell_coordinates",
      message: "cell_coordinates 必须精确包含当前查询的全部分组维度键，不能缺少或包含额外字段",
      suggestion:
        "请按结果行的分组维度列逐一填写 cell_coordinates，不含标签列（多期间结果另含 bucket_idx）。",
    });
  for (const key of keys) {
    const { type } = requireReference(c.dimensions, key);
    if (coords[key] !== null && typeof coords[key] !== (type === "date" ? "string" : type))
      throw ValidationError.at({
        code: "invalid_coordinate_type",
        field: `cell_coordinates.${key}`,
        message: `分组坐标 cell_coordinates.${key} 的取值类型无效`,
        suggestion: "请按结果行中该维度列的实际类型（或 null）填写取值。",
      });
  }
  const sort = opts.sort;
  if (sort && !rs.fields.some((f) => f.member === sort.member))
    throw ValidationError.at({
      code: "invalid_record_sort",
      field: "sort.member",
      message: `排序字段 sort.member「${sort.member}」不在当前记录集的可用字段中`,
      suggestion: "请使用返回结果 fields 中的 member 作为 sort.member。",
    });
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
    if (!exists.currentRowCount)
      throw new NotFoundError("指定单元格不存在、无数据或受最小样本保护，无法查看构成记录");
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
        snapshot_fingerprint: snapshot.fingerprint,
        period_label: occurrence?.id ?? (from === to ? to : `${from}/${to}`),
        cell_coordinates: { ...coords, bucket_idx: bucket },
      },
    };
  });
}
