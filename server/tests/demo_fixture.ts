import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelService } from "../src/kernel/service.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite } from "../src/storage/sqlite.ts";

export const DEMO_KERNEL_DIR = fileURLToPath(new URL("../../demo", import.meta.url));
export const DEMO_DATA_DIR = fileURLToPath(
  new URL("../../data/demo_semantic_data", import.meta.url),
);
export const HAS_DEMO_DATA = existsSync(join(DEMO_DATA_DIR, "current", "manifest.json"));

export async function withDemoService(
  fn: (ctx: {
    db: Awaited<ReturnType<typeof openSqlite>>;
    service: KernelService;
    webDir: string;
    boards: KernelBoardService;
  }) => Promise<void>,
) {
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
