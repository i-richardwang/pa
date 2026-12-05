import { join } from "node:path";
import { serve } from "@hono/node-server";
import { readConfig, type Config } from "./config.ts";
import { openAuth } from "./core/auth.ts";
import { openSqlite } from "./storage/sqlite.ts";
import { migrateDatabase } from "./storage/migrator.ts";
import { loadSemanticPackage } from "./engine/package_loader.ts";
import { createDuckDbEngine, type DuckDbEngine } from "./engine/snapshot_manager.ts";
import { createHttpApp, type AppDeps } from "./interfaces/http_app.ts";
import { pathToFileURL } from "node:url";
export async function openRuntime(
  config: Config,
): Promise<AppDeps & { close: () => Promise<void> }> {
  const db = await openSqlite(join(config.serverDataDir, "app.db"));
  let engine: DuckDbEngine | undefined,
    authentication: Awaited<ReturnType<typeof openAuth>> | undefined;
  async function close() {
    try {
      await engine?.close();
    } finally {
      authentication?.db.close();
      db.close();
    }
  }
  try {
    await migrateDatabase(db);
    const catalog = await loadSemanticPackage(config.packageDir);
    engine = await createDuckDbEngine({
      catalog,
      dataDir: config.dataDir,
      memoryLimit: config.memoryLimit,
      threads: config.threads,
      queryTimeoutMs: config.queryTimeoutMs,
      pollIntervalMs: config.pollIntervalMs,
    });
    authentication = config.authSecret ? await openAuth(config) : undefined;
    return { db, engine, config, auth: authentication?.auth, close };
  } catch (e) {
    await close();
    throw e;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runtime = await openRuntime(readConfig());
  const app = createHttpApp(runtime);
  const server = serve({
    fetch: app.fetch,
    port: runtime.config.port,
    hostname: runtime.config.bindHost,
  });
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    const drain = setTimeout(() => {
      if ("closeAllConnections" in server) server.closeAllConnections();
    }, 10_000).unref();
    server.close(() => {
      clearTimeout(drain);
      void runtime.close().catch(() => {
        process.exitCode = 1;
      });
    });
    if ("closeIdleConnections" in server) server.closeIdleConnections();
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
