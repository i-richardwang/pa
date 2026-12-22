import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { OfficialViewSummary } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { installHappyDom } from "../../../tests/happy_dom";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { UnitsNavigation } from "./units_model";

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
  ],
} as OfficialViewSummary;

const inspect = (id: string) => ({
  metric: { id, version: "1", title: TITLES[id], params: [], node_ids: [] },
  caliber: { headline: TITLES[id], sections: [] },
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

describe("指标详情抽屉", () => {
  const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
  const originals = new Map<string, Record<string, unknown>>();
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let MetricDetails: typeof import("./AssetDetails").MetricDetails;
  let agent: typeof import("#/shared/agent/copilot_context");
  let copilot: AgentCopilot;

  beforeAll(async () => {
    for (const path of [studioFnPath, "@pa/result-view"])
      originals.set(path, { ...(await import(path)) });
    mock.module(studioFnPath, () => ({
      ...originals.get(studioFnPath),
      inspectMetricFn: async ({ data }: { data: { unit_id: string } }) => inspect(data.unit_id),
      listCertifiedUnitsFn: async () =>
        Object.entries(TITLES).map(([id, title]) => ({ id, title })),
      listSourcesFn: async () => ({ sources: [{ id: "staff", title: "人员月快照" }] }),
    }));
    // The caliber text is covered in its own package.
    mock.module("@pa/result-view", () => ({
      ...originals.get("@pa/result-view"),
      ReaderCaliber: () => null,
    }));
    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ MetricDetails } = await import("./AssetDetails"));
    agent = await import("#/shared/agent/copilot_context");
  });

  afterEach(() => rtl.cleanup());

  afterAll(async () => {
    for (const [path, exports] of originals) mock.module(path, () => exports);
    await teardown();
  });

  function Details({ id, view }: { id: string; view?: OfficialViewSummary }) {
    copilot = agent.useAgentCopilot();
    const [open, setOpen] = useState(true);
    return open ? (
      <MetricDetails
        close={() => setOpen(false)}
        id={id}
        navigation={{} as UnitsNavigation}
        view={view}
      />
    ) : null;
  }
  async function openDetails(id: string, view?: OfficialViewSummary) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await rtl.act(async () =>
      rtl.render(
        <QueryClientProvider client={client}>
          <agent.AgentCopilotProvider enabled>
            <Details id={id} view={view} />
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

  test("从官方视图点到视图之外的指标时改用该指标的标题，并能返回视图", async () => {
    const { page, graph, heading, click } = await openDetails("turnover", VIEW);
    expect(heading()).toBe("组织健康度");
    expect(page.getByText("规模与流动")).toBeTruthy();

    await click(graph().getByRole("button", { name: "离职人数" }));
    expect(heading()).toBe("离职人数");
    expect(page.queryByText("规模与流动")).toBeNull();

    await click(page.getByRole("button", { name: "返回官方视图「组织健康度」" }));
    expect(heading()).toBe("组织健康度");

    // A metric of the same view keeps the view's framing and moves its selected tab.
    await click(graph().getByRole("button", { name: "在职人数" }));
    expect(heading()).toBe("组织健康度");
    expect(page.queryByRole("button", { name: /^返回/ })).toBeNull();
    const [tab] = page.getAllByRole("button", { name: "在职人数" });
    expect(tab!.getAttribute("aria-pressed")).toBe("true");
  });

  test("直接打开的指标可沿血缘逐级走下去再退回", async () => {
    const { page, graph, heading, click } = await openDetails("turnover");
    await click(graph().getByRole("button", { name: "离职人数" }));
    expect(heading()).toBe("离职人数");
    await click(page.getByRole("button", { name: "返回上一指标" }));
    expect(heading()).toBe("离职率");
    expect(page.queryByRole("button", { name: /^返回/ })).toBeNull();
  });

  test("换到另一指标的血缘图后，上一张图里悬停的节点不再高亮", async () => {
    const { graph, click } = await openDetails("turnover");
    const dimmed = () => document.querySelectorAll("foreignObject button.opacity-40").length;
    const leavers = graph().getByRole("button", { name: "离职人数" });
    await rtl.act(async () => {
      rtl.fireEvent.mouseEnter(leavers);
    });
    expect(dimmed()).toBe(1);
    await click(leavers);
    expect(dimmed()).toBe(0);
  });

  test("向 AI 提问把当前指标作为引用交给副驾并收起抽屉，按钮与快捷键一致", async () => {
    const asking = [
      (page: Awaited<ReturnType<typeof openDetails>>) =>
        page.click(page.page.getByRole("button", { name: "向 AI 提问" })),
      () => rtl.act(async () => copilot.toggleCopilot()),
    ];
    for (const ask of asking) {
      const details = await openDetails("turnover");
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
