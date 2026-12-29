import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readdir } from "node:fs/promises";
import type { DuckDBInstance } from "@duckdb/node-api";
import type { GovernancePolicy } from "@pa/kernel";
import type { KernelOrgDirectoryView } from "@pa/kernel/protocol";
import { currentAuthorization } from "../core/auth.ts";
import {
  buildAdminCatalogSources,
  compileEffectiveAccess,
  type EffectiveAccess,
} from "../platform/access.ts";
import type { DirectoryReadableAccess } from "../platform/org_directory.ts";
import type { RuntimeLifecycle } from "../platform/lifecycle.ts";
import type { Principal } from "../platform/principal.ts";
import { resolveInside, resolveInsideSync } from "../platform/resolve_inside.ts";
import type { AdminCatalogSource, LiveGovernanceInfo } from "../protocol/workspace.ts";
import { findPacksByIds } from "../storage/access_packs.ts";
import {
  type KernelPackage,
  loadPublication,
  type PublicationFingerprint,
  publicationCacheKey,
} from "./catalog_loader.ts";
import { kernelErrors } from "./errors.ts";
import type { KernelServiceOptions } from "./inputs.ts";

type CachedPublication = { fingerprint: PublicationFingerprint; pkg: Promise<KernelPackage> };
const VINTAGE_CACHE_SIZE = 8;
const VINTAGE_RE = /^[A-Za-z0-9._-]+$/;
function directoryAccessFor(access: EffectiveAccess): DirectoryReadableAccess {
  const columnsBySource = new Map(
    access.projectCatalog().sources.map((s) => [s.id, new Set(s.columns.map((c) => c.name))]),
  );
  return {
    canReadSource: (sourceId) => columnsBySource.has(sourceId),
    canReadColumn: (sourceId, column) => columnsBySource.get(sourceId)?.has(column) ?? false,
  };
}

export class PublicationManager {
  private readonly options: KernelServiceOptions;
  private readonly instance: DuckDBInstance;
  private readonly lifecycle: RuntimeLifecycle;
  constructor(
    options: KernelServiceOptions,
    instance: DuckDBInstance,
    lifecycle: RuntimeLifecycle,
  ) {
    this.lifecycle = lifecycle;
    this.options = options;
    this.instance = instance;
  }
  private loaded?: CachedPublication;
  /** Last `current` package that finished loading; serves synchronous governance reads. */
  private current?: KernelPackage;
  private readonly vintages = new Map<string, CachedPublication>();
  private readonly resolving = new Map<string | null, Promise<KernelPackage>>();
  private readonly identities = new WeakMap<KernelPackage, string>();

  private async load(
    dir: string,
    fingerprint: PublicationFingerprint,
    options?: { allowLegacyMissingOrgDirectory?: boolean },
  ): Promise<KernelPackage> {
    const pkg = await loadPublication(this.instance, this.options.packageDir, dir, options);
    this.identities.set(pkg, createHash("sha256").update(fingerprint.key).digest("hex"));
    return pkg;
  }

  /** Identity of a loaded publication; it changes whenever a file the package was read from does. */
  identityOf(pkg: KernelPackage): string {
    const identity = this.identities.get(pkg);
    if (!identity) throw new Error("Kernel publication was not loaded by this manager");
    return identity;
  }
  /** Resolves `current` and loads its publication; rejects when analyses cannot be served. */
  async ready(): Promise<void> {
    await this.snapshot();
  }

  /**
   * Package bound to the publication `current` resolves to now; reloads after an atomic switch.
   * The link is resolved once and the package loads from that exact directory. Concurrent callers
   * share one resolution, so a switch loads the new publication once.
   */
  snapshot(): Promise<KernelPackage> {
    return this.resolve(null);
  }

  private async resolveCurrent(): Promise<KernelPackage> {
    const dir = await resolveInside(this.options.dataDir, "current");
    const fingerprint = await publicationCacheKey(
      this.options.packageDir,
      dir,
      this.loaded?.fingerprint,
    );
    if (this.loaded?.fingerprint.key !== fingerprint.key) {
      this.vintages.clear();
      const pkg = this.load(dir, fingerprint);
      this.loaded = { fingerprint, pkg };
      pkg.catch(() => {
        if (this.loaded?.pkg === pkg) this.loaded = undefined;
      });
    }
    const pending = this.loaded.pkg;
    const pkg = await pending;
    if (this.loaded?.pkg === pending) this.current = pkg;
    return pkg;
  }

