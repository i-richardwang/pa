import { hasDrilldown } from "@pa/kernel/protocol";
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { resolveCliPackIds } from "../src/cli/create_user.ts";
import { readConfig } from "../src/config.ts";
import { localAdmin, openAuth } from "../src/core/auth.ts";
import { createPlatformServices } from "../src/core/services.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import { KernelService } from "../src/kernel/service.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { sharedToolSurface } from "../src/kernel/tools.ts";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../src/platform/errors.ts";
import type { Principal } from "../src/platform/principal.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { agentFor, call, converse, say, scripted, sessionOf } from "./agent_fixture.ts";
import { fileURLToPath } from "node:url";

const str = (title: string) => ({ scalar: "string", title });
const date = (title: string) => ({ scalar: "date", title });
const num = (title: string, quantity?: string) => ({
  scalar: "number",
  title,
  ...(quantity && { quantity }),
});
const employeeKey = {
  scalar: "string",
  title: "员工编号",
  identity: { entity: "employee", class: "entity_key", person_entity: true },
};
const orgScope = (context_label: string) => ({
  org_column: "organization_name",
  dept_id_column: "department_id",
  dept_path_column: "department_id_path",
  dept_label_column: "department_name",
  context_label,
});
const orgCols = {
  organization_name: str("事业部"),
  department_id: str("部门编码"),
  department_name: str("部门"),
  department_id_path: str("部门路径"),
};

const ACCESS_CATALOG = {
  sources: {
    employee_snapshot: {
      id: "employee_snapshot",
      title: "员工月末快照",
      role: "entity_state",
      table_ref: "employee_snapshot.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "period_month",
      time_grain: "month",
      org_scope: orgScope("快照组织"),
      k_anonymity: 3,
      columns: {
        period_month: date("统计月份"),
        employee_id: employeeKey,
        employee_name: { ...str("员工姓名"), pii: true },
        ...orgCols,
        fte: num("全职当量", "stock"),
        age: num("年龄", "attribute"),
        gender: str("性别"),
        job_level_band: str("职级"),
      },
    },
    hire_events: {
      id: "hire_events",
      title: "入职事件",
      role: "entity_event",
      table_ref: "hire_events.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "record_date",
      time_grain: "day",
      org_scope: orgScope("入职组织"),
      k_anonymity: 3,
      columns: {
        record_date: date("入职日期"),
        employee_id: employeeKey,
        employee_name: { ...str("员工姓名"), pii: true },
        ...orgCols,
      },
    },
    employment_survival: {
      id: "employment_survival",
      title: "全司在职存续流",
      role: "entity_survival",
      table_ref: "employment_survival.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "period_month",
      time_grain: "month",
      columns: {
        period_month: date("存续月份"),
        employee_id: employeeKey,
        is_active: { scalar: "boolean", title: "是否在职" },
      },
    },
    headcount_plan: {
      id: "headcount_plan",
      title: "编制计划",
      role: "org_aggregate",
      table_ref: "headcount_plan.parquet",
      privacy_tier: "governed_business",
      time_column: "period_month",
      time_grain: "month",
      org_scope: {
        org_column: "organization_name",
        dept_path_column: "department_id_path",
        context_label: "编制组织",
      },
      columns: {
        period_month: date("计划月份"),
        organization_name: str("事业部"),
        department_id_path: str("部门路径"),
        planned_headcount: num("计划编制", "stock"),
      },
    },
    q12_survey: {
      id: "q12_survey",
      title: "Q12 匿名敬业度调研",
      role: "anonymous_survey",
      table_ref: "q12_survey.parquet",
      privacy_tier: "strict_anonymous",
      time_column: "wave_month",
      time_grain: "wave",
      org_scope: orgScope("调研组织"),
      safe_slice_dimensions: ["organization_name", "department_name"],
      k_anonymity: 3,
      columns: {
        wave_month: date("调研波次"),
        record_key: {
          scalar: "string",
          title: "答卷键",
          identity: { entity: "survey_resp", class: "anonymous_key" },
        },
        ...orgCols,
        q01_score: num("题目1评分", "ordinal"),
      },
    },
  },
};

const ACCESS_UNITS = [
  {
    id: "active_headcount",
    title: "在职人数",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["group_by"],
        measures: {
          active_headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
        },
      },
    ],
  },
  {
    id: "active_fte",
    title: "全职当量",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["group_by"],
        measures: { active_fte: { op: "sum", column: "fte", title: "全职当量" } },
      },
    ],
  },
  {
    id: "avg_age",
    title: "平均年龄",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["group_by"],
        measures: { avg_age: { op: "avg", column: "age", title: "平均年龄" } },
      },
    ],
  },
  {
    id: "workforce_structure_by_level",
    title: "职级分布人数",
    version: "1",
    status: "certified",
    space: "certified",
    steps: [
      { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["job_level_band"],
        measures: {
          active_headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
        },
      },
    ],
  },
  {
    id: "monthly_hires",
    title: "月度入职人数",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      {
        id: "base",
        op: "scan",
        source: "hire_events",
        time: "during(start_of_month(clock), clock)",
      },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["group_by"],
        measures: {
          hire_count: { op: "count_distinct", column: "employee_id", title: "入职人数" },
        },
      },
    ],
  },
  {
    id: "hire_cohort_company_retention",
    title: "入职批次全司留存率",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      { id: "hires", op: "scan", source: "hire_events", time: "all_history" },
      {
        id: "surv",
        op: "attach_survival",
        from: "hires",
        source: "employment_survival",
        time: "at(clock)",
        entity_col: "employee_id",
        right_prefix: "surv_",
      },
      {
        id: "agg",
        op: "aggregate",
        from: "surv",
        by: ["group_by"],
        measures: {
          retention_rate: {
            op: "safe_ratio",
            title: "全司留存率",
            value_unit: "percent",
            numerator: {
              op: "count_distinct",
              column: "employee_id",
              where: "surv_is_active = true",
              title: "仍在职人数",
            },
            denominator: { op: "count_distinct", column: "employee_id", title: "入职人数" },
          },
        },
      },
    ],
  },
  {
    id: "planned_headcount",
    title: "计划编制",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      { id: "base", op: "scan", source: "headcount_plan", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "base",
        by: ["group_by"],
        measures: {
          planned_headcount: { op: "sum", column: "planned_headcount", title: "计划编制" },
        },
      },
    ],
  },
];

async function writeAccessParquet(dir: string) {
  const duck = await DuckDBInstance.create(":memory:");
  const conn = await duck.connect();
  const q = (file: string) => join(dir, file).replaceAll("'", "''");
  try {
    await conn.run(`COPY (
      SELECT * FROM (VALUES
        (DATE '2026-10-01', 'E01', '张三', '研发部', 'D10', '平台组', '/1/D10/', 1.0, 30, '男', '高级'),
        (DATE '2026-10-01', 'E02', '李四', '研发部', 'D10', '平台组', '/1/D10/', 1.0, 32, '女', '高级'),
        (DATE '2026-10-01', 'E03', '王五', '研发部', 'D10', '平台组', '/1/D10/', 1.0, 28, '男', '高级'),
        (DATE '2026-10-01', 'E04', '赵六', '研发部', 'D11', '数据组', '/1/D11/', 0.5, 34, '女', '中级'),
        (DATE '2026-10-01', 'E05', '钱七', '销售部', 'D20', '华东区', '/2/D20/', 1.0, 29, '男', '中级'),
        (DATE '2026-10-01', 'E06', '孙八', '销售部', 'D20', '华东区', '/2/D20/', 1.0, 31, '女', '中级'),
        (DATE '2026-10-01', 'E07', '周九', '销售部', 'D20', '华东区', '/2/D20/', 1.0, 35, '男', '中级')
      ) AS t(period_month, employee_id, employee_name, organization_name, department_id, department_name, department_id_path, fte, age, gender, job_level_band)
    ) TO '${q("employee_snapshot.parquet")}' (FORMAT parquet)`);

    await conn.run(`COPY (
      SELECT * FROM (VALUES
        (DATE '2026-10-05', 'E01', '张三', '研发部', 'D10', '平台组', '/1/D10/'),
        (DATE '2026-10-10', 'E02', '李四', '研发部', 'D10', '平台组', '/1/D10/'),
        (DATE '2026-10-15', 'E03', '王五', '研发部', 'D10', '平台组', '/1/D10/'),
        (DATE '2026-10-20', 'E08', '吴十', '研发部', 'D10', '平台组', '/1/D10/')
      ) AS t(record_date, employee_id, employee_name, organization_name, department_id, department_name, department_id_path)
    ) TO '${q("hire_events.parquet")}' (FORMAT parquet)`);

    await conn.run(`COPY (
      SELECT * FROM (VALUES
        (DATE '2026-10-01', 'E01', true),
        (DATE '2026-10-01', 'E02', true),
        (DATE '2026-10-01', 'E03', true),
        (DATE '2026-10-01', 'E08', false)
      ) AS t(period_month, employee_id, is_active)
    ) TO '${q("employment_survival.parquet")}' (FORMAT parquet)`);

    await conn.run(`COPY (
      SELECT * FROM (VALUES
        (DATE '2026-10-01', '研发部', '/1/D10/', 5),
        (DATE '2026-10-01', '销售部', '/2/D20/', 4)
      ) AS t(period_month, organization_name, department_id_path, planned_headcount)
    ) TO '${q("headcount_plan.parquet")}' (FORMAT parquet)`);

    await conn.run(`COPY (
      SELECT * FROM (VALUES
        (DATE '2026-10-01', 'R1', '研发部', 'D10', '平台组', '/1/D10/', 5),
        (DATE '2026-10-01', 'R2', '研发部', 'D10', '平台组', '/1/D10/', 4),
        (DATE '2026-10-01', 'R3', '研发部', 'D10', '平台组', '/1/D10/', 5)
      ) AS t(wave_month, record_key, organization_name, department_id, department_name, department_id_path, q01_score)
    ) TO '${q("q12_survey.parquet")}' (FORMAT parquet)`);
  } finally {
    conn.closeSync();
    duck.closeSync();
  }
}

