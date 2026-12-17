import type { GovernanceDirectory } from "../platform/governance.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { Accounts } from "./auth.ts";
import { createFeedbackService } from "./feedback_service.ts";
import { createKeyService } from "./key_service.ts";
import { createTermsService } from "./terms_service.ts";
import { createUserService } from "./user_service.ts";

/** Account, API key, glossary and feedback services validated against live governance. */
export function createPlatformServices(
  db: SqliteDatabase,
  governance: GovernanceDirectory,
  accounts?: Accounts,
) {
  const feedback = createFeedbackService(db, accounts?.db);
  return {
    users: createUserService(db, governance, accounts?.auth),
    keys: createKeyService(accounts?.auth),
    terms: createTermsService(db, governance, feedback),
    feedback,
  };
}
export type PlatformServices = ReturnType<typeof createPlatformServices>;
