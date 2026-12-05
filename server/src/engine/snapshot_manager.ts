import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import type { Dataset, SemanticCatalog, Wave, SourceContext, TimeContext } from "@pa/semantic";
import { join } from "node:path";
import { readPublication, verifyPublication } from "./publication.ts";
import {
  authorizeCatalog,
  type AuthorizedCatalog,
  buildDatasetRlsSql,
  scopeColumns,
  supportsDatasetScope,
  scopeIncludes,
  type Principal,
} from "./access_control.ts";
import { createAdmission } from "./admission.ts";
import {
  EngineError,
  ForbiddenError,
  NotFoundError,
  QueryTimeoutError,
  ConflictError,
} from "./errors.ts";
import { resolveInside } from "./package_loader.ts";
import { bind, dimensionSql, ident, type Params } from "./sql_expressions.ts";
import type { QueryResult } from "./query_executor.ts";

export type { Wave, SourceContext, TimeContext } from "@pa/semantic";
type ScopedWave = Wave & { organization: string; path: string | null };
export type DataSnapshot = Awaited<ReturnType<typeof loadSnapshot>>;
type Options = {
  catalog: SemanticCatalog;
  dataDir: string;
  threads?: number;
  memoryLimit?: string;
  maxConcurrency?: number;
  queryTimeoutMs?: number;
  pollIntervalMs?: number;
  cacheSize?: number;
  cacheMaxBytes?: number;
  maxQueue?: number;
  exportConcurrency?: number;
};

function waves(rows: ScopedWave[]): Wave[] {
  const distinct = new Map<string, Wave>();
  for (const { id, date, title } of rows) distinct.set(id, { id, date, title });
  return [...distinct.values()];
}
function resolveReferences(c: SemanticCatalog, context: TimeContext) {
  const result = { ...context };
  const sources = new Map(c.manifest.time_sources.map((s) => [s.id, s]));
  for (const [id, ctx] of Object.entries(context)) {
    let source = sources.get(id)!;
    if (!source.reference_source) continue;
    while (source.reference_source && Object.hasOwn(context, source.id))
      source = sources.get(source.reference_source)!;
    result[id] = { ...ctx, actualThrough: context[source.id]?.availableThrough ?? null };
  }
  return result;
}
async function loadSnapshot(c: SemanticCatalog, versionDir: string, conn: DuckDBConnection) {
  const {
    publication: manifest,
    files,
    availableThrough,
    asOfMonth,
  } = await verifyPublication(c, versionDir, conn);
  const timeContext: TimeContext = Object.create(null);
  const observationDirectory = new Map<string, ScopedWave[]>();
  for (const source of c.manifest.time_sources) {
    const d = c.datasets.get(source.anchor_dataset)!;
    const from = "FROM read_parquet($1)";
    const path = [files.get(d.id)!];
    const month = availableThrough.get(source.id)!;
    const context: SourceContext = { actualThrough: month, availableThrough: month };
    if (source.kind === "observation") {
      const obs = source.observation;
      const { organization, path: dept } = scopeColumns(c, d);
      const expr = (id: string) => `CAST(${dimensionSql(d, id)} AS VARCHAR)`;
      const id = expr(obs.id_dimension),
        date = expr(obs.date_dimension);
      const data = await conn.runAndReadAll(
        `SELECT DISTINCT ${id} AS id, ${date} AS date, coalesce(${expr(obs.title_dimension ?? obs.id_dimension)},${id}) AS title, ${organization} AS organization, ${dept ? ident(dept) : "NULL"} AS path ${from} WHERE ${id} IS NOT NULL AND ${date} IS NOT NULL ORDER BY date,id`,
        path,
      );
      const rows = data.getRowObjectsJson() as ScopedWave[];
      observationDirectory.set(source.id, rows);
      context.occurrences = waves(rows);
    }
    timeContext[source.id] = context;
  }
  const params: Params = [];
  const tree = c.manifest.org_scope.department_tree;
  const directorySelects = [...c.datasets.values()].map((d) => {
    const { organization, path } = scopeColumns(c, d);
    const member = (key: string | undefined) =>
      key && d.dimensions.some((x) => x.id === key) ? dimensionSql(d, key) : "NULL";
    return `SELECT DISTINCT ${organization} AS organization, ${member(tree?.id_dimension)} AS department_id, ${member(tree?.label_dimension)} AS department_name, ${path ? ident(path) : "NULL"} AS department_id_path FROM read_parquet(${bind(params, files.get(d.id)!)})`;
  });
  const entries = (
    await conn.runAndReadAll(`${directorySelects.join(" UNION ")} ORDER BY ALL`, params)
  ).getRowObjectsJson();
  const orgDirectory = {
    organizations: [
      ...new Set(entries.map((e) => e.organization).filter((v) => typeof v === "string")),
    ],
    departments: entries.filter((e) => e.department_id !== null),
  };
  return {
    versionDir,
    version: manifest.version,
    fingerprint: manifest.fingerprint,
    asOfMonth,
    files,
    timeContext: resolveReferences(c, timeContext),
    observationDirectory,
    orgDirectory,
  };
}
export function boundSnapshot(engine: DuckDbEngine, expected?: string) {
  const snapshot = engine.snapshot;
  if (expected !== undefined && expected !== snapshot.fingerprint)
    throw new ConflictError("数据版本已更新，请重新运行查询后再操作");
  return snapshot;
}
export function authorizedTimeContext(
  c: AuthorizedCatalog,
  snapshot: DataSnapshot,
  principal: Principal,
): TimeContext {
  const scope = principal.orgScope;
  const result = Object.fromEntries(
    Object.entries(snapshot.timeContext).filter(([id]) => c.visibleTimeSources.has(id)),
  );
  if (scope.kind !== "all" || principal.orgFilter)
    for (const [id, rows] of snapshot.observationDirectory) {
      if (!c.visibleTimeSources.has(id)) continue;
      const occurrences = waves(
        rows.filter(
          (r) =>
            scopeIncludes(scope, r.organization, r.path) &&
            (!principal.orgFilter || scopeIncludes(principal.orgFilter, r.organization, r.path)),
        ),
      );
      const latest = occurrences.at(-1)?.date.slice(0, 7) ?? null;
      result[id] = { actualThrough: latest, availableThrough: latest, occurrences };
    }
  return resolveReferences(c, result);
}