  /**
   * Package bound to the immutable `versions/<vintage>` publication, for pinned replays. The
   * directory is re-resolved on every call so a pruned vintage fails even when it is cached;
   * concurrent callers of one vintage share one resolution.
   */
  snapshotForVintage(vintage: string): Promise<KernelPackage> {
    return this.resolve(vintage);
  }

  private resolve(vintage: string | null): Promise<KernelPackage> {
    if (this.lifecycle.signal.aborted) return Promise.reject(this.lifecycle.signal.reason);
    const pending = this.resolving.get(vintage);
    if (pending) return pending;
    const resolving = this.lifecycle.run(async () => {
      try {
        return await (vintage === null ? this.resolveCurrent() : this.resolveVintage(vintage));
      } finally {
        this.resolving.delete(vintage);
      }
    });
    this.resolving.set(vintage, resolving);
    return resolving;
  }

  private async resolveVintage(vintage: string): Promise<KernelPackage> {
    const current = await this.snapshot();
    if (vintage === current.manifest.vintage) return current;
    if (!VINTAGE_RE.test(vintage) || /^\.+$/.test(vintage))
      throw kernelErrors.validation(`数据版本「${vintage}」不合法`);
    const subpath = `versions/${vintage}`;
    let dir: string;
    try {
      dir = await resolveInside(this.options.dataDir, subpath);
    } catch (error) {
      this.vintages.delete(vintage);
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw kernelErrors.unreplayable("固定的那份历史数据已清理，升级到最新数据后才能查看");
      throw error;
    }
    const fingerprint = await publicationCacheKey(
      this.options.packageDir,
      dir,
      this.vintages.get(vintage)?.fingerprint,
    );
    let entry = this.vintages.get(vintage);
    if (entry?.fingerprint.key !== fingerprint.key) {
      const pkg = this.load(dir, fingerprint, { allowLegacyMissingOrgDirectory: true }).then(
        (loaded) => {
          if (loaded.manifest.vintage !== vintage)
            throw kernelErrors.conflict(
              `数据版本目录 ${vintage} 的发布清单声明为 ${loaded.manifest.vintage}，拒绝重放`,
            );
          return loaded;
        },
      );
      entry = { fingerprint, pkg };
      pkg.catch(() => {
        if (this.vintages.get(vintage)?.pkg === pkg) this.vintages.delete(vintage);
      });
      this.vintages.set(vintage, entry);
    }
    const pkg = await entry.pkg;
    // Only a verified package refreshes recency and may evict older ones.
    if (this.vintages.get(vintage) === entry) {
      this.vintages.delete(vintage);
      this.vintages.set(vintage, entry);
    }
    while (this.vintages.size > VINTAGE_CACHE_SIZE)
      this.vintages.delete(this.vintages.keys().next().value!);
    return pkg;
  }

  grantGuard(principal: Principal, pkg: KernelPackage, access: EffectiveAccess) {
    const { db, authDb } = this.options;
    const read = () => currentAuthorization(db, authDb, principal);
    return {
      planned: { source: read()?.source, grant: access.grantSnapshot() },
      now: () => {
        const live = read();
        return (
          live && {
            source: live.source,
            grant: this.accessFor(live.principal, pkg).grantSnapshot(),
          }
        );
      },
    };
  }

  /** Compiles `EffectiveAccess` for `principal` on `pkg` under `policy` from live access packs. */
  accessFor(
    principal: Principal,
    pkg: KernelPackage,
    policy: GovernancePolicy = pkg.policy,
  ): EffectiveAccess {
    const packs = principal.openMode ? [] : findPacksByIds(this.options.db, principal.packIds);
    return compileEffectiveAccess(principal, packs, pkg.catalog, policy);
  }

