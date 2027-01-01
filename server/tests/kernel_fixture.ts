import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtempDisposable,
  readdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { cardCalls, type CrystalBoxPayload, type Definition } from "@pa/kernel";
import type { Principal } from "../src/platform/principal.ts";
import { KernelService } from "../src/kernel/service.ts";
import type { KernelServiceOptions } from "../src/kernel/inputs.ts";
import { upsertAccessPack } from "../src/storage/access_packs.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { configureSqlite, openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";

type Person = {
  id: string;
  org: "Org A" | "Org B";
  dept: string;
  path: string;
  level: string;
  perf: string;
  type: "regular" | "intern";
  months: string[];
};

const ALL = ["2026-09-01", "2026-10-01", "2026-11-01"];
// Department D21 holds a single employee so its cells fall below k-anonymity 3.
const PEOPLE: Person[] = [
  {
    id: "E01",
    org: "Org A",
    dept: "D10",
    path: "/1/D10/",
    level: "P5",
    perf: "A",
    type: "regular",
    months: ALL,
  },
  {
    id: "E02",
    org: "Org A",
    dept: "D10",
    path: "/1/D10/",
    level: "P5",
    perf: "B",
    type: "regular",
    months: ALL,
  },
  {
    id: "E03",
    org: "Org A",
    dept: "D10",
    path: "/1/D10/",
    level: "P6",
    perf: "B",
    type: "regular",
    months: ALL,
  },
  {
    id: "E04",
    org: "Org A",
    dept: "D10",
    path: "/1/D10/",
    level: "P6",
    perf: "C",
    type: "regular",
    months: ["2026-09-01"],
  },
  {
    id: "E05",
    org: "Org A",
    dept: "D10",
    path: "/1/D10/",
    level: "P4",
    perf: "B",
    type: "intern",
    months: ALL,
  },
  {
    id: "E06",
    org: "Org A",
    dept: "D11",
    path: "/1/D10/D11/",
    level: "P5",
    perf: "A",
    type: "regular",
    months: ALL,
  },
  {
    id: "E07",
    org: "Org A",
    dept: "D11",
    path: "/1/D10/D11/",
    level: "P5",
    perf: "B",
    type: "regular",
    months: ALL,
  },
  {
    id: "E08",
    org: "Org A",
    dept: "D11",
    path: "/1/D10/D11/",
    level: "P6",
    perf: "B",
    type: "regular",
    months: ALL,
  },
  {
    id: "E09",
    org: "Org B",
    dept: "D20",
    path: "/1/D20/",
    level: "P5",
    perf: "B",
    type: "regular",
    months: ALL,
  },
  {
    id: "E10",
    org: "Org B",
    dept: "D20",
    path: "/1/D20/",
    level: "P6",
    perf: "A",
    type: "regular",
    months: ALL,
  },
  {
    id: "E11",
    org: "Org B",
    dept: "D20",
    path: "/1/D20/",
    level: "P5",
    perf: "C",
    type: "regular",
    months: ALL,
  },
  {
    id: "E12",
    org: "Org B",
    dept: "D21",
    path: "/1/D20/D21/",
    level: "P5",
    perf: "B",
    type: "regular",
    months: ALL.slice(1),
  },
];
export const personName = (id: string) => `Person ${id.slice(1)}`;

const sql = (v: string | number | boolean) =>
  typeof v === "string" ? `'${v.replaceAll("'", "''")}'` : String(v);
const values = (rows: (string | number | boolean)[][]) =>
  rows.map((r) => `(${r.map(sql).join(", ")})`).join(", ");

const TABLES: Record<string, { columns: string; rows: (string | number | boolean)[][] }> = {
  staff: {
    columns:
      "snapshot_month, employee_id, employee_name, employee_type, org_name, department_id, dept_path, job_level, perf_rating",
    rows: PEOPLE.flatMap((p) =>
      p.months.map((m) => [
        m,
        p.id,
        personName(p.id),
        p.type,
        p.org,
        p.dept,
        p.path,
        p.level,
        p.perf,
      ]),
    ),
  },
  leavers: {
    columns:
      "leave_date, employee_id, employee_name, org_name, department_id, dept_path, leave_type",
    rows: [
      ["2026-10-15", "E04", personName("E04"), "Org A", "D10", "/1/D10/", "voluntary"],
      ["2026-09-20", "E13", personName("E13"), "Org B", "D20", "/1/D20/", "involuntary"],
    ],
  },
  survival: {
    columns: "status_month, employee_id, is_active",
    rows: PEOPLE.flatMap((p) => ALL.map((m) => [m, p.id, p.months.includes(m)])),
  },
  // `department_id` and `department_name` are stored but undeclared in CATALOG: catalogs may
  // adopt them as finer grain or as the department label.
  hc_plan: {
    columns: "plan_month, org_name, department_id, dept_path, planned_headcount, department_name",
    rows: [
      ["2026-12-01", "Org A", "D10", "/1/D10/", 8, "Platform"],
      ["2026-12-01", "Org B", "D20", "/1/D20/", 5, "Field Sales"],
    ],
  },
  pulse: {
    columns: "wave_date, response_id, org_name, department_id, dept_path, score",
    rows: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => [
      "2026-10-15",
      `R${i}`,
      i <= 5 ? "Org A" : "Org B",
      i <= 5 ? "D10" : "D20",
      i <= 5 ? "/1/D10/" : "/1/D20/",
      6 + (i % 4),
    ]),
  },
};
const DATE_COLUMNS = new Set([
  "snapshot_month",
  "leave_date",
  "status_month",
  "plan_month",
  "wave_date",
]);