async function withAccessFixture(
  fn: (fx: {
    dir: string;
    webDir: string;
    db: SqliteDatabase;
    service: KernelService;
    services: ReturnType<typeof createPlatformServices>;
    accounts: Awaited<ReturnType<typeof openAuth>>;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "pa-access-control-"));
  const pkgDir = join(dir, "package");
  const dataDir = join(dir, "data");
  const versionDir = join(dataDir, "versions", "v1");
  const webDir = join(dir, "web");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(versionDir, { recursive: true });
  await mkdir(join(webDir, "widget"), { recursive: true });
  await writeFile(join(webDir, "widget", "crystal.html"), "<title>crystal</title>");
  await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(ACCESS_CATALOG));
  for (const unit of ACCESS_UNITS)
    await writeFile(join(pkgDir, "units", `${unit.id}.json`), JSON.stringify(unit));

  await writeAccessParquet(versionDir);
  const files: Record<string, { sha256: string }> = {};
  for (const name of (await readdir(versionDir)).filter((f) => f.endsWith(".parquet")))
    files[name] = {
      sha256: createHash("sha256")
        .update(await readFile(join(versionDir, name)))
        .digest("hex"),
    };
  await writeFile(
    join(versionDir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-10-31T00:00:00Z",
      watermarks: {
        employee_snapshot: "2026-10",
        hire_events: "2026-10-31",
        employment_survival: "2026-10",
        headcount_plan: "2026-10",
        q12_survey: "2026-10",
      },
      files,
    }),
  );
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  const db = openSqlite(":memory:");
  const accounts = await openAuth(
    readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    }),
  );
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    service = await KernelService.open({ db, packageDir: pkgDir, dataDir });
    const services = createPlatformServices(
      db,
      service.catalog.governance(),
      accounts,
      service.audit,
    );
    await fn({ dir, webDir, db, service, services, accounts });
  } finally {
    await service?.close();
    accounts.db.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const makePrincipal = (
  userId: string,
  role: "user" | "admin",
  packIds: string[],
  orgScope: Principal["orgScope"] = { kind: "all" },
): Principal => ({
  userId,
  email: `${userId}@pa.test`,
  name: userId,
  role,
  orgScope,
  packIds,
});

const mcpToolCall = async (
  service: KernelService,
  webDir: string,
  principal: Principal,
  name: string,
  args: Record<string, unknown>,
) => {
  const response = await serveKernelMcp(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    principal,
    { kernel: service },
    false,
    webDir,
  );
  const text = await response.text();
  const payload = JSON.parse(/^data: ?(.+)$/m.exec(text)?.[1] ?? text);
  return payload.result;
};

test("1. zero-pack admin can administer accounts, packs, terms and audits, but sees zero business data everywhere", () =>
  withAccessFixture(async ({ db, webDir, service, services }) => {
    const zeroAdmin = makePrincipal("zero_admin", "admin", []);

    // Administrative surfaces all succeed for zero-pack admin.
    const pack = await services.accessPacks.create(zeroAdmin, {
      name: "basic_pack",
      sources: { employee_snapshot: { columns: ["organization_name"] } },
    });
    assert.equal(services.accessPacks.list(zeroAdmin).length, 1);
    const createdUser = await services.users.create(zeroAdmin, {
      name: "Member",
      email: "member@pa.test",
      password: randomBytes(18).toString("base64url"),
      role: "user",
      orgScope: { kind: "scoped", organizations: ["研发部"], department_ids: ["D11"] },
      packIds: [pack.id],
    });
    assert.deepEqual(createdUser.packIds, [pack.id]);
    const page = await services.users.list(zeroAdmin);
    assert.equal(page.total, 1);
    assert.deepEqual(page.departmentLabels, { D11: "数据组" });
    assert.equal((await services.users.list(zeroAdmin, { page: 2 })).departmentLabels, undefined);
    const term = services.terms.create(zeroAdmin, {
      name: "在职人数",
      definition: "月末在职人数",
      members: ["active_headcount"],
    });
    assert.equal(services.terms.listAdmin(zeroAdmin).length, 1);
    assert.ok(service.audit.getAuditOverview(zeroAdmin).overview.count >= 1);

    // Live governance returns catalog metadata for admin UI, but zero data watermarks.
    const govInfo = await service.catalog.getLiveGovernanceInfo(zeroAdmin);
    assert.ok((govInfo.catalog_sources?.length ?? 0) >= 4);
    assert.deepEqual(govInfo.watermarks, {});

    // Studio / Catalog / Query see zero business sources, zero metrics and refuse queries.
    const ws = await service.catalog.discoverWorkspace(zeroAdmin);
    assert.deepEqual(ws.sources, []);
    assert.deepEqual(ws.certified_units, []);
    assert.deepEqual(ws.watermarks, {});
    assert.deepEqual(ws.viewer.readable_sources, []);
    assert.deepEqual(ws.viewer.drilldown_sources, []);
    const browse = await service.catalog.browseCatalog(zeroAdmin);
    assert.deepEqual(browse.sources, []);
    assert.deepEqual(browse.metrics, []);

    const denied = await service.queries.runAlgebraicQuery(zeroAdmin, {
      metrics: ["active_headcount"],
      clock: "2026-10",
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.ok(denied.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));

    // MCP sees zero sources/metrics and refuses queries.
    const mcpCatalog = await mcpToolCall(service, webDir, zeroAdmin, "catalog", {});
    assert.deepEqual(mcpCatalog.structuredContent.sources, []);
    assert.deepEqual(mcpCatalog.structuredContent.metrics, []);
    const mcpQuery = await mcpToolCall(service, webDir, zeroAdmin, "query", {
      metrics: ["active_headcount"],
      clock: "2026-10",
    });
    assert.equal(mcpQuery.isError, true);
    assert.match(mcpQuery.content[0].text, /ACCESS_UNAUTHORIZED/);

    // Built-in Agent sees zero sources/metrics and gets ACCESS_UNAUTHORIZED on query.
    let agentQueryResult = "";
    const { provider } = scripted([
      () => [call("query", { metrics: ["active_headcount"], clock: "2026-10" })],
      (req) => {
        agentQueryResult = req.messages.at(-1)?.content ?? "";
        return [say("当前账号未获数据授权。")];
      },
    ]);
    const agent = agentFor(service, db, provider);
    await converse(agent, zeroAdmin, { message: "现在有多少人？" });
    assert.match(agentQueryResult, /ACCESS_UNAUTHORIZED/);
    assert.equal(term.name, "在职人数");
  }));

test("2. column-allowlist pack authorizes only granted columns without leaking unauthorized column metadata", () =>
  withAccessFixture(async ({ service, services }) => {
    const pack = await services.accessPacks.create(localAdmin, {
      name: "headcount_fte_only",
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte"],
        },
      },
    });
    const reader = makePrincipal("allowlist_reader", "user", [pack.id]);

    // active_headcount and active_fte work (structural keys auto-included).
    const hc = await service.queries.runAlgebraicQuery(reader, {
      metrics: ["active_headcount"],
      group_by: ["organization_name"],
      clock: "2026-10",
    });
    assert.equal(hc.ok, true);
    if (hc.ok) assert.equal(hc.payload.rows.length, 2);

    const fte = await service.queries.runAlgebraicQuery(reader, {
      metrics: ["active_fte"],
      group_by: ["organization_name"],
      clock: "2026-10",
    });
    assert.equal(fte.ok, true);
    if (fte.ok) {
      const rd = fte.payload.rows.find((r) => r.organization_name?.value === "研发部");
      assert.equal(rd?.active_fte?.value, 3.5);
    }

    // avg_age and workforce_structure_by_level vanish from catalog and reject with ACCESS_UNAUTHORIZED.
    const ws = await service.catalog.discoverWorkspace(reader);
    const unitIds = ws.certified_units.map((u) => u.id);
    assert.ok(unitIds.includes("active_headcount"));
    assert.ok(unitIds.includes("active_fte"));
    assert.ok(!unitIds.includes("avg_age"));
    assert.ok(!unitIds.includes("workforce_structure_by_level"));

    for (const metric of ["avg_age", "workforce_structure_by_level"]) {
      const denied = await service.queries.runAlgebraicQuery(reader, {
        metrics: [metric],
        clock: "2026-10",
      });
      assert.equal(denied.ok, false, metric);
      if (!denied.ok)
        assert.ok(
          denied.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"),
          JSON.stringify(denied.diagnostics),
        );
    }

    // visibleSources / discoverWorkspace never leak unauthorized column names or titles.
    const { sources } = await service.catalog.listSources(reader);
    const snap = sources.find((s) => s.id === "employee_snapshot");
    assert.ok(snap);
    const serialized = JSON.stringify([sources, ws.sources]);
    assert.doesNotMatch(
      serialized,
      /"age"|年龄|"gender"|性别|"job_level_band"|职级|"employee_name"|员工姓名|withheld/,
    );
  }));

