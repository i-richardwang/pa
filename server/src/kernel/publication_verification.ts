import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type Catalog,
  defineCatalog,
  type GovernancePolicy,
  governs,
  implicitSourceGrain,
  ISO_MONTH_RE,
  isRecord,
  KernelError,
  type OrgDirectorySpec,
  type PublicationManifest,
  parseManifest,
  parseManifestFiles,
  periodStart,
  pointToStartDate,
  quoteIdent,
  sameStructure,
  type SourceSpec,
  sourcePolicy,
  sourceRowsSql,
  stampPhysicalTypes,
  truncatePeriodSql,
  watermarkDate,
} from "@pa/kernel";
import { readAndValidateOrgDirectory } from "../platform/org_directory_io.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { readDocument } from "./package_documents.ts";

export interface PackageIssue {
  /** Where the issue was found: a package file, source, unit, assertion or publication file. */
  scope: string;
  code: string;
  message: string;
  suggestion?: string;
}

/** Snapshot-like roles whose watermark period must actually be present in the published data. */
const PERIOD_COMPLETE_ROLES = new Set(["entity_state", "entity_survival", "org_aggregate"]);

/** Issues of a failed step; kernel diagnostics keep their code, node and suggestion. */
export function issuesOf(scope: string, error: unknown): PackageIssue[] {
  if (error instanceof KernelError)
    return error.diagnostics.map((d) => ({
      scope: d.node_id ? `${scope} · 节点 ${d.node_id}` : scope,
      code: d.code,
      message: d.message,
      suggestion: d.suggestion,
    }));
  const { code, path } = (error ?? {}) as { code?: unknown; path?: unknown };
  const message =
    code === "ENOENT" && typeof path === "string"
      ? `文件不存在或无法访问：${path}`
      : error instanceof Error
        ? error.message
        : String(error);
  return [{ scope, code: "PACKAGE_INVALID", message }];
}

export async function attempt<T>(
  issues: PackageIssue[],
  scope: string,
  run: () => Promise<T> | T,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    issues.push(...issuesOf(scope, error));
    return undefined;
  }
}

/** Every catalog source must be governed by the effective policy, and the policy only by sources. */
export function verifyGovernance(
  catalog: Catalog,
  standalone: GovernancePolicy | undefined,
  policy: GovernancePolicy,
  policyName: string,
  issues: PackageIssue[],
) {
  const fail = (scope: string, message: string, suggestion: string) =>
    issues.push({ scope, code: "GOVERNANCE_INVALID", message, suggestion });
  for (const source of Object.values(catalog.sources)) {
    const scope = `数据源 ${source.id}`;
    const declared = standalone?.sources[source.id];
    if (standalone && !declared)
      fail(scope, `${policyName} 未声明该数据源，读取将一律被拒绝`, "在治理策略中补齐该数据源");
    else if (declared && !sameStructure(sourcePolicy(source), declared))
      fail(
        scope,
        `${policyName} 的结构字段（role、time_column、entity_key、anonymous_key、org_column、dept_path_column）与目录不一致`,
        "使治理策略与目录的物理结构字段保持一致",
      );
    else {
      const effective = policy.sources[source.id];
      if (!effective || !governs(source, effective))
        fail(
          scope,
          "目录内联策略与独立治理策略的下确界无法治理该数据源（缺少时间、主体、匿名或组织键列的治理声明，或身份分类冲突）",
          "为该源的时间列、主体键、匿名键与组织列补齐治理声明并保持身份分类一致",
        );
    }
  }
  for (const id of Object.keys(standalone?.sources ?? {}))
    if (!Object.hasOwn(catalog.sources, id))
      fail(`治理策略 ${id}`, `${policyName} 声明了目录中不存在的数据源`, "移除多余声明或补齐目录");
}

/**
 * Every source's file is registered and has a watermark, and a snapshot-like source's watermark
 * period is actually present in its data.
 */