const str = (title: string) => ({ scalar: "string", title });
const date = (title: string) => ({ scalar: "date", title });
const employeeKey = {
  scalar: "string",
  title: "员工",
  identity: { entity: "employee", class: "entity_key", person_entity: true },
};
const orgScope = (context_label: string) => ({
  org_column: "org_name",
  dept_id_column: "department_id",
  dept_path_column: "dept_path",
  context_label,
});
const orgColumns = {
  org_name: str("组织"),
  department_id: str("部门"),
  dept_path: str("部门路径"),
};

export const CATALOG = {
  sources: {
    staff: {
      id: "staff",
      title: "员工月末快照",
      role: "entity_state",
      table_ref: "staff.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "snapshot_month",
      time_grain: "month",
      org_scope: orgScope("快照组织"),
      default_predicate: {
        kind: "binary",
        op: "eq",
        left: { kind: "col", name: "employee_type" },
        right: { kind: "lit", value: "regular" },
      },
      k_anonymity: 3,
      columns: {
        snapshot_month: date("快照月份"),
        employee_id: employeeKey,
        employee_name: { ...str("姓名"), pii: true },
        employee_type: str("员工类型"),
        ...orgColumns,
        job_level: str("职级"),
        perf_rating: str("绩效等级"),
      },
    },
    leavers: {
      id: "leavers",
      title: "离职事件",
      role: "entity_event",
      table_ref: "leavers.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "leave_date",
      time_grain: "day",
      org_scope: orgScope("离职时组织"),
      columns: {
        leave_date: date("离职日期"),
        employee_id: employeeKey,
        employee_name: { ...str("姓名"), pii: true },
        ...orgColumns,
        leave_type: str("离职类型"),
      },
    },
    survival: {
      id: "survival",
      title: "全局在职状态",
      role: "entity_survival",
      table_ref: "survival.parquet",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "status_month",
      time_grain: "month",
      columns: {
        status_month: date("状态月份"),
        employee_id: employeeKey,
        is_active: { scalar: "boolean", title: "是否在职" },
      },
    },
    hc_plan: {
      id: "hc_plan",
      title: "编制计划",
      role: "org_aggregate",
      table_ref: "hc_plan.parquet",
      privacy_tier: "governed_business",
      time_column: "plan_month",
      time_grain: "month",
      org_scope: {
        org_column: "org_name",
        dept_path_column: "dept_path",
        context_label: "编制组织",
      },
      columns: {
        plan_month: date("计划月份"),
        org_name: str("组织"),
        dept_path: str("部门路径"),
        planned_headcount: { scalar: "number", title: "计划编制", quantity: "stock" },
      },
    },
    pulse: {
      id: "pulse",
      title: "敬业度脉冲问卷",
      role: "anonymous_survey",
      table_ref: "pulse.parquet",
      privacy_tier: "strict_anonymous",
      time_column: "wave_date",
      time_grain: "wave",
      org_scope: orgScope("答卷组织"),
      safe_slice_dimensions: ["org_name", "department_id"],
      k_anonymity: 3,
      columns: {
        wave_date: date("调研日期"),
        response_id: {
          scalar: "string",
          title: "答卷",
          identity: { entity: "response", class: "anonymous_key" },
        },
        ...orgColumns,
        score: { scalar: "number", title: "评分", quantity: "attribute" },
      },
    },
  },
};

