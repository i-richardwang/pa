import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog, parsePolicy, stampPhysicalTypes } from "@pa/kernel";
import {
  CardHostContextSchema,
  CrystalBoxPayloadSchema,
  KernelOrgDirectoryViewSchema,
} from "@pa/kernel/protocol";
import { withAccounts } from "../src/cli/account_store.ts";
import { validateKernelPackage } from "../src/cli/kernel_package_validator.ts";
import { readConfig } from "../src/config.ts";
import { localAdmin, openAuth } from "../src/core/auth.ts";
import { createPlatformServices } from "../src/core/services.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { loadKernelPackage } from "../src/kernel/catalog_loader.ts";
import { verifyPublication } from "../src/kernel/publication_verification.ts";
import { KernelService } from "../src/kernel/service.ts";
import { ConflictError, PlatformError, ValidationError } from "../src/platform/errors.ts";
import { validateOrgSelection } from "../src/platform/governance.ts";
import { KernelOrgDirectory } from "../src/platform/org_directory.ts";
import type { Principal } from "../src/platform/principal.ts";
import { upsertAccessPack } from "../src/storage/access_packs.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";

interface OrgUnitRow {
  unit_id: string | null;
  name: string | null;
  parent_id: string | null;
  path: string | null;
  organization: string | null;
  tier_key: string | null;
  tier_label: string | null;
  represents_org: string | null;
  required_source: string | null;
  applicable_sources: string | null;
  sort_order: number | null;
  status: string | null;
  selectable: boolean | null;
}

const unit = (
  overrides: Partial<OrgUnitRow> & Pick<OrgUnitRow, "unit_id" | "name">,
): OrgUnitRow => ({
  parent_id: null,
  path: null,
  organization: null,
  tier_key: null,
  tier_label: null,
  represents_org: null,
  required_source: null,
  applicable_sources: null,
  sort_order: null,
  status: "active",
  selectable: true,
  ...overrides,
});

function seedOrgPacks(db: SqliteDatabase): void {
  upsertAccessPack(db, "pack_staff", {
    name: "pack_staff",
    sources: {
      staff: {
        columns: [
          "snapshot_month",
          "employee_id",
          "org_name",
          "department_id",
          "dept_path",
          "department_name",
          "job_family",
          "job_title",
        ],
      },
    },
  });
  upsertAccessPack(db, "pack_secret", {
    name: "pack_secret",
    sources: {
      secret_plan: {
        columns: ["plan_month", "org_name", "dept_path", "budget"],
      },
    },
  });
  upsertAccessPack(db, "pack_survey", {
    name: "pack_survey",
    sources: {
      survey: {
        columns: [
          "wave_month",
          "response_id",
          "org_name",
          "department_id",
          "dept_path",
          "department_name",
          "score",
        ],
      },
    },
  });
}

const principal = (
  userId: string,
  rest: Omit<Principal, "userId" | "email" | "name">,
): Principal => ({
  userId,
  email: `${userId}@org.test`,
  name: userId,
  ...rest,
});

const ADMIN = principal("admin", {
  role: "admin",
  orgScope: { kind: "all" },
  packIds: ["pack_staff", "pack_secret"],
});

const ANALYST_ALL = principal("analyst_all", {
  role: "user",
  orgScope: { kind: "all" },
  packIds: ["pack_staff"],
});

const ANALYST_SECRET = principal("analyst_secret", {
  role: "user",
  orgScope: { kind: "all" },
  packIds: ["pack_staff", "pack_secret"],
});

const ANALYST_D11 = principal("analyst_d11", {
  role: "user",
  orgScope: { kind: "scoped", department_ids: ["D11"] },
  packIds: ["pack_staff"],
});

const ANALYST_ORG_A = principal("analyst_org_a", {
  role: "user",
  orgScope: { kind: "scoped", organizations: ["Org A"] },
  packIds: ["pack_staff"],
});

const BASE_CATALOG = {
  org_directory: { table_ref: "org_units.parquet" },
  hierarchies: {
    org: {
      title: "组织架构",
      levels: ["org_name", "department_name"],
      level_tiers: { org_name: "organization", department_name: "department" },
    },
    job: {
      title: "职务体系",
      levels: ["job_family", "job_title"],
    },
  },
  sources: {
    staff: {
      id: "staff",
      title: "员工快照",
      role: "entity_state",
      table_ref: "staff.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "snapshot_month",
      time_grain: "month",
      org_scope: {
        org_column: "org_name",
        dept_id_column: "department_id",
        dept_path_column: "dept_path",
        dept_label_column: "department_name",
        hierarchy: ["org_name", "department_name"],
        context_label: "在职组织",
      },
      columns: {
        snapshot_month: { scalar: "date", title: "月份" },
        employee_id: {
          scalar: "string",
          title: "员工编号",
          identity: { entity: "employee", class: "entity_key", person_entity: true },
        },
        org_name: { scalar: "string", title: "事业部" },
        department_id: { scalar: "string", title: "部门编码", hidden: true, groupable: false },
        dept_path: { scalar: "string", title: "部门路径", hidden: true, groupable: false },
        department_name: { scalar: "string", title: "部门" },
        job_family: { scalar: "string", title: "职族" },
        job_title: { scalar: "string", title: "职位" },
      },
    },
    secret_plan: {
      id: "secret_plan",
      title: "涉密编制计划",
      role: "org_aggregate",
      table_ref: "secret_plan.parquet",
      privacy_tier: "governed_business",
      time_column: "plan_month",
      time_grain: "month",
      org_scope: {
        org_column: "org_name",
        dept_path_column: "dept_path",
        context_label: "计划组织",
      },
      columns: {
        plan_month: { scalar: "date", title: "月份" },
        org_name: { scalar: "string", title: "事业部" },
        dept_path: { scalar: "string", title: "部门路径", hidden: true, groupable: false },
        budget: { scalar: "number", title: "预算编制", quantity: "stock" },
      },
    },
  },
};

const BASE_POLICY = {
  sources: {
    staff: {
      role: "entity_state",
      time_column: "snapshot_month",
      entity_key: "employee_id",
      org_column: "org_name",
      dept_path_column: "dept_path",
      privacy_tier: "governed_business",
      k_anonymity: 0,
      public_group_keys: ["department_id", "dept_path", "org_name", "snapshot_month"],
      strict_slice_keys: [],
      strict_answer_keys: [],
      columns: {
        snapshot_month: { pii: false },
        employee_id: {
          pii: false,
          personal_identity: { entity: "employee", class: "entity_key", person_entity: true },
        },
        org_name: { pii: false },
        department_id: { pii: false },
        dept_path: { pii: false },
        department_name: { pii: false },
        job_family: { pii: false },
        job_title: { pii: false },
      },
    },
    secret_plan: {
      role: "org_aggregate",
      time_column: "plan_month",
      org_column: "org_name",
      dept_path_column: "dept_path",
      privacy_tier: "governed_business",
      k_anonymity: 0,
      public_group_keys: ["dept_path", "org_name", "plan_month"],
      strict_slice_keys: [],
      strict_answer_keys: [],
      columns: {
        plan_month: { pii: false },
        org_name: { pii: false },
        dept_path: { pii: false },
        budget: { pii: false },
      },
    },
  },
};

