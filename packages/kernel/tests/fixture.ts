import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { renameNodeRefs, type AnalysisUnit, type Expr, type GraphNode } from "../src/engine/ir.ts";
import {
  defineCatalog,
  parseManifest,
  type Catalog,
  type PublicationManifest,
} from "../src/engine/catalog.ts";
import { certify, type UnitRegistry } from "../src/engine/lifecycle.ts";
import { KernelError, type KernelRow } from "../src/protocol/types.ts";
import type { TimeExpr } from "../src/engine/temporal.ts";
import type { ViewerContext } from "../src/engine/types.ts";

/** Deterministic PRNG so every run generates identical synthetic data. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const monthStart = (y: number, m: number) => `${y}-${pad(m)}-01`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const monthEnd = (y: number, m: number) => `${y}-${pad(m)}-${pad(lastDay(y, m))}`;
function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
function months(fromY: number, fromM: number, toY: number, toM: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = fromY * 12 + fromM - 1; i <= toY * 12 + toM - 1; i++)
    out.push([Math.floor(i / 12), (i % 12) + 1]);
  return out;
}

const DEPARTMENTS = [
  { id: "D10", org: "Org A", path: "/1/10/" },
  { id: "D11", org: "Org A", path: "/1/10/11/" },
  { id: "D12", org: "Org A", path: "/1/10/12/" },
  { id: "D20", org: "Org B", path: "/1/20/" },
  { id: "D21", org: "Org B", path: "/1/20/21/" },
] as const;
type Dept = (typeof DEPARTMENTS)[number];
const deptById = new Map<string, Dept>(DEPARTMENTS.map((d) => [d.id, d]));
// D12 stays small so its survey cells fall below the k-anonymity threshold.
const DEPT_WEIGHTS = [0.27, 0.23, 0, 0.27, 0.23];

interface Employee {
  id: string;
  name: string;
  type: "regular" | "intern";
  hire: string;
  leave?: string;
  leaveType?: "voluntary" | "involuntary";
  dept: string;
  transfer?: { date: string; to: string };
  promotions: { date: string; from: string; to: string }[];
  fte: number;
  perf: string;
}

function pickDept(r: number): string {
  let acc = 0;
  for (const [i, w] of DEPT_WEIGHTS.entries()) {
    acc += w;
    if (r < acc) return DEPARTMENTS[i]!.id;
  }
  return DEPARTMENTS.at(-1)!.id;
}

function randomDate(rand: () => number, from: string, to: string): string {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return new Date(start + Math.floor(rand() * ((end - start) / 86_400_000 + 1)) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function generateEmployees(): Employee[] {
  const rand = mulberry32(20261215);
  const out: Employee[] = [];
  for (let i = 1; i <= 160; i++) {
    const hire =
      rand() < 0.8
        ? randomDate(rand, "2019-01-01", "2023-12-31")
        : randomDate(rand, "2024-01-01", "2026-09-30");
    const type = rand() < 0.1 ? "intern" : "regular";
    const e: Employee = {
      id: `E${String(i).padStart(4, "0")}`,
      name: `Person ${i}`,
      type,
      hire,
      dept: i <= 4 ? "D12" : pickDept(rand()),
      promotions: [],
      fte: rand() < 0.15 ? 0.5 : 1,
      perf: ["A", "B", "B", "C"][Math.floor(rand() * 4)]!,
    };
    if (i <= 4) e.type = "regular";
    if (rand() < 0.28) {
      const earliest = hire > "2024-02-01" ? addDays(hire, 30) : "2024-02-01";
      if (earliest < "2026-12-15") {
        e.leave = randomDate(rand, earliest, "2026-12-15");
        e.leaveType = rand() < 0.7 ? "voluntary" : "involuntary";
      }
    }
    const lastActive = e.leave ?? "2026-12-31";
    if (i > 4 && rand() < 0.2) {
      const earliest = hire > "2024-01-01" ? addDays(hire, 20) : "2024-01-01";
      if (earliest < addDays(lastActive, -20)) {
        const others = DEPARTMENTS.filter((d) => d.id !== e.dept && d.id !== "D12");
        e.transfer = {
          date: randomDate(rand, earliest, addDays(lastActive, -20)),
          to: others[Math.floor(rand() * others.length)]!.id,
        };
      }
    }
    if (type === "regular") {
      const count = rand() < 0.45 ? (rand() < 0.3 ? 2 : 1) : 0;
      let level = 4 + Math.floor(rand() * 3);
      for (let p = 0; p < count; p++) {
        const earliest = hire > "2024-01-01" ? addDays(hire, 60) : "2024-01-01";
        if (earliest >= addDays(lastActive, -10)) break;
        const date = randomDate(rand, earliest, addDays(lastActive, -10));
        e.promotions.push({ date, from: `P${level}`, to: `P${level + 1}` });
        level++;
      }
      e.promotions.sort((a, b) => a.date.localeCompare(b.date));
      e.promotions.forEach((p, idx) => {
        p.from = `P${Number(e.promotions[0]!.from.slice(1)) + idx}`;
        p.to = `P${Number(p.from.slice(1)) + 1}`;
      });
    }
    out.push(e);
  }
  // Guarantee a few Org A promotions that later transfer to Org B so transfer-safe RLS is exercised.
  const movers = out
    .filter((e) => e.type === "regular" && e.hire < "2024-01-01" && !e.leave && !e.transfer)
    .filter((e) => e.dept === "D10" || e.dept === "D11")
    .slice(0, 3);
  for (const [i, e] of movers.entries()) {
    const level = Number(e.promotions.at(-1)?.to.slice(1) ?? 5);
    e.promotions = [
      ...e.promotions.filter((p) => p.date < "2025-01-01"),
      { date: `2025-0${3 + i}-10`, from: `P${level}`, to: `P${level + 1}` },
    ];
    e.transfer = { date: "2026-02-15", to: i % 2 ? "D21" : "D20" };
  }
  return out;
}

const deptAt = (e: Employee, date: string) =>
  e.transfer && e.transfer.date <= date ? e.transfer.to : e.dept;
const activeAt = (e: Employee, date: string) => e.hire <= date && (!e.leave || e.leave > date);

export interface FixtureData {
  staff_snapshot: Record<string, unknown>[];
  terminations: Record<string, unknown>[];
  promotions: Record<string, unknown>[];
  employment_survival: Record<string, unknown>[];
  headcount_plan: Record<string, unknown>[];
  enps_survey: Record<string, unknown>[];
  offers: Record<string, unknown>[];
}

function generate(): FixtureData {
  const employees = generateEmployees();
  const data: FixtureData = {
    staff_snapshot: [],
    terminations: [],
    promotions: [],
    employment_survival: [],
    headcount_plan: [],
    enps_survey: [],
    offers: [],
  };
  for (const [y, m] of months(2024, 1, 2026, 12)) {
    const end = monthEnd(y, m);
    const active = employees.filter((e) => activeAt(e, end));
    for (const dept of DEPARTMENTS) {
      const members = active.filter((e) => deptAt(e, end) === dept.id);
      const regulars = members.filter((e) => e.type === "regular");
      const head = regulars[0];
      const managers = regulars.slice(1, 3);
      members.forEach((e) => {
        let level = 3;
        let manager: string | null = head?.id ?? null;
        if (e === head) {
          level = 1;
          manager = null;
        } else if (managers.includes(e)) level = 2;
        else if (e.type === "regular" && managers.length) {
          const idx = regulars.indexOf(e);
          manager = managers[idx % managers.length]!.id;
        }
        const level_at =
          e.promotions.filter((p) => p.date <= end).at(-1)?.to ?? e.promotions[0]?.from ?? "P4";
        data.staff_snapshot.push({
          snapshot_month: monthStart(y, m),
          employee_id: e.id,
          employee_name: e.name,
          employee_type: e.type,
          org_name: dept.org,
          department_id: dept.id,
          dept_path: dept.path,
          manager_id: manager,
          management_level: level,
          job_level: level_at,
          perf_rating: e.perf,
          fte: e.fte,
        });
      });
    }
    if (y < 2026 || m <= 11)
      for (const e of employees)
        if (e.hire <= end)
          data.employment_survival.push({
            status_month: monthStart(y, m),
            employee_id: e.id,
            employment_status: activeAt(e, end) ? "active" : "left",
          });
  }
  for (const e of employees) {
    if (e.leave) {
      const d = deptById.get(deptAt(e, e.leave))!;
      data.terminations.push({
        leave_date: e.leave,
        employee_id: e.id,
        leave_type: e.leaveType,
        org_name: d.org,
        department_id: d.id,
        dept_path: d.path,
      });
    }
    for (const p of e.promotions) {
      const d = deptById.get(deptAt(e, p.date))!;
      data.promotions.push({
        promotion_date: p.date,
        employee_id: e.id,
        from_level: p.from,
        to_level: p.to,
        org_name: d.org,
        department_id: d.id,
        dept_path: d.path,
      });
    }
  }
  for (const [y, m] of months(2025, 1, 2026, 12))
    for (const [i, org] of [
      ["Org A", "/1/10/"],
      ["Org B", "/1/20/"],
    ].entries())
      data.headcount_plan.push({
        plan_month: monthStart(y, m),
        org_name: org[0],
        dept_path: org[1],
        planned_headcount: 50 + i * 10 + (y - 2025) * 12 + m,
      });
  const rand = mulberry32(7);
  const bands = ["0-1y", "1-3y", "3y+"];
  for (const wave of ["2025-09-15", "2026-03-20", "2026-09-18"])
    for (const e of employees.filter((x) => activeAt(x, wave) && x.type === "regular")) {
      if (rand() > 0.85) continue;
      const d = deptById.get(deptAt(e, wave))!;
      data.enps_survey.push({
        wave_date: wave,
        response_id: `R${Math.floor(rand() * 1e9).toString(36)}${data.enps_survey.length}`,
        org_name: d.org,
        department_id: d.id,
        dept_path: d.path,
        score: Math.floor(rand() * 11),
        tenure_band: bands[Math.floor(rand() * 3)],
      });
    }
  const offerRand = mulberry32(99);
  for (let i = 1; i <= 90; i++) {
    const approval = randomDate(offerRand, "2026-01-01", "2026-12-20");
    const sent = offerRand() < 0.9 ? addDays(approval, 1 + Math.floor(offerRand() * 10)) : null;
    const accepted =
      sent && offerRand() < 0.65 ? addDays(sent, 1 + Math.floor(offerRand() * 14)) : null;
    const hiredCandidate =
      accepted && offerRand() < 0.8 ? addDays(accepted, 7 + Math.floor(offerRand() * 30)) : null;
    const hired = hiredCandidate && hiredCandidate <= "2026-12-31" ? hiredCandidate : null;
    const d = DEPARTMENTS[Math.floor(offerRand() * DEPARTMENTS.length)]!;
    data.offers.push({
      offer_id: `O${String(i).padStart(4, "0")}`,
      approval_date: approval,
      sent_date: sent,
      accepted_date: accepted,
      hired_date: hired,
      candidate_name: `Candidate ${i}`,
      org_name: d.org,
      department_id: d.id,
      dept_path: d.path,
    });
  }
  return data;
}

const COLUMN_TYPES: Record<keyof FixtureData, Record<string, string>> = {
  staff_snapshot: {
    snapshot_month: "DATE",
    employee_id: "VARCHAR",
    employee_name: "VARCHAR",
    employee_type: "VARCHAR",
    org_name: "VARCHAR",
    department_id: "VARCHAR",
    dept_path: "VARCHAR",
    manager_id: "VARCHAR",
    management_level: "INTEGER",
    job_level: "VARCHAR",
    perf_rating: "VARCHAR",
    fte: "DOUBLE",
  },
  terminations: {
    leave_date: "DATE",
    employee_id: "VARCHAR",
    leave_type: "VARCHAR",
    org_name: "VARCHAR",
    department_id: "VARCHAR",
    dept_path: "VARCHAR",
  },
  promotions: {
    promotion_date: "DATE",
    employee_id: "VARCHAR",
    from_level: "VARCHAR",
    to_level: "VARCHAR",
    org_name: "VARCHAR",
    department_id: "VARCHAR",
    dept_path: "VARCHAR",
  },
  employment_survival: {
    status_month: "DATE",
    employee_id: "VARCHAR",
    employment_status: "VARCHAR",
  },
  headcount_plan: {
    plan_month: "DATE",
    org_name: "VARCHAR",
    dept_path: "VARCHAR",
    planned_headcount: "INTEGER",
  },
  enps_survey: {
    wave_date: "DATE",
    response_id: "VARCHAR",
    org_name: "VARCHAR",
    department_id: "VARCHAR",
    dept_path: "VARCHAR",
    score: "INTEGER",
    tenure_band: "VARCHAR",
  },
  offers: {
    offer_id: "VARCHAR",
    approval_date: "DATE",
    sent_date: "DATE",
    accepted_date: "DATE",
    hired_date: "DATE",
    candidate_name: "VARCHAR",
    org_name: "VARCHAR",
    department_id: "VARCHAR",
    dept_path: "VARCHAR",
  },
};

const org = (context_label: string, withDept = true) => ({
  org_column: "org_name",
  ...(withDept ? { dept_id_column: "department_id" } : {}),
  dept_path_column: "dept_path",
  context_label,
});
const str = (title: string) => ({ scalar: "string" as const, title });
const date = (title: string) => ({ scalar: "date" as const, title });
const employeeKey = (title = "员工") => ({
  scalar: "string" as const,
  title,
  identity: { entity: "employee", class: "entity_key" as const, person_entity: true },
});
const orgCols = {
  org_name: str("组织"),
  department_id: str("部门"),
  dept_path: str("部门路径"),
};

export function catalogFor(paths: Record<keyof FixtureData, string>): Catalog {
  return defineCatalog({
    sources: {
      staff_snapshot: {
        id: "staff_snapshot",
        title: "员工月末快照",
        role: "entity_state",
        table_ref: paths.staff_snapshot,
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "snapshot_month",
        time_grain: "month",
        org_scope: org("月末快照组织"),
        default_predicate: {
          kind: "binary",
          op: "eq",
          left: { kind: "col", name: "employee_type" },
          right: { kind: "lit", value: "regular" },
        },
        columns: {
          snapshot_month: date("快照月份"),
          employee_id: employeeKey(),
          employee_name: { ...str("姓名"), pii: true },
          employee_type: str("员工类型"),
          ...orgCols,
          manager_id: {
            ...str("直属上级"),
            identity: { entity: "employee", class: "reference_key" as const, person_entity: true },
          },
          management_level: { scalar: "number", title: "汇报层级", quantity: "attribute" },
          job_level: str("职级"),
          perf_rating: str("绩效等级"),
          fte: { scalar: "number", title: "FTE", quantity: "stock" },
        },
      },
      terminations: {
        id: "terminations",
        title: "离职记录",
        role: "entity_event",
        table_ref: paths.terminations,
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "leave_date",
        time_grain: "day",
        unique_keys: [["employee_id", "leave_date"]],
        org_scope: org("离职时组织"),
        columns: {
          leave_date: date("离职日期"),
          employee_id: employeeKey(),
          leave_type: str("离职类型"),
          ...orgCols,
        },
      },
      promotions: {
        id: "promotions",
        title: "晋升记录",
        role: "entity_event",
        table_ref: paths.promotions,
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "promotion_date",
        time_grain: "day",
        unique_keys: [["employee_id", "promotion_date"]],
        org_scope: org("晋升时组织"),
        columns: {
          promotion_date: date("晋升日期"),
          employee_id: employeeKey(),
          from_level: str("原职级"),
          to_level: str("新职级"),
          ...orgCols,
        },
      },
      employment_survival: {
        id: "employment_survival",
        title: "全局在职存续",
        role: "entity_survival",
        table_ref: paths.employment_survival,
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "status_month",
        time_grain: "month",
        columns: {
          status_month: date("状态月份"),
          employee_id: employeeKey(),
          employment_status: str("在职状态"),
        },
      },
      headcount_plan: {
        id: "headcount_plan",
        title: "编制计划",
        role: "org_aggregate",
        table_ref: paths.headcount_plan,
        privacy_tier: "governed_business",
        time_column: "plan_month",
        time_grain: "month",
        org_scope: org("编制组织", false),
        columns: {
          plan_month: date("计划月份"),
          org_name: str("组织"),
          dept_path: str("部门路径"),
          planned_headcount: { scalar: "number", title: "计划编制", quantity: "stock" },
        },
      },
      enps_survey: {
        id: "enps_survey",
        title: "eNPS 匿名问卷",
        role: "anonymous_survey",
        table_ref: paths.enps_survey,
        privacy_tier: "strict_anonymous",
        time_column: "wave_date",
        time_grain: "wave",
        org_scope: org("问卷组织"),
        safe_slice_dimensions: ["org_name", "department_id"],
        k_anonymity: 5,
        columns: {
          wave_date: date("问卷波次"),
          response_id: {
            scalar: "string",
            title: "答卷",
            identity: { entity: "enps_response", class: "anonymous_key" },
          },
          ...orgCols,
          score: { scalar: "number", title: "推荐分", quantity: "attribute" },
          tenure_band: str("司龄段"),
        },
      },
      offers: {
        id: "offers",
        title: "Offer 流程",
        role: "process_event",
        table_ref: paths.offers,
        privacy_tier: "governed_business",
        entity: "offer",
        time_column: "approval_date",
        time_grain: "day",
        unique_keys: [["offer_id"]],
        org_scope: org("招聘组织"),
        columns: {
          offer_id: {
            scalar: "string",
            title: "Offer",
            identity: { entity: "offer", class: "entity_key" },
          },
          approval_date: date("审批通过日期"),
          sent_date: date("发出日期"),
          accepted_date: date("接受日期"),
          hired_date: date("入职日期"),
          candidate_name: { ...str("候选人姓名"), pii: true },
          ...orgCols,
        },
      },
    },
  });
}

/** A valid manifest for sources whose files no test verifies. */
export const manifestOf = (
  vintage: string,
  watermarks: Record<string, string>,
): PublicationManifest =>
  parseManifest({
    schema_version: 3,
    vintage,
    published_at: "2026-12-15T08:00:00Z",
    watermarks,
    files: {},
  });

