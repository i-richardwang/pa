import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { OfficialViewSummary } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { installHappyDom } from "../../../tests/happy_dom";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { AssetPage, UnitsNavigation } from "./units_model";

const TITLES: Record<string, string> = {
  headcount: "在职人数",
  leavers: "离职人数",
  turnover: "离职率",
};
const UPSTREAM: Record<string, string[]> = { turnover: ["headcount", "leavers"] };
const VIEW = {
  id: "org_health",
  title: "组织健康度",
  description: "规模与流动",
  metrics: [
    { unit_id: "turnover", version: "1" },
    { unit_id: "headcount", version: "1" },
    { unit_id: "unseen_metric", version: "1" },
  ],
} as OfficialViewSummary;

const ORG_HEALTH: AssetPage = { kind: "view", id: VIEW.id, title: VIEW.title };
const TURNOVER: AssetPage = { kind: "metric", id: "turnover", title: "离职率" };

const inspect = (id: string) => ({
  metric: { id, version: "1", title: TITLES[id], params: [], node_ids: [] },
  caliber: {
    headline: TITLES[id],
    metrics: [
      {
        key: id,
        title: TITLES[id],
        formula: UPSTREAM[id]?.map((ref) => `「${TITLES[ref]}」`).join(" ÷ ") ?? "员工人数",
        refs: (UPSTREAM[id] ?? []).map((ref) => ({
          unit_id: ref,
          title: TITLES[ref],
          summary: "员工人数",
        })),
      },
    ],
    scope: ["全公司"],
    filters: [],
    time_and_org: "观察时点 2026-11",
    notices: ["样本不足时隐藏"],
    watermarks: [{ source: "人员月快照", through: "2026-11" }],
  },
  assertions: [],
  changes: [],
  sources: ["staff"],
  upstream: (UPSTREAM[id] ?? []).map((unit_id) => ({
    unit_id,
    title: TITLES[unit_id],
    sources: ["staff"],
  })),
  downstream: Object.keys(UPSTREAM)
    .filter((metric) => UPSTREAM[metric]!.includes(id))
    .map((metric) => ({ id: metric, title: TITLES[metric] })),
  official_views: [],
  boards: [],
});

