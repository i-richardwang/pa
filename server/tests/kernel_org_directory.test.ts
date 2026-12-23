import { strict as assert } from "node:assert";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import type { ScopedOrgScope } from "@pa/kernel/protocol";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import type { Principal } from "../src/platform/principal.ts";
import { CATALOG, PRINCIPALS, seal, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, detailD11, viewerB } = PRINCIPALS;
const VINTAGE_3 = "20261220T000000Z";
const VINTAGE_4 = "20261221T000000Z";

const dept = (id: string, path: string, organization: string, parent_id: string | null) => ({
  department_id: id,
  department_name: id,
  department_id_path: path,
  organization,
  parent_id,
});
const D10 = dept("D10", "/1/D10/", "Org A", null);
const D11 = dept("D11", "/1/D10/D11/", "Org A", "D10");
const D20 = dept("D20", "/1/D20/", "Org B", null);
const D21 = dept("D21", "/1/D20/D21/", "Org B", "D20");

function rowsOf(result: CardResult) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.ok ? result.payload.rows : [];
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
        org_scope: {
          ...plan.org_scope,
          dept_id_column: "department_id",
          dept_label_column: "department_name",
        },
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
    assert.deepEqual(await service.publications.getOrgDirectory(admin), {
      organizations: ["Org A", "Org B"],
      departments: [D10, D11, D20, D21],
    });
    // detail_d11 is granted department D11 only; its path comes from the derived index.
    const rows = rowsOf(
      await service.queries.runAlgebraicQuery(detailD11, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
      }),
    );
    assert.deepEqual(rows, [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);
  }));

test("visible directories never reveal organizations or subtrees outside the grant", () =>
  withKernel(async ({ service }) => {
    assert.deepEqual(await service.publications.getOrgDirectory(analystA), {
      organizations: ["Org A"],
      departments: [D10, D11],
    });
    assert.deepEqual(await service.publications.getOrgDirectory(viewerB), {
      organizations: ["Org B"],
      departments: [D20, D21],
    });
    // A department grant holds no whole organization and no ancestor department.
    assert.deepEqual(await service.publications.getOrgDirectory(detailD11), {
      organizations: [],
      departments: [{ ...D11, parent_id: null }],
    });
    const subtree = await service.publications.getOrgDirectory({
      ...admin,
      orgScope: { kind: "scoped", organizations: [], department_ids: ["D20"] },
    });
    assert.deepEqual(subtree, { organizations: [], departments: [D20, D21] });
  }));