async function verifyWatermarks(
  instance: DuckDBInstance,
  catalog: Catalog,
  manifest: PublicationManifest,
  issues: PackageIssue[],
) {
  const fail = (scope: string, message: string, suggestion: string) =>
    issues.push({ scope, code: "PUBLICATION_INVALID", message, suggestion });
  const conn = await instance.connect();
  try {
    for (const source of Object.values(catalog.sources)) {
      const scope = `数据源 ${source.id}`;
      const ref = source.logical_table_ref;
      if (ref && !Object.hasOwn(manifest.files, ref))
        fail(
          scope,
          `发布清单未登记数据源文件「${ref}」`,
          "重新发布并在 manifest.json 中登记该文件",
        );
      const mark = manifest.watermarks[source.id];
      if (!mark) {
        fail(
          scope,
          "发布清单缺少该数据源的水位线",
          "在发布清单中声明 available_through 或 watermarks",
        );
        continue;
      }
      const start = manifest.coverage_starts?.[source.id];
      const from = start && pointToStartDate(start);
      const through = watermarkDate(mark);
      if (from && from > through) {
        fail(scope, `历史覆盖起点 ${start} 晚于水位线 ${mark}`, "请核对发布区间");
        continue;
      }
      if (!source.table_ref.endsWith(".parquet")) continue;
      const { earliest, latest } = await periodBounds(conn, source);
      // Sparse events can be absent even for the entire publication period. Complete
      // sources must also witness both endpoint periods. Extrema suffice once bounded.
      const complete = PERIOD_COMPLETE_ROLES.has(source.role);
      const samePeriod = (boundary: string, actual: string | null) => {
        const grain =
          ISO_MONTH_RE.test(boundary) &&
          (source.time_grain === "day" || source.time_grain === "wave")
            ? "month"
            : source.time_grain;
        return (
          actual && periodStart(actual, grain) === periodStart(pointToStartDate(boundary), grain)
        );
      };
      if (
        start &&
        from &&
        ((earliest && earliest < from) || (complete && !samePeriod(start, earliest)))
      )
        fail(
          scope,
          `历史覆盖起点 ${start} 与实际最早时点 ${earliest ?? "（无数据）"} 不符`,
          "请核对时间列与 coverage_starts",
        );
      if ((latest && latest > through) || (complete && !samePeriod(mark, latest)))
        fail(
          scope,
          `发布水位线 ${mark} 与实际最新时点 ${latest ?? "（无数据）"} 不符`,
          "请核对时间列与 watermarks",
        );
    }
  } finally {
    conn.closeSync();
  }
}

async function periodBounds(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  source: SourceSpec,
) {
  const column = `"${source.time_column.replaceAll('"', '""')}"`;
  const reader = await conn.runAndReadAll(
    `SELECT strftime(min(${column}), '%Y-%m-%d') AS earliest, strftime(max(${column}), '%Y-%m-%d') AS latest FROM read_parquet($1)`,
    [source.table_ref],
  );
  const { earliest, latest } = reader.getRowObjectsJson()[0]!;
  return {
    earliest: typeof earliest === "string" ? earliest : null,
    latest: typeof latest === "string" ? latest : null,
  };
}