describe("字典详情抽屉", () => {
  const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
  let original: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let AssetSheet: typeof import("./AssetSheet").AssetSheet;
  let agent: typeof import("#/shared/agent/copilot_context");
  let copilot: AgentCopilot;

  beforeAll(async () => {
    original = { ...(await import(studioFnPath)) };
    mock.module(studioFnPath, () => ({
      ...original,
      listOfficialViewsFn: async () => [VIEW],
      inspectMetricFn: async ({ data }: { data: { unit_id: string } }) => inspect(data.unit_id),
      listCertifiedUnitsFn: async () =>
        Object.entries(TITLES).map(([id, title]) => ({ id, title })),
      listSourcesFn: async () => ({
        sources: [{ id: "staff", title: "人员月快照", columns: [], dimensions: [] }],
      }),
    }));
    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ AssetSheet } = await import("./AssetSheet"));
    agent = await import("#/shared/agent/copilot_context");
  });

  afterEach(() => rtl.cleanup());

  afterAll(async () => {
    mock.module(studioFnPath, () => original);
    await teardown();
  });

  function Details({ root }: { root: AssetPage }) {
    copilot = agent.useAgentCopilot();
    const [open, setOpen] = useState(true);
    return open ? (
      <AssetSheet close={() => setOpen(false)} navigation={{} as UnitsNavigation} root={root} />
    ) : null;
  }
  async function openDetails(root: AssetPage) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await rtl.act(async () =>
      rtl.render(
        <QueryClientProvider client={client}>
          <agent.AgentCopilotProvider enabled>
            <Details root={root} />
          </agent.AgentCopilotProvider>
        </QueryClientProvider>,
      ),
    );
    const page = rtl.within(document.body);
    const graph = () => rtl.within(document.querySelector<HTMLElement>("svg[aria-label]")!);
    return {
      page,
      graph,
      heading: () =>
        document.getElementById(page.getByRole("dialog").getAttribute("aria-labelledby")!)!
          .textContent,
      click: (button: HTMLElement) =>
        rtl.act(async () => {
          rtl.fireEvent.click(button);
        }),
    };
  }

  test("从官方视图翻到指标、再沿上下游翻下去，每页用自己的标题并能逐级退回", async () => {
    const { page, graph, heading, click } = await openDetails(ORG_HEALTH);
    expect(heading()).toBe("组织健康度");
    expect(page.getByText("规模与流动")).toBeTruthy();
    expect(page.queryByRole("button", { name: /^返回/ })).toBeNull();

    await click(page.getByRole("button", { name: "离职率" }));
    expect(heading()).toBe("离职率");
    expect(document.activeElement?.textContent).toBe("离职率");
    expect(page.queryByText("规模与流动")).toBeNull();

    await click(graph().getByRole("button", { name: "离职人数" }));
    expect(heading()).toBe("离职人数");
    await click(page.getByRole("button", { name: "返回「离职率」" }));
    expect(heading()).toBe("离职率");
    await click(page.getByRole("button", { name: "返回「组织健康度」" }));
    expect(heading()).toBe("组织健康度");
  });

  test("新的一页从头读起，返回的页停在离开时的位置", async () => {
    const { page, graph, click } = await openDetails(TURNOVER);
    const scroller = () => document.querySelector("[data-slot=scroll-area-viewport]")!;
    scroller().scrollTop = 120;
    await click(graph().getByRole("button", { name: "离职人数" }));
    expect(scroller().scrollTop).toBe(0);
    await click(page.getByRole("button", { name: "返回「离职率」" }));
    expect(scroller().scrollTop).toBe(120);
  });

  test("翻回已经看过的页时退到那一页，不把路径越走越长", async () => {
    const { page, graph, heading, click } = await openDetails(TURNOVER);
    await click(graph().getByRole("button", { name: "离职人数" }));
    await click(graph().getByRole("button", { name: "离职率" }));
    expect(heading()).toBe("离职率");
    expect(page.queryByRole("button", { name: /^返回/ })).toBeNull();
  });

  test("看不到的指标只说明看不到，不露出标识也不能点；内容不存在时不留空白页", async () => {
    const { page } = await openDetails(ORG_HEALTH);
    expect(page.getByText("已不可见的指标").closest("button")).toBeNull();
    expect(page.queryByText("unseen_metric")).toBeNull();
    rtl.cleanup();

    const gone = await openDetails({ kind: "view", id: "gone", title: "已下线的视图" });
    expect(gone.page.getByText("找不到这项内容")).toBeTruthy();
  });

  test("公式里引用的指标可以直接打开", async () => {
    const { page, heading, click } = await openDetails(TURNOVER);
    const formula = page.getByText("计算方式").closest("section")!;
    await click(rtl.within(formula).getByRole("button", { name: "在职人数" }));
    expect(heading()).toBe("在职人数");
  });

  test("换到另一指标的血缘图后，上一张图里悬停的节点不再高亮", async () => {
    const { graph, click } = await openDetails(TURNOVER);
    const dimmed = () => document.querySelectorAll("foreignObject button.opacity-40").length;
    const leavers = graph().getByRole("button", { name: "离职人数" });
    await rtl.act(async () => {
      rtl.fireEvent.mouseEnter(leavers);
    });
    expect(dimmed()).toBe(1);
    await click(leavers);
    expect(dimmed()).toBe(0);
  });

  test("向 AI 提问把当前指标作为引用交给 AI 助手并收起抽屉，按钮与快捷键一致", async () => {
    const asking = [
      (page: Awaited<ReturnType<typeof openDetails>>) =>
        page.click(page.page.getByRole("button", { name: "向 AI 提问" })),
      () => rtl.act(async () => copilot.toggleCopilot()),
    ];
    for (const ask of asking) {
      const details = await openDetails(TURNOVER);
      await details.click(details.graph().getByRole("button", { name: "离职人数" }));
      expect(copilot.page).toMatchObject({ label: "指标「离职人数」", unit_id: "leavers" });
      await ask(details);
      expect(copilot.open).toBe(true);
      expect(copilot.mentions).toEqual([{ kind: "metric", id: "leavers", title: "离职人数" }]);
      expect(details.page.queryByRole("dialog")).toBeNull();
      expect(copilot.page).toBeUndefined();
      rtl.cleanup();
    }
  });
});
