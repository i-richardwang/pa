import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEMO_KERNEL_DIR = fileURLToPath(new URL("../../demo", import.meta.url));

const DEFAULT_DEMO_DATA_DIR = fileURLToPath(
  new URL("../../data/demo_semantic_data", import.meta.url),
);

const envDir = process.env.PA_DEMO_DATA_DIR?.trim();

/**
 * Resolves the Demo publication directory:
 * - When `PA_DEMO_DATA_DIR` is explicitly set (e.g. CI), use ONLY that directory and never silently
 *   skip if it is missing or invalid.
 * - Otherwise fall back to the local checkout directory and skip Demo-only tests when absent.
 */
export const DEMO_DATA_DIR = envDir ? resolve(envDir) : DEFAULT_DEMO_DATA_DIR;
export const DEMO_DATA_EXPLICIT = Boolean(envDir);
export const HAS_DEMO_DATA =
  DEMO_DATA_EXPLICIT || existsSync(join(DEMO_DATA_DIR, "current", "manifest.json"));