export async function verifyOrderedDomains(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  catalog: Catalog,
  issues: PackageIssue[],
  scopePrefix = "",
): Promise<void> {
  const checkedTables = new Set<string>();
  for (const source of Object.values(catalog.sources)) {
    const isParquet = source.table_ref.endsWith(".parquet");
    const from = isParquet
      ? "read_parquet($1)"
      : source.table_ref.split(".").map(quoteIdent).join(".");
    const paramOffset = isParquet ? 2 : 1;
    for (const [colName, colSpec] of Object.entries(source.columns)) {
      const allowed = colSpec.ordered_values;
      if (!allowed?.length) continue;
      const dedupeKey = `${source.table_ref}\0${colName}\0${allowed.join("\0")}`;
      if (checkedTables.has(dedupeKey)) continue;
      checkedTables.add(dedupeKey);
      const col = quoteIdent(colName);
      const placeholders = allowed.map((_, i) => `$${i + paramOffset}`).join(", ");
      const params = isParquet ? [source.table_ref, ...allowed] : [...allowed];
      const scope = `${scopePrefix}数据源 ${source.id} · 列 ${colName}`;
      const rows = await attempt(issues, scope, async () => {
        const reader = await conn.runAndReadAll(
          `SELECT ${col} AS bad_val, count(*) AS n FROM ${from} WHERE ${col} IS NOT NULL AND ${col} NOT IN (${placeholders}) GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 5`,
          params,
        );
        return reader.getRowObjectsJson();
      });
      if (rows?.length) {
        const offenders = rows.map((r) => `「${String(r.bad_val)}」(${Number(r.n)}行)`).join("、");
        issues.push({
          scope,
          code: "DOMAIN_VIOLATION",
          message: `物理数据包含未在 ordered_values 封闭枚举域中登记的取值：${offenders}`,
          suggestion: `清洗数据或补充 catalog.yml 中 ${colName}.ordered_values；若为开放文本列请移除 ordered_values`,
        });
      }
    }
  }
}

