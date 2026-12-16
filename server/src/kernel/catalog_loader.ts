import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { DuckDBInstance } from "@duckdb/node-api";
import {
  compileHybridUnit,
  defineCatalog,
  diagnostic,
  extractPolicy,
  KernelError,
  parseManifest,
  parsePolicy,
  policyMeet,
  stampPhysicalTypes,
  typeCheck,
  UnitRegistry,
  type AnalysisUnit,
  type Catalog,
  type GovernancePolicy,
  type PublicationManifest,
  type ViewerContext,
} from "@pa/kernel";
import { parse } from "yaml";
import { resolveInside } from "../engine/resolve_inside.ts";
import { policySensitivities } from "./viewer_adapter.ts";

export interface KernelPackage {
  /** Physical schema, every column stamped with the storage type verified against the data. */
  catalog: Catalog;
  /** Governance the publication is read under: the catalog's inline policy met with `policy.*`. */
  policy: GovernancePolicy;
  manifest: PublicationManifest;
  /** Bundled certified units, registered in dependency order. */
  units: AnalysisUnit[];
  /** Real path of the immutable publication directory `current` resolved to at load time. */
  publication_dir: string;
  /** Directory the catalog and units were read from: the publication's snapshot or the package. */
  semantic_dir: string;
}

const DOCUMENT_EXTENSIONS = new Set([".yml", ".yaml", ".json"]);

async function readDocument(path: string): Promise<unknown> {
  const text = await readFile(path, "utf8");
  return extname(path) === ".json" ? JSON.parse(text) : parse(text);
}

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

const findCatalog = (dir: string) => findDocument(dir, "catalog");
const findPolicy = (dir: string) => findDocument(dir, "policy");

/**
 * Semantic layer bound to a publication: a catalog snapshotted into the publication (directly or
 * under `package/`) replays exactly as published; otherwise the live package is used.
 */
async function semanticDir(packageDir: string, publicationDir: string): Promise<string> {
  const nested = await resolveOptional(publicationDir, "package");
  for (const dir of [publicationDir, ...(nested ? [nested] : [])])
    if (await findCatalog(dir)) return dir;
  return packageDir;
}

/**
 * Content-addressed cache key covering the publication directory, catalog, standalone policy and
 * certified unit files.
 */
export async function publicationCacheKey(
  packageDir: string,
  publicationDir: string,
): Promise<string> {
  const dir = await semanticDir(packageDir, publicationDir);
  const hash = createHash("sha256").update(publicationDir).update("\0").update(dir);
  const catalogPath = await findCatalog(dir);
  if (catalogPath) hash.update("\0C:").update(await readFile(catalogPath));
  const policyPath = await findPolicy(dir);
  if (policyPath) hash.update("\0P:").update(await readFile(policyPath));
  for (const file of await listUnitFiles(dir))
    hash
      .update("\0U:")
      .update(file)
      .update("\0")
      .update(await readFile(file));
  return hash.digest("hex");
}

async function listUnitFiles(packageDir: string): Promise<string[]> {
  const dir = await resolveOptional(packageDir, "units");
  if (!dir) return [];
  const names = (await readdir(dir)).filter((n) => DOCUMENT_EXTENSIONS.has(extname(n))).sort();
  return Promise.all(names.map((n) => resolveInside(packageDir, `units/${n}`)));
}

