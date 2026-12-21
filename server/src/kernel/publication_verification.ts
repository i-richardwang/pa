import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type Catalog,
  defineCatalog,
  type GovernancePolicy,
  governs,
  ISO_MONTH_RE,
  isRecord,
  KernelError,
  type PublicationManifest,
  parseManifest,
  periodStart,
  quoteIdent,
  sameStructure,
  type SourceSpec,
  sourcePolicy,
  stampPhysicalTypes,
  truncatePeriodSql,
  watermarkDate,
} from "@pa/kernel";
import { YAMLParseError } from "yaml";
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
  if (error instanceof YAMLParseError || error instanceof SyntaxError)
    return [
      {
        scope,
        code: "SYNTAX_ERROR",
        message: `文档解析失败：${error.message.split("\n")[0]}`,
        suggestion: "修正 YAML / JSON 语法",
      },
    ];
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
  files: Record<string, unknown> | undefined,
  issues: PackageIssue[],
) {
  const fail = (scope: string, message: string, suggestion: string) =>
    issues.push({ scope, code: "PUBLICATION_INVALID", message, suggestion });
  const conn = await instance.connect();
  try {
    for (const source of Object.values(catalog.sources)) {
      const scope = `数据源 ${source.id}`;
      const ref = source.logical_table_ref;
      if (files && ref && !Object.hasOwn(files, ref))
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
      if (!PERIOD_COMPLETE_ROLES.has(source.role) || !source.table_ref.endsWith(".parquet"))
        continue;
      const latest = await latestPeriod(conn, source);
      // A month-only watermark certifies a month of dated observations, not a specific day.
      const dated = source.time_grain === "day" || source.time_grain === "wave";
      const grain = dated && mark.length === 7 ? "month" : source.time_grain;
      const target = periodStart(watermarkDate(mark), grain);
      if (latest === null || periodStart(latest, grain) < target)
        fail(
          scope,
          `发布水位线 ${mark} 晚于实际数据的最新时点 ${latest ?? "（无数据）"}，会在无数据的时点虚构状态`,
          "修正发布清单的水位线，或补齐该时点的数据",
        );
      else if (!(await hasPeriod(conn, source, grain, target)))
        fail(
          scope,
          `发布水位线声明的时点 ${mark} 在实际数据中不存在（实际最新时点 ${latest}），会在该时点虚构空状态`,
          "补齐水位线对应时点的数据，或修正发布清单中的水位线",
        );
    }
  } finally {
    conn.closeSync();
  }
}

async function latestPeriod(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  source: SourceSpec,
): Promise<string | null> {
  const column = `"${source.time_column.replaceAll('"', '""')}"`;
  const reader = await conn.runAndReadAll(
    `SELECT strftime(max(${column}), '%Y-%m-%d') AS latest FROM read_parquet($1)`,
    [source.table_ref],
  );
  const latest = reader.getRowObjectsJson()[0]?.latest;
  return typeof latest === "string" ? latest : null;
}

async function hasPeriod(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  source: SourceSpec,
  grain: SourceSpec["time_grain"],
  target: string,
): Promise<boolean> {
  const column = `"${source.time_column.replaceAll('"', '""')}"`;
  const reader = await conn.runAndReadAll(
    `SELECT count(*) AS n FROM read_parquet($1) WHERE ${truncatePeriodSql(grain, column)} = CAST($2 AS DATE)`,
    [source.table_ref, target],
  );
  return Number(reader.getRowObjectsJson()[0]?.n ?? 0) > 0;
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

export async function verifyPublication(
  instance: DuckDBInstance,
  rawCatalog: unknown,
  catalogName: string,
  publicationDir: string,
  issues: PackageIssue[],
  strict = false,
) {
  const check = <T>(scope: string, fn: () => T | Promise<T>) =>
    strict ? fn() : attempt(issues, scope, fn);
  const scope = "发布清单 manifest.json";
  const raw = await check(scope, async () =>
    readDocument(await resolveInside(publicationDir, "manifest.json")),
  );
  if (raw === undefined) return undefined;
  // Digests first: a tampered file reports its integrity breach even when its schema drifted too.
  const files = manifestFiles(raw);
  const verified = await verifyPublicationFiles(files, publicationDir, (name, error) =>
    issues.push({
      scope: `发布文件 ${name}`,
      code: "PUBLICATION_INVALID",
      message: error instanceof Error ? error.message : String(error),
      suggestion: "重新生成并发布该数据版本",
    }),
  );
  if (strict && issues.length) return;
  const catalog = await check(catalogName, async () =>
    stampPhysicalTypes(instance, defineCatalog(await bindTables(rawCatalog, publicationDir))),
  );
  if (!catalog) return undefined;
  const manifest = await check(scope, () => normalizeManifest(raw, catalog));
  if (!manifest) return undefined;
  await verifyWatermarks(instance, catalog, manifest, files, issues);
  const conn = await instance.connect();
  try {
    await verifyOrderedDomains(conn, catalog, issues);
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
  return { ...raw, sources: bound };
}

export function normalizeManifest(raw: unknown, catalog: Catalog): PublicationManifest {
  if (!isRecord(raw) || raw.schema_version !== 2 || "watermarks" in raw || !isRecord(raw.files))
    return parseManifest(raw);
  const files = raw.files;
  const watermarks = Object.fromEntries(
    Object.entries(catalog.sources).flatMap(([key, source]) => {
      const ref = source.logical_table_ref;
      if (!ref || !Object.hasOwn(files, ref)) return [];
      const entry = files[ref];
      return [[key, isRecord(entry) ? entry.available_through : undefined]];
    }),
  );
  const published_at =
    raw.published_at === undefined &&
    typeof raw.as_of_month === "string" &&
    ISO_MONTH_RE.test(raw.as_of_month)
      ? `${raw.as_of_month}-01T00:00:00Z`
      : raw.published_at;
  return parseManifest({ vintage: raw.version, published_at, watermarks });
}

export function manifestFiles(raw: unknown) {
  return isRecord(raw) && isRecord(raw.files) ? raw.files : undefined;
}

export async function verifyPublicationFiles(
  files: Record<string, unknown> | undefined,
  dir: string,
  onError: (name: string, error: unknown) => void,
): Promise<number> {
  let verified = 0;
  for (const [name, meta] of Object.entries(files ?? {})) {
    if (!isRecord(meta) || meta.sha256 === undefined) continue;
    try {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(await resolveInside(dir, name)))
        hash.update(chunk);
      if (typeof meta.sha256 !== "string" || hash.digest("hex") !== meta.sha256.toLowerCase())
        throw new Error("文件 SHA-256 与发布清单不一致，数据可能被篡改或未完整发布");
      verified++;
    } catch (error) {
      onError(name, error);
    }
  }
  return verified;
}