test("3. per-table drilldown gates inspectRecords per source, and revoking drilldown preserves cards and AI sessions", () =>
  withAccessFixture(async ({ db, service, services }) => {
    const pack = await services.accessPacks.create(localAdmin, {
      name: "snap_drill_only",
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte"],
          drilldown: true,
          drilldown_pii_columns: ["employee_name"],
        },
        hire_events: {
          columns: ["organization_name", "department_name"],
        },
      },
    });
    const user = makePrincipal("per_table_driller", "user", [pack.id]);

    const hc = await service.queries.runAlgebraicQuery(user, {
      metrics: ["active_headcount"],
      group_by: ["organization_name"],
      clock: "2026-10",
    });
    assert.ok(hc.ok);
    assert.equal(hasDrilldown(hc.payload), true);
    assert.deepEqual(hc.payload.columns.find((c) => c.drilldown)?.drilldown?.dimensions, [
      "organization_name",
    ]);
    const hcPage = await service.drilldown.inspectRecords(user, {
      kind: "people",
      run_id: hc.payload.run_id,
      measure: "active_headcount",
      row: hc.payload.rows.findIndex((r) => r.organization_name?.value === "研发部"),
    });
    assert.equal(hcPage.total_matched, 4);
    assert.ok(hcPage.rows.some((r) => r.employee_name === "张三"));

    const mixed = await service.queries.runAlgebraicQuery(user, {
      metrics: ["active_headcount", "monthly_hires"],
      clock: "2026-10",
      group_by: ["organization_name"],
    });
    assert.ok(mixed.ok, JSON.stringify(mixed));
    assert.deepEqual(
      mixed.payload.columns.filter((c) => c.drilldown).map((c) => c.key),
      ["active_headcount"],
    );
    const row = mixed.payload.rows.findIndex((r) => r.organization_name?.value === "研发部");
    const detail = await service.drilldown.inspectRecords(user, {
      kind: "people",
      run_id: mixed.payload.run_id,
      row,
      measure: "active_headcount",
    });
    assert.equal(detail.total_records, 4);
    assert.equal(detail.columns[0]?.key, "employee_name");
    await assert.rejects(
      service.drilldown.inspectRecords(user, {
        kind: "records",
        run_id: mixed.payload.run_id,
        row,
        measure: "hire_count",
      }),
      (e) => e instanceof KernelRequestError && e.code === "PII_UNAUTHORIZED",
    );
    const hires = await service.queries.runAlgebraicQuery(user, {
      metrics: ["monthly_hires"],
      group_by: ["organization_name"],
      clock: "2026-10",
    });
    assert.ok(hires.ok);
    assert.equal(hasDrilldown(hires.payload), false);
    assert.equal(hires.payload.columns.find((c) => c.drilldown)?.drilldown?.dimensions, undefined);
    await assert.rejects(
      service.drilldown.inspectRecords(user, {
        kind: "records",
        run_id: hires.payload.run_id,
        measure: "hire_count",
        row: hires.payload.rows.findIndex((r) => r.organization_name?.value === "研发部"),
      }),
      (e) => e instanceof KernelRequestError && e.status === 403 && e.code === "PII_UNAUTHORIZED",
    );

    // Start an AI conversation referencing active_headcount while drilldown is granted.
    const { provider } = scripted([
      () => [call("query", { metrics: ["active_headcount"], clock: "2026-10" })],
      () => [say("研发部在职 4 人。")],
      () => [say("继续分析中。")],
    ]);
    const agent = agentFor(service, db, provider);
    const sessionId = sessionOf(await converse(agent, user, { message: "查在职人数" }));

    // Revoke drilldown on employee_snapshot while keeping analysis columns.
    await services.accessPacks.update(localAdmin, pack.id, {
      revision: pack.revision,
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte"],
          drilldown: false,
          drilldown_pii_columns: [],
        },
        hire_events: {
          columns: ["organization_name", "department_name"],
        },
      },
    });

    // Existing aggregate card stays open and loses drilldown immediately.
    const reopened = await service.cards.getCrystalPayload(user, hc.payload.run_id);
    assert.equal(hasDrilldown(reopened), false);
    assert.equal(reopened.columns.find((c) => c.drilldown)?.drilldown?.dimensions, undefined);
    await assert.rejects(
      service.drilldown.inspectRecords(user, {
        kind: "people",
        run_id: hc.payload.run_id,
        measure: "active_headcount",
        row: hc.payload.rows.findIndex((r) => r.organization_name?.value === "研发部"),
      }),
      (e) => e instanceof KernelRequestError && e.status === 403 && e.code === "PII_UNAUTHORIZED",
    );

    // Existing AI conversation stays UNLOCKED and continues smoothly.
    const session = await agent.getSession(user, sessionId);
    assert.notEqual(session?.locked, true);
    assert.ok((session?.turns.length ?? 0) >= 2);
    const continued = await converse(agent, user, { session_id: sessionId, message: "继续" });
    assert.ok(continued.some((e) => e.type === "done"));
  }));

test("4. revoking an unread column preserves cards; revoking a read column locks the card and AI session immediately", () =>
  withAccessFixture(async ({ db, service, services }) => {
    const pack = await services.accessPacks.create(localAdmin, {
      name: "fine_grained_pack",
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte", "age", "gender"],
        },
      },
    });
    const user = makePrincipal("fine_grained_user", "user", [pack.id]);

    const hc = await service.queries.runAlgebraicQuery(user, {
      metrics: ["active_headcount"],
      clock: "2026-10",
    });
    const age = await service.queries.runAlgebraicQuery(user, {
      metrics: ["avg_age"],
      clock: "2026-10",
    });
    assert.ok(hc.ok && age.ok);
    assert.deepEqual(age.payload.view_spec.group_by, []);
    assert.equal(age.payload.rows[0]?.avg_age?.value, 219 / 7);
    assert.ok(
      (await service.catalog.discoverWorkspace(user)).certified_units.some(
        (u) => u.id === "avg_age",
      ),
    );
    assert.ok(!age.payload.controls?.dimensions.some((d) => d.key === "job_level_band"));
    const denied = await service.queries.rerunCard(user, {
      run_id: age.payload.run_id,
      group_by: ["job_level_band"],
    });
    assert.equal(denied.ok, false);

    // 1. Revoke unread column `gender`: both active_headcount and avg_age cards stay open.
    const packV2 = await services.accessPacks.update(localAdmin, pack.id, {
      revision: pack.revision,
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte", "age"],
        },
      },
    });
    assert.equal(
      (await service.cards.getCrystalPayload(user, hc.payload.run_id)).run_id,
      hc.payload.run_id,
    );
    assert.equal(
      (await service.cards.getCrystalPayload(user, age.payload.run_id)).run_id,
      age.payload.run_id,
    );

    const { provider } = scripted([
      () => [call("query", { metrics: ["avg_age"], clock: "2026-10" })],
      () => [say("已计算平均年龄。")],
    ]);
    const agent = agentFor(service, db, provider);
    const ageSession = sessionOf(await converse(agent, user, { message: "各事业部平均年龄" }));
    assert.notEqual((await agent.getSession(user, ageSession))?.locked, true);

    // 2. Revoke read column `age`: active_headcount stays open, while avg_age card & session lock immediately.
    await services.accessPacks.update(localAdmin, pack.id, {
      revision: packV2.revision,
      sources: {
        employee_snapshot: {
          columns: ["organization_name", "department_name", "fte"],
        },
      },
    });
    assert.equal(
      (await service.cards.getCrystalPayload(user, hc.payload.run_id)).run_id,
      hc.payload.run_id,
    );
    await assert.rejects(
      service.cards.getCrystalPayload(user, age.payload.run_id),
      (e) => e instanceof KernelRequestError && e.status === 403 && e.code === "FORBIDDEN",
    );
    const lockedSession = await agent.getSession(user, ageSession);
    assert.deepEqual([lockedSession?.locked, lockedSession?.turns], [true, []]);
  }));

