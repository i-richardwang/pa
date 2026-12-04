import { parseArgs } from "node:util";
import { migratePackage } from "./package_migration.ts";
try {
  const { values } = parseArgs({ options: { from: { type: "string" }, to: { type: "string" } } });
  if (!values.from || !values.to)
    throw new Error("Usage: migrate-package --from <v1 directory> --to <new directory>");
  const catalog = await migratePackage(values.from, values.to);
  console.log(
    `Migrated ${catalog.manifest.id}: ${catalog.datasets.size} datasets, ${catalog.metrics.size} metrics.`,
  );
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
