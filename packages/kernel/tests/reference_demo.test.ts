import { test, expect } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { checkDefinition, KernelError, parseManifest, typeCheck } from "../src/index.ts";
import { demo } from "./demo.ts";
import { compareSql, logicalViews } from "./reference_check.ts";

const explicit = process.env.PA_DEMO_DATA_DIR?.trim();
const current = join(
  explicit || resolve(import.meta.dir, "../../../data/demo_semantic_data"),
  "current",
);
test.skipIf(!explicit && !existsSync(current))(
  "every demo metric, assertion and supported grouping executes verbatim on published Parquet",
  async () => {
    const dir = realpathSync(current);
    const manifest = parseManifest(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
    const instance = await DuckDBInstance.create(":memory:");

    try {
      const catalog = structuredClone(demo.catalog);
      for (const source of Object.values(catalog.sources)) {
        source.table_ref = join(dir, source.table_ref);
      }
      await logicalViews({ instance, catalog });
      let runs = 0,
        assertions = 0;
      const levels = new Set<number>();
      for (const unit of demo.units) {
        const input = {
          ...demo,
          catalog,
          unit,
          manifest,
          instance,
          clock: { kind: "latest" as const },
        };
        const def = checkDefinition(input);
        if (!def.ok) throw new KernelError(def.diagnostics);
        await compareSql({ ...input, group_by: def.checked.group_by });
        runs++;
        for (const { clock, params, group_by } of unit.assertions ?? []) {
          await compareSql({ ...input, clock, params, group_by });
          assertions++;
        }
        for (const group_by of [
          [],
          ["organization_name"],
          ["organization_name", "department_name"],
        ]) {
          if (!typeCheck({ ...input, group_by }).ok) continue;
          await compareSql({ ...input, group_by });
          levels.add(group_by.length);
          runs++;
        }
      }
      expect(levels.size).toBe(3);
      expect(assertions).toBeGreaterThan(0);
      console.info(
        `SQL differential: ${demo.units.length} metrics, ${runs} default/grouped calls, ${assertions} assertions`,
      );
    } finally {
      instance.closeSync();
    }
  },
  120000,
);
