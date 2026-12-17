import { strict as assert } from "node:assert";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { AnalyzeResult } from "../src/kernel/service.ts";
import { narrowPrincipal } from "../src/platform/principal.ts";
import { CATALOG, PRINCIPALS, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, detailD11, viewerB } = PRINCIPALS;
const derivedIndex = { deptPathIndex: undefined };
const VINTAGE_3 = "20261220T000000Z";

const dept = (id: string, path: string, organization: string, parent_id: string | null) => ({
  department_id: id,
  department_name: id,
  department_id_path: path,
  organization,
  parent_id,
});
const D10 = dept("D10", "/1/10/", "Org A", null);
const D11 = dept("D11", "/1/10/11/", "Org A", "D10");
const D20 = dept("D20", "/1/20/", "Org B", null);
const D21 = dept("D21", "/1/20/21/", "Org B", "D20");

function rowsOf(result: AnalyzeResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.rows : [];
}

/** CATALOG with `hc_plan` adopting its stored department id and label columns. */
function labelledCatalog(label: Record<string, unknown>) {
  const plan = CATALOG.sources.hc_plan;
  return {
    ...CATALOG,
    sources: {
      ...CATALOG.sources,
      hc_plan: {
        ...plan,
        org_scope: { ...plan.org_scope, dept_id_column: "department_id" },
        columns: {
          ...plan.columns,
          department_id: { scalar: "string", title: "部门" },
          department_name: { scalar: "string", title: "部门名称", ...label },
        },
      },
    },
  };
}

