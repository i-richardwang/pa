import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname } from "node:path";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { DrilldownPage } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import * as React from "react";
import * as queriesBarrel from "#/queries";
import * as exploreQueries from "#/queries/analysis";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "Document",
  "HTMLInputElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

function installHappyDom() {
  const win = new Window({ url: "http://localhost:8788/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globalRecord = globalThis as Record<string, unknown>;

  saved.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" || key === "self" ? win : (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      const bound =
        typeof value === "function" &&
        (key === "getComputedStyle" ||
          key === "requestAnimationFrame" ||
          key === "cancelAnimationFrame")
          ? value.bind(win)
          : value;
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: bound,
      });
    }
  }

  return {
    resetBody() {
      win.document.body.innerHTML = "";
    },
    async teardown() {
      await win.happyDOM.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalRecord[key];
      }
    },
  };
}

const samplePayload = {
  run_id: "run_drill_1",
  title: "在职人数（按组织）",
  rows: [{ active_headcount: { value: 75 } }],
  columns: [
    {
      key: "organization_name",
      title: "组织",
      scalar: "string",
      role: "dimension",
      suppressible: false,
    },
    {
      key: "active_headcount",
      title: "在职人数",
      scalar: "number",
      role: "measure",
      suppressible: true,
    },
  ],
} as unknown as CrystalBoxPayload;

const pageOne: DrilldownPage = {
  run_id: "run_drill_1",
  title: "在职人数（按组织）",
  total_matched: 75,
  total_records: 75,
  measure: "active_headcount",
  measure_title: "在职人数",
  kind: "records",
  unique_entity: true,
  scope: "cell",
  coordinates: [{ key: "organization_name", title: "组织", value: "研发中心" }],
  clock_label: "2026-11",
  offset: 0,
  limit: 50,
  has_more: true,
  publication_version: "2026.11.01",
  columns: [
    { key: "employee_id", title: "员工编号", scalar: "string" },
    { key: "employee_name", title: "员工姓名", scalar: "string" },
  ],
  rows: [{ employee_id: "E001", employee_name: "张明" }],
};

const pageTwo: DrilldownPage = {
  ...pageOne,
  offset: 50,
  has_more: false,
  rows: [{ employee_id: "E051", employee_name: "李华" }],
};