  async viewerContext(principal: Principal) {
    const pkg = await this.snapshot();
    const access = this.accessFor(principal, pkg);
    return {
      pkg,
      policy: pkg.policy,
      access,
      analysisFor: (view: Parameters<EffectiveAccess["analysisViewer"]>[0]) =>
        access.analysisViewer(view),
      projectCatalog: () => access.projectCatalog(),
    };
  }

  /** Organizations and departments inside the caller's org grant, from sources it may read. */
  async getOrgDirectory(principal: Principal): Promise<KernelOrgDirectoryView> {
    return this.directoryFor(principal, await this.snapshot());
  }

  directoryFor(principal: Principal, pkg: KernelPackage): KernelOrgDirectoryView {
    const access = this.accessFor(principal, pkg);
    return pkg.orgDirectory.visibleDirectory(principal.orgScope, directoryAccessFor(access));
  }

  departmentLabelsFor(
    principal: Principal,
    pkg: KernelPackage,
    ids: Iterable<string>,
  ): Record<string, string> {
    const access = this.accessFor(principal, pkg);
    return pkg.orgDirectory.resolveDepartmentLabels(
      principal.orgScope,
      ids,
      directoryAccessFor(access),
    );
  }

  /** Full organization directory of the live publication for admin user-grant assignment. */
  async adminOrgDirectory(): Promise<KernelOrgDirectoryView> {
    return this.adminOrgDirectoryFor(await this.snapshot());
  }

  adminOrgDirectoryFor(pkg: KernelPackage): KernelOrgDirectoryView {
    return pkg.orgDirectory.visibleDirectory({ kind: "all" });
  }

  /** Full live catalog source/column metadata (no row data) for admin access-pack editing. */
  adminCatalogSources(pkg: KernelPackage = this.livePackage()): AdminCatalogSource[] {
    return buildAdminCatalogSources(pkg.catalog, pkg.policy);
  }

  /** The `current` publication, its retained history and the governance the caller reads under. */
  async getLiveGovernanceInfo(
    principal: Principal,
    resolvedPkg?: KernelPackage,
  ): Promise<LiveGovernanceInfo> {
    const pkg = resolvedPkg ?? (await this.snapshot());
    const access = this.accessFor(principal, pkg);
    const readable = access.readableSourceIds();
    return {
      publication_version: pkg.manifest.vintage,
      published_at: pkg.manifest.published_at,
      watermarks: Object.fromEntries(
        Object.entries(pkg.manifest.watermarks).filter(([id]) => readable.has(id)),
      ),
      history_vintages: await this.historyVintages(),
      ...(principal.role === "admin" && {
        catalog_sources: this.adminCatalogSources(pkg),
      }),
    };
  }

  private async historyVintages(): Promise<string[]> {
    let dir: string;
    try {
      dir = await resolveInside(this.options.dataDir, "versions");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && VINTAGE_RE.test(e.name) && !/^\.+$/.test(e.name))
      .map((e) => e.name)
      .sort()
      .reverse();
  }
  /** The immutable publication directory `current` points to on disk right now, synchronously. */
  liveTarget(): string | null {
    try {
      return resolveInsideSync(this.options.dataDir, "current");
    } catch {
      return null;
    }
  }

  /**
   * The immutable publication directory `vintage` resolves to on disk right now, synchronously,
   * matching `resolveVintage` precedence (`current` first, then `versions/<vintage>`) and verifying
   * that its manifest still declares `vintage`.
   */
  vintageTarget(vintage: string): string | null {
    if (!VINTAGE_RE.test(vintage) || /^\.+$/.test(vintage)) return null;
    const verify = (dir: string): string | null => {
      try {
        const manifestPath = resolveInsideSync(dir, "manifest.json");
        const parsed = JSON.parse(readFileSync(manifestPath, "utf8")) as { vintage?: unknown };
        return parsed.vintage === vintage ? dir : null;
      } catch {
        return null;
      }
    };
    const liveDir = this.liveTarget();
    const liveMatch = liveDir && verify(liveDir);
    if (liveMatch) return liveMatch;
    try {
      return verify(resolveInsideSync(this.options.dataDir, `versions/${vintage}`));
    } catch {
      return null;
    }
  }

  livePackage(): KernelPackage {
    if (!this.current) throw new Error("Kernel publication is not loaded");
    return this.current;
  }
}
