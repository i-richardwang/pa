import { KernelBoardService } from "../src/kernel/boards.ts";
import type { KernelAgentService } from "../src/agent/index.ts";
import type { Config } from "../src/config.ts";
import { type Accounts, createAuthentication } from "../src/core/auth.ts";
import { createPlatformServices } from "../src/core/services.ts";
import { createProtocolHandlers } from "../src/interfaces/protocol_handlers.ts";
import { deriveWidgetSecret } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";

/**
 * The HTTP protocol surface and platform services wired exactly as `openRuntime` wires them, over
 * a test kernel; `agent` stands in for a configured model endpoint.
 */
export function protocolFixture(
  config: Config,
  db: SqliteDatabase,
  kernel: KernelService,
  accounts?: Accounts,
  agent?: KernelAgentService,
) {
  const governance = kernel.catalog.governance();
  const identity = createAuthentication(config, db, governance, accounts?.auth);
  const services = createPlatformServices(db, governance, accounts, kernel.audit);
  const widgetSecret = deriveWidgetSecret(config.authSecret);
  const handlers = createProtocolHandlers(async () => ({
    config,
    db,
    kernel,
    boards: new KernelBoardService({ db, kernel }),
    terms: services.terms,
    widgetSecret,
    agent,
    identity,
    auth: accounts?.auth,
  }));
  return { identity, services, handlers };
}