const MANIFEST = manifestOf("20261215T080000Z", {
  staff_snapshot: "2026-12",
  terminations: "2026-12-31",
  promotions: "2026-12-31",
  employment_survival: "2026-11",
  headcount_plan: "2026-12",
  enps_survey: "2026-09-18",
  offers: "2026-12-31",
});

const ALL_FIXTURE_SOURCES_NO_PERF: Readonly<Record<string, readonly string[]>> = {
  staff_snapshot: [
    "snapshot_month",
    "employee_id",
    "employee_type",
    "org_name",
    "department_id",
    "dept_path",
    "manager_id",
    "management_level",
    "job_level",
    "fte",
  ],
  terminations: [
    "leave_date",
    "employee_id",
    "leave_type",
    "org_name",
    "department_id",
    "dept_path",
  ],
  promotions: [
    "promotion_date",
    "employee_id",
    "from_level",
    "to_level",
    "org_name",
    "department_id",
    "dept_path",
  ],
  employment_survival: ["status_month", "employee_id", "employment_status"],
  headcount_plan: ["plan_month", "org_name", "dept_path", "planned_headcount"],
  enps_survey: [
    "wave_date",
    "response_id",
    "org_name",
    "department_id",
    "dept_path",
    "score",
    "tenure_band",
  ],
  offers: [
    "offer_id",
    "approval_date",
    "sent_date",
    "accepted_date",
    "hired_date",
    "org_name",
    "department_id",
    "dept_path",
  ],
};

