import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { DuckDbEngine } from "../engine/snapshot_manager.ts";
import type { Auth } from "./auth.ts";
import { createBoardService } from "./board_service.ts";
import { createCatalogService } from "./catalog_service.ts";
import { createGovernance } from "./governance_service.ts";
import { createQueryService, createRunStore } from "./query_service.ts";
import { createReportService } from "./report_service.ts";
export function createServices(
  db: SqliteDatabase,
  engine: DuckDbEngine,
  baseUrl: string,
  auth?: Auth,
) {
  const governance = createGovernance(db, engine.catalog, auth);
  const runs = createRunStore(db, engine, baseUrl, governance.usage);
  const reports = createReportService(db, engine.catalog, runs),
    boards = createBoardService(db, reports, runs);
  return {
    ...governance,
    reports,
    boards,
    query: createQueryService(db, engine, baseUrl, runs, reports, boards),
    catalog: createCatalogService(engine, governance.businessTerms),
  };
}
export type Services = ReturnType<typeof createServices>;
