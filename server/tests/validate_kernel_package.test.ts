import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { DEMO_DATA_DIR, DEMO_KERNEL_DIR as DEMO_DIR, HAS_DEMO_DATA } from "./demo_paths.ts";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setDefaultTimeout, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  formatKernelReport,
  validateKernelPackage,
  type KernelPackageReport,
} from "../src/cli/kernel_package_validator.ts";

// 一个用例会在多次修改发布内容后分别重跑整包校验。
setDefaultTimeout(30_000);

const CLI = fileURLToPath(new URL("../src/cli/validate_package.ts", import.meta.url));
const DECLARED_ASSERTIONS = 65;

const codes = (report: KernelPackageReport) => report.issues.map((i) => i.code);
const issue = (report: KernelPackageReport, code: string, scope: string) =>
  report.issues.find((i) => i.code === code && i.scope.startsWith(scope));

async function edit(path: string, change: (text: string) => string) {
  await writeFile(path, change(await readFile(path, "utf8")));
}

/** A writable copy of the demo package, and with `withData` of its current publication too. */
async function withCopy(
  withData: boolean,
  fn: (dirs: { pkg: string; data: string; publication: string }) => Promise<void>,
) {
  const tmp = await mkdtemp(join(tmpdir(), "pa-validate-kernel-"));
  const pkg = join(tmp, "pkg");
  const data = join(tmp, "data");
  const publication = join(data, "versions", "demo_copy");
  try {
    await cp(DEMO_DIR, pkg, { recursive: true });
    if (withData) {
      await mkdir(join(data, "versions"), { recursive: true });
      await cp(await realpath(join(DEMO_DATA_DIR, "current")), publication, { recursive: true });
      await symlink(join("versions", "demo_copy"), join(data, "current"));
    }
    await fn({ pkg, data, publication });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

test("static validation checks the demo catalog, policy and all 31 metrics and six official views without data", async () => {
  const report = await validateKernelPackage(DEMO_DIR);
  assert.deepEqual(report.issues, []);
  assert.equal(report.publication, undefined);
  assert.equal(report.sources.length, 7);
  assert.ok(report.sources.includes("q12_participation"));
  assert.equal(report.units.length, 31);
  assert.equal(report.views.length, 6);
  assert.deepEqual(report.assertions, { declared: DECLARED_ASSERTIONS, passed: 0 });
  assert.deepEqual(report.invariants, { declared: 6, passed: 0 });
  assert.deepEqual(report.fixtures, { declared: 12, passed: 12 });
  assert.match(
    formatKernelReport(report),
    /静态校验通过[\s\S]*认证单元 31 个[\s\S]*官方视图 6 个[\s\S]*回归断言 65 条已声明[\s\S]*代数不变量 6 条已声明[\s\S]*微样本夹具 12\/12 条/,
  );
});

test("static validation collects every broken unit, call, policy and lifecycle issue", () =>
  withCopy(false, async ({ pkg }) => {
    const units = join(pkg, "units");
    await writeFile(join(units, "zz_broken.yml"), "id: broken\n  title: [unclosed\n");
    await edit(join(units, "hire_cohort_retention.yml"), (t) =>
      t.replace("        value_unit: percent\n", ""),
    );
    await edit(join(units, "active_fte.yml"), (t) =>
      t.replace("column: fte", "column: fte_missing"),
    );
    await edit(join(units, "ytd_total_turnover_rate.yml"), (t) =>
      t.replace("unit_id: ytd_leavers", "unit_id: ytd_leavers_gone"),
    );
    await edit(join(units, "monthly_net_change.yml"), (t) => t.slice(0, t.indexOf("assertions:")));
    await edit(join(units, "active_headcount.yml"), (t) =>
      t.replace("status: certified\nspace: certified", "status: draft\nspace: personal"),
    );
    await edit(join(pkg, "policy.yml"), (t) => {
      const at = t.indexOf("  q12_participation:");
      return t.slice(0, at) + t.slice(at).replace("    dept_path_column: department_id_path\n", "");
    });

    const report = await validateKernelPackage(pkg);
    assert.ok(issue(report, "SYNTAX_ERROR", "units/zz_broken.yml"));
    assert.ok(
      issue(report, "REFERENCE_UNKNOWN", "units/active_fte.yml")?.message.includes("fte_missing"),
    );
    assert.ok(issue(report, "REFERENCE_UNKNOWN", "units/ytd_total_turnover_rate.yml"));
    assert.ok(issue(report, "ASSERTION_MISSING", "units/monthly_net_change.yml"));
    assert.ok(issue(report, "LIFECYCLE_INVALID", "units/active_headcount.yml"));
    assert.match(
      issue(report, "LIFECYCLE_INVALID", "units/hire_cohort_retention.yml")!.message,
      /value_unit/,
    );
    assert.ok(issue(report, "GOVERNANCE_INVALID", "数据源 q12_participation"));
    assert.ok(issue(report, "REFERENCE_UNKNOWN", "units/q12_survey_participation_rate.yml"));
    // Untouched units still pass: each issue is attributed, nothing stops at the first failure.
    assert.ok(
      !report.issues.some((i) => i.scope.startsWith("units/ytd_voluntary_turnover_rate.yml")),
    );
    assert.match(formatKernelReport(report), /^PA Studio 语义包 .* 校验失败，共 \d+ 个问题：/);

    await edit(join(pkg, "policy.yml"), (t) => t.replace("k_anonymity: 5", "k_anonymity: 1"));
    const invalidPolicy = await validateKernelPackage(pkg);
    assert.ok(issue(invalidPolicy, "CATALOG_INVALID", "policy.yml"));
    assert.deepEqual(invalidPolicy.units, []);
  }));

test.if(HAS_DEMO_DATA)(
  "data validation verifies the publication, physical types and every demo assertion",
  async () => {
    const report = await validateKernelPackage(DEMO_DIR, DEMO_DATA_DIR);
    assert.deepEqual(report.issues, []);
    assert.equal(report.units.length, 31);
    assert.equal(report.views.length, 6);
    assert.deepEqual(report.assertions, {
      declared: DECLARED_ASSERTIONS,
      passed: DECLARED_ASSERTIONS,
    });
    assert.deepEqual(report.invariants, { declared: 6, passed: 6 });
    assert.deepEqual(report.fixtures, { declared: 12, passed: 12 });
    const manifest = JSON.parse(
      await readFile(join(DEMO_DATA_DIR, "current", "manifest.json"), "utf8"),
    ) as { vintage: string; files: Record<string, unknown> };
    assert.deepEqual(report.publication, {
      vintage: manifest.vintage,
      verified_files: Object.keys(manifest.files).length,
    });
    assert.match(
      formatKernelReport(report),
      /校验通过（发布版本 .*回归断言 65\/65 条[\s\S]*代数不变量 6\/6 条[\s\S]*微样本夹具 12\/12 条/s,
    );
  },
);

test.if(HAS_DEMO_DATA)("发布区间覆盖所有记录，完整周期源首末期有行，旧清单兼容", () =>
  withCopy(true, async ({ pkg, data, publication }) => {
    const manifestPath = join(publication, "manifest.json");
    const original = await readFile(manifestPath, "utf8");
    const early = JSON.parse(original);
    early.coverage_starts = { ...early.coverage_starts, employee_snapshot: "2020-01" };
    await writeFile(manifestPath, JSON.stringify(early));
    const coverage = await validateKernelPackage(pkg, data);
    assert.match(
      issue(coverage, "PUBLICATION_INVALID", "数据源 employee_snapshot")?.message ?? "",
      /历史覆盖起点.*2020-01/,
    );
    early.coverage_starts.employee_snapshot = "2021-12";
    early.watermarks.leave_events = "2026-10";
    early.coverage_starts.hire_events = "2022-01";
    early.coverage_starts.q12_survey = "2027-01";
    await writeFile(manifestPath, JSON.stringify(early));
    const invalid = await validateKernelPackage(pkg, data);
    for (const [source, reason] of [
      ["leave_events", /水位线.*实际最新/],
      ["hire_events", /历史覆盖起点.*实际最早/],
      ["q12_survey", /历史覆盖起点.*晚于水位线/],
    ] as const)
      assert.match(
        issue(invalid, "PUBLICATION_INVALID", `数据源 ${source}`)?.message ?? "",
        reason,
      );
    early.watermarks = JSON.parse(original).watermarks;
    delete early.coverage_starts;
    await writeFile(manifestPath, JSON.stringify(early));
    assert.equal((await validateKernelPackage(pkg, data)).issues.length, 0);
  }),
);

test.if(HAS_DEMO_DATA)(
  "data validation fails closed on assertion drift, governance, watermark, digest and type tampering",
  () =>
    withCopy(true, async ({ pkg, data, publication }) => {
      // Assertion drift and a policy.yml that no longer governs its catalog source
      await edit(join(pkg, "units", "active_headcount.yml"), (t) =>
        t.replace("expect: 1078", "expect: 1079"),
      );
      await edit(join(pkg, "policy.yml"), (t) => {
        const at = t.indexOf("  q12_participation:");
        return (
          t.slice(0, at) + t.slice(at).replace("    dept_path_column: department_id_path\n", "")
        );
      });
      const drift = await validateKernelPackage(pkg, data);
      const failed = issue(drift, "ASSERTION_FAILED", "units/active_headcount.yml");
      assert.match(failed?.message ?? "", /期望 1079.*实际 1078/);
      assert.ok(issue(drift, "GOVERNANCE_INVALID", "数据源 q12_participation"));
      assert.ok(issue(drift, "REFERENCE_UNKNOWN", "units/q12_survey_participation_rate.yml"));
      // One drifted assertion fails; the 3 ungoverned participation metrics and their view (4 assertions) cannot run.
      assert.equal(drift.assertions.passed, DECLARED_ASSERTIONS - 1 - 3 - 4);
      await cp(join(DEMO_DIR, "units"), join(pkg, "units"), { recursive: true });
      await cp(join(DEMO_DIR, "policy.yml"), join(pkg, "policy.yml"));

      // A watermark beyond the data would let at(clock) fabricate an empty month
      const manifestPath = join(publication, "manifest.json");
      const original = await readFile(manifestPath, "utf8");
      const overreach = JSON.parse(original);
      overreach.watermarks.employee_snapshot = "2026-12";
      await writeFile(manifestPath, JSON.stringify(overreach));
      const late = await validateKernelPackage(pkg, data);
      assert.match(
        issue(late, "PUBLICATION_INVALID", "数据源 employee_snapshot")?.message ?? "",
        /2026-12.*2026-11-01/,
      );
      await writeFile(manifestPath, original);

      // A gap where a newer month (2026-12) exists while the declared watermark (2026-11) is missing
      const snapFile = join(publication, "employee_month_snapshot_fact.parquet");
      const snapGap = join(publication, "snap_gap.parquet");
      const gapDuck = await DuckDBInstance.create(":memory:");
      try {
        const conn = await gapDuck.connect();
        try {
          const q = (p: string) => `'${p.replaceAll("'", "''")}'`;
          await conn.run(
            `COPY (SELECT * REPLACE (CASE WHEN period_month = DATE '2026-11-01' THEN DATE '2026-12-01' ELSE period_month END AS period_month) FROM read_parquet(${q(snapFile)})) TO ${q(snapGap)} (FORMAT parquet)`,
          );
        } finally {
          conn.closeSync();
        }
      } finally {
        gapDuck.closeSync();
      }
      await cp(snapGap, snapFile);
      await rm(snapGap);
      const gapManifest = JSON.parse(original);
      gapManifest.files["employee_month_snapshot_fact.parquet"].sha256 = createHash("sha256")
        .update(await readFile(snapFile))
        .digest("hex");
      await writeFile(manifestPath, JSON.stringify(gapManifest));
      const gapped = await validateKernelPackage(pkg, data);
      assert.match(
        issue(gapped, "PUBLICATION_INVALID", "数据源 employee_snapshot")?.message ?? "",
        /2026-11.*2026-12-01/,
      );
      await cp(
        join(
          await realpath(join(DEMO_DATA_DIR, "current")),
          "employee_month_snapshot_fact.parquet",
        ),
        snapFile,
      );
      await writeFile(manifestPath, original);

      // A rewritten Parquet file breaks its digest and its physical column type
      const file = join(publication, "q12_survey_participation_fact.parquet");
      const tampered = join(publication, "tampered.parquet");
      const instance = await DuckDBInstance.create(":memory:");
      try {
        const conn = await instance.connect();
        try {
          const quote = (p: string) => `'${p.replaceAll("'", "''")}'`;
          await conn.run(
            `COPY (SELECT * REPLACE (CAST(responded_flag AS VARCHAR) AS responded_flag) FROM read_parquet(${quote(file)})) TO ${quote(tampered)} (FORMAT parquet)`,
          );
        } finally {
          conn.closeSync();
        }
      } finally {
        instance.closeSync();
      }
      await cp(tampered, file);
      await rm(tampered);
      const tamperedReport = await validateKernelPackage(pkg, data);
      assert.ok(
        issue(
          tamperedReport,
          "PUBLICATION_INVALID",
          "发布文件 q12_survey_participation_fact.parquet",
        ),
      );
      assert.match(
        issue(tamperedReport, "CATALOG_INVALID", "catalog.yml")?.message ?? "",
        /responded_flag.*VARCHAR/,
      );
      assert.equal(tamperedReport.assertions.passed, 0);

      // A catalog that declares the wrong scalar for an untouched file fails the type check
      await cp(
        join(
          await realpath(join(DEMO_DATA_DIR, "current")),
          "q12_survey_participation_fact.parquet",
        ),
        file,
      );
      await edit(join(pkg, "catalog.yml"), (t) =>
        t.replace(
          "      planned_headcount:\n        scalar: number",
          "      planned_headcount:\n        scalar: string",
        ),
      );
      const mistyped = await validateKernelPackage(pkg, data);
      assert.deepEqual(codes(mistyped), ["CATALOG_INVALID"]);
      assert.match(mistyped.issues[0]?.message ?? "", /planned_headcount.*string/);
    }),
);

test("validate-package CLI defaults to the demo package and exits non-zero on kernel issues", () =>
  withCopy(false, async ({ pkg }) => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 60_000 });
    const clean = run(DEMO_DIR);
    assert.equal(clean.status, 0, clean.stderr);
    assert.match(clean.stdout, /静态校验通过/);

    await edit(join(pkg, "units", "active_headcount.yml"), (t) =>
      t.replace("column: employee_id", "column: employee_key"),
    );
    const broken = run(pkg);
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /\[REFERENCE_UNKNOWN\] units\/active_headcount\.yml/);
  }));

