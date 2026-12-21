import { lstat, readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
  type Catalog,
  type ClockSpec,
  compileHybridUnit,
  compileInvariants,
  composeView,
  diagnostic,
  extractPolicy,
  type GovernancePolicy,
  isRecord,
  type KernelDiagnostic,
  KernelError,
  type PublicationManifest,
  parsePolicy,
  policyMeet,
  typeCheck,
  UnitRegistry,
  type ViewerContext,
  type ViewDefinition,
  ViewDefinitionSchema,
} from "@pa/kernel";
import { KernelOrgDirectory } from "../platform/org_directory.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { readDocument } from "./package_documents.ts";
import {
  manifestFiles,
  type PackageIssue,
  verifyGovernance,
  verifyPublication,
} from "./publication_verification.ts";
import { policySensitivities } from "./viewer_adapter.ts";

export interface KernelPackage {
  /** Physical schema, every column stamped with the storage type verified against the data. */
  catalog: Catalog;
  /** Governance the publication is read under: the catalog's inline policy met with `policy.*`. */
  policy: GovernancePolicy;
  manifest: PublicationManifest;
  /** Bundled certified units, registered in dependency order. */
  units: AnalysisUnit[];
  views: ViewDefinition[];
  /** Organizations and departments observed in the publication's org-scoped sources. */
  orgDirectory: KernelOrgDirectory;
  /** Real path of the immutable publication directory `current` resolved to at load time. */
  publication_dir: string;
  /** Directory the catalog and units were read from: the publication's snapshot or the package. */
  semantic_dir: string;
}

const DOCUMENT_EXTENSIONS = new Set([".yml", ".yaml", ".json"]);

export { readDocument };

const isMissing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  ((error as { code?: unknown }).code === "ENOENT" ||
    (error as { code?: unknown }).code === "ENOTDIR");

/**
 * Resolves an optional file or directory inside `root`. Only a genuinely absent directory entry
 * returns `undefined`; broken or out-of-root symlinks exist on disk and fail closed.
 */
