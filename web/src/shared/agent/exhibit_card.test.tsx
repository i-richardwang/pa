// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import * as rtl from "../../../tests/query_dom";
import { resolve } from "node:path";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { DrilldownPage, RecordCell } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UNTOLD } from "../../../tests/definitions";
import { AppClientError } from "#/lib/errors";
import { queryKeys } from "#/queries";
import type { BriefHost } from "./brief_host";

const CARD_PAYLOAD: CrystalBoxPayload = {
  run_id: "run_sensitive_1",
  title: "各部门在职人数",
  publication_version: "v1",
  view_spec: {
    id: "view_00000001",
    title: "各部门在职人数",
    space: "official",
    presentation: { default_view: "table" },
    metrics: [{ unit_id: "active_headcount", version: "1" }],
  },
  trust_badge: "certified",
  clock: { kind: "latest" },
  reading: UNTOLD,
  effective_watermarks: {},
  columns: [
    {
      key: "organization_name",
      title: "事业部",
      role: "dimension",
      scalar: "string",
      suppressible: false,
    },
    {
      key: "active_headcount",
      title: "在职人数",
      role: "measure",
      scalar: "number",
      suppressible: false,
    },
  ],
  rows: [
    {
      organization_name: { value: "机密事业部", suppressed: false },
      active_headcount: { value: 42, suppressed: false },
    },
  ],
  meta: {
    vintage: "v1",
    clock_points: ["2026-11"],
    effective_watermarks: {},
    suppressed_cell_count: 0,
  },
  run_facts: {
    bound_params: {},
    clock_points: ["2026-11"],
    watermarks: [],
    view_filters: [],
    gates: [],
  },
} as unknown as CrystalBoxPayload;

const records = { measure: "active_headcount", row: 0, kind: "people" as const };

const withList: CrystalBoxPayload = {
  ...CARD_PAYLOAD,
  columns: CARD_PAYLOAD.columns.map((c) =>
    c.key === records.measure
      ? {
          ...c,
          drilldown: { kind: "people", dimensions: ["organization_name"] },
        }
      : c,
  ),
};

const recordPage: DrilldownPage = {
  run_id: withList.run_id,
  title: withList.title,
  total_matched: 1,
  total_records: 1,
  measure: records.measure,
  measure_title: "在职人数",
  kind: "people",
  unique_entity: true,
  scope: "cell",
  coordinates: [{ key: "organization_name", title: "事业部", value: "机密事业部" }],
  offset: 0,
  limit: 50,
  has_more: false,
  publication_version: "v1",
  columns: [
    { key: "employee_name", title: "姓名", scalar: "string", recommended: true },
    { key: "employee_id", title: "编号", scalar: "string" },
  ],
  rows: [{ employee_id: "E009", employee_name: "示例员工" }],
};