export const VIEWERS = {
  all: {
    mode: "analysis" as const,
    viewer_id: "hrbp_all",
    org_clauses: [],
    sources: "all" as const,
  },
  noPerf: {
    mode: "analysis" as const,
    viewer_id: "hrbp_no_perf",
    org_clauses: [],
    sources: ALL_FIXTURE_SOURCES_NO_PERF,
  },
  deptA: {
    mode: "analysis" as const,
    viewer_id: "dept_a_manager",
    org_clauses: [{ orgs: [], dept_ids: ["10"] }],
    sources: "all" as const,
  },
  orgB: {
    mode: "analysis" as const,
    viewer_id: "org_b_partner",
    org_clauses: [{ orgs: ["Org B"], dept_ids: [] }],
    sources: "all" as const,
  },
  admin: {
    mode: "drilldown" as const,
    viewer_id: "admin",
    org_clauses: [],
    sources: "all" as const,
  },
} satisfies Record<string, ViewerContext>;

export interface Fixture {
  dir: string;
  paths: Record<keyof FixtureData, string>;
  data: FixtureData;
  catalog: Catalog;
  manifest: PublicationManifest;
  instance: DuckDBInstance;
  query: (sql: string) => Promise<Record<string, unknown>[]>;
  cleanup: () => void;
}

