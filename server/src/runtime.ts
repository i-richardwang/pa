import { access } from "node:fs/promises";
import { join } from "node:path";
import { readConfig, type Config } from "./config.ts";
import { createAuthentication, openAuth } from "./core/auth.ts";
import { openSqlite } from "./storage/sqlite.ts";
import { migrateDatabase } from "./storage/migrator.ts";
import { loadSemanticPackage } from "./engine/package_loader.ts";
import { semanticGovernance } from "./engine/semantic_governance.ts";
import { createDuckDbEngine, type DuckDbEngine } from "./engine/snapshot_manager.ts";
import { createServices } from "./core/services.ts";
import { createCapabilities } from "./capabilities/registry.ts";
import { createOpenAiCompatibleProvider, KernelAgentService } from "./agent/index.ts";
import { KernelBoardService } from "./kernel/boards.ts";
import { KernelService } from "./kernel/service.ts";
import { createKernelToolSurface } from "./kernel/tools.ts";

async function detectKernelPackageDir(config: Config): Promise<string | undefined> {
  if (config.kernelPackageDir) return config.kernelPackageDir;
  const candidate = join(config.packageDir, "kernel");
  for (const name of ["catalog.yml", "catalog.yaml", "catalog.json"]) {
    try {
      await access(join(candidate, name));
      return candidate;
    } catch {
      // Optional bundled kernel package not present.
    }
  }
  return undefined;
}

export async function openRuntime(config: Config = readConfig()) {
  const db = await openSqlite(join(config.serverDataDir, "app.db"));
  let engine: DuckDbEngine | undefined,
    kernel: KernelService | undefined,
    authentication: Awaited<ReturnType<typeof openAuth>> | undefined;
  async function close() {
    try {
      await kernel?.close();
    } finally {
      try {
        await engine?.close();
      } finally {
        authentication?.db.close();
        db.close();
      }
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
    const kernelDir = await detectKernelPackageDir(config);
    if (kernelDir) {
      kernel = await KernelService.open({
        db,
        packageDir: kernelDir,
        dataDir: config.dataDir,
      });
    }
    authentication = config.authSecret ? await openAuth(config) : undefined;
    const auth = authentication?.auth;
    const services = createServices(db, engine, config.baseUrl, authentication);
    const identity = createAuthentication(config, db, semanticGovernance(catalog), auth);
    const live = kernel;
    const kernelBoards = live ? new KernelBoardService({ db, kernel: live }) : undefined;
    const kernelAgent =
      live && config.agent
        ? new KernelAgentService({
            surface: createKernelToolSurface(live),
            provider: createOpenAiCompatibleProvider(config.agent),
            db,
            resolveCard: (principal, runId) => live.getCrystalPayload(principal, runId),
            maxSteps: config.agent.maxSteps,
          })
        : undefined;
    return {
      db,
      engine,
      kernel,
      kernelBoards,
      kernelAgent,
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
