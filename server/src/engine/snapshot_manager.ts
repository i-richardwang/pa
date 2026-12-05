import {
  requireReference,
  type Dataset,
  type QueryResult,
  type SemanticCatalog,
} from "@pa/semantic";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { join } from "node:path";
import { readPublication } from "./publication.ts";
import {
  authorizeCatalog,
  buildDatasetRlsSql,
  supportsDatasetScope,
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
import { resolveInside } from "./resolve_inside.ts";
import { bind, dimensionSql, type Params } from "./sql_expressions.ts";

import { loadSnapshot, authorizedTimeContext, type DataSnapshot } from "./snapshot_context.ts";
export { authorizedTimeContext, type DataSnapshot } from "./snapshot_context.ts";
type AggregateResult = QueryResult & { structure_title: string };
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

export function boundSnapshot(engine: DuckDbEngine, expected?: string) {
  const snapshot = engine.snapshot;
  if (expected !== undefined && expected !== snapshot.fingerprint)
    throw new ConflictError("数据版本已更新，请重新运行查询后再操作");
  return snapshot;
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
  const cache = new Map<string, { result: AggregateResult; bytes: number }>();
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
  type Values = Awaited<ReturnType<typeof readDimensionValues>>;
  const valuesCaches = new WeakMap<DataSnapshot, Map<string, Values>>();
  async function listDimensionValues(p: Principal, dimensionId: string, contains = "") {
    const snap = snapshot;
    const key = JSON.stringify([
      p.role,
      p.orgScope,
      p.orgFilter,
      p.sensitiveScopes,
      dimensionId,
      contains,
    ]);
    let cache = valuesCaches.get(snap);
    if (!cache) {
      cache = new Map();
      valuesCaches.set(snap, cache);
    }
    const found = cache.get(key);
    if (found) {
      cache.delete(key);
      cache.set(key, found);
      return structuredClone(found);
    }
    const result = await readDimensionValues(snap, p, dimensionId, contains);
    if (cacheSize) {
      cache.set(key, structuredClone(result));
      if (cache.size > cacheSize) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
    }
    return result;
  }
  async function readDimensionValues(
    snap: DataSnapshot,
    p: Principal,
    dimensionId: string,
    contains: string,
  ) {
    const auth = authorizeCatalog(catalog, p),
      dim = auth.dimensions.get(dimensionId);
    if (!dim || dim.internal) throw new NotFoundError("Dimension unavailable");
    const { visibleDatasets } = auth;
    const source = catalog.manifest.time_sources.find(
      (s) =>
        auth.queryTimeSources.has(s.id) &&
        s.kind === "observation" &&
        Object.values(s.observation).includes(dimensionId),
    );
    const anchor = source && requireReference(catalog.datasets, source.anchor_dataset);
    if (
      anchor &&
      source?.kind === "observation" &&
      visibleDatasets.has(source.anchor_dataset) &&
      supportsDatasetScope(catalog, anchor, p)
    ) {
      buildDatasetRlsSql(catalog, anchor, p, []);
      const { occurrences } = authorizedTimeContext(auth, snap, p)[source.id];
      if (!occurrences) throw new Error(`Missing observation directory for ${source.id}`);
      const values = occurrences.filter((v) =>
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
        path = bind(params, requireReference(snap.files, d.id));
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
    const rank = dim.value_order
      ? `CASE v ${dim.value_order.map((v, i) => `WHEN ${bind(params, v)} THEN ${i}`).join(" ")} ELSE ${dim.value_order.length} END,`
      : "";
    const sql = `SELECT DISTINCT v FROM (${parts.join(" UNION ALL ")}) WHERE contains(lower(CAST(v AS VARCHAR)),lower(${bind(params, contains)})) ORDER BY ${rank}v LIMIT 201`;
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
    cacheAggregate(snap: DataSnapshot, key: string, result: AggregateResult) {
      if (closed || snap !== snapshot || !cacheSize) return;
      const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(result));
      if (bytes > cacheMaxBytes) return;
      cacheBytes -= cache.get(key)?.bytes ?? 0;
      cache.delete(key);
      cache.set(key, { result: structuredClone(result), bytes });
      cacheBytes += bytes;
      while (cache.size > cacheSize || cacheBytes > cacheMaxBytes) {
        const oldest = cache.entries().next();
        if (oldest.done) break;
        const [key, entry] = oldest.value;
        cacheBytes -= entry.bytes;
        cache.delete(key);
      }
    },
  };
}
export type DuckDbEngine = Awaited<ReturnType<typeof createDuckDbEngine>>;
