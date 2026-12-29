import { readFileSync } from "node:fs";
import { mkdir, mkdtempDisposable, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelService } from "../src/kernel/service.ts";
import type { AccessPackSources } from "../src/protocol/accounts.ts";
import { upsertAccessPack } from "../src/storage/access_packs.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { DEMO_DATA_DIR, DEMO_KERNEL_DIR, HAS_DEMO_DATA } from "./demo_paths.ts";
import { fixtureDatabase, PACK_IDS } from "./kernel_fixture.ts";

export { DEMO_DATA_DIR, DEMO_KERNEL_DIR, HAS_DEMO_DATA };

interface DemoServiceContext {
  db: SqliteDatabase;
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

async function withDemoService(fn: (ctx: DemoServiceContext) => Promise<void>) {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "pa-demo-kernel-"));
  const webDir = join(tmp.path, "web");
  await mkdir(join(webDir, "widget"), { recursive: true });
  await writeFile(join(webDir, "widget", "crystal.html"), "<title>crystal</title>");
  using db = await fixtureDatabase();
  seedDemoAccessPacks(db);
  const service = await KernelService.open({
    db,
    packageDir: DEMO_KERNEL_DIR,
    dataDir: DEMO_DATA_DIR,
  });
  try {
    await fn({ db, service, webDir, boards: new KernelBoardService({ db, kernel: service }) });
  } finally {
    await service.close();
  }
}

export function demoTest(
  name: string,
  fn: (ctx: DemoServiceContext) => Promise<void>,
  options: { timeout?: number } = {},
) {
  test.if(HAS_DEMO_DATA)(name, () => withDemoService(fn), options);
}