export async function verifyUniqueKeys(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  catalog: Catalog,
  issues: PackageIssue[],
  scopePrefix = "",
): Promise<void> {
  const checked = new Set<string>();
  for (const source of Object.values(catalog.sources)) {
    const grain = implicitSourceGrain(source);
    if (!source.unique_keys?.length && !grain) continue;
    const rows = sourceRowsSql(source);
    const from = `(SELECT * FROM ${rows.sql}) AS s`;
    const sourceKey = JSON.stringify([rows.sql, rows.params]);

    for (const key of source.unique_keys ?? []) {
      const sorted = [...new Set(key)].sort();
      const bucketed =
        source.role === "org_aggregate" &&
        source.time_grain !== "wave" &&
        key.includes(source.time_column);
      const dedupeKey = `explicit\0${sourceKey}\0${bucketed ? source.time_grain : ""}\0${sorted.join("\0")}`;
      if (checked.has(dedupeKey)) continue;
      checked.add(dedupeKey);
      const scope = `${scopePrefix}数据源 ${source.id} · 唯一键 (${key.join(", ")})`;
      const quoted = key.map((c) => `s.${quoteIdent(c)}`);
      const anyNull = quoted.map((c) => `${c} IS NULL`).join(" OR ");
      const allPresent = quoted.map((c) => `${c} IS NOT NULL`).join(" AND ");
      const groupExprs = bucketed
        ? [
            ...key.filter((c) => c !== source.time_column).map((c) => `s.${quoteIdent(c)}`),
            truncatePeriodSql(source.time_grain, `s.${quoteIdent(source.time_column)}`),
          ].join(", ")
        : quoted.join(", ");
      const nullCount = await attempt(issues, scope, async () => {
        const reader = await conn.runAndReadAll(
          `SELECT count(*) AS n FROM ${from} WHERE ${anyNull}`,
          rows.params,
        );
        return Number(reader.getRowObjectsJson()[0]?.n ?? 0);
      });
      if (nullCount && nullCount > 0) {
        issues.push({
          scope,
          code: "PUBLICATION_INVALID",
          message: `声明的唯一键（${key.join("、")}）在物理数据中存在 ${nullCount} 行空值（NULL）`,
          suggestion: "清洗物理数据中的空值，或从 catalog.yml 的 unique_keys 中移除可空列",
        });
      }
      const dupStats = await attempt(issues, scope, async () => {
        const reader = await conn.runAndReadAll(
          `SELECT count(*) AS dup_groups, max(n) AS max_dup FROM (SELECT count(*) AS n FROM ${from} WHERE ${allPresent} GROUP BY ${groupExprs} HAVING count(*) > 1)`,
          rows.params,
        );
        const row = reader.getRowObjectsJson()[0];
        return { dupGroups: Number(row?.dup_groups ?? 0), maxDup: Number(row?.max_dup ?? 0) };
      });
      if (dupStats && dupStats.dupGroups > 0) {
        issues.push({
          scope,
          code: "PUBLICATION_INVALID",
          message: bucketed
            ? `数据源按时间粒度（${source.time_grain}）截断后，声明的唯一键（${key.join("、")}）存在 ${dupStats.dupGroups} 组重复行（单组最多 ${dupStats.maxDup} 行）`
            : `声明的唯一键（${key.join("、")}）在物理数据中存在 ${dupStats.dupGroups} 组重复行（单组最多 ${dupStats.maxDup} 行）`,
          suggestion: "去重物理数据或补齐 catalog.yml 的 unique_keys 使其真正唯一",
        });
      }
    }

    if (grain) {
      const sortedGrain = [...new Set(grain)].sort();
      const dedupeKey = `implicit\0${sourceKey}\0${source.time_column}\0${source.time_grain}\0${sortedGrain.join("\0")}`;
      if (checked.has(dedupeKey)) continue;
      checked.add(dedupeKey);
      const timeIdent = `s.${quoteIdent(source.time_column)}`;
      const bucketExpr = truncatePeriodSql(source.time_grain, timeIdent);
      const keyCols = [...grain, source.time_column];
      const quotedKeyCols = keyCols.map((c) => `s.${quoteIdent(c)}`);
      const anyNull = quotedKeyCols.map((c) => `${c} IS NULL`).join(" OR ");
      const allPresent = quotedKeyCols.map((c) => `${c} IS NOT NULL`).join(" AND ");
      const groupExprs = [...grain.map((c) => `s.${quoteIdent(c)}`), bucketExpr].join(", ");
      const scope = `${scopePrefix}数据源 ${source.id} · 隐式粒度 (${grain.join(", ")}, ${source.time_column}@${source.time_grain})`;
      const nullCount = await attempt(issues, scope, async () => {
        const reader = await conn.runAndReadAll(
          `SELECT count(*) AS n FROM ${from} WHERE ${anyNull}`,
          rows.params,
        );
        return Number(reader.getRowObjectsJson()[0]?.n ?? 0);
      });
      if (nullCount && nullCount > 0) {
        issues.push({
          scope,
          code: "PUBLICATION_INVALID",
          message: `数据源隐式按期唯一键（${keyCols.join("、")}）在物理数据中存在 ${nullCount} 行空值（NULL）`,
          suggestion: "清洗物理数据中时间列或粒度键列的空值，确保每行在所属时间桶内完整可归属",
        });
      }
      const dupStats = await attempt(issues, scope, async () => {
        const reader = await conn.runAndReadAll(
          `SELECT count(*) AS dup_groups, max(n) AS max_dup FROM (SELECT count(*) AS n FROM ${from} WHERE ${allPresent} GROUP BY ${groupExprs} HAVING count(*) > 1)`,
          rows.params,
        );
        const row = reader.getRowObjectsJson()[0];
        return { dupGroups: Number(row?.dup_groups ?? 0), maxDup: Number(row?.max_dup ?? 0) };
      });
      if (dupStats && dupStats.dupGroups > 0) {
        issues.push({
          scope,
          code: "PUBLICATION_INVALID",
          message: `数据源按时间粒度（${source.time_grain}）截断后，隐式唯一键（${grain.join("、")}、${source.time_column}）存在 ${dupStats.dupGroups} 组重复行（单组最多 ${dupStats.maxDup} 行）`,
          suggestion: `请确保同一 ${source.time_grain} 时间桶内每个（${grain.join("、")}）至多有一行，或修正 catalog.yml 的 role / time_grain`,
        });
      }
    }
  }
}

