// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import * as rtl from "../../../tests/query_dom";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { countOf } from "../../../tests/definitions";
import { catalogNavigation, type UnitsNavigation } from "#/shared/assets/units_model";
import type { TabFrame } from "#/shared/assets/list_kit";
import type { AgentCopilot } from "#/shared/agent/copilot_context";

const METRICS = Array.from({ length: 4 }, (_, at) => ({
  id: `metric_${at}`,
  title: `指标 ${at}`,
  version: "1",
  sources: ["staff"],
  calls: [],
}));

const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
let original: Record<string, unknown>;
let MetricsTab: typeof import("./MetricsTab").MetricsTab;
let PersonalTab: typeof import("./PersonalTab").PersonalTab;
let agent: typeof import("#/shared/agent/copilot_context");
let copilot: AgentCopilot;
const originalObserver = globalThis.ResizeObserver;
let offline = false;

beforeAll(async () => {
  original = { ...(await import(exploreFnPath)) };
  mock.module(exploreFnPath, () => ({
    ...original,
    listCertifiedUnitsFn: async () => {
      if (offline) throw new TypeError("Failed to fetch");
      return METRICS;
    },
    listPersonalMetricsFn: async () => [],
    inspectMetricFn: async ({ data }: { data: { unit_id: string; version?: string } }) => {
      const metric = METRICS.find((item) => item.id === data.unit_id)!;
      const reading = countOf(metric.title, "人员月快照");
      reading.org_context = "月末所在组织";
      reading.measures[0]!.value_unit = { symbol: "人" };
      reading.measures[0]!.quantity = metric.id === "metric_1" ? "flow" : "stock";
      return {
        metric: {
          ...metric,
          version: data.version ?? metric.version,
          domain: "人员统计",
          params: [],
          space: "certified",
          status: "certified",
        },
        reading,
        recipe: {
          ...metric,
          params: [],
          steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
          output: "base",
        },
        sources: ["staff"],
        calls: [],
        dimensions: [],
        downstream: [],
        official_views: [],
        boards: [],
      };
    },
    listSourcesFn: async () => ({ sources: [] }),
  }));
  ({ MetricsTab } = await import("./MetricsTab"));
  ({ PersonalTab } = await import("./PersonalTab"));
  agent = await import("#/shared/agent/copilot_context");
});

afterEach(() => {
  globalThis.ResizeObserver = originalObserver;
});

afterAll(() => {
  mock.module(exploreFnPath, () => original);
});

type TabOptions = { linked?: TabFrame["linked"]; personal?: boolean };

function Tab({ navigation, linked, personal }: TabOptions & { navigation: UnitsNavigation }) {
  const [keyword, setKeyword] = useState("");
  copilot = agent.useAgentCopilot();
  const Catalog = personal ? PersonalTab : MetricsTab;
  return (
    <Catalog
      frame={{ keyword, onKeyword: setKeyword, panelProps: {}, linked }}
      navigation={navigation}
    />
  );
}

async function openTab(options: TabOptions = {}) {
  const opened: string[] = [];
  const navigation = catalogNavigation((href) => opened.push(href));
  await rtl.act(async () =>
    rtl.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <agent.AgentCopilotProvider enabled>
          <Tab navigation={navigation} {...options} />
        </agent.AgentCopilotProvider>
      </QueryClientProvider>,
    ),
  );
  const page = rtl.within(document.body);
  return {
    page,
    opened,
    click: (name: string) =>
      rtl.act(async () => {
        rtl.fireEvent.click(page.getByRole("button", { name }));
      }),
  };
}

test("字典搜索后可直接查阅并打开指标", async () => {
  const { page, opened, click } = await openTab();
  expect(page.queryAllByRole("checkbox")).toHaveLength(0);
  await rtl.act(async () => {
    rtl.fireEvent.change(page.getByLabelText("搜索指标字典"), { target: { value: "指标 2" } });
  });
  expect(page.queryByRole("button", { name: "指标 0" })).toBeNull();
  await click("指标 2");
  await click("查看数据");
  expect(opened).toEqual(["/explore?unit=metric_2"]);
});