export const HEADCOUNT_UNIT = {
  id: "headcount_by_org",
  title: "在职人数（按组织）",
  description: "月末在职正式员工人数",
  version: "1",
  status: "certified",
  space: "certified",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_org",
      op: "aggregate",
      from: "base",
      by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
  assertions: [
    {
      id: "org_a_october",
      description: "Org A 10 月在职 6 人",
      clock: { kind: "point", at: "2026-10" },
      row_where: { org_name: "Org A" },
      column: "headcount",
      expect: 6,
    },
  ],
};

/** A cross-period stock. The organization is optional, the month is required. */
export const MONTHLY_PLAN = {
  title: "各组织逐月编制",
  params: [],
  steps: [
    { id: "base", op: "scan", source: "hc_plan", time: "during(clock - 2 month, clock)" },
    {
      id: "grouped",
      op: "aggregate",
      from: "base",
      by: ["group_by"],
      measures: { planned: { op: "sum", column: "planned_headcount", title: "计划编制" } },
    },
  ],
};

export function filteredHeadcount(id: string, where: string, title: string, label?: string) {
  return {
    based_on: { unit_id: HEADCOUNT_UNIT.id },
    title,
    steps: [
      HEADCOUNT_UNIT.steps[0],
      { op: "filter", id, from: "base", where, label },
      { ...HEADCOUNT_UNIT.steps[1], from: id },
    ],
  };
}

/** A figure of `HEADCOUNT_UNIT` known from elsewhere, for certifying what counts the same. */
export const ORG_A_OCTOBER = {
  clock: "2026-10",
  row_where: { org_name: "Org A" },
  column: "headcount",
  expect: 6,
  decimals: 0,
};

export async function defineAndQuery(
  service: KernelService,
  principal: Principal,
  definition: unknown,
  clock: string,
  group_by?: string[],
) {
  const metric = await service.metrics.defineMetric(principal, definition);
  if (!metric.ok) return metric;
  return service.queries.runAlgebraicQuery(principal, {
    metrics: [{ unit_id: metric.metric_id, version: metric.version }],
    clock,
    group_by,
  });
}