async function verifyOrgDirectory(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  orgDir: OrgDirectorySpec,
  manifest: PublicationManifest,
  issues: PackageIssue[],
  knownSources: ReadonlySet<string>,
): Promise<void> {
  const scope = orgDir.logical_table_ref
    ? `组织目录 ${orgDir.logical_table_ref}`
    : "组织目录 org_directory";
  if (orgDir.logical_table_ref && !Object.hasOwn(manifest.files, orgDir.logical_table_ref)) {
    issues.push({
      scope,
      code: "PUBLICATION_INVALID",
      message: `发布清单未登记组织目录文件「${orgDir.logical_table_ref}」`,
      suggestion: "重新发布并在 manifest.json 中登记该文件",
    });
  }

  const read = await attempt(issues, scope, () =>
    readAndValidateOrgDirectory(conn, orgDir.table_ref, { knownSources }),
  );
  if (!read) return;
  for (const issue of read.issues) {
    issues.push({
      scope,
      code: "PUBLICATION_INVALID",
      message: issue.message,
      suggestion: issue.suggestion,
    });
  }
}

export interface VerifyPublicationOptions {
  strict?: boolean;
  /**
   * Permits omitting `org_directory` only when replaying a historical publication that lacks its
   * own catalog snapshot, did not register the file in `manifest.files`, and has no such file on
   * disk.
   */
  allowLegacyMissingOrgDirectory?: boolean;
}

async function shouldOmitLegacyOrgDirectory(
  rawCatalog: unknown,
  files: PublicationManifest["files"],
  publicationDir: string,
): Promise<boolean> {
  if (!isRecord(rawCatalog) || !isRecord(rawCatalog.org_directory)) return false;
  const ref = rawCatalog.org_directory.table_ref;
  if (typeof ref !== "string" || !ref.endsWith(".parquet")) return false;
  const logicalRef = ref.replaceAll("\\", "/");
  if (Object.hasOwn(files, logicalRef)) return false;
  if (isAbsolute(ref)) return false;
  const base = await realpath(publicationDir);
  const candidate = resolve(base, ref);
  const rel = relative(base, candidate);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  try {
    await lstat(candidate);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") return false;
  }
  let parentRel = dirname(rel);
  while (parentRel !== "." && parentRel !== "") {
    try {
      await lstat(resolve(base, parentRel));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        const next = dirname(parentRel);
        if (next === parentRel) break;
        parentRel = next;
        continue;
      }
      return false;
    }
    try {
      const resolvedParent = await resolveInside(base, parentRel);
      return (await stat(resolvedParent)).isDirectory();
    } catch {
      return false;
    }
  }
  return true;
}