test("a view's organization scope conjoins with the grant and is checked only when written", () =>
  withKernel(async ({ service }) => {
    const query = { metrics: ["headcount_by_org"], clock: "2026-10" };
    const depts = (...department_ids: string[]) => [{ kind: "scoped" as const, department_ids }];
    const orgs = (...organizations: string[]) => [{ kind: "scoped" as const, organizations }];
    const run = (principal: Principal, org_scope: ScopedOrgScope[]) =>
      service.queries.runAlgebraicQuery(principal, { ...query, org_scope });

    // Org grant ∧ a department of that organization keeps the department's rows.
    assert.deepEqual(rowsOf(await run(analystA, depts("D11"))), [
      { org_name: { value: "Org A" }, headcount: { value: 3 } },
    ]);
    // Clauses conjoin: Org A ∧ D20 (inside Org B) admits nothing, without consulting any tree.
    assert.deepEqual(rowsOf(await run(admin, [...orgs("Org A"), ...depts("D20")])), []);

    // Writing a scope is authoring: it may name only what the writer's directory shows.
    for (const [principal, scope] of [
      [analystA, depts("D20")],
      [detailD11, orgs("Org A")],
      [admin, depts("no_such_department")],
    ] as const) {
      const refused = await run(principal, scope);
      assert.ok(!refused.ok);
      assert.deepEqual(
        refused.diagnostics.map((d) => d.code),
        ["PARAM_INVALID"],
      );
      assert.match(refused.diagnostics[0]!.message, /^未知(组织|部门 ID)「/);
    }

    // A replay never asks the viewer's directory: a saved scope outside it admits no rows, and a
    // saved scope wider than the grant leaves the grant standing.
    const shared = async (org_scope: ScopedOrgScope[]) => {
      const result = await run(admin, org_scope);
      assert.ok(result.ok);
      const saved = await service.views.saveArtifact(admin, {
        run_id: result.payload.run_id,
        visibility: "shared",
      });
      assert.deepEqual(saved.view_spec.org_scope, org_scope);
      return { artifact_id: saved.id };
    };
    const foreign = await service.queries.runArtifactCard(analystA, await shared(depts("D20")));
    assert.ok(foreign.ok);
    assert.deepEqual(foreign.payload.rows, []);
    assert.deepEqual(foreign.payload.view_spec.org_scope, depts("D20"));
    const owning = await service.queries.runArtifactCard(detailD11, await shared(orgs("Org A")));
    assert.deepEqual(rowsOf(owning), [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);
  }));

test("department labels come only from the public column org_scope declares", () =>
  withKernel(async ({ service, publish }) => {
    await publish(VINTAGE_2, { catalog: labelledCatalog({}) });
    const labelled = await service.publications.getOrgDirectory(admin);
    assert.deepEqual(
      labelled.departments.map((d) => [d.department_id, d.department_name]),
      [
        ["D10", "Platform"],
        ["D11", "D11"],
        ["D20", "Field Sales"],
        ["D21", "D21"],
      ],
    );
    assert.doesNotMatch(
      JSON.stringify(await service.publications.getOrgDirectory(analystA)),
      /Field Sales/,
    );

    const undeclared = labelledCatalog({});
    const { dept_label_column: _label, ...org_scope } = undeclared.sources.hc_plan.org_scope;
    const hc_plan = { ...undeclared.sources.hc_plan, org_scope };
    for (const [vintage, catalog] of [
      [VINTAGE_3, labelledCatalog({ pii: true })],
      [VINTAGE_4, { ...undeclared, sources: { ...undeclared.sources, hc_plan } }],
    ] as const) {
      await publish(vintage, { catalog });
      const withheld = await service.publications.getOrgDirectory(admin);
      assert.ok(withheld.departments.every((d) => d.department_name === d.department_id));
    }
  }));

test("live governance info reports the current publication, history and caller sensitivities", () =>
  withKernel(async ({ service, publish }) => {
    const before = await service.catalog.getLiveGovernanceInfo(analystA);
    assert.equal(before.publication_version, VINTAGE_1);
    assert.deepEqual(before.history_vintages, [VINTAGE_1]);
    assert.deepEqual(before.sensitivities, []);
    assert.equal(before.watermarks.staff, "2026-11");

    await publish(VINTAGE_2, { watermarks: { staff: "2026-12" } });
    const after = await service.catalog.getLiveGovernanceInfo(admin);
    assert.equal(after.publication_version, VINTAGE_2);
    assert.deepEqual(after.history_vintages, [VINTAGE_2, VINTAGE_1]);
    assert.deepEqual(after.sensitivities, ["restricted_perf"]);
    assert.equal(after.watermarks.staff, "2026-12");
  }));

test("the kernel governance directory serves account services without the semantic catalog", () =>
  withKernel(async ({ service }) => {
    await service.publications.getOrgDirectory(admin);
    const governance = service.catalog.governance();
    assert.deepEqual(governance.sensitiveDomains(), [{ id: "restricted_perf" }]);
    for (const id of ["staff", "pulse", "score", "headcount_by_org"])
      assert.equal(governance.hasPublicMember(id), true, id);
    for (const id of ["employee_name", "perf_rating", "missing_member"])
      assert.equal(governance.hasPublicMember(id), false, id);
  }));

test("the audit overview is admin-only and aggregates the kernel audit log", () =>
  withKernel(async ({ service }) => {
    await service.queries.runAlgebraicQuery(detailD11, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.throws(
      () => service.audit.getAuditOverview(analystA, {}),
      (e: unknown) => e instanceof KernelRequestError && e.status === 403,
    );
    const overview = service.audit.getAuditOverview(admin, {});
    assert.equal(overview.overview.count, 1);
    assert.equal(overview.overview.active_users, 1);
    assert.deepEqual(
      overview.by_user.map((u) => [u.user_id, u.count]),
      [["detail_d11", 1]],
    );
    assert.deepEqual(
      overview.by_action.map((a) => [a.action, a.count]),
      [["query", 1]],
    );
    assert.equal(overview.recent_total, 1);
    assert.equal(overview.recent[0]?.unit_id, "headcount_by_org");
    assert.equal(service.audit.getAuditOverview(admin, { user_id: "admin" }).overview.count, 0);
    assert.throws(() => service.audit.getAuditOverview(admin, { days: 0 }));

    await assert.rejects(
      service.queries.runAlgebraicQuery(
        detailD11,
        { metrics: ["headcount_by_org"], clock: "2026-09" },
        {},
        { signal: AbortSignal.abort() },
      ),
    );
    const after = service.audit.getAuditOverview(admin, {});
    assert.equal(after.recent[0]?.error_code, "ABORTED");
    assert.deepEqual([after.overview.count, after.overview.errors], [2, 0]);
    assert.deepEqual(after.error_groups, []);
    assert.equal(service.audit.getAuditOverview(admin, { outcome: "error" }).recent_total, 0);
  }));

test("a row with no organization under a granted path never passes an organization clause", () =>
  withKernel(async ({ service, dir, publish }) => {
    const org_scope = [{ kind: "scoped" as const, department_ids: ["D11"] }];
    // Baseline: before injecting any unowned row, Org A narrowing to D11 returns 3 real rows.
    assert.deepEqual(
      rowsOf(
        await service.queries.runAlgebraicQuery(analystA, {
          metrics: ["headcount_by_org"],
          clock: "2026-10",
          org_scope,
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
              '/1/D10/D11/orphan' AS dept_path
            )
            FROM read_parquet('${staff}') LIMIT 1
          )
        ) TO '${staff}.next' (FORMAT parquet)`,
      );
      await rename(`${staff}.next`, staff);
      await seal(join(dir, "data", "versions", VINTAGE_2));
      const check = await conn.runAndReadAll(
        `SELECT count(*)::INT AS total,
                count(*) FILTER (WHERE org_name IS NULL AND department_id IS NULL AND dept_path = '/1/D10/D11/orphan')::INT AS orphans,
                count(*) FILTER (WHERE starts_with(dept_path, '/1/D10/D11/'))::INT AS subtree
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

    // The intersection is decided per row: the null-organization row fails the Org A clause while
    // the three Org A rows under the path still pass both clauses.
    const rows = rowsOf(
      await service.queries.runAlgebraicQuery(analystA, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        org_scope,
      }),
    );
    assert.deepEqual(rows, [{ org_name: { value: "Org A" }, headcount: { value: 3 } }]);
  }));

test("a department grant follows the department id across an organization transfer", () =>
  withKernel(async ({ service, dir, publish }) => {
    // From 2026-10 department D11 moves from Org A (/1/D10/D11/) to Org B (/1/D20/D11/). A
    // mid-November leaver is still recorded under the old path, and Sandbox Org exists only in
    // rows the staff default predicate excludes.
    await publish(VINTAGE_2);
    const file = (name: string) => join(dir, "data", "versions", VINTAGE_2, `${name}.parquet`);
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      const moved = "department_id = 'D11' AND snapshot_month >= DATE '2026-10-01'";
      await conn.run(
        `COPY (
          SELECT * REPLACE (
            CASE WHEN ${moved} THEN 'Org B' ELSE org_name END AS org_name,
            CASE WHEN ${moved} THEN '/1/D20/D11/' ELSE dept_path END AS dept_path
          ) FROM read_parquet('${file("staff")}')
          UNION ALL
          SELECT * REPLACE (
            'S' || employee_id AS employee_id,
            'intern' AS employee_type,
            'Sandbox Org' AS org_name,
            'D90' AS department_id,
            '/9/D90/' AS dept_path
          ) FROM read_parquet('${file("staff")}') WHERE department_id = 'D10'
        ) TO '${file("staff")}.next' (FORMAT parquet)`,
      );
      await rename(`${file("staff")}.next`, file("staff"));
      await conn.run(
        `COPY (
          SELECT * FROM read_parquet('${file("leavers")}')
          UNION ALL
          SELECT * REPLACE (
            DATE '2026-11-15' AS leave_date,
            'E06' AS employee_id,
            'Org A' AS org_name,
            'D11' AS department_id,
            '/1/D10/D11/' AS dept_path
          ) FROM read_parquet('${file("leavers")}') LIMIT 3
        ) TO '${file("leavers")}.next' (FORMAT parquet)`,
      );
      await rename(`${file("leavers")}.next`, file("leavers"));
      await seal(join(dir, "data", "versions", VINTAGE_2));
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    const headcount = async (principal: Principal, clock: string, org_scope?: ScopedOrgScope[]) =>
      rowsOf(
        await service.queries.runAlgebraicQuery(principal, {
          metrics: ["headcount_by_org"],
          clock,
          org_scope,
        }),
      );
    const inD11: ScopedOrgScope[] = [{ kind: "scoped", department_ids: ["D11"] }];
    const underA = [{ org_name: { value: "Org A" }, headcount: { value: 3 } }];
    const underB = [{ org_name: { value: "Org B" }, headcount: { value: 3 } }];

    // The department's own leader reads its whole history on both sides of the transfer.
    assert.deepEqual(await headcount(detailD11, "2026-09"), underA);
    assert.deepEqual(await headcount(detailD11, "2026-11"), underB);
    // A whole-organization leader drilling into D11 reads exactly its records under that
    // organization, never the department's history under the other one.
    assert.deepEqual(await headcount(viewerB, "2026-11", inD11), underB);
    assert.deepEqual(await headcount(viewerB, "2026-09", inD11), []);
    assert.deepEqual(await headcount(analystA, "2026-09", inD11), underA);
    assert.deepEqual(await headcount(analystA, "2026-11", inD11), []);

    // The directory places D11 by period end, so the November snapshot outranks the mid-November
    // event under the old path; a caller who sees only the old home is shown that one, with no
    // sign of the transfer.
    const D11B = dept("D11", "/1/D20/D11/", "Org B", "D20");
    const all = await service.publications.getOrgDirectory(admin);
    assert.deepEqual(all.organizations, ["Org A", "Org B"]);
    assert.deepEqual(all.departments, [D10, D20, D11B, D21]);
    assert.deepEqual((await service.publications.getOrgDirectory(viewerB)).departments, [
      D20,
      D11B,
      D21,
    ]);
    assert.deepEqual((await service.publications.getOrgDirectory(analystA)).departments, [
      D10,
      D11,
    ]);
    assert.deepEqual((await service.publications.getOrgDirectory(detailD11)).departments, [
      { ...D11B, parent_id: null },
    ]);
  }));
