import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { UNTOLD } from "../../../tests/definitions";
import { installHappyDom } from "../../../tests/happy_dom";
import { AppClientError } from "#/lib/errors";
import { queryKeys } from "#/queries";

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

describe("ExhibitCard 只读简报", () => {
  const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
  let originalStudioExports: Record<string, unknown>;
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let ExhibitCard: typeof import("./ExhibitCard").ExhibitCard;
  let fetchCard: () => Promise<{ payload: CrystalBoxPayload; stale: boolean }>;

  beforeAll(async () => {
    originalStudioExports = { ...(await import(studioFnPath)) };
    fetchCard = async () => ({ payload: CARD_PAYLOAD, stale: false });

    mock.module(studioFnPath, () => ({
      ...originalStudioExports,
      getShownCardFn: () => fetchCard(),
    }));

    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ ExhibitCard } = await import("./ExhibitCard"));
  });

  afterEach(() => {
    rtl.cleanup();
    fetchCard = async () => ({ payload: CARD_PAYLOAD, stale: false });
  });

  afterAll(async () => {
    mock.module(studioFnPath, () => originalStudioExports);
    await teardown();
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
    await press("在探索中打开");
    expect(view.queryByRole("dialog")).toBeNull();
    await press("调整");
    expect(inspect.mock.calls).toEqual(
      Array(2).fill([run_id, { payload: CARD_PAYLOAD, drillPath: [] }]),
    );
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

    // 1. 首次加载展示卡片内容
    expect(await view.findByText(/机密事业部/)).toBeTruthy();

    // 2. 模拟远端权限回收后 refetch 返回 403（保留旧 data 的场景）
    fetchCard = async () => {
      throw new AppClientError({ code: "FORBIDDEN", message: "无权查看该卡片数据" }, 403);
    };
    await rtl.act(async () => {
      await client.refetchQueries({ queryKey: queryKeys.shownCards.detail(CARD_PAYLOAD.run_id) });
    });

    // 3. 即使缓存中仍有旧 data，ExhibitCard 必须优先渲染 LoadFailure 且完全隐藏旧内容
    expect(await view.findByText("无权查看该卡片数据")).toBeTruthy();
    expect(view.queryByText(/机密事业部/)).toBeNull();
  });
});
