import { join } from "node:path";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import {
  contextLimits,
  createOpenAiCompatibleProvider,
  KernelAgentService,
} from "./agent/index.ts";
import { readConfig, type Config } from "./config.ts";
import { type Accounts, createAuthentication, openAuth } from "./core/auth.ts";
import { createPlatformServices } from "./core/services.ts";
import { writeBriefBoard } from "./kernel/brief_board.ts";
import { KernelBoardService } from "./kernel/boards.ts";
import { ExportTicketStore } from "./kernel/export_tickets.ts";
import { deriveWidgetSecret } from "./kernel/mcp.ts";
import { KernelService } from "./kernel/service.ts";
import { type ExportDeps, sharedToolSurface } from "./kernel/tools.ts";
import { migrateDatabase } from "./storage/migrator.ts";
import { openSqlite } from "./storage/sqlite.ts";

/**
 * The single-kernel runtime: one `KernelService` over the configured semantic package, its boards,
 * the optional built-in agent (only when a model endpoint is configured) and the account services
 * validated by the kernel's live governance.
 */
export async function openRuntime(config: Config = readConfig()) {
  configureProtocolLocale();
  const db = await openSqlite(join(config.serverDataDir, "app.db"));
  let kernel: KernelService | undefined,
    accounts: Accounts | undefined,
    agent: KernelAgentService | undefined;
  async function close() {
    try {
      await agent?.close();
      kernel?.close();
    } finally {
      accounts?.db.close();
      db.close();
    }
  }
  try {
    await migrateDatabase(db);
    accounts = config.authSecret ? await openAuth(config, undefined, { appDb: db }) : undefined;
    const live = await KernelService.open({
      authDb: accounts?.db,
      db,
      packageDir: config.packageDir,
      dataDir: config.dataDir,
      memoryLimit: config.memoryLimit,
      threads: config.threads,
      queryTimeoutMs: config.queryTimeoutMs,
      maxConcurrentQueries: config.maxConcurrentQueries,
    });
    kernel = live;

    const governance = live.catalog.governance();
    const exports: ExportDeps = { baseUrl: config.baseUrl, tickets: new ExportTicketStore() };
    const platforms = createPlatformServices(db, governance, accounts, live.audit, exports.tickets);
    const boards = new KernelBoardService({ db, kernel: live });
    const identity = createAuthentication(config, db, governance, accounts?.auth);
    if (config.agent)
      agent = new KernelAgentService({
        surface: sharedToolSurface({ kernel: live, boards, terms: platforms.terms, exports }),
        provider: createOpenAiCompatibleProvider(config.agent),
        db,
        agentContext: (p) => live.cards.agentContext(p),
        writeBoard: (p, board, envelope) => writeBriefBoard(live, boards, p, board, envelope),
        audit: live.audit,
        resolvePrincipal: identity.resolvePrincipal,
        maxSteps: config.agent.maxSteps,
        limits: contextLimits(config.agent.contextWindow),
        concurrency: config.agent.concurrency,
      });
    return {
      db,
      config,
      kernel: live,
      widgetSecret: deriveWidgetSecret(config.authSecret),
      boards,
      exports,
      agent,
      auth: accounts?.auth,
      identity,
      ...platforms,
      close,
    };
  } catch (e) {
    await close();
    throw e;
  }
}
export type Runtime = Awaited<ReturnType<typeof openRuntime>>;
let shared: Promise<Runtime> | undefined;
export function getSharedRuntime(): Promise<Runtime> {
  if (!shared) {
    const pending = openRuntime();
    shared = pending;
    void pending.catch(() => {
      if (shared === pending) shared = undefined;
    });
  }
  return shared;
}

export async function closeSharedRuntime() {
  const prior = shared;
  shared = undefined;
  if (prior) await (await prior).close();
}
