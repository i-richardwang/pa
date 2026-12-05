import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { DuckDbEngine } from "../engine/snapshot_manager.ts";
import type { Auth } from "./auth.ts";
import { createBoardService } from "./board_service.ts";
import { createCatalogService } from "./catalog_service.ts";
import { createFeedbackService } from "./feedback_service.ts";
import { createTermsService } from "./terms_service.ts";
import { createUserService } from "./user_service.ts";
import { createUsageService } from "./usage_service.ts";
import { createKeyService } from "./key_service.ts";
import { createQueryService, createRunStore } from "./query_service.ts";
import { createReportService } from "./report_service.ts";
export function createServices(
  db: SqliteDatabase,
  engine: DuckDbEngine,
  baseUrl: string,
  auth?: Auth,
) {
  const feedback = createFeedbackService(db),
    businessTerms = createTermsService(db, engine.catalog, feedback),
    usage = createUsageService(db);
  const runs = createRunStore(db, engine, baseUrl, usage);
  const reports = createReportService(db, engine.catalog, runs),
    boards = createBoardService(db, reports, runs);
  return {
    feedback,
    businessTerms,
    usage,
    users: createUserService(db, engine.catalog, auth),
    keys: createKeyService(auth),
    reports,
    boards,
    query: createQueryService(db, engine, baseUrl, runs, reports, boards),
    catalog: createCatalogService(engine, businessTerms),
  };
}
export type Services = ReturnType<typeof createServices>;
export { inspectInput, queryHistoryFilter } from "./query_service.ts";
