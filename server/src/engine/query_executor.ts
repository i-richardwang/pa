import type { Period, SemanticQuery } from "@pa/semantic";
import { authorizeCatalog, type AuthorizedCatalog, type Principal } from "./access_control.ts";
import { LimitExceededError } from "./errors.ts";
import { compileQuery } from "./sql_compiler.ts";
import type { Scalar } from "./sql_expressions.ts";
import type { DataSnapshot, DuckDbEngine, TimeContext } from "./snapshot_manager.ts";
import { evaluationPeriod, type Bucket } from "./time_plan.ts";
export { projectRecords } from "./record_projection.ts";

export const INTERACTIVE_ROW_LIMIT = 2_000;
export const EXPORT_ROW_LIMIT = 50_000;
type Plan = ReturnType<typeof compileQuery>;
type Format = "integer" | "decimal" | "percent" | "percentage_point" | "currency";
export interface ColumnMetadata {
  key: string;
  title: string;
  role: "time" | "dimension" | "measure";
  format?: Format;
  decimals?: number;
  value_basis?: string;
  period?: Period;
  observation?: Bucket["observation"];
  periods?: (Bucket & { evaluated?: Period })[];
  drilldown_available?: boolean;
  user_note?: string | boolean;
}
export type ResultRow = Record<string, Scalar>;
export interface QueryResult {
  columns: ColumnMetadata[];
  rows: ResultRow[];
  summary_rows: ResultRow[];
  metadata: {
    as_of_month: string;
    time_context: TimeContext;
    observation_scopes: string[];
    org_scope_summary: Principal["orgScope"];
    suppressed_count: number;
    selection_scope: { anchor_bucket: number; limit?: number };
    duration_ms: number;
    snapshot_fingerprint: string;
    buckets: Bucket[];
  };
}
function columns(c: AuthorizedCatalog, plan: Plan): ColumnMetadata[] {
  const out: ColumnMetadata[] = [{ key: "bucket_idx", title: "期间", role: "time" }];
  const add = (key: string) => {
    if (out.some((col) => col.key === key)) return;
    const d = c.dimensions.get(key)!;
    out.push({ key, title: d.title ?? key, role: "dimension", user_note: d.user_note });
  };
  for (const d of plan.dimensions) {
    add(d);
    const label = c.dimensions.get(d)?.entity_label;
    if (label) add(label);
  }
  for (const col of plan.q.columns) {
    const metric = col.kind !== "calc" ? c.metrics.get(col.metric) : undefined;
    const valueBasis = metric ? c.valueBases.get(metric.id) : undefined;
    const periods = plan.time.byColumn.get(col.key)?.map((bucket) => ({
      ...bucket,
      evaluated:
        metric && bucket.observation?.status !== "not_observed"
          ? evaluationPeriod(metric, bucket, valueBasis)
          : undefined,
    }));
    const period =
      periods?.length === 1 || (col.kind === "metric" && col.time) ? periods?.[0] : undefined;
    const format =
      col.kind === "calc"
        ? (col.format ?? "decimal")
        : col.kind === "percent_of_total"
          ? "percent"
          : metric!.format;
    out.push({
      key: col.key,
      title:
        col.title ?? (col.kind === "percent_of_total" ? `${metric!.title}占比` : metric!.title),
      role: "measure",
      format,
      decimals:
        (col.kind === "calc" ? col.decimals : metric?.decimals) ?? (format === "integer" ? 0 : 1),
      value_basis: valueBasis,
      period: period?.evaluated,
      observation: period?.observation,
      periods,
      drilldown_available: col.kind === "metric" && metric?.canDrilldown === true,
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
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}
export async function executeQuery(
  engine: DuckDbEngine,
  principal: Principal,
  query: SemanticQuery,
): Promise<QueryResult> {
  const start = performance.now(),
    snapshot = engine.snapshot;
  const c = authorizeCatalog(engine.catalog, principal);
  const plan = compileQuery(c, snapshot, principal, query, INTERACTIVE_ROW_LIMIT);
  const key = canonical([
    snapshot.fingerprint,
    principal.role,
    principal.orgScope,
    principal.orgFilter,
    [...principal.sensitiveScopes].sort(),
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
  let suppressed_count = 0;
  for (const row of data) {
    (row._gid === 0 ? rows : summary_rows).push(rowData(row, plan));
    suppressed_count += Number(row._suppressed);
  }
  const result: QueryResult = {
    columns: columns(c, plan),
    rows,
    summary_rows,
    metadata: {
      as_of_month: snapshot.asOfMonth,
      time_context: plan.timeContext,
      observation_scopes: [...new Set(plan.datasets.map((d) => d.observation_scope))],
      org_scope_summary: c.orgScopeSummary,
      suppressed_count,
      selection_scope: {
        anchor_bucket: plan.time.axis.findLastIndex((b) => b.kind === "primary"),
        limit: plan.q.sort?.limit,
      },
      duration_ms: performance.now() - start,
      snapshot_fingerprint: snapshot.fingerprint,
      buckets: plan.time.axis,
    },
  };
  engine.cacheAggregate(snapshot, key, result);
  return structuredClone(result);
}

function csv(text: string, neutralize: boolean) {
  if (neutralize && /^[\s]*[=+@-]|^[\t\r\n]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
function periodTitle(b: Bucket, nativeObservation: boolean) {
  const label = b.from === b.to ? b.to : `${b.from} 至 ${b.to}`;
  const wave = b.observation?.occurrence?.title;
  if (nativeObservation && wave) return wave;
  if (b.observation?.status === "not_observed") return `${label}（未观测）`;
  return wave ? `${label} · ${wave}` : label;
}
function csvFormatter(column: ColumnMetadata) {
  const percent = column.format === "percent" || column.format === "percentage_point";
  const formatter =
    column.role === "measure"
      ? new Intl.NumberFormat("en-US", {
          style: percent ? "percent" : "decimal",
          useGrouping: false,
          minimumFractionDigits: column.decimals,
          maximumFractionDigits: column.decimals,
          roundingMode: "halfExpand",
          signDisplay: "negative",
        })
      : undefined;
  return (value: Scalar) => {
    if (value === null) return "";
    if (typeof value !== "number") return csv(String(value), true);
    const formatted = formatter?.format(value) ?? String(value);
    return column.format === "percentage_point" ? formatted.replace("%", "pp") : formatted;
  };
}
export async function* streamExportCsv(
  engine: DuckDbEngine,
  principal: Principal,
  query: SemanticQuery,
): AsyncGenerator<string> {
  const snapshot: DataSnapshot = engine.snapshot,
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
          ? `${col.title}（${periodTitle(b, override.time.kind === "observation")}）`
          : col.title,
        true,
      );
    })
    .join(",");
  const { sql, params } = plan;
  const lease = await engine.acquire();
  try {
    const stream = await lease.conn.stream(sql, params);
    try {
      const batches = stream.yieldRowObjectJson();
      let batch = await batches.next();
      if (!batch.done && Number(batch.value[0]?._size) > EXPORT_ROW_LIMIT)
        throw new LimitExceededError(EXPORT_ROW_LIMIT, Number(batch.value[0]._size));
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
        batch = await batches.next();
      }
      lease.check();
    } finally {
      stream.closeSync();
    }
  } catch (e) {
    lease.check();
    throw e;
  } finally {
    lease.close();
  }
}