describe("RecordsSheet 实名明细不进入 TanStack Query 缓存", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let RecordsSheet: typeof import("./RecordsSheet").RecordsSheet;

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") runLayoutEffect(effect, deps);
      },
    }));
    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ RecordsSheet } = await import("./RecordsSheet"));
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
  });

  afterAll(async () => {
    await dom.teardown();
  });

  test("queries 层不再导出 useInspectRecordsMutation", () => {
    expect("useInspectRecordsMutation" in exploreQueries).toBe(false);
    expect("useInspectRecordsMutation" in queriesBarrel).toBe(false);
    expect(typeof exploreQueries.fetchDrilldownRecords).toBe("function");
  });

  test("打开、翻页并关闭构成记录时，QueryCache 与 MutationCache 均为空且中止过期请求", async () => {
    const queryClient = new QueryClient();
    const signals: AbortSignal[] = [];
    const pending: Array<(page: DrilldownPage) => void> = [];
    const fetcher = mock(
      (_input: exploreQueries.InspectRecordsInput, signal?: AbortSignal) =>
        new Promise<DrilldownPage>((resolve) => {
          if (signal) signals.push(signal);
          pending.push(resolve);
        }),
    );

    const target = {
      payload: samplePayload,
      cell: { measure: "active_headcount", row: 0 },
    };

    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <RecordsSheet fetchRecords={fetcher} onClose={() => undefined} target={target} />
      </QueryClientProvider>,
    );

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    await rtl.act(async () => {
      pending[0]?.(pageOne);
    });
    expect(await view.findByText("张明")).toBeTruthy();

    // Verify neither QueryCache nor MutationCache holds any drilldown records.
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);

    // Trigger page 2, then close sheet before page 2 settles -> signal must be aborted and rows unmounted.
    rtl.fireEvent.click(view.getByRole("button", { name: "下一页" }));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(signals[1]?.aborted).toBe(false);

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <RecordsSheet fetchRecords={fetcher} onClose={() => undefined} target={null} />
      </QueryClientProvider>,
    );
    expect(signals[1]?.aborted).toBe(true);

    // Late resolution after abort/unmount is ignored and leaves caches untouched.
    await rtl.act(async () => {
      pending[1]?.(pageTwo);
    });
    expect(view.queryByText("张明")).toBeNull();
    expect(view.queryByText("李华")).toBeNull();
    expect(queryClient.getQueryCache().getAll()).toEqual([]);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
  });

  test("翻页期间键盘停在原来的按钮上，连按不会跳过一页，页码随结果更新", async () => {
    const offsets: (number | undefined)[] = [];
    const pages = Array.from({ length: 3 }, (_, at) => ({
      ...pageOne,
      total_matched: 150,
      offset: at * 50,
      limit: 50,
      has_more: at < 2,
    }));
    let settle = () => {};
    const view = rtl.render(
      <RecordsSheet
        fetchRecords={async ({ offset = 0 }) => {
          offsets.push(offset);
          if (offset) await new Promise<void>((done) => (settle = done));
          return pages[offset / 50]!;
        }}
        onClose={() => undefined}
        target={{
          payload: samplePayload,
          cell: { measure: "active_headcount", row: 0 },
        }}
      />,
    );
    await view.findByText("张明");
    const next = view.getByRole("button", { name: "下一页" });
    next.focus();
    rtl.fireEvent.click(next);
    rtl.fireEvent.click(next);
    expect(document.activeElement).toBe(next);
    await rtl.act(async () => settle());
    expect(offsets).toEqual([0, 50]);
    expect(document.activeElement).toBe(next);
    expect((view.getByLabelText("跳至页码") as HTMLInputElement).value).toBe("2");
  });

  test("搜索和排序等待响应时不把旧计数、旧行当成新结果，不能翻到旧查询的下一页", async () => {
    const pending: Array<(value: DrilldownPage) => void> = [];
    const requests: exploreQueries.InspectRecordsInput[] = [];
    const view = rtl.render(
      <RecordsSheet
        fetchRecords={async (input) => {
          requests.push(input);
          if (requests.length === 1) return pageOne;
          return new Promise((resolve) => pending.push(resolve));
        }}
        onClose={() => undefined}
        target={{ payload: samplePayload, cell: { measure: "active_headcount", row: 0 } }}
      />,
    );
    await view.findByText("张明");
    const sort = view.getByRole("button", { name: "员工姓名" });
    rtl.fireEvent.click(sort);
    expect(sort.closest("th")?.getAttribute("aria-sort")).toBeNull();
    expect(view.getByText("正在更新…")).toBeTruthy();
    rtl.fireEvent.click(view.getByRole("button", { name: "下一页" }));
    expect(requests).toHaveLength(2);
    await rtl.act(async () => pending.shift()?.(pageOne));
    expect(sort.closest("th")?.getAttribute("aria-sort")).toBe("ascending");

    const input = view.getByRole("searchbox", { name: "搜索明细" });
    input.focus();
    rtl.fireEvent.change(input, { target: { value: "李" } });
    await rtl.waitFor(() => expect(requests[2]?.search).toBe("李"));
    expect(view.getByText("正在更新…")).toBeTruthy();
    expect(view.queryByText(/匹配 75/)).toBeNull();
    expect(view.getByText("张明")).toBeTruthy();
    await rtl.act(async () =>
      pending.shift()?.({ ...pageOne, rows: pageTwo.rows, total_matched: 1, has_more: false }),
    );
    expect(view.getByText("匹配 1 条")).toBeTruthy();
    expect(view.getByText("共 75 条")).toBeTruthy();
    expect(view.queryByText("张明")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  test("同行切换指标立即清空实名行，分母和多期记录单独说明", async () => {
    let finish: (page: DrilldownPage) => void = () => {};
    const fetchRecords: typeof exploreQueries.fetchDrilldownRecords = async ({ measure }) =>
      measure === "active_headcount"
        ? pageOne
        : new Promise((resolve) => {
            finish = resolve;
          });
    const sheet = (measure: string) => (
      <RecordsSheet
        target={{ payload: samplePayload, cell: { measure, row: 0 } }}
        fetchRecords={fetchRecords}
        onClose={() => {}}
      />
    );
    const view = rtl.render(sheet("active_headcount"));
    await view.findByText("张明");
    view.rerender(sheet("retention"));
    expect(view.queryByText("张明")).toBeNull();
    await rtl.act(async () =>
      finish({ ...pageTwo, measure: "retention", kind: "denominator", unique_entity: false }),
    );
    await view.findByText("李华");
    expect(view.getByText("分母队列构成记录")).toBeTruthy();
    expect(view.getByText(/参与计算的原始记录/)).toBeTruthy();
  });

  test("读取失败可以重试同一页；没有权限时重试无用，只说明原因", async () => {
    const answers = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(pageOne),
      () => Promise.reject({ code: "PII_UNAUTHORIZED", message: "你没有查看实名明细的权限" }),
    ];
    const asked: exploreQueries.InspectRecordsInput[] = [];
    const target = {
      payload: samplePayload,
      cell: { measure: "active_headcount", row: 0 },
    };
    const view = rtl.render(
      <RecordsSheet
        fetchRecords={(input) => {
          asked.push(input);
          return answers.shift()!();
        }}
        onClose={() => undefined}
        target={target}
      />,
    );
    expect(await view.findByText("网络连接失败，请检查网络后重试")).toBeTruthy();
    await rtl.act(async () => {
      rtl.fireEvent.click(view.getByRole("button", { name: "重试" }));
    });
    expect(await view.findByText("张明")).toBeTruthy();
    expect(asked[1]).toEqual(asked[0]!);

    await rtl.act(async () => {
      rtl.fireEvent.click(view.getByRole("button", { name: "下一页" }));
    });
    expect(await view.findByText("你没有查看实名明细的权限")).toBeTruthy();
    expect(view.queryByRole("button", { name: "重试" })).toBeNull();
  });
});
