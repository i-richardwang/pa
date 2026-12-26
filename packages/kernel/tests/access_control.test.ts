import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  analysisAccessSubsumes,
  clausesWithin,
  orgScopeWithin,
  projectCatalogForViewer,
} from "../src/engine/access.ts";
import { defineCatalog, structuralColumns, type Catalog } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { extractPolicy, parsePolicy, policyMeet } from "../src/engine/policy.ts";
import {
  checkDefinition,
  typeCheckAnalysis,
  typeCheckDrilldown,
} from "../src/engine/type_checker.ts";
import type { AnalysisViewer, DrilldownViewer } from "../src/engine/types.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { defaultDisposition, KernelError } from "../src/protocol/types.ts";
import { demo } from "./demo.ts";
import { buildFixture, cohortSplitUnit, plain, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());

const NOV: ClockSpec = { kind: "point", at: "2026-11" };
const SEP: ClockSpec = { kind: "point", at: "2026-09" };

const recipe = (steps: unknown[], extra: Record<string, unknown> = {}) =>
  compileHybridUnit({ id: "probe", title: "探查", steps, ...extra });

describe("1 · source-level allowlist enforcement", () => {
  test("rejects unauthorized sources with neutral ACCESS_UNAUTHORIZED without leaking other source names", () => {
    const viewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "only_staff",
      org_clauses: [],
      sources: { staff_snapshot: ["org_name", "fte"] },
    };
    const unauthorizedUnits = [
      recipe([
        { id: "p", op: "scan", source: "headcount_plan", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "p",
          by: ["org_name"],
          measures: { planned: { op: "sum", column: "planned_headcount" } },
        },
      ]),
      recipe([
        {
          id: "q",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
      ]),
      recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "v",
          op: "attach_survival",
          from: "s",
          source: "employment_survival",
          time: "at(clock)",
          entity_col: "employee_id",
          right_prefix: "sv_",
        },
        { id: "a", op: "aggregate", from: "v", by: [], measures: { n: { op: "count" } } },
      ]),
    ];

    for (const u of unauthorizedUnits) {
      const res = typeCheckAnalysis({
        unit: u,
        catalog: fx.catalog,
        registry: new UnitRegistry(),
        viewer,
        clock: NOV,
        manifest: fx.manifest,
      });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      const diag = res.diagnostics.find((d) => d.code === "ACCESS_UNAUTHORIZED");
      assert.ok(diag, JSON.stringify(res.diagnostics));
      assert.equal(diag.disposition, "stop_and_explain");
      assert.equal(defaultDisposition("ACCESS_UNAUTHORIZED"), "stop_and_explain");
      const text = `${diag.message} ${diag.suggestion}`;
      assert.ok(text.includes("staff_snapshot"), text);
      for (const secret of ["promotions", "terminations", "offers"])
        assert.ok(!text.includes(secret), `leaked unauthorized source ${secret}: ${text}`);
    }

    // Probing a nonexistent source also lists only authorized sources.
    const unknown = typeCheckAnalysis({
      unit: recipe([{ id: "s", op: "scan", source: "no_such_source", time: "at(clock)" }]),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(unknown.ok, false);
    if (!unknown.ok) {
      const text = JSON.stringify(unknown.diagnostics);
      assert.ok(text.includes("staff_snapshot"));
      assert.ok(!text.includes("headcount_plan"));
      assert.ok(!text.includes("promotions"));
    }

    // Empty source grant leaks no source names at all.
    const emptyViewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "nobody",
      org_clauses: [],
      sources: {},
    };
    const blocked = typeCheckAnalysis({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "a", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
      ]),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: emptyViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED");
      assert.equal(blocked.diagnostics[0]?.disposition, "stop_and_explain");
      assert.ok(!blocked.diagnostics[0]?.suggestion.includes("headcount_plan"));
    }
  });
});

