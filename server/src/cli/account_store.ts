import { join } from "node:path";
import { readConfig } from "../config.ts";
import { openAuth } from "../core/auth.ts";
import { createUserService } from "../core/user_service.ts";
import { createKeyService } from "../core/key_service.ts";
import { loadSemanticPackage } from "../engine/package_loader.ts";
import { semanticGovernance } from "../engine/semantic_governance.ts";
import { openSqlite } from "../storage/sqlite.ts";
import { migrateDatabase } from "../storage/migrator.ts";

export async function withAccounts<T>(
  fn: (context: {
    auth: Awaited<ReturnType<typeof openAuth>>["auth"];
    users: ReturnType<typeof createUserService>;
    keys: ReturnType<typeof createKeyService>;
    db: Awaited<ReturnType<typeof openSqlite>>;
    catalog: Awaited<ReturnType<typeof loadSemanticPackage>>;
  }) => Promise<T>,
) {
  const config = readConfig(),
    catalog = await loadSemanticPackage(config.packageDir),
    db = await openSqlite(join(config.serverDataDir, "app.db"));
  try {
    await migrateDatabase(db);
    const accounts = await openAuth(config);
    try {
      return await fn({
        auth: accounts.auth,
        db,
        catalog,
        users: createUserService(db, semanticGovernance(catalog), accounts.auth),
        keys: createKeyService(accounts.auth),
      });
    } finally {
      accounts.db.close();
    }
  } finally {
    db.close();
  }
}