const HEADCOUNT_UNIT = {
  id: "headcount",
  title: "在职人数",
  version: "1",
  status: "certified",
  space: "certified",
  params: [],
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "agg",
      op: "aggregate",
      from: "base",
      by: ["group_by"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
  assertions: [
    {
      id: "total_oct",
      description: "Org A 在职 2 人",
      clock: { kind: "point", at: "2026-11" },
      row_where: { org_name: "Org A" },
      column: "headcount",
      expect: 2,
    },
  ],
};

const VALID_ORG_UNITS: OrgUnitRow[] = [
  // Pure container division and dept_set nodes (no employees sit directly on org_a or set_1)
  unit({
    unit_id: "org_b",
    name: "Org B",
    path: "/org_b/",
    organization: "Org B",
    tier_key: "organization",
    tier_label: "事业部",
    represents_org: "Org B",
    sort_order: 20,
  }),
  unit({
    unit_id: "org_a",
    name: "Org A",
    path: "/org_a/",
    organization: "Org A",
    tier_key: "organization",
    tier_label: "事业部",
    represents_org: "Org A",
    sort_order: 10,
  }),
  unit({
    unit_id: "set_1",
    name: "核心研发集",
    parent_id: "org_a",
    path: "/org_a/set_1/",
    organization: "Org A",
    tier_key: "dept_set",
    tier_label: "部门集",
    sort_order: 10,
  }),
  unit({
    unit_id: "D11",
    name: "基础架构部",
    parent_id: "set_1",
    path: "/org_a/set_1/D11/",
    organization: "Org A",
    tier_key: "department",
    tier_label: "部门",
    sort_order: 20,
  }),
  unit({
    unit_id: "D12",
    name: "存储子组",
    parent_id: "D11",
    path: "/org_a/set_1/D11/D12/",
    organization: "Org A",
    tier_key: "sub_department",
    tier_label: "子部门",
    sort_order: 10,
  }),
  unit({
    unit_id: "D10",
    name: "平台部",
    parent_id: "set_1",
    path: "/org_a/set_1/D10/",
    organization: "Org A",
    tier_key: "department",
    tier_label: "部门",
    sort_order: 10,
  }),
  unit({
    unit_id: "D_LEGACY",
    name: "旧版支撑部",
    parent_id: "org_a",
    path: "/org_a/D_LEGACY/",
    organization: "Org A",
    tier_key: "department",
    tier_label: "部门",
    sort_order: 90,
    status: "archived",
  }),
  unit({
    unit_id: "D_SECRET_PARENT",
    name: "涉密研发中心",
    parent_id: "org_b",
    path: "/org_b/D_SECRET_PARENT/",
    organization: "Org B",
    tier_key: "dept_set",
    tier_label: "部门集",
    required_source: "secret_plan",
    sort_order: 10,
  }),
  unit({
    unit_id: "D_PUBLIC_CHILD",
    name: "公开外协组",
    parent_id: "D_SECRET_PARENT",
    path: "/org_b/D_SECRET_PARENT/D_PUBLIC_CHILD/",
    organization: "Org B",
    tier_key: "department",
    tier_label: "部门",
    sort_order: 10,
  }),
  unit({
    unit_id: "D_SECRET_ARCHIVED",
    name: "涉密历史组",
    parent_id: "org_b",
    path: "/org_b/D_SECRET_ARCHIVED/",
    organization: "Org B",
    tier_key: "department",
    tier_label: "部门",
    required_source: "secret_plan",
    sort_order: 99,
    status: "archived",
  }),
  // Off-tree standalone organization nodes (path = null, parent_id = null)
  unit({
    unit_id: "finance_special",
    name: "财务专项",
    organization: "财务专项",
    represents_org: "财务专项",
    applicable_sources: '["staff"]',
    tier_key: "organization",
    tier_label: "专项组织",
    sort_order: 30,
  }),
  unit({
    unit_id: "secret_special",
    name: "涉密专项",
    represents_org: "涉密专项",
    applicable_sources: '["secret_plan"]',
    tier_key: "organization",
    tier_label: "专项组织",
    required_source: "secret_plan",
    sort_order: 40,
  }),
  // Archived node sharing represents_org with an active node is permitted.
  unit({
    unit_id: "org_a_old",
    name: "Org A（旧）",
    path: "/org_a_old/",
    organization: "Org A",
    represents_org: "Org A",
    status: "archived",
  }),
];

async function writeStaffParquet(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  staffPath: string,
) {
  await conn.run(
    `COPY (
      SELECT * FROM (VALUES
        (DATE '2026-11-01', 'E1', 'Org A', 'D11', '/org_a/set_1/D11/', '基础架构部', '工程', '高级工程师'),
        (DATE '2026-11-01', 'E2', 'Org A', 'D12', '/org_a/set_1/D11/D12/', '存储子组', '工程', '存储工程师'),
        (DATE '2026-11-01', 'E3', 'Org A', 'D_LEGACY', '/org_a/D_LEGACY/', '旧版支撑部', '运维', '运维工程师'),
        (DATE '2026-11-01', 'E4', 'Org B', 'D_PUBLIC_CHILD', '/org_b/D_SECRET_PARENT/D_PUBLIC_CHILD/', '公开外协组', '外协', '外协专员')
      ) AS t(snapshot_month, employee_id, org_name, department_id, dept_path, department_name, job_family, job_title)
    ) TO '${staffPath.replaceAll("'", "''")}' (FORMAT parquet)`,
  );
}

async function writeSecretPlanParquet(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  planPath: string,
) {
  await conn.run(
    `COPY (
      SELECT * FROM (VALUES
        (DATE '2026-11-01', 'Org B', '/org_b/D_SECRET_PARENT/', 10)
      ) AS t(plan_month, org_name, dept_path, budget)
    ) TO '${planPath.replaceAll("'", "''")}' (FORMAT parquet)`,
  );
}

async function writeOrgUnitsParquet(
  conn: Awaited<ReturnType<DuckDBInstance["connect"]>>,
  parquetPath: string,
  rows: readonly OrgUnitRow[],
) {
  await conn.run(`CREATE OR REPLACE TEMP TABLE _org_units (
    unit_id VARCHAR,
    name VARCHAR,
    parent_id VARCHAR,
    path VARCHAR,
    organization VARCHAR,
    tier_key VARCHAR,
    tier_label VARCHAR,
    represents_org VARCHAR,
    required_source VARCHAR,
    applicable_sources VARCHAR,
    sort_order INTEGER,
    status VARCHAR,
    selectable BOOLEAN
  )`);
  for (const r of rows) {
    await conn.run(
      "INSERT INTO _org_units VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)",
      [
        r.unit_id,
        r.name,
        r.parent_id,
        r.path,
        r.organization,
        r.tier_key,
        r.tier_label,
        r.represents_org,
        r.required_source,
        r.applicable_sources,
        r.sort_order,
        r.status,
        r.selectable,
      ],
    );
  }
  await conn.run(`COPY _org_units TO '${parquetPath.replaceAll("'", "''")}' (FORMAT parquet)`);
  await conn.run("DROP TABLE _org_units");
}

async function setupPublication(
  orgRows: readonly OrgUnitRow[],
  options: {
    registerOrgFile?: boolean;
    tamperOrgSha?: boolean;
    customOrgSql?: string;
    includePolicy?: boolean;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "pa-auth-org-"));
  const pkgDir = join(dir, "pkg");
  const dataDir = join(dir, "data");
  const versionDir = join(dataDir, "versions", "v1");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(versionDir, { recursive: true });
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(BASE_CATALOG));
  if (options.includePolicy !== false) {
    await writeFile(join(pkgDir, "policy.json"), JSON.stringify(BASE_POLICY));
  }
  await writeFile(join(pkgDir, "units", "headcount.json"), JSON.stringify(HEADCOUNT_UNIT));

  const staffPath = join(versionDir, "staff.parquet");
  const planPath = join(versionDir, "secret_plan.parquet");
  const orgPath = join(versionDir, "org_units.parquet");
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      await writeStaffParquet(conn, staffPath);
      await writeSecretPlanParquet(conn, planPath);
      if (options.customOrgSql) {
        await conn.run(
          `COPY (${options.customOrgSql}) TO '${orgPath.replaceAll("'", "''")}' (FORMAT parquet)`,
        );
      } else {
        await writeOrgUnitsParquet(conn, orgPath, orgRows);
      }
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }

  const sha = async (p: string) =>
    createHash("sha256")
      .update(await readFile(p))
      .digest("hex");
  const files: Record<string, { sha256: string }> = {
    "staff.parquet": { sha256: await sha(staffPath) },
    "secret_plan.parquet": { sha256: await sha(planPath) },
  };
  if (options.registerOrgFile !== false) {
    files["org_units.parquet"] = {
      sha256: options.tamperOrgSha ? "0".repeat(64) : await sha(orgPath),
    };
  }
  await writeFile(
    join(versionDir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-11-01T00:00:00Z",
      watermarks: { staff: "2026-11", secret_plan: "2026-11" },
      files,
    }),
  );
  return { dir, pkgDir, dataDir, versionDir };
}

