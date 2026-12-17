import { join } from "node:path";
import { readConfig } from "../config.ts";
import { type Auth, openAuth } from "../core/auth.ts";
import { createKeyService } from "../core/key_service.ts";
import { createUserService } from "../core/user_service.ts";
import { KernelService } from "../kernel/service.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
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
  const config = readConfig();
  const db = await openSqlite(join(config.serverDataDir, "app.db"));
  try {
    await migrateDatabase(db);
    const kernel = await KernelService.open({
      db,
      packageDir: config.packageDir,
      dataDir: config.dataDir,
    });
    try {
      const accounts = await openAuth(config);
      try {
        const governance = kernel.governance();
        return await fn({
          auth: accounts.auth,
          db,
          governance,
          users: createUserService(db, governance, accounts.auth),
          keys: createKeyService(accounts.auth),
        });
      } finally {
        accounts.db.close();
      }
    } finally {
      kernel.close();
    }
  } finally {
    db.close();
  }
}
