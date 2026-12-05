import { parseArgs } from "node:util";
import { loadSemanticPackage } from "../engine/package_loader.ts";
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "data-dir": { type: "string" } },
  });
  if (positionals.length > 1)
    throw new Error("Usage: validate-package [package-directory] [--data-dir directory]");
  const catalog = await loadSemanticPackage(positionals[0] ?? "demo", values["data-dir"]);
  console.log(
    `Validated ${catalog.manifest.id}: ${catalog.datasets.size} datasets, ${catalog.metrics.size} metrics, ${catalog.manifest.time_sources.length} time sources.${values["data-dir"] ? " Verified publication and physical schema." : ""}`,
  );
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
