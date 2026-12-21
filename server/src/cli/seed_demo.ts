import type { ArtifactView, BoardView, TermInput } from "@pa/kernel/protocol";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import type { Principal } from "../platform/principal.ts";
import { openRuntime, type Runtime } from "../runtime.ts";

type ArtifactSeed = ({ view_id: string } | { unit_id: string }) & {
  title: string;
  clock: Record<string, unknown>;
  pins: {
    logic_mode: "pinned" | "follow";
    vintage_mode: "pinned" | "latest";
    clock_mode: "fixed" | "relative";
    relative_clock?: Record<string, unknown>;
  };
};

const LIVE = {
  logic_mode: "follow",
  vintage_mode: "latest",
  clock_mode: "relative",
  relative_clock: { kind: "latest" },
} as const;
const TRAILING_YEAR = { ...LIVE, relative_clock: { kind: "trailing", count: 12, unit: "month" } };
const LOCKED = { logic_mode: "pinned", vintage_mode: "pinned", clock_mode: "fixed" } as const;

const DASHBOARD = {
  title: "演示经营看板 · 人员分析",
  description: "跟随最新口径与数据的经营看板，每张视图按相对时点滚动到最新观察月。",
  narrative:
    "## 本月人员概览\n\n- 在职规模与结构按最新月末快照计算；\n- 流动趋势滚动展示近 12 个月；\n- 敬业度以最近一期已发布调研为准。",
  artifacts: [
    { title: "各组织在职人数", unit_id: "active_headcount", clock: { kind: "latest" }, pins: LIVE },
    {
      title: "近 12 个月人员流动",
      view_id: "monthly_workforce_flow",
      clock: { kind: "latest" },
      pins: TRAILING_YEAR,
    },
    {
      title: "年初至今累计离职率",
      view_id: "ytd_turnover_overview",
      clock: { kind: "latest" },
      pins: LIVE,
    },
    {
      title: "Q12 敬业度好评率",
      view_id: "q12_engagement_overview",
      clock: { kind: "latest" },
      pins: LIVE,
    },
  ] satisfies ArtifactSeed[],
};

const REPORT = {
  title: "演示定稿汇报 · 组织健康",
  description: "口径、数据版本与观察时点全部锁定的定稿汇报，上游更新后可在版本对比中逐项升级。",
  narrative:
    "## 汇报结论\n\n本页全部视图已锁定口径版本、数据发布与观察时点，汇报后的上游更新不会静默改变数字。",
  artifacts: [
    {
      title: "组织健康快照（定稿）",
      view_id: "org_health_snapshot",
      clock: { kind: "latest" },
      pins: LOCKED,
    },
    {
      title: "编制缺口（定稿）",
      view_id: "headcount_plan_overview",
      clock: { kind: "latest" },
      pins: LOCKED,
    },
  ] satisfies ArtifactSeed[],
};

const TERMS: TermInput[] = [
  {
    name: "月末在职人数",
    definition: "观察月月末仍在职的员工人数，以及按工时折算的全职当量。",
    aliases: ["月底人数", "在册规模", "Headcount"],
    context: "月末快照口径，不同月份的人数不能相加。",
    members: ["active_headcount", "active_fte", "employee_snapshot"],
  },
  {
    name: "年初至今离职率",
    definition: "当年 1 月至观察月的累计离职人数除以同期平均在职人数。",
    aliases: ["YTD 离职率", "累计流失率", "Turnover"],
    context: "主动离职另见「年初至今主动离职率」官方指标。",
    members: ["ytd_total_turnover_rate", "ytd_voluntary_turnover_rate", "leave_events"],
  },
  {
    name: "员工敬业度",
    definition: "以 Q12 调研期次为单位的题目好评率与参与率。",
    aliases: ["Q12", "敬业度调研", "Employee engagement"],
    context: "调研数据强匿名：样本量低于阈值的分组会隐藏。",
    members: ["q12_q01_favorability", "q12_q12_favorability", "q12_survey_participation_rate"],
  },
  {
    name: "编制达成",
    definition: "按组织比较实际在职人数与年度计划编制。",
    aliases: ["编制完成率", "员额", "Plan attainment"],
    // Plan data sits in a sensitive domain, so its units are not public term members.
    context: "编制计划属于敏感域，需单独授权后才能在指标字典中看到相关指标。",
  },
];

