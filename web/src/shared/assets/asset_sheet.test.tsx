import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { resolve } from "node:path";
import type { Definition } from "@pa/kernel/protocol";
import type {
  CertificationEvidence,
  CertificationSource,
  MetricInspection,
  OfficialViewSummary,
} from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { cityDiff, countOf, ratioOf } from "../../../tests/definitions";
import { installHappyDom } from "../../../tests/happy_dom";
import { metricLineage, traceLineage } from "./lineage_model";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { AssetPage, UnitsNavigation } from "./units_model";

const TITLES: Record<string, string> = {
  headcount: "在职人数",
  leavers: "离职人数",
  turnover: "离职率",
};
const CALLS: Record<string, string[]> = { turnover: ["headcount", "leavers"] };
const VIEW = {
  id: "org_health",
  title: "组织健康度",
  description: "规模与流动",
  metrics: [
    { unit_id: "turnover", version: "1", params: { year: 2023 } },
    { unit_id: "headcount", version: "1" },
    { unit_id: "unseen_metric", version: "1" },
  ],
} as OfficialViewSummary;

const ORG_HEALTH: AssetPage = { kind: "view", id: VIEW.id, title: VIEW.title };
const TURNOVER: AssetPage = { kind: "metric", id: "turnover", version: "1", title: "离职率" };

const readingOf = (id: string): Definition =>
  CALLS[id]
    ? ratioOf(
        TITLES[id]!,
        CALLS[id].map((unit_id) => ({
          unit_id,
          title: TITLES[unit_id]!,
          reading: readingOf(unit_id),
        })),
      )
    : countOf(TITLES[id]!, "人员月快照");

/** What a test says of a metric beyond the plain official one. */
let extra: Partial<MetricInspection> = {};
const inspect = (id: string, version = "1"): MetricInspection => ({
  dimensions: [],
  metric: {
    id,
    version,
    title: TITLES[id]!,
    supports_group_by: false,
    params: [],
    output: "base",
    status: "certified",
    space: "certified",
  },
  reading: readingOf(id),
  sql: { blocks: [{ text: "SELECT COUNT(*) FROM staff;", sites: [{ step: "base" }] }] },
  recipe: {
    id,
    title: TITLES[id]!,
    version: "1",
    status: "certified",
    space: "certified",
    params: [],
    steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
    output: "base",
  },
  sources: ["staff"],
  calls: (CALLS[id] ?? []).map((unit_id) => ({
    unit_id,
    version: "1",
    title: TITLES[unit_id]!,
    sources: ["staff"],
  })),
  downstream: Object.keys(CALLS)
    .filter((metric) => CALLS[metric]!.includes(id))
    .map((metric) => ({
      id: metric,
      version: "1",
      title: TITLES[metric]!,
      supports_group_by: false,
      params: [],
      output: "base",
    })),
  official_views: [],
  boards: [],
  ...extra,
});

test("关系图保留直接读取和经指标读取的两条路径，按版本去重，隐藏不可见的来源", () => {
  const metric = inspect("turnover");
  const first = metric.calls[0]!;
  metric.calls.push(first, { ...first, version: "2", sources: ["hidden"] });
  const { columns, edges } = metricLineage(metric, [{ id: "staff", title: "人员月快照" }]);
  expect(columns.flat().map((n) => n.key)).toEqual([
    "source:staff",
    "metric:headcount@1",
    "metric:leavers@1",
    "metric:headcount@2",
    "metric:turnover@1",
  ]);
  expect(edges.filter((e) => e.from === "source:staff").map((e) => e.to)).toEqual([
    "metric:headcount@1",
    "metric:leavers@1",
    "metric:turnover@1",
  ]);
  expect(edges.filter((e) => e.to === "metric:turnover@1")).toHaveLength(4);
  expect(traceLineage("metric:headcount@1", edges)).toEqual(
    new Set(["source:staff", "metric:headcount@1", "metric:turnover@1"]),
  );
});

