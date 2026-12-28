import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  compileHybridUnit,
  diagnostic,
  formatHybridUnit,
  KernelError,
  parsePolicy,
  UnitRegistry,
  verifyAssertions,
  type AnalysisViewer,
  type KernelRow,
} from "@pa/kernel";
import {
  type CanonicalHybridUnit,
  columnDefinition,
  hasDrilldown,
  observationExclusions,
  type CrystalBoxPayload,
  type ScopedOrgScope,
} from "@pa/kernel/protocol";
import { parse as parseYaml } from "yaml";
import type { Principal } from "../src/platform/principal.ts";
import { summarizeAccessPack, validateAccessPackSources } from "../src/platform/access.ts";
import { effectiveFieldGrants } from "../src/protocol/accounts.ts";
import { findAccessPack, upsertAccessPack } from "../src/storage/access_packs.ts";
import { loadKernelPackage } from "../src/kernel/catalog_loader.ts";
import { formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { CardResult } from "../src/kernel/inputs.ts";

import {
  demoTest,
  DEMO_DATA_DIR,
  DEMO_KERNEL_DIR,
  DEMO_PACK_IDS,
  HAS_DEMO_DATA,
  withDemoService,
} from "./demo_fixture.ts";

import { defineAndQuery } from "./kernel_fixture.ts";

const DEMO_UNIT_IDS = [
  "active_fte",
  "active_headcount",
  "avg_age",
  "avg_tenure_years",
  "headcount_plan_gap",
  "headcount_plan_utilization",
  "headcount_share",
  "hire_cohort_company_retention",
  "hire_cohort_retention",
  "monthly_hires",
  "monthly_involuntary_leavers",
  "monthly_leavers",
  "monthly_net_change",
  "monthly_voluntary_leavers",
  "new_hire_90d_attrition",
  "planned_headcount",
  "q12_invited",
  "q12_q01_favorability",
  "q12_q12_favorability",
  "q12_responded",
  "q12_respondents",
  "q12_survey_participation_rate",
  "year_end_plan_fulfillment",
  "year_end_planned_headcount",
  "ytd_avg_headcount",
  "ytd_involuntary_leavers",
  "ytd_involuntary_turnover_rate",
  "ytd_leavers",
  "ytd_total_turnover_rate",
  "ytd_voluntary_leavers",
  "ytd_voluntary_turnover_rate",
];

const principal = (
  userId: string,
  rest: Omit<Principal, "userId" | "email" | "name">,
): Principal => ({
  userId,
  email: `${userId}@demo.example.test`,
  name: userId,
  ...rest,
});

const ADMIN = principal("demo_admin", {
  role: "admin",
  orgScope: { kind: "all" },
  packIds: [DEMO_PACK_IDS.coreHr, DEMO_PACK_IDS.headcountPlan, DEMO_PACK_IDS.employeeDrilldown],
});

const ANALYST_ALL = principal("demo_analyst_all", {
  role: "user",
  orgScope: { kind: "all" },
  packIds: [DEMO_PACK_IDS.coreHr],
});

const ANALYST_PRODUCT_TECH = principal("demo_analyst_pt", {
  role: "user",
  orgScope: { kind: "scoped", organizations: ["产品与技术事业部"] },
  packIds: [DEMO_PACK_IDS.coreHr],
});

const DETAIL_ANALYST = principal("demo_detail_analyst", {
  role: "user",
  orgScope: { kind: "scoped", organizations: ["产品与技术事业部"] },
  packIds: [DEMO_PACK_IDS.coreHr, DEMO_PACK_IDS.employeeDrilldown],
});

function ok(result: CardResult) {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}

const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));

async function recipe(service: KernelService, principal: Principal, unit_id: string) {
  const { metrics } = await service.catalog.inspectCatalog(principal, {
    inspect: { metrics: [unit_id], unfold: true },
  });
  const [metric] = metrics as { steps: { id: string; from?: string; right?: string }[] }[];
  return metric!.steps;
}
async function softwareTurnover(service: KernelService, title: string) {
  const unit_id = "ytd_voluntary_turnover_rate";
  const steps = await recipe(service, ADMIN, unit_id);
  return {
    title,
    based_on: { unit_id },
    steps: steps.flatMap((step) => {
      if (step.id === "base__population" || step.id === "events__population")
        return [
          step,
          {
            id: `${step.id}_software`,
            op: "filter",
            from: step.id,
            where: "job_family_name = '软件工程'",
            label: "仅软件工程职族",
          },
        ];
      if (step.from === "base__population") return [{ ...step, from: "base__population_software" }];
      if (step.right === "events__population")
        return [{ ...step, right: "events__population_software" }];
      return [step];
    }),
  };
}
async function surveySubset(service: KernelService, byLevel: boolean) {
  const unit_id = "q12_q01_favorability";
  const [summary] = await recipe(service, ANALYST_ALL, unit_id);
  return {
    title: "Q01 认同度",
    based_on: { unit_id },
    steps: [
      {
        ...summary,
        ...(byLevel
          ? {
              where: "organization_name = '企业职能中心'",
              by: ["department_name", "job_level_band"],
            }
          : { where: "department_name = '产品与技术事业部'" }),
      },
    ],
  };
}
async function midLevelHeadcount(service: KernelService) {
  const unit_id = "active_headcount";
  const [base, aggregate] = await recipe(service, ADMIN, unit_id);
  return {
    title: "中级在职人数",
    based_on: { unit_id },
    steps: [
      base,
      { id: "subset", op: "filter", from: "base", where: "job_level_band = '中级'" },
      { ...aggregate, from: "subset" },
    ],
  };
}

const codes = (result: CardResult) => (result.ok ? [] : result.diagnostics.map((d) => d.code));

