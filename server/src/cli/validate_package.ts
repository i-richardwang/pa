import { parseArgs } from "node:util";
import { loadSemanticPackage } from "../engine/package_loader.ts";
import {
  formatKernelReport,
  isKernelPackage,
  validateKernelPackage,
} from "./kernel_package_validator.ts";
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "data-dir": { type: "string" } },
  });
  if (positionals.length > 1)
    throw new Error("Usage: validate-package [package-directory] [--data-dir directory]");
  const dir = positionals[0] ?? "demo";
  const dataDir = values["data-dir"];
  if (await isKernelPackage(dir)) {
    const report = await validateKernelPackage(dir, dataDir);
    if (report.issues.length) {
      console.error(formatKernelReport(report));
      process.exitCode = 1;
    } else console.log(formatKernelReport(report));
  } else {
    const catalog = await loadSemanticPackage(dir, dataDir);
    console.log(
      `Validated ${catalog.manifest.id}: ${catalog.datasets.size} datasets, ${catalog.metrics.size} metrics, ${catalog.manifest.time_sources.length} time sources.${dataDir ? " Verified publication and physical schema." : ""}`,
    );
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