describe("2 · column-level allowlist enforcement", () => {
  test("admits metrics using granted columns while rejecting missing columns without leaking titles or enum domains", () => {
    const orderedCatalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          columns: {
            ...fx.catalog.sources.staff_snapshot!.columns,
            perf_rating: {
              scalar: "string",
              title: "机密绩效评级",
              ordered_values: ["S", "A", "B", "C"],
            },
          },
        },
      },
    });
    const viewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "partial_cols",
      org_clauses: [],
      sources: {
        staff_snapshot: ["org_name", "fte"],
        headcount_plan: ["org_name"],
        enps_survey: ["org_name"],
      },
    };

    const allowed = typeCheckAnalysis({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: { total_fte: { op: "sum", column: "fte" } },
        },
      ]),
      catalog: orderedCatalog,
      registry: new UnitRegistry(),
      viewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(allowed.ok, true);

    const probes = [
      // Closed-domain equality probe on unauthorized column.
      recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "perf_rating = 'INVALID_ENUM'" },
        { id: "a", op: "aggregate", from: "f", by: [], measures: { n: { op: "count" } } },
      ]),
      // Ordered comparison probe on unauthorized column.
      recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "perf_rating >= 'INVALID_ENUM'" },
        { id: "a", op: "aggregate", from: "f", by: [], measures: { n: { op: "count" } } },
      ]),
      // Unauthorized column on org_aggregate source (CohortRelation).
      recipe([
        { id: "p", op: "scan", source: "headcount_plan", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "p",
          by: ["org_name"],
          measures: { hc: { op: "sum", column: "planned_headcount" } },
        },
      ]),
      // Unauthorized answer column on strict_anonymous survey produces only ACCESS_UNAUTHORIZED.
      recipe([
        {
          id: "q",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["org_name"],
          measures: { avg_s: { op: "avg", column: "score" } },
        },
      ]),
      // Unauthorized slice filter on strict_anonymous survey produces only ACCESS_UNAUTHORIZED.
      recipe([
        {
          id: "q",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          where: "tenure_band = '0-1y'",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
      ]),
    ];

    for (const u of probes) {
      const res = typeCheckAnalysis({
        unit: u,
        catalog: orderedCatalog,
        registry: new UnitRegistry(),
        viewer,
        clock: SEP,
        manifest: fx.manifest,
      });
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.ok(
        res.diagnostics.every((d) => d.code === "ACCESS_UNAUTHORIZED"),
        JSON.stringify(res.diagnostics),
      );
      const serialized = JSON.stringify(res.diagnostics);
      assert.ok(!serialized.includes("机密绩效评级"), serialized);
      assert.ok(!serialized.includes("INVALID_ENUM"), serialized);
      assert.ok(!serialized.includes("DOMAIN_VIOLATION"), serialized);
    }
  });
});

describe("3 · implicit structural columns auto-included while person keys stay pseudonymized", () => {
  test("business-only allowlist executes with time_column, entity_key, dept_path and default_predicate", async () => {
    const minimalViewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "minimal_analyst",
      org_clauses: [{ orgs: [], dept_ids: ["10"] }],
      sources: { staff_snapshot: ["fte"] },
    };
    assert.deepEqual(structuralColumns(fx.catalog.sources.staff_snapshot!), [
      "department_id",
      "dept_path",
      "employee_id",
      "employee_type",
      "org_name",
      "snapshot_month",
    ]);

    const summary = recipe([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "a",
        op: "aggregate",
        from: "s",
        by: ["org_name"],
        measures: {
          headcount: { op: "count_distinct", column: "employee_id" },
          total_fte: { op: "sum", column: "fte" },
        },
      },
    ]);
    const exec = await executeUnit({
      instance: fx.instance,
      unit: summary,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: minimalViewer,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(exec.ok, JSON.stringify(!exec.ok && exec.diagnostics));
    const rows = plain(exec.result.rows);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.org_name, "Org A");
    assert.ok(Number(rows[0]!.headcount) > 0);
    assert.ok(Number(rows[0]!.total_fte) > 0);

    // `employee_id` stays pseudonymized in analysis mode even though it is structurally admitted.
    const leak = typeCheckAnalysis({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["employee_id"],
          measures: { n: { op: "count" } },
        },
      ]),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: minimalViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(leak.ok, false);
    if (!leak.ok) assert.ok(leak.diagnostics.some((d) => d.code === "IDENTITY_LEAK_FORBIDDEN"));

    // Non-structural columns not in the allowlist are still denied.
    const ungranted = typeCheckAnalysis({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["job_level"],
          measures: { n: { op: "count" } },
        },
      ]),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: minimalViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(ungranted.ok, false);
    if (!ungranted.ok)
      assert.ok(ungranted.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));
  });
});