/** The next version of `HEADCOUNT_UNIT`, which counts two levels only. */
export const HEADCOUNT_V2 = {
  title: "在职人数（按组织）",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    { id: "senior", op: "filter", from: "base", where: "job_level IN ('P5', 'P6')" },
    {
      id: "by_org",
      op: "aggregate",
      from: "senior",
      by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

export function singleCall(card: CrystalBoxPayload) {
  const calls = cardCalls(card);
  assert.equal(calls.length, 1);
  return calls[0]!;
}

/** The `column = value` conditions the rows of `reading` are filtered by. */
export const heldTo = ({ rows }: Definition) =>
  Object.values(rows).flatMap(({ steps }) =>
    steps.flatMap((s) =>
      s.r === "filter" && s.where.t === "op"
        ? [s.where.args.map((a) => (a.t === "column" ? a.column : a.t === "literal" && a.value))]
        : [],
    ),
  );

/** Certifies a definition, through a metric of its author's own, as an official version. */
export async function certifyDefinition(
  service: KernelService,
  principal: Principal,
  definition: unknown,
  official: Record<string, unknown>,
) {
  const metric = await service.metrics.defineMetric(principal, definition);
  assert.ok(metric.ok, JSON.stringify(metric));
  const { metric_id } = metric;
  const certified = await service.metrics.certifyMetric(principal, { ...official, metric_id });
  assert.ok(certified.ok, JSON.stringify(certified));
  return certified;
}

export const certifyHeadcountV2 = (service: KernelService, principal: Principal) =>
  certifyDefinition(service, principal, HEADCOUNT_V2, {
    id: HEADCOUNT_UNIT.id,
    version: "2",
    checks: [ORG_A_OCTOBER],
  });

const MANIFEST = (vintage: string, watermarks: Record<string, string> = {}) => ({
  schema_version: 3,
  vintage,
  published_at: "2026-12-01T00:00:00Z",
  watermarks: {
    staff: "2026-11",
    leavers: "2026-11-30",
    survival: "2026-11",
    hc_plan: "2026-12",
    pulse: "2026-10-15",
    ...watermarks,
  },
});

export const VINTAGE_1 = "20261201T000000Z";
export const VINTAGE_2 = "20261215T000000Z";

export const PACK_IDS = {
  full: "pack_full",
  standard: "pack_standard",
  drilldown: "pack_drilldown",
  perf: "pack_perf",
} as const;

const STAFF_STANDARD_COLUMNS = [
  "snapshot_month",
  "employee_id",
  "employee_type",
  "org_name",
  "department_id",
  "dept_path",
  "job_level",
];
const LEAVERS_COLUMNS = [
  "leave_date",
  "employee_id",
  "org_name",
  "department_id",
  "dept_path",
  "leave_type",
];
const HC_PLAN_COLUMNS = ["plan_month", "org_name", "dept_path", "planned_headcount"];
const PULSE_COLUMNS = [
  "wave_date",
  "response_id",
  "org_name",
  "department_id",
  "dept_path",
  "score",
];

export function seedFixtureAccessPacks(db: SqliteDatabase): void {
  upsertAccessPack(db, PACK_IDS.full, {
    name: PACK_IDS.full,
    description: "测试全量数据与下钻权限",
    sources: {
      staff: {
        columns: [...STAFF_STANDARD_COLUMNS, "perf_rating"],
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
      leavers: {
        columns: LEAVERS_COLUMNS,
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
      hc_plan: { columns: HC_PLAN_COLUMNS },
      pulse: { columns: PULSE_COLUMNS },
    },
  });
  upsertAccessPack(db, PACK_IDS.standard, {
    name: PACK_IDS.standard,
    description: "测试标准分析权限（不含绩效列与实名下钻）",
    sources: {
      staff: { columns: STAFF_STANDARD_COLUMNS },
      leavers: { columns: LEAVERS_COLUMNS },
      hc_plan: { columns: HC_PLAN_COLUMNS },
      pulse: { columns: PULSE_COLUMNS },
    },
  });
  upsertAccessPack(db, PACK_IDS.drilldown, {
    name: PACK_IDS.drilldown,
    description: "测试实名下钻附加包",
    sources: {
      staff: {
        columns: STAFF_STANDARD_COLUMNS,
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
      leavers: {
        columns: LEAVERS_COLUMNS,
        drilldown: true,
        drilldown_pii_columns: ["employee_name"],
      },
    },
  });
  upsertAccessPack(db, PACK_IDS.perf, {
    name: PACK_IDS.perf,
    description: "测试绩效列附加包",
    sources: {
      staff: { columns: ["perf_rating"] },
    },
  });
}

const all = { kind: "all" } as const;
const principal = (
  userId: string,
  rest: Omit<Principal, "userId" | "email" | "name">,
): Principal => ({
  userId,
  email: `${userId}@example.test`,
  name: userId,
  ...rest,
});
export const PRINCIPALS = {
  admin: principal("admin", {
    role: "admin",
    orgScope: all,
    packIds: [PACK_IDS.full],
  }),
  analystA: principal("analyst_a", {
    role: "user",
    orgScope: { kind: "scoped", organizations: ["Org A"] },
    packIds: [PACK_IDS.standard],
  }),
  detailD11: principal("detail_d11", {
    role: "user",
    orgScope: { kind: "scoped", department_ids: ["D11"] },
    packIds: [PACK_IDS.standard, PACK_IDS.drilldown],
  }),
  viewerB: principal("viewer_b", {
    role: "user",
    orgScope: { kind: "scoped", organizations: ["Org B"] },
    packIds: [PACK_IDS.standard],
  }),
};
async function writeParquet(dir: string, marks?: Record<string, string>): Promise<void> {
  const instance = await DuckDBInstance.create(":memory:");
  const conn = await instance.connect();
  try {
    for (const [name, table] of Object.entries(TABLES)) {
      const mark = marks?.[name];
      const rows =
        mark === "2026-12" && ["staff", "survival"].includes(name)
          ? [
              ...table.rows,
              ...table.rows
                .filter((r) => r[0] === "2026-11-01")
                .map((r) => ["2026-12-01", ...r.slice(1)]),
            ]
          : mark && name === "leavers"
            ? table.rows.filter((r) => String(r[0]) <= mark)
            : table.rows;
      const columns = table.columns.split(", ");
      const projection = columns
        .map((c) => (DATE_COLUMNS.has(c) ? `CAST(${c} AS DATE) AS ${c}` : c))
        .join(", ");
      const path = join(dir, `${name}.parquet`).replaceAll("'", "''");
      await conn.run(
        `COPY (SELECT ${projection} FROM (VALUES ${values(rows)}) AS t(${table.columns})) TO '${path}' (FORMAT parquet)`,
      );
    }
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

/**
 * Writes `manifest.json` with the digest of every Parquet file now in the publication; a test that
 * rewrites a published file seals it again under the manifest it has.
 */
export async function seal(publicationDir: string, manifest?: object): Promise<void> {
  const path = join(publicationDir, "manifest.json");
  const base = manifest ?? JSON.parse(await readFile(path, "utf8"));
  const files: Record<string, { sha256: string }> = {};
  for (const name of (await readdir(publicationDir)).filter((f) => f.endsWith(".parquet")))
    files[name] = {
      sha256: createHash("sha256")
        .update(await readFile(join(publicationDir, name)))
        .digest("hex"),
    };
  await writeFile(path, JSON.stringify({ ...base, files }));
}

async function migratedSchema() {
  using db = openSqlite(":memory:");
  await migrateDatabase(db);
  return db.serialize();
}

let schema: ReturnType<typeof migratedSchema> | undefined;

export async function fixtureDatabase() {
  schema ??= migratedSchema();
  // SQLite 序列化只保留库内容，外键检查等连接设置必须重新应用。
  return configureSqlite(Database.deserialize(await schema));
}

async function defaultTables() {
  await using dir = await mkdtempDisposable(join(tmpdir(), "pa-kernel-tables-"));
  await writeParquet(dir.path);
  const files = [];
  for (const name of await readdir(dir.path)) {
    files.push({ name, bytes: await readFile(join(dir.path, name)) });
  }
  return files;
}

let tables: ReturnType<typeof defaultTables> | undefined;

export interface KernelFixture {
  db: SqliteDatabase;
  service: KernelService;
  dir: string;
  webDir: string;
  /**
   * Writes a new immutable publication and atomically re-points `current` to it; `catalog`
   * snapshots a semantic package (that catalog, an optional standalone `policy` and the bundled
   * unit) under `package/`.
   */
  publish: (vintage: string, extra?: PublishExtra) => Promise<void>;
}

export interface PublishExtra {
  watermarks?: Record<string, string>;
  catalog?: unknown;
  /** Standalone `policy.json` beside the snapshotted catalog; requires `catalog`. */
  policy?: unknown;
}

export async function withKernel(
  fn: (fx: KernelFixture) => Promise<void>,
  options: Pick<
    KernelServiceOptions,
    | "authDb"
    | "maxResultRows"
    | "runTtlMs"
    | "queryTimeoutMs"
    | "maxConcurrentQueries"
    | "maxQueuedQueries"
  > = {},
): Promise<void> {
  await using tmp = await mkdtempDisposable(join(tmpdir(), "pa-kernel-runtime-"));
  const dir = tmp.path;
  const packageDir = join(dir, "package");
  const dataDir = join(dir, "data");
  const webDir = join(dir, "web");
  await mkdir(join(packageDir, "units"), { recursive: true });
  await mkdir(join(webDir, "widget"), { recursive: true });
  await writeFile(join(webDir, "widget", "crystal.html"), "<title>crystal</title>");
  await writeFile(join(packageDir, "catalog.json"), JSON.stringify(CATALOG));
  await writeFile(
    join(packageDir, "units", "headcount_by_org.json"),
    JSON.stringify(HEADCOUNT_UNIT),
  );
  const publish = async (vintage: string, extra: PublishExtra = {}) => {
    const versionDir = join(dataDir, "versions", vintage);
    await mkdir(versionDir, { recursive: true });
    if (extra.watermarks) {
      await writeParquet(versionDir, extra.watermarks);
    } else {
      tables ??= defaultTables();
      for (const { name, bytes } of await tables) {
        await writeFile(join(versionDir, name), bytes);
      }
    }
    await seal(versionDir, MANIFEST(vintage, extra.watermarks));
    if (extra.catalog) {
      const snapshot = join(versionDir, "package");
      await mkdir(join(snapshot, "units"), { recursive: true });
      await writeFile(join(snapshot, "catalog.json"), JSON.stringify(extra.catalog));
      if (extra.policy)
        await writeFile(join(snapshot, "policy.json"), JSON.stringify(extra.policy));
      await writeFile(
        join(snapshot, "units", "headcount_by_org.json"),
        JSON.stringify(HEADCOUNT_UNIT),
      );
    }
    const next = join(dataDir, `current.${vintage}`);
    await symlink(join("versions", vintage), next);
    await rename(next, join(dataDir, "current"));
  };
  await publish(VINTAGE_1);
  using db = await fixtureDatabase();
  seedFixtureAccessPacks(db);
  const service = await KernelService.open({ db, packageDir, dataDir, ...options });
  try {
    await fn({ db, service, dir, webDir, publish });
  } finally {
    await service.close();
  }
}

export const migrationVersions = Array.from({ length: 32 }, (_, i) => i + 1);

/** A copy of the shipped migrations up to and including number `last`, as a database of that age ran them. */
export async function migrationsThrough(dir: string, last: number) {
  const path = join(dir, `migrations_${last}`);
  await cp(resolve("server/src/storage/migrations"), path, {
    recursive: true,
    filter: (file) => !file.endsWith(".sql") || Number(basename(file).slice(0, 4)) <= last,
  });
  return path;
}