test("5. access pack CRUD enforces strict validation, cascades user assignments and records audits", () =>
  withAccessFixture(async ({ db, services }) => {
    const nonAdmin = makePrincipal("ordinary_user", "user", []);
    const web = () => ({ channel: "web" as const });

    await assert.rejects(
      services.accessPacks.create(nonAdmin, { name: "x", sources: {} }, web()),
      ForbiddenError,
    );

    const invalidInputs: [string, unknown, RegExp][] = [
      [
        "unknown source",
        { name: "bad_src", sources: { nonexistent: { columns: [] } } },
        /未知数据源/,
      ],
      [
        "entity_survival manual config",
        { name: "bad_surv", sources: { employment_survival: { columns: ["is_active"] } } },
        /全局存续流/,
      ],
      [
        "unknown column",
        { name: "bad_col", sources: { employee_snapshot: { columns: ["ghost_col"] } } },
        /不存在列/,
      ],
      [
        "PII column in analysis columns",
        { name: "bad_pii_col", sources: { employee_snapshot: { columns: ["employee_name"] } } },
        /实名/,
      ],
      [
        "drilldown on strict_anonymous",
        {
          name: "bad_anon_drill",
          sources: { q12_survey: { columns: ["q01_score"], drilldown: true } },
        },
        /不支持实名明细下钻/,
      ],
      [
        "drilldown on org_aggregate",
        {
          name: "bad_agg_drill",
          sources: { headcount_plan: { columns: ["planned_headcount"], drilldown: true } },
        },
        /不支持实名明细下钻/,
      ],
      [
        "record field missing from the pack's own columns",
        {
          name: "bad_record",
          sources: {
            employee_snapshot: { columns: ["organization_name"], record_columns: ["age"] },
          },
        },
        /明细字段必须同时包含在 columns 中/,
      ],
      [
        "conflicting detail declarations",
        {
          name: "ambiguous_record",
          sources: {
            employee_snapshot: { columns: ["age"], record_columns: ["age"], drilldown: true },
          },
        },
        /不能同时声明/,
      ],
      [
        "non-PII column in drilldown_pii_columns",
        {
          name: "bad_non_pii_drill",
          sources: {
            employee_snapshot: {
              columns: ["organization_name"],
              drilldown: true,
              drilldown_pii_columns: ["age"],
            },
          },
        },
        /不是实名（PII）列/,
      ],
      [
        "drilldown_pii_columns without drilldown: true",
        {
          name: "bad_pii_no_flag",
          sources: {
            employee_snapshot: {
              columns: ["organization_name"],
              drilldown: false,
              drilldown_pii_columns: ["employee_name"],
            },
          },
        },
        /未开启下钻/,
      ],
    ];
    for (const [label, input, pattern] of invalidInputs) {
      await assert.rejects(
        services.accessPacks.create(localAdmin, input, web()),
        (err) => err instanceof ValidationError && pattern.test(err.message),
        label,
      );
    }

    const created = await services.accessPacks.create(
      localAdmin,
      {
        name: "valid_pack",
        description: "初始说明",
        sources: {
          employee_snapshot: {
            columns: ["fte", "organization_name", "fte"],
            drilldown: true,
            drilldown_pii_columns: ["employee_name", "employee_name"],
          },
        },
      },
      web(),
    );
    assert.deepEqual(created.sources.employee_snapshot?.columns, ["fte", "organization_name"]);
    assert.deepEqual(created.sources.employee_snapshot?.drilldown_pii_columns, ["employee_name"]);
    assert.deepEqual(
      created.sources.employee_snapshot?.record_columns,
      created.sources.employee_snapshot?.columns,
    );
    assert.equal(created.sources.employee_snapshot?.drilldown, undefined);

    await assert.rejects(
      services.accessPacks.create(localAdmin, { name: "valid_pack", sources: {} }, web()),
      ConflictError,
    );

    const member = await services.users.create(localAdmin, {
      name: "PackUser",
      email: "pack-user@pa.test",
      password: randomBytes(18).toString("base64url"),
      role: "user",
      orgScope: { kind: "all" },
      packIds: [created.id],
    });
    assert.equal(services.accessPacks.get(localAdmin, created.id).user_count, 1);

    const updated = await services.accessPacks.update(
      localAdmin,
      created.id,
      { description: "更新说明", revision: created.revision },
      web(),
    );
    assert.equal(updated.description, "更新说明");
    assert.equal(updated.revision, 2);

    await services.accessPacks.delete(
      localAdmin,
      created.id,
      { revision: updated.revision },
      web(),
    );
    assert.equal(
      db.prepare("SELECT * FROM user_access_pack WHERE user_id = ?").all(member.id).length,
      0,
    );

    const actions = (
      db
        .prepare(
          "SELECT action, outcome, target_id FROM kernel_audit_log WHERE action LIKE 'access_pack_%' AND outcome = 'ok' ORDER BY id",
        )
        .all() as { action: string; outcome: string; target_id: string }[]
    ).map((r) => [r.action, r.target_id]);
    assert.deepEqual(actions, [
      ["access_pack_create", created.id],
      ["access_pack_update", created.id],
      ["access_pack_delete", created.id],
    ]);
  }));

test("6. business term members crop dynamically per viewer visibility", () =>
  withAccessFixture(async ({ service, services }) => {
    const corePack = await services.accessPacks.create(localAdmin, {
      name: "core_only",
      sources: { employee_snapshot: { columns: ["organization_name", "fte"] } },
    });
    const planPack = await services.accessPacks.create(localAdmin, {
      name: "plan_addon",
      sources: { headcount_plan: { columns: ["organization_name", "planned_headcount"] } },
    });
    services.terms.create(localAdmin, {
      name: "编制达成",
      definition: "比较实际在职人数与年度计划编制",
      members: ["planned_headcount", "headcount_plan", "active_headcount"],
    });

    const withPlan = makePrincipal("planner", "user", [corePack.id, planPack.id]);
    const withoutPlan = makePrincipal("core_viewer", "user", [corePack.id]);

    const plannerVisible = await service.catalog.visibleMemberIdsFor(withPlan);
    const coreVisible = await service.catalog.visibleMemberIdsFor(withoutPlan);
    assert.deepEqual(services.terms.listVisible(plannerVisible)[0]?.members, [
      "planned_headcount",
      "headcount_plan",
      "active_headcount",
    ]);
    assert.deepEqual(services.terms.listVisible(coreVisible)[0]?.members, ["active_headcount"]);

    // Same dynamic cropping through catalog inspect.
    const plannerInspect = await service.catalog.inspectCatalog(
      withPlan,
      { inspect: { terms: "编制达成" } },
      { terms: services.terms },
    );
    const coreInspect = await service.catalog.inspectCatalog(
      withoutPlan,
      { inspect: { terms: "编制达成" } },
      { terms: services.terms },
    );
    assert.deepEqual((plannerInspect.terms as { members: string[] }[] | undefined)?.[0]?.members, [
      "planned_headcount",
      "headcount_plan",
      "active_headcount",
    ]);
    assert.deepEqual((coreInspect.terms as { members: string[] }[] | undefined)?.[0]?.members, [
      "active_headcount",
    ]);
    assert.doesNotMatch(JSON.stringify(coreInspect), /planned_headcount|headcount_plan/);
  }));

