import { type ActionAudit, unaudited } from "../platform/audit.ts";
import type { GovernanceDirectory } from "../platform/governance.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Accounts } from "./auth.ts";
import { createKeyService } from "./key_service.ts";
import { createTermsService } from "./terms_service.ts";
import { createUserService, type UserTickets } from "./user_service.ts";

/** Account, API key, and glossary services validated against live governance. */
export function createPlatformServices(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  accounts?: Accounts,
  audit: ActionAudit = unaudited,
  tickets?: UserTickets,
) {
  return {
    users: createUserService(db, governance, accounts, audit, tickets),
    keys: createKeyService(accounts?.auth, audit),
    terms: createTermsService(db, governance),
  };
}
