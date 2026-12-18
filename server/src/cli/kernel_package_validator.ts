// Native validation of a PA Next `@pa/kernel` semantic package. Without data it checks the catalog,
// the standalone policy and every certified unit statically; against a publication it also verifies
// the manifest, file digests and physical types and executes every regression assertion.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  ClockSpecSchema,
  composeView,
  type ViewSpec,
  defineCatalog,
  DIAGNOSTIC_CODES,
  executeUnit,
  governs,
  IDENT_RE,
  KernelError,
  own,
  parseManifest,
  parsePolicy,
  quoteIdent,
  sameStructure,
  sourcePolicy,
  sqlType,
  stampPhysicalTypes,
  verifyAssertions,
  verifyInvariants,
  type AnalysisUnit,
  type Catalog,
  type ClockSpec,
  type ColumnSpec,
  type GovernancePolicy,
  type PublicationManifest,
  type Scalar,
  type SourceSpec,
  type ViewerContext,
} from "@pa/kernel";
import { YAMLParseError } from "yaml";
import { z } from "zod";
import { resolveInside } from "../platform/resolve_inside.ts";
import {
  bindTables,
  checkUnitsInOrder,
  checkViews,
  compilePackageView,
  compilePackageUnit,
  governingPolicy,
  normalizeManifest,
  packageChecker,
  packageFiles,
  readDocument,
} from "../kernel/catalog_loader.ts";

export interface PackageIssue {
  /** Where the issue was found: a package file, source, unit, assertion or publication file. */
  scope: string;
  code: string;
  message: string;
  suggestion?: string;
}

export interface KernelPackageReport {
  package_dir: string;
  /** Publication verified against; absent for a static check. */
  publication?: { vintage: string; verified_files: number };
  sources: string[];
  units: string[];
  views: string[];
  assertions: { declared: number; passed: number };
  invariants: { declared: number; passed: number };
  fixtures: { declared: number; passed: number };
  issues: PackageIssue[];
}

/** Snapshot-like roles whose watermark period must actually be present in the published data. */
const PERIOD_COMPLETE_ROLES = new Set(["entity_state", "entity_survival", "org_aggregate"]);

/** A static check assumes every source is published through any clock a unit is checked at. */
const STATIC_WATERMARK = "9999-12";