/** Writes the synthetic sources as Parquet files into a fresh temporary directory. */
export async function buildFixture(): Promise<Fixture> {
  const dir = mkdtempSync(join(tmpdir(), "pa-kernel-"));
  const data = generate();
  const instance = await DuckDBInstance.create(":memory:", { threads: "2" });
  const conn = await instance.connect();
  const paths = {} as Record<keyof FixtureData, string>;
  try {
    for (const [name, rows] of Object.entries(data) as [
      keyof FixtureData,
      Record<string, unknown>[],
    ][]) {
      const jsonPath = join(dir, `${name}.json`);
      const parquetPath = join(dir, `${name}.parquet`);
      writeFileSync(jsonPath, rows.map((r) => JSON.stringify(r)).join("\n"));
      const columns = Object.entries(COLUMN_TYPES[name])
        .map(([c, t]) => `${c}: '${t}'`)
        .join(", ");
      await conn.run(
        `COPY (SELECT * FROM read_json('${jsonPath.replaceAll("'", "''")}', format = 'newline_delimited', columns = {${columns}})) TO '${parquetPath.replaceAll("'", "''")}' (FORMAT parquet)`,
      );
      rmSync(jsonPath);
      paths[name] = parquetPath;
    }
  } finally {
    conn.closeSync();
  }
  const query = async (sql: string) => {
    const c = await instance.connect();
    try {
      return (await c.runAndReadAll(sql)).getRowObjectsJson() as Record<string, unknown>[];
    } finally {
      c.closeSync();
    }
  };
  return {
    dir,
    paths,
    data,
    catalog: catalogFor(paths),
    manifest: MANIFEST,
    instance,
    query,
    cleanup: () => {
      instance.closeSync();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** SQL string literal for a fixture Parquet path inside independent reference queries. */
export const pq = (path: string) => `read_parquet('${path.replaceAll("'", "''")}')`;

export const col = (name: string): Expr => ({ kind: "col", name });
export const lit = (value: string | number | boolean | null): Expr => ({ kind: "lit", value });
export const eq = (left: Expr, right: Expr): Expr => ({ kind: "binary", op: "eq", left, right });
export const clock: TimeExpr = { kind: "clock" };
export const shift = (of: TimeExpr, amount: number, unit: "day" | "month" | "year"): TimeExpr => ({
  kind: "shift",
  of,
  amount,
  unit,
});
export const startOfYear = (of: TimeExpr): TimeExpr => ({ kind: "start_of_year", of });
export const endOfYear = (of: TimeExpr): TimeExpr => ({ kind: "end_of_year", of });

export function unit(
  id: string,
  nodes: GraphNode[],
  output: string,
  extra: Partial<AnalysisUnit> = {},
): AnalysisUnit {
  return {
    id,
    title: extra.title ?? id,
    version: "1",
    status: "draft",
    space: "personal",
    params: [],
    nodes,
    output,
    ...extra,
  };
}

export const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));

export const round = (v: unknown, digits = 9) =>
  typeof v === "number" ? Number(v.toFixed(digits)) : v === undefined ? null : v;

const LAST_YEAR = {
  from: startOfYear(shift(clock, -1, "year")),
  to: endOfYear(shift(clock, -1, "year")),
};

const notNull = (name: string): Expr => ({ kind: "unary", op: "is_not_null", arg: col(name) });

/** Scenario 1: monthly headcount against the December plan of the same year. */
export function yearEndFulfillmentUnit(): AnalysisUnit {
  return unit(
    "year_end_fulfillment",
    [
      {
        id: "plan",
        op: "scan",
        source: "headcount_plan",
        time: { mode: "at", point: endOfYear(clock) },
      },
      {
        id: "plan_by_org",
        op: "aggregate",
        input: "plan",
        group_by: ["org_name"],
        measures: {
          planned_dec: {
            op: "sum",
            column: "planned_headcount",
            title: "年末编制",
            quantity: "stock",
          },
        },
      },
      { id: "hc", op: "scan", source: "staff_snapshot", time: { mode: "at", point: clock } },
      {
        id: "hc_by_org",
        op: "aggregate",
        input: "hc",
        group_by: ["org_name"],
        measures: {
          headcount: {
            op: "count_distinct",
            column: "employee_id",
            title: "在册人数",
            quantity: "stock",
          },
        },
      },
      {
        id: "joined",
        op: "join",
        left: "hc_by_org",
        right: "plan_by_org",
        join_type: "left",
        on: [{ left: "org_name", right: "org_name" }],
        org_attribution: { mode: "left" },
        label: "年末编制",
      },
      {
        id: "fulfillment",
        op: "derive",
        input: "joined",
        columns: {
          fulfillment_rate: {
            expr: {
              kind: "binary",
              op: "safe_div",
              left: col("headcount"),
              right: col("planned_dec"),
            },
            title: "年末编制达成率",
            quantity: "rate",
          },
        },
      },
    ],
    "fulfillment",
    { title: "年末编制达成进度" },
  );
}

/** Scenario 2a: last-year promotion cohort split by where its members are now. */
export function cohortSplitUnit(): AnalysisUnit {
  return unit(
    "promoted_cohort_split",
    [
      { id: "promo", op: "scan", source: "promotions", time: { mode: "during", ...LAST_YEAR } },
      {
        id: "cohort",
        op: "dedupe",
        input: "promo",
        partition_by: ["employee_id"],
        order_by: [{ column: "promotion_date", direction: "desc" }],
        keep: "first",
        label: "去年晋升队列",
      },
      { id: "now", op: "scan", source: "staff_snapshot", time: { mode: "at", point: clock } },
      {
        id: "with_now",
        op: "join",
        left: "cohort",
        right: "now",
        join_type: "left",
        on: [{ left: "employee_id", right: "employee_id" }],
        right_prefix: "now_",
        org_attribution: { mode: "left" },
        label: "当前在册",
      },
      {
        id: "with_surv",
        op: "attach_survival",
        input: "with_now",
        source: "employment_survival",
        time: { mode: "at", point: clock },
        entity_col: "employee_id",
        right_prefix: "surv_",
      },
      {
        id: "classify",
        op: "derive",
        input: "with_surv",
        columns: {
          status: {
            title: "当前去向",
            expr: {
              kind: "case_when",
              branches: [
                {
                  when: {
                    kind: "binary",
                    op: "and",
                    left: notNull("now_employee_id"),
                    right: eq(col("now_department_id"), col("department_id")),
                  },
                  result: lit("retained_in_dept"),
                },
                {
                  when: eq(col("surv_employment_status"), lit("active")),
                  result: lit("transferred_active_elsewhere"),
                },
              ],
              else: lit("left_company"),
            },
          },
        },
      },
      {
        id: "split",
        op: "aggregate",
        input: "classify",
        group_by: ["status"],
        measures: { employees: { op: "count_distinct", column: "employee_id", title: "人数" } },
      },
    ],
    "split",
    { title: "去年晋升人员当前去向" },
  );
}

/** Scenario 2b: 18-month post-promotion retention with native right-censoring. */
export function retention18mUnit(): AnalysisUnit {
  return unit(
    "promotion_retention_18m",
    [
      { id: "promo", op: "scan", source: "promotions", time: { mode: "during", ...LAST_YEAR } },
      {
        id: "cohort",
        op: "dedupe",
        input: "promo",
        partition_by: ["employee_id"],
        order_by: [{ column: "promotion_date", direction: "desc" }],
        keep: "first",
      },
      {
        id: "checkpoint",
        op: "derive",
        input: "cohort",
        columns: {
          check_month: {
            title: "观测月份",
            expr: {
              kind: "date_trunc",
              unit: "month",
              arg: {
                kind: "time_eval",
                time: {
                  kind: "shift_event",
                  of: { kind: "event_col", column: "promotion_date" },
                  amount: 18,
                  unit: "month",
                },
              },
            },
          },
        },
      },
      {
        id: "joined",
        op: "attach_survival",
        input: "checkpoint",
        source: "employment_survival",
        time: { mode: "all_history" },
        entity_col: "employee_id",
        extra_on: [{ left: "check_month", right: "status_month" }],
        right_prefix: "s_",
        horizon_guard: {
          anchor_col: "promotion_date",
          amount: 18,
          unit: "month",
          policy: "exclude_immature",
        },
      },
      {
        id: "agg",
        op: "aggregate",
        input: "joined",
        group_by: [],
        measures: {
          cohort: { op: "count_distinct", column: "employee_id", title: "成熟队列人数" },
          retained: {
            op: "count_distinct",
            column: "employee_id",
            where: eq(col("s_employment_status"), lit("active")),
            title: "18 个月后在职",
          },
          retention_rate: {
            value_unit: "percent",
            op: "safe_ratio",
            title: "18 个月保留率",
            numerator: {
              op: "count_distinct",
              column: "employee_id",
              where: eq(col("s_employment_status"), lit("active")),
            },
            denominator: { op: "count_distinct", column: "employee_id" },
          },
        },
      },
    ],
    "agg",
    { title: "晋升后 18 个月保留率" },
  );
}

/** Scenario 3: span of control and depth per department joined with department-level eNPS. */
export function orgHealthUnit(): AnalysisUnit {
  return unit(
    "org_health",
    [
      { id: "snap", op: "scan", source: "staff_snapshot", time: { mode: "at", point: clock } },
      { id: "has_mgr", op: "filter", input: "snap", predicate: notNull("manager_id") },
      {
        id: "reports",
        op: "aggregate",
        input: "has_mgr",
        group_by: ["manager_id"],
        measures: {
          direct_reports: { op: "count_distinct", column: "employee_id", title: "直接下属数" },
        },
      },
      {
        id: "managers",
        op: "join",
        left: "reports",
        right: "snap",
        join_type: "inner",
        on: [{ left: "manager_id", right: "employee_id" }],
        right_prefix: "m_",
      },
      {
        id: "span",
        op: "aggregate",
        input: "managers",
        group_by: ["m_department_id"],
        measures: {
          avg_span: { op: "avg", column: "direct_reports", title: "平均管理幅度" },
          max_span: { op: "max", column: "direct_reports", title: "最大管理幅度" },
        },
      },
      {
        id: "depth",
        op: "aggregate",
        input: "snap",
        group_by: ["department_id"],
        measures: {
          max_depth: { op: "max", column: "management_level", title: "最大汇报层级" },
          headcount: {
            op: "count_distinct",
            column: "employee_id",
            title: "在册人数",
            quantity: "stock",
          },
        },
      },
      {
        id: "structure",
        op: "join",
        left: "depth",
        right: "span",
        join_type: "left",
        on: [{ left: "department_id", right: "m_department_id" }],
      },
      {
        id: "enps_counts",
        op: "survey_summarize",
        source: "enps_survey",
        time: { mode: "latest_on_or_before", point: clock },
        group_by: ["department_id"],
        measures: {
          respondents: { op: "count", title: "答卷数" },
          promoters: {
            op: "count",
            where: { kind: "binary", op: "gte", left: col("score"), right: lit(9) },
            title: "推荐者",
          },
          detractors: {
            op: "count",
            where: { kind: "binary", op: "lte", left: col("score"), right: lit(6) },
            title: "贬损者",
          },
        },
      },
      {
        id: "enps",
        op: "derive",
        input: "enps_counts",
        columns: {
          enps: {
            title: "eNPS",
            expr: {
              kind: "binary",
              op: "safe_div",
              left: {
                kind: "binary",
                op: "*",
                left: { kind: "binary", op: "-", left: col("promoters"), right: col("detractors") },
                right: lit(100),
              },
              right: col("respondents"),
            },
          },
        },
      },
      {
        id: "health",
        op: "join",
        left: "structure",
        right: "enps",
        join_type: "left",
        on: [{ left: "department_id", right: "department_id" }],
        org_attribution: { mode: "left" },
        label: "部门 eNPS",
      },
    ],
    "health",
    { title: "组织结构健康度与 eNPS" },
  );
}

/** Scenario 4: offer funnel cycle times and conversion per approval month. */
export function offerFunnelUnit(): AnalysisUnit {
  const days = (from: string, to: string): Expr => ({
    kind: "date_diff",
    unit: "day",
    from: col(from),
    to: col(to),
  });
  return unit(
    "offer_funnel",
    [
      {
        id: "offers",
        op: "scan",
        source: "offers",
        time: {
          mode: "during",
          from: { kind: "start_of_month", of: clock },
          to: { kind: "end_of_month", of: clock },
        },
      },
      {
        id: "timing",
        op: "derive",
        input: "offers",
        columns: {
          approve_to_send_days: {
            expr: days("approval_date", "sent_date"),
            title: "审批到发出天数",
            quantity: "duration",
          },
          send_to_accept_days: {
            expr: days("sent_date", "accepted_date"),
            title: "发出到接受天数",
            quantity: "duration",
          },
        },
      },
      {
        id: "funnel",
        op: "aggregate",
        input: "timing",
        group_by: [],
        measures: {
          approved: { op: "count", title: "审批通过" },
          sent: { op: "count", column: "sent_date", title: "已发出" },
          accepted: { op: "count", column: "accepted_date", title: "已接受" },
          hired: { op: "count", column: "hired_date", title: "已入职" },
          median_approve_to_send: {
            op: "quantile",
            column: "approve_to_send_days",
            quantile: 0.5,
            title: "审批到发出中位天数",
          },
          median_send_to_accept: {
            op: "quantile",
            column: "send_to_accept_days",
            quantile: 0.5,
            title: "发出到接受中位天数",
          },
          acceptance_rate: {
            op: "safe_ratio",
            title: "接受率",
            numerator: { op: "count", column: "accepted_date" },
            denominator: { op: "count", column: "sent_date" },
          },
          hire_rate: {
            op: "safe_ratio",
            title: "入职转化率",
            numerator: { op: "count", column: "hired_date" },
            denominator: { op: "count", column: "accepted_date" },
          },
        },
      },
    ],
    "funnel",
    { title: "Offer 漏斗" },
  );
}

/** Scenario 5: certified YTD voluntary turnover rate. */
export function ytdTurnoverUnit(version = "1", leaveTypes: string[] = ["voluntary"]): AnalysisUnit {
  return unit(
    "ytd_voluntary_turnover_rate",
    [
      {
        id: "population",
        op: "scan",
        source: "staff_snapshot",
        time: { mode: "during", from: shift(startOfYear(clock), -1, "month"), to: clock },
        label: "年初至今在册人员",
      },
      {
        id: "hc_month",
        op: "aggregate",
        input: "population",
        group_by: ["snapshot_month"],
        measures: {
          headcount: {
            op: "count_distinct",
            column: "employee_id",
            title: "月末人数",
            quantity: "stock",
          },
        },
      },
      {
        id: "avg_hc",
        op: "aggregate",
        input: "hc_month",
        group_by: [],
        measures: { avg_headcount: { op: "avg", column: "headcount", title: "平均人数" } },
      },
      {
        id: "leaves",
        op: "scan",
        source: "terminations",
        time: { mode: "during", from: startOfYear(clock), to: clock },
      },
      {
        id: "voluntary",
        op: "filter",
        input: "leaves",
        predicate: { kind: "in_set", arg: col("leave_type"), values: leaveTypes.map(lit) },
      },
      {
        id: "leavers_in_population",
        op: "join",
        left: "voluntary",
        right: "population",
        join_type: "semi",
        on: [{ left: "employee_id", right: "employee_id" }],
      },
      {
        id: "leavers",
        op: "aggregate",
        input: "leavers_in_population",
        group_by: [],
        measures: {
          leavers: { op: "count_distinct", column: "employee_id", title: "主动离职人数" },
        },
      },
      {
        id: "combined",
        op: "join",
        left: "avg_hc",
        right: "leavers",
        join_type: "left",
        on: [],
      },
      {
        id: "rate",
        op: "derive",
        input: "combined",
        columns: {
          turnover_rate: {
            expr: {
              kind: "binary",
              op: "safe_div",
              left: col("leavers"),
              right: col("avg_headcount"),
            },
            title: "YTD主动离职率",
            quantity: "rate",
          },
        },
      },
    ],
    "rate",
    { title: "YTD主动离职率", version, status: "certified", space: "certified" },
  );
}

/** Scenario 5: draft promotion retention of the cohort year it is asked for. */
export function promotedRetentionDraft(): AnalysisUnit {
  const year: TimeExpr = { kind: "param_ref", param: "promo_year" };
  return unit(
    "promoted_retention",
    [
      {
        id: "promo",
        op: "scan",
        source: "promotions",
        time: { mode: "during", from: startOfYear(year), to: endOfYear(year) },
        label: "晋升队列",
      },
      {
        id: "cohort",
        op: "dedupe",
        input: "promo",
        partition_by: ["employee_id"],
        order_by: [{ column: "promotion_date", direction: "desc" }],
        keep: "first",
      },
      {
        id: "joined",
        op: "attach_survival",
        input: "cohort",
        source: "employment_survival",
        time: { mode: "at", point: clock },
        entity_col: "employee_id",
        right_prefix: "s_",
      },
      {
        id: "agg",
        op: "aggregate",
        input: "joined",
        group_by: [],
        measures: {
          promoted: { op: "count_distinct", column: "employee_id", title: "晋升人数" },
          active: {
            op: "count_distinct",
            column: "employee_id",
            where: eq(col("s_employment_status"), lit("active")),
            title: "仍在职",
          },
          retention_rate: {
            value_unit: "percent",
            op: "safe_ratio",
            title: "保留率",
            numerator: {
              op: "count_distinct",
              column: "employee_id",
              where: eq(col("s_employment_status"), lit("active")),
              title: "仍在职",
            },
            denominator: { op: "count_distinct", column: "employee_id", title: "晋升人数" },
          },
        },
      },
    ],
    "agg",
    {
      title: "晋升人员保留率",
      params: [{ name: "promo_year", type: "year", title: "晋升年份", default: 2025 }],
    },
  );
}

/** Certifies the promotion retention draft, or a revision of it, and registers the result. */
export function sealRetention(
  { catalog, manifest }: Fixture,
  registry: UnitRegistry,
  draft = promotedRetentionDraft(),
  version = "1",
): AnalysisUnit {
  const sealed = certify(draft, {
    version,
    validation: {
      catalog,
      registry,
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest,
    },
  });
  if (!sealed.ok) throw new KernelError(sealed.diagnostics);
  return registry.register(sealed.unit);
}

export function promotedTurnover(parent: AnalysisUnit): AnalysisUnit {
  const nodes: GraphNode[] = [];
  for (const node of parent.nodes) {
    nodes.push(
      renameNodeRefs(node, (id) => (id === "population" ? "promoted_population" : id), false),
    );
    if (node.id === "population")
      nodes.push(
        {
          id: "promoted",
          op: "scan",
          source: "promotions",
          time: { mode: "all_history" },
          label: "晋升记录",
        },
        {
          id: "promoted_population",
          op: "join",
          join_type: "semi",
          left: "population",
          right: "promoted",
          on: [{ left: "employee_id", right: "employee_id" }],
          label: "仅晋升人员",
        },
      );
  }
  return {
    ...parent,
    id: "ytd_turnover_promoted",
    title: "晋升人员 YTD 主动离职率",
    space: "personal",
    status: "derived",
    nodes,
    lineage: { parent_id: parent.id, parent_version: parent.version },
  };
}
