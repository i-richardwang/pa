import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { installHappyDom } from "../../../tests/happy_dom";
import { MAX_COMPOSED_METRICS, type UnitsNavigation } from "./units_model";

const METRICS = Array.from({ length: MAX_COMPOSED_METRICS + 1 }, (_, at) => ({
  id: `metric_${at}`,
  title: `指标 ${at}`,
  sources: ["staff"],
  calls: [],
}));

const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
let original: Record<string, unknown>;
let teardown: () => Promise<void>;
let rtl: typeof import("@testing-library/react/pure");
let MetricsTab: typeof import("./MetricsTab").MetricsTab;
let agent: typeof import("#/shared/agent/copilot_context");
let offline = false;

beforeAll(async () => {
  original = { ...(await import(studioFnPath)) };
  mock.module(studioFnPath, () => ({
    ...original,
    listCertifiedUnitsFn: async () => {
      if (offline) throw new TypeError("Failed to fetch");
      return METRICS;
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
  mock.module(studioFnPath, () => original);
  await teardown();
});

function Tab({ navigation }: { navigation: UnitsNavigation }) {
  const [keyword, setKeyword] = useState("");
  const [picked, setPicked] = useState<readonly string[]>();
  return (
    <MetricsTab
      frame={{ keyword, onKeyword: setKeyword, panelProps: {} }}
      navigation={navigation}
      onPick={setPicked}
      picked={picked}
    />
  );
}

async function openTab() {
  const opened: unknown[] = [];
  const navigation = {
    runUnit: (id: string) => opened.push(id),
    composeMetrics: (ids: string[]) => opened.push(ids),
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
    tick: (name: string) =>
      rtl.act(async () => {
        rtl.fireEvent.click(page.getByRole("checkbox", { name: `选择 ${name}` }));
      }),
  };
}

test("多选是一个明说的状态：平时没有勾选框，打开后点行或勾选都算选中，退出即清空", async () => {
  const { page, opened, click, tick } = await openTab();
  expect(page.queryAllByRole("checkbox")).toHaveLength(0);

  await click("多选");
  expect(page.getAllByRole("checkbox")).toHaveLength(METRICS.length);
  await click("指标 0");
  expect(page.queryByRole("dialog")).toBeNull();
  await tick("指标 2");
  expect(page.getByRole("toolbar", { name: "已选指标" }).textContent).toContain("已选 2 项");
  await click("组合查看");
  expect(opened).toEqual([["metric_0", "metric_2"]]);

  await click("退出多选");
  expect(page.queryAllByRole("checkbox")).toHaveLength(0);
  await click("多选");
  expect(page.getByRole("toolbar").textContent).toContain("勾选要放在一起看的指标");
});

test("搜索后可以检查并移除当前列表外的已选指标，退出多选恢复焦点", async () => {
  const { page, opened, click } = await openTab();
  await click("多选");
  await click("指标 0");
  await click("指标 2");
  await rtl.act(async () => {
    rtl.fireEvent.change(page.getByLabelText("搜索指标字典"), { target: { value: "指标 2" } });
  });
  expect(page.queryByRole("button", { name: "指标 0" })).toBeNull();
  await click("已选 2 项");
  await rtl.act(async () => {
    rtl.fireEvent.click(page.getByRole("menuitem", { name: "移除指标 0" }));
  });
  await click("查看数据");
  expect(opened).toEqual(["metric_2"]);
  await click("退出多选");
  expect(document.activeElement).toBe(page.getByRole("button", { name: "多选" }));
});

test("多选时行末菜单让位给勾选，Esc 退出多选", async () => {
  const { page, click } = await openTab();
  expect(page.getAllByRole("button", { name: /^指标操作/ })).toHaveLength(METRICS.length);
  await click("多选");
  expect(page.queryAllByRole("button", { name: /^指标操作/ })).toHaveLength(0);
  await rtl.act(async () => {
    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
  });
  expect(page.queryByRole("toolbar")).toBeNull();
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

test("只选一项时直接运行它；选满后其余的不能再选", async () => {
  const { page, opened, click } = await openTab();
  await click("多选");
  await click("指标 0");
  await click("查看数据");
  expect(opened).toEqual(["metric_0"]);

  for (const { title } of METRICS.slice(1)) await click(title);
  expect(page.getByRole("toolbar").textContent).toContain("已到上限");
  const last = page.getByRole("checkbox", { name: `选择 ${METRICS.at(-1)!.title}` });
  expect(last.getAttribute("aria-checked")).toBe("false");
  expect(last.getAttribute("aria-disabled")).toBe("true");
});