test("列表读取失败时说明原因，重试后恢复；失败时没有可搜索的内容", async () => {
  offline = true;
  const { page, click } = await openTab();
  expect(page.getByRole("alert").textContent).toContain("网络连接失败");
  expect(page.queryByLabelText("搜索指标字典")).toBeNull();
  offline = false;
  await click("重试");
  expect(page.getByRole("button", { name: "指标 0" })).toBeTruthy();
});

test("搜不到时可以就地清空搜索", async () => {
  const { page, click } = await openTab();
  await rtl.act(async () => {
    rtl.fireEvent.change(page.getByLabelText("搜索指标字典"), { target: { value: "没有这项" } });
  });
  expect(page.getByText("没有匹配的官方指标")).toBeTruthy();
  await click("清空搜索");
  expect(page.getByRole("button", { name: "指标 0" })).toBeTruthy();
});

test("窄面板原处阅读，返回和 Esc 都把焦点交还所选行", async () => {
  const { page, click } = await openTab();
  const row = page.getByRole("button", { name: "指标 2" });
  await click("指标 2");
  expect(page.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(page.getByRole("region", { name: "指标详情" }));
  await click("返回指标列表");
  expect(document.activeElement).toBe(row);
  await click("指标 2");
  await rtl.act(async () => {
    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
  });
  expect(document.activeElement).toBe(row);
  expect(page.queryByRole("region", { name: "指标详情" })).toBeNull();
});

async function openWideTab(options?: TabOptions) {
  let resize: ((width: number) => void) | undefined;
  globalThis.ResizeObserver = class extends originalObserver {
    constructor(callback: ResizeObserverCallback) {
      super(callback);
      resize ??= (width) => callback([{ contentRect: { width } } as ResizeObserverEntry], this);
    }
  };
  const tab = await openTab(options);
  const setWidth = async (width: number) => rtl.act(async () => resize!(width));
  await setWidth(960);
  return { ...tab, setWidth };
}

test("宽面板搜索只更新自动预览，保留明确选择的指标和输入焦点", async () => {
  const { page, click, opened, setWidth } = await openWideTab();
  expect(page.getByRole("heading", { name: "指标 0" })).toBeTruthy();
  expect(page.queryByRole("button", { name: "返回指标列表" })).toBeNull();
  const search = page.getByLabelText("搜索指标字典");
  await rtl.act(async () => {
    rtl.fireEvent.change(search, { target: { value: "指标 2" } });
  });
  expect(page.getByRole("heading", { name: "指标 2" })).toBeTruthy();
  await rtl.act(async () => {
    rtl.fireEvent.change(search, { target: { value: "" } });
  });
  await click("指标 2");
  expect(page.getByRole("button", { name: "指标 2" }).getAttribute("aria-current")).toBe("true");
  await click("指标 1");
  await click("查看数据");
  expect(opened).toEqual(["/explore?unit=metric_1"]);
  await rtl.act(async () => {
    search.focus();
    rtl.fireEvent.change(search, { target: { value: "指标 3" } });
  });
  expect(document.activeElement).toBe(search);
  expect(page.getByRole("heading", { name: "指标 1" })).toBeTruthy();
  expect(page.getByText("正在阅读的指标不在筛选结果中")).toBeTruthy();
  expect(copilot.page).toMatchObject({ unit_id: "metric_1" });
  await click("指标 3");
  expect(page.getByRole("heading", { name: "指标 3" })).toBeTruthy();
  expect(page.queryByText("正在阅读的指标不在筛选结果中")).toBeNull();
  await setWidth(420);
  await click("返回指标列表");
  expect(document.activeElement).toBe(page.getByRole("button", { name: "指标 3" }));
});

test("宽屏深链按 Esc 仅回焦目录，保留所读指标和历史版本", async () => {
  const close = mock(() => {});
  const { page } = await openWideTab({ linked: { id: "metric_2", version: "0", close } });
  const reader = page.getByRole("region", { name: "指标详情" });
  await rtl.act(async () => {
    reader.focus();
    rtl.fireEvent.keyDown(reader, { key: "Escape" });
  });
  expect(document.activeElement).toBe(page.getByRole("button", { name: "指标 2" }));
  expect(close).not.toHaveBeenCalled();
  expect(copilot.page).toMatchObject({ unit_id: "metric_2", unit_version: "0" });
});

test("目录筛选不解除深链指标版本，Esc 找不到原行时回到搜索框", async () => {
  const close = mock(() => {});
  const { page } = await openWideTab({ linked: { id: "metric_2", version: "0", close } });
  const search = page.getByLabelText("搜索指标字典");
  const reader = page.getByRole("region", { name: "指标详情" });
  for (const value of ["指标 3", "不存在"]) {
    await rtl.act(async () => {
      rtl.fireEvent.change(search, { target: { value } });
    });
    expect(page.queryByRole("button", { name: "指标 2" })).toBeNull();
    expect(page.getByText("正在阅读的指标不在筛选结果中")).toBeTruthy();
    expect(page.getByRole("heading", { name: "指标 2" })).toBeTruthy();
    expect(copilot.page).toMatchObject({ unit_id: "metric_2", unit_version: "0" });
    await rtl.act(async () => {
      reader.focus();
      rtl.fireEvent.keyDown(reader, { key: "Escape" });
    });
    expect(document.activeElement).toBe(search);
  }
  expect(close).not.toHaveBeenCalled();
});

test("普通缩窗回目录，助手引用的预览随面板缩窄仍可阅读，用户可以主动返回", async () => {
  const { page, click, setWidth } = await openWideTab();
  await setWidth(480);
  expect(page.queryByRole("region", { name: "指标详情" })).toBeNull();
  await setWidth(960);
  await rtl.act(async () => copilot.openCopilot());
  expect(copilot.mentions).toMatchObject([{ kind: "metric", id: "metric_0", version: "1" }]);
  await setWidth(480);
  expect(page.getByRole("heading", { name: "指标 0" })).toBeTruthy();
  await click("返回指标列表");
  expect(page.queryByRole("region", { name: "指标详情" })).toBeNull();
  expect(copilot.open).toBe(true);
});

test("助手草稿已引用其他版本时，不锁定当前预览", async () => {
  const { page, setWidth } = await openWideTab();
  await rtl.act(async () =>
    copilot.addMention({ kind: "metric", id: "metric_0", title: "指标 0", version: "0" }),
  );
  await rtl.act(async () => copilot.openCopilot());
  await setWidth(480);
  expect(copilot.mentions).toMatchObject([{ kind: "metric", id: "metric_0", version: "0" }]);
  expect(page.queryByRole("region", { name: "指标详情" })).toBeNull();
});

test("我的指标空态仅在助手未打开时提供入口", async () => {
  const { page, click } = await openTab({ personal: true });
  await click("打开 AI 助手");
  expect(page.queryByRole("button", { name: "打开 AI 助手" })).toBeNull();
  expect(page.getByText("还没有自己的指标")).toBeTruthy();
  await rtl.act(async () => copilot.closeCopilot());
  expect(page.getByRole("button", { name: "打开 AI 助手" })).toBeTruthy();
});

test("票据按当前指标展示口径、归属与单位，切换后重新折叠完整依据", async () => {
  const { page, click } = await openTab();
  await click("指标 2");
  const ticket = page.getByRole("article");
  expect(ticket.querySelectorAll(".cromma-ticket-piece")).toHaveLength(2);
  expect(ticket.textContent).toContain("人员统计");
  expect(page.getByText("按员工编号去重计数")).toBeTruthy();
  expect(ticket.textContent).toContain("观察月末 · 单位 人");
  expect(ticket.textContent).toContain("组织归属月末所在组织");
  expect(ticket.textContent).toContain("来源信息不可用，截止时间未知");
  expect(page.getByRole("button", { name: /完整定义/ }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  await click("完整定义");
  await click("返回指标列表");
  await click("指标 1");
  expect(page.getByRole("article").getAttribute("style")).not.toBe(ticket.getAttribute("style"));
  expect(page.getByRole("button", { name: /完整定义/ }).getAttribute("aria-expanded")).toBe(
    "false",
  );
});