test("the publication's org directory supplies the department index row-level security uses", () =>
  withKernel(async ({ service }) => {
    assert.deepEqual(await service.getOrgDirectory(admin), {
      organizations: ["Org A", "Org B"],
      departments: [D10, D11, D20, D21],
    });
    // detail_d11 is granted department D11 only; its path comes from the derived index.
    const rows = rowsOf(
      await service.analyze(detailD11, {
        mode: "certified",
        unit_id: "headcount_by_org",
        clock: "2026-10",
      }),
    );
    assert.deepEqual(rows, [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);
  }, derivedIndex));

test("visible directories never reveal organizations or subtrees outside the grant", () =>
  withKernel(async ({ service }) => {
    assert.deepEqual(await service.getOrgDirectory(analystA), {
      organizations: ["Org A"],
      departments: [D10, D11],
    });
    assert.deepEqual(await service.getOrgDirectory(viewerB), {
      organizations: ["Org B"],
      departments: [D20, D21],
    });
    // A department grant holds no whole organization and no ancestor department.
    assert.deepEqual(await service.getOrgDirectory(detailD11), {
      organizations: [],
      departments: [{ ...D11, parent_id: null }],
    });
    const narrowed = await service.getOrgDirectory({
      ...admin,
      orgFilter: { kind: "scoped", department_ids: ["D20"] },
    });
    assert.deepEqual(narrowed, { organizations: [], departments: [D20, D21] });

    // Org-grant ∩ department-filter keeps departments fully owned by the granted organization.
    const inOrgDept = await service.getOrgDirectory({
      ...analystA,
      orgFilter: { kind: "scoped", department_ids: ["D11"] },
    });
    assert.deepEqual(inOrgDept, {
      organizations: [],
      departments: [{ ...D11, parent_id: null }],
    });
    const inOrgRows = rowsOf(
      await service.analyze(
        { ...analystA, orgFilter: { kind: "scoped", department_ids: ["D11"] } },
        { mode: "certified", unit_id: "headcount_by_org", clock: "2026-10" },
      ),
    );
    assert.deepEqual(inOrgRows, [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);

    // A department outside the granted org or a shared ancestor prefix fails closed to 0 rows.
    const foreignDept = rowsOf(
      await service.analyze(
        { ...analystA, orgFilter: { kind: "scoped", department_ids: ["D20"] } },
        { mode: "certified", unit_id: "headcount_by_org", clock: "2026-10" },
      ),
    );
    assert.deepEqual(foreignDept, []);
    const sharedRoot = rowsOf(
      await service.analyze(
        { ...analystA, orgFilter: { kind: "scoped", department_ids: ["/1/"] } },
        { mode: "certified", unit_id: "headcount_by_org", clock: "2026-10" },
      ),
    );
    assert.deepEqual(sharedRoot, []);

    // Symmetric intersection: department grant ∩ owning org filter preserves the department grant.
    const deptInOrg = rowsOf(
      await service.analyze(
        { ...detailD11, orgFilter: { kind: "scoped", organizations: ["Org A"] } },
        { mode: "certified", unit_id: "headcount_by_org", clock: "2026-10" },
      ),
    );
    assert.deepEqual(deptInOrg, [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);
  }, derivedIndex));

test("department labels come only from a declared, public department_name column", () =>
  withKernel(async ({ service, publish }) => {
    await publish(VINTAGE_2, { catalog: labelledCatalog({}) });
    const labelled = await service.getOrgDirectory(admin);
    assert.deepEqual(
      labelled.departments.map((d) => [d.department_id, d.department_name]),
      [
        ["D10", "Platform"],
        ["D11", "D11"],
        ["D20", "Field Sales"],
        ["D21", "D21"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(await service.getOrgDirectory(analystA)), /Field Sales/);

    await publish(VINTAGE_3, { catalog: labelledCatalog({ pii: true }) });
    const withheld = await service.getOrgDirectory(admin);
    assert.ok(withheld.departments.every((d) => d.department_name === d.department_id));
  }, derivedIndex));

test("live governance info reports the current publication, history and caller sensitivities", () =>
  withKernel(async ({ service, publish }) => {
    const before = await service.getLiveGovernanceInfo(analystA);
    assert.equal(before.publication_version, VINTAGE_1);
    assert.deepEqual(before.history_vintages, [VINTAGE_1]);
    assert.deepEqual(before.sensitivities, []);
    assert.equal(before.watermarks.staff, "2026-11");

    await publish(VINTAGE_2, { watermarks: { staff: "2026-12" } });
    const after = await service.getLiveGovernanceInfo(admin);
    assert.equal(after.publication_version, VINTAGE_2);
    assert.deepEqual(after.history_vintages, [VINTAGE_2, VINTAGE_1]);
    assert.deepEqual(after.sensitivities, ["restricted_perf"]);
    assert.equal(after.watermarks.staff, "2026-12");
  }));

test("the kernel governance directory serves account services without the semantic catalog", () =>
  withKernel(async ({ service }) => {
    await service.getOrgDirectory(admin);
    const governance = service.governance();
    assert.deepEqual(governance.sensitiveDomains(), [
      { id: "restricted_perf" },
      { id: "restricted_detail", allowed_roles: ["analyst", "admin"] },
    ]);
    for (const id of ["staff", "pulse", "score", "headcount_by_org"])
      assert.equal(governance.hasPublicMember(id), true, id);
    for (const id of ["employee_name", "perf_rating", "missing_member"])
      assert.equal(governance.hasPublicMember(id), false, id);
  }));

test("the audit overview is admin-only and aggregates the kernel audit log", () =>
  withKernel(async ({ service }) => {
    await service.analyze(detailD11, {
      mode: "certified",
      unit_id: "headcount_by_org",
      clock: "2026-10",
    });
    assert.throws(
      () => service.getAuditOverview(analystA, {}),
      (e: unknown) => e instanceof KernelRequestError && e.status === 403,
    );
    const overview = service.getAuditOverview(admin, {});
    assert.equal(overview.overview.count, 1);
    assert.equal(overview.overview.active_users, 1);
    assert.deepEqual(
      overview.by_user.map((u) => [u.user_id, u.count]),
      [["detail_d11", 1]],
    );
    assert.deepEqual(
      overview.by_action.map((a) => [a.action, a.count]),
      [["analyze", 1]],
    );
    assert.equal(overview.recent_total, 1);
    assert.equal(overview.recent[0]?.unit_id, "headcount_by_org");
    assert.equal(service.getAuditOverview(admin, { user_id: "admin" }).overview.count, 0);
    assert.throws(() => service.getAuditOverview(admin, { days: 0 }));
  }));

test("P0-B: null organization/dept_id and malformed dept_path prefixes poison orgsByDeptPath fail-closed", () =>
  withKernel(async ({ service, dir, publish }) => {
    const narrowed = narrowPrincipal(analystA, {
      kind: "scoped",
      department_ids: ["/1/10/11/"],
    });
    // Baseline: before injecting any unowned row, Org A narrowing to D11 returns 3 real rows.
    assert.deepEqual(
      rowsOf(
        await service.analyze(narrowed, {
          mode: "certified",
          unit_id: "headcount_by_org",
          clock: "2026-10",
        }),
      ),
      [{ org_name: { value: "Org A" }, headcount: { value: 3 } }],
    );

    await publish(VINTAGE_2);
    const staff = join(dir, "data", "versions", VINTAGE_2, "staff.parquet");
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      // Parenthesize the LIMIT 1 branch so all 33 original rows are preserved + 1 NULL-org orphan row.
      await conn.run(
        `COPY (
          SELECT * FROM read_parquet('${staff}')
          UNION ALL (
            SELECT * REPLACE (
              'E_NULL' AS employee_id,
              'Null Org' AS employee_name,
              CAST(NULL AS VARCHAR) AS org_name,
              CAST(NULL AS VARCHAR) AS department_id,
              '/1/10/11/orphan' AS dept_path
            )
            FROM read_parquet('${staff}') LIMIT 1
          )
        ) TO '${staff}.next' (FORMAT parquet)`,
      );
      await rename(`${staff}.next`, staff);
      const check = await conn.runAndReadAll(
        `SELECT count(*)::INT AS total,
                count(*) FILTER (WHERE org_name IS NULL AND department_id IS NULL AND dept_path = '/1/10/11/orphan')::INT AS orphans,
                count(*) FILTER (WHERE starts_with(dept_path, '/1/10/11/'))::INT AS subtree
         FROM read_parquet('${staff}')`,
      );
      const stats = check.getRowObjectsJson()[0] as {
        total: number;
        orphans: number;
        subtree: number;
      };
      assert.deepEqual(stats, { total: 34, orphans: 1, subtree: 10 });
    } finally {
      conn.closeSync();
      duck.closeSync();
    }

    // Org A user narrowing to D11 (/1/10/11/) must fail closed because an unowned NULL-org row
    // matches starts_with(dept_path, '/1/10/11/').
    const rows = rowsOf(
      await service.analyze(narrowed, {
        mode: "certified",
        unit_id: "headcount_by_org",
        clock: "2026-10",
      }),
    );
    assert.deepEqual(rows, []);
  }, derivedIndex));
