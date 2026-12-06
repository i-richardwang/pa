import {
  requireReference,
  buildStructureTitle,
  validateQueryFeasibility,
  formatRoundedNumber,
  resolveDecimals,
  computeComparisonDelta,
  withCalendarGrain,
  type CalcOperand,
  type Bucket,
  type ColumnMetadata,
  type QueryResult,
  type Scalar,
  type ResultRow,
  type SemanticQuery,
} from "@pa/semantic";
import { metricDefinition } from "./metric_description.ts";
import {
  withQueryOrgFilter,
  authorizeCatalog,
  type AuthorizedCatalog,
  type Principal,
} from "./access_control.ts";
import { LimitExceededError } from "./errors.ts";
import { compileQuery } from "./sql_compiler.ts";
import { boundSnapshot, type DataSnapshot, type DuckDbEngine } from "./snapshot_manager.ts";
import { resolveMetricPeriods } from "./time_plan.ts";

const INTERACTIVE_ROW_LIMIT = 2_000;
const EXPORT_ROW_LIMIT = 50_000;
type Plan = ReturnType<typeof compileQuery>;
function columns(c: AuthorizedCatalog, plan: Plan): ColumnMetadata[] {
  const out: ColumnMetadata[] = [{ key: "bucket_idx", title: "期间", role: "time" }];
  const add = (key: string, label_for?: string) => {
    if (out.some((col) => col.key === key)) return;
    const d = requireReference(c.dimensions, key);
    out.push({
      key,
      title: d.title ?? key,
      role: "dimension",
      label_for,
      user_note: d.user_note,
      locked_single_value:
        plan.q.filters?.some(
          (f) =>
            f.dimension === (label_for ?? key) && f.op === "one_of" && new Set(f.value).size === 1,
        ) ?? false,
    });
  };
  for (const d of plan.dimensions) {
    add(d);
    const label = c.dimensions.get(d)?.entity_label;
    if (label && !plan.dimensions.includes(label)) add(label, d);
  }
  const titles = new Map(
    plan.q.columns.map((col) => {
      if (col.kind === "calc") return [col.key, col.title] as const;
      const { title } = requireReference(c.metrics, col.metric);
      return [
        col.key,
        col.title ?? (col.kind === "percent_of_total" ? `${title}占比` : title),
      ] as const;
    }),
  );
  const operandTitle = (operand: CalcOperand) =>
    typeof operand === "string" ? requireReference(titles, operand) : String(operand.literal);
  for (const col of plan.q.columns) {
    if (col.kind === "calc") {
      const { op, left, right } = col.expr;
      const format = col.format ?? "decimal";
      out.push({
        key: col.key,
        title: col.title,
        role: "measure",
        format,
        provenance: { kind: "calc", ...col.expr },
        formula_summary: `${operandTitle(left)} ${op === "pct_diff" ? "相对变化" : op} ${operandTitle(right)}`,
        decimals: resolveDecimals(format, col.decimals),
        additive: false,
        drilldown_available: false,
      });
      continue;
    }
    const metric = requireReference(c.metrics, col.metric);
    const valueBasis = requireReference(c.valueBases, metric.id);
    const periods = requireReference(plan.time.byColumn, col.key).map((bucket) => ({
      ...bucket,
      evaluated:
        !bucket.observation || bucket.observation.occurrence
          ? resolveMetricPeriods(metric, bucket, valueBasis).reported
          : undefined,
    }));
    const period =
      periods.length === 1 || (col.kind === "metric" && col.time) ? periods[0] : undefined;
    const format = col.kind === "percent_of_total" ? "percent" : metric.format;
    out.push({
      key: col.key,
      metric: metric.id,
      title: requireReference(titles, col.key),
      role: "measure",
      provenance:
        col.kind === "percent_of_total"
          ? { kind: col.kind, metric: col.metric, over_dimension: col.over_dimension }
          : { kind: col.kind, metric: col.metric },
      additive:
        col.kind === "metric" &&
        "agg" in metric &&
        ["count", "sum"].includes(metric.agg.op) &&
        metric.time_contract.aggregation !== "average" &&
        !["percent", "percentage_point"].includes(format),
      formula_summary:
        col.kind === "percent_of_total"
          ? `${metric.title} ÷ 按${requireReference(c.dimensions, col.over_dimension).title}汇总的${metric.title}`
          : metricDefinition(c, metric),
      minimum_support: metric.guards?.length
        ? Math.max(...metric.guards.map((g) => g.threshold))
        : undefined,
      format,
      decimals: resolveDecimals(format, metric.decimals),
      value_basis: valueBasis,
      period: period?.evaluated,
      observation: period?.observation,
      periods,
      drilldown_available: col.kind === "metric" && metric.canDrilldown,
    });
  }
  return out;
}
function rowData(row: Record<string, unknown>, p: Plan): ResultRow {
  const result: ResultRow = { bucket_idx: row._bucket as number };
  for (const [i, key] of p.dimensions.entries()) result[key] = row[`_d${i}`] as Scalar;
  for (const [i, l] of p.labels.entries()) result[l.id] = row[`_label${i}`] as Scalar;
  for (const [i, col] of p.q.columns.entries()) result[col.key] = row[`_out${i}`] as Scalar;
  return result;
}
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).toSorted(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}
export async function executeQuery(
  engine: DuckDbEngine,
  viewer: Principal,
  query: SemanticQuery,
  expectedFingerprint?: string,
) {
  const start = performance.now(),
    snapshot = boundSnapshot(engine, expectedFingerprint),
    principal = withQueryOrgFilter(viewer, query.org_filter);
  const c = authorizeCatalog(engine.catalog, principal);
  const plan = compileQuery(c, snapshot, principal, query, INTERACTIVE_ROW_LIMIT);
  const key = canonical([
    snapshot.fingerprint,
    principal.role,
    principal.orgScope,
    principal.orgFilter,
    principal.sensitiveScopes.toSorted(),
    plan.q,
  ]);
  const cached = engine.cached(key);
  if (cached) return cached;
  const { sql, params } = plan;
  const data = await engine.run(async (conn) =>
    (await conn.runAndReadAll(sql, params)).getRowObjectsJson(),
  );
  if (data.length > INTERACTIVE_ROW_LIMIT)
    throw new LimitExceededError(INTERACTIVE_ROW_LIMIT, Number(data[0]._size));
  const rows: ResultRow[] = [],
    summary_rows: ResultRow[] = [];
  const suppressed_cells: NonNullable<QueryResult["metadata"]["suppressed_cells"]> = [];
  for (const row of data) {
    const target = row._gid === 0 ? rows : summary_rows;
    for (const [i, col] of plan.q.columns.entries())
      if (row[`_hidden${i}`])
        suppressed_cells.push({
          row: target.length,
          column: col.key,
          summary: target === summary_rows,
        });
    target.push(rowData(row, plan));
  }
  const metadataColumns = columns(c, plan);
  const structure_title = buildStructureTitle({
    columns: metadataColumns,
    dimensions: plan.dimensions,
    hasTime:
      plan.time.axis.filter((b) => b.kind === "primary").length > 1 &&
      (query.time.kind === "observation"
        ? "期次趋势"
        : "grain" in query.time && query.time.grain === "year"
          ? "年度趋势"
          : "grain" in query.time && query.time.grain === "quarter"
            ? "季度趋势"
            : "月度趋势"),
  });
  const result: QueryResult & { structure_title: string } = {
    structure_title,
    columns: metadataColumns,
    rows,
    summary_rows,
    metadata: {
      as_of_month: snapshot.asOfMonth,
      time_context: plan.timeContext,
      observation_scopes: [...new Set(plan.datasets.map((d) => d.observation_scope))],
      org_scope_summary: c.orgScopeSummary,
      suppressed_count: suppressed_cells.length,
      suppressed_cells,
      selection_scope: {
        anchor_bucket: plan.time.axis.findLastIndex((b) => b.kind === "primary"),
        limit: plan.q.sort?.limit,
      },
      duration_ms: performance.now() - start,
      snapshot_fingerprint: snapshot.fingerprint,
      buckets: plan.time.axis,
    },
  };
  const varyingColumns = timeVaryingColumns(plan.q);
  addComparisonDeltas(plan, result, varyingColumns);
  result.totals = await wholeRangeTotals(
    engine,
    principal,
    c,
    snapshot,
    plan,
    result,
    varyingColumns,
  );
  result.metadata.duration_ms = performance.now() - start;
  engine.cacheAggregate(snapshot, key, result);
  return structuredClone(result);
}

