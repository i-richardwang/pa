// Native validation of a PA Next `@pa/kernel` semantic package. Without data it checks the catalog,
// the standalone policy and every certified unit statically; against a publication it also verifies
// the manifest, file digests and physical types and executes every regression assertion.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  defineCatalog,
  governs,
  KernelError,
  parsePolicy,
  sameStructure,
  sourcePolicy,
  stampPhysicalTypes,
  verifyAssertions,
  type AnalysisUnit,
  type Catalog,
  type GovernancePolicy,
  type PublicationManifest,
  type SourceSpec,
} from "@pa/kernel";
import { YAMLParseError } from "yaml";
import { resolveInside } from "../platform/resolve_inside.ts";
import {
  bindTables,
  checkUnitsInOrder,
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
  assertions: { declared: number; passed: number };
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

/** Executes every registered unit's regression assertions against the bound publication. */
async function verifyRegressions(
  instance: DuckDBInstance,
  checked: ReturnType<typeof checkUnitsInOrder>,
  { catalog, manifest }: Bound,
  policy: GovernancePolicy,
  scopeOf: (unit: AnalysisUnit) => string,
  report: KernelPackageReport,
) {
  const viewer = packageChecker(policy);
  const { registry } = checked;
  for (const unit of checked.registered) {
    const scope = scopeOf(unit);
    const input = { instance, unit, catalog, policy, registry, viewer, manifest };
    const verified = await attempt(report.issues, scope, () => verifyAssertions(input));
    if (!verified) continue;
    if (!verified.ok) {
      report.issues.push(...issuesOf(scope, new KernelError(verified.diagnostics)));
      continue;
    }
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
    assertions: { declared: 0, passed: 0 },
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
      if (!unit.assertions?.length)
        issues.push({
          scope: unitName,
          code: "ASSERTION_MISSING",
          message: `认证单元「${unit.id}」未声明回归断言，无法锁定认证口径`,
          suggestion: "至少声明一条以真实发布数据核验的 assertions",
        });
      units.push(unit);
      fileOf.set(key(unit), unitName);
    }
    report.units = units.map((u) => u.id);
    report.assertions.declared = units.reduce((n, u) => n + (u.assertions?.length ?? 0), 0);
    const scopeOf = (unit: AnalysisUnit) => `${fileOf.get(key(unit))}（${unit.id}）`;
    const checked = checkUnitsInOrder(units, catalog, policy, manifest, true);
    for (const { unit, diagnostics } of checked.rejected)
      issues.push(...issuesOf(scopeOf(unit), new KernelError(diagnostics)));
    if (instance) await verifyRegressions(instance, checked, bound, policy, scopeOf, report);
    return report;
  } finally {
    instance?.closeSync();
  }
}

/** Human-readable Chinese report: a summary when clean, otherwise every issue. */
export function formatKernelReport(report: KernelPackageReport): string {
  const { package_dir: dir, publication, sources, units, assertions, issues } = report;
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
    publication
      ? `  回归断言 ${assertions.passed}/${assertions.declared} 条在真实发布数据上通过`
      : `  回归断言 ${assertions.declared} 条已声明；使用 --data-dir 在真实发布数据上执行`,
    ...(publication
      ? [
          `  已核验发布清单水位线、${publication.verified_files} 个文件 SHA-256 与全部声明列的 Parquet 物理类型`,
        ]
      : []),
  ].join("\n");
}
