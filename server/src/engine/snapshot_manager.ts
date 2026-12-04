import { readFile } from "node:fs/promises";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import type { Dataset, SemanticCatalog, Wave, SourceContext, TimeContext } from "@pa/semantic";
import { z } from "zod";
import {
  authorizeCatalog,
  type AuthorizedCatalog,
  buildDatasetRlsSql,
  scopeColumns,
  scopeIncludes,
  type Principal,
} from "./access_control.ts";
import { NotFoundError, QueryTimeoutError } from "./errors.ts";
import { resolveInside, verifySnapshotFiles } from "./package_loader.ts";
import { bind, dimensionSql, ident, type Params } from "./sql_expressions.ts";
import type { QueryResult } from "./query_executor.ts";

const publication = z.object({
  version: z.string().min(1),
  content_fingerprint: z.string().min(1),
  as_of_month: z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/),
  files: z.record(z.string(), z.unknown()),
});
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
};

function waves(rows: ScopedWave[]): Wave[] {
  const distinct = new Map<string, Wave>();
  for (const { id, date, title } of rows) distinct.set(id, { id, date, title });
  return [...distinct.values()];
}
async function loadSnapshot(
  c: SemanticCatalog,
  versionDir: string,
  manifest: z.infer<typeof publication>,
  conn: DuckDBConnection,
) {
  for (const d of c.datasets.values())
    if (!Object.hasOwn(manifest.files, d.parquet)) throw new Error(`Unpublished dataset: ${d.id}`);
  const files = await verifySnapshotFiles(c, versionDir, conn);
  const timeContext: TimeContext = Object.create(null);
  const observationDirectory = new Map<string, ScopedWave[]>();
  for (const source of c.manifest.time_sources) {
    const d = c.datasets.get(source.anchor_dataset)!;
    const from = "FROM read_parquet($1)";
    const path = [files.get(d.id)!];
    const period = ident(d.time_columns.period_month);
    const [row] = (
      await conn.runAndReadAll(`SELECT strftime(max(${period}), '%Y-%m') AS month ${from}`, path)
    ).getRowObjectsJson();
    const availableThrough = row.month as string | null;
    const context: SourceContext = { actualThrough: availableThrough, availableThrough };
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
  for (const source of c.manifest.time_sources) {
    let ref = source;
    while (ref.reference_source)
      ref = c.manifest.time_sources.find((s) => s.id === ref.reference_source)!;
    timeContext[source.id].actualThrough = timeContext[ref.id].availableThrough;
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
    fingerprint: manifest.content_fingerprint,
    asOfMonth: manifest.as_of_month,
    files,
    timeContext,
    observationDirectory,
    orgDirectory,
  };
}
export function scopedTimeContext(snapshot: DataSnapshot, principal: Principal): TimeContext {
  const scope = principal.orgScope;
  if (scope.kind === "all" && !principal.orgFilter) return snapshot.timeContext;
  const result = { ...snapshot.timeContext };
  for (const [id, rows] of snapshot.observationDirectory) {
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
  return result;
}

export function visibleTimeContext(c: AuthorizedCatalog, context: TimeContext): TimeContext {
  const domainIds = new Set(
    [...c.metrics.values()].filter((m) => !m.internal).map((m) => m.domain),
  );
  const sources = new Set(
    c.manifest.domains.filter((d) => domainIds.has(d.id)).map((d) => d.time_source),
  );
  return Object.fromEntries(Object.entries(context).filter(([id]) => sources.has(id)));
}

export async function createDuckDbEngine(options: Options) {
  const {
    catalog,
    dataDir,
    maxConcurrency = 16,
    queryTimeoutMs = 30_000,
    cacheSize = 256,
  } = options;
  for (const [name, value, min] of [
    ["maxConcurrency", maxConcurrency, 1],
    ["queryTimeoutMs", queryTimeoutMs, 1],
    ["cacheSize", cacheSize, 0],
    ["pollIntervalMs", options.pollIntervalMs ?? 0, 0],
    ["threads", options.threads ?? 1, 1],
  ] as const)
    if (!Number.isSafeInteger(value) || value < min) throw new RangeError(`Invalid ${name}`);
  const instance = await DuckDBInstance.create(":memory:", {
    memory_limit: options.memoryLimit ?? "1GB",
    ...(options.threads ? { threads: String(options.threads) } : {}),
  });
  let active = 0,
    closed = false;
  const waiters: ((reserved: boolean) => void)[] = [];
  let drained: (() => void) | undefined;
  function release() {
    const next = waiters.shift();
    if (next) {
      next(true);
      return;
    }
    active--;
    if (!active) drained?.();
  }
  async function acquire(timeoutMs: number | undefined) {
    if (closed) throw new Error("Engine closed");
    if (active < maxConcurrency) active++;
    else {
      const reserved = await new Promise<boolean>((resolve) => waiters.push(resolve));
      if (!reserved) throw new Error("Engine closed");
      if (closed) {
        release();
        throw new Error("Engine closed");
      }
    }
    let conn: DuckDBConnection;
    try {
      conn = await instance.connect();
    } catch (e) {
      release();
      throw e;
    }
    let expired = false;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            expired = true;
            conn.interrupt();
          }, timeoutMs);
    return {
      conn,
      check() {
        if (expired) throw new QueryTimeoutError();
      },
      close() {
        clearTimeout(timer);
        try {
          conn.closeSync();
        } finally {
          release();
        }
      },
    };
  }
  async function withConnection<T>(
    fn: (conn: DuckDBConnection) => Promise<T>,
    timeoutMs?: number,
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
  const cache = new Map<string, QueryResult>();
  async function reload() {
    const dir = await resolveInside(dataDir, "current");
    const manifest = publication.parse(
      JSON.parse(await readFile(await resolveInside(dir, "manifest.json"), "utf8")),
    );
    if (snapshot?.versionDir === dir && snapshot.fingerprint === manifest.content_fingerprint)
      return false;
    const next = await withConnection((conn) => loadSnapshot(catalog, dir, manifest, conn));
    snapshot = next;
    cache.clear();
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
    pending ??= reload().finally(() => {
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
    for (const wake of waiters.splice(0)) wake(false);
    closing = (async () => {
      if (active)
        await new Promise<void>((resolve) => {
          drained = resolve;
        });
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
      (s) => s.kind === "observation" && Object.values(s.observation).includes(dimensionId),
    );
    if (source?.kind === "observation") {
      if (!visibleDatasets.has(source.anchor_dataset))
        throw new NotFoundError("Dimension unavailable");
      buildDatasetRlsSql(catalog, catalog.datasets.get(source.anchor_dataset)!, p, []);
      const values = scopedTimeContext(snap, p)[source.id].occurrences!.filter((v) =>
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
          d.dimensions.some((v) => v.id === dimensionId && !v.internal),
      )
      .map(select);
    if (!parts.length) throw new NotFoundError("Dimension unavailable");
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
    acquire: () => acquire(queryTimeoutMs),
    refreshIfChanged,
    listDimensionValues,
    close,
    cached(key: string) {
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        return structuredClone(hit);
      }
    },
    cacheAggregate(snap: DataSnapshot, key: string, result: QueryResult) {
      if (closed || snap !== snapshot || !cacheSize) return;
      cache.set(key, structuredClone(result));
      if (cache.size > cacheSize) cache.delete(cache.keys().next().value!);
    },
  };
}
export type DuckDbEngine = Awaited<ReturnType<typeof createDuckDbEngine>>;
