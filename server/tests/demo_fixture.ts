import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelService } from "../src/kernel/service.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
import { DEMO_DATA_DIR, DEMO_DATA_EXPLICIT, DEMO_KERNEL_DIR, HAS_DEMO_DATA } from "./demo_paths.ts";

export { DEMO_DATA_DIR, DEMO_DATA_EXPLICIT, DEMO_KERNEL_DIR, HAS_DEMO_DATA };

export interface DemoServiceContext {
  db: Awaited<ReturnType<typeof openSqlite>>;
  service: KernelService;
  webDir: string;
  boards: KernelBoardService;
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
