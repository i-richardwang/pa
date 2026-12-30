// Native validation of a `@pa/kernel` semantic package. Without data it checks the catalog,
// the standalone policy and every certified unit statically; against a publication it also verifies
// the manifest, file digests and physical types and executes every regression assertion.

import { PRODUCT_NAME } from "@pa/kernel/protocol";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  ScalarSchema,
  GroupBySchema,
  ClockSpecSchema,
  composeView,
  type ViewDefinition,
  defineCatalog,
  DIAGNOSTIC_CODES,
  executeUnit,
  IDENT_RE,
  KernelError,
  own,
  parsePolicy,
  parseLegacyUnits,
  quoteIdent,
  sqlType,
  stampPhysicalTypes,
  verifyAssertions,
  verifyInvariants,
  type AnalysisUnit,
  type AnalysisViewer,
  type Catalog,
  type ClockSpec,
  type ColumnSpec,
  type GovernancePolicy,
  type OrgClause,
  type Publication,
  type Scalar,
  type SourceSpec,
  WatermarkSchema,
} from "@pa/kernel";
import { z } from "zod";
import { buildAdminCatalogSources, collectKnownCatalogMembers } from "../platform/access.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import {
  checkUnitsInOrder,
  checkViews,
  compilePackageView,
  compilePackageUnit,
  governingPolicy,
  packageChecker,
  packageFiles,
  readDocument,
} from "../kernel/catalog_loader.ts";
import { validateSeedDocument } from "../kernel/seed_validation.ts";

import {
  verifyGovernance,
  verifyPublication,
  verifyOrderedDomains,
  verifyUniqueKeys,
  attempt,
  issuesOf,
  type PackageIssue,
} from "../kernel/publication_verification.ts";
export type { PackageIssue };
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

/** A static check assumes every source is published through any clock a unit is checked at. */
const STATIC_WATERMARK = "9999-12";