test("validateKernelPackage runs fixtures in static mode, allows invariant/fixture-only coverage, and fails closed on breaches", () =>
  withCopy(HAS_DEMO_DATA, async ({ pkg, data }) => {
    // Strip assertions from monthly_net_change and cover it purely with an invariant + a micro-fixture.
    await edit(
      join(pkg, "units", "monthly_net_change.yml"),
      (t) =>
        `${t.slice(0, t.indexOf("assertions:"))}invariants:\n` +
        `  - id: non_negative_counts\n` +
        `    description: 月度净变人数处于合理有界区间\n` +
        `    clock: { kind: point, at: "2026-11" }\n` +
        `    scope: row\n` +
        `    expr: "net_change IS NOT NULL AND net_change >= -500"\n`,
    );
    const fixturesDir = join(pkg, "fixtures");
    await mkdir(fixturesDir, { recursive: true });
    await writeFile(
      join(fixturesDir, "edge_cases.yml"),
      [
        "id: edge_cases",
        "description: 校验微样本夹具的精确数值、NULL 诚实性与权限拒绝",
        "manifest:",
        '  watermarks: { employee_snapshot: "2026-11", headcount_plan: "2026-11" }',
        "tables:",
        "  employee_snapshot:",
        '    - { period_month: "2026-11-01", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        '    - { period_month: "2026-11-01", employee_id: "E2", employee_name: "乙", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        "  headcount_plan: []",
        "cases:",
        "  - id: missing_plan_yields_null_rate",
        "    description: 无编制计划时达成率返回 NULL 而非 0",
        "    unit_id: year_end_plan_fulfillment",
        '    clock: { kind: point, at: "2026-11" }',
        "    group_by: [organization_name]",
        '    row_where: { organization_name: "A部" }',
        "    column: fulfillment_rate",
        "    expect: null",
        "  - id: unauthorized_plan_denied",
        "    description: 无编制计划表授权时返回 ACCESS_UNAUTHORIZED",
        "    unit_id: year_end_plan_fulfillment",
        '    clock: { kind: point, at: "2026-11" }',
        '    viewer: { authorized_orgs: ["*"], sources: { employee_snapshot: ["period_month", "employee_id", "organization_name", "department_id", "department_id_path", "fte"] } }',
        "    expect_error: ACCESS_UNAUTHORIZED",
        "  - id: single_org_row_count",
        "    description: 微样本仅 1 个组织",
        "    group_by: [organization_name]",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        "    expect_row_count: 1",
        "  - id: flat_department_grant",
        "    description: 扁平写法的部门授权只放行该部门子树",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        '    viewer: { authorized_orgs: [], authorized_dept_ids: ["d1"] }',
        "    column: active_headcount",
        "    expect: 2",
        "  - id: flat_path_grant",
        "    description: 扁平写法的部门路径授权不放行其他子树",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        '    viewer: { authorized_orgs: [], authorized_dept_ids: ["b"] }',
        "    expect_row_count: 0",
      ].join("\n"),
    );

    const staticReport = await validateKernelPackage(pkg);
    assert.deepEqual(staticReport.issues, []);
    assert.ok(staticReport.fixtures.declared >= 3);
    assert.equal(staticReport.fixtures.passed, staticReport.fixtures.declared);
    assert.ok(staticReport.invariants.declared >= 1);

    if (HAS_DEMO_DATA) {
      const liveReport = await validateKernelPackage(pkg, data);
      assert.deepEqual(liveReport.issues, []);
      assert.equal(liveReport.invariants.passed, liveReport.invariants.declared);

      // Break the invariant and confirm INVARIANT_FAILED is reported.
      await edit(join(pkg, "units", "monthly_net_change.yml"), (t) =>
        t.replace("net_change >= -500", "net_change > 10000"),
      );
      const brokenInv = await validateKernelPackage(pkg, data);
      assert.ok(issue(brokenInv, "INVARIANT_FAILED", "units/monthly_net_change.yml"));
    }

    // Break a fixture expectation and confirm FIXTURE_FAILED.
    await edit(join(fixturesDir, "edge_cases.yml"), (t) =>
      t.replace("expect_row_count: 1", "expect_row_count: 99"),
    );
    const badFixture = await validateKernelPackage(pkg);
    assert.ok(issue(badFixture, "FIXTURE_FAILED", "fixtures/edge_cases.yml"));

    // Add a typo column to fixture tables and confirm FIXTURE_INVALID.
    await edit(join(fixturesDir, "edge_cases.yml"), (t) =>
      t.replace("fte: 1", "fte: 1, nonexistent_col: 42"),
    );
    const typoFixture = await validateKernelPackage(pkg);
    assert.ok(issue(typoFixture, "FIXTURE_INVALID", "fixtures/edge_cases.yml"));
  }));

test("fixture dates, watermark references, PII and closed domains fail closed independently of live data", () =>
  withCopy(false, async ({ pkg }) => {
    const fixturesDir = join(pkg, "fixtures");
    // Malformed date in fixture row yields FIXTURE_INVALID cleanly instead of throwing uncaught.
    await writeFile(
      join(fixturesDir, "edge_cases.yml"),
      [
        "id: edge_cases",
        "tables:",
        "  employee_snapshot:",
        '    - { period_month: "2026-13-45", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        "cases:",
        "  - id: c1",
        "    description: 非法日期应报 FIXTURE_INVALID",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        "    expect_row_count: 1",
      ].join("\n"),
    );
    const badDate = await validateKernelPackage(pkg);
    assert.ok(issue(badDate, "FIXTURE_INVALID", "fixtures/edge_cases.yml"));

    // Default fixture viewer matches production (`pii_drilldown: false`) and unknown watermark fails closed.
    await writeFile(
      join(fixturesDir, "edge_cases.yml"),
      [
        "id: edge_cases",
        "manifest:",
        '  watermarks: { missing_source: "2026-11" }',
        "tables:",
        "  employee_snapshot:",
        '    - { period_month: "2026-11-01", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", fte: 1 }',
        "cases:",
        "  - id: pii_blocked_by_default",
        "    description: 默认 viewer 无实名权限，注入 PII 维度应被拒绝",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        '    group_by: ["employee_name"]',
        "    expect_error: PII_UNAUTHORIZED",
      ].join("\n"),
    );
    const badWatermark = await validateKernelPackage(pkg);
    assert.ok(issue(badWatermark, "FIXTURE_INVALID", "fixtures/edge_cases.yml"));
    await edit(join(fixturesDir, "edge_cases.yml"), (t) =>
      t.replace("missing_source", "employee_snapshot"),
    );
    const piiBlocked = await validateKernelPackage(pkg);
    assert.deepEqual(piiBlocked.issues, []);

    // Out-of-domain value inside a synthetic fixture table fails closed with DOMAIN_VIOLATION.
    await writeFile(
      join(fixturesDir, "edge_cases.yml"),
      [
        "id: edge_cases",
        "tables:",
        "  employee_snapshot:",
        '    - { period_month: "2026-11-01", employee_id: "E1", employee_name: "甲", organization_name: "A部", department_id: "d1", department_id_path: "/a/d1/", job_level_band: "非法职级", fte: 1 }',
        "cases:",
        "  - id: c1",
        "    description: 夹具中出现封闭枚举域外值应报 DOMAIN_VIOLATION",
        "    unit_id: active_headcount",
        '    clock: { kind: point, at: "2026-11" }',
        "    expect_row_count: 1",
      ].join("\n"),
    );
    const badFixtureDomain = await validateKernelPackage(pkg);
    assert.ok(issue(badFixtureDomain, "DOMAIN_VIOLATION", "fixtures/edge_cases.yml"));
  }));

test.if(HAS_DEMO_DATA)("live Parquet values must belong to the declared domain", () =>
  withCopy(true, async ({ pkg, data }) => {
    await edit(join(pkg, "catalog.yml"), (t) => t.replace("        - 中级\n", ""));
    const badParquetDomain = await validateKernelPackage(pkg, data);
    assert.ok(
      issue(badParquetDomain, "DOMAIN_VIOLATION", "数据源 employee_snapshot · 列 job_level_band"),
    );
  }),
);

test("official view validation isolates syntax, lifecycle, duplicates, missing references and invalid grouping", () =>
  withCopy(false, async ({ pkg }) => {
    const views = join(pkg, "views");
    const good = {
      id: "sample",
      title: "人数",
      space: "official",
      metrics: [{ unit_id: "active_headcount" }],
    };
    for (const [file, doc] of Object.entries({
      a: good,
      b: good,
      personal: { ...good, space: "personal" },
      unknown: { ...good, id: "missing", metrics: [{ unit_id: "unknown" }] },
      invalid: { ...good, id: "invalid", group_by: ["unknown_column"] },
      empty: { ...good, metrics: [] },
    }))
      await writeFile(join(views, `${file}.json`), JSON.stringify(doc));
    const report = await validateKernelPackage(pkg);
    for (const [file, code] of Object.entries({
      b: "LIFECYCLE_INVALID",
      personal: "LIFECYCLE_INVALID",
      unknown: "REFERENCE_UNKNOWN",
      invalid: "REFERENCE_UNKNOWN",
      empty: "PARAM_INVALID",
    }))
      assert.ok(issue(report, code, `views/${file}.json`), JSON.stringify(report.issues));
  }));

test.if(HAS_DEMO_DATA)(
  "unwrapped view executes its own assertions and invariants with inherited grouping",
  () =>
    withCopy(true, async ({ pkg, data }) => {
      const clock = { kind: "point", at: "2026-11" };
      await writeFile(
        join(pkg, "views", "single.json"),
        JSON.stringify({
          id: "single",
          title: "总计",
          space: "official",
          metrics: [{ unit_id: "active_headcount" }],
          group_by: [],
          assertions: [
            { id: "total", description: "全员", clock, column: "active_headcount", expect: 2246 },
            { id: "wrong", description: "错误期望", clock, column: "active_headcount", expect: 0 },
          ],
          invariants: [
            {
              id: "one_row",
              description: "单行",
              scope: "table",
              clock,
              op: "row_count",
              expect: 1,
            },
          ],
        }),
      );
      const report = await validateKernelPackage(pkg, data);
      assert.ok(issue(report, "ASSERTION_FAILED", "views/single.json")?.scope.includes("wrong"));
      assert.equal(report.issues.length, 1);
      assert.deepEqual(report.assertions, {
        declared: DECLARED_ASSERTIONS + 2,
        passed: DECLARED_ASSERTIONS + 1,
      });
      assert.deepEqual(report.invariants, { declared: 7, passed: 7 });
    }),
);

test("static validation validates seed.json packs, terms, units and views as one whole batch", () =>
  withCopy(false, async ({ pkg }) => {
    const seedPath = join(pkg, "seed.json");
    const seed = JSON.parse(await readFile(seedPath, "utf8")) as {
      access_packs: {
        id: string;
        name: string;
        description?: string;
        sources: Record<string, { columns: string[] }>;
      }[];
      terms: { name: string; definition: string; members?: string[] }[];
      dashboard: { artifacts: { title: string; unit_id?: string; view_id?: string }[] };
      report: { artifacts: { title: string; unit_id?: string; view_id?: string }[] };
    };
    seed.access_packs.push({
      id: seed.access_packs[0]!.id,
      name: seed.access_packs[0]!.name,
      sources: { employee_snapshot: { columns: ["ghost_column"] } },
    });
    seed.terms.push({
      name: seed.terms[0]!.name,
      definition: "重复术语",
      members: ["employee_name", "nonexistent_member"],
    });
    seed.dashboard.artifacts.push({ title: "坏指标", unit_id: "missing_unit" });
    seed.report.artifacts.push({ title: "坏视图", view_id: "missing_view" });
    await writeFile(seedPath, JSON.stringify(seed, null, 2));

    const report = await validateKernelPackage(pkg);
    const seedIssues = report.issues.filter((i) => i.code === "SEED_INVALID");
    assert.ok(seedIssues.some((i) => /id「core_hr」重复/.test(i.message)));
    assert.ok(seedIssues.some((i) => /名称「基础人事与敬业度」重复/.test(i.message)));
    assert.ok(seedIssues.some((i) => /不存在列「ghost_column」/.test(i.message)));
    assert.ok(seedIssues.some((i) => /业务术语名称.*重复/.test(i.message)));
    assert.ok(seedIssues.some((i) => /成员「employee_name」/.test(i.message)));
    assert.ok(seedIssues.some((i) => /成员「nonexistent_member」/.test(i.message)));
    assert.ok(seedIssues.some((i) => /认证指标「missing_unit」/.test(i.message)));
    assert.ok(seedIssues.some((i) => /官方视图「missing_view」/.test(i.message)));
  }));
