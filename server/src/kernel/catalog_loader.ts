import { lstat, readdir, stat } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  type AnalysisUnit,
  bindLegacyUnit,
  type Catalog,
  checkDefinition,
  type ClockSpec,
  compareUnitVersions,
  compileHybridUnit,
  compileInvariants,
  composeView,
  diagnostic,
  extractPolicy,
  type GovernancePolicy,
  isRecord,
  type KernelDiagnostic,
  type LegacyUnits,
  parseLegacyUnits,
  KernelError,
  type Publication,
  type PublicationManifest,
  parseManifestFiles,
  parsePolicy,
  publicationUnitIssues,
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
  legacyUnits: string | undefined;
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
    legacyUnits: await findDocument(dir, "legacy_units"),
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
  const dataFiles = Object.keys(parseManifestFiles(await readDocument(manifest)));
  const paths = [
    ...new Set(
      [
        publicationDir,
        dir,
        manifest,
        files.catalog,
        files.policy,
        files.legacyUnits,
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
export function compilePackageUnit(document: unknown, legacyUnits: LegacyUnits = {}): AnalysisUnit {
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
  return bindLegacyUnit(unit, legacyUnits);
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
  manifest: Publication,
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
 * Type-checks and registers units callees first, each on its own definition and with
 * `validateRelease` at every test binding, with explicit units required on the latest definitions.
 * A unit whose callee is missing or rejected is rejected as well.
 */
export function checkUnitsInOrder(
  units: AnalysisUnit[],
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: Publication,
  {
    validateRelease = false,
    legacyUnits,
  }: { validateRelease?: boolean; legacyUnits?: LegacyUnits } = {},
) {
  const registry = new UnitRegistry();
  const viewer = packageChecker(policy);
  const pending = [...units];
  const latest = new Map(units.toSorted(compareUnitVersions).map((u) => [u.id, u]));
  const keys = new Set(units.map((unit) => `${unit.id}@${unit.version}`));
  const legacyIssues = Object.keys(legacyUnits ?? {})
    .filter((key) => !keys.has(key))
    .map((key) =>
      diagnostic(
        "REFERENCE_UNKNOWN",
        "",
        `历史单位引用了不存在的指标版本「${key}」`,
        "请核对 legacy_units 的指标 ID 和版本",
      ),
    );
  const registered: AnalysisUnit[] = [];
  const rejected: UnitRejection[] = [];
  const check = (unit: AnalysisUnit): KernelDiagnostic[] => {
    const context = { unit, catalog, policy, registry, viewer, manifest };
    const standing = checkDefinition(context);
    if (!standing.ok) return standing.diagnostics;
    if (validateRelease && latest.get(unit.id) === unit) {
      const issues = publicationUnitIssues(standing.checked);
      if (issues.length) return issues;
    }
    const tests = validateRelease ? [...(unit.assertions ?? []), ...(unit.invariants ?? [])] : [];
    for (const { clock, params } of tests) {
      const result = typeCheck({ ...context, clock, params });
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
  return { registry, registered, rejected, latest, legacyIssues };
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

const about = (what: string, diagnostics: readonly KernelDiagnostic[]): KernelDiagnostic[] =>
  diagnostics.map((d) => ({ ...d, message: `${what}：${d.message}` }));

/** Reads and compiles every document of `files` it can, and adds why not the others to `refused`. */
async function compiled<T>(
  files: readonly string[],
  compile: (document: unknown) => T,
  refused: KernelDiagnostic[],
): Promise<T[]> {
  const documents: T[] = [];
  for (const file of files) {
    try {
      documents.push(compile(await readDocument(file)));
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      refused.push(...about(basename(file), error.diagnostics));
    }
  }
  return documents;
}

/**
 * Loads a kernel semantic package against an already resolved publication directory. Relative
 * Parquet `table_ref`s bind to that directory, never to a moving link; every source's storage
 * types are verified and stamped through `instance` before any unit is checked against them. A
 * package with units or views it cannot serve is refused with the reasons of all of them at once.
 */
export interface LoadPublicationOptions {
  /**
   * Permits omitting `org_directory` only for historical vintages that lack an embedded catalog
   * snapshot, did not register the file in `manifest.files`, and have no such file on disk.
   */
  allowLegacyMissingOrgDirectory?: boolean;
}

export async function loadPublication(
  instance: DuckDBInstance,
  packageDir: string,
  publicationDir: string,
  options: LoadPublicationOptions = {},
): Promise<KernelPackage> {
  const dir = await semanticDir(packageDir, publicationDir);
  const files = await packageFiles(dir);
  if (!files.catalog) throw new Error("Kernel package is missing catalog.yml or catalog.json");
  const standalone = files.policy ? parsePolicy(await readDocument(files.policy)) : undefined;
  const issues: PackageIssue[] = [];
  const result = await verifyPublication(
    instance,
    await readDocument(files.catalog),
    files.catalog,
    publicationDir,
    issues,
    {
      strict: true,
      standalonePolicy: standalone,
      allowLegacyMissingOrgDirectory:
        Boolean(options.allowLegacyMissingOrgDirectory) && dir === packageDir,
    },
  );
  if (!result || issues.length)
    throw new Error(issues.map((i) => `${i.scope}：${i.message}`).join("；"));
  const { catalog, manifest } = result;
  const policy = governingPolicy(catalog, standalone);
  verifyGovernance(
    catalog,
    standalone,
    policy,
    files.policy ? basename(files.policy) : "目录内联策略",
    issues,
  );
  if (issues.length) throw new Error(issues.map((i) => `${i.scope}：${i.message}`).join("；"));
  const refused: KernelDiagnostic[] = [];
  const legacyUnits = files.legacyUnits
    ? parseLegacyUnits(await readDocument(files.legacyUnits))
    : undefined;
  const authored = await compiled(
    files.units,
    (document) => compilePackageUnit(document, legacyUnits),
    refused,
  );
  // Only an immutable, wholly pre-unit bundle used the old implicit percentage convention.
  // Do not consult a moving package or infer defaults for a new metric in a mixed bundle.
  const historical =
    dir !== packageDir &&
    !legacyUnits &&
    Object.values(catalog.sources).every((source) =>
      Object.values(source.columns).every((column) => !column.value_unit),
    ) &&
    !authored.some((unit) =>
      unit.nodes.some((step) => {
        const columns =
          step.op === "derive"
            ? step.columns
            : step.op === "aggregate" || step.op === "survey_summarize"
              ? step.measures
              : step.op === "window"
                ? step.functions
                : {};
        return Object.values(columns).some((column) => column.value_unit);
      }),
    );
  const units = historical ? authored.map((unit) => bindLegacyUnit(unit, {}, true)) : authored;
  const { registry, registered, rejected, legacyIssues } = checkUnitsInOrder(
    units,
    catalog,
    policy,
    manifest,
    { legacyUnits },
  );
  refused.push(...legacyIssues);
  for (const { unit, diagnostics } of rejected)
    refused.push(...about(`指标「${unit.id}」`, diagnostics));
  const views = await compiled(files.views, compilePackageView, refused);
  for (const { view, diagnostics } of checkViews(views, registry, catalog, policy, manifest))
    refused.push(...about(`视图「${view.id}」`, diagnostics));
  if (refused.length) throw new KernelError(refused);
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
