import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  compileHybridUnit,
  defineCatalog,
  diagnostic,
  KernelError,
  parseManifest,
  typeCheck,
  UnitRegistry,
  type AnalysisUnit,
  type Catalog,
  type PublicationManifest,
  type ViewerContext,
} from "@pa/kernel";
import { parse } from "yaml";
import { resolveInside } from "../engine/resolve_inside.ts";
import { catalogSensitivities } from "./viewer_adapter.ts";

export interface KernelPackage {
  catalog: Catalog;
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

async function findCatalog(dir: string): Promise<string | undefined> {
  for (const name of ["catalog.yml", "catalog.yaml", "catalog.json"]) {
    const path = await resolveInside(dir, name).catch(() => undefined);
    if (path) return path;
  }
  return undefined;
}

/**
 * Semantic layer bound to a publication: a catalog snapshotted into the publication (directly or
 * under `package/`) replays exactly as published; otherwise the live package is used.
 */
async function semanticDir(packageDir: string, publicationDir: string): Promise<string> {
  const nested = await resolveInside(publicationDir, "package").catch(() => undefined);
  for (const dir of [publicationDir, ...(nested ? [nested] : [])])
    if (await findCatalog(dir)) return dir;
  return packageDir;
}

/** Content-addressed cache key covering the publication directory, catalog and certified unit files. */
export async function publicationCacheKey(
  packageDir: string,
  publicationDir: string,
): Promise<string> {
  const dir = await semanticDir(packageDir, publicationDir);
  const hash = createHash("sha256").update(publicationDir).update("\0").update(dir);
  const catalogPath = await findCatalog(dir);
  if (catalogPath) hash.update("\0C:").update(await readFile(catalogPath));
  for (const file of await listUnitFiles(dir))
    hash
      .update("\0U:")
      .update(file)
      .update("\0")
      .update(await readFile(file));
  return hash.digest("hex");
}

async function listUnitFiles(packageDir: string): Promise<string[]> {
  const dir = await resolveInside(packageDir, "units").catch(() => undefined);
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
  manifest: PublicationManifest,
): AnalysisUnit[] {
  const registry = new UnitRegistry();
  const checker: ViewerContext = {
    viewer_id: "kernel_package_loader",
    authorized_orgs: ["*"],
    capabilities: { pii_drilldown: true, sensitivities: catalogSensitivities(catalog) },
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
export function loadKernelPackage(packageDir: string, dataDir: string): Promise<KernelPackage> {
  return loadKernelPackageAt(packageDir, dataDir, "current");
}

/**
 * Loads a kernel semantic package against one publication inside `dataDir` (`current` or an
 * immutable `versions/<vintage>` directory), resolved once to its real path.
 */
export async function loadKernelPackageAt(
  packageDir: string,
  dataDir: string,
  publicationSubpath = "current",
): Promise<KernelPackage> {
  return loadPublication(packageDir, await resolveInside(dataDir, publicationSubpath));
}

/**
 * Loads a kernel semantic package against an already resolved publication directory. Relative
 * Parquet `table_ref`s bind to that directory, never to a moving link.
 */
export async function loadPublication(
  packageDir: string,
  publicationDir: string,
): Promise<KernelPackage> {
  const manifest = parseManifest(
    await readDocument(await resolveInside(publicationDir, "manifest.json")),
  );
  const dir = await semanticDir(packageDir, publicationDir);
  const catalogPath = await findCatalog(dir);
  if (!catalogPath) throw new Error("Kernel package is missing catalog.yml or catalog.json");
  const catalog = defineCatalog(await bindTables(await readDocument(catalogPath), publicationDir));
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
    manifest,
    units: registerUnits(units, catalog, manifest),
    publication_dir: publicationDir,
    semantic_dir: dir,
  };
}
