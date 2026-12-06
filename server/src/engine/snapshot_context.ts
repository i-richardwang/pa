import {
  requireReference,
  resolveTimeReferences,
  type Wave,
  type SourceContext,
  type TimeContext,
  type SemanticCatalog,
} from "@pa/semantic";
import type { DuckDBConnection } from "@duckdb/node-api";
import { verifyPublication } from "./publication.ts";
import {
  scopeColumns,
  scopeIncludes,
  type AuthorizedCatalog,
  type Principal,
} from "./access_control.ts";
import { dimensionSql, ident } from "./sql_expressions.ts";
import { loadOrgDirectoryIndex } from "./org_directory.ts";
type ScopedWave = Wave & { organization: string; path: string | null };
export type DataSnapshot = Awaited<ReturnType<typeof loadSnapshot>>;
function waves(rows: ScopedWave[]): Wave[] {
  const distinct = new Map<string, Wave>();
  for (const { id, date, title } of rows) distinct.set(id, { id, date, title });
  return [...distinct.values()];
}
export async function loadSnapshot(c: SemanticCatalog, versionDir: string, conn: DuckDBConnection) {
  const {
    publication: manifest,
    files,
    availableThrough,
    datasetThrough,
    snapshotMonths,
    asOfMonth,
  } = await verifyPublication(c, versionDir, conn);
  const timeContext: TimeContext = Object.create(null);
  const observationDirectory = new Map<string, ScopedWave[]>();
  for (const source of c.manifest.time_sources) {
    const d = requireReference(c.datasets, source.anchor_dataset);
    const from = "FROM read_parquet($1)";
    const path = [requireReference(files, d.id)];
    const month = requireReference(availableThrough, source.id);
    const context: SourceContext = { actualThrough: month, availableThrough: month };
    if (source.kind === "observation") {
      const obs = source.observation;
      const { organization, path: dept } = scopeColumns(c, d);
      const expr = (id: string) => `CAST(${dimensionSql(d, id)} AS VARCHAR)`;
      const id = expr(obs.id_dimension),
        date = expr(obs.date_dimension);
      const period = ident(d.time_columns.period_month);
      const data = await conn.runAndReadAll(
        `SELECT DISTINCT ${id} AS id, ${date} AS date, coalesce(${expr(obs.title_dimension ?? obs.id_dimension)},${id}) AS title, ${organization} AS organization, ${dept ? ident(dept) : "NULL"} AS path ${from}
         WHERE ${id} IS NOT NULL AND ${date} IS NOT NULL
           AND strftime(${period}, '%Y-%m') <= $2
         ORDER BY date,id`,
        [...path, month],
      );
      const rows = data.getRowObjectsJson() as ScopedWave[];
      observationDirectory.set(source.id, rows);
      context.occurrences = waves(rows);
    }
    timeContext[source.id] = context;
  }
  const orgDirectoryIndex = await loadOrgDirectoryIndex(c, files, conn);
  return {
    versionDir,
    version: manifest.version,
    fingerprint: manifest.fingerprint,
    asOfMonth,
    files,
    datasetThrough,
    snapshotMonths,
    timeContext: resolveTimeReferences(c, timeContext),
    observationDirectory,
    orgDirectoryIndex,
  };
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
  const resolved = resolveTimeReferences(c, result);
  for (const [id, ctx] of Object.entries(resolved))
    if (!c.queryTimeSources.has(id))
      resolved[id] = { actualThrough: ctx.actualThrough, availableThrough: ctx.availableThrough };
  return resolved;
}