test("看板沿可见视图连接，没有视图时直连，追踪单一分支不带出相邻视图", () => {
  const inspection = inspect("turnover");
  inspection.official_views = [VIEW, { ...VIEW, id: "other", title: "另一视图" }];
  inspection.boards = [
    { id: "summary", title: "总览", official_views: [VIEW.id, VIEW.id, "hidden"] },
    { id: "direct", title: "报告", official_views: [] },
  ];
  const { edges } = metricLineage(inspection, []);
  expect(edges.filter((e) => e.to.startsWith("board:"))).toEqual([
    { from: "view:org_health", to: "board:summary" },
    { from: "metric:turnover@1", to: "board:direct" },
  ]);
  const trace = traceLineage("board:summary", edges);
  expect(trace.has("view:other")).toBe(false);
  expect(trace.has("board:direct")).toBe(false);
  expect(trace.has("metric:headcount@1")).toBe(true);
});

describe("字典详情抽屉", () => {
  const exploreFnPath = resolve(import.meta.dir, "../../functions/analysis.ts");
  const sessionFnPath = resolve(import.meta.dir, "../../functions/session.ts");
  let original: Record<string, unknown>;
  let originalSession: Record<string, unknown>;
  let role: "admin" | "user" = "user";
  let record: CertificationSource;
  /** Every version of a metric that was opened, in order. */
  let inspected: [string, string | undefined][] = [];
  let teardown: () => Promise<void>;
  let rtl: typeof import("@testing-library/react/pure");
  let AssetSheet: typeof import("./AssetSheet").AssetSheet;
  let agent: typeof import("#/shared/agent/copilot_context");
  let copilot: AgentCopilot;
  /** What the pages asked to be opened elsewhere: the action, then what it was given. */
  let left: unknown[][] = [];
  const navigation = {
    runUnit: (...given: unknown[]) => left.push(["runUnit", ...given]),
  } as unknown as UnitsNavigation;

  beforeAll(async () => {
    original = { ...(await import(exploreFnPath)) };
    mock.module(exploreFnPath, () => ({
      ...original,
      listOfficialViewsFn: async () => [VIEW],
      inspectMetricFn: async ({ data }: { data: { unit_id: string; version?: string } }) => {
        inspected.push([data.unit_id, data.version]);
        return inspect(data.unit_id, data.version);
      },
      listCertifiedUnitsFn: async () =>
        Object.entries(TITLES).map(([id, title]) => ({ id, title, version: "1" })),
      getOrgDirectoryFn: async () => ({
        organizations: ["Org A"],
        departments: [{ department_id: "d1", department_name: "销售部" }],
      }),
      listSourcesFn: async () => ({
        sources: [
          {
            id: "staff",
            title: "人员月快照",
            description: "每名在职正式员工每月一条记录。",
            watermark: "2026-11",
            time_grain: "month",
            k_anonymity: 5,
            safe_slice_dimensions: ["field_3"],
            columns: Array.from({ length: 12 }, (_, at) => ({
              name: `field_${at}`,
              ...(at === 4
                ? { description: "月末的任职状态", ordered_values: ["在职", "离职"] }
                : {}),
              title: `字段 ${at}`,
              scalar: "string",
            })),
            dimensions: [],
          },
        ],
      }),
      getCertificationRecordFn: async () => record,
    }));
    originalSession = { ...(await import(sessionFnPath)) };
    mock.module(sessionFnPath, () => ({
      ...originalSession,
      getSessionFn: async () => ({ principal: { role } }),
    }));
    teardown = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ AssetSheet } = await import("./AssetSheet"));
    agent = await import("#/shared/agent/copilot_context");
  });

  afterEach(() => {
    rtl.cleanup();
    extra = {};
    inspected = [];
    left = [];
    role = "user";
  });

  afterAll(async () => {
    mock.module(exploreFnPath, () => original);
    mock.module(sessionFnPath, () => originalSession);
    await teardown();
  });

  function Details({ root }: { root: AssetPage }) {
    copilot = agent.useAgentCopilot();
    const [open, setOpen] = useState(true);
    return open ? (
      <AssetSheet close={() => setOpen(false)} navigation={navigation} root={root} />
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
    const relationships = () => rtl.within(page.getByText("上下游").closest("section")!);
    return {
      page,
      relationships,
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
    const { page, relationships, heading, click } = await openDetails(ORG_HEALTH);
    expect(heading()).toBe("组织健康度");
    expect(page.getByText("规模与流动")).toBeTruthy();
    expect(page.queryByRole("button", { name: /^返回/ })).toBeNull();

    await click(page.getByRole("button", { name: "离职率" }));
    expect(heading()).toBe("离职率");
    expect(document.activeElement?.textContent).toBe("离职率");
    expect(relationships().getByRole("figure").textContent).not.toContain("v1");
    expect(page.queryByText("规模与流动")).toBeNull();

    await click(relationships().getByRole("button", { name: "离职人数" }));
    expect(heading()).toBe("离职人数");
    await click(page.getByRole("button", { name: "返回「离职率」" }));
    expect(heading()).toBe("离职率");
    await click(page.getByRole("button", { name: "返回「组织健康度」" }));
    expect(heading()).toBe("组织健康度");
  });

  test("新的一页从头读起，返回的页停在离开时的位置", async () => {
    const { page, relationships, click } = await openDetails(TURNOVER);
    const scroller = () => document.querySelector("[data-slot=scroll-area-viewport]")!;
    scroller().scrollTop = 120;
    await click(relationships().getByRole("button", { name: "离职人数" }));
    expect(scroller().scrollTop).toBe(0);
    await click(page.getByRole("button", { name: "返回「离职率」" }));
    expect(scroller().scrollTop).toBe(120);
  });

  test("翻回已经看过的页时退到那一页，不把路径越走越长", async () => {
    const { page, relationships, heading, click } = await openDetails(TURNOVER);
    await click(relationships().getByRole("button", { name: "离职人数" }));
    await click(relationships().getByRole("button", { name: "离职率" }));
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

  test("沿引用打开的是所引用的那个版本；不是最新版时写明，数据按最新版查看", async () => {
    extra = { derived_from: { id: "headcount", version: "0", title: "在职人数" } };
    const { page, relationships, click } = await openDetails({
      kind: "metric",
      id: "leavers",
      version: "1",
      title: "离职人数",
    });
    expect(page.queryByText(/^历史版本/)).toBeNull();
    expect(page.getByRole("button", { name: "查看数据" })).toBeTruthy();
    await click(rtl.within(page.getByText(/^基于/)).getByRole("button", { name: "在职人数" }));
    expect(page.getByText("历史版本 v0")).toBeTruthy();
    expect(relationships().getByRole("figure").textContent).toContain("v0");
    expect(relationships().getByRole("figure").textContent).not.toContain("v1");
    expect(page.getByRole("button", { name: "查看最新版数据" })).toBeTruthy();
    await click(relationships().getByRole("button", { name: "离职率" }));
    expect(inspected).toEqual([
      ["leavers", "1"],
      ["headcount", "0"],
      ["turnover", "1"],
    ]);
  });

  test("公式里引用的指标可以直接打开", async () => {
    const { heading, click } = await openDetails(TURNOVER);
    const formula = document.querySelector<HTMLElement>("[data-formula]")!;
    expect(formula.textContent).toBe("在职人数 ÷ 离职人数");
    await click(rtl.within(formula).getByRole("button", { name: "在职人数" }));
    expect(heading()).toBe("在职人数");
  });

  test("历史版本详情注册所读版本，查看数据打开最新版", async () => {
    const old: AssetPage = { kind: "metric", id: "headcount", version: "0", title: "在职人数" };
    const { page, click } = await openDetails(old);
    expect(copilot.page).toEqual({
      label: "指标「在职人数」",
      unit_id: "headcount",
      unit_version: "0",
    });
    await click(page.getByRole("button", { name: "查看最新版数据" }));
    expect(left).toEqual([["runUnit", "headcount"]]);
    await rtl.act(async () => copilot.openCopilot());
    expect(copilot.mentions).toMatchObject([{ kind: "metric", id: old.id, version: "0" }]);
    expect(copilot.page?.unit_version).toBe("0");
  });

  test("派生指标写明来源并能翻到原指标，与原指标的差异单列一节，上下游只列计算依赖", async () => {
    extra = {
      derived_from: { id: "headcount", version: "1", title: "在职人数" },
      diff: cityDiff(
        { id: "headcount", version: "1", title: "在职人数" },
        { id: "leavers", version: "1", title: "离职人数" },
        "上海",
      ),
    };
    const { page, relationships, heading, click } = await openDetails({
      kind: "metric",
      id: "leavers",
      title: "离职人数",
    });
    const section = page.getByText("与原指标的差异").closest("section")!;
    await click(rtl.within(section).getByRole("button", { name: /^定义改动/ }));
    expect(section.textContent).toContain("city = '上海'");
    expect(relationships().queryByRole("button", { name: "在职人数" })).toBeNull();
    const origin = page.getByText(/^基于/);
    expect(origin.textContent).toBe("基于「在职人数」派生");
    await click(rtl.within(origin).getByRole("button", { name: "在职人数" }));
    expect(heading()).toBe("在职人数");
  });

  test("字段目录只列名称与类型，收起说明时仍可按口径和排序值查找", async () => {
    const { page, click } = await openDetails({ kind: "source", id: "staff", title: "人员月快照" });
    const search = page.getByRole("searchbox", { name: "搜索字段" });
    expect(page.queryByText(/月末的任职状态/)).toBeNull();
    for (const keyword of ["任职", "在职"]) {
      await rtl.act(async () => {
        rtl.fireEvent.change(search, { target: { value: keyword } });
      });
      expect(page.getByText("字段 4")).toBeTruthy();
      expect(page.getByText("1 / 12 个")).toBeTruthy();
    }
    expect(page.getByText("取值含 在职")).toBeTruthy();
    await click(page.getByRole("button", { name: "显示说明" }));
    expect(page.getByText("月末的任职状态；在职 → 离职")).toBeTruthy();
    await click(page.getByRole("button", { name: "隐藏说明" }));
    expect(page.queryByText(/月末的任职状态/)).toBeNull();
    expect(page.getByText("1 / 12 个")).toBeTruthy();
  });

  test("数据源字段可按标识查找，Esc 清空时保留输入焦点与详情", async () => {
    const { page } = await openDetails({ kind: "source", id: "staff", title: "人员月快照" });
    const search = page.getByRole("searchbox", { name: "搜索字段" });
    search.focus();
    await rtl.act(async () => {
      rtl.fireEvent.change(search, { target: { value: "FIELD_11" } });
    });
    expect(page.getByText("字段 11")).toBeTruthy();
    expect(page.queryByText("字段 3")).toBeNull();
    expect(page.getByText("1 / 12 个")).toBeTruthy();
    await rtl.act(async () => {
      rtl.fireEvent.keyDown(search, { key: "Escape" });
    });
    expect(page.getByText("字段 3")).toBeTruthy();
    expect(document.activeElement).toBe(search);
    await rtl.act(async () => {
      rtl.fireEvent.keyDown(search, { key: "Escape" });
    });
    expect(page.queryByRole("dialog")).toBeNull();
  });

  test("部分数据源的截止时间未知时，逐一说明各来源的进度", async () => {
    extra = { sources: ["staff", "other"] };
    const { page, click } = await openDetails(TURNOVER);
    const data = page.getByText("数据与时间").closest("section")!;
    expect(data.textContent).toContain("人员月快照按月 · 截至2026年11月");
    expect(data.textContent).toContain("来源信息不可用，截止时间未知");
    expect(data.textContent).not.toContain("other");
    expect(data.textContent).not.toContain("少于 5 人");
    await click(rtl.within(data).getByText("人员月快照"));
    expect(page.getByText(/少于 5 人的分组自动隐藏/)).toBeTruthy();
    expect(page.getByText("字段 3拆分")).toBeTruthy();
  });

  test("页面不列校验用例，按需展开可核对的正式定义", async () => {
    const { page, click } = await openDetails(TURNOVER);
    const text = page.getByRole("dialog").textContent!;
    expect(text).not.toMatch(/校验用例|技术步骤/);
    expect(text).toContain("截至2026年11月");
    expect(document.querySelector("[data-step]")).toBeNull();
    await click(page.getByRole("button", { name: /完整定义/ }));
    expect(document.querySelector("[data-sql]")?.textContent).toContain(
      "SELECT COUNT(*) FROM staff;",
    );
    await click(page.getByRole("button", { name: "YAML" }));
    expect(document.querySelector("[data-step=base]")?.textContent).toContain("op: scan");
    expect(document.querySelector("pre[data-recipe]")?.textContent).toContain("id: turnover");
  });

  test("只有管理员能从官方指标的菜单查看认证记录，随语义包发布与没有留下记录的版本各自说明", async () => {
    const menu = async (page: Awaited<ReturnType<typeof openDetails>>) => {
      await page.click(page.page.getByRole("button", { name: "更多操作" }));
      return page.page.queryByRole("menuitem", { name: "查看认证记录" });
    };
    expect(
      (await openDetails(TURNOVER)).page.queryByRole("button", { name: "更多操作" }),
    ).toBeNull();
    rtl.cleanup();

    role = "admin";
    const opened = async (source: CertificationSource) => {
      record = source;
      const details = await openDetails(TURNOVER);
      await details.click((await menu(details))!);
      const { textContent } = details.page.getByRole("dialog", { name: "认证记录" });
      rtl.cleanup();
      return textContent!;
    };
    expect(await opened({ source: "package" })).toContain("该指标随语义包发布并由包回归套件校验");
    expect(await opened({ source: "certified" })).toContain("该版本未保存认证记录");

    const figure: CertificationEvidence["figure"] = {
      clock: { kind: "point", at: "2026-11" },
      params: {},
      column: "value",
      org_scope: { kind: "scoped", organizations: ["Org A"], department_ids: ["d1"] },
    };
    const text = await opened({
      source: "certified",
      record: {
        unit_id: "turnover",
        unit_version: "1",
        logic_digest: "digest",
        certified_by: "user_internal_id",
        certified_at: "2026-12-01T00:00:00Z",
        publication_version: "v1",
        org_scope: figure.org_scope,
        evidence: [
          { basis: "attested", figure, expect: 0.04, decimals: 3 },
          { basis: "snapshot", figure, value: 0.042137051 },
        ],
      },
    });
    expect(text).not.toContain("离职率 v1");
    expect(text).toContain("离职率4.0%外部核对，精确到 1 位小数2026年11月 · Org A、销售部");
    expect(text).toContain("离职率4.2137051%回归快照2026年11月 · Org A、销售部");
    expect(text).not.toContain("user_internal_id");
  });

  test("从视图打开指标仍显示定义中的业务参数", async () => {
    extra = {
      metric: {
        ...inspect("turnover").metric,
        params: [{ name: "year", title: "入职年份", type: "year", default: 2025 }],
      },
    };
    const { page, click } = await openDetails(ORG_HEALTH);
    await click(page.getByRole("button", { name: "离职率" }));
    const section = page.getByText("计算参数").closest("section")!;
    expect(section.textContent).toContain("入职年份2025");
    expect(section.textContent).not.toContain("2023");
  });

  test("可选分组只列当前可分组的字段，展开后显示业务名称", async () => {
    extra = {
      dimensions: [
        { key: "city", title: "城市", scalar: "string", groupable: true },
        { key: "note", title: "备注", scalar: "string", groupable: false },
      ],
    };
    const { page, click } = await openDetails(TURNOVER);
    expect(page.queryByText("城市")).toBeNull();
    await click(page.getByRole("button", { name: "查看可选分组（1）" }));
    expect(page.getByText("城市")).toBeTruthy();
    expect(page.queryByText("备注")).toBeNull();
  });

  test("固有粒度在计算方式中说明，分组不占用计算参数区", async () => {
    extra = {
      metric: {
        ...inspect("headcount").metric,
        supports_group_by: true,
        params: [],
      },
      fixed_dimensions: [{ key: "org_name", title: "组织", scalar: "string" }],
      dimensions: [
        { key: "org_name", title: "组织", scalar: "string", groupable: true },
        { key: "city", title: "城市", scalar: "string", groupable: true },
        { key: "fte", title: "全职当量", scalar: "number", groupable: false },
      ],
    };
    const { page } = await openDetails({ kind: "metric", id: "headcount", title: "在职人数" });
    expect(page.queryByText("拆分与参数")).toBeNull();
    expect(page.queryByText("计算参数")).toBeNull();
    expect(page.getByText("计算方式").closest("section")!.textContent).toContain("按组织分别计算");
  });

  test("数据源详情页在元信息上方展示数据源说明", async () => {
    const { page } = await openDetails({ kind: "source", id: "staff", title: "人员月快照" });
    expect(page.getByText("每名在职正式员工每月一条记录。")).toBeTruthy();
  });
});
