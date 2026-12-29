import { join } from "node:path";
import { defineCatalog, parsePolicy } from "@pa/kernel";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { type Config, readConfig } from "../config.ts";
import { createAccessPackService } from "../core/access_pack_service.ts";
import { type Auth, openAuth } from "../core/auth.ts";
import { createKeyService } from "../core/key_service.ts";
import { createUserService } from "../core/user_service.ts";
import { AuditService } from "../kernel/audit_service.ts";
import {
  governingPolicy,
  type KernelPackage,
  loadPublication,
  packageFiles,
  readDocument,
  semanticDir,
} from "../kernel/catalog_loader.ts";
import { KernelStore } from "../kernel/store.ts";
import { buildAdminCatalogSources } from "../platform/access.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import { RuntimeLifecycle } from "../platform/lifecycle.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { migrateDatabase } from "../storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../storage/sqlite.ts";

/** Runs `fn` against the configured account store, validated by the live governance policy. */
export async function withAccounts<T>(
  fn: (context: {
    auth: Auth;
    authMode: Config["authMode"];
    db: SqliteDatabase;
    governance: GovernanceDirectory;
    users: ReturnType<typeof createUserService>;
    accessPacks: ReturnType<typeof createAccessPackService>;
    keys: ReturnType<typeof createKeyService>;
  }) => Promise<T>,
) {
  configureProtocolLocale();
  const config = readConfig();
  const db = openSqlite(join(config.serverDataDir, "app.db"));
  try {
    await migrateDatabase(db);
    const publication = await resolveInside(config.dataDir, "current").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    const docs = await packageFiles(
      publication ? await semanticDir(config.packageDir, publication) : config.packageDir,
    );
    if (!docs.catalog) throw new Error("缺少语义目录");
    const raw = await readDocument(docs.catalog);
    const catalog = defineCatalog(raw);
    const policy = governingPolicy(
      catalog,
      docs.policy ? parsePolicy(await readDocument(docs.policy)) : undefined,
    );
    let verifiedPackage: Promise<KernelPackage> | undefined;
    const loadVerified = () => {
      if (!publication) throw new Error("组织授权需要已发布的数据目录");
      verifiedPackage ??= (async () => {
        const { DuckDBInstance } = await import("@duckdb/node-api");
        const instance = await DuckDBInstance.create(":memory:");
        try {
          return await loadPublication(instance, config.packageDir, publication);
        } finally {
          instance.closeSync();
        }
      })();
      return verifiedPackage;
    };
    const staticCatalogSources = buildAdminCatalogSources(catalog, policy);
    const governance: GovernanceDirectory = {
      adminCatalogSources: () => staticCatalogSources,
      hasKnownMember: () => false,
      async adminOrgDirectory() {
        return (await loadVerified()).orgDirectory.visibleDirectory({ kind: "all" });
      },
      async governanceSnapshot() {
        if (!publication) {
          return {
            catalogSources: staticCatalogSources,
            adminDepartmentLabels: () => ({}),
            adminOrgDirectory: () => {
              throw new Error("组织授权需要已发布的数据目录");
            },
          };
        }
        const loaded = await loadVerified();
        return {
          catalogSources: buildAdminCatalogSources(loaded.catalog, loaded.policy),
          adminOrgDirectory: () => loaded.orgDirectory.visibleDirectory({ kind: "all" }),
          adminDepartmentLabels: (ids) =>
            loaded.orgDirectory.resolveDepartmentLabels({ kind: "all" }, ids),
        };
      },
    };
    const accounts = await openAuth(config);
    try {
      const audit = new AuditService(
        new KernelStore(db),
        () => new Date(),
        new RuntimeLifecycle(),
        accounts.db,
      );
      return await fn({
        auth: accounts.auth,
        authMode: accounts.login.mode,
        db,
        governance,
        users: createUserService(db, governance, accounts, audit),
        accessPacks: createAccessPackService(db, governance),
        keys: createKeyService(accounts),
      });
    } finally {
      accounts.db.close();
    }
  } finally {
    db.close();
  }
}