async function bindTables(raw: unknown, publicationDir: string): Promise<unknown> {
  if (typeof raw !== "object" || raw === null || !("sources" in raw)) return raw;
  const sources = (raw as { sources: unknown }).sources;
  if (typeof sources !== "object" || sources === null) return raw;
  const bound: Record<string, unknown> = {};
  for (const [key, source] of Object.entries(sources)) {
    const ref = (source as { table_ref?: unknown } | null)?.table_ref;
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

function registerUnits(
  units: AnalysisUnit[],
  catalog: Catalog,
  policy: GovernancePolicy,
  manifest: PublicationManifest,
): AnalysisUnit[] {
  const registry = new UnitRegistry();
  const checker: ViewerContext = {
    viewer_id: "kernel_package_loader",
    authorized_orgs: ["*"],
    capabilities: { pii_drilldown: true, sensitivities: policySensitivities(policy) },
  };
  const pending = [...units];
  const ordered: AnalysisUnit[] = [];
  // Callees must be registered before callers; a pass without progress means a missing callee.
  while (pending.length) {
    const ready = pending.filter((u) =>
      u.nodes.every((n) => n.op !== "call" || registry.resolve(n.unit_id, n.version)),
    );
    if (!ready.length)
      throw new KernelError([
        diagnostic(
          "REFERENCE_UNKNOWN",
          "",
          `认证单元「${pending.map((u) => u.id).join("、")}」引用了不存在的被调用单元`,
          "补齐被调用单元或修正 call.unit_id",
        ),
      ]);
    for (const unit of ready) {
      const sample = unit.assertions?.[0];
      const check = typeCheck({
        unit,
        catalog,
        policy,
        registry,
        viewer: checker,
        clock: sample?.clock ?? { kind: "latest" },
        manifest,
        params: sample?.params,
      });
      if (!check.ok) throw new KernelError(check.diagnostics);
      ordered.push(registry.register(unit));
      pending.splice(pending.indexOf(unit), 1);
    }
  }
  return ordered;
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
export async function loadKernelPackageAt(
  instance: DuckDBInstance,
  packageDir: string,
  dataDir: string,
  publicationSubpath = "current",
): Promise<KernelPackage> {
  return loadPublication(instance, packageDir, await resolveInside(dataDir, publicationSubpath));
}

const V2_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Adapts a v2 publication manifest (`schema_version: 2`, `files.<ref>.available_through`) into the
 * v3 `PublicationManifest` shape via each source's `logical_table_ref`; native v3 manifests and
 * malformed inputs pass straight to `parseManifest` so missing or invalid fields fail closed.
 */
function normalizeManifest(raw: unknown, catalog: Catalog): PublicationManifest {
  if (
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).schema_version === 2 &&
    !("watermarks" in raw) &&
    typeof (raw as Record<string, unknown>).files === "object" &&
    (raw as Record<string, unknown>).files !== null &&
    !Array.isArray((raw as Record<string, unknown>).files)
  ) {
    const v2 = raw as Record<string, unknown>;
    const files = v2.files as Record<string, unknown>;
    const watermarks: Record<string, unknown> = {};
    for (const [sourceId, source] of Object.entries(catalog.sources)) {
      const ref = source.logical_table_ref;
      if (!ref || !Object.hasOwn(files, ref)) continue;
      const entry = files[ref];
      watermarks[sourceId] =
        typeof entry === "object" && entry !== null && !Array.isArray(entry)
          ? (entry as Record<string, unknown>).available_through
          : undefined;
    }
    const published_at =
      v2.published_at !== undefined
        ? v2.published_at
        : typeof v2.as_of_month === "string" && V2_MONTH_RE.test(v2.as_of_month)
          ? `${v2.as_of_month}-01T00:00:00Z`
          : undefined;
    return parseManifest({ vintage: v2.version, published_at, watermarks });
  }
  return parseManifest(raw);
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
  const catalogPath = await findCatalog(dir);
  if (!catalogPath) throw new Error("Kernel package is missing catalog.yml or catalog.json");
  const declared = defineCatalog(await bindTables(await readDocument(catalogPath), publicationDir));
  const catalog = await stampPhysicalTypes(instance, declared);
  const manifest = normalizeManifest(
    await readDocument(await resolveInside(publicationDir, "manifest.json")),
    catalog,
  );
  const policyPath = await findPolicy(dir);
  const inline = extractPolicy(catalog);
  const policy = policyPath
    ? policyMeet(inline, parsePolicy(await readDocument(policyPath)))
    : inline;
  const units: AnalysisUnit[] = [];
  for (const file of await listUnitFiles(dir)) {
    const unit = compileHybridUnit(await readDocument(file));
    if (unit.status !== "certified" || unit.space !== "certified")
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          `语义包单元「${unit.id}」必须是 certified 空间的认证单元`,
          "将 status 与 space 设为 certified",
        ),
      ]);
    units.push(unit);
  }
  return {
    catalog,
    policy,
    manifest,
    units: registerUnits(units, catalog, policy, manifest),
    publication_dir: publicationDir,
    semantic_dir: dir,
  };
}