function comparisonLabel(time: SemanticQuery["time"], bucket: Bucket) {
  if ("compare" in time && time.compare === "previous_period") return "较上期";
  if ("compare" in time && time.compare === "previous_year") return "较上年同期";
  return `较${periodTitle(bucket, time.kind === "observation")}`;
}
function columnDelta(primary: Scalar, baseline: Scalar, meta: ColumnMetadata) {
  const delta = computeComparisonDelta(
    typeof primary === "number" ? primary : null,
    typeof baseline === "number" ? baseline : null,
    meta.format ?? "decimal",
  );
  return { ...delta, decimals: delta.format === "percentage_point" ? meta.decimals : 1 };
}
function timeVaryingColumns(query: SemanticQuery): ReadonlySet<string> {
  const columns = new Map(query.columns.map((col) => [col.key, col]));
  const varying = new Map<string, boolean>();
  function isTimeVarying(key: string): boolean {
    const known = varying.get(key);
    if (known !== undefined) return known;
    const col = requireReference(columns, key);
    const changes =
      col.kind === "metric"
        ? !col.time
        : col.kind === "percent_of_total" ||
          [col.expr.left, col.expr.right].some(
            (operand) => typeof operand === "string" && isTimeVarying(operand),
          );
    varying.set(key, changes);
    return changes;
  }
  return new Set([...columns.keys()].filter(isTimeVarying));
}