/** Issues of a failed step; kernel diagnostics keep their code, node and suggestion. */
function issuesOf(scope: string, error: unknown): PackageIssue[] {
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

async function attempt<T>(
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

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

type ManifestFiles = Record<string, { sha256?: unknown } | null>;

function manifestFiles(raw: unknown): ManifestFiles | undefined {
  if (typeof raw !== "object" || raw === null || !("files" in raw)) return undefined;
  const files = (raw as { files: unknown }).files;
  return typeof files === "object" && files !== null ? (files as ManifestFiles) : undefined;
}

/** Verifies every SHA-256 the manifest registers; returns how many files matched. */
async function verifyDigests(
  files: ManifestFiles | undefined,
  publicationDir: string,
  issues: PackageIssue[],
): Promise<number> {
  let verified = 0;
  for (const [name, meta] of Object.entries(files ?? {})) {
    if (typeof meta?.sha256 !== "string") continue;
    const scope = `发布文件 ${name}`;
    const path = await attempt(issues, scope, () => resolveInside(publicationDir, name));
    const actual = path && (await attempt(issues, scope, () => sha256(path)));
    if (!actual) continue;
    if (actual === meta.sha256.toLowerCase()) verified++;
    else
      issues.push({
        scope,
        code: "PUBLICATION_INVALID",
        message: "文件 SHA-256 与发布清单不一致，数据可能被篡改或未完整发布",
        suggestion: "重新生成并发布该数据版本",
      });
  }
  return verified;
}

/**
 * Every source's file is registered and has a watermark, and a snapshot-like source's watermark
 * period is actually present in its data.
 */
async function verifyWatermarks(
  instance: DuckDBInstance,
  catalog: Catalog,
  manifest: PublicationManifest,
  files: ManifestFiles | undefined,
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
      const len = Math.min(mark.length, periodLength(source));
      const target = mark.slice(0, len);
      if (latest === null || latest.slice(0, len) < target)
        fail(
          scope,
          `发布水位线 ${mark} 晚于实际数据的最新时点 ${latest ?? "（无数据）"}，会在无数据的时点虚构状态`,
          "修正发布清单的水位线，或补齐该时点的数据",
        );
      else if (!(await hasPeriod(conn, source, target)))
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

function periodLength(source: SourceSpec): number {
  return source.time_grain === "year" ? 4 : source.time_grain === "month" ? 7 : 10;
}

function periodFormat(length: number): string {
  return length <= 4 ? "%Y" : length <= 7 ? "%Y-%m" : "%Y-%m-%d";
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
  target: string,
): Promise<boolean> {
  const column = `"${source.time_column.replaceAll('"', '""')}"`;
  const format = periodFormat(target.length);
  const reader = await conn.runAndReadAll(
    `SELECT count(*) AS n FROM read_parquet($1) WHERE strftime(${column}, '${format}') = $2`,
    [source.table_ref, target],
  );
  return Number(reader.getRowObjectsJson()[0]?.n ?? 0) > 0;
}

/** Every catalog source must be governed by the effective policy, and the policy only by sources. */
function verifyGovernance(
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

interface Bound {
  catalog: Catalog;
  manifest: PublicationManifest;
}

async function verifyOrderedDomains(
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

/** Catalog bound to `dataDir/current`, stamped with verified physical types, and its manifest. */
async function bindPublication(
  instance: DuckDBInstance,
  rawCatalog: unknown,
  catalogName: string,
  dataDir: string,
  report: KernelPackageReport,
): Promise<Bound | undefined> {
  const { issues } = report;
  const publicationDir = await attempt(issues, "发布目录", () => resolveInside(dataDir, "current"));
  if (!publicationDir) return undefined;
  const scope = "发布清单 manifest.json";
  const raw = await attempt(issues, scope, async () =>
    readDocument(await resolveInside(publicationDir, "manifest.json")),
  );
  if (raw === undefined) return undefined;
  // Digests first: a tampered file reports its integrity breach even when its schema drifted too.
  const files = manifestFiles(raw);
  const verified = await verifyDigests(files, publicationDir, issues);
  const catalog = await attempt(issues, catalogName, async () =>
    stampPhysicalTypes(instance, defineCatalog(await bindTables(rawCatalog, publicationDir))),
  );
  if (!catalog) return undefined;
  const manifest = await attempt(issues, scope, () => normalizeManifest(raw, catalog));
  if (!manifest) return undefined;
  await verifyWatermarks(instance, catalog, manifest, files, issues);
  const conn = await instance.connect();
  try {
    await verifyOrderedDomains(conn, catalog, issues);
  } finally {
    conn.closeSync();
  }
  report.publication = { vintage: manifest.vintage, verified_files: verified };
  return { catalog, manifest };
}

/** Catalog checked against its declared schema under a manifest publishing every source. */
async function bindStatic(
  rawCatalog: unknown,
  catalogName: string,
  issues: PackageIssue[],
): Promise<Bound | undefined> {
  const catalog = await attempt(issues, catalogName, () => defineCatalog(rawCatalog));
  if (!catalog) return undefined;
  const watermarks = Object.fromEntries(
    Object.keys(catalog.sources).map((id) => [id, STATIC_WATERMARK]),
  );
  return {
    catalog,
    manifest: { vintage: "static_validation", published_at: new Date(0).toISOString(), watermarks },
  };
}

const fixtureIdent = z.string().regex(IDENT_RE, "必须为小写 ASCII snake_case 标识符");
const fixtureScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const FixtureViewerSchema = z.strictObject({
  authorized_orgs: z.array(z.string()).default(["*"]),
  authorized_dept_paths: z.array(z.string()).optional(),
  pii_drilldown: z.boolean().default(false),
  sensitivities: z.array(z.string()).default([]),
});
const FixtureCaseSchema = z
  .strictObject({
    id: fixtureIdent,
    description: z.string().min(1),
    unit_id: fixtureIdent,
    version: z.string().min(1).optional(),
    clock: ClockSpecSchema,
    params: z.record(z.string(), z.unknown()).optional(),
    viewer: FixtureViewerSchema.optional(),
    row_where: z.record(z.string(), fixtureScalar).optional(),
    column: z.string().min(1).optional(),
    expect: fixtureScalar.optional(),
    tolerance: z.number().min(0).optional(),
    expect_suppressed: z.literal(true).optional(),
    expect_row_count: z.number().int().min(0).optional(),
    expect_error: z.enum(DIAGNOSTIC_CODES).optional(),
  })
  .superRefine((c, ctx) => {
    const modes = [
      c.expect !== undefined,
      c.expect_suppressed === true,
      c.expect_row_count !== undefined,
      c.expect_error !== undefined,
    ].filter(Boolean).length;
    if (modes !== 1)
      ctx.addIssue({
        code: "custom",
        message:
          "每条 fixture 用例须且只能声明 expect、expect_suppressed、expect_row_count 或 expect_error 之一",
      });
    if ((c.expect !== undefined || c.expect_suppressed) && !c.column)
      ctx.addIssue({
        code: "custom",
        path: ["column"],
        message: "校验单元格值或隐藏状态必须指定 column",
      });
    if (
      (c.expect_row_count !== undefined || c.expect_error !== undefined) &&
      c.column !== undefined
    )
      ctx.addIssue({
        code: "custom",
        path: ["column"],
        message: "expect_row_count / expect_error 不接受 column",
      });
    if (c.expect_error !== undefined && c.row_where !== undefined)
      ctx.addIssue({
        code: "custom",
        path: ["row_where"],
        message: "expect_error 不接受 row_where",
      });
    if (c.tolerance !== undefined && typeof c.expect !== "number")
      ctx.addIssue({
        code: "custom",
        path: ["tolerance"],
        message: "tolerance 仅适用于数值类型的 expect",
      });
  });
const FixtureDocumentSchema = z.strictObject({
  id: fixtureIdent,
  description: z.string().min(1).optional(),
  manifest: z
    .strictObject({
      vintage: z.string().min(1).optional(),
      published_at: z.string().min(1).optional(),
      watermarks: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  tables: z.record(fixtureIdent, z.array(z.record(z.string(), fixtureScalar))),
  cases: z.array(FixtureCaseSchema).min(1),
});
type FixtureDocument = z.output<typeof FixtureDocumentSchema>;

function fixtureSqlType(col: ColumnSpec): string {
  switch (col.physical_type) {
    case "int32":
      return "INTEGER";
    case "int64":
      return "BIGINT";
    case "float32":
      return "FLOAT";
    case "float64":
      return "DOUBLE";
    case "decimal":
      return "DECIMAL(18, 4)";
    case "timestamptz":
      return "TIMESTAMPTZ";
    default:
      return sqlType(col.scalar);
  }
}

/** Executes every deterministic micro-fixture in an isolated in-memory DuckDB instance. */
async function verifyFixtures(
  fixtures: { name: string; doc: FixtureDocument }[],
  catalog: Catalog,
  policy: GovernancePolicy,
  checked: ReturnType<typeof checkUnitsInOrder>,
  report: KernelPackageReport,
) {
  const baseChecker = packageChecker(policy);
  // Match production analysis (`withoutDrilldown`): default fixture execution never exposes PII.
  const defaultViewer: ViewerContext = {
    ...baseChecker,
    capabilities: { ...baseChecker.capabilities, pii_drilldown: false },
  };
  for (const { name, doc } of fixtures) {
    const scope = `${name}（${doc.id}）`;
    const unknownSources = Object.keys(doc.tables).filter((s) => !own(catalog.sources, s));
    if (unknownSources.length) {
      report.issues.push({
        scope,
        code: "FIXTURE_INVALID",
        message: `fixture 引用了目录中不存在的数据源：${unknownSources.join("、")}`,
        suggestion: "移除多余表定义或核对 catalog.yml 中的数据源 id",
      });
      continue;
    }
    const unknownWatermarks = Object.keys(doc.manifest?.watermarks ?? {}).filter(
      (s) => !own(catalog.sources, s),
    );
    if (unknownWatermarks.length) {
      report.issues.push({
        scope,
        code: "FIXTURE_INVALID",
        message: `fixture 水位线引用了目录中不存在的数据源：${unknownWatermarks.join("、")}`,
        suggestion: "修正 manifest.watermarks 中的数据源 id",
      });
      continue;
    }
    let badColumn = false;
    for (const [sourceId, rows] of Object.entries(doc.tables)) {
      const source = catalog.sources[sourceId]!;
      for (const [idx, row] of rows.entries()) {
        const extra = Object.keys(row).filter((col) => !own(source.columns, col));
        if (extra.length) {
          report.issues.push({
            scope: `${scope} · ${sourceId}[${idx}]`,
            code: "FIXTURE_INVALID",
            message: `fixture 行包含数据源「${sourceId}」未声明的列：${extra.join("、")}`,
            suggestion: "按 catalog.yml 中的列名修正 fixture 测试数据",
          });
          badColumn = true;
          break;
        }
      }
      if (badColumn) break;
    }
    if (badColumn) continue;

    const watermarks = Object.fromEntries(
      Object.keys(catalog.sources).map((id) => [
        id,
        own(doc.manifest?.watermarks ?? {}, id) ?? STATIC_WATERMARK,
      ]),
    );
    const manifest = await attempt(report.issues, scope, () =>
      parseManifest({
        vintage: doc.manifest?.vintage ?? `fixture_${doc.id}`,
        published_at: doc.manifest?.published_at ?? new Date(0).toISOString(),
        watermarks,
      }),
    );
    if (!manifest) continue;

    const duck = await DuckDBInstance.create(":memory:");
    try {
      const conn = await duck.connect();
      try {
        let fixtureCatalog: Catalog;
        try {
          const fixtureSources: Record<string, SourceSpec> = {};
          for (const [sourceId, source] of Object.entries(catalog.sources)) {
            const tableName = `__fixture_${sourceId}`;
            const colEntries = Object.entries(source.columns);
            const ddl = colEntries
              .map(([colName, colSpec]) => `${quoteIdent(colName)} ${fixtureSqlType(colSpec)}`)
              .join(", ");
            await conn.run(`CREATE TABLE ${quoteIdent(tableName)} (${ddl})`);
            const rows = own(doc.tables, sourceId) ?? [];
            if (rows.length) {
              const placeholders = colEntries
                .map(([, colSpec], i) =>
                  colSpec.scalar === "date" || colSpec.scalar === "timestamp"
                    ? `CAST($${i + 1} AS ${fixtureSqlType(colSpec)})`
                    : `$${i + 1}`,
                )
                .join(", ");
              const insertSql = `INSERT INTO ${quoteIdent(tableName)} VALUES (${placeholders})`;
              for (const row of rows)
                await conn.run(
                  insertSql,
                  colEntries.map(([colName]) => own(row, colName) ?? null),
                );
            }
            fixtureSources[sourceId] = {
              ...source,
              table_ref: tableName,
              logical_table_ref: undefined,
            };
          }
          fixtureCatalog = await stampPhysicalTypes(duck, { sources: fixtureSources });
          await verifyOrderedDomains(conn, fixtureCatalog, report.issues, `${scope} · `);
        } catch (error) {
          report.issues.push({
            scope,
            code: "FIXTURE_INVALID",
            message: `fixture 测试数据建表或写入失败：${error instanceof Error ? error.message : String(error)}`,
            suggestion: "检查 fixture 行中的日期格式与列值类型是否符合 catalog.yml 声明",
          });
          continue;
        }

        for (const c of doc.cases) {
          const caseScope = `${scope} · 用例 ${c.id}`;
          const unit = checked.registry.resolve(c.unit_id, c.version);
          if (!unit) {
            report.issues.push({
              scope: caseScope,
              code: "FIXTURE_FAILED",
              message: `用例引用的单元「${c.unit_id}${c.version ? ` v${c.version}` : ""}」未注册或未通过静态校验`,
              suggestion: "确认单元 id 与版本正确且单元自身通过校验",
            });
            continue;
          }
          const viewer: ViewerContext = c.viewer
            ? {
                viewer_id: `fixture_${c.id}`,
                authorized_orgs: c.viewer.authorized_orgs,
                ...(c.viewer.authorized_dept_paths && {
                  authorized_dept_paths: c.viewer.authorized_dept_paths,
                }),
                capabilities: {
                  pii_drilldown: c.viewer.pii_drilldown,
                  sensitivities: c.viewer.sensitivities,
                },
              }
            : defaultViewer;
          const run = await executeUnit({
            instance: duck,
            unit,
            catalog: fixtureCatalog,
            policy,
            registry: checked.registry,
            viewer,
            clock: c.clock as ClockSpec,
            manifest,
            params: c.params,
            require_aggregated: true,
          });
          if (c.expect_error) {
            if (!run.ok && run.diagnostics.some((d) => d.code === c.expect_error)) {
              report.fixtures.passed++;
            } else {
              const actual = run.ok
                ? "执行成功（未报错）"
                : run.diagnostics.map((d) => d.code).join("、");
              report.issues.push({
                scope: caseScope,
                code: "FIXTURE_FAILED",
                message: `期望诊断码 ${c.expect_error}，实际 ${actual}；说明：${c.description}`,
              });
            }
            continue;
          }
          if (!run.ok) {
            report.issues.push(...issuesOf(caseScope, new KernelError(run.diagnostics)));
            continue;
          }
          const outCols = new Set(run.result.columns.map((col) => col.key));
          const badWhere = Object.keys(c.row_where ?? {}).filter((k) => !outCols.has(k));
          if (badWhere.length) {
            report.issues.push({
              scope: caseScope,
              code: "FIXTURE_FAILED",
              message: `row_where 引用了输出中不存在的列：${badWhere.join("、")}；说明：${c.description}`,
            });
            continue;
          }
          const matched = run.result.rows.filter((r) =>
            Object.entries(c.row_where ?? {}).every(([k, v]) => {
              const coord = own(r, k);
              return coord !== undefined && !coord.suppressed && coord.value === v;
            }),
          );
          if (c.expect_row_count !== undefined) {
            if (matched.length === c.expect_row_count) report.fixtures.passed++;
            else
              report.issues.push({
                scope: caseScope,
                code: "FIXTURE_FAILED",
                message: `期望匹配 ${c.expect_row_count} 行，实际 ${matched.length} 行；说明：${c.description}`,
              });
            continue;
          }
          if (matched.length !== 1) {
            report.issues.push({
              scope: caseScope,
              code: "FIXTURE_FAILED",
              message:
                matched.length === 0
                  ? `未找到匹配行（row_where 命中 0 行）；说明：${c.description}`
                  : `row_where 命中 ${matched.length} 行而不唯一，请补充维度坐标；说明：${c.description}`,
            });
            continue;
          }
          const cell = c.column ? own(matched[0]!, c.column) : undefined;
          if (!cell) {
            report.issues.push({
              scope: caseScope,
              code: "FIXTURE_FAILED",
              message: `输出中缺少列「${c.column}」；说明：${c.description}`,
            });
            continue;
          }
          if (c.expect_suppressed) {
            if (cell.suppressed === true && cell.value === null) report.fixtures.passed++;
            else
              report.issues.push({
                scope: caseScope,
                code: "FIXTURE_FAILED",
                message: `期望列「${c.column}」触发匿名隐藏，实际值为 ${JSON.stringify(cell.value)}；说明：${c.description}`,
              });
            continue;
          }
          const expected = c.expect as Scalar;
          const ok =
            !cell.suppressed &&
            (typeof expected === "number" && typeof cell.value === "number"
              ? Math.abs(cell.value - expected) <= (c.tolerance ?? 1e-9)
              : cell.value === expected);
          if (ok) report.fixtures.passed++;
          else
            report.issues.push({
              scope: caseScope,
              code: "FIXTURE_FAILED",
              message: `期望列「${c.column}」为 ${JSON.stringify(expected)}${typeof expected === "number" ? `（容差 ${c.tolerance ?? 1e-9}）` : ""}，实际 ${cell.suppressed ? "（已匿名隐藏）" : JSON.stringify(cell.value)}；说明：${c.description}`,
            });
        }
      } finally {
        conn.closeSync();
      }
    } finally {
      duck.closeSync();
    }
  }
}

/** Executes every registered unit's regression assertions and algebraic invariants against the bound publication. */
async function verifyRegressions(
  instance: DuckDBInstance,
  checked: ReturnType<typeof checkUnitsInOrder>,
  { catalog, manifest }: Bound,
  policy: GovernancePolicy,
  scopeOf: (unit: AnalysisUnit) => string,
  views: Map<ViewSpec, string>,
  report: KernelPackageReport,
) {
  const viewer = packageChecker(policy);
  const { registry } = checked;
  const context = {
    instance,
    catalog,
    policy,
    registry,
    viewer,
    manifest,
    require_aggregated: true,
  };
  for (const unit of checked.registered) await verify({ ...context, unit }, scopeOf(unit));
  for (const [view, scope] of views) {
    await attempt(report.issues, scope, async () => {
      const composed = composeView({ ...context, view });
      const input = { ...context, ...composed };
      const run = await executeUnit({ ...input, clock: view.clock ?? { kind: "latest" } });
      if (!run.ok) throw new KernelError(run.diagnostics);
      // A single unwrapped metric carries its own tests, distinct from this view's contract.
      const bind = <T extends { params?: Record<string, unknown> }>(a: T) => ({
        ...a,
        params: { ...composed.params, ...a.params },
      });
      await verify(
        {
          ...input,
          unit: {
            ...composed.unit,
            assertions: (view.assertions ?? []).map(bind),
            invariants: (view.invariants ?? []).map(bind),
          },
        },
        scope,
      );
    });
  }
  async function verify(input: Parameters<typeof verifyAssertions>[0], scope: string) {
    const { unit } = input;
    const verified = await attempt(report.issues, scope, () => verifyAssertions(input));
    if (verified) {
      if (!verified.ok) {
        report.issues.push(...issuesOf(scope, new KernelError(verified.diagnostics)));
      } else {
        for (const outcome of verified.outcomes) {
          if (outcome.passed) {
            report.assertions.passed++;
            continue;
          }
          const assertion = unit.assertions?.find((a) => a.id === outcome.id);
          const actual = outcome.actual === undefined ? "无匹配行" : String(outcome.actual);
          const note = assertion?.description ? `；口径说明：${assertion.description}` : "";
          report.issues.push({
            scope: `${scope} · 断言 ${outcome.id}`,
            code: "ASSERTION_FAILED",
            message: `回归断言未通过：期望 ${outcome.expected}（容差 ${assertion?.tolerance ?? 1e-9}），实际 ${actual}${note}`,
            suggestion: "核对单元口径改动与数据发布；确属预期变化时递增单元版本并更新断言",
          });
        }
      }
    }
    if (!unit.invariants?.length) return;
    const invResult = await attempt(report.issues, scope, () => verifyInvariants(input));
    if (!invResult) return;
    if (!invResult.ok) {
      report.issues.push(...issuesOf(scope, new KernelError(invResult.diagnostics)));
      return;
    }
    for (const outcome of invResult.outcomes) {
      if (outcome.passed) {
        report.invariants.passed++;
        continue;
      }
      const inv = unit.invariants.find((i) => i.id === outcome.id);
      const note = inv?.description ? `；口径说明：${inv.description}` : "";
      report.issues.push({
        scope: `${scope} · 不变量 ${outcome.id}`,
        code: "INVARIANT_FAILED",
        message: `代数不变量未通过：${outcome.detail}${note}`,
        suggestion: "核对单元逻辑或上游数据质量是否违背不变量约束",
      });
    }
  }
}

/**
 * Validates a kernel semantic package. With `dataDir`, the catalog binds to `dataDir/current`,
 * physical types are stamped and checked, the publication's integrity is verified and every
 * certified unit's regression assertions are executed. Collects every issue instead of stopping at
 * the first, except when the catalog, manifest or policy is unusable.
 */
export async function validateKernelPackage(
  packageDir: string,
  dataDir?: string,
): Promise<KernelPackageReport> {
  const issues: PackageIssue[] = [];
  const report: KernelPackageReport = {
    package_dir: packageDir,
    sources: [],
    units: [],
    views: [],
    assertions: { declared: 0, passed: 0 },
    invariants: { declared: 0, passed: 0 },
    fixtures: { declared: 0, passed: 0 },
    issues,
  };
  const root = await attempt(issues, "语义包目录", () => realpath(packageDir));
  const files = root && (await attempt(issues, "语义包目录", () => packageFiles(root)));
  if (!root || !files) return report;
  // Package files resolve to real paths, so they are named relative to the real package root.
  const name = (path: string) => relative(root, path).replaceAll("\\", "/");
  const catalogPath = files.catalog;
  if (!catalogPath) {
    issues.push({
      scope: "语义包目录",
      code: "PACKAGE_INVALID",
      message: "缺少 catalog.yml / catalog.yaml / catalog.json",
    });
    return report;
  }
  const catalogName = name(catalogPath);
  const rawCatalog = await attempt(issues, catalogName, () => readDocument(catalogPath));
  if (rawCatalog === undefined) return report;

  const instance = dataDir ? await DuckDBInstance.create(":memory:") : undefined;
  try {
    const bound =
      instance && dataDir
        ? await bindPublication(instance, rawCatalog, catalogName, dataDir, report)
        : await bindStatic(rawCatalog, catalogName, issues);
    if (!bound) return report;
    const { catalog, manifest } = bound;
    report.sources = Object.keys(catalog.sources);

    const policyPath = files.policy;
    const policyName = policyPath ? name(policyPath) : "目录内联策略";
    const standalone = policyPath
      ? await attempt(issues, policyName, async () => parsePolicy(await readDocument(policyPath)))
      : undefined;
    if (policyPath && !standalone) return report;
    const policy = governingPolicy(catalog, standalone);
    verifyGovernance(catalog, standalone, policy, policyName, issues);

    const parsedFixtures: { name: string; doc: FixtureDocument }[] = [];
    const fixtureIds = new Map<string, string>();
    const fixtureCoveredExact = new Set<string>();
    const fixtureCoveredLatest = new Set<string>();
    for (const path of files.fixtures) {
      const fixtureName = name(path);
      const raw = await attempt(issues, fixtureName, () => readDocument(path));
      if (raw === undefined) continue;
      const parsed = FixtureDocumentSchema.safeParse(raw);
      if (!parsed.success) {
        for (const issue of parsed.error.issues)
          issues.push({
            scope: fixtureName,
            code: "FIXTURE_INVALID",
            message: `fixture 字段「${issue.path.join(".") || "(root)"}」不合法：${issue.message}`,
            suggestion: "按 fixture 规范修正表数据与 cases 声明",
          });
        continue;
      }
      const dup = fixtureIds.get(parsed.data.id);
      if (dup) {
        issues.push({
          scope: fixtureName,
          code: "FIXTURE_INVALID",
          message: `fixture id「${parsed.data.id}」与 ${dup} 重复`,
          suggestion: "每个 fixture 文件须使用唯一的 id",
        });
        continue;
      }
      fixtureIds.set(parsed.data.id, fixtureName);
      parsedFixtures.push({ name: fixtureName, doc: parsed.data });
      // Only positive execution cases (not `expect_error`-only denials) prove a unit's output logic.
      for (const c of parsed.data.cases) {
        if (c.expect_error) continue;
        if (c.version) fixtureCoveredExact.add(`${c.unit_id}@${c.version}`);
        else fixtureCoveredLatest.add(c.unit_id);
      }
    }

    const units: AnalysisUnit[] = [];
    // Registered units are re-parsed copies, so files are keyed by the unique `id@version`.
    const fileOf = new Map<string, string>();
    const key = (unit: AnalysisUnit) => `${unit.id}@${unit.version}`;
    for (const path of files.units) {
      const unitName = name(path);
      const unit = await attempt(issues, unitName, async () =>
        compilePackageUnit(await readDocument(path)),
      );
      if (!unit) continue;
      const duplicate = fileOf.get(key(unit));
      if (duplicate) {
        issues.push({
          scope: unitName,
          code: "LIFECYCLE_INVALID",
          message: `认证单元「${unit.id}」版本 ${unit.version} 与 ${duplicate} 重复`,
          suggestion: "每个认证单元版本只能由一个文件声明",
        });
        continue;
      }
      units.push(unit);
      fileOf.set(key(unit), unitName);
    }
    const latestVersionOf = new Map<string, string>();
    for (const unit of units) latestVersionOf.set(unit.id, unit.version);
    for (const unit of units) {
      const coveredByFixture =
        fixtureCoveredExact.has(key(unit)) ||
        (fixtureCoveredLatest.has(unit.id) && latestVersionOf.get(unit.id) === unit.version);
      if (!unit.assertions?.length && !unit.invariants?.length && !coveredByFixture)
        issues.push({
          scope: fileOf.get(key(unit))!,
          code: "ASSERTION_MISSING",
          message: `认证单元「${unit.id}」未声明回归断言、代数不变量或微样本夹具，无法锁定认证口径`,
          suggestion: "至少声明一条 assertions、invariants 或在 fixtures/ 中覆盖该单元",
        });
    }
    report.units = units.map((u) => u.id);
    report.assertions.declared = units.reduce((n, u) => n + (u.assertions?.length ?? 0), 0);
    report.invariants.declared = units.reduce((n, u) => n + (u.invariants?.length ?? 0), 0);
    report.fixtures.declared = parsedFixtures.reduce((n, f) => n + f.doc.cases.length, 0);
    const scopeOf = (unit: AnalysisUnit) => `${fileOf.get(key(unit))}（${unit.id}）`;
    const checked = checkUnitsInOrder(units, catalog, policy, manifest, true);
    for (const { unit, diagnostics } of checked.rejected)
      issues.push(...issuesOf(scopeOf(unit), new KernelError(diagnostics)));
    const views = new Map<ViewSpec, string>();
    for (const path of files.views) {
      const view = await attempt(issues, name(path), async () =>
        compilePackageView(await readDocument(path)),
      );
      if (!view) continue;
      views.set(view, name(path));
      report.views.push(view.id);
      report.assertions.declared += view.assertions?.length ?? 0;
      report.invariants.declared += view.invariants?.length ?? 0;
    }
    for (const { view, diagnostics } of checkViews(
      [...views.keys()],
      checked.registry,
      catalog,
      policy,
      manifest,
      true,
    )) {
      issues.push(...issuesOf(views.get(view)!, new KernelError(diagnostics)));
      views.delete(view);
    }
    if (parsedFixtures.length)
      await verifyFixtures(parsedFixtures, catalog, policy, checked, report);
    if (instance) await verifyRegressions(instance, checked, bound, policy, scopeOf, views, report);
    return report;
  } finally {
    instance?.closeSync();
  }
}

/** Human-readable Chinese report: a summary when clean, otherwise every issue. */
export function formatKernelReport(report: KernelPackageReport): string {
  const {
    package_dir: dir,
    publication,
    sources,
    units,
    views,
    assertions,
    invariants,
    fixtures,
    issues,
  } = report;
  if (issues.length)
    return [
      `PA Next 语义包 ${dir} 校验失败，共 ${issues.length} 个问题：`,
      ...issues.map(
        (i) =>
          `  - [${i.code}] ${i.scope}：${i.message}${i.suggestion ? `（建议：${i.suggestion}）` : ""}`,
      ),
    ].join("\n");
  const head = publication
    ? `PA Next 语义包 ${dir} 校验通过（发布版本 ${publication.vintage}）`
    : `PA Next 语义包 ${dir} 静态校验通过（目录、治理策略与认证单元类型检查）`;
  return [
    head,
    `  数据源 ${sources.length} 个：${sources.join("、")}`,
    `  认证单元 ${units.length} 个：${units.join("、")}`,
    `  官方视图 ${views.length} 个：${views.join("、")}`,
    publication
      ? `  回归断言 ${assertions.passed}/${assertions.declared} 条在真实发布数据上通过`
      : `  回归断言 ${assertions.declared} 条已声明；使用 --data-dir 在真实发布数据上执行`,
    ...(invariants.declared > 0
      ? [
          publication
            ? `  代数不变量 ${invariants.passed}/${invariants.declared} 条在真实发布数据上通过`
            : `  代数不变量 ${invariants.declared} 条已声明；使用 --data-dir 在真实发布数据上执行`,
        ]
      : []),
    ...(fixtures.declared > 0
      ? [`  微样本夹具 ${fixtures.passed}/${fixtures.declared} 条用例在独立内存库中通过`]
      : []),
    ...(publication
      ? [
          `  已核验发布清单水位线、${publication.verified_files} 个文件 SHA-256、全部声明列的 Parquet 物理类型与封闭枚举域`,
        ]
      : []),
  ].join("\n");
}
