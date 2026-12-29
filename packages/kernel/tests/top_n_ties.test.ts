import assert from "node:assert/strict";
import { afterAll, test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { VIEWERS } from "./fixture.ts";

const GROUPS = 400;
const instance = await DuckDBInstance.create(":memory:");
afterAll(() => instance.closeSync());
const conn = await instance.connect();
try {
  // The same rows in opposite physical orders: every group ties at one person a month.
  for (const [table, direction] of [
    ["forward", "ASC"],
    ["backward", "DESC"],
  ])
    await conn.run(`CREATE TABLE ${table} AS
      SELECT printf('G%03d', g) AS org, printf('p%03d', g) AS person, dt
      FROM range(${GROUPS}) t(g), (VALUES (DATE '2026-08-01'), (DATE '2026-09-01')) m(dt)
      ORDER BY g ${direction}, dt`);
} finally {
  conn.closeSync();
}
const source = (id: string) => ({
  id,
  title: id,
  role: "entity_state" as const,
  table_ref: id,
  privacy_tier: "governed_business" as const,
  entity: "participant",
  time_column: "dt",
  time_grain: "month" as const,
  org_scope: { org_column: "org", context_label: "归属组织" },
  columns: {
    dt: { scalar: "date" as const, title: "日期" },
    org: { scalar: "string" as const, title: "组织" },
    person: {
      scalar: "string" as const,
      title: "成员编号",
      identity: { class: "entity_key" as const, entity: "participant", person_entity: true },
    },
  },
});
const catalog = defineCatalog({
  sources: { forward: source("forward"), backward: source("backward") },
});
const manifest = {
  vintage: "v1",
  published_at: "2026-09-30",
  watermarks: { forward: "2026-09", backward: "2026-09" },
};

async function top(table: string, clock: ClockSpec, limit?: number) {
  const unit = compileHybridUnit({
    id: "tied",
    steps: [
      { id: "base", op: "scan", source: table, time: "at(clock)" },
      {
        id: "counts",
        op: "aggregate",
        from: "base",
        by: ["org"],
        measures: { n: { op: "count" } },
      },
      {
        id: "ranked",
        op: "sort_limit",
        from: "counts",
        order: ["n desc"],
        ...(limit && { limit }),
      },
    ],
  });
  const res = await executeUnit({
    instance,
    unit,
    catalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
  });
  if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
  return res.result.rows.map((r) =>
    [r.__clock_label?.value, r.org!.value].filter(Boolean).join(" "),
  );
}

test("并列的前 N 项按分组名升序取舍，与数据的物理顺序无关", async () => {
  const point: ClockSpec = { kind: "point", at: "2026-09" };
  const series: ClockSpec = { kind: "series", points: ["2026-08", "2026-09"] };
  for (const table of ["forward", "backward"]) {
    assert.deepEqual(await top(table, point, 3), ["G000", "G001", "G002"], table);
    assert.deepEqual(
      await top(table, series, 2),
      ["2026-08 G000", "2026-08 G001", "2026-09 G000", "2026-09 G001"],
      table,
    );
    assert.deepEqual(
      await top(table, point),
      Array.from({ length: GROUPS }, (_, g) => `G${String(g).padStart(3, "0")}`),
      table,
    );
  }
});