describe("ExhibitCard 只读简报", () => {
  const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
  let originalExploreExports: Record<string, unknown>;
  let ExhibitCard: typeof import("./ExhibitCard").ExhibitCard;
  const inspectRecords = mock(
    async (_request: { data: unknown; signal: AbortSignal }) => recordPage,
  );
  let fetchCard: () => Promise<{ payload: CrystalBoxPayload; stale: boolean }>;

  beforeAll(async () => {
    originalExploreExports = { ...(await import(exploreFnPath)) };
    fetchCard = async () => ({ payload: CARD_PAYLOAD, stale: false });

    mock.module(exploreFnPath, () => ({
      ...originalExploreExports,
      getShownCardFn: () => fetchCard(),
      inspectRecordsFn: inspectRecords,
    }));

    ({ ExhibitCard } = await import("./ExhibitCard"));
  });

  afterEach(() => {
    inspectRecords.mockClear();
    fetchCard = async () => ({ payload: CARD_PAYLOAD, stale: false });
  });

  afterAll(() => {
    mock.module(exploreFnPath, () => originalExploreExports);
  });

  test("嵌入和放大都只读取当次结果，调整才交给探索", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const inspect = mock(() => {});
    const { run_id, title, trust_badge, rows } = CARD_PAYLOAD;
    const { baseElement } = rtl.render(
      <QueryClientProvider client={client}>
        <ExhibitCard
          card={{ run_id, title, trust_badge, row_count: rows.length }}
          host={{ inspect, navigate: () => {} }}
        />
      </QueryClientProvider>,
    );
    const view = rtl.within(baseElement);
    const press = (name: string) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("button", { name }));
      });
    await view.findByText("机密事业部");
    for (const expanded of [false, true]) {
      if (expanded) await press(`放大查看：${title}`);
      expect(view.queryByRole("region", { name: "查询控件" })).toBeNull();
      expect(
        view.queryByRole("button", { name: /调整查询|对比官方指标|选择指标绘图|归因拆解/ }),
      ).toBeNull();
      rtl.fireEvent.click(view.getByText("机密事业部"));
      expect(inspect).not.toHaveBeenCalled();
      expect(
        client
          .getQueryCache()
          .getAll()
          .map((q) => q.queryKey),
      ).toEqual([queryKeys.shownCards.detail(run_id)]);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
    }
    const preview = rtl.within(view.getByRole("dialog"));
    await rtl.act(async () => {
      rtl.fireEvent.click(preview.getByRole("button", { name: "在探索中打开" }));
    });
    expect(view.queryByRole("dialog")).toBeNull();
    await press("在探索中打开");
    expect(inspect.mock.calls).toEqual(Array(2).fill([run_id]));
  });

  test("看板旁只按用户选择收合，探索旁只自动收合同一次运行，标题保留焦点", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const { run_id, title, trust_badge, rows } = CARD_PAYLOAD;
    const card = { run_id, title, trust_badge, row_count: rows.length };
    const beside = (adjacent: Partial<BriefHost>) => (
      <QueryClientProvider client={client}>
        <ExhibitCard card={card} host={{ inspect: () => {}, navigate: () => {}, ...adjacent }} />
      </QueryClientProvider>
    );
    const view = rtl.render(beside({ adjacentBoard: "b1" }));
    const original = await view.findByText("机密事业部");
    const trigger = view.getByRole("button", { name: `收起卡片：${title}` });
    const toggle = (button: HTMLElement) =>
      rtl.act(async () => {
        button.focus();
        rtl.fireEvent.click(button);
      });
    await toggle(trigger);
    expect(document.activeElement === trigger).toBe(true);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(original.closest("[hidden]")).not.toBeNull();
    expect(view.container.querySelector("[data-exhibit-slice]")?.textContent).toContain("按事业部");
    for (const adjacent of [{ adjacentBoard: "b2" }, {}, { adjacentRun: "other" }]) {
      view.rerender(beside(adjacent));
      expect(original.closest("[hidden]")).toBeNull();
      expect(view.queryByText("已在左侧打开")).toBeNull();
    }
    view.rerender(beside({ adjacentRun: run_id }));
    const match = view.getByRole("button", { name: /已在左侧打开/ });
    expect(original.closest("[hidden]")).not.toBeNull();
    await toggle(match);
    expect(document.activeElement === match).toBe(true);
    expect(match.getAttribute("aria-expanded")).toBe("true");
    expect(original.closest("[hidden]")).toBeNull();
    expect(view.getByText("机密事业部") === original).toBe(true);
    expect(view.container.querySelectorAll("header h3")).toHaveLength(1);

    await toggle(match);
    await rtl.act(async () => {
      client.setQueryData(queryKeys.shownCards.detail(run_id), {
        payload: CARD_PAYLOAD,
        stale: true,
      });
    });
    await view.findByText("查看最新结果");
    expect(view.queryByRole("button", { name: /已在左侧打开/ })).toBeNull();
    expect(original.closest("[hidden]")).toBeNull();
  });

  test("窄卡只留放大和卡片操作，查看待确认提案不另存，退出全屏后焦点交给提案", async () => {
    const client = new QueryClient();
    const { run_id, title, trust_badge, rows } = CARD_PAYLOAD;
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class extends original {
      constructor(callback: ResizeObserverCallback) {
        super(callback);
        this.observe = (node) => {
          if (!node.matches('[data-slot="exhibit-body"]')) return;
          Object.defineProperty(node, "clientWidth", { configurable: true, value: 320 });
          callback([], this);
        };
      }
    };
    try {
      const proposal = document.createElement("section");
      proposal.tabIndex = -1;
      const review = mock(() => proposal.focus());
      const view = rtl.render(
        <QueryClientProvider client={client}>
          <ExhibitCard
            grouped
            card={{ run_id, title, trust_badge, row_count: rows.length }}
            host={{ inspect: () => {}, navigate: () => {}, adjacentRun: run_id }}
            onReviewProposal={review}
          />
        </QueryClientProvider>,
      );
      view.container.append(proposal);
      await view.findByText("机密事业部");
      const header = rtl.within(view.container.querySelector("header")!);
      expect(header.getAllByRole("button")).toHaveLength(2);
      const zoom = header.getByRole("button", { name: `放大查看：${title}` });
      const click = (node: HTMLElement) =>
        rtl.act(async () => {
          rtl.fireEvent.click(node);
        });
      await click(header.getByRole("button", { name: "卡片操作" }));
      await click(view.getByRole("menuitem", { name: /口径|运行依据/ }));
      await click(view.getByRole("button", { name: "返回卡片操作" }));
      for (const name of ["另存为视图", "添加到看板", "复制表格", "在探索中打开"])
        expect(view.getByRole("menuitem", { name })).toBeTruthy();
      await click(view.getByRole("menuitem", { name: "查看待确认提案" }));
      expect(review).toHaveBeenCalledTimes(1);
      zoom.focus();
      await click(zoom);
      await click(view.getByRole("button", { name: "保存这张卡片" }));
      await click(view.getByRole("menuitem", { name: "查看待确认提案" }));
      expect(view.queryByRole("dialog")).toBeNull();
      expect(review).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(proposal);
      expect(client.getMutationCache().getAll()).toHaveLength(0);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  function exhibit(client: QueryClient, cells?: RecordCell[], adjacentRecords?: RecordCell[]) {
    const { run_id, title, trust_badge, rows } = withList;
    return (
      <QueryClientProvider client={client}>
        <ExhibitCard
          card={{ run_id, title, trust_badge, row_count: rows.length, records: cells }}
          host={{
            inspect: () => {},
            navigate: () => {},
            ...(adjacentRecords
              ? { adjacentRun: run_id, adjacentRecords }
              : { adjacentBoard: "b1" }),
          }}
        />
      </QueryClientProvider>
    );
  }

  test("相邻的汇总不能代替名单，完整展示同一答案后侧栏才收起并释放明细", async () => {
    fetchCard = async () => ({ payload: withList, stale: false });
    const client = new QueryClient();
    const view = rtl.render(exhibit(client, [records], []));
    await view.findByText("示例员工");
    view.rerender(exhibit(client, [records], [{ ...records, kind: "records" }]));
    expect(view.getByText("示例员工")).toBeTruthy();
    view.rerender(exhibit(client, [records], [records]));
    expect(view.queryByText("示例员工")).toBeNull();
    expect(inspectRecords.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(inspectRecords).toHaveBeenCalledTimes(1);
  });

  test("放大保留同一份名单，点对应的数字定位原名单，收起后重新按权限读取", async () => {
    fetchCard = async () => ({ payload: withList, stale: false });
    const view = rtl.render(exhibit(new QueryClient(), [records]));
    const row = await view.findByText("示例员工");
    const click = (el: Element) =>
      rtl.act(async () => {
        rtl.fireEvent.click(el);
      });
    await click(view.getByRole("button", { name: /放大查看/ }));
    const dialog = await view.findByRole("dialog", { name: /全屏预览/ });
    expect(dialog.contains(row)).toBe(true);
    const cell = dialog.querySelector("[data-drilldown-cell]")!;
    await click(cell);
    expect(document.activeElement).toBe(view.getByRole("region", { name: "人员名单" }));
    expect(inspectRecords).toHaveBeenCalledTimes(1);
    await click(view.getByRole("button", { name: "收起人员名单" }));
    await click(cell);
    await view.findByText("示例员工");
    expect(inspectRecords).toHaveBeenCalledTimes(2);
    expect(view.queryByRole("dialog", { name: "人员名单" })).toBeNull();
  });

  test("多指标卡内的名单只接管自己的读数，另一个读数仍可临时下钻", async () => {
    const payload = {
      ...withList,
      columns: [...withList.columns, { ...withList.columns[1]!, key: "joined", title: "入职人数" }],
      rows: [{ ...withList.rows[0], joined: { value: 7 } }],
    };
    fetchCard = async () => ({ payload, stale: false });
    const view = rtl.render(exhibit(new QueryClient(), [records]));
    await view.findByText("示例员工");
    const [first, second] = view.container.querySelectorAll("[data-drilldown-cell]");
    await rtl.act(async () => {
      rtl.fireEvent.click(first!);
    });
    expect(inspectRecords).toHaveBeenCalledTimes(1);
    await rtl.act(async () => {
      rtl.fireEvent.click(second!);
    });
    expect(await view.findByRole("dialog", { name: "人员名单" })).toBeTruthy();
    expect(inspectRecords.mock.calls.map(([req]) => (req.data as RecordCell).measure)).toEqual([
      records.measure,
      "joined",
    ]);
  });

  test("重开时只剩构成记录权限，不能用它代替原来的人员名单", async () => {
    fetchCard = async () => ({
      payload: {
        ...withList,
        columns: withList.columns.map((c) =>
          c.drilldown ? { ...c, drilldown: { ...c.drilldown, kind: "records" } } : c,
        ),
      },
      stale: false,
    });
    const view = rtl.render(exhibit(new QueryClient(), [{ ...records, kind: "people" }]));
    await view.findByText(/当前可查的记录类型与原请求不符/);
    expect(inspectRecords).not.toHaveBeenCalled();
  });

  test("明确要求名单时直接展示推荐字段，收起即释放，展开重查，撤权后恢复汇总", async () => {
    fetchCard = async () => ({ payload: withList, stale: false });
    const client = new QueryClient();
    const view = rtl.render(exhibit(client, [records]));
    await view.findByText("示例员工");
    expect(view.queryByRole("button", { name: /收起卡片/ })).toBeNull();
    expect(view.getByRole("region", { name: "人员名单" })).toBeTruthy();
    expect(view.queryByRole("dialog")).toBeNull();
    expect(view.queryByText("E009")).toBeNull();
    expect(inspectRecords).toHaveBeenCalledTimes(1);
    const request = inspectRecords.mock.calls[0]![0];
    expect(request.data).toMatchObject({ run_id: withList.run_id, ...records, offset: 0 });
    expect(
      JSON.stringify(client.getQueryData(queryKeys.shownCards.detail(withList.run_id))),
    ).not.toContain("示例员工");
    expect(client.getQueryCache().getAll()).toHaveLength(1);
    expect(client.getMutationCache().getAll()).toHaveLength(0);

    const press = (name: string) =>
      rtl.act(async () => {
        rtl.fireEvent.click(view.getByRole("button", { name }));
      });
    await press("调整字段");
    const popup = await view.findByRole("dialog", { name: "显示字段" });
    rtl.fireEvent.click(rtl.within(popup).getByRole("checkbox", { name: "编号" }));
    expect(view.getByText("E009")).toBeTruthy();
    await press("恢复默认");
    expect(view.queryByText("E009")).toBeNull();
    expect(inspectRecords).toHaveBeenCalledTimes(1);
    await press("调整字段");
    await press("收起人员名单");
    expect(request.signal.aborted).toBe(true);
    expect(view.queryByText("示例员工")).toBeNull();
    await press("展开人员名单");
    await view.findByText("示例员工");
    expect(inspectRecords).toHaveBeenCalledTimes(2);

    const blocked: CrystalBoxPayload = {
      ...CARD_PAYLOAD,
      columns: CARD_PAYLOAD.columns.map((c) =>
        c.role === "measure" ? { ...c, records_unavailable: "permission" } : c,
      ),
    };
    fetchCard = async () => ({ payload: { ...blocked, stale: true }, stale: true });
    await rtl.act(async () => {
      await client.refetchQueries({ queryKey: queryKeys.shownCards.detail(withList.run_id) });
    });
    await view.findByText("当前权限仅支持汇总分析。");
    expect(view.getByText("查看最新结果")).toBeTruthy();
    expect(view.queryByText("示例员工")).toBeNull();
    expect(inspectRecords).toHaveBeenCalledTimes(2);
  });

  test("同一卡片的名单独立折叠，受限读数只说明原因且不查明细", async () => {
    const second = { measure: "joined", row: 0, kind: "people" as const };
    const blocked = { measure: "high", row: 0, kind: "people" as const };
    const payload: CrystalBoxPayload = {
      ...withList,
      view_spec: {
        ...withList.view_spec,
        org_scope: [{ kind: "scoped", organizations: ["研发中心"] }],
        filters: [{ column: "organization_name", op: "eq", value: "产品部" }],
      },
      columns: [
        ...withList.columns,
        { ...withList.columns[1]!, key: second.measure, title: "入职人数" },
        {
          ...CARD_PAYLOAD.columns[1]!,
          key: blocked.measure,
          title: "高绩效人数",
          records_unavailable: "permission",
        },
      ],
      rows: [{ ...withList.rows[0], joined: { value: 7 }, high: { value: 3 } }],
    };
    fetchCard = async () => ({ payload, stale: false });
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(queryKeys.shownCards.detail(withList.run_id), {
      payload: withList,
      stale: false,
    });
    const view = rtl.render(exhibit(client));
    expect(inspectRecords).not.toHaveBeenCalled();
    view.rerender(exhibit(client, [records]));
    await view.findByText("示例员工");
    await rtl.act(async () => {
      rtl.fireEvent.click(view.getByRole("button", { name: "收起人员名单" }));
    });
    view.rerender(exhibit(client, [records, second, blocked]));
    await view.findByText("当前权限仅支持汇总分析。");
    expect(view.getAllByLabelText("生效条件")).toHaveLength(1);
    expect(view.getByLabelText("生效条件").textContent).toContain("研发中心");
    expect(view.getByLabelText("生效条件").textContent).toContain("产品部");
    await view.findByText("示例员工");
    expect(inspectRecords.mock.calls.map(([req]) => (req.data as RecordCell).measure)).toEqual([
      "active_headcount",
      "joined",
    ]);
    const first = view.getByRole("region", { name: /人员名单.*在职人数/ });
    const next = view.getByRole("region", { name: /人员名单.*入职人数/ });
    expect(rtl.within(first).queryByText("示例员工")).toBeNull();
    expect(rtl.within(next).getByText("示例员工")).toBeTruthy();
    expect(inspectRecords.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(inspectRecords.mock.calls[1]![0].signal.aborted).toBe(false);
    await rtl.act(async () => {
      rtl.fireEvent.click(rtl.within(first).getByRole("button", { name: /展开人员名单/ }));
    });
    await rtl.within(first).findByText("示例员工");
    expect(view.getAllByText("示例员工")).toHaveLength(2);
  });

  test("重开历史名单先按当前身份读取，旧版或受保护的读数不触发逐人请求", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    client.setQueryData(queryKeys.shownCards.detail(withList.run_id), {
      payload: withList,
      stale: false,
    });
    fetchCard = async () => ({ payload: withList, stale: true });
    const view = rtl.render(exhibit(client, [records]));
    await view.findByText("查看最新结果");
    expect(inspectRecords).not.toHaveBeenCalled();
    fetchCard = async () => ({
      payload: {
        ...withList,
        rows: [{ ...withList.rows[0], active_headcount: { value: null, suppressed: true } }],
      },
      stale: false,
    });
    await rtl.act(async () => {
      await client.refetchQueries({ queryKey: queryKeys.shownCards.detail(withList.run_id) });
    });
    await view.findByText("样本受隐私保护，无法查看明细。");
    expect(inspectRecords).not.toHaveBeenCalled();
  });

  test("已有 data 的卡片在重拉返回 403 后立即隐藏旧卡片内容并展示错误", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { baseElement } = rtl.render(
      <QueryClientProvider client={client}>
        <ExhibitCard
          card={{
            run_id: CARD_PAYLOAD.run_id,
            title: CARD_PAYLOAD.title,
            trust_badge: CARD_PAYLOAD.trust_badge,
            row_count: CARD_PAYLOAD.rows.length,
          }}
          host={{ inspect: () => {}, navigate: () => {} }}
        />
      </QueryClientProvider>,
    );
    const view = rtl.within(baseElement);

    // 定位答案时卡片可能仍在读取，加载和报错都不应丢失焦点。
    const card = view.getByRole("region", { name: `卡片 · ${CARD_PAYLOAD.title}` });
    card.focus();
    expect(await view.findByText(/机密事业部/)).toBeTruthy();
    expect(document.activeElement).toBe(card);

    // 模拟远端权限回收后 refetch 返回 403（保留旧 data 的场景）
    fetchCard = async () => {
      throw new AppClientError({ code: "FORBIDDEN", message: "无权查看该卡片数据" }, 403);
    };
    await rtl.act(async () => {
      await client.refetchQueries({ queryKey: queryKeys.shownCards.detail(CARD_PAYLOAD.run_id) });
    });

    // 即使缓存中仍有旧 data，ExhibitCard 必须优先渲染 LoadFailure 且完全隐藏旧内容
    expect(await view.findByText("无权查看该卡片数据")).toBeTruthy();
    expect(document.activeElement).toBe(card);
    expect(view.queryByText(/机密事业部/)).toBeNull();
  });
});
