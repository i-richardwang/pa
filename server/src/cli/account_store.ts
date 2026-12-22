import { join } from "node:path";
import { defineCatalog, parsePolicy } from "@pa/kernel";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { readConfig } from "../config.ts";
import { type Auth, localAdmin, openAuth } from "../core/auth.ts";
import { createKeyService } from "../core/key_service.ts";
import { createUserService } from "../core/user_service.ts";
import {
  governingPolicy,
  packageFiles,
  readDocument,
  semanticDir,
} from "../kernel/catalog_loader.ts";
import { bindTables } from "../kernel/publication_verification.ts";
import { grantableSensitivities } from "../kernel/viewer_adapter.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import { KernelOrgDirectory } from "../platform/org_directory.ts";
import { resolveInside } from "../platform/resolve_inside.ts";
import { migrateDatabase } from "../storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../storage/sqlite.ts";

/** Runs `fn` against the configured account store, validated by the live governance policy. */
export async function withAccounts<T>(
  fn: (context: {
    auth: Auth;
    db: SqliteDatabase;
    governance: GovernanceDirectory;
    users: ReturnType<typeof createUserService>;
    keys: ReturnType<typeof createKeyService>;
  }) => Promise<T>,
) {
  configureProtocolLocale();
  const config = readConfig();
  const db = await openSqlite(join(config.serverDataDir, "app.db"));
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
    const policy = governingPolicy(
      defineCatalog(raw),
      docs.policy ? parsePolicy(await readDocument(docs.policy)) : undefined,
    );
    const governance: GovernanceDirectory = {
      sensitiveDomains: () => grantableSensitivities(policy),
      hasPublicMember: () => false,
      async orgDirectory() {
        if (!publication) throw new Error("组织授权需要已发布的数据目录");
        const { DuckDBInstance } = await import("@duckdb/node-api");
        const instance = await DuckDBInstance.create(":memory:");
        try {
          return (
            await KernelOrgDirectory.load(
              instance,
              defineCatalog(await bindTables(raw, publication)),
              policy,
            )
          ).visibleDirectory(localAdmin);
        } finally {
          instance.closeSync();
        }
      },
    };
    const accounts = await openAuth(config);
    try {
      return await fn({
        auth: accounts.auth,
        db,
        governance,
        users: createUserService(db, governance, accounts),
        keys: createKeyService(accounts.auth),
      });
    } finally {
      accounts.db.close();
    }
  } finally {
    db.close();
  }
}