function addComparisonDeltas(plan: Plan, result: QueryResult, varying: ReadonlySet<string>) {
  if (!varying.size) return;
  const indices = (kind: Bucket["kind"]) =>
    plan.time.axis.flatMap((bucket, i) => (bucket.kind === kind ? [i] : []));
  const primary = indices("primary"),
    comparison = indices("comparison");
  if (!comparison.length || primary.length !== comparison.length) return;
  const pairs = primary.map((primary_bucket, i) => ({
    primary_bucket,
    comparison_bucket: comparison[i],
    label: comparisonLabel(plan.q.time, plan.time.axis[comparison[i]]),
  }));
  result.metadata.comparison_pairs = pairs;
  const measures = result.columns.filter((c) => varying.has(c.key));
  const cellKey = (summary: boolean, row: number, col: string) =>
    JSON.stringify([summary, row, col]);
  const hidden = new Set(
    result.metadata.suppressed_cells?.map((s) => cellKey(s.summary, s.row, s.column)),
  );
  const comparisonByPrimary = new Map(
    pairs.map((pair) => [pair.primary_bucket, pair.comparison_bucket]),
  );
  const deltas: NonNullable<QueryResult["comparison_deltas"]> = [];
  for (const [summary, rows] of [
    [false, result.rows],
    [true, result.summary_rows],
  ] as const) {
    const coordinate = (bucket: Scalar, row: ResultRow) =>
      JSON.stringify([bucket, ...plan.dimensions.map((key) => row[key])]);
    const byCoordinate = new Map(rows.map((row, i) => [coordinate(row.bucket_idx, row), i]));

    for (const [i, row] of rows.entries()) {
      const primary_bucket = Number(row.bucket_idx);
      const comparison_bucket = comparisonByPrimary.get(primary_bucket);
      if (comparison_bucket === undefined) continue;
      const base = byCoordinate.get(coordinate(comparison_bucket, row));
      if (base === undefined) continue;
      for (const col of measures) {
        const current = row[col.key],
          baseline = rows[base][col.key];
        if (
          typeof current !== "number" ||
          typeof baseline !== "number" ||
          hidden.has(cellKey(summary, i, col.key)) ||
          hidden.has(cellKey(summary, base, col.key))
        )
          continue;
        deltas.push({
          primary_bucket,
          comparison_bucket,
          row: i,
          summary,
          column: col.key,
          ...columnDelta(current, baseline, col),
        });
      }
    }
  }
  result.comparison_deltas = deltas;
}