test("loadKernelPackage adapts v2 manifests and fails closed on malformed v2 metadata", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-v2-manifest-"));
  const pkgDir = join(dir, "pkg");
  const dataDir = join(dir, "data");
  const versionDir = join(dataDir, "versions", "v2_test_2026_11");
  await mkdir(pkgDir, { recursive: true });
  await mkdir(versionDir, { recursive: true });
  await symlink(join("versions", "v2_test_2026_11"), join(dataDir, "current"));

  const catalog = {
    sources: {
      staff: {
        id: "staff",
        title: "员工快照",
        role: "entity_state",
        table_ref: "staff.parquet",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "period_month",
        time_grain: "month",
        org_scope: { org_column: "organization_name", context_label: "在职组织" },
        columns: {
          period_month: { scalar: "date", title: "月份" },
          employee_id: {
            scalar: "string",
            title: "员工编号",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
          organization_name: { scalar: "string", title: "组织" },
        },
      },
      survival: {
        id: "survival",
        title: "全局存续流",
        role: "entity_survival",
        table_ref: "staff.parquet",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "period_month",
        time_grain: "month",
        columns: {
          period_month: { scalar: "date", title: "月份" },
          employee_id: {
            scalar: "string",
            title: "员工编号",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
        },
      },
    },
  };
  await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(catalog));

  const parquetPath = join(versionDir, "staff.parquet");
  const instance = await DuckDBInstance.create(":memory:");
  try {
    const conn = await instance.connect();
    try {
      await conn.run(
        `COPY (SELECT DATE '2026-11-01' AS period_month, 'E001' AS employee_id, '示例事业部' AS organization_name) TO '${parquetPath.replaceAll("'", "''")}' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
    }

    const writeManifest = (doc: unknown) =>
      writeFile(join(versionDir, "manifest.json"), JSON.stringify(doc));
    const sha256 = createHash("sha256")
      .update(await readFile(parquetPath))
      .digest("hex");
    const v2 = {
      schema_version: 2,
      version: "v2_test_2026_11",
      as_of_month: "2026-11",
      files: { "staff.parquet": { available_through: "2026-11", rows: 1, sha256 } },
    };

    await writeManifest(v2);
    const { manifest } = await loadKernelPackage(instance, pkgDir, dataDir);
    assert.deepEqual(manifest, {
      schema_version: 3,
      vintage: "v2_test_2026_11",
      published_at: "2026-11-01T00:00:00Z",
      watermarks: { staff: "2026-11", survival: "2026-11" },
      files: v2.files,
    });

    const staff = v2.files["staff.parquet"];
    const { files: _files, ...withoutFiles } = manifest;
    const { schema_version: _version, ...unversioned } = manifest;
    const { sha256: _digest, ...undigested } = staff;
    for (const [bad, reason] of [
      [{ ...manifest, files: { "staff.parquet": { sha256: "0".repeat(64) } } }, /SHA-256/],
      [{ ...manifest, files: {} }, /staff\.parquet/],
      [{ ...manifest, files: { "staff.parquet": { rows: 1 } } }, /staff\.parquet\.sha256/],
      [{ ...manifest, files: { "staff.parquet": { sha256: "abc" } } }, /staff\.parquet\.sha256/],
      [withoutFiles, /files/],
      [unversioned, /schema_version/],
      [{ ...v2, files: { "staff.parquet": undigested } }, /staff\.parquet\.sha256/],
      [{ ...v2, version: undefined }, /vintage/],
      [{ ...v2, as_of_month: "bad-month" }, /published_at/],
      [{ ...v2, files: { "staff.parquet": { ...staff, available_through: "2026-13" } } }, /staff/],
      [
        { ...v2, files: { "staff.parquet": { ...staff, available_through: undefined } } },
        /watermarks\.staff/,
      ],
    ] as const) {
      await writeManifest(bad);
      await assert.rejects(loadKernelPackage(instance, pkgDir, dataDir), reason);
    }
  } finally {
    instance.closeSync();
    await rm(dir, { recursive: true, force: true });
  }
});

test("demo loads with standalone policy.yml and passes every certified unit assertion", {
  skip: !HAS_DEMO_DATA,
}, async () => {
  const instance = await DuckDBInstance.create(":memory:");
  try {
    const pkg = await loadKernelPackage(instance, DEMO_KERNEL_DIR, DEMO_DATA_DIR);
    const raw = JSON.parse(await readFile(join(DEMO_DATA_DIR, "current", "manifest.json"), "utf8"));
    assert.equal(raw.schema_version, 3);
    assert.deepEqual(pkg.manifest, raw);
    assert.equal(pkg.catalog.verified_vintage, raw.vintage);
    assert.deepEqual(pkg.manifest.watermarks, {
      employee_snapshot: "2026-11",
      employment_survival: "2026-11",
      hire_events: "2026-11",
      leave_events: "2026-11",
      headcount_plan: "2026-11",
      q12_survey: "2026-09",
      q12_participation: "2026-09",
    });

    const standalone = parsePolicy(
      parseYaml(await readFile(join(DEMO_KERNEL_DIR, "policy.yml"), "utf8")),
    );
    assert.deepEqual(pkg.policy, standalone);
    assert.equal(pkg.policy.sources.q12_survey?.k_anonymity, 5);
    assert.equal(pkg.policy.sources.q12_participation?.k_anonymity, 5);
    assert.deepEqual(pkg.policy.sources.q12_participation?.strict_answer_keys, ["responded_flag"]);
    assert.equal(pkg.policy.sources.headcount_plan?.role, "org_aggregate");
    assert.equal(pkg.policy.sources.employee_snapshot?.columns.employee_name?.pii, true);
    assert.deepEqual(
      pkg.catalog.sources.employee_snapshot?.columns.job_level_band?.ordered_values,
      ["初级", "中级", "高级", "专家", "管理"],
    );
    assert.deepEqual(pkg.catalog.sources.employee_snapshot?.columns.age_band?.ordered_values, [
      "25岁以下",
      "25-34岁",
      "35-44岁",
      "45-54岁",
      "55岁及以上",
    ]);
    assert.deepEqual(pkg.catalog.sources.employee_snapshot?.columns.tenure_band?.ordered_values, [
      "1年以内",
      "1-2年",
      "3-4年",
      "5年及以上",
    ]);

    assert.deepEqual(pkg.units.map((u) => u.id).toSorted(), DEMO_UNIT_IDS);

    const registry = new UnitRegistry();
    for (const u of pkg.units) registry.register(u);
    const checker: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "assertion_runner",
      org_clauses: [],
      sources: "all",
    };
    for (const unit of pkg.units) {
      assert.ok((unit.assertions?.length ?? 0) > 0, `${unit.id} must declare assertions`);
      const verified = await verifyAssertions({
        instance,
        unit,
        catalog: pkg.catalog,
        policy: pkg.policy,
        registry,
        viewer: checker,
        manifest: pkg.manifest,
      });
      assert.ok(verified.ok, `${unit.id}: ${JSON.stringify(!verified.ok && verified.diagnostics)}`);
      for (const outcome of verified.outcomes)
        assert.equal(outcome.passed, true, `${unit.id}.${outcome.id}: ${JSON.stringify(outcome)}`);
    }
  } finally {
    instance.closeSync();
  }
});

test(
  "KernelService executes the certified demo metrics and official views, derived metrics, 6-month trend, governance rejections, drilldown and MCP",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, webDir, boards }) => {
      const map = await service.catalog.browseCatalog(ADMIN, {}, { boards });
      assert.deepEqual(
        [map.sources.length, map.metrics.length, map.official_views.length],
        [7, 31, 6],
      );
      assert.deepEqual(
        map.official_views.find((v) => v.id === "org_health_snapshot")?.default_group_by,
        ["organization_name"],
      );
      const cohort = map.metrics.find((m) => m.id === "new_hire_90d_attrition");
      assert.equal(cohort?.supports_group_by, true);
      assert.deepEqual(cohort?.params, ["hire_year"]);
      assert.ok(!("params" in map.metrics.find((m) => m.id === "active_headcount")!));
      const inspected = await service.catalog.inspectCatalog(ADMIN, {
        inspect: { metrics: ["new_hire_90d_attrition", "active_headcount"] },
      });
      assert.partialDeepStrictEqual(inspected.metrics, [
        {
          supports_group_by: true,
          params: [{ name: "hire_year" }],
          required_group_by: [],
        },
        { supports_group_by: true, required_group_by: [] },
      ]);
      const bytes = Buffer.byteLength(JSON.stringify(map));
      assert.ok(bytes < 10_000, String(bytes));

      // 1. Workspace discovery scopes source grants and PII
      const adminWs = await service.catalog.discoverWorkspace(ADMIN, {
        include_instructions: false,
      });
      assert.equal(adminWs.sources.length, 7);
      assert.equal(adminWs.certified_units.length, 31);
      assert.ok(
        adminWs.sources
          .find((s) => s.id === "employee_snapshot")
          ?.description?.includes("月末状态"),
      );
      const bySourceDesc = await service.catalog.browseCatalog(ADMIN, { search: "原子量" });
      assert.deepEqual(
        bySourceDesc.sources.map((s) => s.id),
        ["headcount_plan"],
      );
      assert.equal(bySourceDesc.sources[0]?.description, "按月与部门汇总的计划编制原子量。");
      const inspectedPlan = await service.catalog.inspectCatalog(ADMIN, {
        inspect: { sources: ["headcount_plan"] },
      });
      assert.equal(
        (inspectedPlan.sources as { description?: string }[])[0]?.description,
        "按月与部门汇总的计划编制原子量。",
      );

      const analystWs = await service.catalog.discoverWorkspace(ANALYST_ALL, {
        include_instructions: false,
      });
      assert.ok(!analystWs.sources.some((s) => s.id === "headcount_plan"));
      assert.deepEqual(
        (await service.catalog.browseCatalog(ANALYST_ALL, { search: "原子量" })).sources,
        [],
      );
      assert.ok(!analystWs.certified_units.some((u) => u.id === "year_end_plan_fulfillment"));
      assert.ok(!analystWs.certified_units.some((u) => u.id === "headcount_plan_gap"));
      assert.ok(analystWs.official_views.some((u) => u.id === "org_health_snapshot"));
      const snapSource = analystWs.sources.find((s) => s.id === "employee_snapshot");
      assert.ok(snapSource);
      assert.ok(!snapSource.columns.some((c) => c.name === "employee_name"));
      assert.deepEqual(snapSource.org_hierarchy, ["organization_name", "department_name"]);
      assert.equal(snapSource.columns.find((c) => c.name === "department_id")?.hidden, true);
      assert.equal(snapSource.columns.find((c) => c.name === "department_id")?.groupable, false);
      assert.partialDeepStrictEqual(
        snapSource.columns.find((c) => c.name === "age"),
        {
          groupable: true,
          filterable: true,
          enumerable: false,
        },
      );
      assert.equal(snapSource.columns.find((c) => c.name === "department_name")?.display_order, 20);
      const info = await service.catalog.getLiveGovernanceInfo(ADMIN);
      assert.equal(
        info.catalog_sources?.find((s) => s.id === "headcount_plan")?.supports_drilldown,
        false,
      );
      assert.equal(
        info.catalog_sources?.find((s) => s.id === "employee_snapshot")?.supports_drilldown,
        true,
      );
      const analystInfo = await service.catalog.getLiveGovernanceInfo(ANALYST_ALL);
      assert.equal(analystInfo.catalog_sources, undefined);
      assert.ok(
        service.catalog
          .governance()
          .adminCatalogSources()
          .some((s) => s.id === "headcount_plan"),
      );

      // 2. Certified unit 1: active_headcount (point + 6-month vectorized trend)
      const hc = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.equal(hc.trust_badge, "certified");
      assert.equal(hc.primary_measure, "active_headcount");
      assert.equal(hasDrilldown(hc), true);
      const hcRows = plain(hc.rows).toSorted((a, b) =>
        String(a.organization_name).localeCompare(String(b.organization_name)),
      );
      assert.deepEqual(
        hcRows.map((r) => [r.organization_name, r.active_headcount]),
        [
          ["产品与技术事业部", 1078],
          ["企业职能中心", 270],
          ["客户解决方案事业部", 898],
        ],
      );

      // Dimensions polymorphism: empty group_by returns a single company-wide total reconciling with orgs.
      const hcTotal = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          clock: "2026-11",
          group_by: [],
        }),
      );
      assert.equal(hcTotal.rows.length, 1);
      assert.equal(plain(hcTotal.rows)[0]?.active_headcount, 2246);

      const planTotal = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["year_end_plan_fulfillment"],
          clock: "2026-11",
          group_by: [],
        }),
      );
      assert.equal(planTotal.rows.length, 1);
      assert.deepEqual(
        planTotal.columns.map((c) => c.key),
        ["fulfillment_rate"],
      );
      assert.ok(Number(plain(planTotal.rows)[0]?.fulfillment_rate) > 0.8);

      const trend = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
        }),
      );
      assert.deepEqual(trend.meta.clock_points, [
        "2026-06",
        "2026-07",
        "2026-08",
        "2026-09",
        "2026-10",
        "2026-11",
      ]);
      assert.equal(trend.rows.length, 18);

      const turnover = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["ytd_voluntary_turnover_rate"],
          clock: "2026-11",
          group_by: [],
        }),
      );
      assert.equal(turnover.trust_badge, "certified");
      assert.deepEqual(
        turnover.columns.map((c) => c.key),
        ["voluntary_turnover_rate"],
      );
      const [turnoverRow] = plain(turnover.rows);
      assert.ok(Math.abs(Number(turnoverRow?.voluntary_turnover_rate) - 210 / 2224.25) < 1e-9);
      const turnoverCard = await service.cards.getCrystalPayload(ADMIN, turnover.run_id);
      assert.equal(turnoverCard.reading.measures.length, 1);
      assert.deepEqual(
        Object.values(columnDefinition(turnoverCard, "voluntary_turnover_rate")!.reading.uses).map(
          (use) => use.unit_id,
        ),
        ["ytd_voluntary_leavers", "ytd_avg_headcount"],
      );

      const sweFork = ok(
        await defineAndQuery(
          service,
          ADMIN,
          await softwareTurnover(service, "软件工程职族 YTD 主动离职率"),
          "2026-11",
          [],
        ),
      );
      assert.equal(sweFork.trust_badge, "derived");
      const [sweChange] = sweFork.diffs!;
      assert.equal(sweChange?.diff.equivalence, "calculation");
      assert.equal(sweChange.diff.base.id, "ytd_voluntary_turnover_rate");
      assert.deepEqual(
        sweChange.diff.steps.flatMap(({ site, before }) => (before ? [] : [site.step])),
        ["base__population_software", "events__population_software"],
      );
      const [sweRow] = plain(sweFork.rows);
      assert.ok(Math.abs(Number(sweRow?.voluntary_turnover_rate) - 44 / 582) < 1e-9);
      const sweView = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: [
            { unit_id: "ytd_voluntary_leavers" },
            { unit_id: "ytd_avg_headcount" },
            { unit_id: "ytd_voluntary_turnover_rate" },
          ],
          group_by: [],
          filters: [{ column: "job_family_name", op: "eq", value: "软件工程" }],
          clock: "2026-11",
        }),
      );
      assert.equal(sweView.trust_badge, "certified");
      const [sweViewRow] = plain(sweView.rows);
      assert.equal(sweViewRow?.voluntary_leavers, 44);
      assert.equal(sweViewRow?.avg_headcount, 582);
      assert.ok(Math.abs(Number(sweViewRow?.voluntary_turnover_rate) - 44 / 582) < 1e-9);

      // 4. Certified unit 3: year_end_plan_fulfillment (2025-11 vs Dec 2025 & 2026-11 latest plan)
      const plan2025 = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["year_end_plan_fulfillment"],
          group_by: ["organization_name"],
          clock: "2025-11",
        }),
      );
      assert.equal(plan2025.trust_badge, "certified");
      assert.deepEqual(
        plan2025.columns.map((c) => c.key),
        ["organization_name", "fulfillment_rate"],
      );
      const ptPlan2025 = plain(plan2025.rows).find(
        (r) => r.organization_name === "产品与技术事业部",
      );
      assert.ok(Math.abs(Number(ptPlan2025?.fulfillment_rate) - 1048 / 1089) < 1e-9);

      const planLatest = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["year_end_plan_fulfillment"],
          group_by: ["organization_name"],
          clock: { kind: "latest" },
        }),
      );
      const ptPlanLatest = plain(planLatest.rows).find(
        (r) => r.organization_name === "产品与技术事业部",
      );
      assert.ok(Math.abs(Number(ptPlanLatest?.fulfillment_rate) - 1078 / 1158) < 1e-9);

      // 5. Certified unit 4: hire_cohort_retention (default 2024 + censored 2025 + org-scoped RLS)
      const cohort2024 = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["hire_cohort_retention"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.equal(cohort2024.trust_badge, "certified");
      assert.deepEqual(
        cohort2024.columns.map((c) => c.key),
        ["organization_name", "origin_org_retention_rate"],
      );
      const pt2024 = plain(cohort2024.rows).find((r) => r.organization_name === "产品与技术事业部");
      assert.ok(Math.abs(Number(pt2024?.origin_org_retention_rate) - 71 / 154) < 1e-9);
      assert.deepEqual(observationExclusions(cohort2024), []);

      const cohort2025 = ok(
        await service.queries.runAlgebraicQuery(
          ADMIN,
          { metrics: ["hire_cohort_retention"], group_by: ["organization_name"], clock: "2026-11" },
          { params: { hire_year: 2025 } },
        ),
      );
      assert.deepEqual(observationExclusions(cohort2025)[0]?.excluded, [
        { clock_label: "2026-11", count: 36 },
      ]);
      const pt2025 = plain(cohort2025.rows).find((r) => r.organization_name === "产品与技术事业部");
      assert.ok(Math.abs(Number(pt2025?.origin_org_retention_rate) - 91 / 220) < 1e-9);

      const scopedCohort = ok(
        await service.queries.runAlgebraicQuery(
          ANALYST_PRODUCT_TECH,
          { metrics: ["hire_cohort_retention"], group_by: ["organization_name"], clock: "2026-11" },
          { params: { hire_year: 2024 } },
        ),
      );
      assert.deepEqual(
        plain(scopedCohort.rows).map((r) => r.organization_name),
        ["产品与技术事业部"],
      );

      // 6. Certified unit 5: q12_engagement_overview
      const q12 = ok(
        await service.queries.runAlgebraicQuery(ANALYST_ALL, {
          from: "q12_engagement_overview",
          clock: "2026-11",
        }),
      );
      assert.equal(q12.trust_badge, "certified");
      assert.equal(hasDrilldown(q12), false);
      const ptQ12 = plain(q12.rows).find((r) => r.organization_name === "产品与技术事业部");
      assert.equal(ptQ12?.respondents, 808);
      assert.ok(Math.abs(Number(ptQ12?.q01_favorability) - 0.831683) < 0.0001);
      assert.ok(Math.abs(Number(ptQ12?.q12_favorability) - 0.784653) < 0.0001);

      // 7. Static rejection: avg(q01_score) violates ordinal additivity
      const badOrdinal = await defineAndQuery(
        service,
        ADMIN,
        {
          title: "非法均值：Q01 序数评分平均",
          steps: [
            {
              id: "bad_avg",
              op: "survey_summarize",
              source: "q12_survey",
              time: "latest_on_or_before(clock)",
              by: ["organization_name"],
              measures: { q01_avg: { op: "avg", column: "q01_score" } },
            },
          ],
        },
        "2026-11",
      );
      assert.ok(codes(badOrdinal).includes("ADDITIVITY_VIOLATION"), JSON.stringify(badOrdinal));

      // 8. Static rejection: headcount_plan requires headcount_plan pack authorization
      const blockedCertified = await service.queries.runAlgebraicQuery(ANALYST_ALL, {
        metrics: ["year_end_plan_fulfillment"],
        clock: "2026-11",
      });
      assert.ok(
        codes(blockedCertified).includes("ACCESS_UNAUTHORIZED"),
        JSON.stringify(blockedCertified),
      );

      const blockedPlanScan = await defineAndQuery(
        service,
        ANALYST_ALL,
        {
          title: "未授权编制计划查询",
          steps: [
            { id: "p", op: "scan", source: "headcount_plan", time: "at(clock)" },
            {
              id: "agg",
              op: "aggregate",
              from: "p",
              by: ["organization_name"],
              measures: { planned: { op: "sum", column: "planned_headcount" } },
            },
          ],
        },
        "2026-11",
      );
      assert.ok(
        codes(blockedPlanScan).includes("ACCESS_UNAUTHORIZED"),
        JSON.stringify(blockedPlanScan),
      );

      // 9. Controlled drilldown: succeeds for PII-authorized viewer, rejects unauthorized PII
      const piiRun = ok(
        await service.queries.runAlgebraicQuery(DETAIL_ANALYST, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.equal(hasDrilldown(piiRun), true);
      const drillPage = await service.drilldown.inspectRecords(DETAIL_ANALYST, {
        run_id: piiRun.run_id,
        measure: "active_headcount",
        row: piiRun.rows.findIndex((r) => r.organization_name?.value === "产品与技术事业部"),
        limit: 5,
      });
      assert.equal(drillPage.total_matched, 1078);
      assert.equal(drillPage.rows.length, 5);
      assert.equal(drillPage.has_more, true);
      assert.ok(drillPage.columns.some((c) => c.key === "employee_name"));
      assert.ok(drillPage.rows.every((r) => typeof r.employee_name === "string"));

      // An ordered column filters and sorts by its declared order, never as text.
      const levels = ["初级", "中级", "高级", "专家", "管理"];
      const fromLevel = (value: string) =>
        service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          clock: "2026-11",
          group_by: ["job_level_band"],
          filters: [{ column: "job_level_band", op: "gte", value }],
        });
      assert.deepEqual(
        plain(ok(await fromLevel("中级")).rows).map((r) => r.job_level_band),
        levels.slice(1),
      );
      assert.deepEqual(codes(await fromLevel("顾问")), ["DOMAIN_VIOLATION"]);
      const drilledLevels = async (sort_dir: "asc" | "desc") => {
        const seen: unknown[] = [];
        for (let offset = 0; offset < drillPage.total_matched; offset += 100) {
          const page = await service.drilldown.inspectRecords(DETAIL_ANALYST, {
            run_id: piiRun.run_id,
            measure: "active_headcount",
            row: piiRun.rows.findIndex((r) => r.organization_name?.value === "产品与技术事业部"),
            sort_by: "job_level_band",
            sort_dir,
            offset,
            limit: 100,
          });
          for (const row of page.rows)
            if (row.job_level_band !== seen.at(-1)) seen.push(row.job_level_band);
        }
        return seen;
      };
      assert.deepEqual(await drilledLevels("asc"), levels);
      assert.deepEqual(await drilledLevels("desc"), levels.toReversed());

      // A cell opens the very records it counts: 9 voluntary leavers, not all 14 leavers.
      const recordsOf = async (metric: string, organization_name: string) => {
        const run = ok(
          await service.queries.runAlgebraicQuery(ADMIN, {
            metrics: [metric],
            group_by: ["organization_name"],
            clock: "2026-11",
          }),
        );
        return service.drilldown.inspectRecords(ADMIN, {
          run_id: run.run_id,
          measure: run.columns.find((c) => c.drilldown)!.key,
          row: run.rows.findIndex((r) => r.organization_name?.value === organization_name),
        });
      };
      const leavers = await recordsOf("monthly_leavers", "客户解决方案事业部");
      const voluntary = await recordsOf("monthly_voluntary_leavers", "客户解决方案事业部");
      assert.equal(leavers.total_matched, 14);
      assert.equal(voluntary.total_matched, 9);
      assert.equal(voluntary.rows.length, 9);
      assert.ok(voluntary.rows.every((r) => r.leave_type === "主动离职"));
      for (const key of ["department_id", "department_id_path"]) {
        assert.ok(voluntary.columns.every((c) => c.key !== key));
        assert.ok(voluntary.rows.every((r) => !(key in r)));
      }
      assert.deepEqual(
        voluntary.columns
          .filter((c) => c.recommended)
          .map((c) => c.key)
          .sort(),
        ["department_name", "employee_name", "leave_type", "organization_name", "record_date"],
      );
      // The attrition cohort lists each new hire once, however often they later left.
      const newHires = await recordsOf("new_hire_90d_attrition", "客户解决方案事业部");
      assert.equal(newHires.total_matched, 226);
      assert.equal(newHires.kind, "denominator");
      const retained = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["hire_cohort_retention"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.equal(hasDrilldown(retained), false);
      assert.equal(
        retained.columns.find((c) => c.role === "measure")?.records_unavailable,
        "unsupported",
      );

      const noPiiRun = ok(
        await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.equal(hasDrilldown(noPiiRun), false);
      await assert.rejects(
        service.drilldown.inspectRecords(ANALYST_PRODUCT_TECH, {
          run_id: noPiiRun.run_id,
          measure: "active_headcount",
          row: noPiiRun.rows.findIndex((r) => r.organization_name?.value === "产品与技术事业部"),
        }),
        (err: unknown) =>
          err instanceof KernelRequestError &&
          err.status === 403 &&
          err.code === "PII_UNAUTHORIZED",
      );

      // 10. survey_summarize count(q01_score) matches bare count without over-suppressing n >= 5 cells
      const q12ColCount = ok(
        await defineAndQuery(
          service,
          ANALYST_ALL,
          {
            title: "企业职能中心 Q01 认同度（带列名计数）",
            steps: [
              {
                id: "s",
                op: "survey_summarize",
                source: "q12_survey",
                time: "latest_on_or_before(clock)",
                where: "organization_name = '企业职能中心'",
                by: ["department_name", "job_level_band"],
                measures: {
                  respondents: { op: "count", column: "q01_score" },
                  favorability: {
                    op: "safe_ratio",
                    numerator: {
                      op: "count",
                      column: "q01_score",
                      where: "q01_score >= 4 AND q01_score <= 5",
                    },
                    denominator: { op: "count", column: "q01_score" },
                  },
                },
              },
            ],
          },
          "2026-11",
        ),
      );
      const q12Rows = plain(q12ColCount.rows);
      const hrExpert = q12Rows.find(
        (r) => r.department_name === "人力资源" && r.job_level_band === "专家",
      );
      const legalSenior = q12Rows.find(
        (r) => r.department_name === "法务合规" && r.job_level_band === "高级",
      );
      assert.equal(Number(hrExpert?.respondents), 5);
      assert.ok(Math.abs(Number(hrExpert?.favorability) - 0.8) < 1e-9);
      assert.equal(Number(legalSenior?.respondents), 5);
      assert.ok(Math.abs(Number(legalSenior?.favorability) - 0.8) < 1e-9);
      assert.equal(q12ColCount.meta.suppressed_cell_count, 12);

      const forkedQ12 = ok(
        await defineAndQuery(service, ANALYST_ALL, await surveySubset(service, true), "2026-11"),
      );
      assert.equal(forkedQ12.trust_badge, "derived");
      assert.deepEqual(forkedQ12.diffs?.[0]?.diff.changes.map((c) => c.part).toSorted(), [
        "grouping",
        "rows",
      ]);
      assert.equal(forkedQ12.meta.suppressed_cell_count, 6);

      // 12. serveKernelMcp works out-of-the-box: tools/list schemas, visibility_note, and steering dispositions
      const mcpCall = (p: Principal, method: string, params: Record<string, unknown>) =>
        serveKernelMcp(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          }),
          p,
          { kernel: service },
          false,
          webDir,
        );

      assert.ok(
        (await service.catalog.browseCatalog(ADMIN)).personal_metrics?.some(
          (m) => m.id === sweFork.view_spec.metrics[0]!.unit_id,
        ),
      );
      const listResp = await mcpCall(ADMIN, "tools/list", {});
      assert.equal(listResp.status, 200);
      const listBody = await listResp.text();
      assert.ok(listBody.includes('"row_where"'));
      assert.ok(listBody.includes('"expect"'));
      assert.ok(listBody.includes('"trailing"'));

      const discoverResp = await mcpCall(ANALYST_ALL, "tools/call", {
        name: "catalog",
        arguments: {},
      });
      assert.equal(discoverResp.status, 200);
      const discoverBody = await discoverResp.text();
      assert.ok(discoverBody.includes("active_headcount"));
      assert.ok(discoverBody.includes("q12_engagement_overview"));
      assert.ok(discoverBody.includes("visibility_note"));

      const ordinalResp = await mcpCall(ANALYST_ALL, "tools/call", {
        name: "define_metric",
        arguments: {
          title: "bad avg",
          steps: [
            {
              id: "s",
              op: "survey_summarize",
              source: "q12_survey",
              time: "latest_on_or_before(clock)",
              by: ["organization_name"],
              measures: { avg_q1: { op: "avg", column: "q01_score" } },
            },
          ],
        },
      });
      const ordinalBody = await ordinalResp.text();
      assert.ok(ordinalBody.includes("ADDITIVITY_VIOLATION"));
      assert.ok(ordinalBody.includes("ask_user"));
      assert.doesNotMatch(ordinalBody, /直接改用|高分认同度|retry_with_fix/);

      // Terminal access error steers stop_and_explain
      const sensResp = await mcpCall(ANALYST_ALL, "tools/call", {
        name: "define_metric",
        arguments: {
          title: "blocked plan",
          steps: [{ id: "p", op: "scan", source: "headcount_plan", time: "at(clock)" }],
        },
      });
      const sensBody = await sensResp.text();
      assert.ok(sensBody.includes("ACCESS_UNAUTHORIZED"));
      assert.ok(sensBody.includes("stop_and_explain"));

      // 13. Tokenized catalog search, empty_result_note, and JSON-string relative_clock
      const multiToken = await service.catalog.discoverWorkspace(ANALYST_ALL, {
        search: "在职人数 全职当量 FTE 事业部",
        include_instructions: false,
      });
      assert.ok(multiToken.certified_units.some((u) => u.id === "active_headcount"));
      const fallbackOr = await service.catalog.discoverWorkspace(ANALYST_ALL, {
        search: "在职人数 组织 FTE",
        include_instructions: false,
      });
      assert.ok(fallbackOr.certified_units.some((u) => u.id === "active_headcount"));

      const emptyRun = ok(
        await defineAndQuery(service, ANALYST_ALL, await surveySubset(service, false), "2026-11"),
      );
      assert.equal(formatQueryForAgent(emptyRun).total_rows, 0);
      assert.ok(formatQueryForAgent(emptyRun).empty_result_note?.includes("0 行"));

      const hcRun = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          clock: "2026-11",
        }),
      );
      const savedRel = await service.views.saveArtifact(ADMIN, {
        run_id: hcRun.run_id,
        title: "相对时钟字符串容错制品",
        clock_mode: "relative",
        relative_clock: '{"kind":"latest"}',
      });
      assert.ok(savedRel.clock_pin.mode === "relative");
    }),
);

test(
  "app-only card fast paths on demo data: capsule rerun, 6-month trend, live RLS, official baseline and CSV",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const card = (result: Awaited<ReturnType<KernelService["queries"]["rerunCard"]>>) => {
        assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
        return result.payload;
      };
      const hc = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      const trend = card(
        await service.queries.rerunCard(ADMIN, {
          run_id: hc.run_id,
          clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
        }),
      );
      assert.deepEqual(trend.meta.clock_points, [
        "2026-06",
        "2026-07",
        "2026-08",
        "2026-09",
        "2026-10",
        "2026-11",
      ]);
      assert.equal(trend.rows.length, 18);
      assert.deepEqual(
        plain(trend.rows)
          .filter((r) => Object.values(r).includes("2026-11"))
          .map((r) => [r.organization_name, r.active_headcount])
          .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
        [
          ["产品与技术事业部", 1078],
          ["企业职能中心", 270],
          ["客户解决方案事业部", 898],
        ],
      );

      const scoped = ok(
        await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      const scopedTrend = card(
        await service.queries.rerunCard(ANALYST_PRODUCT_TECH, {
          run_id: scoped.run_id,
          clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
        }),
      );
      assert.equal(scopedTrend.rows.length, 6);
      assert.ok(plain(scopedTrend.rows).every((r) => r.organization_name === "产品与技术事业部"));
      await assert.rejects(
        service.queries.rerunCard(ANALYST_ALL, { run_id: hc.run_id }),
        (err: unknown) => err instanceof KernelRequestError && err.status === 404,
      );

      const cohort = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["hire_cohort_retention"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      const cohort2025 = card(
        await service.queries.rerunCard(ADMIN, {
          run_id: cohort.run_id,
          params: { hire_year: 2025 },
        }),
      );
      assert.equal(cohort2025.view_spec.metrics[0]?.params?.hire_year, 2025);
      assert.ok(
        Math.abs(
          Number(
            plain(cohort2025.rows).find((r) => r.organization_name === "产品与技术事业部")
              ?.origin_org_retention_rate,
          ) -
            91 / 220,
        ) < 1e-9,
      );
      assert.deepEqual(observationExclusions(cohort2025)[0]?.excluded, [
        { clock_label: "2026-11", count: 36 },
      ]);

      const plan = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["year_end_plan_fulfillment"],
          clock: "2026-11",
        }),
      );
      const demoted: Principal = { ...ADMIN, role: "user", packIds: [DEMO_PACK_IDS.coreHr] };
      const blocked = await service.queries.rerunCard(demoted, {
        run_id: plan.run_id,
        clock: "2026-10",
      });
      assert.ok(!blocked.ok);
      assert.ok(blocked.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));

      const sweFork = ok(
        await defineAndQuery(
          service,
          ADMIN,
          await softwareTurnover(service, "软件工程职族 YTD 主动离职率"),
          "2026-11",
          [],
        ),
      );
      const comparison = await service.queries.compareBaseline(ADMIN, { run_id: sweFork.run_id });
      assert.deepEqual(comparison.parent, {
        id: "ytd_voluntary_turnover_rate",
        version: "1",
        title: "年初至今主动离职率",
      });
      assert.equal(comparison.comparison.suppressed_delta_count, 0);
      const delta = new Map(comparison.comparison.deltas.map((d) => [d.measure_key, d]));
      assert.equal(delta.size, 1);
      const rate = delta.get("voluntary_turnover_rate");
      assert.equal(rate?.quantity, "rate");
      assert.ok(Math.abs(Number(rate?.reference_value) - 210 / 2224.25) < 1e-12);
      assert.ok(Math.abs(Number(rate?.current_value) - 44 / 582) < 1e-12);
      assert.ok(Math.abs(Number(rate?.diff) - (44 / 582 - 210 / 2224.25)) < 1e-12);

      const q12Fork = ok(
        await defineAndQuery(service, ANALYST_ALL, await surveySubset(service, true), "2026-11"),
      );
      const csv = await service.queries.exportCsv(ANALYST_ALL, { run_id: q12Fork.run_id });
      assert.ok(csv.content.startsWith("﻿"));
      assert.equal(csv.row_count, q12Fork.rows.length);
      assert.equal(csv.content.split("—").length - 1, q12Fork.meta.suppressed_cell_count);
    }),
);

test(
  "KernelService runs all certified demo units with every assertion, derivations and trends on new units, and governs the new survey source",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      // 1. Every declared assertion of every unit through query
      const dir = join(DEMO_KERNEL_DIR, "units");
      const units = await Promise.all(
        (await readdir(dir))
          .toSorted()
          .map(async (f) => compileHybridUnit(parseYaml(await readFile(join(dir, f), "utf8")))),
      );
      assert.deepEqual(units.map((u) => u.id).toSorted(), DEMO_UNIT_IDS);
      let checked = 0;
      for (const unit of units)
        for (const a of unit.assertions ?? []) {
          const run = ok(
            await service.queries.runAlgebraicQuery(
              ADMIN,
              { metrics: [unit.id], clock: a.clock, group_by: a.group_by },
              { params: a.params },
            ),
          );
          assert.equal(run.trust_badge, "certified");
          const row = plain(run.rows).find((r) =>
            Object.entries(a.row_where ?? {}).every(([k, v]) => r[k] === v),
          );
          const actual = Number(row?.[a.column]);
          assert.ok(
            Math.abs(actual - a.expect) <= (a.tolerance ?? 1e-9),
            `${unit.id}.${a.id}: expected ${a.expect}, got ${actual}`,
          );
          checked++;
        }
      assert.equal(checked, 38);

      const sweByOrg = ok(
        await defineAndQuery(
          service,
          ADMIN,
          await softwareTurnover(service, "软件工程职族 YTD 主动离职率（按组织）"),
          "2026-11",
          ["organization_name"],
        ),
      );
      assert.equal(sweByOrg.trust_badge, "derived");
      assert.equal(sweByOrg.diffs?.[0]?.diff.equivalence, "calculation");
      const sweRows = plain(sweByOrg.rows);
      assert.equal(sweRows.length, 1);
      assert.equal(sweRows[0]?.organization_name, "产品与技术事业部");
      assert.ok(Math.abs(Number(sweRows[0]?.voluntary_turnover_rate) - 44 / 582) < 1e-9);
      const sweViewByOrg = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: [
            { unit_id: "ytd_voluntary_leavers" },
            { unit_id: "ytd_avg_headcount" },
            { unit_id: "ytd_voluntary_turnover_rate" },
          ],
          group_by: ["organization_name"],
          filters: [{ column: "job_family_name", op: "eq", value: "软件工程" }],
          clock: "2026-11",
        }),
      );
      const sweViewRows = plain(sweViewByOrg.rows);
      const total = (key: string) => sweViewRows.reduce((sum, r) => sum + Number(r[key] ?? 0), 0);
      assert.equal(total("voluntary_leavers"), 44);
      assert.ok(Math.abs(total("avg_headcount") - 582) < 1e-9);
      const baseline = await service.queries.compareBaseline(ADMIN, { run_id: sweByOrg.run_id });
      assert.equal(baseline.parent.id, "ytd_voluntary_turnover_rate");
      assert.ok(
        baseline.comparison.deltas.some((d) => d.measure_key === "voluntary_turnover_rate"),
      );

      // 3. monthly_workforce_flow 6-month trend matches monthly hire and leave event counts
      const flow = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          from: "monthly_workforce_flow",
          clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
        }),
      );
      assert.equal(flow.rows.length, 18);
      const perMonth = (key: string) =>
        flow.meta.clock_points.map((p) =>
          plain(flow.rows)
            .filter((r) => Object.values(r).includes(p))
            .reduce((sum, r) => sum + Number(r[key]), 0),
        );
      assert.deepEqual(perMonth("hire_count"), [25, 31, 29, 37, 28, 32]);
      assert.deepEqual(perMonth("leaver_count"), [24, 24, 25, 28, 27, 27]);
      // Each column of the view leads back to the metric as its author wrote it, not to the steps
      // that put the view together.
      const inspected = async (measure?: string) => {
        const inspect = { run_id: flow.run_id, ...(measure && { measure }) };
        const { run } = await service.catalog.inspectCatalog(ADMIN, { inspect });
        return run as { recipe?: CanonicalHybridUnit };
      };
      assert.equal("recipe" in (await inspected()), false);
      for (const [measure, id] of [
        ["net_change", "monthly_net_change"],
        ["month_end_headcount", "active_headcount"],
      ] as const) {
        const authored = units.find((u) => u.id === id)!;
        assert.deepEqual(
          (await inspected(measure)).recipe,
          formatHybridUnit(authored, { include_assertions: false }),
        );
        assert.equal(columnDefinition(flow, measure)?.unit_id, id);
      }
      assert.equal((await inspected("net_change")).recipe?.steps.length, 5);

      // 4. workforce_structure_by_level: exact business order via ordered_values + trend shares sum to one
      const levelsPoint = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          from: "workforce_structure_by_level",
          clock: "2026-11",
        }),
      );
      assert.deepEqual(
        plain(levelsPoint.rows).map((r) => r.job_level_band),
        ["初级", "中级", "高级", "专家", "管理"],
      );
      assert.deepEqual(
        levelsPoint.columns.find((c) => c.key === "job_level_band")?.ordered_values,
        ["初级", "中级", "高级", "专家", "管理"],
      );
      const levels = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          from: "workforce_structure_by_level",
          clock: { kind: "range", from: "2026-10", to: "2026-11", grain: "month" },
        }),
      );
      assert.equal(levels.rows.length, 10);
      for (const p of levels.meta.clock_points) {
        const share = plain(levels.rows)
          .filter((r) => Object.values(r).includes(p))
          .reduce((sum, r) => sum + Number(r.headcount_share), 0);
        assert.ok(Math.abs(share - 1) < 1e-9, `${p}: ${share}`);
      }

      // 5. new_hire_90d_attrition right-censors immature 2026 hires through a capsule rerun
      const attrition = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["new_hire_90d_attrition"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      assert.deepEqual(
        attrition.columns.map((c) => c.key),
        ["organization_name", "attrition_90d_rate"],
      );
      assert.ok(
        Math.abs(
          Number(
            plain(attrition.rows).find((r) => r.organization_name === "产品与技术事业部")
              ?.attrition_90d_rate,
          ) -
            46 / 234,
        ) < 1e-9,
      );
      assert.deepEqual(observationExclusions(attrition), []);
      const rerun = await service.queries.rerunCard(ADMIN, {
        run_id: attrition.run_id,
        params: { hire_year: 2026 },
      });
      assert.ok(rerun.ok, JSON.stringify(!rerun.ok && rerun.diagnostics));
      assert.equal(observationExclusions(rerun.payload)[0]?.excluded[0]?.count, 93);
      assert.ok(
        Math.abs(
          Number(
            plain(rerun.payload.rows).find((r) => r.organization_name === "客户解决方案事业部")
              ?.attrition_90d_rate,
          ) -
            36 / 110,
        ) < 1e-9,
      );

      // 6. headcount_plan_gap is gated by headcount_plan pack and vectorizes over months for authorized users
      const blockedGap = await service.queries.runAlgebraicQuery(ANALYST_ALL, {
        metrics: ["headcount_plan_gap"],
        clock: "2026-11",
      });
      assert.ok(codes(blockedGap).includes("ACCESS_UNAUTHORIZED"));
      const gapTrend = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["headcount_plan_gap"],
          group_by: ["organization_name", "department_id"],
          clock: { kind: "range", from: "2026-10", to: "2026-11", grain: "month" },
        }),
      );
      assert.equal(gapTrend.rows.length, 24);

      // 7. org_health_snapshot combines seven certified metrics under the viewer's row scope
      const health = ok(
        await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, {
          from: "org_health_snapshot",
          clock: "2026-11",
        }),
      );
      assert.equal(hasDrilldown(health), false);
      const [ptHealth, ...others] = plain(health.rows);
      assert.equal(others.length, 0);
      assert.equal(ptHealth?.organization_name, "产品与技术事业部");
      assert.equal(ptHealth?.active_headcount, 1078);
      assert.equal(ptHealth?.respondents, 808);
      assert.ok(Math.abs(Number(ptHealth?.voluntary_turnover_rate) - 81 / (6391 / 6)) < 1e-9);

      // 8. q12_participation: column counts work, small slices are suppressed, answers stay unsliceable
      const participation = ok(
        await defineAndQuery(
          service,
          ANALYST_ALL,
          {
            title: "企业职能中心 Q12 应答率（部门 × 职级）",
            steps: [
              {
                id: "s",
                op: "survey_summarize",
                source: "q12_participation",
                time: "latest_on_or_before(clock)",
                where: "organization_name = '企业职能中心'",
                by: ["department_name", "job_level_band"],
                measures: {
                  invited: { op: "count", column: "responded_flag" },
                  responded: {
                    op: "count",
                    column: "responded_flag",
                    where: "responded_flag = 1",
                  },
                  response_rate: {
                    op: "safe_ratio",
                    numerator: {
                      op: "count",
                      column: "responded_flag",
                      where: "responded_flag = 1",
                    },
                    denominator: { op: "count", column: "responded_flag" },
                  },
                },
              },
            ],
          },
          "2026-11",
        ),
      );
      assert.equal(hasDrilldown(participation), false);
      const slices = plain(participation.rows);
      assert.equal(slices.length, 20);
      const hrExpert = slices.find(
        (r) => r.department_name === "人力资源" && r.job_level_band === "专家",
      );
      assert.equal(hrExpert?.invited, 6);
      assert.equal(hrExpert?.responded, 5);
      const itManager = slices.find(
        (r) => r.department_name === "信息技术" && r.job_level_band === "管理",
      );
      assert.equal(itManager?.invited, null);
      assert.equal(participation.meta.suppressed_cell_count, 12);

      const answerFilter = await defineAndQuery(
        service,
        ANALYST_ALL,
        {
          title: "非法筛选：按是否作答切片",
          steps: [
            {
              id: "s",
              op: "survey_summarize",
              source: "q12_participation",
              time: "latest_on_or_before(clock)",
              where: "responded_flag = 1",
              by: ["organization_name"],
              measures: { n: { op: "count" } },
            },
          ],
        },
        "2026-11",
      );
      assert.ok(codes(answerFilter).includes("STRICT_ANONYMOUS_FILTER_FORBIDDEN"));
      const answerGroup = await defineAndQuery(
        service,
        ANALYST_ALL,
        {
          title: "非法分组：按是否作答分组",
          steps: [
            {
              id: "s",
              op: "survey_summarize",
              source: "q12_participation",
              time: "latest_on_or_before(clock)",
              by: ["responded_flag"],
              measures: { n: { op: "count" } },
            },
          ],
        },
        "2026-11",
      );
      assert.ok(codes(answerGroup).includes("STRICT_ANONYMOUS_GROUP_FORBIDDEN"));
    }),
);

test(
  "views preserve certification, isolate restricted presets, rerun slices and pin every dependency on boards",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards, db }) => {
      const admin = await service.catalog.discoverWorkspace(ADMIN);
      assert.equal(admin.official_views.length, 6);
      assert.ok(admin.certified_units.every((u) => u.domain && u.primary_measure));
      assert.deepEqual(
        (await service.catalog.discoverWorkspace(ADMIN, { search: "组织健康" })).official_views.map(
          (v) => v.id,
        ),
        ["org_health_snapshot"],
      );
      for (const principal of [ANALYST_ALL, { ...ANALYST_ALL, role: "admin" as const }]) {
        const views = await service.catalog.listOfficialViews(principal);
        assert.equal(views.length, 5);
        assert.ok(!views.some((v) => v.id === "headcount_plan_overview"));
        await assert.rejects(
          service.queries.runAlgebraicQuery(principal, { from: "headcount_plan_overview" }),
          (e) => e instanceof KernelRequestError && e.code === "NOT_FOUND",
        );
        assert.equal(
          (await service.queries.runAlgebraicQuery(principal, { metrics: ["planned_headcount"] }))
            .ok,
          false,
        );
      }
      const first = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          clock: "2026-11",
        }),
      );
      const filters = [{ column: "organization_name", op: "eq", value: "产品与技术事业部" }];
      const sliced = await service.queries.rerunCard(ADMIN, {
        run_id: first.run_id,
        group_by: [],
        filters,
      });
      assert.ok(sliced.ok);
      assert.equal(sliced.payload.trust_badge, "certified");
      assert.equal(sliced.payload.rows[0]?.active_headcount?.value, 1078);
      assert.deepEqual(sliced.payload.run_facts.view_filters, [
        { title: "事业部（一级组织）", filter: filters[0] },
      ]);
      const run = ok(
        await service.queries.runAlgebraicQuery(
          ADMIN,
          JSON.stringify({
            metrics: [{ unit_id: "active_fte" }, { unit_id: "active_headcount", as: "people" }],
            filters,
            group_by: ["organization_name"],
          }),
          { title: "规模" },
        ),
      );
      assert.equal(run.trust_badge, "certified");
      assert.equal(run.rows[0]?.people?.value, 1078);
      assert.equal(run.title, "规模");
      const stringSlice = ok(
        await service.queries.rerunCard(ADMIN, {
          run_id: run.run_id,
          group_by: '["organization_name"]',
          filters: JSON.stringify(filters),
        }),
      );
      assert.deepEqual(stringSlice.rows, run.rows);
      const again = await service.queries.rerunCard(ADMIN, {
        run_id: run.run_id,
        filters: [],
        group_by: ["job_level_band"],
        clock: "2026-10",
      });
      assert.ok(again.ok);
      assert.equal(again.payload.rows.length, 5);
      assert.equal(again.payload.trust_badge, "certified");
      const saved = await service.views.saveArtifact(ADMIN, {
        run_id: run.run_id,
        visibility: "shared",
      });
      assert.deepEqual(
        saved.logic_pin.metrics.map((m) => [m.unit_id, m.version, m.title]),
        [
          ["active_fte", "1", "在职 FTE"],
          ["active_headcount", "1", "在职人数"],
        ],
      );
      assert.deepEqual(
        saved.view_spec?.metrics.map((m) => m.version),
        ["1", "1"],
      );
      assert.equal(
        (
          db.prepare("select count(*) as n from kernel_unit where space='certified'").get() as {
            n: number;
          }
        ).n,
        0,
      );
      const custom = ok(
        await service.queries.runAlgebraicQuery(
          ANALYST_ALL,
          { from: saved.id, filters: [], group_by: [] },
          { title: "全司" },
        ),
      );
      assert.equal(custom.title, "全司");
      assert.equal(custom.rows[0]?.people?.value, 2246);
      const board = await boards.create(ADMIN, {
        title: "规模看板",
        tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
      });
      const tile = { board_id: board.id, tile_id: board.tiles[0]!.id };
      const { key: people } = first.reading.measures[0]!;
      const original = compileHybridUnit(
        (await service.queries.metricRecipe(ADMIN, { run_id: first.run_id, measure: people }))
          .recipe,
      );
      const next: typeof original = {
        ...original,
        version: "2",
        nodes: original.nodes.map((n) =>
          n.op === "aggregate"
            ? {
                ...n,
                measures: {
                  active_headcount: {
                    op: "count",
                    title: "在职人数",
                    where: { kind: "lit", value: false },
                  },
                },
              }
            : n,
        ),
      };
      db.prepare(
        "INSERT INTO kernel_unit(id,version,space,status,owner_id,title,unit_json) VALUES(?,?,'certified','certified',?,?,?)",
      ).run(next.id, next.version, ADMIN.userId, next.title, JSON.stringify(next));
      const drift = (await service.views.getArtifact(ADMIN, saved.id)).drift;
      assert.ok("logic" in drift && drift.logic.status === "drifted");
      assert.equal((await boards.runTile(ADMIN, tile)).payload.rows[0]?.people?.value, 1078);
      const comparison = await boards.compareTileDrift(ADMIN, tile);
      assert.equal(comparison.comparison.diffs?.[0]?.diff.equivalence, "calculation");
      assert.equal(comparison.latest.rows[0]?.people?.value, 0);
      const upgrade = await boards.upgradeTilePin(ADMIN, { ...tile, target: "logic" });
      assert.deepEqual(
        upgrade.artifact.logic_pin.metrics.map((m) => m.version),
        ["1", "2"],
      );
      assert.deepEqual(
        upgrade.artifact.view_spec?.metrics.map((m) => m.version),
        ["1", "2"],
      );
      assert.equal((await boards.runTile(ADMIN, tile)).payload.rows[0]?.people?.value, 0);
      assert.equal(
        (
          db.prepare("select count(*) as n from kernel_unit where space='certified'").get() as {
            n: number;
          }
        ).n,
        1,
      );
    }),
);

test(
  "shared views bind personal metrics only for authorized replay and hide plan metadata",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const plan = ok(
        await service.queries.runAlgebraicQuery(ADMIN, { from: "headcount_plan_overview" }),
      );
      const restricted = await service.views.saveArtifact(ADMIN, {
        run_id: plan.run_id,
        visibility: "shared",
      });
      const ws = await service.catalog.discoverWorkspace(ANALYST_ALL);
      assert.doesNotMatch(JSON.stringify(ws), /headcount_plan_overview/);
      assert.ok(!ws.artifacts.some((a) => a.id === restricted.id));
      const derived = ok(
        await defineAndQuery(service, ADMIN, await midLevelHeadcount(service), "2026-11"),
      );
      const personal = await service.views.saveArtifact(ADMIN, { run_id: derived.run_id });
      const metrics = [
        { unit_id: personal.logic_pin.metrics[0]!.unit_id, as: "subset" },
        { unit_id: "active_headcount" },
      ];
      const view = ok(await service.queries.runAlgebraicQuery(ADMIN, { metrics }));
      assert.equal(view.trust_badge, "derived");
      const shared = await service.views.saveArtifact(ADMIN, {
        run_id: view.run_id,
        visibility: "shared",
      });
      const replay = await service.queries.runArtifactCard(ANALYST_PRODUCT_TECH, {
        artifact_id: shared.id,
      });
      assert.ok(replay.ok);
      assert.equal(replay.payload.rows.length, 1);
      const replayed = await service.cards.getCrystalPayload(
        ANALYST_PRODUCT_TECH,
        replay.payload.run_id,
      );
      assert.equal(replayed.diffs?.[0]?.diff.equivalence, "calculation");
      const copied = await service.views.saveArtifact(ANALYST_PRODUCT_TECH, {
        run_id: replay.payload.run_id,
      });
      assert.notEqual(copied.view_spec.metrics[0]?.unit_id, personal.logic_pin.metrics[0]!.unit_id);
      assert.ok(
        (await service.queries.runArtifactCard(ANALYST_PRODUCT_TECH, { artifact_id: copied.id }))
          .ok,
      );
      const rerun = await service.queries.rerunCard(ANALYST_PRODUCT_TECH, {
        run_id: replay.payload.run_id,
        clock: "2026-10",
      });
      assert.ok(rerun.ok);
      assert.equal(
        (await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, { metrics })).ok,
        false,
      );
      const cohort = ok(
        await service.queries.runAlgebraicQuery(
          ADMIN,
          { metrics: [{ unit_id: "new_hire_90d_attrition" }] },
          { params: { hire_year: 2025 } },
        ),
      );
      const changed = await service.queries.rerunCard(ADMIN, {
        run_id: cohort.run_id,
        params: { hire_year: 2026 },
      });
      assert.ok(changed.ok);
      assert.equal(changed.payload.view_spec?.metrics[0]?.params?.hire_year, 2026);
    }),
);

test(
  "rerunCard org_scope narrows and clears within the caller grant and listDimensionValues stays governed",
  { skip: !HAS_DEMO_DATA, timeout: 60_000 },
  () =>
    withDemoService(async ({ service }) => {
      // Admin narrows active_headcount through the view's org_scope, then clears it.
      const narrowed = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
          org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"] }],
        }),
      );
      assert.deepEqual(narrowed.view_spec.org_scope, [
        { kind: "scoped", organizations: ["产品与技术事业部"] },
      ]);
      assert.equal(narrowed.rows.length, 1);
      assert.equal(narrowed.rows[0]?.organization_name?.value, "产品与技术事业部");

      // A rerun that leaves org_scope alone keeps the view's narrowing.
      const kept = await service.queries.rerunCard(ADMIN, {
        run_id: narrowed.run_id,
        clock: "2026-10",
      });
      assert.ok(kept.ok);
      assert.equal(kept.payload.rows.length, 1);

      // org_scope: null clears the view's narrowing back to the caller's whole grant.
      const reset = await service.queries.rerunCard(ADMIN, {
        run_id: narrowed.run_id,
        org_scope: null,
      });
      assert.ok(reset.ok);
      assert.equal(reset.payload.rows.length, 3);
      assert.equal(reset.payload.view_spec.org_scope, undefined);

      // Clearing a view's scope never widens a scoped viewer beyond their own grant.
      const viewerRun = ok(
        await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock: "2026-11",
        }),
      );
      const viewerReset = await service.queries.rerunCard(ANALYST_PRODUCT_TECH, {
        run_id: viewerRun.run_id,
        org_scope: null,
      });
      assert.ok(viewerReset.ok);
      assert.equal(viewerReset.payload.rows.length, 1);
      assert.equal(viewerReset.payload.rows[0]?.organization_name?.value, "产品与技术事业部");

      // Governed dimension candidate values: ordered_values, RLS, PII fail-closed, strict_anonymous safe_slice.
      const values = async (p: Principal, input: { source_ids: string[]; column: string }) =>
        (await service.queries.listDimensionValues(p, input)).values;
      const levels = await values(ADMIN, {
        source_ids: ["employee_snapshot"],
        column: "job_level_band",
      });
      assert.deepEqual(levels, ["初级", "中级", "高级", "专家", "管理"]);

      const cities = await values(ADMIN, {
        source_ids: ["employee_snapshot"],
        column: "work_location",
      });
      assert.ok(cities.includes("上海"));
      assert.ok(cities.length >= 2);

      const scopedOrgs = await values(ANALYST_PRODUCT_TECH, {
        source_ids: ["employee_snapshot"],
        column: "organization_name",
      });
      assert.deepEqual(scopedOrgs, ["产品与技术事业部"]);

      // PII and identity columns fail closed to empty.
      assert.deepEqual(
        await values(DETAIL_ANALYST, {
          source_ids: ["employee_snapshot"],
          column: "employee_name",
        }),
        [],
      );
      assert.deepEqual(
        await values(ADMIN, {
          source_ids: ["employee_snapshot"],
          column: "employee_id",
        }),
        [],
      );

      // Strict anonymous enforces safe_slice_dimensions.
      assert.deepEqual(
        await values(ADMIN, {
          source_ids: ["q12_survey"],
          column: "work_location",
        }),
        [],
      );
      assert.deepEqual(
        await values(ADMIN, {
          source_ids: ["employee_snapshot", "q12_survey"],
          column: "work_location",
        }),
        cities,
      );
      const q12Safe = await values(ADMIN, {
        source_ids: ["employee_snapshot", "q12_survey"],
        column: "job_family_name",
      });
      assert.ok(q12Safe.length >= 2);

      // Kernel-computed exact overall_row: computes exact weighted rate for business views,
      // and fails closed (omits overall_row) for strict_anonymous survey views.
      const turnoverView = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          from: "ytd_turnover_overview",
          clock: "2026-11",
        }),
      );
      const turnoverCard = await service.cards.getCrystalPayload(ADMIN, turnoverView.run_id);
      assert.ok(turnoverCard.overall_row, "business grouped view must carry exact overall_row");
      const overallVolRate = Number(turnoverCard.overall_row?.voluntary_turnover_rate?.value);
      assert.ok(
        Number.isFinite(overallVolRate) && overallVolRate > 0 && overallVolRate < 1,
        `expected exact overall voluntary turnover rate, got ${overallVolRate}`,
      );
      const overallHealth = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          from: "org_health_snapshot",
          clock: "2026-11",
        }),
      );
      const healthCard = await service.cards.getCrystalPayload(ADMIN, overallHealth.run_id);
      assert.equal(
        healthCard.overall_row,
        undefined,
        "strict_anonymous view must omit overall_row to prevent complementary disclosure",
      );
    }),
);

test(
  "every metric that calls others opens the one call asked for and leaves the rest as written",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      type Step = { id: string; op: string };
      const stepsOf = async (id: string, unfold?: boolean | string[]) => {
        const { metrics } = await service.catalog.inspectCatalog(ADMIN, {
          inspect: { metrics: [id], ...(unfold !== undefined && { unfold }) },
        });
        return (metrics as { steps: Step[] }[])[0]!.steps;
      };
      let opened = 0;
      for (const { id } of await service.metrics.listCertifiedUnits(ADMIN)) {
        const written = await stepsOf(id);
        assert.deepEqual(await stepsOf(id, false), written, id);
        assert.ok(
          (await stepsOf(id, true)).every((s) => s.op !== "call"),
          id,
        );
        for (const call of written.filter((s) => s.op === "call")) {
          const steps = new Map((await stepsOf(id, [call.id])).map((s) => [s.id, s]));
          assert.notEqual(steps.get(call.id)?.op, "call", `${id}.${call.id}`);
          for (const step of written)
            if (step !== call) assert.deepEqual(steps.get(step.id), step, `${id}.${step.id}`);
          opened++;
        }
      }
      assert.ok(opened > 10, String(opened));
      const inspect = (unfold: unknown) =>
        service.catalog.inspectCatalog(ADMIN, {
          inspect: { metrics: ["monthly_net_change"], unfold },
        });
      await assert.rejects(
        inspect(["nothing"]),
        (e) => e instanceof KernelError && /可展开的步骤/.test(e.diagnostics[0]!.suggestion!),
      );
      for (const malformed of [[], [""], "hires"]) await assert.rejects(inspect(malformed));
    }),
);

test(
  "algebraic demo catalog and time comparisons preserve recipe IDs, scope and exact Top 1 benchmarks",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards }) => {
      const catalog = await service.catalog.browseCatalog(
        ADMIN,
        { domain: "人员规模" },
        { boards },
      );
      assert.ok(catalog.metrics.every((m) => m.domain === "人员规模"));
      assert.ok(catalog.official_views.every((v) => v.domain === "人员规模"));
      const inspected = await service.catalog.inspectCatalog(ADMIN, {
        inspect: {
          metrics: ["monthly_net_change"],
          unfold: true,
          views: ["workforce_structure_by_level"],
        },
      });
      const [detail] = inspected.metrics as {
        steps: { id: string; op: string }[];
      }[];
      assert.ok(detail!.steps.every((s) => s.op !== "call"));
      assert.ok(detail!.steps.some((s) => s.id.startsWith("hires__")));
      for (const inspect of [
        { sources: ["headcount_plan"] },
        { metrics: ["planned_headcount"] },
        { views: ["headcount_plan_overview"] },
      ]) {
        await assert.rejects(
          service.catalog.inspectCatalog(ANALYST_ALL, { inspect }),
          (e) => e instanceof KernelError && e.diagnostics[0]?.code === "REFERENCE_UNKNOWN",
        );
      }
      const { found: scoped } = await service.catalog.lookupEntities(ANALYST_PRODUCT_TECH, {
        orgs: { parent: "产品与技术事业部" },
        dimensions: [
          { column: "organization_name", sources: ["employee_snapshot"] },
          { column: "q01_score", sources: ["q12_survey"] },
        ],
      });
      assert.ok(scoped.orgs?.departments.length);
      assert.ok(scoped.orgs?.departments.every((d) => d.organization === "产品与技术事业部"));
      assert.deepEqual(
        scoped.dimensions?.map((d) => d.values),
        [["产品与技术事业部"], []],
      );
      const run = async (input: unknown) => {
        const result = await service.queries.runAlgebraicQuery(ADMIN, input);
        assert.ok(result.ok, JSON.stringify(result));
        return result;
      };
      const metrics = ["active_headcount"];
      const total = await run({ metrics, group_by: [] });
      const top = await run({
        metrics,
        group_by: ["organization_name"],
        sort: ["-active_headcount", "+organization_name"],
        limit: 1,
        compare_to: "yoy",
      });
      assert.equal(top.payload.rows.length, 1);
      assert.deepEqual(top.payload.overall_row, total.payload.rows[0]);
      assert.ok(top.comparison?.overall_delta?.length);
      const view = await run({
        from: "workforce_structure_by_level",
        limit: 2,
        sort: "-active_headcount",
      });
      assert.equal(view.payload.rows.length, 2);
      assert.equal(view.payload.trust_badge, "certified");
      for (const compare_to of ["yoy", "mom"]) {
        const trend = await run({
          metrics,
          group_by: ["organization_name"],
          clock: "last_2_months",
          compare_to,
        });
        assert.deepEqual(trend.payload.meta.clock_points, ["2026-10", "2026-11"]);
        const changes = trend.comparison!.deltas.filter(
          (d) => d.key_values.organization_name === "产品与技术事业部",
        );
        assert.equal(changes.length, 2);
        const nov = changes.find((d) => d.clock_label === "2026-11")!;
        assert.equal(nov.reference_clock_label, compare_to === "mom" ? "2026-10" : "2025-11");
        assert.equal(nov.diff, nov.current_value - nov.reference_value);
        if (compare_to === "mom") assert.equal(nov.diff, 2);
      }
      const previous = { clock: "2025-10..2025-12" };
      const previousRun = await run({ metrics, ...previous, group_by: [] });
      for (const compare_to of [previous, previousRun.payload.run_id]) {
        const { comparison } = await run({
          metrics,
          group_by: [],
          clock: "2026-01..2026-03",
          compare_to,
        });
        assert.equal(comparison?.comparable, true);
        assert.deepEqual(
          comparison.deltas.map((d) => [d.clock_label, d.reference_clock_label]),
          [
            ["2026-01", "2025-10"],
            ["2026-02", "2025-11"],
            ["2026-03", "2025-12"],
          ],
        );
      }
      const rate = await run({ metrics, compare_to: { metrics: ["ytd_voluntary_turnover_rate"] } });
      assert.equal(rate.comparison?.comparable, false);
      assert.match(rate.comparison.note!, /没有可配对/);
      assert.deepEqual(rate.comparison.deltas, []);
      const years = await run({ metrics, clock: "last_2_years" });
      assert.equal(years.payload.meta.clock_points.length, 2);
    }),
);

test(
  "the overall row is omitted only for a governance refusal; any other failure fails the query",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const grouped = (clock: string) =>
        service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock,
        });
      // Each execution opens one connection; the overall row is the last a grouped query opens.
      const { instance } = service as unknown as {
        instance: { connect: () => Promise<unknown> };
      };
      const connect = instance.connect.bind(instance);
      let opened = 0;
      instance.connect = () => {
        opened += 1;
        return connect();
      };
      const whole = ok(await grouped("2026-11"));
      assert.equal(whole.rows.length, 3);
      assert.equal(whole.overall_row?.active_headcount?.value, 2246);
      const overallAt = opened;
      assert.ok(overallAt >= 2);
      const failingWith = (error: Error) => {
        opened = 0;
        instance.connect = () => {
          opened += 1;
          return opened === overallAt ? Promise.reject(error) : connect();
        };
      };
      try {
        // Governance declining the benchmark is an answer: the card stands without it.
        failingWith(
          new KernelError([diagnostic("PII_UNAUTHORIZED", "", "基准受保护", "无需处理")]),
        );
        const declined = ok(await grouped("2026-10"));
        assert.equal(declined.rows.length, 3);
        assert.equal(declined.overall_row, undefined);

        // Anything else is a failure of the query, never a card that silently lost its benchmark.
        failingWith(new Error("disk I/O error"));
        const runs = () => db.prepare("SELECT id FROM kernel_run").all().length;
        const before = runs();
        await assert.rejects(grouped("2026-09"), /disk I\/O error/);
        assert.equal(runs(), before);
        assert.deepEqual(
          Object.values(
            db
              .prepare("SELECT action, outcome FROM kernel_audit_log ORDER BY id DESC")
              .get() as object,
          ),
          ["query", "error"],
        );
      } finally {
        instance.connect = connect;
      }
    }),
);

test(
  "nested demo departments drive the directory, subtree grants and intersected narrowing",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const scoped = (organizations: string[], department_ids: string[]) =>
        principal("demo_scoped", {
          role: "user",
          orgScope: { kind: "scoped", organizations, department_ids },
          packIds: [DEMO_PACK_IDS.coreHr],
        });
      const wholeDir = await service.publications.getOrgDirectory(ADMIN);
      const whole = Object.fromEntries(
        wholeDir.departments.map((d) => [d.department_id, [d.department_name, d.parent_id]]),
      );
      assert.equal(Object.keys(whole).length, 15);
      assert.deepEqual(wholeDir.organizations, [
        "产品与技术事业部",
        "客户解决方案事业部",
        "企业职能中心",
      ]);
      assert.equal(whole.legacy_support, undefined, "archived department must not appear in tree");
      assert.deepEqual(
        wholeDir.departments
          .filter((d) => d.parent_id === null)
          .map((d) => [d.department_id, d.represents_org, d.tier_key, d.tier_label]),
        [
          ["technology", "产品与技术事业部", "organization", "事业部"],
          ["customer_solutions", "客户解决方案事业部", "organization", "事业部"],
          ["corporate", "企业职能中心", "organization", "事业部"],
        ],
      );
      assert.deepEqual(
        wholeDir.departments
          .filter((d) => d.tier_key === "sub_department")
          .map((d) => [d.department_id, [d.department_name, d.parent_id]]),
        [
          ["design", ["用户体验", "product"]],
          ["data", ["数据分析", "engineering"]],
          ["professional_services", ["专业服务", "customer_success"]],
        ],
      );
      const engineering = scoped([], ["engineering"]);
      const engDir = await service.publications.getOrgDirectory(engineering);
      assert.deepEqual(engDir.organizations, []);
      assert.deepEqual(engDir.departments, [
        {
          department_id: "engineering",
          department_name: "工程研发",
          department_id_path: "/engineering/",
          organization: null,
          parent_id: null,
          tier_key: "department",
          tier_label: "部门",
        },
        {
          department_id: "data",
          department_name: "数据分析",
          department_id_path: "/engineering/data/",
          organization: null,
          parent_id: "engineering",
          tier_key: "sub_department",
          tier_label: "子部门",
        },
      ]);
      const pkg = await service.publications.snapshot();
      assert.deepEqual(service.publications.departmentLabelsFor(ADMIN, pkg, ["legacy_support"]), {
        legacy_support: "旧版客服组",
      });
      assert.deepEqual(
        service.publications.departmentLabelsFor(ANALYST_PRODUCT_TECH, pkg, ["legacy_support"]),
        {},
      );
      const hcCard = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: ["active_headcount"],
          clock: "2026-11",
        }),
      );
      assert.deepEqual(hcCard.controls?.hierarchies, [
        {
          id: "org",
          title: "组织架构",
          levels: ["organization_name", "department_name"],
          level_tiers: { organization_name: "organization", department_name: "department" },
        },
        {
          id: "job",
          title: "职务体系",
          levels: ["job_family_name", "job_title"],
        },
      ]);
      const q12Card = ok(
        await service.queries.runAlgebraicQuery(ANALYST_ALL, {
          from: "q12_engagement_overview",
          clock: "2026-11",
        }),
      );
      assert.deepEqual(q12Card.controls?.hierarchies, [
        {
          id: "org",
          title: "组织架构",
          levels: ["organization_name", "department_name"],
          level_tiers: { organization_name: "organization", department_name: "department" },
        },
      ]);
      const depts = (...department_ids: string[]): ScopedOrgScope => ({
        kind: "scoped",
        department_ids,
      });
      const asked = (p: Principal, ...org_scope: ScopedOrgScope[]) =>
        service.queries.runAlgebraicQuery(p, {
          metrics: ["active_headcount"],
          clock: "2026-11",
          group_by: ["department_name"],
          ...(org_scope.length && { org_scope }),
        });
      const headcount = async (p: Principal, ...org_scope: ScopedOrgScope[]) =>
        plain(ok(await asked(p, ...org_scope)).rows).map((r) => [
          r.department_name,
          r.active_headcount,
        ]);
      const own = [
        ["工程研发", 590],
        ["数据分析", 164],
      ];
      assert.deepEqual((await headcount(engineering)).toSorted(), own.toSorted());
      assert.deepEqual(await headcount(engineering, depts("data")), [["数据分析", 164]]);
      // Clauses conjoin: (engineering or design) and product leaves only design, under product.
      assert.deepEqual(
        await headcount(ANALYST_PRODUCT_TECH, depts("engineering", "design"), depts("product")),
        [["用户体验", 102]],
      );
      // A scope someone writes names only what their own directory shows.
      const refused = await asked(engineering, depts("data", "sales"));
      assert.ok(!refused.ok);
      assert.deepEqual(
        refused.diagnostics.map((d) => [d.code, d.message]),
        [["PARAM_INVALID", "未知部门 ID「sales」"]],
      );
    }),
);

test(
  "a view carries its own organization scope through saving, pinning, sharing and viewports",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards, db }) => {
      const scoped = (userId: string, department_ids: string[], withDrilldown = false) =>
        principal(userId, {
          role: "user",
          orgScope: { kind: "scoped", organizations: [], department_ids },
          packIds: withDrilldown
            ? [DEMO_PACK_IDS.coreHr, DEMO_PACK_IDS.employeeDrilldown]
            : [DEMO_PACK_IDS.coreHr],
        });
      const depts = (...department_ids: string[]): ScopedOrgScope => ({
        kind: "scoped",
        department_ids,
      });
      const byDepartment = (payload: CrystalBoxPayload) =>
        plain(payload.rows)
          .map((r) => [r.department_name, r.active_headcount])
          .toSorted();
      const query = {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["department_name"],
      };
      const whole = ok(await service.queries.runAlgebraicQuery(ADMIN, query));
      const product = [depts("product")];
      const narrowed = ok(
        await service.queries.runAlgebraicQuery(ADMIN, { ...query, org_scope: product }),
      );
      assert.deepEqual(byDepartment(narrowed), [
        ["产品管理", byDepartment(whole).find(([name]) => name === "产品管理")![1]],
        ["用户体验", 102],
      ]);

      // The scope is part of what was asked, never of how it is computed: same logic, other run.
      assert.notEqual(narrowed.run_id, whole.run_id);
      const stored = db
        .prepare(
          "SELECT content_key, governance_json ->> '$.logic_digest' AS logic FROM kernel_run WHERE id IN (?, ?)",
        )
        .all(narrowed.run_id, whole.run_id) as { content_key: string; logic: string }[];
      assert.equal(new Set(stored.map((run) => run.logic)).size, 1);
      assert.equal(new Set(stored.map((run) => run.content_key)).size, 2);
      assert.equal(
        ok(await service.queries.runAlgebraicQuery(ADMIN, { ...query, org_scope: product })).run_id,
        narrowed.run_id,
        "the same view under the same scope is the same content",
      );

      // What is on screen is what is saved and pinned.
      const saved = await service.views.saveArtifact(ADMIN, {
        run_id: narrowed.run_id,
        visibility: "shared",
      });
      assert.deepEqual(saved.view_spec.org_scope, product);
      const board = await boards.pinRun(ADMIN, {
        artifact: { run_id: narrowed.run_id, visibility: "shared" },
        size: { w: 6, h: 4 },
        board: { kind: "new", title: "产品线", visibility: "shared" },
      });
      const [pinnedTile] = board.tiles;
      assert.ok(pinnedTile?.kind === "artifact" && pinnedTile.available);
      const pinned = pinnedTile.artifact;
      assert.deepEqual(pinned.view_spec.org_scope, product);
      const tile = { board_id: board.id, tile_id: pinnedTile.id };
      assert.deepEqual(
        byDepartment((await boards.runTile(ADMIN, tile)).payload),
        byDepartment(narrowed),
      );

      // A viewport is one more clause: tile scope and viewport both hold, and neither widens.
      const viewport = await boards.runTile(ADMIN, { ...tile, org_scope: [depts("design")] });
      assert.deepEqual(byDepartment(viewport.payload), [["用户体验", 102]]);
      assert.deepEqual(viewport.payload.view_spec.org_scope, [depts("product"), depts("design")]);
      const disjoint = await boards.runTile(ADMIN, { ...tile, org_scope: [depts("engineering")] });
      assert.deepEqual(disjoint.payload.rows, []);

      // Replays never consult the viewer's directory: a scope outside it admits no rows.
      const designer = scoped("demo_designer", ["design"]);
      const engineer = scoped("demo_engineer", ["engineering"], true);
      assert.deepEqual(
        byDepartment(
          ok(await service.queries.runArtifactCard(designer, { artifact_id: saved.id })),
        ),
        [["用户体验", 102]],
      );
      const outside = ok(
        await service.queries.runArtifactCard(engineer, { artifact_id: saved.id }),
      );
      assert.deepEqual(outside.rows, []);
      assert.deepEqual(outside.view_spec.org_scope, product);
      assert.deepEqual((await boards.runTile(engineer, tile)).payload.rows, []);
      // The same scope written by hand is authoring, and is held to the directory.
      const authored = await service.queries.rerunCard(engineer, {
        run_id: outside.run_id,
        org_scope: product,
      });
      assert.ok(!authored.ok);
      assert.equal(authored.diagnostics[0]?.message, "未知部门 ID「product」");

      // Reopening and drilling read the run's own view scope, whoever holds the wider grant.
      const reopened = await service.cards.getCrystalPayload(ADMIN, narrowed.run_id);
      assert.deepEqual(byDepartment(reopened), byDepartment(narrowed));
      const cleared = await service.queries.rerunCard(ADMIN, {
        run_id: narrowed.run_id,
        org_scope: null,
      });
      assert.ok(cleared.ok);
      assert.deepEqual(byDepartment(cleared.payload), byDepartment(whole));
    }),
);

test(
  "a yearly or quarterly observation takes every survey wave inside it",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const answered = async (clock: string) => {
        const result = await defineAndQuery(
          service,
          ADMIN,
          {
            title: "期内答卷数",
            steps: [
              {
                id: "answers",
                op: "survey_summarize",
                source: "q12_survey",
                time: "at(clock)",
                by: [],
                measures: { answers: { op: "count", title: "答卷数" } },
              },
            ],
          },
          clock,
        );
        return plain(ok(result as CardResult).rows).map((r) => r.answers);
      };
      const [march, september] = [await answered("2026-03"), await answered("2026-09")];
      assert.deepEqual([march, september], [[1653], [1687]]);
      assert.deepEqual(await answered("2026"), [1653 + 1687]);
      assert.deepEqual(await answered("2026-Q3"), september);
      assert.deepEqual(await answered("2026-Q2"), []);
    }),
);

test(
  "date columns take string range and membership filters that partition the unfiltered total",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const leavers = async (...filters: Record<string, unknown>[]) =>
        Object.fromEntries(
          plain(
            ok(
              await service.queries.runAlgebraicQuery(ADMIN, {
                metrics: ["ytd_leavers"],
                group_by: ["organization_name"],
                clock: "2026-11",
                ...(filters.length && { filters }),
              }),
            ).rows,
          ).map((row) => [row.organization_name, Number(row.total_leavers)]),
        );
      const month = (op: string, value: string) => ({ column: "period_month", op, value });
      const total = await leavers();
      const from = await leavers(month("gte", "2026-09-01"));
      const before = await leavers(month("lt", "2026-09-01"));
      const september = await leavers(month("eq", "2026-09-01"));
      for (const org of Object.keys(total)) assert.equal(from[org]! + before[org]!, total[org]);
      assert.deepEqual(total, {
        产品与技术事业部: 107,
        企业职能中心: 29,
        客户解决方案事业部: 143,
      });
      assert.deepEqual(from, { 产品与技术事业部: 32, 企业职能中心: 9, 客户解决方案事业部: 41 });
      assert.deepEqual(
        await leavers(month("gte", "2026-09-01"), month("lte", "2026-09-30")),
        september,
      );
      assert.deepEqual(
        await leavers({ column: "period_month", op: "in", values: ["2026-09-01"] }),
        september,
      );
    }),
);

test(
  "an observation exclusion names its metric use and clock on every read",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const cohort = (year: number, as: string) => ({
        unit_id: "hire_cohort_company_retention",
        as,
        params: { hire_year: year },
      });
      const older = cohort(2024, "older"),
        newer = cohort(2025, "newer");
      for (const filters of [
        undefined,
        [{ column: "organization_name", op: "is_not_null" as const }],
      ]) {
        const card = ok(
          await service.queries.runAlgebraicQuery(ADMIN, {
            metrics: [older, newer],
            clock: "2026-10..2026-11",
            group_by: [],
            filters,
          }),
        );
        const replay = await service.cards.getCrystalPayload(ADMIN, card.run_id);
        for (const payload of [card, replay]) {
          assert.deepEqual(observationExclusions(payload, "older"), []);
          const [gate] = observationExclusions(payload);
          assert.deepEqual(gate?.columns, ["newer"]);
          assert.equal(gate?.subject, "入职队列 12 个月公司留存率（入职年份 2025）");
          assert.equal(gate?.selection, undefined);
          assert.deepEqual(gate?.excluded, [
            { clock_label: "2026-10", count: 75 },
            { clock_label: "2026-11", count: 36 },
          ]);
          assert.doesNotMatch(
            JSON.stringify([payload, formatQueryForAgent(payload)]),
            /censored_counts|m_\d+[_]/,
          );
        }
      }
      const repeat = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          metrics: [newer, cohort(2025, "again")],
          group_by: [],
          clock: "2026-11",
        }),
      );
      assert.deepEqual(
        observationExclusions(repeat).map((g) => [g.columns, g.excluded[0]!.count]),
        [
          [["newer"], 36],
          [["again"], 36],
        ],
      );
      const entry = db
        .prepare("SELECT censored_count FROM kernel_audit_log WHERE run_id=? LIMIT 1")
        .get(repeat.run_id) as { censored_count: number };
      assert.equal(entry.censored_count, 1);
    }),
);

test(
  "an observation window follows row selection even when its measure is projected away",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const staff = {
        id: "staff",
        op: "call",
        unit_id: "active_headcount",
        version: "1",
        group_by: ["organization_name"],
      };
      const rates = {
        id: "rates",
        op: "call",
        unit_id: "hire_cohort_company_retention",
        version: "1",
        args: { hire_year: 2025 },
        group_by: ["organization_name"],
      };
      const join = (op: string, right = "rates") => ({
        id: "combined",
        op,
        left: "staff",
        right,
        on: ["organization_name = organization_name"],
        org_attribution: { mode: "left" },
      });
      const high = (from: string) => ({
        id: "kept",
        op: "filter",
        from,
        where: "company_retention_rate > 0.1",
      });
      const rank = (limit?: number) => ({
        id: "ranked",
        op: "sort_limit",
        from: "combined",
        order: ["company_retention_rate asc"],
        limit,
      });
      const count = ["active_headcount"];
      for (const [expected, ...steps] of [
        [count, high("rates"), join("semi_join", "kept")],
        [count, join("inner_join"), high("combined")],
        [count, join("inner_join")],
        [count, join("anti_join")],
        [count, join("left_join"), high("combined")],
        [count, join("left_join"), rank(1)],
        [[], join("left_join"), rank()],
        [[], join("left_join")],
      ] as const) {
        const recipe = {
          title: "人员筛选",
          steps: [
            staff,
            rates,
            ...steps,
            {
              id: "out",
              op: "select",
              from: steps.at(-1)!.id,
              cols: ["organization_name", "active_headcount"],
            },
          ],
        };
        const card = ok(
          await service.queries.runAlgebraicQuery(ADMIN, {
            clock: "2026-11",
            metrics: [{ inline: recipe }],
          }),
        );
        const read = await service.cards.getCrystalPayload(ADMIN, card.run_id);
        for (const { run_facts } of [card, read, formatQueryForAgent(card)]) {
          const gates = observationExclusions({ run_facts });
          assert.equal(gates.length, 1);
          assert.deepEqual(gates[0]!.columns, []);
          assert.deepEqual(gates[0]!.selection ?? [], expected, JSON.stringify(steps));
          assert.equal(gates[0]!.subject, "入职队列 12 个月公司留存率（入职年份 2025）");
          assert.deepEqual(gates[0]!.excluded, [{ clock_label: "2026-11", count: 36 }]);
          assert.deepEqual(observationExclusions({ run_facts }, "active_headcount"), []);
        }
        const audit = db
          .prepare("SELECT censored_count FROM kernel_audit_log WHERE run_id=? LIMIT 1")
          .get(card.run_id) as { censored_count: number };
        assert.equal(audit.censored_count, 1);
      }

      const largest = (from: string) => ({
        id: "largest",
        op: "aggregate",
        from,
        by: [],
        measures: { largest_headcount: { op: "max", column: "active_headcount" } },
      });
      const run = async (...tail: Record<string, unknown>[]) =>
        ok(
          await service.queries.runAlgebraicQuery(ADMIN, {
            clock: "2026-11",
            filters: [{ column: "organization_name", op: "is_not_null" }],
            metrics: [
              {
                inline: {
                  title: "按留存率选出事业部",
                  params: [{ name: "year", title: "年份", type: "year", default: 2025 }],
                  steps: [
                    staff,
                    { ...rates, args: { ...rates.args, hire_year: "param(year)" } },
                    join("left_join"),
                    ...tail,
                  ],
                },
              },
            ],
          }),
        );
      const all = await run(largest("combined"));
      const selected = await run(rank(2), largest("ranked"));
      assert.equal(all.rows[0]?.largest_headcount?.value, 1078);
      assert.deepEqual(observationExclusions(all, "largest_headcount"), []);
      assert.equal(selected.rows[0]?.largest_headcount?.value, 898);
      const [scope] = observationExclusions(selected, "largest_headcount");
      assert.equal(scope?.subject, "入职队列 12 个月公司留存率（入职年份 2025）");
      assert.deepEqual(scope?.selection, ["largest_headcount"]);

      const sideBySide = await run(
        rank(2),
        { ...staff, id: "age", unit_id: "avg_age", group_by: ["organization_name"] },
        { ...join("full_join", "age"), id: "aligned", left: "ranked" },
      );
      assert.equal(sideBySide.rows.length, 3);
      const [scoped] = observationExclusions(sideBySide);
      assert.equal(scoped?.subject, scope?.subject);
      assert.deepEqual(scoped?.columns, ["company_retention_rate"]);
      assert.deepEqual(scoped?.selection, ["active_headcount", "company_retention_rate"]);
    }),
);

test(
  "omitted grouping is overall in either order and raw numeric and date dimensions run as advertised",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const run = async (...metrics: string[]) =>
        ok(await service.queries.runAlgebraicQuery(ADMIN, { metrics, clock: "2026-11" }));
      const a = await run("active_headcount", "avg_age");
      const b = await run("avg_age", "active_headcount");
      assert.deepEqual(a.view_spec.group_by, []);
      assert.deepEqual(b.view_spec.group_by, []);
      assert.equal(a.rows.length, 1);
      assert.deepEqual(plain(a.rows), plain(b.rows));
      const share = await run("headcount_share");
      assert.equal(share.rows[0]?.headcount_share?.value, 1);
      assert.equal(formatQueryForAgent(share).degenerate_terms?.[0]?.operation, "/");
      for (const [card, keys] of [
        [a, ["age_band", "age", "tenure_years"]],
        [await run("ytd_leavers"), ["period_month"]],
        [share, ["job_level_band"]],
      ] as const) {
        for (const key of keys) {
          assert.ok(
            card.controls?.dimensions.some((d) => d.key === key && d.groupable),
            key,
          );
          const grouped = ok(
            await service.queries.rerunCard(ADMIN, { run_id: card.run_id, group_by: [key] }),
          );
          assert.ok(grouped.rows.length > 1, key);
          assert.deepEqual(grouped.view_spec.group_by, [key]);
          assert.equal(formatQueryForAgent(grouped).degenerate_terms, undefined);
        }
      }
    }),
);

test("业务时点配对、历史下界与对照重放使用同一份声明", { skip: !HAS_DEMO_DATA }, () =>
  withDemoService(async ({ service }) => {
    const run = async (input: unknown) => ok(await service.queries.runAlgebraicQuery(ADMIN, input));
    const base = { metrics: ["active_headcount"], group_by: [] };
    const mixed = await run({ ...base, clock: ["2026-02", "2026-Q1"], compare_to: "mom" });
    const pair = (card: CrystalBoxPayload) =>
      card.comparison!.deltas.map((d) => [d.clock_label, d.reference_clock_label]);
    assert.deepEqual(pair(mixed), [
      ["2026-02", "2026-01"],
      ["2026-Q1", "2025-Q4"],
    ]);
    assert.deepEqual(pair(await service.cards.getCrystalPayload(ADMIN, mixed.run_id)), pair(mixed));
    const peer = await run({
      ...base,
      clock: ["2026-10", "2026-11"],
      compare_to: { clock: ["2026-09", "2026-10"] },
    });
    assert.deepEqual(pair(peer), [
      ["2026-10", "2026-09"],
      ["2026-11", "2026-10"],
    ]);
    const years = await run({ ...base, clock: "last_2_years", compare_to: "yoy" });
    assert.equal(pair(years).length, 2);
    for (const [alias, shift] of [
      ["yoy", { years: -1 }],
      ["mom", { months: -1 }],
    ] as const) {
      const byName = await run({ ...base, clock: "2026-11", compare_to: alias });
      const byOffset = await run({ ...base, clock: "2026-11", compare_to: { shift } });
      assert.equal(byOffset.run_id, byName.run_id);
      assert.equal(byOffset.view_spec.compare_to, alias);
      assert.equal(byOffset.comparison?.kind, alias);
    }
    const first = await run({ metrics: ["monthly_leavers"], clock: "2021-12", group_by: [] });
    assert.ok(Number(first.rows[0]?.leaver_count?.value) > 0);
    const rate = { metrics: ["ytd_total_turnover_rate"], group_by: [] };
    const q12 = await run({ metrics: ["q12_q01_favorability"], group_by: [], clock: "2026-11" });
    const unrelated = await run({ ...rate, clock: "2026-11", compare_to: q12.run_id });
    assert.equal(unrelated.comparison?.structurally_incompatible, true);
    assert.deepEqual(unrelated.comparison?.deltas, []);
    const missing = await service.queries.runAlgebraicQuery(ADMIN, {
      ...rate,
      clock: "2022-12",
      compare_to: "yoy",
    });
    assert.ok(
      !missing.ok &&
        missing.diagnostics.some(
          (d) => d.code === "CLOCK_INVALID" && d.message.includes("历史覆盖不足"),
        ),
    );
    for (const compare_to of [{ shift: { years: -2 } }, { clock: "2024-11" }]) {
      const card = await run({ ...rate, clock: "2026-11", compare_to });
      assert.deepEqual(card.comparison?.reference_clock, { kind: "point", at: "2024-11" });
      assert.ok(card.comparison?.deltas.length);
      for (const edited of [
        await run({ from: card.run_id, clock: "2026-10" }),
        ok(await service.queries.rerunCard(ADMIN, { run_id: card.run_id, clock: "2026-10" })),
      ]) {
        assert.deepEqual(edited.comparison?.reference_clock, {
          kind: "point",
          at: compare_to.shift ? "2024-10" : "2024-11",
        });
      }
      assert.equal((await run({ from: card.run_id, compare_to: null })).comparison, undefined);
      for (const intent of ["live", "snapshot"]) {
        const saved = await service.views.saveViewByIntent(ADMIN, {
          run_id: card.run_id,
          intent,
          title: "历史对照",
        });
        assert.deepEqual(saved.view_spec.compare_to, card.view_spec.compare_to);
        const replay = ok(
          await service.queries.runArtifactCard(
            ADMIN,
            { artifact_id: saved.id },
            { compare_to: "yoy" },
          ),
        );
        assert.deepEqual(replay.comparison?.deltas, card.comparison?.deltas);
        const trial = ok(
          await service.queries.runArtifactCard(ADMIN, { artifact_id: saved.id, clock: "2026-09" }),
        );
        assert.deepEqual(trial.comparison?.reference_clock, {
          kind: "point",
          at: compare_to.shift ? "2024-09" : "2024-11",
        });
        const reopened = ok(
          await service.queries.runArtifactCard(ADMIN, { artifact_id: saved.id }),
        );
        assert.deepEqual(reopened.comparison?.deltas, card.comparison?.deltas);
      }
    }
  }),
);

test("超过百行的对比按完整差值取前五，重开和实名下钻只认最终行", { skip: !HAS_DEMO_DATA }, () =>
  withDemoService(async ({ service }) => {
    const group_by = ["department_name", "job_level_band", "gender", "tenure_band"];
    const input = { metrics: ["active_headcount"], group_by, clock: "2026-11", compare_to: "yoy" };
    const full = ok(await service.queries.runAlgebraicQuery(ADMIN, input));
    assert.ok(full.rows.length > 100);
    const ranked = {
      ...input,
      sort: [{ column: "active_headcount", direction: "desc", value: "delta" }],
      limit: 5,
    };
    const rank = ok(await service.queries.runAlgebraicQuery(ADMIN, ranked));
    const capped = await service.queries.runAlgebraicQuery(ADMIN, ranked, undefined, {
      maxRows: 100,
    });
    assert.ok(!capped.ok && capped.diagnostics.some((d) => d.code === "RESULT_TOO_LARGE"));
    const saved = await service.views.saveViewByIntent(ADMIN, {
      run_id: rank.run_id,
      intent: "live",
      title: "同比前五",
    });
    const replay = ok(await service.queries.runArtifactCard(ADMIN, { artifact_id: saved.id }));
    assert.deepEqual(replay.rows, rank.rows);
    assert.deepEqual(replay.comparison?.deltas, rank.comparison?.deltas);
    const expected = full
      .comparison!.deltas.map((d) => d.diff)
      .sort((a, b) => b - a)
      .slice(0, 5);
    assert.equal(rank.rows.length, 5);
    assert.deepEqual(
      rank.comparison?.deltas.map((d) => d.diff),
      expected,
    );
    assert.deepEqual(
      await service.cards.getCrystalPayload(ADMIN, rank.run_id),
      JSON.parse(JSON.stringify(rank)),
    );
    assert.equal(formatQueryForAgent(rank).total_rows, 5);
    const expectedDeltas = full.comparison!.deltas;
    for (const value of ["abs_delta", "pct_change"] as const) {
      const sorted = ok(
        await service.queries.runAlgebraicQuery(ADMIN, {
          ...ranked,
          sort: [{ ...ranked.sort[0], value }],
        }),
      );
      const score = (d: (typeof expectedDeltas)[number]) =>
        value === "abs_delta" ? Math.abs(d.diff) : d.pct_change;
      const scores = expectedDeltas.map(score).filter((v): v is number => v !== null);
      assert.deepEqual(
        sorted.comparison!.deltas.map(score),
        scores.sort((a, b) => b - a).slice(0, 5),
      );
    }
    const plain = ok(
      await service.queries.rerunCard(ADMIN, { run_id: rank.run_id, compare_to: null }),
    );
    assert.equal(plain.comparison, undefined);
    assert.equal(plain.view_spec.limit, undefined);
    assert.equal(plain.view_spec.sort, undefined);
    assert.equal(hasDrilldown(rank), true);
    const drill = (row: number) =>
      service.drilldown.inspectRecords(ADMIN, {
        run_id: rank.run_id,
        measure: "active_headcount",
        row,
        limit: 1,
      });
    const top = await drill(0);
    assert.ok(top.rows.length);
    assert.equal(top.total_records, rank.rows[0]!.active_headcount!.value);
    assert.deepEqual(
      Object.fromEntries(top.coordinates.map((c) => [c.key, c.value])),
      Object.fromEntries(group_by.map((key) => [key, rank.rows[0]![key]!.value])),
    );
    await assert.rejects(drill(rank.rows.length), /不在本次分析结果中/);
  }),
);

demoTest(
  "official views expose only reconstructable columns and audit only their source",
  async ({ service, db }) => {
    for (const id of [
      "monthly_workforce_flow",
      "workforce_structure_by_level",
      "ytd_turnover_overview",
      "headcount_plan_overview",
      "org_health_snapshot",
      "q12_engagement_overview",
    ]) {
      const card = ok(
        await service.queries.runAlgebraicQuery(ADMIN, { from: id, clock: "2026-11" }),
      );
      assert.equal(hasDrilldown(card), id !== "q12_engagement_overview", id);
      if (id === "monthly_workforce_flow") {
        const row = card.rows.findIndex((r) => r.organization_name?.value === "客户解决方案事业部");
        for (const [measure, n] of [
          ["leaver_count", 14],
          ["voluntary_leaver_count", 9],
        ] as const) {
          const page = await service.drilldown.inspectRecords(ADMIN, {
            run_id: card.run_id,
            row,
            measure,
          });
          assert.equal(page.total_records, n);
          assert.equal(page.total_matched, n);
        }
        assert.equal(card.columns.find((c) => c.key === "net_change")?.drilldown, undefined);
      }
      if (id === "org_health_snapshot") {
        assert.equal(card.columns.find((c) => c.key === "respondents")?.drilldown, undefined);
        const page = await service.drilldown.inspectRecords(ADMIN, {
          run_id: card.run_id,
          row: 0,
          measure: "active_headcount",
        });
        assert.equal(page.total_records, card.rows[0]!.active_headcount!.value);
        const audit = db
          .prepare(
            "SELECT accessed_sources_json FROM kernel_audit_log WHERE action='inspect_records' ORDER BY id DESC LIMIT 1",
          )
          .get() as { accessed_sources_json: string };
        assert.deepEqual(JSON.parse(audit.accessed_sources_json), ["employee_snapshot"]);
      }
    }
    const hc = ok(
      await service.queries.runAlgebraicQuery(ADMIN, {
        metrics: ["active_headcount"],
        group_by: ["organization_name"],
        clock: "2026-11",
      }),
    );
    assert.ok(hc.columns.find((c) => c.key === "active_headcount")?.drilldown?.overall);
    const page = await service.drilldown.inspectRecords(ADMIN, {
      run_id: hc.run_id,
      row: "overall",
      measure: "active_headcount",
      search: "不存在的员工",
    });
    assert.equal(page.total_records, hc.overall_row!.active_headcount!.value);
    assert.equal(page.total_matched, 0);
    assert.deepEqual(page.coordinates, []);
    assert.equal(page.unique_entity, true);
  },
);

test("结果定义跟随组合卡的实际时点，标明未纳入的范围、筛选与对比", { skip: !HAS_DEMO_DATA }, () =>
  withDemoService(async ({ service }) => {
    const survey = "q12_q01_favorability";
    const inspected = await service.metrics.inspectMetric(ADMIN, survey);
    assert.match(inspected.sql.context!, /2026-09/);
    const mixed = ok(
      await service.queries.runAlgebraicQuery(ADMIN, {
        metrics: ["active_headcount", survey],
        group_by: [],
        clock: "latest",
      }),
    );
    const { sql } = await service.queries.metricRecipe(ADMIN, {
      run_id: mixed.run_id,
      measure: "q01_favorability",
    });
    assert.deepEqual(mixed.meta.clock_points, ["2026-11"]);
    assert.match(sql.context!, /观察时点 2026-11/);
    assert.match(JSON.stringify(sql.blocks), /DATE '2026-11-30'/);
    const trend = ok(
      await service.queries.runAlgebraicQuery(ANALYST_PRODUCT_TECH, {
        metrics: ["active_headcount"],
        group_by: ["department_name"],
        clock: ["2026-10", "2026-11"],
        compare_to: "mom",
        filters: [{ column: "job_level_band", value: "中级" }],
      }),
    );
    const doc = await service.queries.metricRecipe(ANALYST_PRODUCT_TECH, {
      run_id: trend.run_id,
      measure: "active_headcount",
    });
    assert.match(doc.sql.context!, /仅最近一期 2026-11.*分组.*未包含视图筛选、组织范围、对比/);
    const text = JSON.stringify(doc.sql.blocks);
    assert.match(text, /department_name/);
    assert.doesNotMatch(text, /2026-10|中级|产品与技术事业部|job_level_band/);
  }),
);

demoTest("同部门留存只取决于可见部门明细授权，隐藏编码不产生权限", async ({ service, db }) => {
  const sources = (await service.catalog.getLiveGovernanceInfo(ADMIN)).catalog_sources!;
  const snapshot = sources.find((source) => source.id === "employee_snapshot")!;
  const pack = findAccessPack(db, DEMO_PACK_IDS.employeeDrilldown)!;
  const preset = pack.sources.employee_snapshot!;
  const viewer = { ...ADMIN, packIds: [pack.id] };
  const visible = snapshot.columns.filter((c) => !c.hidden);
  const columns = visible.filter((c) => !c.pii).map((c) => c.name);
  const edited = {
    columns,
    record_columns: columns,
    drilldown_pii_columns: visible.filter((c) => c.pii).map((c) => c.name),
  };
  const custom = { ...viewer, packIds: ["edited"] };
  const save = (rule: typeof preset) =>
    upsertAccessPack(db, "edited", { name: "自选", sources: { employee_snapshot: rule } });
  save(edited);
  assert.deepEqual(
    effectiveFieldGrants([pack], [snapshot]),
    effectiveFieldGrants([findAccessPack(db, "edited")!], [snapshot]),
  );
  const card = ok(
    await defineAndQuery(
      service,
      viewer,
      {
        title: "同部门留存",
        steps: [
          { id: "prev", op: "scan", source: "employee_snapshot", time: "at(clock - 1 month)" },
          { id: "now", op: "scan", source: "employee_snapshot", time: "at(clock)" },
          {
            id: "joined",
            op: "inner_join",
            left: "prev",
            right: "now",
            on: ["employee_id"],
            right_prefix: "now_",
            org_attribution: "left",
          },
          {
            id: "result",
            op: "aggregate",
            from: "joined",
            by: [],
            measures: {
              retained: {
                op: "count_distinct",
                column: "employee_id",
                where: "now_department_id = department_id",
              },
            },
          },
        ],
      },
      "2026-06",
    ),
  );
  const read = (p: Principal) =>
    service.drilldown.inspectRecords(p, { run_id: card.run_id, measure: "retained", row: 0 });
  assert.equal(card.rows[0]!.retained!.value, 2195);
  const page = await read(viewer);
  assert.equal(page.total_records, 2195);
  assert.ok(page.columns.some((c) => c.key === "employee_name"));
  assert.ok(page.columns.every((c) => !c.key.includes("department_id")));
  assert.deepEqual((await read(custom)).rows, page.rows);

  // An old pack that only lists the hidden key must not grant the business fact.
  save({ ...preset, record_columns: ["department_id"] });
  const denied = await service.cards.getCrystalPayload(custom, card.run_id);
  assert.equal(denied.columns.find((c) => c.key === "retained")?.records_unavailable, "permission");
  await assert.rejects(read(custom), { code: "PII_UNAUTHORIZED" });

  save({ columns: preset.columns, record_columns: ["department_id", "department_id_path"] });
  const legacy = findAccessPack(db, "edited")!;
  assert.deepEqual(validateAccessPackSources(legacy.sources, sources), {
    employee_snapshot: { columns: preset.columns },
  });
  assert.deepEqual(summarizeAccessPack(legacy, sources).drilldown_sources, []);
  assert.deepEqual(effectiveFieldGrants([legacy], sources)[0]?.records, []);
  const workspace = await service.catalog.discoverWorkspace(custom, {
    include_instructions: false,
  });
  assert.deepEqual(workspace.viewer.drilldown_sources, []);
});
