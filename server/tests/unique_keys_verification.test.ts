import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog } from "@pa/kernel";
import { validateKernelPackage } from "../src/cli/kernel_package_validator.ts";
import {
  type PackageIssue,
  verifyPublication,
  verifyUniqueKeys,
} from "../src/kernel/publication_verification.ts";

const DEMO_DIR = fileURLToPath(new URL("../../demo", import.meta.url));

async function withMemoryDuck(
  fn: (duck: DuckDBInstance, conn: Awaited<ReturnType<DuckDBInstance["connect"]>>) => Promise<void>,
) {
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      await fn(duck, conn);
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }
}

test("verifyUniqueKeys rejects monthly-bucket duplicates in org_aggregate even when raw [org, dt] is unique", () =>
  withMemoryDuck(async (_duck, conn) => {
    await conn.run(`CREATE TABLE org_dup AS SELECT * FROM (VALUES
      ('OrgA', DATE '2026-09-01', 1.0),
      ('OrgA', DATE '2026-09-30', 2.0)
    ) t(org, dt, pay)`);
    const catalog = defineCatalog({
      sources: {
        org_dup: {
          id: "org_dup",
          title: "月度组织指标",
          role: "org_aggregate",
          table_ref: "org_dup",
          privacy_tier: "governed_business",
          time_column: "dt",
          time_grain: "month",
          unique_keys: [["org", "dt"]],
          org_scope: { org_column: "org", context_label: "组织" },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            pay: { scalar: "number", title: "薪酬" },
          },
        },
      },
    });
    const issues: PackageIssue[] = [];
    await verifyUniqueKeys(conn, catalog, issues);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]!.code, "PUBLICATION_INVALID");
    assert.match(issues[0]!.message, /month.*1 组重复行/);
  }));

test("verifyUniqueKeys rejects monthly-bucket duplicates in entity_state and entity_survival", () =>
  withMemoryDuck(async (_duck, conn) => {
    await conn.run(`CREATE TABLE emp_dup AS SELECT * FROM (VALUES
      ('E1', 'OrgA', DATE '2026-09-01'),
      ('E1', 'OrgA', DATE '2026-09-30')
    ) t(person, org, dt)`);
    await conn.run(`CREATE TABLE surv_dup AS SELECT * FROM (VALUES
      ('E1', DATE '2026-09-01', TRUE),
      ('E1', DATE '2026-09-30', FALSE)
    ) t(person, dt, is_active)`);
    const catalog = defineCatalog({
      sources: {
        emp_dup: {
          id: "emp_dup",
          title: "员工快照",
          role: "entity_state",
          table_ref: "emp_dup",
          privacy_tier: "governed_business",
          entity: "employee",
          time_column: "dt",
          time_grain: "month",
          org_scope: { org_column: "org", context_label: "组织" },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            person: {
              scalar: "string",
              title: "员工",
              identity: { entity: "employee", class: "entity_key", person_entity: true },
            },
          },
        },
        surv_dup: {
          id: "surv_dup",
          title: "员工存续",
          role: "entity_survival",
          table_ref: "surv_dup",
          privacy_tier: "governed_business",
          entity: "employee",
          time_column: "dt",
          time_grain: "month",
          columns: {
            dt: { scalar: "date", title: "日期" },
            person: {
              scalar: "string",
              title: "员工",
              identity: { entity: "employee", class: "entity_key", person_entity: true },
            },
            is_active: { scalar: "boolean", title: "在职" },
          },
        },
      },
    });
    const issues: PackageIssue[] = [];
    await verifyUniqueKeys(conn, catalog, issues);
    assert.equal(issues.length, 2);
    assert.ok(issues.every((i) => i.code === "PUBLICATION_INVALID"));
    assert.ok(issues.some((i) => i.scope.includes("emp_dup")));
    assert.ok(issues.some((i) => i.scope.includes("surv_dup")));
  }));