async function wholeRangeTotals(
  engine: DuckDbEngine,
  principal: Principal,
  c: AuthorizedCatalog,
  snap: DataSnapshot,
  plan: Plan,
  result: QueryResult,
  varying: ReadonlySet<string>,
): Promise<QueryResult["totals"]> {
  const { time, having, columns: queryColumns } = plan.q;
  const primaryCount = plan.time.axis.filter((b) => b.kind === "primary").length;
  if (!primaryCount || (time.kind === "observation" && primaryCount > 1)) return;
  const q = {
    ...plan.q,
    time: withCalendarGrain(time, "total"),
    having: undefined,
    sort: undefined,
    summary: undefined,
  };
  const invalid = new Set<string>();
  for (const issue of validateQueryFeasibility(c, q, { as_of_month: plan.time.anchor })) {
    const col = q.columns[Number(issue.field.split(".")[1])];
    if (col) invalid.add(col.key);
  }
  const columnsByKey = new Map(queryColumns.map((col) => [col.key, col]));
  const validity = new Map<string, boolean>();
  function valid(col: SemanticQuery["columns"][number]): boolean {
    const hit = validity.get(col.key);
    if (hit !== undefined) return hit;
    const defined =
      !invalid.has(col.key) &&
      (col.kind !== "calc" ||
        [col.expr.left, col.expr.right].every(
          (operand) =>
            typeof operand !== "string" || valid(requireReference(columnsByKey, operand)),
        ));
    validity.set(col.key, defined);
    return defined;
  }
  const selected = queryColumns.filter(valid);
  if (!selected.length) return;
  let data: ResultRow[], periods: Plan["time"], evaluated: ColumnMetadata[];
  if (
    primaryCount === 1 &&
    plan.time.axis.length <= 2 &&
    selected.length === queryColumns.length &&
    ((!plan.dimensions.length && !having) || result.summary_rows.length)
  ) {
    data = plan.dimensions.length ? result.summary_rows : result.rows;
    periods = plan.time;
    evaluated = result.columns;
  } else {
    const totals = compileQuery(c, snap, principal, { ...q, columns: selected }, undefined, plan);
    data = await engine.run(async (conn) =>
      (await conn.runAndReadAll(totals.sql, totals.params))
        .getRowObjectsJson()
        .map((r) => rowData(r, totals)),
    );
    periods = totals.time;
    evaluated = columns(c, totals);
  }
  const [current, ...comparisons] = data;
  if (!current) return;
  const primaryIdx = Number(current.bucket_idx);
  const metadata = new Map(evaluated.map((column) => [column.key, column]));
  return {
    metrics: selected.map((col) => {
      const meta = requireReference(metadata, col.key);
      if (!meta.format) throw new Error(`Missing measure format for ${col.key}`);
      const bucket = (periods.byColumn.get(col.key) ?? periods.axis)[primaryIdx];
      const period = {
        ...bucket,
        ...(meta.periods?.[primaryIdx]?.evaluated ?? meta.period),
      };
      const value = current[col.key];
      return {
        column: col.key,
        label: meta.title,
        format: meta.format,
        decimals: meta.decimals,
        value,
        period: {
          from: period.from,
          to: period.to,
          label: periodTitle(period, time.kind === "observation"),
        },
        comparisons: !varying.has(col.key)
          ? []
          : comparisons.map((r) => ({
              label: comparisonLabel(time, periods.axis[Number(r.bucket_idx)]),
              ...columnDelta(value, r[col.key], meta),
            })),
      };
    }),
  };
}