interface Bound {
  catalog: Catalog;
  manifest: Publication;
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
  const result = await verifyPublication(instance, rawCatalog, catalogName, publicationDir, issues);
  if (!result) return;
  report.publication = { vintage: result.manifest.vintage, verified_files: result.verified };
  return result;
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

const names = z.array(z.string()).default([]);
const fixtureSources = z
  .union([z.literal("all"), z.record(fixtureIdent, z.array(fixtureIdent))])
  .default("all");
/** Org scope as the kernel's own clauses, or as one flat grant where `*` means every organization. */
const FixtureViewerSchema = z.union([
  z.strictObject({
    org_clauses: z.array(z.strictObject({ orgs: names, dept_ids: names })),
    sources: fixtureSources,
  }),
  z
    .strictObject({
      authorized_orgs: z.array(z.string()).default(["*"]),
      authorized_dept_ids: names,
      sources: fixtureSources,
    })
    .transform(({ authorized_orgs, authorized_dept_ids, sources }) => ({
      sources,
      org_clauses: authorized_orgs.includes("*")
        ? []
        : ([{ orgs: authorized_orgs, dept_ids: authorized_dept_ids }] satisfies OrgClause[]),
    })),
]);
const FixtureCaseSchema = z
  .strictObject({
    id: fixtureIdent,
    description: z.string().min(1),
    unit_id: fixtureIdent,
    version: z.string().min(1).optional(),
    clock: ClockSpecSchema,
    group_by: GroupBySchema.optional(),
    params: z.record(z.string(), z.unknown()).optional(),
    viewer: FixtureViewerSchema.optional(),
    row_where: z.record(z.string(), ScalarSchema).optional(),
    column: z.string().min(1).optional(),
    expect: ScalarSchema.optional(),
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
      watermarks: z.record(z.string(), WatermarkSchema).optional(),
    })
    .optional(),
  tables: z.record(fixtureIdent, z.array(z.record(z.string(), ScalarSchema))),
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
  const defaultViewer: AnalysisViewer = packageChecker();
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
    const manifest: Publication = {
      vintage: doc.manifest?.vintage ?? `fixture_${doc.id}`,
      published_at: doc.manifest?.published_at ?? new Date(0).toISOString(),
      watermarks,
    };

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
          fixtureCatalog = await stampPhysicalTypes(duck, {
            ...catalog,
            sources: fixtureSources,
          });
          await verifyOrderedDomains(conn, fixtureCatalog, report.issues, `${scope} · `);
          await verifyUniqueKeys(conn, fixtureCatalog, report.issues, `${scope} · `);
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
          const viewer: AnalysisViewer = c.viewer
            ? {
                mode: "analysis",
                viewer_id: `fixture_${c.id}`,
                org_clauses: c.viewer.org_clauses,
                sources: c.viewer.sources,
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
            group_by: c.group_by,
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
  views: Map<ViewDefinition, string>,
  report: KernelPackageReport,
) {
  const viewer = packageChecker();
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
          const actual =
            outcome.detail ?? (outcome.actual === undefined ? "无匹配行" : String(outcome.actual));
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

  const policyPath = files.policy;
  const policyName = policyPath ? name(policyPath) : "目录内联策略";
  const standalone = policyPath
    ? await attempt(issues, policyName, async () => parsePolicy(await readDocument(policyPath)))
    : undefined;

  const instance = dataDir ? await DuckDBInstance.create(":memory:") : undefined;
  try {
    const bound =
      instance && dataDir
        ? await bindPublication(instance, rawCatalog, catalogName, dataDir, report)
        : await bindStatic(rawCatalog, catalogName, issues);
    if (!bound) return report;
    const { catalog, manifest } = bound;
    report.sources = Object.keys(catalog.sources);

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

    const legacyPath = files.legacyUnits;
    const legacyUnits = legacyPath
      ? await attempt(issues, name(legacyPath), async () =>
          parseLegacyUnits(await readDocument(legacyPath)),
        )
      : undefined;
    if (legacyPath && !legacyUnits) return report;
    const units: AnalysisUnit[] = [];
    // Registered units are re-parsed copies, so files are keyed by the unique `id@version`.
    const fileOf = new Map<string, string>();
    const key = (unit: AnalysisUnit) => `${unit.id}@${unit.version}`;
    for (const path of files.units) {
      const unitName = name(path);
      const unit = await attempt(issues, unitName, async () =>
        compilePackageUnit(await readDocument(path), legacyUnits),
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
    const checked = checkUnitsInOrder(units, catalog, policy, manifest, {
      validateRelease: true,
      legacyUnits,
    });
    if (legacyPath && checked.legacyIssues.length)
      issues.push(...issuesOf(name(legacyPath), new KernelError(checked.legacyIssues)));
    for (const unit of units) {
      const coveredByFixture =
        fixtureCoveredExact.has(key(unit)) ||
        (fixtureCoveredLatest.has(unit.id) && checked.latest.get(unit.id) === unit);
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
    for (const { unit, diagnostics } of checked.rejected)
      issues.push(...issuesOf(scopeOf(unit), new KernelError(diagnostics)));
    const views = new Map<ViewDefinition, string>();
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
    if (files.seed) {
      const seedName = name(files.seed);
      const rawSeed = await attempt(issues, seedName, () => readDocument(files.seed!));
      if (rawSeed !== undefined) {
        const unitIds = new Set(checked.registry.listCertified().map((u) => u.id));
        const viewIds = new Set([...views.keys()].map((v) => v.id));
        const seedResult = validateSeedDocument(rawSeed, {
          catalogSources: buildAdminCatalogSources(catalog, policy),
          knownMembers: collectKnownCatalogMembers(catalog, policy, unitIds),
          unitIds,
          viewIds,
          scope: seedName,
        });
        issues.push(...seedResult.issues);
      }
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
      `${PRODUCT_NAME} 语义包 ${dir} 校验失败，共 ${issues.length} 个问题：`,
      ...issues.map(
        (i) =>
          `  - [${i.code}] ${i.scope}：${i.message}${i.suggestion ? `（建议：${i.suggestion}）` : ""}`,
      ),
    ].join("\n");
  const head = publication
    ? `${PRODUCT_NAME} 语义包 ${dir} 校验通过（发布版本 ${publication.vintage}）`
    : `${PRODUCT_NAME} 语义包 ${dir} 静态校验通过（目录、治理策略与认证单元类型检查）`;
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
