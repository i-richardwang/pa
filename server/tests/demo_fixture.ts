import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelService } from "../src/kernel/service.ts";
import type { AccessPackSources } from "../src/protocol/accounts.ts";
import { upsertAccessPack } from "../src/storage/access_packs.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { DEMO_DATA_DIR, DEMO_DATA_EXPLICIT, DEMO_KERNEL_DIR, HAS_DEMO_DATA } from "./demo_paths.ts";
import { PACK_IDS } from "./kernel_fixture.ts";

export { DEMO_DATA_DIR, DEMO_DATA_EXPLICIT, DEMO_KERNEL_DIR, HAS_DEMO_DATA };

export interface DemoServiceContext {
  db: Awaited<ReturnType<typeof openSqlite>>;
  service: KernelService;
  webDir: string;
  boards: KernelBoardService;
}

export const DEMO_PACK_IDS = {
  coreHr: "core_hr",
  headcountPlan: "headcount_plan",
  employeeDrilldown: "employee_drilldown",
} as const;

interface SeedAccessPack {
  id: string;
  name: string;
  description?: string;
  sources: AccessPackSources;
}

const DEMO_SEED_PACKS: readonly SeedAccessPack[] = (
  JSON.parse(readFileSync(join(DEMO_KERNEL_DIR, "seed.json"), "utf8")) as {
    access_packs: SeedAccessPack[];
  }
).access_packs;

/** Seeds the demo preset packs plus fixture compatibility aliases (`pack_full`, `pack_standard`). */
export function seedDemoAccessPacks(db: SqliteDatabase): void {
  const mergedFull: AccessPackSources = {};
  for (const pack of DEMO_SEED_PACKS) {
    upsertAccessPack(db, pack.id, {
      name: pack.name,
      description: pack.description,
      sources: pack.sources,
    });
    for (const [sourceId, rule] of Object.entries(pack.sources)) {
      const prev = mergedFull[sourceId];
      mergedFull[sourceId] = {
        columns: [...new Set([...(prev?.columns ?? []), ...rule.columns])].sort(),
        record_columns: [
          ...new Set([...(prev?.record_columns ?? []), ...(rule.record_columns ?? [])]),
        ].sort(),
        ...(prev?.drilldown_pii_columns?.length || rule.drilldown_pii_columns?.length
          ? {
              drilldown_pii_columns: [
                ...new Set([
                  ...(prev?.drilldown_pii_columns ?? []),
                  ...(rule.drilldown_pii_columns ?? []),
                ]),
              ].sort(),
            }
          : {}),
      };
    }
  }
  const coreHr = DEMO_SEED_PACKS.find((p) => p.id === DEMO_PACK_IDS.coreHr);
  upsertAccessPack(db, PACK_IDS.full, {
    name: PACK_IDS.full,
    description: "测试全量 Demo 数据与下钻权限",
    sources: mergedFull,
  });
  if (coreHr) {
    upsertAccessPack(db, PACK_IDS.standard, {
      name: PACK_IDS.standard,
      description: "测试标准 Demo 分析权限（不含编制计划与实名下钻）",
      sources: coreHr.sources,
    });
  }
}

export async function withDemoService(fn: (ctx: DemoServiceContext) => Promise<void>) {
  const tmp = await mkdtemp(join(tmpdir(), "pa-demo-kernel-"));
  const webDir = join(tmp, "web");
  await mkdir(join(webDir, "widget"), { recursive: true });
  await writeFile(join(webDir, "widget", "crystal.html"), "<title>crystal</title>");
  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedDemoAccessPacks(db);
    service = await KernelService.open({
      db,
      packageDir: DEMO_KERNEL_DIR,
      dataDir: DEMO_DATA_DIR,
    });
    await fn({ db, service, webDir, boards: new KernelBoardService({ db, kernel: service }) });
  } finally {
    service?.close();
    db.close();
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Registers a Demo-backed test that automatically skips when local Demo data is absent, while
 * failing hard if an explicit `PA_DEMO_DATA_DIR` was configured with missing/invalid data (C1).
 */
export function demoTest(
  name: string,
  fn: (ctx: DemoServiceContext) => Promise<void>,
  options: { timeout?: number } = {},
) {
  test(name, { ...options, skip: !HAS_DEMO_DATA }, () => withDemoService(fn));
}