test("authoritative org_units.parquet publication verification fails closed on every integrity violation", async () => {
  const cases: [string, readonly OrgUnitRow[], Parameters<typeof setupPublication>[1], RegExp][] = [
    [
      "unregistered org_units file",
      VALID_ORG_UNITS,
      { registerOrgFile: false },
      /未登记组织目录文件/,
    ],
    ["tampered SHA-256", VALID_ORG_UNITS, { tamperOrgSha: true }, /SHA-256/],
    [
      "missing required column status",
      [],
      { customOrgSql: "SELECT 'u1' AS unit_id, '名称' AS name" },
      /缺少必填列「status」/,
    ],
    [
      "wrong sort_order column type",
      [],
      {
        customOrgSql:
          "SELECT 'u1' AS unit_id, '名称' AS name, 'active' AS status, 'bad' AS sort_order",
      },
      /sort_order.*数值类型/,
    ],
    [
      "empty unit_id",
      [unit({ unit_id: "", name: "空ID", path: "/x/", organization: "Org A" })],
      {},
      /unit_id 不能为空/,
    ],
    [
      "unit_id containing slash",
      [unit({ unit_id: "a/b", name: "非法ID", path: "/a/b/", organization: "Org A" })],
      {},
      /不能包含「\/」/,
    ],
    [
      "duplicate unit_id",
      [
        unit({ unit_id: "u1", name: "一", path: "/u1/", organization: "Org A" }),
        unit({ unit_id: "u1", name: "二", path: "/u1/", organization: "Org A" }),
      ],
      {},
      /unit_id「u1」重复/,
    ],
    [
      "empty name",
      [unit({ unit_id: "u1", name: "   ", path: "/u1/", organization: "Org A" })],
      {},
      /name 不能为空/,
    ],
    [
      "invalid status",
      [unit({ unit_id: "u1", name: "一", path: "/u1/", organization: "Org A", status: "deleted" })],
      {},
      /仅允许 active 或 archived/,
    ],
    [
      "dangling parent_id",
      [
        unit({
          unit_id: "u1",
          name: "一",
          parent_id: "ghost",
          path: "/ghost/u1/",
          organization: "Org A",
        }),
      ],
      {},
      /parent_id「ghost」不存在/,
    ],
    [
      "self cycle",
      [unit({ unit_id: "u1", name: "自环", parent_id: "u1", path: "/u1/", organization: "Org A" })],
      {},
      /存在环/,
    ],
    [
      "two-node cycle",
      [
        unit({ unit_id: "a", name: "A", parent_id: "b", path: "/b/a/", organization: "Org A" }),
        unit({ unit_id: "b", name: "B", parent_id: "a", path: "/a/b/", organization: "Org A" }),
      ],
      {},
      /存在环/,
    ],
    [
      "path mismatch with parent chain",
      [
        unit({ unit_id: "a", name: "A", path: "/a/", organization: "Org A" }),
        unit({ unit_id: "b", name: "B", parent_id: "a", path: "/wrong/b/", organization: "Org A" }),
      ],
      {},
      /推导路径「\/a\/b\/」不一致/,
    ],
    [
      "pathless node with parent_id",
      [
        unit({ unit_id: "a", name: "A", path: "/a/", organization: "Org A" }),
        unit({ unit_id: "b", name: "B", parent_id: "a", path: null, organization: "Org A" }),
      ],
      {},
      /未声明 path 时不能声明 parent_id/,
    ],
    [
      "pathless node without org or represents_org",
      [unit({ unit_id: "orphan", name: "无组织", path: null })],
      {},
      /缺少 represents_org 或 organization/,
    ],
    [
      "contradictory represents_org and organization",
      [
        unit({
          unit_id: "a",
          name: "A",
          path: "/a/",
          organization: "Org A",
          represents_org: "Org B",
        }),
      ],
      {},
      /与 organization「Org A」矛盾/,
    ],
    [
      "nested business organizations through a department",
      [
        unit({ unit_id: "a", name: "A", path: "/a/", represents_org: "A" }),
        unit({ unit_id: "d", name: "D", path: "/a/d/", parent_id: "a", organization: "A" }),
        unit({ unit_id: "b", name: "B", path: "/a/d/b/", parent_id: "d", represents_org: "B" }),
      ],
      {},
      /不能嵌套/,
    ],
    [
      "department belongs to a different organization",
      [
        unit({ unit_id: "d", name: "D", path: "/a/d/", parent_id: "a", organization: "B" }),
        unit({ unit_id: "a", name: "A", path: "/a/", represents_org: "A" }),
      ],
      {},
      /organization 与所属组织「A」不一致/,
    ],
    [
      "applicable_sources on department",
      [unit({ unit_id: "a", name: "A", path: "/a/", applicable_sources: '["staff"]' })],
      {},
      /applicable_sources 仅适用于树外对象/,
    ],
    [
      "NULL selectable",
      [unit({ unit_id: "a", name: "A", path: "/a/", selectable: null })],
      {},
      /selectable 不能为空/,
    ],
    [
      "string selectable",
      [],
      {
        customOrgSql:
          "SELECT 'a' AS unit_id, 'A' AS name, '/a/' AS path, 'active' AS status, 'false' AS selectable",
      },
      /selectable」须为布尔类型/,
    ],
    [
      "duplicate active represents_org",
      [
        unit({
          unit_id: "a1",
          name: "A1",
          path: "/a1/",
          organization: "Org A",
          represents_org: "Org A",
        }),
        unit({
          unit_id: "a2",
          name: "A2",
          path: "/a2/",
          organization: "Org A",
          represents_org: "Org A",
        }),
      ],
      {},
      /同时声明 represents_org「Org A」/,
    ],
    [
      "duplicate active representedOrgKey across pathless organization and explicit represents_org",
      [
        unit({
          unit_id: "a1",
          name: "A1",
          path: "/a1/",
          organization: "Org A",
          represents_org: "Org A",
        }),
        unit({
          unit_id: "a2",
          name: "A2",
          path: null,
          organization: "Org A",
          represents_org: null,
        }),
      ],
      {},
      /同时声明 represents_org「Org A」/,
    ],
    [
      "legacy non-empty sensitivity column fails closed",
      [],
      {
        customOrgSql:
          "SELECT 'org_a' AS unit_id, 'Org A' AS name, '/org_a/' AS path, 'Org A' AS organization, 'Org A' AS represents_org, 'active' AS status, 'restricted_org' AS sensitivity",
      },
      /不兼容的敏感度列「sensitivity」/,
    ],
    [
      "legacy uppercase non-empty SENSITIVITY column fails closed",
      [],
      {
        customOrgSql:
          "SELECT 'org_a' AS unit_id, 'Org A' AS name, '/org_a/' AS path, 'Org A' AS organization, 'Org A' AS represents_org, 'active' AS status, 'restricted_org' AS \"SENSITIVITY\"",
      },
      /不兼容的敏感度列「SENSITIVITY」/,
    ],
  ];

  for (const value of [
    "",
    "staff",
    "null",
    "[]",
    '["staff","staff"]',
    '["missing"]',
    '[" staff"]',
    "[1]",
  ]) {
    cases.push([
      `invalid applicable_sources: ${value}`,
      [unit({ unit_id: "a", name: "A", organization: "A", applicable_sources: value })],
      {},
      /applicable_sources 必须为非空、无重复的已声明数据源 ID 数组/,
    ]);
  }

  // Without a selectable column all active nodes remain eligible, including ancestors.
  const emptySensFx = await setupPublication([], {
    customOrgSql: `SELECT *, 'active' AS status, CAST(NULL AS VARCHAR) AS sensitivity FROM (VALUES
      ('group', 'Group', '/group/', NULL, NULL),
      ('org_a', 'Org A', '/group/org_a/', 'group', 'Org A')
    ) AS t(unit_id, name, path, parent_id, represents_org)`,
  });
  const emptySensDuck = await DuckDBInstance.create(":memory:");
  try {
    const okReport = await validateKernelPackage(emptySensFx.pkgDir, emptySensFx.dataDir);
    assert.ok(
      !okReport.issues.some((i) => i.code === "PUBLICATION_INVALID"),
      JSON.stringify(okReport.issues),
    );
    const loaded = await loadKernelPackage(emptySensDuck, emptySensFx.pkgDir, emptySensFx.dataDir);
    const directory = loaded.orgDirectory.visibleDirectory({ kind: "all" });
    assert.deepEqual(directory.organizations, ["Org A"]);
    assert.deepEqual(
      directory.departments.map((d) => d.department_id),
      ["group", "org_a"],
    );
  } finally {
    emptySensDuck.closeSync();
    await rm(emptySensFx.dir, { recursive: true, force: true });
  }

  for (const [label, rows, opts, pattern] of cases) {
    const fx = await setupPublication(rows, opts);
    const duck = await DuckDBInstance.create(":memory:");
    try {
      const report = await validateKernelPackage(fx.pkgDir, fx.dataDir);
      assert.ok(
        report.issues.some((i) => i.code === "PUBLICATION_INVALID" && pattern.test(i.message)),
        `${label}: expected ${pattern}, got ${JSON.stringify(report.issues)}`,
      );
      await assert.rejects(loadKernelPackage(duck, fx.pkgDir, fx.dataDir), pattern, label);
    } finally {
      duck.closeSync();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }
});

test("authoritative org directory preserves containers, filters archived & sensitive nodes, trims paths, resolves archived card labels, and supports lookup", async () => {
  const fx = await setupPublication(VALID_ORG_UNITS);
  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: fx.pkgDir, dataDir: fx.dataDir });

    // 1. Admin (granted pack_staff + pack_secret) sees all active nodes in sort_order,
    //    pure container nodes preserved, off-tree nodes in organizations only, archived excluded.
    const adminDir = KernelOrgDirectoryViewSchema.parse(
      await service.publications.getOrgDirectory(ADMIN),
    );
    assert.deepEqual(adminDir.organizations, ["Org A", "Org B", "财务专项", "涉密专项"]);
    assert.deepEqual(
      adminDir.departments.map((d) => [
        d.department_id,
        d.parent_id,
        d.department_id_path,
        d.tier_key,
        d.represents_org,
      ]),
      [
        ["org_a", null, "/org_a/", "organization", "Org A"],
        ["set_1", "org_a", "/org_a/set_1/", "dept_set", undefined],
        ["D10", "set_1", "/org_a/set_1/D10/", "department", undefined],
        ["D11", "set_1", "/org_a/set_1/D11/", "department", undefined],
        ["D12", "D11", "/org_a/set_1/D11/D12/", "sub_department", undefined],
        ["org_b", null, "/org_b/", "organization", "Org B"],
        ["D_SECRET_PARENT", "org_b", "/org_b/D_SECRET_PARENT/", "dept_set", undefined],
        [
          "D_PUBLIC_CHILD",
          "D_SECRET_PARENT",
          "/org_b/D_SECRET_PARENT/D_PUBLIC_CHILD/",
          "department",
          undefined,
        ],
      ],
    );
    assert.doesNotMatch(
      JSON.stringify(adminDir),
      /D_LEGACY|旧版支撑部|D_SECRET_ARCHIVED|org_a_old/,
    );

    // 2. Analyst without restricted_org sees zero trace of sensitive nodes (tree or off-tree),
    //    and public child beneath hidden sensitive parent has parent_id=null & trimmed path.
    const analystAllDir = await service.publications.getOrgDirectory(ANALYST_ALL);
    assert.deepEqual(analystAllDir.organizations, ["Org A", "Org B", "财务专项"]);
    assert.doesNotMatch(JSON.stringify(analystAllDir), /D_SECRET_PARENT|涉密研发中心|涉密专项/);
    const publicChild = analystAllDir.departments.find((d) => d.department_id === "D_PUBLIC_CHILD");
    assert.deepEqual(publicChild, {
      department_id: "D_PUBLIC_CHILD",
      department_name: "公开外协组",
      department_id_path: "/D_PUBLIC_CHILD/",
      organization: "Org B",
      parent_id: null,
      tier_key: "department",
      tier_label: "部门",
    });

    // 3. Analyst granted restricted_org sees sensitive nodes and off-tree sensitive org.
    const secretDir = await service.publications.getOrgDirectory(ANALYST_SECRET);
    assert.deepEqual(secretDir.organizations, ["Org A", "Org B", "财务专项", "涉密专项"]);
    assert.equal(
      secretDir.departments.find((d) => d.department_id === "D_PUBLIC_CHILD")?.parent_id,
      "D_SECRET_PARENT",
    );

    // 4. Scoped department grant (D11 only) trims invisible ancestors and withholds org/represents_org.
    const d11Dir = await service.publications.getOrgDirectory(ANALYST_D11);
    assert.deepEqual(d11Dir, {
      organizations: [],
      departments: [
        {
          department_id: "D11",
          department_name: "基础架构部",
          department_id_path: "/D11/",
          organization: null,
          parent_id: null,
          tier_key: "department",
          tier_label: "部门",
        },
        {
          department_id: "D12",
          department_name: "存储子组",
          department_id_path: "/D11/D12/",
          organization: null,
          parent_id: "D11",
          tier_key: "sub_department",
          tier_label: "子部门",
        },
      ],
    });
    assert.doesNotMatch(JSON.stringify(d11Dir), /org_a|set_1|Org A/);

    // 5. resolveDepartmentLabels resolves archived nodes under org + source authorization.
    const pkg = await service.publications.snapshot();
    assert.deepEqual(
      service.publications.departmentLabelsFor(ADMIN, pkg, [
        "D_LEGACY",
        "D_SECRET_ARCHIVED",
        "D11",
      ]),
      { D_LEGACY: "旧版支撑部", D_SECRET_ARCHIVED: "涉密历史组", D11: "基础架构部" },
    );
    assert.deepEqual(
      service.publications.departmentLabelsFor(ANALYST_ALL, pkg, ["D_LEGACY", "D_SECRET_ARCHIVED"]),
      { D_LEGACY: "旧版支撑部" },
    );
    assert.deepEqual(
      service.publications.departmentLabelsFor(ANALYST_D11, pkg, ["D_LEGACY", "D11"]),
      { D11: "基础架构部" },
    );
    // Direct KernelOrgDirectory filtering by readableSources (undefined = full directory for admin).
    assert.deepEqual(
      pkg.orgDirectory.visibleDirectory(ANALYST_ALL.orgScope, new Set(["staff"])).organizations,
      ["Org A", "Org B", "财务专项"],
    );
    assert.deepEqual(
      pkg.orgDirectory.visibleDirectory(ANALYST_SECRET.orgScope, new Set(["staff", "secret_plan"]))
        .organizations,
      ["Org A", "Org B", "财务专项", "涉密专项"],
    );
    assert.deepEqual(pkg.orgDirectory.visibleDirectory(ADMIN.orgScope).organizations, [
      "Org A",
      "Org B",
      "财务专项",
      "涉密专项",
    ]);

    // 6. Historical saved card referencing an archived department keeps its readable label
    //    for authorized readers and hides it for unauthorized readers.
    const liveRun = await service.queries.runAlgebraicQuery(
      ADMIN,
      { metrics: ["headcount"], clock: "2026-11", group_by: [] },
      { hostContext: true },
    );
    assert.equal(liveRun.ok, true);
    if (!liveRun.ok) return;
    CrystalBoxPayloadSchema.parse(liveRun.payload);
    const hostCtx = CardHostContextSchema.parse(liveRun.context);
    assert.deepEqual(hostCtx.hierarchies, [
      {
        id: "org",
        title: "组织架构",
        levels: ["org_name", "department_name"],
        level_tiers: { org_name: "organization", department_name: "department" },
      },
      {
        id: "job",
        title: "职务体系",
        levels: ["job_family", "job_title"],
      },
    ]);

    // Save a shared artifact, then rewrite its saved view_spec to simulate a historical view
    // that targeted D_LEGACY before it was archived.
    const saved = await service.views.saveArtifact(ADMIN, {
      run_id: liveRun.payload.run_id,
      visibility: "shared",
    });
    const legacySpec = {
      ...saved.view_spec,
      org_scope: [{ kind: "scoped", department_ids: ["D_LEGACY"] }],
    };
    db.prepare("UPDATE kernel_artifact SET view_spec_json = ? WHERE id = ?").run(
      JSON.stringify(legacySpec),
      saved.id,
    );
    const replayedOrgA = await service.queries.runArtifactCard(ANALYST_ORG_A, {
      artifact_id: saved.id,
    });
    assert.equal(replayedOrgA.ok, true);
    if (replayedOrgA.ok) {
      assert.deepEqual(replayedOrgA.payload.department_labels, { D_LEGACY: "旧版支撑部" });
    }
    const replayedD11 = await service.queries.runArtifactCard(ANALYST_D11, {
      artifact_id: saved.id,
    });
    assert.equal(replayedD11.ok, true);
    if (replayedD11.ok) {
      assert.deepEqual(replayedD11.payload.department_labels, {});
      assert.doesNotMatch(JSON.stringify(replayedD11.payload), /旧版支撑部/);
    }

    // 7. lookup({ orgs: { parent } }) works by org name, division unit_id, and department ID/name.
    const byOrgName = await service.catalog.lookupEntities(ADMIN, { orgs: { parent: "Org A" } });
    assert.deepEqual(byOrgName.found.orgs?.organizations, ["Org A"]);
    assert.deepEqual(
      byOrgName.found.orgs?.departments.map((d) => d.department_id),
      ["set_1"],
    );
    const byDivisionId = await service.catalog.lookupEntities(ADMIN, { orgs: { parent: "org_a" } });
    assert.deepEqual(byDivisionId.found.orgs?.organizations, ["Org A"]);
    assert.deepEqual(
      byDivisionId.found.orgs?.departments.map((d) => d.department_id),
      ["set_1"],
    );
    const staffOnly = await service.catalog.lookupEntities(ADMIN, { orgs: { sources: ["staff"] } });
    assert.deepEqual(staffOnly.found.orgs?.organizations, ["Org A", "Org B", "财务专项"]);
    assert.deepEqual(staffOnly.found.orgs?.standalone, [
      { name: "财务专项", label: "专项组织", sources: ["staff"] },
    ]);
    const invalidScope = await service.queries.runAlgebraicQuery(ADMIN, {
      metrics: ["headcount"],
      clock: "2026-11",
      org_scope: [{ kind: "scoped", organizations: ["Org A", "涉密专项"] }],
    });
    assert.ok(!invalidScope.ok);
    assert.equal(invalidScope.diagnostics[0]!.code, "PARAM_INVALID");
    assert.equal(invalidScope.diagnostics[0]!.node_id, "org_scope");
    assert.match(invalidScope.diagnostics[0]!.message, /涉密专项.*不适用/);
    const byDeptName = await service.catalog.lookupEntities(ADMIN, {
      orgs: { parent: "核心研发集" },
    });
    assert.deepEqual(
      byDeptName.found.orgs?.departments.map((d) => d.department_id),
      ["D10", "D11"],
    );
  } finally {
    service?.close();
    db.close();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("only selectable units appear in the directory while physical paths still honor historical grants", async () => {
  const fx = await setupPublication([
    unit({ unit_id: "group", name: "集团", path: "/group/", selectable: false }),
    unit({
      unit_id: "area",
      name: "管理区",
      path: "/group/area/",
      parent_id: "group",
      selectable: false,
    }),
    unit({
      unit_id: "empty",
      name: "空管理区",
      path: "/group/empty/",
      parent_id: "group",
      selectable: false,
    }),
    unit({ unit_id: "offtree", name: "内部项目", organization: "内部项目", selectable: false }),
    unit({
      unit_id: "a",
      name: "A",
      path: "/group/area/a/",
      parent_id: "area",
      represents_org: "A",
      sort_order: 20,
    }),
    unit({ unit_id: "d", name: "D", path: "/group/area/a/d/", parent_id: "a", organization: "A" }),
    unit({
      unit_id: "b",
      name: "B",
      path: "/group/b/",
      parent_id: "group",
      represents_org: "B",
      sort_order: 10,
    }),
    unit({ unit_id: "loose", name: "直属小组", path: "/group/loose/", parent_id: "group" }),
  ]);
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const { orgDirectory } = await loadKernelPackage(duck, fx.pkgDir, fx.dataDir);
    const directory = orgDirectory.visibleDirectory({ kind: "all" });
    assert.deepEqual(directory.organizations, ["B", "A"]);
    assert.deepEqual(
      directory.departments.map((d) => [d.department_id, d.parent_id, d.department_id_path]),
      [
        ["b", null, "/b/"],
        ["a", null, "/a/"],
        ["d", "a", "/a/d/"],
        ["loose", null, "/loose/"],
      ],
    );
    assert.throws(
      () => validateOrgSelection({ kind: "scoped", department_ids: ["area"] }, directory),
      ValidationError,
    );
    const legacy = { kind: "scoped" as const, department_ids: ["area"] };
    const scoped = orgDirectory.visibleDirectory(legacy);
    assert.deepEqual(scoped.organizations, []);
    assert.deepEqual(
      scoped.departments.map((d) => [d.department_id, d.department_id_path, d.represents_org]),
      [
        ["a", "/a/", undefined],
        ["d", "/a/d/", undefined],
      ],
    );
    assert.doesNotMatch(JSON.stringify(scoped), /area|group|管理区|集团/);
    assert.deepEqual(orgDirectory.resolveDepartmentLabels(legacy, ["group", "area", "d", "b"]), {
      area: "管理区",
      d: "D",
    });
    assert.deepEqual(
      orgDirectory.resolveDepartmentLabels({ kind: "scoped", organizations: ["A"] }, [
        "group",
        "area",
        "d",
        "b",
      ]),
      { d: "D" },
    );
  } finally {
    duck.closeSync();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("standalone metadata is scoped by grants, required source and readable applicable sources", async () => {
  const fx = await setupPublication([
    unit({
      unit_id: "shared",
      name: "共享项目",
      organization: "共享",
      tier_label: "项目",
      applicable_sources: '["staff","secret_plan"]',
      sort_order: 10,
    }),
    unit({
      unit_id: "restricted",
      name: "受限项目",
      organization: "受限",
      required_source: "secret_plan",
      applicable_sources: '["staff"]',
      sort_order: 20,
    }),
    unit({ unit_id: "plain", name: "独立", organization: "独立", sort_order: 30 }),
    unit({
      unit_id: "labeled",
      name: "有分类",
      organization: "有分类",
      tier_label: "核算单元",
      sort_order: 40,
    }),
  ]);
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const { orgDirectory } = await loadKernelPackage(duck, fx.pkgDir, fx.dataDir);
    const all = { kind: "all" as const };
    const full = KernelOrgDirectoryViewSchema.parse(orgDirectory.visibleDirectory(all));
    assert.deepEqual(full.standalone, [
      { name: "共享", label: "项目", sources: ["staff", "secret_plan"] },
      { name: "受限", sources: ["staff"] },
      { name: "有分类", label: "核算单元" },
    ]);
    const staff = orgDirectory.visibleDirectory(all, new Set(["staff"]));
    assert.deepEqual(staff.organizations, ["共享", "独立", "有分类"]);
    assert.deepEqual(staff.standalone, [
      { name: "共享", label: "项目", sources: ["staff"] },
      { name: "有分类", label: "核算单元" },
    ]);
    assert.doesNotMatch(JSON.stringify(staff), /secret_plan|受限/);
    const secret = orgDirectory.visibleDirectory(all, new Set(["secret_plan"]));
    assert.deepEqual(secret.standalone?.[0], {
      name: "共享",
      label: "项目",
      sources: ["secret_plan"],
    });
    assert.ok(!secret.organizations.includes("受限"));
    assert.deepEqual(orgDirectory.visibleDirectory(all, new Set()).organizations, [
      "独立",
      "有分类",
    ]);
    assert.deepEqual(
      orgDirectory.resolveDepartmentLabels(all, ["shared", "restricted"], new Set()),
      {},
    );
    assert.deepEqual(orgDirectory.visibleDirectory({ kind: "scoped", organizations: ["独立"] }), {
      organizations: ["独立"],
      departments: [],
    });
  } finally {
    duck.closeSync();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("KernelOrgDirectory.empty stays empty in both visibleDirectory and resolveDepartmentLabels", () => {
  assert.deepEqual(KernelOrgDirectory.empty.visibleDirectory(ADMIN.orgScope), {
    organizations: [],
    departments: [],
  });
  assert.deepEqual(KernelOrgDirectory.empty.resolveDepartmentLabels(ADMIN.orgScope, ["D10"]), {});
});

test("P0-1: sensitive or archived representative orgs are never re-exposed through public child nodes", async () => {
  const rows: OrgUnitRow[] = [
    ...VALID_ORG_UNITS,
    unit({
      unit_id: "secret_top",
      name: "涉密事业部",
      path: "/secret_top/",
      organization: "涉密事业部",
      represents_org: "涉密事业部",
      tier_key: "organization",
      tier_label: "事业部",
      required_source: "secret_plan",
      sort_order: 50,
    }),
    unit({
      unit_id: "secret_top_pub_child",
      name: "公开子部门",
      parent_id: "secret_top",
      path: "/secret_top/secret_top_pub_child/",
      organization: "涉密事业部",
      tier_key: "department",
      tier_label: "部门",
      sort_order: 10,
    }),
    unit({
      unit_id: "archived_top",
      name: "已归档事业部",
      path: "/archived_top/",
      organization: "已归档事业部",
      represents_org: "已归档事业部",
      tier_key: "organization",
      tier_label: "事业部",
      status: "archived",
      sort_order: 60,
    }),
    unit({
      unit_id: "archived_top_pub_child",
      name: "遗留现行子部门",
      parent_id: "archived_top",
      path: "/archived_top/archived_top_pub_child/",
      organization: "已归档事业部",
      tier_key: "department",
      tier_label: "部门",
      status: "active",
      sort_order: 10,
    }),
    // Pathless standalone org nodes declaring ONLY `organization` (represents_org = null, path = null)
    unit({
      unit_id: "pathless_secret_a",
      name: "树外涉密A",
      path: null,
      organization: "A",
      represents_org: null,
      required_source: "secret_plan",
      status: "active",
    }),
    unit({
      unit_id: "b_under_secret_a",
      name: "公开部门B",
      path: "/b_under_secret_a/",
      organization: "A",
      represents_org: null,
      required_source: null,
      status: "active",
    }),
    unit({
      unit_id: "pathless_archived_c",
      name: "树外归档C",
      path: null,
      organization: "C_ARCH",
      represents_org: null,
      required_source: null,
      status: "archived",
    }),
    unit({
      unit_id: "b_under_archived_c",
      name: "公开部门C子",
      path: "/b_under_archived_c/",
      organization: "C_ARCH",
      represents_org: null,
      required_source: null,
      status: "active",
    }),
  ];
  const fx = await setupPublication(rows);
  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: fx.pkgDir, dataDir: fx.dataDir });

    // Unauthorized analyst sees neither 涉密事业部, 已归档事业部, pathless sensitive A, nor pathless archived C_ARCH.
    const analystDir = await service.publications.getOrgDirectory(ANALYST_ALL);
    assert.ok(!analystDir.organizations.includes("涉密事业部"));
    assert.ok(!analystDir.organizations.includes("已归档事业部"));
    assert.ok(!analystDir.organizations.includes("A"));
    assert.ok(!analystDir.organizations.includes("C_ARCH"));
    assert.doesNotMatch(JSON.stringify(analystDir), /涉密事业部|已归档事业部|C_ARCH/);
    assert.equal(
      analystDir.departments.find((d) => d.department_id === "b_under_secret_a")?.organization,
      null,
    );
    assert.equal(
      analystDir.departments.find((d) => d.department_id === "b_under_archived_c")?.organization,
      null,
    );
    assert.throws(
      () => validateOrgSelection({ kind: "scoped", organizations: ["A"] }, analystDir),
      (err) => err instanceof ValidationError && /未知组织「A」/.test(err.message),
    );
    assert.throws(
      () => validateOrgSelection({ kind: "scoped", organizations: ["C_ARCH"] }, analystDir),
      (err) => err instanceof ValidationError && /未知组织「C_ARCH」/.test(err.message),
    );
    assert.deepEqual(
      analystDir.departments.find((d) => d.department_id === "secret_top_pub_child"),
      {
        department_id: "secret_top_pub_child",
        department_name: "公开子部门",
        department_id_path: "/secret_top_pub_child/",
        organization: null,
        parent_id: null,
        tier_key: "department",
        tier_label: "部门",
      },
    );
    assert.deepEqual(
      analystDir.departments.find((d) => d.department_id === "archived_top_pub_child"),
      {
        department_id: "archived_top_pub_child",
        department_name: "遗留现行子部门",
        department_id_path: "/archived_top_pub_child/",
        organization: null,
        parent_id: null,
        tier_key: "department",
        tier_label: "部门",
      },
    );

    // Authorized analyst (with restricted_org) sees 涉密事业部, but still NEVER sees 已归档事业部.
    const secretDir = await service.publications.getOrgDirectory(ANALYST_SECRET);
    assert.ok(secretDir.organizations.includes("涉密事业部"));
    assert.ok(!secretDir.organizations.includes("已归档事业部"));
    assert.equal(
      secretDir.departments.find((d) => d.department_id === "secret_top_pub_child")?.organization,
      "涉密事业部",
    );
    assert.equal(
      secretDir.departments.find((d) => d.department_id === "archived_top_pub_child")?.organization,
      null,
    );

    // Even admin never sees 已归档事业部 re-exposed via its active child.
    const adminDir = await service.publications.getOrgDirectory(ADMIN);
    assert.ok(!adminDir.organizations.includes("已归档事业部"));
    assert.doesNotMatch(JSON.stringify(adminDir), /已归档事业部/);
  } finally {
    service?.close();
    db.close();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("P0-2 & P1-8: non-canonical identifiers and unknown required_source fail closed", async () => {
  const over300 = "x".repeat(301);
  const cases: [string, readonly OrgUnitRow[], RegExp][] = [
    [
      "padded unit_id coexisting with canonical unit_id",
      [
        unit({ unit_id: "sales", name: "销售", path: "/sales/", organization: "Org A" }),
        unit({ unit_id: " sales ", name: "销售空白", path: "/ sales /", organization: "Org A" }),
      ],
      /unit_id 不能包含首尾空白/,
    ],
    [
      "padded name",
      [unit({ unit_id: "u1", name: " 研发 ", path: "/u1/", organization: "Org A" })],
      /name 不能包含首尾空白/,
    ],
    [
      "padded parent_id",
      [
        unit({ unit_id: "p1", name: "父", path: "/p1/", organization: "Org A" }),
        unit({
          unit_id: "c1",
          name: "子",
          parent_id: " p1 ",
          path: "/p1/c1/",
          organization: "Org A",
        }),
      ],
      /parent_id.*不能包含首尾空白/,
    ],
    [
      "padded organization",
      [unit({ unit_id: "u1", name: "一", path: "/u1/", organization: " Org A " })],
      /organization.*不能包含首尾空白/,
    ],
    [
      "padded represents_org",
      [unit({ unit_id: "u1", name: "一", path: "/u1/", represents_org: " Org A " })],
      /represents_org.*不能包含首尾空白/,
    ],
    [
      "unit_id over 300 chars",
      [unit({ unit_id: over300, name: "长ID", path: `/${over300}/`, organization: "Org A" })],
      /unit_id 长度超过 300 字符上限/,
    ],
    [
      "organization over 300 chars",
      [unit({ unit_id: "u1", name: "长组织", path: "/u1/", organization: over300 })],
      /organization.*长度超过 300 字符上限/,
    ],
    [
      "organization wildcard *",
      [unit({ unit_id: "u1", name: "通配", path: "/u1/", organization: "*" })],
      /organization 不能为「\*」/,
    ],
    [
      "represents_org wildcard *",
      [unit({ unit_id: "u1", name: "通配", path: "/u1/", represents_org: "*" })],
      /represents_org 不能为「\*」/,
    ],
    [
      "unknown required_source",
      [
        unit({
          unit_id: "u1",
          name: "未知数据源",
          path: "/u1/",
          organization: "Org A",
          required_source: "undeclared_source",
        }),
      ],
      /required_source「undeclared_source」不在目录数据源中/,
    ],
  ];

  for (const [label, rows, pattern] of cases) {
    const fx = await setupPublication(rows);
    const duck = await DuckDBInstance.create(":memory:");
    try {
      const report = await validateKernelPackage(fx.pkgDir, fx.dataDir);
      assert.ok(
        report.issues.some((i) => i.code === "PUBLICATION_INVALID" && pattern.test(i.message)),
        `${label}: expected ${pattern}, got ${JSON.stringify(report.issues)}`,
      );
      await assert.rejects(loadKernelPackage(duck, fx.pkgDir, fx.dataDir), pattern, label);
    } finally {
      duck.closeSync();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }
});

test("P0-3 & P2-3: raw Parquet case-colliding columns fail closed in verification and direct load, and stampPhysicalTypes drops stale verified_vintage", async () => {
  for (const [label, sql, placeholder, replacement] of [
    [
      "required_source vs REQUIRED_SOURCE",
      "SELECT 'u1' AS unit_id, '研发' AS name, 'active' AS status, '/u1/' AS path, 'Org A' AS organization, NULL::VARCHAR AS required_source, 'secret_plan' AS xequired_source",
      "xequired_source",
      "REQUIRED_SOURCE",
    ],
    [
      "status vs STATUS",
      "SELECT 'u1' AS unit_id, '研发' AS name, 'active' AS status, 'archived' AS xtatus, '/u1/' AS path, 'Org A' AS organization",
      "xtatus",
      "STATUS",
    ],
  ] as const) {
    const fx = await setupPublication([], { customOrgSql: sql });
    const duck = await DuckDBInstance.create(":memory:");
    try {
      // Patch the Parquet schema bytes in-place to create real case-colliding column names,
      // then update manifest.json SHA-256 so integrity passes and schema inspection runs.
      const orgPath = join(fx.versionDir, "org_units.parquet");
      const buf = Buffer.from(await readFile(orgPath));
      let patched = 0;
      for (
        let pos = buf.indexOf(placeholder);
        pos >= 0;
        pos = buf.indexOf(placeholder, pos + placeholder.length)
      ) {
        buf.write(replacement, pos, "ascii");
        patched++;
      }
      assert.ok(patched > 0, `${label}: failed to patch placeholder in Parquet`);
      await writeFile(orgPath, buf);
      const manifestPath = join(fx.versionDir, "manifest.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      manifest.files["org_units.parquet"].sha256 = createHash("sha256").update(buf).digest("hex");
      await writeFile(manifestPath, JSON.stringify(manifest));

      const report = await validateKernelPackage(fx.pkgDir, fx.dataDir);
      assert.ok(
        report.issues.some(
          (i) => i.code === "PUBLICATION_INVALID" && /大小写不敏感的重名列/.test(i.message),
        ),
        `${label}: expected duplicate column issue, got ${JSON.stringify(report.issues)}`,
      );
      await assert.rejects(
        loadKernelPackage(duck, fx.pkgDir, fx.dataDir),
        /大小写不敏感的重名列/,
        label,
      );
      // Direct KernelOrgDirectory.load also uses raw parquet_schema inspection and fails closed.
      const boundCat = defineCatalog({
        ...BASE_CATALOG,
        org_directory: { table_ref: orgPath },
        sources: {
          staff: { ...BASE_CATALOG.sources.staff, table_ref: join(fx.versionDir, "staff.parquet") },
          secret_plan: {
            ...BASE_CATALOG.sources.secret_plan,
            table_ref: join(fx.versionDir, "secret_plan.parquet"),
          },
        },
      });
      await assert.rejects(
        KernelOrgDirectory.load(duck, boundCat, parsePolicy(BASE_POLICY)),
        /大小写不敏感的重名列/,
        `${label}: direct load`,
      );
    } finally {
      duck.closeSync();
      await rm(fx.dir, { recursive: true, force: true });
    }
  }

  // stampPhysicalTypes keeps org_directory & hierarchies without inheriting a stale verified_vintage.
  const fx = await setupPublication(VALID_ORG_UNITS);
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const cat = {
      ...defineCatalog({
        ...BASE_CATALOG,
        org_directory: { table_ref: join(fx.versionDir, "org_units.parquet") },
        sources: {
          staff: { ...BASE_CATALOG.sources.staff, table_ref: join(fx.versionDir, "staff.parquet") },
          secret_plan: {
            ...BASE_CATALOG.sources.secret_plan,
            table_ref: join(fx.versionDir, "secret_plan.parquet"),
          },
        },
      }),
      verified_vintage: "stale_v0",
    };
    const stamped = await stampPhysicalTypes(duck, cat);
    assert.equal(stamped.verified_vintage, undefined);
    assert.deepEqual(stamped.org_directory, cat.org_directory);
    assert.deepEqual(stamped.hierarchies, cat.hierarchies);
  } finally {
    duck.closeSync();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("P1-1: historical publication without org_units.parquet or catalog snapshot replays after package upgrades to org_directory, while current/v2 missing file fails closed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-legacy-org-"));
  const pkgDir = join(dir, "pkg");
  const dataDir = join(dir, "data");
  const v1Dir = join(dataDir, "versions", "v1");
  const v2Dir = join(dataDir, "versions", "v2");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(v1Dir, { recursive: true });
  await mkdir(v2Dir, { recursive: true });

  // Phase 1: publish v1 without org_directory in catalog and without org_units.parquet.
  const { org_directory: _, ...legacyCatalog } = BASE_CATALOG;
  await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(legacyCatalog));
  await writeFile(join(pkgDir, "policy.json"), JSON.stringify(BASE_POLICY));
  await writeFile(join(pkgDir, "units", "headcount.json"), JSON.stringify(HEADCOUNT_UNIT));

  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      const writeStaff = async (dest: string) =>
        conn.run(
          `COPY (
            SELECT * FROM (VALUES
              (DATE '2026-11-01', 'E1', 'Org A', 'D11', '/org_a/set_1/D11/', '基础架构部', '工程', '高级工程师'),
              (DATE '2026-11-01', 'E2', 'Org A', 'D12', '/org_a/set_1/D11/D12/', '存储子组', '工程', '存储工程师')
            ) AS t(snapshot_month, employee_id, org_name, department_id, dept_path, department_name, job_family, job_title)
          ) TO '${dest.replaceAll("'", "''")}' (FORMAT parquet)`,
        );
      await writeStaff(join(v1Dir, "staff.parquet"));
      await writeSecretPlanParquet(conn, join(v1Dir, "secret_plan.parquet"));
      await writeStaff(join(v2Dir, "staff.parquet"));
      await writeSecretPlanParquet(conn, join(v2Dir, "secret_plan.parquet"));
      await writeOrgUnitsParquet(conn, join(v2Dir, "org_units.parquet"), VALID_ORG_UNITS);
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }

  const sha = async (p: string) =>
    createHash("sha256")
      .update(await readFile(p))
      .digest("hex");

  await writeFile(
    join(v1Dir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-11-01T00:00:00Z",
      watermarks: { staff: "2026-11", secret_plan: "2026-11" },
      files: {
        "staff.parquet": { sha256: await sha(join(v1Dir, "staff.parquet")) },
        "secret_plan.parquet": { sha256: await sha(join(v1Dir, "secret_plan.parquet")) },
      },
    }),
  );
  await writeFile(
    join(v2Dir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v2",
      published_at: "2026-12-01T00:00:00Z",
      watermarks: { staff: "2026-11", secret_plan: "2026-11" },
      files: {
        "staff.parquet": { sha256: await sha(join(v2Dir, "staff.parquet")) },
        "secret_plan.parquet": { sha256: await sha(join(v2Dir, "secret_plan.parquet")) },
        "org_units.parquet": { sha256: await sha(join(v2Dir, "org_units.parquet")) },
      },
    }),
  );
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: pkgDir, dataDir });
    const runV1 = await service.queries.runAlgebraicQuery(ADMIN, {
      metrics: ["headcount"],
      clock: "2026-11",
    });
    assert.equal(runV1.ok, true);
    if (!runV1.ok) return;
    const pinnedV1 = await service.views.saveArtifact(ADMIN, {
      run_id: runV1.payload.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
      visibility: "shared",
    });

    // Phase 2: upgrade live semantic package to declare org_directory and switch current -> v2.
    await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(BASE_CATALOG));
    await unlink(join(dataDir, "current"));
    await symlink(join("versions", "v2"), join(dataDir, "current"));

    // Current is now v2 (authoritative directory active).
    const v2DirView = await service.publications.getOrgDirectory(ADMIN);
    assert.ok(v2DirView.organizations.includes("财务专项"));

    // Pinned v1 artifact still replays smoothly (falls back to observation org directory for v1).
    const replayed = await service.queries.runArtifactCard(ADMIN, { artifact_id: pinnedV1.id });
    assert.equal(replayed.ok, true);
    if (replayed.ok) {
      assert.equal(replayed.payload.publication_version, "v1");
    }

    // While current (v2) is completely healthy, test historical vintage `v1_snap` (which embeds its
    // own catalog snapshot declaring org_directory) missing org_units.parquet: MUST fail closed
    // specifically on `v1_snap` rather than failing earlier on `current`.
    const v1SnapDir = join(dataDir, "versions", "v1_snap");
    await mkdir(join(v1SnapDir, "package"), { recursive: true });
    await writeFile(join(v1SnapDir, "package", "catalog.json"), JSON.stringify(BASE_CATALOG));
    await writeFile(join(v1SnapDir, "package", "policy.json"), JSON.stringify(BASE_POLICY));
    await writeFile(join(v1SnapDir, "staff.parquet"), await readFile(join(v1Dir, "staff.parquet")));
    await writeFile(
      join(v1SnapDir, "secret_plan.parquet"),
      await readFile(join(v1Dir, "secret_plan.parquet")),
    );
    await writeFile(
      join(v1SnapDir, "manifest.json"),
      JSON.stringify({
        schema_version: 3,
        vintage: "v1_snap",
        published_at: "2026-11-01T00:00:00Z",
        watermarks: { staff: "2026-11", secret_plan: "2026-11" },
        files: {
          "staff.parquet": { sha256: await sha(join(v1SnapDir, "staff.parquet")) },
          "secret_plan.parquet": { sha256: await sha(join(v1SnapDir, "secret_plan.parquet")) },
        },
      }),
    );
    await assert.rejects(
      service.publications.snapshotForVintage("v1_snap"),
      /v1_snap[/\\]org_units\.parquet/,
    );

    const checkDuck = await DuckDBInstance.create(":memory:");
    try {
      // Historical legacy fallback MUST fail closed on ENOTDIR (parent path is a regular file)
      // and on symlink parent directories escaping publicationDir.
      const enotdirCatalog = {
        ...BASE_CATALOG,
        org_directory: { table_ref: "staff.parquet/missing_org.parquet" },
      };
      await assert.rejects(
        verifyPublication(checkDuck, enotdirCatalog, "catalog.json", v1Dir, [], {
          strict: true,
          allowLegacyMissingOrgDirectory: true,
        }),
        (err: unknown) =>
          (err as NodeJS.ErrnoException)?.code === "ENOTDIR" ||
          /ENOTDIR|not a directory/i.test(String(err)),
      );

      // Escape symlink parent in legacy mode MUST also fail closed.
      const escapeDir = await mkdtemp(join(tmpdir(), "pa-escape-parent-"));
      try {
        await symlink(escapeDir, join(v1Dir, "escape_parent"));
        const escapeCatalog = {
          ...BASE_CATALOG,
          org_directory: { table_ref: "escape_parent/missing_org.parquet" },
        };
        await assert.rejects(
          verifyPublication(checkDuck, escapeCatalog, "catalog.json", v1Dir, [], {
            strict: true,
            allowLegacyMissingOrgDirectory: true,
          }),
          /Path outside root|ENOENT/,
        );
      } finally {
        await unlink(join(v1Dir, "escape_parent")).catch(() => {});
        await rm(escapeDir, { recursive: true, force: true });
      }

      // Now break current (v2) by removing its org_units.parquet: current MUST fail closed!
      await unlink(join(v2Dir, "org_units.parquet"));
      await assert.rejects(
        loadKernelPackage(checkDuck, pkgDir, dataDir),
        /v2[/\\]org_units\.parquet/,
      );
    } finally {
      checkDuck.closeSync();
    }
  } finally {
    service?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("P1-2 & P1-8: validateOrgSelection rejects represents_org in department_ids, user_service validates against full admin directory & packIds, and CLI rejects invalid publications", async () => {
  const fx = await setupPublication(VALID_ORG_UNITS);
  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: fx.pkgDir, dataDir: fx.dataDir });

    // 1. Direct validateOrgSelection & query write reject represents_org node in department_ids.
    const adminDir = await service.publications.getOrgDirectory(ADMIN);
    assert.throws(
      () => validateOrgSelection({ kind: "scoped", department_ids: ["org_a"] }, adminDir),
      (err) =>
        err instanceof ValidationError &&
        /顶层组织节点，请通过 organizations 指定「Org A」/.test(err.message),
    );
    const badQuery = await service.queries.runAlgebraicQuery(ADMIN, {
      metrics: ["headcount"],
      clock: "2026-11",
      org_scope: [{ kind: "scoped", department_ids: ["org_a"] }],
    });
    assert.equal(badQuery.ok, false);
    if (!badQuery.ok) {
      assert.match(badQuery.diagnostics[0]!.message, /请通过 organizations 指定「Org A」/);
    }

    // Historical saved view with department_ids: ["org_a"] still replays without silent rewriting.
    const okRun = await service.queries.runAlgebraicQuery(ADMIN, {
      metrics: ["headcount"],
      clock: "2026-11",
    });
    assert.equal(okRun.ok, true);
    if (!okRun.ok) return;
    const saved = await service.views.saveArtifact(ADMIN, {
      run_id: okRun.payload.run_id,
      visibility: "shared",
    });
    const legacyRepSpec = {
      ...saved.view_spec,
      org_scope: [{ kind: "scoped", department_ids: ["org_a"] }],
    };
    db.prepare("UPDATE kernel_artifact SET view_spec_json = ? WHERE id = ?").run(
      JSON.stringify(legacyRepSpec),
      saved.id,
    );
    const replayed = await service.queries.runArtifactCard(ADMIN, { artifact_id: saved.id });
    assert.equal(replayed.ok, true);
    if (replayed.ok) {
      assert.deepEqual(replayed.payload.view_spec.org_scope, legacyRepSpec.org_scope);
    }

    // 2. user_service checks orgScope against full admin org directory (even for a zero-pack admin),
    //    rejects represents_org in department_ids and unknown packIds, while runtime directory view
    //    still hides required_source nodes until that source is granted.
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: fx.dir,
    });
    const accounts = await openAuth(config);
    try {
      const { users } = createPlatformServices(db, service.catalog.governance(), accounts);
      const password = randomBytes(18).toString("base64url");

      await assert.rejects(
        users.create(localAdmin, {
          name: "BadRepDept",
          email: "badrep@org.test",
          password,
          role: "user",
          orgScope: { kind: "scoped", department_ids: ["org_a"] },
          packIds: [],
        }),
        (err) =>
          err instanceof PlatformError &&
          err.status === 400 &&
          /请通过 organizations 指定「Org A」/.test(err.message),
      );
      await assert.rejects(
        users.create(localAdmin, {
          name: "UnknownPack",
          email: "unknown-pack@org.test",
          password,
          role: "user",
          orgScope: { kind: "scoped", organizations: ["Org A"] },
          packIds: ["no_such_pack"],
        }),
        (err) =>
          err instanceof PlatformError && err.status === 400 && /未知数据权限包/.test(err.message),
      );

      // A zero-pack admin can still assign any valid orgScope (including 涉密专项) to another user.
      const zeroPackAdmin = principal("zero_admin", {
        role: "admin",
        orgScope: { kind: "all" },
        packIds: [],
      });
      const secretMember = await users.create(zeroPackAdmin, {
        name: "WithSecret",
        email: "withsecret@org.test",
        password,
        role: "user",
        orgScope: { kind: "scoped", organizations: ["涉密专项"] },
        packIds: ["pack_secret"],
      });
      assert.deepEqual(secretMember.orgScope, { kind: "scoped", organizations: ["涉密专项"] });
      assert.deepEqual(secretMember.packIds, ["pack_secret"]);

      // Dropping pack_secret removes 涉密专项 from the user's live visible org directory immediately.
      await users.updateAuthorization(zeroPackAdmin, secretMember.id, {
        role: "user",
        orgScope: { kind: "scoped", organizations: ["涉密专项"] },
        packIds: ["pack_staff"],
        revision: secretMember.revision,
      });
      const revokedPrincipal = principal(secretMember.id, {
        role: "user",
        orgScope: { kind: "scoped", organizations: ["涉密专项"] },
        packIds: ["pack_staff"],
      });
      assert.deepEqual(await service.publications.getOrgDirectory(revokedPrincipal), {
        organizations: [],
        departments: [],
      });

      const previousScope = {
        kind: "scoped",
        organizations: ["旧组织"],
        department_ids: ["org_a", "D_LEGACY"],
      };
      db.prepare("UPDATE user_authorization SET org_scope_json = ? WHERE user_id = ?").run(
        JSON.stringify(previousScope),
        secretMember.id,
      );
      const edit = (revision: number, orgScope: unknown) =>
        users.updateAuthorization(zeroPackAdmin, secretMember.id, {
          role: "user",
          orgScope,
          packIds: [],
          revision,
        });
      const kept = await edit(secretMember.revision + 1, previousScope);
      assert.deepEqual(kept.orgScope, previousScope);
      const narrowed = await edit(kept.revision, {
        kind: "scoped",
        department_ids: ["org_a", "D11"],
      });
      assert.deepEqual(narrowed.orgScope, { kind: "scoped", department_ids: ["org_a", "D11"] });
      await assert.rejects(edit(kept.revision, previousScope), ConflictError);
      await assert.rejects(edit(narrowed.revision, previousScope), /未知组织「旧组织」/);
      await assert.rejects(
        edit(narrowed.revision, { kind: "scoped", department_ids: ["org_a", "D_LEGACY"] }),
        /未知部门 ID「D_LEGACY」/,
      );
      const cleared = await edit(narrowed.revision, { kind: "scoped" });
      await assert.rejects(
        edit(cleared.revision, { kind: "scoped", department_ids: ["org_a"] }),
        /顶层组织节点/,
      );
    } finally {
      accounts.db.close();
    }
  } finally {
    service?.close();
    db.close();
    await rm(fx.dir, { recursive: true, force: true });
  }

  // 3. CLI account_store runs full publication verification (rejects tampered SHA-256).
  const badFx = await setupPublication(VALID_ORG_UNITS, { tamperOrgSha: true });
  const prevEnv = {
    PA_AUTH_SECRET: process.env.PA_AUTH_SECRET,
    PA_SEMANTIC_PACKAGE_DIR: process.env.PA_SEMANTIC_PACKAGE_DIR,
    PA_SEMANTIC_DATA_DIR: process.env.PA_SEMANTIC_DATA_DIR,
    PA_SERVER_DATA_DIR: process.env.PA_SERVER_DATA_DIR,
  };
  try {
    process.env.PA_AUTH_SECRET = randomBytes(32).toString("hex");
    process.env.PA_SEMANTIC_PACKAGE_DIR = badFx.pkgDir;
    process.env.PA_SEMANTIC_DATA_DIR = badFx.dataDir;
    process.env.PA_SERVER_DATA_DIR = badFx.dir;
    await assert.rejects(
      withAccounts(({ governance }) => governance.adminOrgDirectory()),
      /SHA-256/,
    );
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(badFx.dir, { recursive: true, force: true });
  }
});

