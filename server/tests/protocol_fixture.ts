import type { Config } from "../src/config.ts";
import { createCapabilities } from "../src/capabilities/registry.ts";
import { createAuthentication, type Accounts } from "../src/core/auth.ts";
import { createServices } from "../src/core/services.ts";
import { semanticGovernance } from "../src/engine/semantic_governance.ts";
import type { DuckDbEngine } from "../src/engine/snapshot_manager.ts";
import { createProtocolHandlers } from "../src/interfaces/protocol_handlers.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";

export function protocolFixture(
  config: Config,
  db: SqliteDatabase,
  engine: DuckDbEngine,
  accounts?: Accounts,
) {
  const services = createServices(db, engine, config.baseUrl, accounts);
  const auth = accounts?.auth;
  const identity = createAuthentication(config, db, semanticGovernance(engine.catalog), auth);
  const capabilities = createCapabilities(services, config.baseUrl);
  const handlers = createProtocolHandlers(async () => ({
    config,
    db,
    engine,
    auth,
    services,
    identity,
    capabilities,
  }));
  return { services, identity, handlers };
}