function csv(text: string, neutralize: boolean) {
  if (neutralize && /^[\s]*[=+@-]|^[\t\r\n]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
function periodTitle(b: Bucket, nativeObservation: boolean) {
  const label = b.from === b.to ? b.to : `${b.from} 至 ${b.to}`;
  const wave = b.observation?.occurrence?.title;
  if (nativeObservation && wave) return wave;
  if (b.observation?.status === "no_release" && !wave) return `${label}（尚未发布）`;
  if (b.observation?.status === "not_observed") return `${label}（未观测）`;
  return wave ? `${label} · ${wave}` : label;
}
function csvFormatter({ role, format = "decimal", decimals }: ColumnMetadata) {
  return (value: Scalar) => {
    if (value === null) return "";
    if (typeof value !== "number") return csv(String(value), true);
    if (role !== "measure") return String(value);
    const suffix = format === "percent" ? "%" : format === "percentage_point" ? "pp" : "";
    return formatRoundedNumber(value, format, decimals) + suffix;
  };
}
export async function* streamExportCsv(
  engine: DuckDbEngine,
  viewer: Principal,
  query: SemanticQuery,
  expectedSnapshotFingerprint?: string,
  onTimeout?: () => void,
  onRowCount?: (count: number) => void,
): AsyncGenerator<string> {
  const snapshot: DataSnapshot = boundSnapshot(engine, expectedSnapshotFingerprint),
    principal = withQueryOrgFilter(viewer, query.org_filter),
    c = authorizeCatalog(engine.catalog, principal);
  const plan = compileQuery(c, snapshot, principal, query, EXPORT_ROW_LIMIT),
    meta = columns(c, plan);
  const formatters = meta.map(csvFormatter);
  const header = meta
    .map((col) => {
      const override = plan.q.columns.find((v) => v.key === col.key);
      const b = col.periods?.[0];
      return csv(
        override?.kind === "metric" && override.time && b
          ? `${col.title}（${periodTitle(b.evaluated ? { ...b, ...b.evaluated } : b, override.time.kind === "observation")}）`
          : col.title,
        true,
      );
    })
    .join(",");
  const { sql, params } = plan;
  const lease = await engine.acquireExport();
  async function* chunks() {
    const stream = await lease.conn.stream(sql, params);
    try {
      const batches = stream.yieldRowObjectJson();
      let batch = await batches.next();
      if (!batch.done && Number(batch.value[0]?._size) > EXPORT_ROW_LIMIT)
        throw new LimitExceededError(EXPORT_ROW_LIMIT, Number(batch.value[0]._size));
      onRowCount?.(batch.done ? 0 : Number(batch.value[0]?._size ?? 0));
      lease.check();
      yield `\uFEFF${header}\r\n`;
      while (!batch.done) {
        lease.check();
        const lines = batch.value.map((raw) => {
          const row = rowData(raw, plan),
            b = plan.time.axis[Number(row.bucket_idx)];
          return meta
            .map((col, i) =>
              col.role === "time"
                ? csv(
                    periodTitle(b, plan.q.time.kind === "observation") +
                      (raw._gid !== 0 ? "（总计）" : ""),
                    true,
                  )
                : formatters[i](row[col.key]),
            )
            .join(",");
        });
        if (lines.length) yield `${lines.join("\r\n")}\r\n`;
        lease.check();
        batch = await batches.next();
      }
      lease.check();
    } finally {
      stream.closeSync();
    }
  }
  const output = chunks();
  function expire() {
    // Returning the producer also closes a suspended DuckDB stream when the reader stops pulling.
    void output.return(undefined).then(lease.close, lease.close);
    onTimeout?.();
  }
  lease.signal.addEventListener("abort", expire, { once: true });
  try {
    for await (const chunk of output) {
      lease.check();
      yield chunk;
    }
    lease.check();
  } catch (e) {
    lease.check();
    throw e;
  } finally {
    lease.signal.removeEventListener("abort", expire);
    lease.close();
  }
}