async function resolveOptional(root: string, rel: string): Promise<string | undefined> {
  try {
    await lstat(join(root, rel));
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  return resolveInside(root, rel);
}

async function findDocument(dir: string, stem: string): Promise<string | undefined> {
  const found: string[] = [];
  for (const ext of DOCUMENT_EXTENSIONS) {
    const path = await resolveOptional(dir, `${stem}${ext}`);
    if (path) found.push(path);
  }
  if (found.length > 1)
    throw new KernelError([
      diagnostic(
        "CATALOG_INVALID",
        "",
        `目录中存在多个同名配置文件（${found.map((f) => f.split("/").at(-1)).join("、")}）`,
        `只保留一个 ${stem}.yml / ${stem}.yaml / ${stem}.json`,
      ),
    ]);
  return found[0];
}

/** Files of a semantic package directory: its catalog, optional standalone policy, units, views and fixtures. */
interface PackageFiles {
  catalog: string | undefined;
  policy: string | undefined;
  /** Unit documents under `units/`, sorted by file name. */
  units: string[];
  views: string[];
  /** Deterministic micro-fixture documents under `fixtures/`, sorted by file name. */
  fixtures: string[];
}

export async function packageFiles(dir: string): Promise<PackageFiles> {
  return {
    catalog: await findDocument(dir, "catalog"),
    policy: await findDocument(dir, "policy"),
    views: await listDocumentFiles(dir, "views"),
    units: await listDocumentFiles(dir, "units"),
    fixtures: await listDocumentFiles(dir, "fixtures"),
  };
}

/**
 * Semantic layer bound to a publication: a catalog snapshotted into the publication (directly or
 * under `package/`) replays exactly as published; otherwise the live package is used.
 */
export async function semanticDir(packageDir: string, publicationDir: string): Promise<string> {
  const nested = await resolveOptional(publicationDir, "package");
  for (const dir of [publicationDir, ...(nested ? [nested] : [])])
    if (await findDocument(dir, "catalog")) return dir;
  return packageDir;
}

export interface PublicationFingerprint {
  directory: string;
  paths: string[];
  key: string;
}

async function metadata(paths: string[]) {
  return JSON.stringify(
    await Promise.all(
      paths.map(async (path) => {
        const info = await stat(path);
        return [path, info.mtimeMs, info.ctimeMs, info.size, info.ino];
      }),
    ),
  );
}

/** Directory timestamps detect new documents and link replacements. On a cache hit the only
 * file operations are stat calls on already resolved paths. */
export async function publicationCacheKey(
  packageDir: string,
  publicationDir: string,
  previous?: PublicationFingerprint,
): Promise<PublicationFingerprint> {
  if (previous?.directory === publicationDir) {
    try {
      if ((await metadata(previous.paths)) === previous.key) return previous;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  const dir = await semanticDir(packageDir, publicationDir);
  const files = await packageFiles(dir);
  const manifest = await resolveInside(publicationDir, "manifest.json");
  const entries = manifestFiles(await readDocument(manifest));
  const dataFiles = entries
    ? Object.keys(entries)
    : (await readdir(publicationDir, { recursive: true })).filter((f) => f.endsWith(".parquet"));
  const paths = [
    ...new Set(
      [
        publicationDir,
        dir,
        manifest,
        files.catalog,
        files.policy,
        await resolveOptional(publicationDir, "package"),
        await resolveOptional(dir, "units"),
        await resolveOptional(dir, "views"),
        ...files.units,
        ...files.views,
        ...(await Promise.all(dataFiles.sort().map((f) => resolveInside(publicationDir, f)))),
      ].filter((p): p is string => !!p),
    ),
  ];
  return { directory: publicationDir, paths, key: await metadata(paths) };
}

async function listDocumentFiles(packageDir: string, subdir: string): Promise<string[]> {
  const dir = await resolveOptional(packageDir, subdir);
  if (!dir) return [];
  const names = (await readdir(dir)).filter((n) => DOCUMENT_EXTENSIONS.has(extname(n))).sort();
  return Promise.all(names.map((n) => resolveInside(packageDir, `${subdir}/${n}`)));
}

/** Full-scope viewer that certified package units are checked and regression-verified under. */
export function packageChecker(policy: GovernancePolicy): ViewerContext {
  return {
    viewer_id: "kernel_package_loader",
    org_clauses: [],
    capabilities: { pii_drilldown: true, sensitivities: policySensitivities(policy) },
  };
}

/** Compiles one package unit document; a package may only bundle certified units. */
export function compilePackageUnit(document: unknown): AnalysisUnit {
  const unit = compileHybridUnit(document);
  if (unit.status !== "certified" || unit.space !== "certified")
    throw new KernelError([
      diagnostic(
        "LIFECYCLE_INVALID",
        "",
        `语义包单元「${unit.id}」必须是 certified 空间的认证单元`,
        "将 status 与 space 设为 certified",
      ),
    ]);
  return unit;
}

/** The standalone policy met with the catalog's inline policy; without one, the inline policy. */
export function governingPolicy(
  catalog: Catalog,
  standalone: GovernancePolicy | undefined,
): GovernancePolicy {
  const inline = extractPolicy(catalog);
  return standalone ? policyMeet(inline, standalone) : inline;
}

const LATEST: ClockSpec = { kind: "latest" };

export function compilePackageView(document: unknown): ViewDefinition {
  const raw =
    isRecord(document) && "invariants" in document
      ? { ...document, invariants: compileInvariants(document.invariants) }
      : document;
  const parsed = ViewDefinitionSchema.safeParse(raw);
  if (!parsed.success)
    throw new KernelError(
      parsed.error.issues.map((i) =>
        diagnostic("PARAM_INVALID", "", `视图字段 ${i.path.join(".")} 不合法`, i.message),
      ),
    );
  if (parsed.data.space !== "official")
    throw new KernelError([
      diagnostic("LIFECYCLE_INVALID", "", "包内视图必须属于官方空间", "请设置 space: official"),
    ]);
  return parsed.data;
}

export function checkViews(
  views: ViewDefinition[],
  registry: UnitRegistry,
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: PublicationManifest,
  everyAssertion = false,
) {
  const viewer = packageChecker(policy);
  const ids = new Set<string>();
  const rejected = [];
  for (const view of views) {
    try {
      if (ids.has(view.id))
        throw new KernelError([
          diagnostic("LIFECYCLE_INVALID", "", `视图 ID 重复：${view.id}`, "请使用唯一 ID"),
        ]);
      ids.add(view.id);
      for (const ref of view.metrics) {
        if (registry.resolve(ref.unit_id, ref.version)?.status !== "certified")
          throw new KernelError([
            diagnostic(
              "REFERENCE_UNKNOWN",
              "",
              `未找到认证指标 ${ref.unit_id}`,
              "请检查指标 ID 与版本",
            ),
          ]);
      }
      const scenarios = everyAssertion
        ? [...(view.assertions ?? []), ...(view.invariants ?? [])]
        : [];
      const context = { registry, catalog, policy, manifest, viewer };
      for (const scenario of [{ clock: view.clock ?? LATEST, params: {} }, ...scenarios]) {
        const { clock } = scenario;
        const { unit, params } = composeView({ ...context, view: { ...view, clock } });
        const check = typeCheck({
          ...context,
          unit,
          clock,
          params: { ...params, ...scenario.params },
          require_aggregated: true,
        });
        if (!check.ok) throw new KernelError(check.diagnostics);
      }
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      rejected.push({ view, diagnostics: error.diagnostics });
    }
  }
  return rejected;
}

interface UnitRejection {
  unit: AnalysisUnit;
  diagnostics: KernelDiagnostic[];
}

/**
 * Type-checks and registers units callees first. Each unit is checked at its first assertion's
 * clock and params, or with `everyAssertion` at each one's; a unit whose callee is missing or
 * rejected is rejected too.
 */
export function checkUnitsInOrder(
  units: AnalysisUnit[],
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: PublicationManifest,
  everyAssertion = false,
): { registry: UnitRegistry; registered: AnalysisUnit[]; rejected: UnitRejection[] } {
  const registry = new UnitRegistry();
  const viewer = packageChecker(policy);
  const pending = [...units];
  const registered: AnalysisUnit[] = [];
  const rejected: UnitRejection[] = [];
  const check = (unit: AnalysisUnit): KernelDiagnostic[] => {
    const checks = [...(unit.assertions ?? []), ...(unit.invariants ?? [])];
    const scenarios = (everyAssertion ? checks : checks.slice(0, 1)).map((a) => ({
      clock: a.clock,
      params: a.params,
    }));
    for (const { clock, params } of scenarios.length ? scenarios : [{ clock: LATEST }]) {
      const result = typeCheck({
        unit,
        catalog,
        policy,
        registry,
        viewer,
        clock,
        manifest,
        params,
      });
      if (!result.ok) return result.diagnostics;
    }
    try {
      registered.push(registry.register(unit));
      return [];
    } catch (error) {
      if (error instanceof KernelError) return error.diagnostics;
      throw error;
    }
  };
  while (pending.length) {
    const ready = pending.filter((u) =>
      u.nodes.every((n) => n.op !== "call" || registry.resolve(n.unit_id, n.version)),
    );
    if (!ready.length) {
      for (const unit of pending)
        rejected.push({
          unit,
          diagnostics: [
            diagnostic(
              "REFERENCE_UNKNOWN",
              "",
              `认证单元「${unit.id}」引用了不存在或未通过校验的被调用单元`,
              "补齐被调用单元或修正 call.unit_id",
            ),
          ],
        });
      break;
    }
    for (const unit of ready) {
      pending.splice(pending.indexOf(unit), 1);
      const diagnostics = check(unit);
      if (diagnostics.length) rejected.push({ unit, diagnostics });
    }
  }
  return { registry, registered, rejected };
}

/** Loads a kernel semantic package against the publication `dataDir/current` points to. */
export function loadKernelPackage(
  instance: DuckDBInstance,
  packageDir: string,
  dataDir: string,
): Promise<KernelPackage> {
  return loadKernelPackageAt(instance, packageDir, dataDir, "current");
}

/**
 * Loads a kernel semantic package against one publication inside `dataDir` (`current` or an
 * immutable `versions/<vintage>` directory), resolved once to its real path.
 */
async function loadKernelPackageAt(
  instance: DuckDBInstance,
  packageDir: string,
  dataDir: string,
  publicationSubpath = "current",
): Promise<KernelPackage> {
  return loadPublication(instance, packageDir, await resolveInside(dataDir, publicationSubpath));
}

/**
 * Loads a kernel semantic package against an already resolved publication directory. Relative
 * Parquet `table_ref`s bind to that directory, never to a moving link; every source's storage
 * types are verified and stamped through `instance` before any unit is checked against them.
 */
export async function loadPublication(
  instance: DuckDBInstance,
  packageDir: string,
  publicationDir: string,
): Promise<KernelPackage> {
  const dir = await semanticDir(packageDir, publicationDir);
  const files = await packageFiles(dir);
  if (!files.catalog) throw new Error("Kernel package is missing catalog.yml or catalog.json");
  const issues: PackageIssue[] = [];
  const result = await verifyPublication(
    instance,
    await readDocument(files.catalog),
    files.catalog,
    publicationDir,
    issues,
    true,
  );
  if (!result || issues.length)
    throw new Error(issues.map((i) => `${i.scope}：${i.message}`).join("；"));
  const { catalog, manifest } = result;
  const standalone = files.policy ? parsePolicy(await readDocument(files.policy)) : undefined;
  const policy = governingPolicy(catalog, standalone);
  verifyGovernance(
    catalog,
    standalone,
    policy,
    files.policy ? basename(files.policy) : "目录内联策略",
    issues,
  );
  if (issues.length) throw new Error(issues.map((i) => `${i.scope}：${i.message}`).join("；"));
  const units: AnalysisUnit[] = [];
  for (const file of files.units) units.push(compilePackageUnit(await readDocument(file)));
  const { registry, registered, rejected } = checkUnitsInOrder(units, catalog, policy, manifest);
  if (rejected.length) throw new KernelError(rejected[0]!.diagnostics);
  const views = await Promise.all(
    files.views.map(async (file) => compilePackageView(await readDocument(file))),
  );
  const [invalid] = checkViews(views, registry, catalog, policy, manifest);
  if (invalid) throw new KernelError(invalid.diagnostics);
  return {
    catalog,
    policy,
    manifest,
    views,
    units: registered,
    orgDirectory: await KernelOrgDirectory.load(instance, catalog, policy),
    publication_dir: publicationDir,
    semantic_dir: dir,
  };
}
