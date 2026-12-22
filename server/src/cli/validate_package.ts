import { parseArgs } from "node:util";
import { configureProtocolLocale } from "@pa/kernel/protocol";
import { formatKernelReport, validateKernelPackage } from "./kernel_package_validator.ts";

configureProtocolLocale();
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "data-dir": { type: "string" } },
  });
  if (positionals.length > 1)
    throw new Error("Usage: validate-package [package-directory] [--data-dir directory]");
  const report = await validateKernelPackage(positionals[0] ?? "demo", values["data-dir"]);
  if (report.issues.length) {
    console.error(formatKernelReport(report));
    process.exitCode = 1;
  } else console.log(formatKernelReport(report));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
}