test("verifyUniqueKeys rejects NULLs in implicit grain/time columns and passes valid single-row-per-bucket data", () =>
  withMemoryDuck(async (_duck, conn) => {
    await conn.run(`CREATE TABLE org_null AS SELECT * FROM (VALUES
      (NULL::VARCHAR, DATE '2026-09-01', 1.0),
      ('OrgA', NULL::DATE, 2.0)
    ) t(org, dt, pay)`);
    await conn.run(`CREATE TABLE org_clean AS SELECT * FROM (VALUES
      ('OrgA', DATE '2026-08-31', 1.0),
      ('OrgA', DATE '2026-09-01', 2.0),
      ('OrgB', DATE '2026-09-15', 3.0)
    ) t(org, dt, pay)`);
    // Duplicate row excluded by default_predicate should not falsely trigger a violation.
    await conn.run(`CREATE TABLE state_pred AS SELECT * FROM (VALUES
      ('E1', 'OrgA', 'regular', DATE '2026-09-01'),
      ('E1', 'OrgA', 'intern', DATE '2026-09-15')
    ) t(person, org, kind, dt)`);
    const catalog = defineCatalog({
      sources: {
        org_null: {
          id: "org_null",
          title: "空值组织",
          role: "org_aggregate",
          table_ref: "org_null",
          privacy_tier: "governed_business",
          time_column: "dt",
          time_grain: "month",
          org_scope: { org_column: "org", context_label: "组织" },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            pay: { scalar: "number", title: "薪酬" },
          },
        },
        org_clean: {
          id: "org_clean",
          title: "洁净组织",
          role: "org_aggregate",
          table_ref: "org_clean",
          privacy_tier: "governed_business",
          time_column: "dt",
          time_grain: "month",
          org_scope: { org_column: "org", context_label: "组织" },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            pay: { scalar: "number", title: "薪酬" },
          },
        },
        state_pred: {
          id: "state_pred",
          title: "默认规则快照",
          role: "entity_state",
          table_ref: "state_pred",
          privacy_tier: "governed_business",
          entity: "employee",
          time_column: "dt",
          time_grain: "month",
          org_scope: { org_column: "org", context_label: "组织" },
          default_predicate: {
            kind: "binary",
            op: "eq",
            left: { kind: "col", name: "kind" },
            right: { kind: "lit", value: "regular" },
          },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            kind: { scalar: "string", title: "类型" },
            person: {
              scalar: "string",
              title: "员工",
              identity: { entity: "employee", class: "entity_key", person_entity: true },
            },
          },
        },
      },
    });
    const issues: PackageIssue[] = [];
    await verifyUniqueKeys(conn, catalog, issues);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]!.code, "PUBLICATION_INVALID");
    assert.ok(issues[0]!.scope.includes("org_null"));
    assert.match(issues[0]!.message, /2 行空值/);
  }));

test("verifyPublication rejects Parquet publication with same-month org_aggregate duplicates", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "pa-pub-uk-"));
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const parquet = join(tmp, "org_dup.parquet");
    const conn = await duck.connect();
    try {
      const escaped = parquet.replaceAll("'", "''");
      await conn.run(
        `COPY (SELECT * FROM (VALUES ('OrgA', DATE '2026-09-01', 1.0), ('OrgA', DATE '2026-09-30', 2.0)) t(org, dt, pay)) TO '${escaped}' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
    }
    const sha256 = createHash("sha256")
      .update(await readFile(parquet))
      .digest("hex");
    await writeFile(
      join(tmp, "manifest.json"),
      JSON.stringify({
        schema_version: 3,
        vintage: "v_dup",
        published_at: "2026-09-30T00:00:00Z",
        watermarks: { org_dup: "2026-09" },
        files: { "org_dup.parquet": { sha256 } },
      }),
    );
    const rawCatalog = {
      sources: {
        org_dup: {
          id: "org_dup",
          title: "月度组织指标",
          role: "org_aggregate",
          table_ref: "org_dup.parquet",
          privacy_tier: "governed_business",
          time_column: "dt",
          time_grain: "month",
          unique_keys: [["org", "dt"]],
          org_scope: { org_column: "org", context_label: "组织" },
          columns: {
            dt: { scalar: "date", title: "日期" },
            org: { scalar: "string", title: "组织" },
            pay: { scalar: "number", title: "薪酬" },
          },
        },
      },
    };
    const issues: PackageIssue[] = [];
    await verifyPublication(duck, rawCatalog, "catalog.json", tmp, issues);
    assert.equal(issues.length, 1);
    assert.equal(issues[0]!.code, "PUBLICATION_INVALID");
    assert.match(issues[0]!.message, /month.*1 组重复行/);
  } finally {
    duck.closeSync();
    await rm(tmp, { recursive: true, force: true });
  }
});

test("validateKernelPackage rejects synthetic fixtures violating per-bucket implicit uniqueness", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "pa-fixture-uk-"));
  const pkg = join(tmp, "pkg");
  try {
    await cp(DEMO_DIR, pkg, { recursive: true });
    const fixturesDir = join(pkg, "fixtures");
    await mkdir(fixturesDir, { recursive: true });
    await writeFile(
      join(fixturesDir, "dup_bucket.yml"),
      [
        "id: dup_bucket",
        "manifest:",
        '  watermarks: { employee_snapshot: "2026-11" }',
        "tables:",
        "  employee_snapshot:",
        '    - { period_month: "2026-11-01", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        '    - { period_month: "2026-11-15", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        "cases:",
        "  - id: c1",
        "    description: 同月重复员工行应被 verifyUniqueKeys 拦截",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        "    expect_row_count: 1",
      ].join("\n"),
    );
    const report = await validateKernelPackage(pkg);
    const dupIssue = report.issues.find(
      (i) => i.code === "PUBLICATION_INVALID" && i.scope.includes("fixtures/dup_bucket.yml"),
    );
    assert.ok(dupIssue, JSON.stringify(report.issues));
    assert.match(dupIssue.message, /month.*1 组重复行/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