test("P1-6: standalone policy tightening strict_slice_keys trims both org_hierarchy and hierarchies in visibleSources and analysisControls", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-strict-hierarchy-"));
  const pkgDir = join(dir, "pkg");
  const dataDir = join(dir, "data");
  const versionDir = join(dataDir, "versions", "v1");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(versionDir, { recursive: true });
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  const surveyCatalog = {
    hierarchies: {
      org: {
        title: "组织架构",
        levels: ["org_name", "department_name"],
        level_tiers: { org_name: "organization", department_name: "department" },
      },
    },
    sources: {
      survey: {
        id: "survey",
        title: "匿名调研",
        role: "anonymous_survey",
        table_ref: "survey.parquet",
        privacy_tier: "strict_anonymous",
        time_column: "wave_month",
        time_grain: "wave",
        k_anonymity: 5,
        safe_slice_dimensions: ["org_name", "department_name"],
        org_scope: {
          org_column: "org_name",
          dept_id_column: "department_id",
          dept_path_column: "dept_path",
          dept_label_column: "department_name",
          hierarchy: ["org_name", "department_name"],
          context_label: "调研组织",
        },
        columns: {
          wave_month: { scalar: "date", title: "波次" },
          response_id: {
            scalar: "string",
            title: "答卷ID",
            identity: { entity: "survey_resp", class: "anonymous_key" },
          },
          org_name: { scalar: "string", title: "事业部" },
          department_id: { scalar: "string", title: "部门ID", hidden: true, groupable: false },
          dept_path: { scalar: "string", title: "部门路径", hidden: true, groupable: false },
          department_name: { scalar: "string", title: "部门" },
          score: { scalar: "number", title: "评分", quantity: "ordinal" },
        },
      },
    },
  };
  // Standalone policy removes department_name from strict_slice_keys.
  const tightenedPolicy = {
    sources: {
      survey: {
        role: "anonymous_survey",
        time_column: "wave_month",
        anonymous_key: "response_id",
        org_column: "org_name",
        dept_path_column: "dept_path",
        privacy_tier: "strict_anonymous",
        k_anonymity: 5,
        public_group_keys: ["department_id", "dept_path", "org_name", "wave_month"],
        strict_slice_keys: ["org_name"],
        strict_answer_keys: ["score"],
        columns: {
          wave_month: { pii: false },
          response_id: { pii: false },
          org_name: { pii: false },
          department_id: { pii: false },
          dept_path: { pii: false },
          department_name: { pii: false },
          score: { pii: false },
        },
      },
    },
  };
  const surveyUnit = {
    id: "survey_responses",
    title: "有效答卷数",
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [
      {
        id: "agg",
        op: "survey_summarize",
        source: "survey",
        time: "at(clock)",
        by: ["group_by"],
        measures: {
          responses: { op: "count_distinct", column: "response_id", title: "有效答卷数" },
        },
      },
    ],
  };

  await writeFile(join(pkgDir, "catalog.json"), JSON.stringify(surveyCatalog));
  await writeFile(join(pkgDir, "policy.json"), JSON.stringify(tightenedPolicy));
  await writeFile(join(pkgDir, "units", "survey_responses.json"), JSON.stringify(surveyUnit));

  const surveyPath = join(versionDir, "survey.parquet");
  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (
          SELECT DATE '2026-11-01' AS wave_month,
                 'R' || CAST(i AS VARCHAR) AS response_id,
                 'Org A' AS org_name,
                 'D11' AS department_id,
                 '/org_a/D11/' AS dept_path,
                 '研发部' AS department_name,
                 5 AS score
          FROM range(10) AS t(i)
        ) TO '${surveyPath.replaceAll("'", "''")}' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }
  const surveySha = createHash("sha256")
    .update(await readFile(surveyPath))
    .digest("hex");
  await writeFile(
    join(versionDir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-11-01T00:00:00Z",
      watermarks: { survey: "2026-11" },
      files: { "survey.parquet": { sha256: surveySha } },
    }),
  );

  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: pkgDir, dataDir });
    const surveyReader: Principal = { ...ADMIN, packIds: ["pack_survey"] };

    const { sources } = await service.catalog.listSources(surveyReader);
    const surveySource = sources.find((s) => s.id === "survey");
    assert.ok(surveySource);
    assert.deepEqual(surveySource.safe_slice_dimensions, ["org_name"]);
    assert.deepEqual(surveySource.org_hierarchy, ["org_name"]);
    assert.equal(surveySource.hierarchies, undefined);

    const run = await service.queries.runAlgebraicQuery(surveyReader, {
      metrics: ["survey_responses"],
      clock: "2026-11",
    });
    assert.equal(run.ok, true);
    if (run.ok) {
      assert.deepEqual(run.payload.controls?.org_hierarchy, ["org_name"]);
      assert.equal(run.payload.controls?.hierarchies, undefined);
    }
  } finally {
    service?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("P1-2 board viewport saveArtifact: rejects newly added represents_org or archived department_ids while preserving inherited legacy clauses", async () => {
  const fx = await setupPublication(VALID_ORG_UNITS);
  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  try {
    await migrateDatabase(db);
    seedOrgPacks(db);
    service = await KernelService.open({ db, packageDir: fx.pkgDir, dataDir: fx.dataDir });
    const boards = new KernelBoardService({ db, kernel: service });

    const baseRun = await service.queries.runAlgebraicQuery(ADMIN, {
      metrics: ["headcount"],
      clock: "2026-11",
    });
    assert.equal(baseRun.ok, true);
    if (!baseRun.ok) return;
    const saved = await service.views.saveArtifact(ADMIN, {
      run_id: baseRun.payload.run_id,
      visibility: "shared",
      title: "基准人数视图",
    });
    const board = await boards.create(ADMIN, {
      title: "视口校验看板",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
    });
    const tileId = board.tiles[0]!.id;

    // 1. Viewport adding top-level representative node `org_a` in department_ids:
    //    runTile replays per existing contract, but saveArtifact / write_plan / pinRun MUST reject!
    const repTileRun = await boards.runTile(ADMIN, {
      board_id: board.id,
      tile_id: tileId,
      org_scope: [{ kind: "scoped", department_ids: ["org_a"] }],
    });
    await assert.rejects(
      service.views.saveArtifact(ADMIN, {
        run_id: repTileRun.payload.run_id,
        visibility: "private",
      }),
      /请通过 organizations 指定「Org A」/,
    );
    await assert.rejects(
      service.views
        .saving(ADMIN, {
          run_id: repTileRun.payload.run_id,
          visibility: "private",
        })
        .plan({}),
      /请通过 organizations 指定「Org A」/,
    );
    await assert.rejects(
      boards.pinRun(ADMIN, {
        artifact: { run_id: repTileRun.payload.run_id, visibility: "private" },
        size: { w: 6, h: 4 },
        board: { kind: "new", title: "不应创建", visibility: "private" },
      }),
      /请通过 organizations 指定「Org A」/,
    );

    // 2. Viewport adding archived department `D_LEGACY` in department_ids:
    //    runTile replays, but saveArtifact / write_plan MUST reject!
    const archivedTileRun = await boards.runTile(ADMIN, {
      board_id: board.id,
      tile_id: tileId,
      org_scope: [{ kind: "scoped", department_ids: ["D_LEGACY"] }],
    });
    await assert.rejects(
      service.views.saveArtifact(ADMIN, {
        run_id: archivedTileRun.payload.run_id,
        visibility: "private",
      }),
      /未知部门 ID「D_LEGACY」/,
    );
    await assert.rejects(
      service.views
        .saving(ADMIN, {
          run_id: archivedTileRun.payload.run_id,
          visibility: "private",
        })
        .plan({}),
      /未知部门 ID「D_LEGACY」/,
    );

    // 3. Valid viewport clause (`D11`) saves cleanly.
    const validTileRun = await boards.runTile(ADMIN, {
      board_id: board.id,
      tile_id: tileId,
      org_scope: [{ kind: "scoped", department_ids: ["D11"] }],
    });
    const savedValid = await service.views.saveArtifact(ADMIN, {
      run_id: validTileRun.payload.run_id,
      visibility: "private",
    });
    assert.deepEqual(savedValid.view_spec.org_scope, [{ kind: "scoped", department_ids: ["D11"] }]);

    // 4. Legacy saved view already carrying department_ids: ["org_a"] can still be replayed and
    //    re-saved when no invalid new clause is added.
    const legacySpec = {
      ...saved.view_spec,
      org_scope: [{ kind: "scoped", department_ids: ["org_a"] }],
    };
    db.prepare("UPDATE kernel_artifact SET view_spec_json = ? WHERE id = ?").run(
      JSON.stringify(legacySpec),
      saved.id,
    );
    const legacyReplay = await boards.runTile(ADMIN, {
      board_id: board.id,
      tile_id: tileId,
    });
    const resavedLegacy = await service.views.saveArtifact(ADMIN, {
      run_id: legacyReplay.payload.run_id,
      visibility: "private",
    });
    assert.deepEqual(resavedLegacy.view_spec.org_scope, legacySpec.org_scope);
  } finally {
    service?.close();
    db.close();
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test("P1-8 atomic governance snapshot: publication switch changing sources and org directory never mixes v1 and v2", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-gov-atomic-"));
  const pkgDir = join(dir, "pkg");
  const dataDir = join(dir, "data");
  const v1Dir = join(dataDir, "versions", "v1");
  const v2Dir = join(dataDir, "versions", "v2");
  await mkdir(join(pkgDir, "units"), { recursive: true });
  await mkdir(join(v1Dir, "package", "units"), { recursive: true });
  await mkdir(join(v2Dir, "package", "units"), { recursive: true });

  const v2Catalog = {
    ...BASE_CATALOG,
    sources: {
      staff: BASE_CATALOG.sources.staff,
      secret_plan_v2: {
        ...BASE_CATALOG.sources.secret_plan,
        id: "secret_plan_v2",
        table_ref: "secret_plan_v2.parquet",
      },
    },
  };
  const v2Policy = {
    sources: {
      staff: BASE_POLICY.sources.staff,
      secret_plan_v2: BASE_POLICY.sources.secret_plan,
    },
  };

  for (const target of [pkgDir, join(v1Dir, "package")]) {
    await writeFile(join(target, "catalog.json"), JSON.stringify(BASE_CATALOG));
    await writeFile(join(target, "policy.json"), JSON.stringify(BASE_POLICY));
    await writeFile(join(target, "units", "headcount.json"), JSON.stringify(HEADCOUNT_UNIT));
  }
  await writeFile(join(v2Dir, "package", "catalog.json"), JSON.stringify(v2Catalog));
  await writeFile(join(v2Dir, "package", "policy.json"), JSON.stringify(v2Policy));
  await writeFile(
    join(v2Dir, "package", "units", "headcount.json"),
    JSON.stringify(HEADCOUNT_UNIT),
  );

  const v2Units: OrgUnitRow[] = [
    ...VALID_ORG_UNITS.map((u) => ({
      ...u,
      required_source: u.required_source === "secret_plan" ? "secret_plan_v2" : u.required_source,
      applicable_sources:
        u.applicable_sources?.replaceAll('"secret_plan"', '"secret_plan_v2"') ?? null,
    })),
    unit({
      unit_id: "public_v2",
      name: "新增公开组织V2",
      represents_org: "新增公开组织V2",
      tier_key: "organization",
      tier_label: "专项组织",
      sort_order: 44,
    }),
    unit({
      unit_id: "secret_special_v2",
      name: "涉密专项V2",
      represents_org: "涉密专项V2",
      tier_key: "organization",
      tier_label: "专项组织",
      required_source: "secret_plan_v2",
      sort_order: 45,
    }),
  ];

  const duck = await DuckDBInstance.create(":memory:");
  try {
    const conn = await duck.connect();
    try {
      await writeStaffParquet(conn, join(v1Dir, "staff.parquet"));
      await writeSecretPlanParquet(conn, join(v1Dir, "secret_plan.parquet"));
      await writeOrgUnitsParquet(conn, join(v1Dir, "org_units.parquet"), VALID_ORG_UNITS);
      await writeStaffParquet(conn, join(v2Dir, "staff.parquet"));
      await writeSecretPlanParquet(conn, join(v2Dir, "secret_plan_v2.parquet"));
      await writeOrgUnitsParquet(conn, join(v2Dir, "org_units.parquet"), v2Units);
    } finally {
      conn.closeSync();
    }
  } finally {
    duck.closeSync();
  }

  const sha = async (p: string) =>
    createHash("sha256")
      .update(await readFile(p))
      .digest("hex");

  await writeFile(
    join(v1Dir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v1",
      published_at: "2026-11-01T00:00:00Z",
      watermarks: { staff: "2026-11", secret_plan: "2026-11" },
      files: {
        "staff.parquet": { sha256: await sha(join(v1Dir, "staff.parquet")) },
        "secret_plan.parquet": { sha256: await sha(join(v1Dir, "secret_plan.parquet")) },
        "org_units.parquet": { sha256: await sha(join(v1Dir, "org_units.parquet")) },
      },
    }),
  );
  await writeFile(
    join(v2Dir, "manifest.json"),
    JSON.stringify({
      schema_version: 3,
      vintage: "v2",
      published_at: "2026-12-01T00:00:00Z",
      watermarks: { staff: "2026-11", secret_plan_v2: "2026-11" },
      files: {
        "staff.parquet": { sha256: await sha(join(v2Dir, "staff.parquet")) },
        "secret_plan_v2.parquet": { sha256: await sha(join(v2Dir, "secret_plan_v2.parquet")) },
        "org_units.parquet": { sha256: await sha(join(v2Dir, "org_units.parquet")) },
      },
    }),
  );
  await symlink(join("versions", "v1"), join(dataDir, "current"));

  const db = await openSqlite(":memory:");
  let service: KernelService | undefined;
  let accounts: Awaited<ReturnType<typeof openAuth>> | undefined;
  try {
    await migrateDatabase(db);
    service = await KernelService.open({ db, packageDir: pkgDir, dataDir });
    const config = readConfig({
      PA_AUTH_SECRET: randomBytes(32).toString("hex"),
      PA_SERVER_DATA_DIR: dir,
    });
    accounts = await openAuth(config);
    const { users, accessPacks } = createPlatformServices(
      db,
      service.catalog.governance(),
      accounts,
    );
    const password = randomBytes(18).toString("base64url");

    // 1. On v1, an access pack for secret_plan can be created and assigned.
    const v1Pack = await accessPacks.create(localAdmin, {
      name: "v1_secret",
      sources: { secret_plan: { columns: ["plan_month", "org_name", "dept_path", "budget"] } },
    });
    const v1Analyst = await users.create(localAdmin, {
      name: "V1Analyst",
      email: "v1-analyst@org.test",
      password,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["涉密专项"] },
      packIds: [v1Pack.id],
    });
    assert.deepEqual(v1Analyst.packIds, [v1Pack.id]);

    // 2. Atomically switch current -> v2 WITHOUT warming service.publications.snapshot().
    //    `secret_plan` is retired in v2 while `secret_plan_v2` and `新增公开组织V2` only exist in v2.
    await unlink(join(dataDir, "current"));
    await symlink(join("versions", "v2"), join(dataDir, "current"));

    const snapshot = await service.catalog.governance().governanceSnapshot();
    assert.deepEqual(snapshot.catalogSources.map((s) => s.id).sort(), ["secret_plan_v2", "staff"]);
    assert.ok(snapshot.adminOrgDirectory().organizations.includes("新增公开组织V2"));
    assert.ok(snapshot.adminOrgDirectory().organizations.includes("涉密专项V2"));

    // After switching to v2, creating a pack for retired `secret_plan` fails while `secret_plan_v2` succeeds.
    await assert.rejects(
      accessPacks.create(localAdmin, {
        name: "retired_pack",
        sources: { secret_plan: { columns: ["budget"] } },
      }),
      /未知数据源「secret_plan」/,
    );
    const v2Pack = await accessPacks.create(localAdmin, {
      name: "v2_secret",
      sources: { secret_plan_v2: { columns: ["plan_month", "org_name", "dept_path", "budget"] } },
    });
    const v2Analyst = await users.create(localAdmin, {
      name: "V2Analyst",
      email: "v2-analyst@org.test",
      password,
      role: "user",
      orgScope: { kind: "scoped", organizations: ["涉密专项V2"] },
      packIds: [v2Pack.id],
    });
    assert.deepEqual(v2Analyst.orgScope, { kind: "scoped", organizations: ["涉密专项V2"] });
    assert.deepEqual(v2Analyst.packIds, [v2Pack.id]);
  } finally {
    accounts?.db.close();
    service?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