export async function verifyPublication(
  instance: DuckDBInstance,
  rawCatalog: unknown,
  catalogName: string,
  publicationDir: string,
  issues: PackageIssue[],
  options: VerifyPublicationOptions = {},
) {
  const { strict = false } = options;
  const check = <T>(scope: string, fn: () => T | Promise<T>) =>
    strict ? fn() : attempt(issues, scope, fn);
  const scope = "发布清单 manifest.json";
  const raw = await check(scope, async () =>
    readDocument(await resolveInside(publicationDir, "manifest.json")),
  );
  if (raw === undefined) return undefined;
  // Digests first: a tampered file reports its integrity breach even when its schema drifted too.
  const files = await check(scope, () => parseManifestFiles(raw));
  if (!files) return undefined;
  const verified = await verifyPublicationFiles(files, publicationDir, (name, error) =>
    issues.push({
      scope: `发布文件 ${name}`,
      code: "PUBLICATION_INVALID",
      message: error instanceof Error ? error.message : String(error),
      suggestion: "重新生成并发布该数据版本",
    }),
  );
  if (strict && issues.length) return;
  let effectiveRawCatalog = rawCatalog;
  if (
    options.allowLegacyMissingOrgDirectory &&
    isRecord(rawCatalog) &&
    (await shouldOmitLegacyOrgDirectory(rawCatalog, files, publicationDir))
  ) {
    const { org_directory: _, ...withoutOrgDir } = rawCatalog;
    effectiveRawCatalog = withoutOrgDir;
  }
  const catalog = await check(catalogName, async () =>
    stampPhysicalTypes(
      instance,
      defineCatalog(await bindTables(effectiveRawCatalog, publicationDir)),
    ),
  );
  if (!catalog) return undefined;
  const manifest = await check(scope, () => normalizeManifest(raw, catalog));
  if (!manifest) return undefined;
  await verifyWatermarks(instance, catalog, manifest, issues);
  const knownSources = new Set(Object.keys(catalog.sources));
  const conn = await instance.connect();
  try {
    await verifyOrderedDomains(conn, catalog, issues);
    await verifyUniqueKeys(conn, catalog, issues);
    if (catalog.org_directory) {
      await verifyOrgDirectory(conn, catalog.org_directory, manifest, issues, knownSources);
    }
  } finally {
    conn.closeSync();
  }
  return { catalog: { ...catalog, verified_vintage: manifest.vintage }, manifest, verified };
}
/** Binds relative Parquet `table_ref`s of a raw catalog document to one publication directory. */
export async function bindTables(raw: unknown, publicationDir: string): Promise<unknown> {
  if (!isRecord(raw) || !isRecord(raw.sources)) return raw;
  const sources = raw.sources;
  const bound: Record<string, unknown> = {};
  for (const [key, source] of Object.entries(sources)) {
    const ref = isRecord(source) ? source.table_ref : undefined;
    bound[key] =
      typeof ref === "string" && ref.endsWith(".parquet")
        ? {
            ...(source as object),
            table_ref: await resolveInside(publicationDir, ref),
            logical_table_ref: ref.replaceAll("\\", "/"),
          }
        : source;
  }
  let org_directory = raw.org_directory;
  if (isRecord(org_directory)) {
    const ref = org_directory.table_ref;
    if (typeof ref === "string" && ref.endsWith(".parquet")) {
      org_directory = {
        ...org_directory,
        table_ref: await resolveInside(publicationDir, ref),
        logical_table_ref: ref.replaceAll("\\", "/"),
      };
    }
  }
  return {
    ...raw,
    sources: bound,
    ...(org_directory !== undefined && { org_directory }),
  };
}

/**
 * The manifest in its current form. A v2 manifest names its identity differently and dates each
 * file instead of each source; its digests carry over unchanged.
 */
export function normalizeManifest(raw: unknown, catalog: Catalog): PublicationManifest {
  if (!isRecord(raw) || raw.schema_version !== 2 || "watermarks" in raw) return parseManifest(raw);
  const files = parseManifestFiles(raw);
  const watermarks = Object.fromEntries(
    Object.entries(catalog.sources).flatMap(([key, { logical_table_ref: ref }]) =>
      ref && Object.hasOwn(files, ref) ? [[key, files[ref]!.available_through]] : [],
    ),
  );
  const published_at =
    raw.published_at === undefined &&
    typeof raw.as_of_month === "string" &&
    ISO_MONTH_RE.test(raw.as_of_month)
      ? `${raw.as_of_month}-01T00:00:00Z`
      : raw.published_at;
  return parseManifest({
    schema_version: 3,
    vintage: raw.version,
    published_at,
    watermarks,
    files,
  });
}

async function verifyPublicationFiles(
  files: PublicationManifest["files"],
  dir: string,
  onError: (name: string, error: unknown) => void,
): Promise<number> {
  let verified = 0;
  for (const [name, { sha256 }] of Object.entries(files)) {
    try {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(await resolveInside(dir, name)))
        hash.update(chunk);
      if (hash.digest("hex") !== sha256.toLowerCase())
        throw new Error("文件 SHA-256 与发布清单不一致，数据可能被篡改或未完整发布");
      verified++;
    } catch (error) {
      onError(name, error);
    }
  }
  return verified;
}
