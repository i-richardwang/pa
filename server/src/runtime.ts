import { join } from "node:path";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import {
  contextLimits,
  createOpenAiCompatibleProvider,
  KernelAgentService,
} from "./agent/index.ts";
import { readConfig, type Config } from "./config.ts";
import { createAuthentication, openAuth } from "./core/auth.ts";
import { createPlatformServices } from "./core/services.ts";
import { writeBriefBoard } from "./kernel/brief_board.ts";
import { KernelBoardService } from "./kernel/boards.ts";
import { ExportTicketStore } from "./kernel/export_tickets.ts";
import { deriveWidgetSecret } from "./kernel/mcp.ts";
import { KernelService } from "./kernel/service.ts";
import { type ExportDeps, sharedToolSurface } from "./kernel/tools.ts";
import { DEFAULT_SETTLE_TIMEOUT_MS, shutdownError, within } from "./platform/lifecycle.ts";
import { migrateDatabase } from "./storage/migrator.ts";
import { openSqlite } from "./storage/sqlite.ts";

interface CloseOptions {
  settleTimeoutMs?: number;
}

/**
 * The single-kernel runtime: one `KernelService` over the configured semantic package, its boards,
 * the optional built-in agent (only when a model endpoint is configured) and the account services
 * validated by the kernel's live governance.
 */
export async function openRuntime(config: Config = readConfig()) {
  configureProtocolLocale();
  // Startup failures and shutdown release the same handles in reverse acquisition order.
  const resources = new AsyncDisposableStack();
  const db = openSqlite(join(config.serverDataDir, "app.db"));
  resources.defer(() => db.close());
  try {
    await migrateDatabase(db);
    const accounts = config.authSecret
      ? await openAuth(config, undefined, { appDb: db })
      : undefined;
    if (accounts) resources.defer(() => accounts.db.close());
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
    resources.defer(() => live.close());

    const governance = live.catalog.governance();
    const exports: ExportDeps = { baseUrl: config.baseUrl, tickets: new ExportTicketStore() };
    const platforms = createPlatformServices(db, governance, accounts, live.audit, exports.tickets);
    const boards = new KernelBoardService({ db, kernel: live });
    const identity = createAuthentication(config, db, governance, accounts?.auth);
    const agent = config.agent
      ? new KernelAgentService({
          lifecycle: live.lifecycle,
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
        })
      : undefined;
    let closing: Promise<void> | undefined;
    async function shutdown(timeoutMs: number) {
      const drained = live.lifecycle.drain(timeoutMs);
      try {
        await within(Promise.all([drained, agent?.close()]), timeoutMs);
      } finally {
        await resources.disposeAsync();
      }
    }
    return {
      db,
      lifecycle: live.lifecycle,
      config,
      kernel: live,
      widgetSecret: deriveWidgetSecret(config.authSecret),
      boards,
      exports,
      agent,
      auth: accounts?.auth,
      identity,
      ...platforms,
      close({ settleTimeoutMs = DEFAULT_SETTLE_TIMEOUT_MS }: CloseOptions = {}) {
        closing ??= shutdown(settleTimeoutMs);
        return closing;
      },
    };
  } catch (e) {
    await resources.disposeAsync();
    throw e;
  }
}
export type Runtime = Awaited<ReturnType<typeof openRuntime>>;
let shared: Promise<Runtime> | undefined;
let closing: Promise<void> | undefined;
export function getSharedRuntime(): Promise<Runtime> {
  if (closing) return Promise.reject(shutdownError());
  if (!shared) {
    const pending = openRuntime();
    shared = pending;
    void pending.catch(() => {
      if (shared === pending) shared = undefined;
    });
  }
  return shared;
}

export function closeSharedRuntime(options?: CloseOptions): Promise<void> {
  if (!closing) {
    const timeoutMs = options?.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
    const deadline = performance.now() + timeoutMs;
    closing = shared
      ? within(
          shared.then(
            (runtime) =>
              runtime.close({ settleTimeoutMs: Math.max(0, deadline - performance.now()) }),
            () => {},
          ),
          timeoutMs,
        )
      : Promise.resolve();
  }
  return closing;
}
