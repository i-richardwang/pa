import { join } from "node:path";
import { readConfig, type Config } from "./config.ts";
import { createAuthentication, openAuth } from "./core/auth.ts";
import { openSqlite } from "./storage/sqlite.ts";
import { migrateDatabase } from "./storage/migrator.ts";
import { loadSemanticPackage } from "./engine/package_loader.ts";
import { createDuckDbEngine, type DuckDbEngine } from "./engine/snapshot_manager.ts";
import { createServices } from "./core/services.ts";
import { createCapabilities } from "./capabilities/registry.ts";

export async function openRuntime(config: Config = readConfig()) {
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
    const auth = authentication?.auth;
    const services = createServices(db, engine, config.baseUrl, authentication);
    const identity = createAuthentication(config, db, catalog, auth);
    return {
      db,
      engine,
      config,
      auth,
      services,
      identity,
      capabilities: createCapabilities(services, config.baseUrl),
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