export async function createDuckDbEngine(options: Options) {
  const {
    catalog,
    dataDir,
    maxConcurrency = 16,
    queryTimeoutMs = 30_000,
    cacheSize = 256,
    maxQueue = maxConcurrency * 4,
    exportConcurrency = Math.max(1, Math.floor(maxConcurrency / 4)),
    cacheMaxBytes = 32 * 1024 * 1024,
  } = options;
  for (const [name, value, min] of [
    ["maxConcurrency", maxConcurrency, 1],
    ["queryTimeoutMs", queryTimeoutMs, 1],
    ["maxQueue", maxQueue, 0],
    ["exportConcurrency", exportConcurrency, 1],
    ["cacheMaxBytes", cacheMaxBytes, 0],
    ["cacheSize", cacheSize, 0],
    ["pollIntervalMs", options.pollIntervalMs ?? 0, 0],
    ["threads", options.threads ?? 1, 1],
  ] as const)
    if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`Invalid ${name}`);
  const instance = await DuckDBInstance.create(":memory:", {
    memory_limit: options.memoryLimit ?? "1GB",
    ...(options.threads ? { threads: String(options.threads) } : {}),
  });
  let closed = false;
  const admission = createAdmission(maxConcurrency, exportConcurrency, maxQueue);
  async function acquire(timeoutMs = queryTimeoutMs, signal?: AbortSignal, exporting = false) {
    const deadline = Date.now() + timeoutMs;
    const release = await admission.enter(deadline, exporting, signal);
    let conn: DuckDBConnection;
    try {
      conn = await instance.connect();
    } catch (e) {
      release();
      throw e;
    }
    let expired = false,
      released = false;
    const controller = new AbortController();
    function expire() {
      if (released || expired) return;
      expired = true;
      conn.interrupt();
      controller.abort();
    }
    const timer = Number.isFinite(deadline)
      ? setTimeout(expire, Math.max(0, deadline - Date.now()))
      : undefined;
    signal?.addEventListener("abort", expire, { once: true });
    function close() {
      if (released) return;
      released = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", expire);
      try {
        conn.closeSync();
      } finally {
        release();
      }
    }
    if (signal?.aborted || Date.now() >= deadline) {
      close();
      throw new QueryTimeoutError();
    }
    return {
      conn,
      close,
      signal: controller.signal,
      check() {
        if (expired || Date.now() >= deadline) throw new QueryTimeoutError();
      },
    };
  }
  async function withConnection<T>(
    fn: (conn: DuckDBConnection) => Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    const lease = await acquire(timeoutMs);
    try {
      const result = await fn(lease.conn);
      lease.check();
      return result;
    } catch (e) {
      lease.check();
      throw e;
    } finally {
      lease.close();
    }
  }
  function run<T>(fn: (conn: DuckDBConnection) => Promise<T>) {
    return withConnection(fn, queryTimeoutMs);
  }
  let snapshot: DataSnapshot;
  let cacheBytes = 0;
  const cache = new Map<string, { result: QueryResult; bytes: number }>();
  let lastRefreshAt = Date.now(),
    lastRefreshError: string | null = null;
  async function reload() {
    const dir = await resolveInside(dataDir, "current");
    const pub = await readPublication(dir);
    if (snapshot?.versionDir === dir && snapshot.fingerprint === pub.fingerprint) return false;
    const next = await withConnection((conn) => loadSnapshot(catalog, dir, conn), Infinity);
    snapshot = next;
    cache.clear();
    cacheBytes = 0;
    return true;
  }
  try {
    await reload();
  } catch (e) {
    instance.closeSync();
    throw e;
  }
  let pending: Promise<boolean> | undefined;
  function refreshIfChanged() {
    pending ??= reload()
      .then(
        (changed) => {
          lastRefreshError = null;
          return changed;
        },
        (e) => {
          lastRefreshError = "Publication refresh failed";
          throw e;
        },
      )
      .finally(() => {
        lastRefreshAt = Date.now();
        pending = undefined;
      });
    return pending;
  }
  const poll = options.pollIntervalMs
    ? setInterval(() => {
        void refreshIfChanged().catch((e) => console.error("Snapshot refresh failed", e));
      }, options.pollIntervalMs).unref()
    : undefined;
  let closing: Promise<void> | undefined;
  function close() {
    if (closing) return closing;
    closed = true;
    clearInterval(poll);
    closing = (async () => {
      await admission.close();
      cache.clear();
      instance.closeSync();
    })();
    return closing;
  }
  async function listDimensionValues(p: Principal, dimensionId: string, contains = "") {
    const snap = snapshot,
      auth = authorizeCatalog(catalog, p),
      dim = auth.dimensions.get(dimensionId);
    if (!dim || dim.internal) throw new NotFoundError("Dimension unavailable");
    const { visibleDatasets } = auth;
    const source = catalog.manifest.time_sources.find(
      (s) =>
        auth.visibleTimeSources.has(s.id) &&
        s.kind === "observation" &&
        Object.values(s.observation).includes(dimensionId),
    );
    if (
      source?.kind === "observation" &&
      visibleDatasets.has(source.anchor_dataset) &&
      supportsDatasetScope(catalog, catalog.datasets.get(source.anchor_dataset)!, p)
    ) {
      buildDatasetRlsSql(catalog, catalog.datasets.get(source.anchor_dataset)!, p, []);
      const values = authorizedTimeContext(auth, snap, p)[source.id].occurrences!.filter((v) =>
        [v.id, v.title, v.date].some((s) => s?.toLowerCase().includes(contains.toLowerCase())),
      );
      const wave_field =
        dimensionId === source.observation.id_dimension
          ? "id"
          : dimensionId === source.observation.date_dimension
            ? "date"
            : "title";
      return {
        values: structuredClone(values.slice(0, 200)),
        truncated: values.length > 200,
        wave_field,
      };
    }
    const params: Params = [];
    const select = (d: Dataset) => {
      const value = dimensionSql(d, dimensionId),
        path = bind(params, snap.files.get(d.id)!);
      const where = [`${value} IS NOT NULL`, buildDatasetRlsSql(catalog, d, p, params)].filter(
        Boolean,
      );
      return `SELECT DISTINCT ${value} AS v FROM read_parquet(${path}) WHERE ${where.join(" AND ")}`;
    };
    const parts = [...catalog.datasets.values()]
      .filter(
        (d) =>
          visibleDatasets.has(d.id) &&
          supportsDatasetScope(catalog, d, p) &&
          d.dimensions.some((v) => v.id === dimensionId && !v.internal),
      )
      .map(select);
    if (!parts.length) throw new ForbiddenError("No applicable organization or department scope");
    const sql = `SELECT DISTINCT v FROM (${parts.join(" UNION ALL ")}) WHERE contains(lower(CAST(v AS VARCHAR)),lower(${bind(params, contains)})) ORDER BY v LIMIT 201`;
    const values = await run(async (conn) =>
      (await conn.runAndReadAll(sql, params)).getRowObjectsJson().map((r) => r.v),
    );
    return { values: values.slice(0, 200), truncated: values.length > 200 };
  }
  return {
    catalog,
    get snapshot() {
      return snapshot;
    },
    run,
    acquire,
    acquireExport: () => acquire(queryTimeoutMs, undefined, true),
    async health() {
      if (closed) throw new EngineError(503, "Engine closed");
      const snap = snapshot;
      await access(join(snap.versionDir, "manifest.json"), constants.R_OK);
      return {
        ok: true,
        version: snap.version,
        last_refresh_at: lastRefreshAt,
        last_refresh_error: lastRefreshError,
      };
    },
    refreshIfChanged,
    listDimensionValues,
    close,
    cached(key: string) {
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        return structuredClone(hit.result);
      }
    },
    cacheAggregate(snap: DataSnapshot, key: string, result: QueryResult) {
      if (closed || snap !== snapshot || !cacheSize) return;
      const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(result));
      if (bytes > cacheMaxBytes) return;
      cacheBytes -= cache.get(key)?.bytes ?? 0;
      cache.delete(key);
      cache.set(key, { result: structuredClone(result), bytes });
      cacheBytes += bytes;
      while (cache.size > cacheSize || cacheBytes > cacheMaxBytes) {
        const oldest = cache.keys().next().value!;
        cacheBytes -= cache.get(oldest)!.bytes;
        cache.delete(oldest);
      }
    },
  };
}
export type DuckDbEngine = Awaited<ReturnType<typeof createDuckDbEngine>>;