describe("4 · AnalysisViewer vs DrilldownViewer isolation", () => {
  test("AnalysisViewer never releases PII even when a PII column is erroneously placed in sources", () => {
    const trickedAnalysis: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "misconfigured_analysis",
      org_clauses: [],
      sources: { staff_snapshot: ["org_name", "employee_name"] },
    };
    const piiUnit = recipe([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "o", op: "select", from: "s", cols: ["employee_name"] },
    ]);
    const res = typeCheckAnalysis({
      unit: piiUnit,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: trickedAnalysis,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: false,
    });
    assert.equal(res.ok, false);
    if (!res.ok) assert.ok(res.diagnostics.some((d) => d.code === "PII_UNAUTHORIZED"));
  });

  test("DrilldownViewer releases only explicitly granted pii_columns and scopes DrillLineage.readable_columns", () => {
    const dualPiiCatalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          columns: {
            ...fx.catalog.sources.staff_snapshot!.columns,
            phone: { scalar: "string", title: "手机号", pii: true },
          },
        },
      },
    });
    const drillViewer: DrilldownViewer = {
      mode: "drilldown",
      viewer_id: "scoped_drilldown",
      org_clauses: [],
      sources: {
        staff_snapshot: {
          // Placing `phone` in `columns` must never grant PII access.
          columns: ["org_name", "fte", "phone"],
          pii_columns: ["employee_name"],
        },
      },
    };

    const allowName = typeCheckDrilldown({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "o", op: "select", from: "s", cols: ["employee_id", "employee_name", "fte"] },
      ]),
      catalog: dualPiiCatalog,
      registry: new UnitRegistry(),
      viewer: drillViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(allowName.ok, true);

    const denyPhone = typeCheckDrilldown({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "o", op: "select", from: "s", cols: ["employee_id", "phone"] },
      ]),
      catalog: dualPiiCatalog,
      registry: new UnitRegistry(),
      viewer: drillViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(denyPhone.ok, false);
    if (!denyPhone.ok) assert.ok(denyPhone.diagnostics.some((d) => d.code === "PII_UNAUTHORIZED"));

    const denyPerf = typeCheckDrilldown({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "o", op: "select", from: "s", cols: ["perf_rating"] },
      ]),
      catalog: dualPiiCatalog,
      registry: new UnitRegistry(),
      viewer: drillViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(denyPerf.ok, false);
    if (!denyPerf.ok) assert.ok(denyPerf.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));

    // DrillLineage.readable_columns reflects only authorized columns.
    const aggCheck = typeCheckDrilldown({
      unit: recipe([
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "a", op: "aggregate", from: "s", by: ["org_name"], measures: { n: { op: "count" } } },
      ]),
      catalog: dualPiiCatalog,
      registry: new UnitRegistry(),
      viewer: drillViewer,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(aggCheck.ok);
    const lineage =
      aggCheck.checked.output.type.layer === "cohort"
        ? aggCheck.checked.output.type.drill_source
        : undefined;
    assert.ok(lineage);
    assert.ok(lineage.readable_columns.includes("employee_name"));
    assert.ok(lineage.readable_columns.includes("employee_id"));
    assert.ok(lineage.readable_columns.includes("fte"));
    assert.ok(!lineage.readable_columns.includes("phone"));
    assert.ok(!lineage.readable_columns.includes("perf_rating"));
    assert.ok(!lineage.readable_columns.includes("job_level"));
  });

  test("typeCheckAnalysis defaults require_aggregated to true", () => {
    const rawScan = recipe([{ id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" }]);
    const res = typeCheckAnalysis({
      unit: rawScan,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(res.ok, false);
    if (!res.ok)
      assert.ok(res.diagnostics.some((d) => d.code === "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN"));
  });
});

describe("5 · exact accessed_sources tracking", () => {
  test("records only actually referenced columns and implicit scan columns, excluding unused table columns", () => {
    const simple = recipe([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      { id: "p", op: "select", from: "s", cols: ["org_name", "employee_id", "job_level"] },
      {
        id: "a",
        op: "aggregate",
        from: "p",
        by: ["org_name"],
        measures: { n: { op: "count_distinct", column: "employee_id" } },
      },
    ]);
    const wide = typeCheckAnalysis({
      unit: simple,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(wide.ok);
    // `job_level` was projected by `select` but never used by `aggregate`, so it is NOT accessed.
    assert.deepEqual(wide.checked.accessed_sources, {
      staff_snapshot: ["employee_id", "employee_type", "org_name", "snapshot_month"],
    });

    // Under dept-scoped RLS, `dept_path` is implicitly scanned and recorded.
    const scoped = typeCheckAnalysis({
      unit: simple,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.deptA,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(scoped.ok);
    assert.deepEqual(scoped.checked.accessed_sources, {
      staff_snapshot: ["dept_path", "employee_id", "employee_type", "org_name", "snapshot_month"],
    });

    // Multi-source join + attach_survival tracks exact columns per source.
    const cohort = typeCheckAnalysis({
      unit: cohortSplitUnit(),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(cohort.ok);
    assert.deepEqual(Object.keys(cohort.checked.accessed_sources), [
      "employment_survival",
      "promotions",
      "staff_snapshot",
    ]);
    assert.ok(!cohort.checked.accessed_sources.staff_snapshot!.includes("perf_rating"));
    assert.ok(!cohort.checked.accessed_sources.staff_snapshot!.includes("fte"));
    assert.ok(!cohort.checked.accessed_sources.promotions!.includes("from_level"));
    assert.ok(cohort.checked.accessed_sources.employment_survival!.includes("employee_id"));
    assert.ok(cohort.checked.accessed_sources.employment_survival!.includes("employment_status"));

    // Count(*) over all_history still records the source key so access subsumption never bypasses table grant.
    const bareCount = typeCheckAnalysis({
      unit: recipe([
        { id: "p", op: "scan", source: "headcount_plan", time: "all_history" },
        { id: "a", op: "aggregate", from: "p", by: [], measures: { n: { op: "count" } } },
      ]),
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(bareCount.ok);
    assert.deepEqual(bareCount.checked.accessed_sources, { headcount_plan: [] });
    assert.equal(
      analysisAccessSubsumes(
        {
          mode: "analysis",
          viewer_id: "no_plan",
          org_clauses: [],
          sources: { staff_snapshot: [] },
        },
        { org_clauses: [], accessed_sources: bareCount.checked.accessed_sources },
        fx.catalog,
      ),
      false,
    );
  });
});

describe("6 · projectCatalogForViewer capability matrix and analysisAccessSubsumes", () => {
  test("computes groupable, filterable and enumerable accurately across roles, tiers and partial allowlists", () => {
    const partialDemoViewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "scoped_demo",
      org_clauses: [],
      sources: {
        employee_snapshot: ["organization_name", "department_name", "age", "gender", "fte"],
        employment_survival: ["employment_type"],
        q12_survey: ["organization_name", "job_family_name", "q01_score"],
      },
    };
    const { sources, effectivePolicy } = projectCatalogForViewer(
      demo.catalog,
      demo.policy,
      partialDemoViewer,
    );

    // Unauthorized sources vanish completely from both sources and effectivePolicy.
    assert.deepEqual(sources.map((s) => s.id).sort(), [
      "employee_snapshot",
      "employment_survival",
      "q12_survey",
    ]);
    assert.deepEqual(Object.keys(effectivePolicy.sources).sort(), [
      "employee_snapshot",
      "employment_survival",
      "q12_survey",
    ]);

    const byId = new Map(sources.map((s) => [s.id, s]));
    const snap = byId.get("employee_snapshot")!;
    const snapCols = new Map(snap.columns.map((c) => [c.name, c]));

    // Zero leakage of PII or unauthorized columns.
    assert.equal(snapCols.has("employee_name"), false);
    assert.equal(snapCols.has("job_title"), false);
    assert.equal(snapCols.has("work_location"), false);
    assert.equal("withheld_columns" in snap, false);
    assert.equal("withheld_titles" in snap, false);
    assert.equal(effectivePolicy.sources.employee_snapshot!.columns.employee_name, undefined);
    assert.equal(effectivePolicy.sources.employee_snapshot!.columns.job_title, undefined);

    // Structural columns are present, with appropriate capabilities.
    assert.deepEqual(
      {
        groupable: snapCols.get("organization_name")!.groupable,
        filterable: snapCols.get("organization_name")!.filterable,
        enumerable: snapCols.get("organization_name")!.enumerable,
      },
      { groupable: true, filterable: true, enumerable: true },
    );
    assert.deepEqual(
      {
        groupable: snapCols.get("department_id")!.groupable,
        filterable: snapCols.get("department_id")!.filterable,
        enumerable: snapCols.get("department_id")!.enumerable,
      },
      { groupable: false, filterable: false, enumerable: false },
    );
    assert.deepEqual(
      {
        groupable: snapCols.get("period_month")!.groupable,
        filterable: snapCols.get("period_month")!.filterable,
        enumerable: snapCols.get("period_month")!.enumerable,
      },
      { groupable: false, filterable: false, enumerable: false },
    );
    assert.deepEqual(
      {
        groupable: snapCols.get("employee_id")!.groupable,
        filterable: snapCols.get("employee_id")!.filterable,
        enumerable: snapCols.get("employee_id")!.enumerable,
        identity: snapCols.get("employee_id")!.identity,
      },
      { groupable: false, filterable: false, enumerable: false, identity: "entity_key" },
    );
    // Numeric attributes allow grouping and filtering without value enumeration.
    assert.deepEqual(
      {
        groupable: snapCols.get("age")!.groupable,
        filterable: snapCols.get("age")!.filterable,
        enumerable: snapCols.get("age")!.enumerable,
      },
      { groupable: true, filterable: true, enumerable: false },
    );

    // Hierarchies trim out unauthorized columns (`job` disappears completely since neither level is granted).
    assert.deepEqual(snap.org_hierarchy, ["organization_name", "department_name"]);
    assert.deepEqual(
      snap.hierarchies?.map((h) => h.id),
      ["org"],
    );

    // `entity_survival` columns are never enumerable.
    const surv = byId.get("employment_survival")!;
    const empType = surv.columns.find((c) => c.name === "employment_type")!;
    assert.equal(empType.groupable, true);
    assert.equal(empType.filterable, true);
    assert.equal(empType.enumerable, false);

    // `strict_anonymous` survey: only visible safe slices are groupable/filterable/enumerable; answers are none.
    const q12 = byId.get("q12_survey")!;
    assert.deepEqual(q12.safe_slice_dimensions, ["job_family_name", "organization_name"]);
    const q12Cols = new Map(q12.columns.map((c) => [c.name, c]));
    assert.equal(q12Cols.has("department_name"), false);
    assert.equal(q12Cols.has("q02_score"), false);
    assert.deepEqual(
      {
        groupable: q12Cols.get("job_family_name")!.groupable,
        filterable: q12Cols.get("job_family_name")!.filterable,
        enumerable: q12Cols.get("job_family_name")!.enumerable,
      },
      { groupable: true, filterable: true, enumerable: true },
    );
    assert.deepEqual(
      {
        groupable: q12Cols.get("q01_score")!.groupable,
        filterable: q12Cols.get("q01_score")!.filterable,
        enumerable: q12Cols.get("q01_score")!.enumerable,
      },
      { groupable: false, filterable: false, enumerable: false },
    );

    // `groupable: false` on a visible string column remains filterable & enumerable, not groupable.
    const customCat = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          columns: {
            ...fx.catalog.sources.staff_snapshot!.columns,
            job_level: { scalar: "string", title: "职级", groupable: false },
          },
        },
      },
    });
    const customProj = projectCatalogForViewer(customCat, extractPolicy(customCat), VIEWERS.all);
    const jl = customProj.sources
      .find((s) => s.id === "staff_snapshot")!
      .columns.find((c) => c.name === "job_level")!;
    assert.deepEqual(
      { groupable: jl.groupable, filterable: jl.filterable, enumerable: jl.enumerable },
      { groupable: false, filterable: true, enumerable: true },
    );

    // A source whose implicit scan reads a PII column vanishes completely from projection.
    const piiPredCat: Catalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...fx.catalog.sources.staff_snapshot!,
          default_predicate: {
            kind: "binary",
            op: "neq",
            left: { kind: "col", name: "employee_name" },
            right: { kind: "lit", value: "X" },
          },
        },
      },
    });
    const piiProj = projectCatalogForViewer(piiPredCat, extractPolicy(piiPredCat), VIEWERS.all);
    assert.equal(
      piiProj.sources.some((s) => s.id === "staff_snapshot"),
      false,
    );
  });

  test("clausesWithin, orgScopeWithin and analysisAccessSubsumes verify scope and column coverage", () => {
    assert.equal(
      orgScopeWithin({ kind: "scoped", organizations: ["Org A"] }, { kind: "all" }),
      true,
    );
    assert.equal(
      orgScopeWithin({ kind: "all" }, { kind: "scoped", organizations: ["Org A"] }),
      false,
    );
    assert.equal(
      orgScopeWithin(
        { kind: "scoped", organizations: ["Org A"] },
        { kind: "scoped", organizations: ["Org A", "Org B"] },
      ),
      true,
    );
    assert.equal(
      clausesWithin(
        [
          { orgs: ["Org A"], dept_ids: [] },
          { orgs: [], dept_ids: ["10"] },
        ],
        [{ orgs: ["Org A"], dept_ids: [] }],
      ),
      true,
    );

    const recorded = {
      org_clauses: [{ orgs: ["Org A"], dept_ids: [] }],
      accessed_sources: {
        staff_snapshot: ["employee_id", "employee_type", "fte", "org_name", "snapshot_month"],
      },
    };
    const sameBizViewer: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "u1",
      org_clauses: [{ orgs: ["Org A", "Org B"], dept_ids: [] }],
      sources: { staff_snapshot: ["fte"] },
    };
    // With catalog, structural columns of a granted source are recognized.
    assert.equal(analysisAccessSubsumes(sameBizViewer, recorded, fx.catalog), true);
    // Without catalog, missing explicit structural columns fail closed.
    assert.equal(analysisAccessSubsumes(sameBizViewer, recorded), false);
    // Narrower org scope does not subsume.
    assert.equal(
      analysisAccessSubsumes(
        { ...sameBizViewer, org_clauses: [{ orgs: ["Org B"], dept_ids: [] }] },
        recorded,
        fx.catalog,
      ),
      false,
    );
    // Missing business column does not subsume.
    assert.equal(
      analysisAccessSubsumes(
        { ...sameBizViewer, sources: { staff_snapshot: ["job_level"] } },
        recorded,
        fx.catalog,
      ),
      false,
    );
    // `sources: "all"` subsumes when org_clauses subsume.
    assert.equal(analysisAccessSubsumes(VIEWERS.all, recorded, fx.catalog), true);
  });
});

describe("7 · policyMeet algebraic laws and schema rejection of legacy sensitivity fields", () => {
  test("policyMeet is idempotent, commutative, associative and monotonically tightening without sensitivity", () => {
    const base = extractPolicy(fx.catalog);
    const tightened = parsePolicy({
      sources: {
        ...base.sources,
        enps_survey: {
          ...base.sources.enps_survey!,
          k_anonymity: 12,
          strict_slice_keys: ["org_name"],
        },
        staff_snapshot: {
          ...base.sources.staff_snapshot!,
          k_anonymity: 5,
          columns: {
            ...base.sources.staff_snapshot!.columns,
            perf_rating: { pii: true },
          },
        },
      },
    });
    const pruned = parsePolicy({
      sources: {
        ...base.sources,
        staff_snapshot: {
          ...base.sources.staff_snapshot!,
          columns: Object.fromEntries(
            Object.entries(base.sources.staff_snapshot!.columns).filter(([k]) => k !== "job_level"),
          ),
        },
      },
    });
    const set = [base, tightened, pruned];
    for (const a of set) {
      assert.deepEqual(policyMeet(a, a), a);
      for (const b of set) {
        const ab = policyMeet(a, b);
        assert.deepEqual(ab, policyMeet(b, a));
        assert.deepEqual(policyMeet(ab, a), ab);
        for (const c of set) assert.deepEqual(policyMeet(ab, c), policyMeet(a, policyMeet(b, c)));
      }
    }
    const met = policyMeet(policyMeet(base, tightened), pruned);
    assert.equal(met.sources.enps_survey!.k_anonymity, 12);
    assert.deepEqual(met.sources.enps_survey!.strict_slice_keys, ["org_name"]);
    assert.equal(met.sources.staff_snapshot!.k_anonymity, 5);
    assert.equal(met.sources.staff_snapshot!.columns.perf_rating!.pii, true);
    assert.equal(met.sources.staff_snapshot!.columns.job_level, undefined);

    // Legacy `sensitivity` / `sensitivity_domains` fields are strictly rejected by schemas.
    assert.throws(
      () => parsePolicy({ ...base, sensitivity_domains: { x: { title: "X" } } }),
      KernelError,
    );
    assert.throws(
      () =>
        defineCatalog({
          sources: {
            ...fx.catalog.sources,
            headcount_plan: { ...fx.catalog.sources.headcount_plan!, sensitivity: ["restricted"] },
          },
        }),
      KernelError,
    );
  });

  test("checkDefinition only accepts AnalysisViewer and rejects units using unauthorized columns", () => {
    const u = recipe([
      { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
      {
        id: "a",
        op: "aggregate",
        from: "s",
        by: ["perf_rating"],
        measures: { n: { op: "count" } },
      },
    ]);
    const denied = checkDefinition({
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.noPerf,
      manifest: fx.manifest,
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED");
    const allowed = checkDefinition({
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok)
      assert.ok(allowed.checked.accessed_sources.staff_snapshot?.includes("perf_rating"));
  });
});

// Compile-time type guard assertions (checked by `tsc`, zero runtime cost).
export function _compileTimeTypeChecks(
  drillViewer: DrilldownViewer,
  analysisViewer: AnalysisViewer,
  unit: ReturnType<typeof recipe>,
) {
  // @ts-expect-error DrilldownViewer is forbidden in projectCatalogForViewer.
  projectCatalogForViewer(fx.catalog, extractPolicy(fx.catalog), drillViewer);
  checkDefinition({
    unit,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    // @ts-expect-error DrilldownViewer is forbidden in checkDefinition.
    viewer: drillViewer,
    manifest: fx.manifest,
  });
  typeCheckAnalysis({
    unit,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    // @ts-expect-error DrilldownViewer is forbidden in typeCheckAnalysis.
    viewer: drillViewer,
    clock: NOV,
    manifest: fx.manifest,
  });
  typeCheckDrilldown({
    unit,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    // @ts-expect-error AnalysisViewer is forbidden in typeCheckDrilldown.
    viewer: analysisViewer,
    clock: NOV,
    manifest: fx.manifest,
  });
  // @ts-expect-error DrilldownViewer is forbidden in analysisAccessSubsumes.
  analysisAccessSubsumes(drillViewer, { org_clauses: [], accessed_sources: {} });
}