test("7. entity_survival auto-attaches for any granted same-entity source and stays absent otherwise", () =>
  withAccessFixture(async ({ service, services }) => {
    const hireOnlyPack = await services.accessPacks.create(localAdmin, {
      name: "hire_events_only",
      sources: {
        hire_events: {
          columns: ["organization_name", "department_name"],
          drilldown: true,
          drilldown_pii_columns: ["employee_name"],
        },
      },
    });
    const planOnlyPack = await services.accessPacks.create(localAdmin, {
      name: "plan_only",
      sources: {
        headcount_plan: { columns: ["organization_name", "planned_headcount"] },
      },
    });
    const recruiter = makePrincipal("recruiter", "user", [hireOnlyPack.id]);
    const planner = makePrincipal("plan_only_user", "user", [planOnlyPack.id]);

    // Recruiter (hire_events only) receives survival for statistics alone.
    const recruiterWs = await service.catalog.discoverWorkspace(recruiter);
    assert.ok(recruiterWs.sources.some((s) => s.id === "employment_survival"));
    assert.ok(recruiterWs.certified_units.some((u) => u.id === "hire_cohort_company_retention"));

    const retention = await service.queries.runAlgebraicQuery(recruiter, {
      metrics: ["hire_cohort_company_retention"],
      group_by: ["organization_name"],
      clock: "2026-10",
    });
    assert.equal(retention.ok, true, JSON.stringify(retention));
    if (retention.ok) {
      assert.equal(retention.payload.rows[0]?.retention_rate?.value, 0.75);
      assert.equal(hasDrilldown(retention.payload), false);
      await assert.rejects(
        service.drilldown.inspectRecords(recruiter, {
          kind: "denominator",
          run_id: retention.payload.run_id,
          measure: "retention_rate",
          row: retention.payload.rows.findIndex((r) => r.organization_name?.value === "研发部"),
        }),
        { code: "FORBIDDEN" },
      );
    }

    // Planner (headcount_plan only, no employee-entity source) does NOT receive employment_survival.
    const plannerWs = await service.catalog.discoverWorkspace(planner);
    assert.ok(!plannerWs.sources.some((s) => s.id === "employment_survival"));
    assert.ok(!plannerWs.certified_units.some((u) => u.id === "hire_cohort_company_retention"));
    const denied = await service.queries.runAlgebraicQuery(planner, {
      metrics: ["hire_cohort_company_retention"],
      clock: "2026-10",
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.ok(denied.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));
  }));

test("8. optimistic concurrency enforces 409 Conflict across access packs, user authorizations (incl. cascade & TOCTOU) and business terms", () =>
  withAccessFixture(async ({ db, services, accounts }) => {
    const web = () => ({ channel: "web" as const });

    // A. Access pack update/delete optimistic concurrency + lost-update prevention.
    const packA = await services.accessPacks.create(
      localAdmin,
      {
        name: "pack_a",
        description: "v1",
        sources: { employee_snapshot: { columns: ["organization_name", "fte"] } },
      },
      web(),
    );
    const packB = await services.accessPacks.create(
      localAdmin,
      {
        name: "pack_b",
        sources: { headcount_plan: { columns: ["organization_name", "planned_headcount"] } },
      },
      web(),
    );
    assert.equal(packA.revision, 1);

    // Editor 1 updates packA from rev 1 -> rev 2; Editor 2 with stale rev 1 fails with 409 Conflict.
    const packAv2 = await services.accessPacks.update(
      localAdmin,
      packA.id,
      { description: "editor1", revision: packA.revision },
      web(),
    );
    assert.equal(packAv2.revision, 2);
    await assert.rejects(
      services.accessPacks.update(
        localAdmin,
        packA.id,
        { description: "editor2_stale", revision: packA.revision },
        web(),
      ),
      (err) => err instanceof ConflictError && /数据权限包已被其他人修改/.test(err.message),
    );
    await assert.rejects(
      services.accessPacks.delete(localAdmin, packA.id, { revision: packA.revision }, web()),
      (err) => err instanceof ConflictError && /数据权限包已被其他人修改/.test(err.message),
    );
    assert.equal(services.accessPacks.get(localAdmin, packA.id).description, "editor1");
    await assert.rejects(
      services.accessPacks.update(localAdmin, "nonexistent", { description: "x", revision: 1 }),
      NotFoundError,
    );
    await assert.rejects(
      services.accessPacks.delete(localAdmin, "nonexistent", { revision: 1 }),
      NotFoundError,
    );

    // B. User authorization 0 -> 1 concurrent race for an account without a user_authorization row yet.
    const ctx = await accounts.auth.$context;
    const rawAccount = await accounts.auth.api.createUser({
      body: {
        name: "Unassigned",
        email: "unassigned@pa.test",
        password: randomBytes(18).toString("base64url"),
        role: "user",
      },
    });
    const listedBefore = (await services.users.list(localAdmin, { search: "unassigned" })).users[0];
    assert.equal(listedBefore?.revision, 0);
    // Passing revision 1 before any row exists rejects with 409.
    await assert.rejects(
      services.users.updateAuthorization(localAdmin, rawAccount.user.id, {
        role: "user",
        orgScope: { kind: "all" },
        packIds: [],
        revision: 1,
      }),
      ConflictError,
    );
    const firstGrant = await services.users.updateAuthorization(localAdmin, rawAccount.user.id, {
      role: "user",
      orgScope: { kind: "all" },
      packIds: [packA.id],
      revision: 0,
    });
    assert.equal(firstGrant.revision, 1);
    // Concurrent second writer still sending revision 0 hits 409 Conflict.
    await assert.rejects(
      services.users.updateAuthorization(localAdmin, rawAccount.user.id, {
        role: "admin",
        orgScope: { kind: "all" },
        packIds: [],
        revision: 0,
      }),
      (err) => err instanceof ConflictError && /成员权限已被其他人修改/.test(err.message),
    );

    // C. Deleting an access pack cascades a revision bump on affected users, rejecting stale user edits.
    await services.accessPacks.delete(localAdmin, packA.id, { revision: packAv2.revision }, web());
    const afterCascade = (await services.users.list(localAdmin, { search: "unassigned" })).users[0];
    assert.equal(afterCascade?.revision, 2);
    assert.deepEqual(afterCascade?.packIds, []);
    await assert.rejects(
      services.users.updateAuthorization(localAdmin, rawAccount.user.id, {
        role: "user",
        orgScope: { kind: "all" },
        packIds: [packA.id],
        revision: firstGrant.revision,
      }),
      (err) => err instanceof ConflictError && /成员权限已被其他人修改/.test(err.message),
    );

    // D. TOCTOU pack deletion check inside transaction: assigning a deleted/missing pack rolls back cleanly.
    const packC = await services.accessPacks.create(localAdmin, {
      name: "ephemeral_pack",
      sources: { employee_snapshot: { columns: ["organization_name"] } },
    });
    await services.accessPacks.delete(localAdmin, packC.id, { revision: packC.revision });
    await assert.rejects(
      services.users.updateAuthorization(localAdmin, rawAccount.user.id, {
        role: "admin",
        orgScope: { kind: "all" },
        packIds: [packB.id, packC.id],
        revision: afterCascade!.revision,
      }),
      (err) => err instanceof ValidationError && /未知数据权限包/.test(err.message),
    );
    const rolledBack = (await services.users.list(localAdmin, { search: "unassigned" })).users[0];
    assert.equal(rolledBack?.role, "user");
    assert.equal(rolledBack?.revision, afterCascade!.revision);
    assert.deepEqual(rolledBack?.packIds, []);
    assert.ok(ctx);

    // E. Business term update, archive and restore optimistic concurrency.
    const term = services.terms.create(localAdmin, {
      name: "并发术语",
      definition: "初始定义",
      members: ["active_headcount"],
    });
    assert.equal(term.revision, 1);
    const termV2 = services.terms.update(localAdmin, term.id, {
      definition: "编辑者1定义",
      revision: term.revision,
    });
    assert.equal(termV2.revision, 2);
    await assert.rejects(
      async () =>
        services.terms.update(localAdmin, term.id, {
          definition: "编辑者2陈旧定义",
          revision: term.revision,
        }),
      (err) => err instanceof ConflictError && /业务术语已被其他人修改/.test(err.message),
    );
    await assert.rejects(
      async () => services.terms.archive(localAdmin, term.id, { revision: term.revision }),
      (err) => err instanceof ConflictError && /业务术语已被其他人修改/.test(err.message),
    );
    const archived = services.terms.archive(localAdmin, term.id, { revision: termV2.revision });
    assert.equal(archived.revision, 3);
    assert.ok(archived.archived_at);
    await assert.rejects(
      async () => services.terms.restore(localAdmin, term.id, { revision: termV2.revision }),
      (err) => err instanceof ConflictError && /业务术语已被其他人修改/.test(err.message),
    );
    const restored = services.terms.restore(localAdmin, term.id, { revision: archived.revision });
    assert.equal(restored.revision, 4);
    assert.equal(restored.archived_at, null);
    assert.equal(
      db.prepare("SELECT revision FROM business_term WHERE id = ?").get(term.id) != null,
      true,
    );
  }));

test("9. migration 0025 preserves legacy audit sensitivity_tags_json separately from accessed_sources_json", async () => {
  const migrationsDir = fileURLToPath(new URL("../src/storage/migrations/", import.meta.url));
  const files = (await readdir(migrationsDir)).filter((n) => n.endsWith(".sql")).sort();
  const upTo24 = files.filter((n) => Number(n.slice(0, 4)) <= 24);
  assert.equal(upTo24.length, 24);

  const db = openSqlite(":memory:");
  try {
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)",
    );
    for (const [idx, name] of upTo24.entries()) {
      db.exec(await readFile(join(migrationsDir, name), "utf8"));
      db.prepare("INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)").run(
        idx + 1,
        name,
        "2026-01-01T00:00:00.000Z",
      );
    }

    // Seed pre-0025 legacy rows across user_authorization, business_term and kernel_audit_log.
    db.prepare(
      "INSERT INTO user_authorization(user_id, role, org_scope_json, sensitive_scopes_json) VALUES (?, ?, ?, ?)",
    ).run("legacy_user", "analyst", JSON.stringify({ kind: "all" }), '["restricted_plan"]');
    db.prepare(
      "INSERT INTO business_term(id, name, definition, aliases_json, members_json) VALUES (?, ?, ?, '[]', '[]')",
    ).run("legacy_term", "历史术语", "历史定义");
    db.prepare(
      "INSERT INTO kernel_audit_log(user_id, action, sensitivity_tags_json, suppressed_cell_count, censored_count, outcome, created_at) VALUES (?, ?, ?, 0, 0, 'ok', ?)",
    ).run("legacy_user", "query", '["restricted_plan"]', "2026-10-01T00:00:00.000Z");

    const applied = await migrateDatabase(db, migrationsDir);
    assert.deepEqual(
      applied,
      files.slice(24).map((name) => Number(name.slice(0, 4))),
    );

    const userRow = db
      .prepare("SELECT role, revision FROM user_authorization WHERE user_id = ?")
      .get("legacy_user") as { role: string; revision: number };
    assert.deepEqual({ ...userRow }, { role: "user", revision: 1 });

    const termRow = db
      .prepare("SELECT revision FROM business_term WHERE id = ?")
      .get("legacy_term") as { revision: number };
    assert.equal(termRow.revision, 1);

    const legacyRaw = db
      .prepare(
        "SELECT sensitivity_tags_json, accessed_sources_json FROM kernel_audit_log WHERE user_id = ?",
      )
      .get("legacy_user") as {
      sensitivity_tags_json: string;
      accessed_sources_json: string | null;
    };
    assert.equal(legacyRaw.sensitivity_tags_json, '["restricted_plan"]');
    assert.equal(legacyRaw.accessed_sources_json, null);

    const store = new KernelStore(db, () => new Date("2026-10-15T00:00:00.000Z"));
    store.audit({
      user_id: "new_user",
      action: "query",
      accessed_sources: ["employee_snapshot"],
      outcome: "ok",
    });
    store.audit({
      user_id: "new_user",
      action: "user_create",
      outcome: "ok",
    });

    const { entries } = store.auditEntries({ since: "2026-01-01T00:00:00.000Z" }, 10);
    const byAction = new Map(entries.map((e) => [`${e.user_id}:${e.action}`, e]));
    // Historical row MUST return null — NEVER leak legacy sensitivity_tags_json!
    assert.equal(byAction.get("legacy_user:query")?.accessed_sources, null);
    assert.deepEqual(byAction.get("new_user:query")?.accessed_sources, ["employee_snapshot"]);
    assert.deepEqual(byAction.get("new_user:user_create")?.accessed_sources, []);

    const newRaw = db
      .prepare(
        "SELECT sensitivity_tags_json, accessed_sources_json FROM kernel_audit_log WHERE user_id = 'new_user' AND action = 'query'",
      )
      .get() as { sensitivity_tags_json: string; accessed_sources_json: string };
    assert.equal(newRaw.sensitivity_tags_json, "[]");
    assert.equal(newRaw.accessed_sources_json, '["employee_snapshot"]');
  } finally {
    db.close();
  }
});

