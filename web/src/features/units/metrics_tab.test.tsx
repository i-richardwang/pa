import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { countOf } from "../../../tests/definitions";
import { installHappyDom } from "../../../tests/happy_dom";
import type { UnitsNavigation } from "#/shared/assets/units_model";

const METRICS = Array.from({ length: 4 }, (_, at) => ({
  id: `metric_${at}`,
  title: `指标 ${at}`,
  version: "1",
  sources: ["staff"],
  calls: [],
}));

const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
let original: Record<string, unknown>;
let teardown: () => Promise<void>;
let rtl: typeof import("@testing-library/react/pure");
let MetricsTab: typeof import("./MetricsTab").MetricsTab;
let agent: typeof import("#/shared/agent/copilot_context");
let offline = false;

beforeAll(async () => {
  original = { ...(await import(exploreFnPath)) };
  mock.module(exploreFnPath, () => ({
    ...original,
    listCertifiedUnitsFn: async () => {
      if (offline) throw new TypeError("Failed to fetch");
      return METRICS;
    },
    inspectMetricFn: async ({ data }: { data: { unit_id: string } }) => {
      const metric = METRICS.find((item) => item.id === data.unit_id)!;
      const reading = countOf(metric.title, "人员月快照");
      reading.org_context = "月末所在组织";
      reading.measures[0]!.value_unit = { symbol: "人" };
      reading.measures[0]!.quantity = metric.id === "metric_1" ? "flow" : "stock";
      return {
        metric: {
          ...metric,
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
  teardown = installHappyDom();
  rtl = await import("@testing-library/react/pure");
  ({ MetricsTab } = await import("./MetricsTab"));
  agent = await import("#/shared/agent/copilot_context");
});

afterEach(() => rtl.cleanup());

afterAll(async () => {
  mock.module(exploreFnPath, () => original);
  await teardown();
});

function Tab({ navigation }: { navigation: UnitsNavigation }) {
  const [keyword, setKeyword] = useState("");
  return (
    <MetricsTab
      frame={{ keyword, onKeyword: setKeyword, panelProps: {} }}
      navigation={navigation}
    />
  );
}

async function openTab() {
  const opened: unknown[] = [];
  const navigation = {
    runUnit: (id: string) => opened.push(id),
  } as unknown as UnitsNavigation;
  await rtl.act(async () =>
    rtl.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <agent.AgentCopilotProvider enabled>
          <Tab navigation={navigation} />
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
  expect(opened).toEqual(["metric_2"]);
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

test("宽面板连续核对指标，搜索不抢焦点", async () => {
  const original = globalThis.ResizeObserver;
  let resize: ((width: number) => void) | undefined;
  globalThis.ResizeObserver = class extends original {
    constructor(callback: ResizeObserverCallback) {
      super(callback);
      resize ??= (width) => callback([{ contentRect: { width } } as ResizeObserverEntry], this);
    }
  };
  try {
    const { page, click, opened } = await openTab();
    await rtl.act(async () => {
      resize!(960);
    });
    expect(page.getByRole("heading", { name: "指标 0" })).toBeTruthy();
    expect(page.queryByRole("button", { name: "返回指标列表" })).toBeNull();
    await click("指标 2");
    expect(page.getByRole("heading", { name: "指标 2" })).toBeTruthy();
    expect(page.getByRole("button", { name: "指标 2" }).getAttribute("aria-current")).toBe("true");
    await click("指标 1");
    await click("查看数据");
    expect(opened).toEqual(["metric_1"]);
    const search = page.getByLabelText("搜索指标字典");
    await rtl.act(async () => {
      search.focus();
      rtl.fireEvent.change(search, { target: { value: "指标 3" } });
    });
    expect(document.activeElement).toBe(search);
    expect(page.getByRole("heading", { name: "指标 3" })).toBeTruthy();
    await click("指标 3");
    await rtl.act(async () => {
      resize!(420);
    });
    await click("返回指标列表");
    expect(document.activeElement).toBe(page.getByRole("button", { name: "指标 3" }));
  } finally {
    globalThis.ResizeObserver = original;
  }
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
