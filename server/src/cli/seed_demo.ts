import { randomUUID } from "node:crypto";
import type { reportCreate, termInput } from "@pa/semantic";
import type { z } from "zod";
import { localAdmin, resolvePrincipalFromUser } from "../core/auth.ts";
import { semanticGovernance } from "../engine/semantic_governance.ts";
import { openRuntime, type Runtime } from "../runtime.ts";

const reports: z.input<typeof reportCreate>[] = [
  {
    name: "组织人员规模与上月对比",
    query: {
      time: { kind: "latest_month", compare: "previous_period" },
      dimensions: ["organization_name"],
      columns: [
        { kind: "metric", key: "headcount", metric: "active_headcount" },
        { kind: "metric", key: "fte", metric: "active_fte" },
      ],
      summary: "grand_total",
    },
    presentation: { type: "table", columns: [{ kind: "time" }, { kind: "metrics" }] },
  },
  {
    name: "年初至今人员流动趋势",
    query: {
      time: { kind: "ytd", grain: "month" },
      columns: [
        { kind: "metric", key: "hires", metric: "hire_count" },
        { kind: "metric", key: "separations", metric: "separation_count" },
        { kind: "metric", key: "separation_rate", metric: "monthly_separation_rate" },
      ],
    },
    presentation: { type: "line", y: ["hires", "separations"], y2: ["separation_rate"] },
  },
  {
    name: "各组织月末人数排名",
    query: {
      time: { kind: "latest_month" },
      dimensions: ["organization_name"],
      columns: [{ kind: "metric", key: "headcount", metric: "active_headcount" }],
      sort: { kind: "column", column: "headcount", direction: "desc", limit: { count: 10 } },
    },
    presentation: { type: "bar", x: "organization_name", y: ["headcount"] },
  },
  {
    name: "月末在职人员性别结构",
    query: {
      time: { kind: "latest_month" },
      dimensions: ["gender"],
      columns: [
        { kind: "metric", key: "headcount", metric: "active_headcount" },
        {
          kind: "percent_of_total",
          key: "share",
          metric: "active_headcount",
          over_dimension: "gender",
        },
      ],
    },
    presentation: { type: "pie", x: "gender", y: ["headcount"] },
  },
  {
    name: "Q12 调研得分与参与情况",
    query: {
      time: { kind: "observation", selection: { kind: "latest" } },
      dimensions: ["organization_name"],
      columns: [
        { kind: "metric", key: "score", metric: "q12_score" },
        { kind: "metric", key: "response_rate", metric: "q12_response_rate" },
      ],
    },
    presentation: { type: "bar", x: "organization_name", y: ["score"], y2: ["response_rate"] },
  },
];

const terms: z.input<typeof termInput>[] = [
  {
    name: "月末人员规模",
    definition: "月末仍在职的人员，以及按工时折算的全职当量。",
    aliases: ["月底人数", "在册规模", "Headcount"],
    context: "适用于月末快照和组织结构对比。期间内的月末人数不能相加。",
    members: ["active_headcount", "active_fte"],
  },
  {
    name: "人员流动",
    definition: "选定期间内发生的入职、离职，以及以月度人员暴露量计算的流动率。",
    aliases: ["入离职", "人员进出", "Workforce movement"],
    context: "观察月度趋势时用月度流动率。汇总组织时按指标口径重算。",
    members: ["hire_count", "separation_count", "monthly_separation_rate"],
  },
  {
    name: "编制达成",
    definition: "按组织比较实际在职人数与计划编制。",
    aliases: ["编制完成率", "员额", "Plan attainment"],
    context: "计划与实际的发布时间可能不同，比较前应核对可用月份。",
    members: ["planned_headcount", "headcount_plan_attainment_rate"],
  },
  {
    name: "员工敬业度",
    definition: "以 Q12 调研期次为单位查看员工敬业度得分与回复情况。",
    aliases: ["Q12", "敬业度调研", "Employee engagement"],
    context: "使用已发布的调研期次。样本量不足的分组按最低支持规则隐藏。",
    members: ["q12_score", "q12_response_rate"],
  },
];

export async function seedDemo({ db, engine, auth, services }: Runtime, email?: string) {
  if (engine.catalog.manifest.id !== "pa_demo") throw new Error("Seed requires the demo package");
  let owner = localAdmin;
  if (auth) {
    if (!email) throw new Error("Usage: seed_demo <admin-email>");
    const account = await (await auth.$context).internalAdapter.findUserByEmail(
      email.toLowerCase(),
    );
    owner = resolvePrincipalFromUser(db, account?.user, semanticGovernance(engine.catalog));
  }
  if (owner.role !== "admin") throw new Error("Demo owner must be an admin");

  const existingReports = services.reports.list(owner, { scope: "mine" });
  const seeded = reports.map((report) => {
    const existing = existingReports.find((r) => r.name === report.name);
    return existing ?? services.reports.create(owner, { ...report, visibility: "shared" });
  });
  const boardName = "演示看板 · 人员分析";
  let board =
    services.boards.list(owner, { scope: "mine" }).find((b) => b.name === boardName) ??
    services.boards.create(owner, { name: boardName });
  const existingTiles = new Set(
    board.tiles.flatMap((tile) => (tile.type === "report" ? [tile.report_id] : [])),
  );
  const missing = seeded.filter((r) => !existingTiles.has(r.id));
  if (
    !board.is_official ||
    board.visibility !== "shared" ||
    missing.length ||
    seeded.some((r) => r.visibility === "private")
  ) {
    const y = Math.max(0, ...board.tiles.map((t) => t.y + t.h));
    board = services.boards.update(
      owner,
      board.id,
      {
        visibility: "shared",
        is_official: true,
        publish_private_reports: seeded
          .filter((r) => r.visibility === "private")
          .map((r) => ({ id: r.id, if_revision: r.revision })),
        tiles: [
          ...board.tiles.map((t) =>
            t.type === "text"
              ? t
              : {
                  type: t.type,
                  id: t.id,
                  report_id: t.report_id,
                  x: t.x,
                  y: t.y,
                  w: t.w,
                  h: t.h,
                },
          ),
          ...missing.map((r, i) => ({
            type: "report" as const,
            id: randomUUID(),
            report_id: r.id,
            x: (i % 2) * 6,
            y: y + Math.floor(i / 2) * 4,
            w: 6,
            h: 4,
          })),
        ],
      },
      board.revision,
    );
  }
  const existingTerms = services.businessTerms.listAdmin(owner);
  for (const term of terms)
    if (!existingTerms.some((t) => t.name === term.name))
      services.businessTerms.create(owner, term);
  return board;
}

if (import.meta.main) {
  const runtime = await openRuntime();
  try {
    const board = await seedDemo(runtime, process.argv[2]);
    console.log(board.id);
  } finally {
    await runtime.close();
  }
}
