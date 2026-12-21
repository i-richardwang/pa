import type { GovernanceDirectory } from "../platform/governance.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Accounts } from "./auth.ts";
import { createKeyService } from "./key_service.ts";
import { createTermsService } from "./terms_service.ts";
import { createUserService } from "./user_service.ts";

/** Account, API key, and glossary services validated against live governance. */
export function createPlatformServices(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  accounts?: Accounts,
) {
  return {
    users: createUserService(db, governance, accounts),
    keys: createKeyService(accounts?.auth),
    terms: createTermsService(db, governance),
  };
}
export type PlatformServices = ReturnType<typeof createPlatformServices>;