async function demoOwner({ db, auth, kernel }: Runtime, email?: string): Promise<Principal> {
  if (!auth) return localAdmin;
  if (!email) throw new Error("Usage: seed_demo <admin-email>");
  const account = await (await auth.$context).internalAdapter.findUserByEmail(email.toLowerCase());
  const owner = resolvePrincipalFromUser(db, account?.user, kernel.governance());
  if (owner.role !== "admin") throw new Error("Demo owner must be an admin");
  return owner;
}

async function seedArtifact(
  { kernel }: Runtime,
  owner: Principal,
  existing: readonly ArtifactView[],
  seed: ArtifactSeed,
): Promise<ArtifactView> {
  const found = existing.find((a) => a.owner === "self" && a.title === seed.title);
  if (found) return found;
  const run = await kernel.runAlgebraicQuery(
    owner,
    {
      ...("unit_id" in seed ? { metrics: [seed.unit_id] } : { from: seed.view_id }),
      clock: seed.clock,
    },
    "unit_id" in seed ? { title: seed.title } : undefined,
  );
  if (!run.ok)
    throw new Error(`${seed.title}: ${run.diagnostics.map((d) => d.message).join("；")}`);
  return kernel.saveArtifact(owner, {
    run_id: run.payload.run_id,
    title: seed.title,
    visibility: "shared",
    ...seed.pins,
  });
}

async function seedBoard(
  runtime: Runtime,
  owner: Principal,
  existing: readonly ArtifactView[],
  spec: typeof DASHBOARD | typeof REPORT,
  preset: "dashboard" | "report",
): Promise<BoardView> {
  const { boards } = runtime;
  const known = (await boards.list(owner, { scope: "mine" })).find((b) => b.title === spec.title);
  if (known) return boards.get(owner, known.id);
  const artifacts: ArtifactView[] = [];
  for (const seed of spec.artifacts)
    artifacts.push(await seedArtifact(runtime, owner, existing, seed));
  const board = await boards.create(owner, {
    title: spec.title,
    description: spec.description,
    preset,
    visibility: "shared",
    tiles: [
      { kind: "markdown", markdown_text: spec.narrative, layout: { x: 0, y: 0, w: 12, h: 3 } },
      ...artifacts.map((a, i) => ({
        kind: "artifact" as const,
        artifact_id: a.id,
        layout: { x: (i % 2) * 6, y: 3 + Math.floor(i / 2) * 8, w: 6, h: 8 },
      })),
    ],
  });
  return preset === "report" ? boards.freezeAsReport(owner, board.id) : board;
}

/** Seeds shared demo artifacts, a live dashboard, a frozen report and glossary terms. */
export async function seedDemo(runtime: Runtime, email?: string) {
  const owner = await demoOwner(runtime, email);
  const existing = await runtime.kernel.listArtifacts(owner);
  const dashboard = await seedBoard(runtime, owner, existing, DASHBOARD, "dashboard");
  const report = await seedBoard(runtime, owner, existing, REPORT, "report");
  const terms = runtime.terms.listAdmin(owner);
  for (const term of TERMS)
    if (!terms.some((t) => t.name === term.name)) runtime.terms.create(owner, term);
  return { dashboard, report };
}

if (import.meta.main) {
  const runtime = await openRuntime();
  try {
    const { dashboard, report } = await seedDemo(runtime, process.argv[2]);
    console.log(dashboard.id);
    console.log(report.id);
  } finally {
    await runtime.close();
  }
}