test("10. server-side audit resolution resolves titles for zero-pack admin including deleted packs without leaking private items", () =>
  withAccessFixture(async ({ dir, db, accounts }) => {
    const pkgDir = join(dir, "package");
    const dataDir = join(dir, "data");
    const service = await KernelService.open({
      db,
      authDb: accounts.db,
      packageDir: pkgDir,
      dataDir,
    });
    try {
      const services = createPlatformServices(
        db,
        service.catalog.governance(),
        accounts,
        service.audit,
      );
      const boards = new KernelBoardService({ db, kernel: service });
      const zeroAdmin = makePrincipal("zero_admin", "admin", []);

      // Create & delete a pack to verify deleted pack name persists from audit snapshot.
      const tempPack = await services.accessPacks.create(zeroAdmin, {
        name: "临时数据包",
        sources: { employee_snapshot: { columns: ["organization_name"] } },
      });
      await services.accessPacks.delete(zeroAdmin, tempPack.id, { revision: tempPack.revision });

      // Create a data pack + real user so user_create target_title resolves from authDb.
      const readerPack = await services.accessPacks.create(zeroAdmin, {
        name: "基础读取包",
        sources: {
          employee_snapshot: { columns: ["organization_name", "department_name", "fte"] },
        },
      });
      const member = await services.users.create(zeroAdmin, {
        name: "张分析师",
        email: "analyst-audit@pa.test",
        password: randomBytes(18).toString("base64url"),
        role: "user",
        orgScope: { kind: "all" },
        packIds: [readerPack.id],
      });
      const memberPrincipal = makePrincipal(member.id, "user", [readerPack.id]);

      // Member runs a certified query, creates a personal metric, and saves private & shared artifacts/boards.
      const queryRes = await service.queries.runAlgebraicQuery(memberPrincipal, {
        metrics: ["active_headcount"],
        clock: "2026-10",
      });
      assert.ok(queryRes.ok);
      const emptyRes = await service.queries.runAlgebraicQuery(memberPrincipal, {
        metrics: ["active_headcount"],
        clock: "2026-10",
        filters: [{ column: "organization_name", op: "eq", value: "不存在组织" }],
      });
      assert.ok(emptyRes.ok);

      const personalMetric = await service.metrics.defineMetric(memberPrincipal, {
        title: "绝密个人指标",
        steps: [
          { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
          {
            id: "agg",
            op: "aggregate",
            from: "base",
            by: ["organization_name"],
            measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
          },
        ],
      });
      assert.ok(personalMetric.ok);
      const personalRun = await service.queries.runAlgebraicQuery(memberPrincipal, {
        metrics: [personalMetric.metric_id],
        clock: "2026-10",
      });
      assert.ok(personalRun.ok);

      const sharedArt = await service.views.saveArtifact(memberPrincipal, {
        run_id: queryRes.payload.run_id,
        title: "公开共享视图",
        visibility: "shared",
      });
      const privateArt = await service.views.saveArtifact(memberPrincipal, {
        run_id: queryRes.payload.run_id,
        title: "成员私密视图",
        visibility: "private",
      });
      const sharedBoard = await boards.create(memberPrincipal, {
        title: "公开共享看板",
        visibility: "shared",
        tiles: [],
      });
      const archivedSharedBoard = await boards.create(memberPrincipal, {
        title: "已归档共享看板",
        visibility: "shared",
        tiles: [],
      });
      await boards.archive(memberPrincipal, archivedSharedBoard.id);
      const privateBoard = await boards.create(memberPrincipal, {
        title: "成员私密看板",
        visibility: "private",
        tiles: [],
      });

      const overview = service.audit.getAuditOverview(zeroAdmin, { limit: 50 });
      const exported = await service.audit.exportAuditEntries(zeroAdmin, {});

      // Control-plane source titles are populated for zero-pack admin in both overview and export.
      assert.equal(overview.source_titles.employee_snapshot, "员工月末快照");
      assert.equal(overview.source_titles.headcount_plan, "编制计划");
      assert.deepEqual(exported.source_titles, overview.source_titles);

      const findEntry = (
        entries: typeof overview.recent,
        pred: (e: (typeof overview.recent)[number]) => boolean,
      ) => entries.find(pred);

      // Deleted pack retains its human-readable name from the audit snapshot.
      const packDel = findEntry(
        overview.recent,
        (e) => e.action === "access_pack_delete" && e.target_id === tempPack.id,
      );
      assert.equal(packDel?.target_title, "临时数据包");
      const packCreate = findEntry(
        overview.recent,
        (e) => e.action === "access_pack_create" && e.target_id === tempPack.id,
      );
      assert.equal(packCreate?.target_title, "临时数据包");

      // User target resolves from authDb.
      const userCreate = findEntry(
        overview.recent,
        (e) => e.action === "user_create" && e.target_id === member.id,
      );
      assert.equal(userCreate?.target_title, "张分析师");

      // Certified query resolves unit_title & metric_titles even for zero-pack admin.
      const certQuery = findEntry(
        overview.recent,
        (e) => e.action === "query" && e.unit_id === "active_headcount",
      );
      assert.equal(certQuery?.unit_title, "在职人数");
      assert.deepEqual(certQuery?.metric_titles, { active_headcount: "在职人数" });
      assert.deepEqual(certQuery?.accessed_sources, ["employee_snapshot"]);

      // Friction resolves certified unit_title.
      const emptyFriction = overview.friction.empty_queries.find(
        (f) => f.unit_id === "active_headcount",
      );
      assert.equal(emptyFriction?.unit_title, "在职人数");

      // Shared unarchived artifacts & boards resolve; private or archived shared ones NEVER leak!
      assert.equal(
        findEntry(
          overview.recent,
          (e) => e.action === "artifact_save" && e.target_id === sharedArt.id,
        )?.target_title,
        "公开共享视图",
      );
      assert.equal(
        findEntry(
          overview.recent,
          (e) => e.action === "artifact_save" && e.target_id === privateArt.id,
        )?.target_title,
        undefined,
      );
      assert.equal(
        findEntry(
          overview.recent,
          (e) => e.action === "board_create" && e.target_id === sharedBoard.id,
        )?.target_title,
        "公开共享看板",
      );
      assert.equal(
        findEntry(
          overview.recent,
          (e) => e.action === "board_create" && e.target_id === archivedSharedBoard.id,
        )?.target_title,
        undefined,
      );
      assert.equal(
        findEntry(
          overview.recent,
          (e) => e.action === "board_create" && e.target_id === privateBoard.id,
        )?.target_title,
        undefined,
      );

      // Another user's personal metric title NEVER leaks into zeroAdmin's audit entries.
      const personalQueryEntry = findEntry(
        overview.recent,
        (e) => e.action === "query" && e.unit_id === personalMetric.metric_id,
      );
      assert.equal(personalQueryEntry?.unit_title, undefined);
      assert.equal(personalQueryEntry?.metric_titles, undefined);

      const serialized = JSON.stringify([overview, exported]);
      assert.doesNotMatch(serialized, /绝密个人指标|成员私密视图|成员私密看板|已归档共享看板/);
    } finally {
      await service.close();
    }
  }));

test("11. control-plane governance metadata exposes enriched sources and catalog_metrics matching hasKnownMember while keeping watermarks viewer-scoped", () =>
  withAccessFixture(async ({ service }) => {
    const zeroAdmin = makePrincipal("zero_admin", "admin", []);
    const regularUser = makePrincipal("regular_user", "user", []);

    const adminInfo = await service.catalog.getLiveGovernanceInfo(zeroAdmin);
    assert.deepEqual(adminInfo.watermarks, {});
    assert.ok(adminInfo.catalog_sources && adminInfo.catalog_sources.length >= 5);
    assert.ok(
      adminInfo.catalog_metrics && adminInfo.catalog_metrics.length === ACCESS_UNITS.length,
    );

    const snapshotMeta = adminInfo.catalog_sources.find((s) => s.id === "employee_snapshot");
    assert.equal(snapshotMeta?.time_grain, "month");
    assert.equal(snapshotMeta?.k_anonymity, 3);
    assert.equal(snapshotMeta?.supports_drilldown, true);

    const surveyMeta = adminInfo.catalog_sources.find((s) => s.id === "q12_survey");
    assert.equal(surveyMeta?.time_grain, "wave");
    assert.equal(surveyMeta?.k_anonymity, 3);
    assert.deepEqual(surveyMeta?.safe_slice_dimensions, ["department_name", "organization_name"]);
    assert.equal(surveyMeta?.supports_drilldown, false);

    const planMeta = adminInfo.catalog_sources.find((s) => s.id === "headcount_plan");
    assert.equal(planMeta?.time_grain, "month");
    assert.equal(planMeta?.k_anonymity, undefined);

    // Every metric in catalog_metrics and every non-PII source/column matches hasKnownMember.
    const gov = service.catalog.governance();
    for (const metric of adminInfo.catalog_metrics) {
      assert.equal(gov.hasKnownMember(metric.id), true, metric.id);
    }
    for (const source of adminInfo.catalog_sources) {
      assert.equal(gov.hasKnownMember(source.id), true, source.id);
      for (const col of source.columns) {
        assert.equal(gov.hasKnownMember(col.name), !col.pii, `${source.id}.${col.name}`);
      }
    }

    // Non-admin does NOT receive admin control-plane metadata.
    const userInfo = await service.catalog.getLiveGovernanceInfo(regularUser);
    assert.equal(userInfo.catalog_sources, undefined);
    assert.equal(userInfo.catalog_metrics, undefined);
    assert.deepEqual(userInfo.watermarks, {});
  }));

test("12. fallback org directory enforces column-level authorization on dept_label_column", () =>
  withAccessFixture(async ({ service, services }) => {
    const noLabelPack = await services.accessPacks.create(localAdmin, {
      name: "snap_without_dept_label",
      sources: {
        employee_snapshot: { columns: [] },
      },
    });
    const withLabelPack = await services.accessPacks.create(localAdmin, {
      name: "snap_with_dept_label",
      sources: {
        employee_snapshot: { columns: ["department_name"] },
      },
    });
    const crossSourcePack = await services.accessPacks.create(localAdmin, {
      name: "hire_label_only",
      sources: {
        employee_snapshot: { columns: [] },
        hire_events: { columns: ["department_name"] },
      },
    });

    const noLabelViewer = makePrincipal("no_label_viewer", "user", [noLabelPack.id]);
    const withLabelViewer = makePrincipal("with_label_viewer", "user", [withLabelPack.id]);
    const crossViewer = makePrincipal("cross_label_viewer", "user", [crossSourcePack.id]);
    const pkg = await service.publications.snapshot();

    // Source authorized, dept_label_column NOT authorized: IDs stay structural, raw labels withheld.
    const hiddenDir = await service.publications.getOrgDirectory(noLabelViewer);
    assert.deepEqual(hiddenDir.organizations, ["研发部", "销售部"]);
    assert.deepEqual(
      hiddenDir.departments.map((d) => [d.department_id, d.department_name]),
      [
        ["D10", "D10"],
        ["D11", "D11"],
        ["D20", "D20"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(hiddenDir), /平台组|数据组|华东区/);
    assert.deepEqual(
      service.publications.departmentLabelsFor(noLabelViewer, pkg, ["D10", "D11", "D20"]),
      {},
    );

    // Explicitly authorizing dept_label_column restores labels.
    const labeledDir = await service.publications.getOrgDirectory(withLabelViewer);
    assert.deepEqual(
      labeledDir.departments.map((d) => [d.department_id, d.department_name]),
      [
        ["D10", "平台组"],
        ["D11", "数据组"],
        ["D20", "华东区"],
      ],
    );
    assert.deepEqual(
      service.publications.departmentLabelsFor(withLabelViewer, pkg, ["D10", "D11", "D20"]),
      { D10: "平台组", D11: "数据组", D20: "华东区" },
    );

    // Label granted on hire_events (D10 only) never leaks labels from employee_snapshot (D11/D20).
    const crossDir = await service.publications.getOrgDirectory(crossViewer);
    assert.deepEqual(
      crossDir.departments.map((d) => [d.department_id, d.department_name]),
      [
        ["D10", "平台组"],
        ["D11", "D11"],
        ["D20", "D20"],
      ],
    );
    assert.deepEqual(
      service.publications.departmentLabelsFor(crossViewer, pkg, ["D10", "D11", "D20"]),
      { D10: "平台组" },
    );
  }));

test("13. listDimensionValues and listCardDimensionValues record accessed_sources in audit log", () =>
  withAccessFixture(async ({ db, service, services }) => {
    const pack = await services.accessPacks.create(localAdmin, {
      name: "dim_probe_pack",
      sources: {
        employee_snapshot: { columns: ["organization_name", "gender"] },
      },
    });
    const viewer = makePrincipal("dim_probe_viewer", "user", [pack.id]);

    const listed = await service.queries.listDimensionValues(viewer, {
      source_ids: ["employee_snapshot"],
      column: "gender",
    });
    assert.equal(listed.values.length, 2);

    const ran = await service.queries.runAlgebraicQuery(viewer, {
      metrics: ["active_headcount"],
      clock: "2026-10",
    });
    assert.ok(ran.ok);
    const cardListed = await service.queries.listCardDimensionValues(viewer, {
      run_id: ran.payload.run_id,
      column: "gender",
    });
    assert.equal(cardListed.values.length, 2);

    // Unauthorized column never queries DuckDB and records empty accessed_sources.
    const deniedCol = await service.queries.listDimensionValues(viewer, {
      source_ids: ["employee_snapshot"],
      column: "job_level_band",
    });
    assert.deepEqual(deniedCol, { column: "job_level_band", values: [], truncated: false });

    const rows = (
      db
        .prepare(
          "SELECT row_count, accessed_sources_json FROM kernel_audit_log WHERE action = 'list_dimension_values' ORDER BY id ASC",
        )
        .all() as Array<{ row_count: number; accessed_sources_json: string }>
    ).map((row) => ({
      row_count: row.row_count,
      accessed_sources_json: row.accessed_sources_json,
    }));
    assert.deepEqual(rows, [
      { row_count: 2, accessed_sources_json: '["employee_snapshot"]' },
      { row_count: 2, accessed_sources_json: '["employee_snapshot"]' },
      { row_count: 0, accessed_sources_json: "[]" },
    ]);

    // P2-5: shared MCP/agent `tool.lookup` records the exact same accessed_sources as list_dimension_values.
    const surface = sharedToolSurface({ kernel: service, terms: services.terms });
    const lookupTool = surface.modelToolsFor(viewer).find((t) => t.name === "lookup");
    assert.ok(lookupTool);
    const lookupOutcome = await lookupTool.execute(
      viewer,
      { dimensions: [{ column: "gender", sources: ["employee_snapshot"] }] },
      { channel: "mcp" },
    );
    assert.equal(lookupOutcome.ok, true);
    const lookupRow = db
      .prepare(
        "SELECT row_count, accessed_sources_json FROM kernel_audit_log WHERE action = 'tool.lookup' ORDER BY id DESC LIMIT 1",
      )
      .get() as { row_count: number; accessed_sources_json: string };
    assert.deepEqual(
      {
        row_count: lookupRow.row_count,
        accessed_sources_json: lookupRow.accessed_sources_json,
      },
      {
        row_count: 2,
        accessed_sources_json: '["employee_snapshot"]',
      },
    );

    // P2-3 (round 3): batch `tool.lookup` failing mid-batch still audits already-read sources.
    const partialPack = await services.accessPacks.create(localAdmin, {
      name: "dim_probe_partial_fail",
      sources: {
        employee_snapshot: { columns: ["organization_name", "gender"] },
      },
    });
    const partialViewer = makePrincipal("dim_probe_partial", "user", [partialPack.id]);
    const originalDimValues = service.queries.dimensionValues.bind(service.queries);
    let callIndex = 0;
    service.queries.dimensionValues = (async (...args: Parameters<typeof originalDimValues>) => {
      if (++callIndex === 2)
        throw new KernelRequestError(504, "QUERY_TIMEOUT", "模拟第二项查询失败");
      return originalDimValues(...args);
    }) as typeof service.queries.dimensionValues;
    let partialOutcome: Awaited<ReturnType<typeof lookupTool.execute>>;
    try {
      partialOutcome = await lookupTool.execute(
        partialViewer,
        {
          dimensions: [
            { column: "gender", sources: ["employee_snapshot"] },
            { column: "gender", sources: ["employee_snapshot"] },
          ],
        },
        { channel: "mcp" },
      );
    } finally {
      service.queries.dimensionValues = originalDimValues;
    }
    assert.equal(partialOutcome.ok, false);
    assert.equal(partialOutcome.error.code, "QUERY_TIMEOUT");
    const failedLookupRow = db
      .prepare(
        "SELECT outcome, error_code, accessed_sources_json FROM kernel_audit_log WHERE action = 'tool.lookup' AND outcome = 'error' ORDER BY id DESC LIMIT 1",
      )
      .get() as { outcome: string; error_code: string; accessed_sources_json: string };
    assert.deepEqual(
      {
        outcome: failedLookupRow.outcome,
        error_code: failedLookupRow.error_code,
        accessed_sources_json: failedLookupRow.accessed_sources_json,
      },
      {
        outcome: "error",
        error_code: "QUERY_TIMEOUT",
        accessed_sources_json: '["employee_snapshot"]',
      },
    );
  }));

test("14. CLI create_user --pack fails closed on id/name ambiguity while --pack-id matches exact id", () => {
  const known = [
    { id: "uuid-drilldown", name: "core_hr" },
    { id: "core_hr", name: "基础人事与敬业度" },
  ];
  assert.throws(
    () => resolveCliPackIds(known, { pack: ["core_hr"] }),
    /同时命中多个配置包.*--pack-id/,
  );
  assert.deepEqual(resolveCliPackIds(known, { packId: ["core_hr"] }), ["core_hr"]);
  assert.deepEqual(resolveCliPackIds(known, { packId: ["uuid-drilldown"] }), ["uuid-drilldown"]);
  assert.deepEqual(resolveCliPackIds(known, { pack: ["基础人事与敬业度"] }), ["core_hr"]);
  assert.throws(
    () => resolveCliPackIds(known, { packId: ["基础人事与敬业度"] }),
    /未知数据权限包 ID/,
  );
});

test("15. comparison partial failure and compareBaseline both audit every accessed source", () =>
  withAccessFixture(async ({ db, service, services }) => {
    const pack = await services.accessPacks.create(localAdmin, {
      name: "compare_audit_pack",
      sources: {
        employee_snapshot: { columns: ["organization_name", "gender"] },
        hire_events: { columns: ["organization_name", "department_name"] },
      },
    });
    const viewer = makePrincipal("compare_audit_viewer", "user", [pack.id]);

    // P2-3 (round 4): primary side reads `employee_snapshot`, reference side fails with REFERENCE_UNKNOWN.
    const failedCompare = await service.queries.runAlgebraicQuery(viewer, {
      metrics: ["active_headcount"],
      clock: "2026-10",
      compare_to: { metrics: ["missing_metric"] },
    });
    assert.equal(failedCompare.ok, false);
    const failedCompareRow = db
      .prepare(
        "SELECT outcome, error_code, accessed_sources_json FROM kernel_audit_log WHERE action = 'query' AND outcome = 'error' ORDER BY id DESC LIMIT 1",
      )
      .get() as { outcome: string; error_code: string; accessed_sources_json: string };
    assert.deepEqual(
      {
        outcome: failedCompareRow.outcome,
        error_code: failedCompareRow.error_code,
        accessed_sources_json: failedCompareRow.accessed_sources_json,
      },
      {
        outcome: "error",
        error_code: "REFERENCE_UNKNOWN",
        accessed_sources_json: '["employee_snapshot"]',
      },
    );

    // P2-4 (round 4): compareBaseline on derived metric reading `hire_events` against official
    // `active_headcount` reading `employee_snapshot` audits BOTH sources.
    const derived = await service.metrics.defineMetric(viewer, {
      title: "入职口径派生人数",
      based_on: { unit_id: "active_headcount" },
      params: [],
      steps: [
        { id: "h", op: "scan", source: "hire_events", time: "during(2026-01, clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "h",
          by: ["group_by"],
          measures: {
            active_headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
          },
        },
      ],
    });
    assert.ok("metric_id" in derived);
    const derivedRun = await service.queries.runAlgebraicQuery(viewer, {
      metrics: [{ unit_id: derived.metric_id, version: derived.version }],
      clock: "2026-10",
    });
    assert.equal(derivedRun.ok, true);
    if (!derivedRun.ok) return;
    const baseline = await service.queries.compareBaseline(viewer, {
      run_id: derivedRun.payload.run_id,
    });
    assert.equal(baseline.comparison.comparable, true);
    const baselineRow = db
      .prepare(
        "SELECT outcome, accessed_sources_json FROM kernel_audit_log WHERE action = 'compare_baseline' ORDER BY id DESC LIMIT 1",
      )
      .get() as { outcome: string; accessed_sources_json: string };
    assert.deepEqual(
      {
        outcome: baselineRow.outcome,
        accessed_sources_json: baselineRow.accessed_sources_json,
      },
      {
        outcome: "ok",
        accessed_sources_json: '["employee_snapshot","hire_events"]',
      },
    );
  }));
