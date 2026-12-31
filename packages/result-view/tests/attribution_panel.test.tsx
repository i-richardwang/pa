// @vitest-environment happy-dom
import { describe, expect, test } from "bun:test";
import { act, cleanup, render, renderHtml } from "./_dom.ts";
import {
  type AttributionDimension,
  attributionCalculation,
  type AttributionPayload,
  AttributionPayloadSchema,
  type CrystalBoxPayload,
  PROTECTED_REASON,
} from "@pa/kernel/protocol";
import { AttributionCard } from "../src/components/AttributionCard.tsx";
import { AttributionPanel } from "../src/components/AttributionPanel.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
  asChart,
  button,
  click,
  deferred,
  dimensions as catalog,
  exact,
  labelled,
  openMenu,
  recorder,
  pickMeasure,
  pointCard,
  headcountPair,
  ratePair,
  presentation,
  regroupable as original,
  trend,
} from "./_card.ts";

const regroupable = structuredClone(original);
for (const c of regroupable.columns)
  if (c.role === "measure")
    c.attribution = {
      kind: c.key === "headcount" ? "additive_signed" : "weighted_ratio",
      default_dimension: "org_name",
    };
const org = { key: "org_name", title: "组织" };
const job = { key: "job_family", title: "岗位序列" };
const protectedDim = {
  key: "job_level",
  title: "职级",
  status: "protected",
  reason: PROTECTED_REASON,
} as const;
const counts = {
  ...org,
  status: "explained",
  kind: "additive_change",
  positive_total: 300,
  negative_total: -200,
  slices: [
    {
      key: "Org A",
      status: "active",
      current: 1400,
      reference: 1200,
      contribution: 200,
      share: null,
    },
    {
      key: "Org B",
      status: "active",
      current: 600,
      reference: 750,
      contribution: -150,
      share: null,
    },
    { key: "Org C", status: "new", current: 100, reference: null, contribution: 100, share: null },
    { key: null, status: "vanished", current: null, reference: 50, contribution: -50, share: null },
  ],
} satisfies AttributionDimension;
const headcount: AttributionPayload = {
  run_id: "attr_headcount",
  calculation: attributionCalculation(false, true),
  base_run_id: "run-1",
  mode: "change",
  comparison_kind: "time",
  comparison_label: "同比",
  title: "在职人数 · 归因拆解",
  trust_badge: "certified",
  publication_version: "v1",
  measure: {
    default_dimension: "org_name",
    key: "headcount",
    title: "在职人数",
    quantity: "stock",
  },
  measures: [
    { default_dimension: "org_name", key: "headcount", title: "在职人数" },
    { default_dimension: "org_name", key: "leave_rate", title: "离职率" },
  ],
  current_label: "2026-11",
  reference_label: "2025-11",
  current_total: 2100,
  reference_total: 2000,
  delta: 100,
  available_dimensions: [org, job, { key: "job_level", title: "职级" }],
  dimensions: [counts],
  scope_note: "拆解当前筛选范围的全部分组",
};
const weighted = {
  ...org,
  status: "explained",
  kind: "weighted_change",
  rate_effect_total: 0,
  mix_effect_total: 0.04,
  midpoint: 0.15,
  positive_total: 0.04,
  negative_total: 0,
  denominator_title: "月均在职人数",
  slices: [
    {
      key: "A",
      status: "active",
      current: 0.05,
      reference: 0.05,
      contribution: 0.02,
      share: 0.5,
      rate_effect: 0,
      mix_effect: 0.02,
      weight: 0.4,
      reference_weight: 0.6,
    },
    {
      key: "B",
      status: "active",
      current: 0.25,
      reference: 0.25,
      contribution: 0.02,
      share: 0.5,
      rate_effect: 0,
      mix_effect: 0.02,
      weight: 0.6,
      reference_weight: 0.4,
    },
  ],
} satisfies AttributionDimension;
const leaveRate: AttributionPayload = {
  ...headcount,
  run_id: "attr_rate",
  calculation: attributionCalculation(true, true),
  measure: { default_dimension: "org_name", key: "leave_rate", title: "离职率", quantity: "rate" },
  current_total: 0.17,
  reference_total: 0.13,
  delta: 0.04,
  dimensions: [weighted],
};
const deviations: AttributionPayload = {
  ...leaveRate,
  mode: "structure",
  calculation: attributionCalculation(true, false),
  reference_total: undefined,
  reference_label: undefined,
  comparison_kind: undefined,
  comparison_label: undefined,
  delta: undefined,
  dimensions: [
    {
      ...org,
      status: "explained",
      kind: "weighted_deviation",
      denominator_title: "月均在职人数",
      slices: [
        { key: "A", current: 0.05, gap: -0.12, weight: 0.4, deviation: -0.048 },
        { key: "B", current: 0.25, gap: 0.08, weight: 0.6, deviation: 0.048 },
      ],
    },
  ],
};
const slice = (scope: ParentNode, label: string) => ({
  cells: scope.querySelector(`[data-slice="${label}"]`)!.textContent!,
});
describe("归因面板", () => {
  test("协议按结果种类限定字段，单期加权偏离不携带分子占比", () => {
    for (const payload of [headcount, leaveRate, deviations])
      AttributionPayloadSchema.parse(payload);
    const illegal = structuredClone(deviations);
    Object.assign(illegal.dimensions[0]!, { share: 0.5 });
    expect(AttributionPayloadSchema.safeParse(illegal).success).toBe(false);
    const { container } = render(<AttributionPanel attribution={deviations} />);
    expect(container.textContent).toContain("不代表移除该组后的直接变化");
    expect(container.textContent).not.toContain("占总量");
    expect(Array.from(container.querySelectorAll("th")).map((c) => c.textContent)).toEqual([
      "组织",
      "",
      "加权偏离",
      "本组数值",
      "体量占比",
    ]);
  });
  test("归因标题只省去完全相同的指标名，自定义标题仍需指明指标", () => {
    const { container, rerender } = render(<AttributionCard attribution={headcount} host={{}} />);
    expect(container.textContent?.match(/在职人数/g)).toHaveLength(1);
    rerender(
      <AttributionCard attribution={{ ...headcount, title: "组织变化 · 归因拆解" }} host={{}} />,
    );
    expect(container.textContent).toContain("在职人数");
  });

  test("双向抵消展示正负合计，非时间对照不用新增消失", () => {
    const { container, rerender } = render(<AttributionPanel attribution={headcount} />);
    expect(container.textContent).toContain("增加合计 +300");
    expect(container.textContent).toContain("减少合计 −200");
    expect(container.textContent).toContain("净变化 +100");
    expect(container.textContent).not.toContain("占总变化");
    expect(container.textContent).toContain("新增");
    expect(container.querySelectorAll("[data-bar]").length).toBe(4);
    rerender(
      <AttributionPanel
        attribution={{
          ...headcount,
          run_id: "attr_peer",
          comparison_kind: "group",
          comparison_label: "群体差异",
        }}
      />,
    );
    expect(container.textContent).toContain("仅当前有");
    expect(container.textContent).toContain("仅对照有");
    expect(container.textContent).not.toContain("新增");
  });
  test("纯结构变化先显示合计，再展开两侧体量与真实中点", async () => {
    const { container } = render(<AttributionCard attribution={leaveRate} host={{}} />);
    expect(container.textContent).toContain("同比");
    expect(container.textContent).toContain("自身贡献合计");
    expect(container.textContent).toContain("构成贡献合计");
    expect(container.textContent).toContain("来自体量构成");
    expect(container.textContent).toContain("占总变化");
    expect(container.textContent).toContain("拆解当前筛选范围的全部分组");
    expect(container.textContent).not.toContain("整体中点");
    await click(button(container, "怎么算的"));
    expect(container.textContent).toContain("整体中点 15.0%");
    expect(slice(container, "A").cells).toContain("60.0% → 40.0%");
  });
  test("单维响应整份替换，扫描线索本地切换，未守恒和隐私状态没有贡献表", async () => {
    const calls: unknown[] = [];
    const lost = { ...job, status: "unconserved" as const, reason: "存在跨组重复" };
    const { container } = render(
      <AttributionPanel
        attribution={headcount}
        explain={async (input) => {
          calls.push(input);
          return input.measure === "leave_rate"
            ? leaveRate
            : {
                ...headcount,
                ...(!input.dimensions && { scanned: true as const }),
                dimensions: input.dimensions
                  ? [input.dimensions[0] === job.key ? lost : counts]
                  : [counts, lost, protectedDim],
              };
        }}
      />,
    );
    const select = async (from: string, to: string) =>
      click(exact(await openMenu(container, `切换拆解维度，当前为${from}`), to));
    await select("组织", "岗位序列");
    expect(container.textContent).toContain("存在跨组重复");
    expect(container.querySelector("table")).toBeNull();
    await select("岗位序列", "组织");
    await select("组织", "岗位序列");
    expect(calls).toEqual(
      [job.key, org.key, job.key].map((key) => ({ measure: "headcount", dimensions: [key] })),
    );
    await click(button(container, "扫描各维度"));
    expect(calls[3]).toEqual({ measure: "headcount" });
    // 扫描成功后保留当前选中的「岗位序列」，不跳回第一维。
    expect(container.textContent).toContain("存在跨组重复");
    expect(container.querySelector("table")).toBeNull();
    await click(button(container, "组织 · +300 / −200"));
    expect(container.querySelector("table")).not.toBeNull();
    await click(button(container, "职级 · 受保护"));
    expect(container.textContent).toContain(PROTECTED_REASON);
    expect(container.querySelector("table")).toBeNull();
    await pickMeasure(container, "离职率");
    expect(calls.slice(4)).toEqual([{ measure: "leave_rate", dimensions: ["org_name"] }]);
    expect(container.textContent).toContain("构成贡献合计");
  });
  test("换维失败保留原结果并行内报错，可重试、改选其他维度，重交付时中止在途请求并采用新载荷", async () => {
    const calls: unknown[] = [];
    const pending = deferred<AttributionPayload>();
    let retry: AbortSignal | undefined;
    const explain = async (input: unknown, signal: AbortSignal) => {
      calls.push(input);
      if (calls.length === 1) throw new Error("拆解超时");
      retry = signal;
      return pending.promise;
    };
    const card = (data: AttributionPayload) => (
      <AttributionCard attribution={data} host={{ explain }} />
    );
    const { container, rerender } = render(card(headcount));
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), job.title));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("拆解超时");
    expect(slice(container, "Org A").cells).toContain("+200");
    // 选本地已返回维度时零请求并立即清除行内错误。
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), org.title));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(calls).toHaveLength(1);
    // 再次失败并重试原请求。
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), job.title));
    const request = { measure: "headcount", dimensions: [job.key] };
    expect(calls).toEqual([request, request]);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("正在切换拆解");
    expect(slice(container, "Org A").cells).toContain("+200");
    rerender(card({ ...headcount, scope_changed: true, redacted_dimensions: 2 }));
    expect(retry?.aborted).toBe(true);
    pending.resolve(leaveRate);
    await click(container);
    expect(slice(container, "Org A").cells).toContain("+200");
    expect(container.textContent).toContain("当前账号的组织权限已变化");
    expect(container.textContent).toContain("当前权限下有 2 个维度不可用。");
  });

  test("扫描图例在加权对比标明顺序与单位，跳过维度隐藏探索入口，扫描保留当前维度", async () => {
    const skippedDim = {
      key: "dept",
      title: "部门",
      status: "skipped" as const,
      reason: "取值过多，已跳过自动扫描",
    };
    const scannedRate: AttributionPayload = {
      ...leaveRate,
      scanned: true,
      available_dimensions: [org, job, { key: "dept", title: "部门" }],
      dimensions: [
        weighted,
        { ...weighted, ...job, rate_effect_total: 0.0267, mix_effect_total: -0.0254 },
        skippedDim,
      ],
    };
    const record = recorder({
      dimensions: [...catalog, { key: "dept", title: "部门", scalar: "string", groupable: true }],
      explain: async () => scannedRate,
    });
    const { container, rerender } = render(
      <AttributionPanel
        attribution={scannedRate}
        explain={record.host.explain}
        explore={(key) => ({
          group: () => {
            record.patches.push({ group_by: [key] });
          },
          filter: () => () => {
            record.patches.push({ filters: [{ column: key, op: "eq", value: "x" }] });
          },
        })}
      />,
    );
    const text = container.textContent!;
    expect(text).toContain("自身贡献 / 构成贡献（个百分点）");
    expect(text).toContain("差值按原值计算，保留两位小数");
    expect(text).toContain("自身贡献合计");
    expect(text.indexOf("自身贡献合计")).toBeLessThan(
      text.indexOf("自身贡献 / 构成贡献（个百分点）"),
    );
    expect(container.textContent).toContain("岗位序列 · +2.67 / −2.54");
    expect(container.textContent).toContain("按此维度查看主卡");
    // 切到 skipped 维度时隐藏主卡探索按钮。
    await click(button(container, "部门 · 已跳过"));
    expect(container.textContent).toContain("取值过多");
    expect(container.textContent).not.toContain("按此维度查看主卡");
    expect(container.querySelector('[aria-label^="只看这个群体"]')).toBeNull();
    // 切到岗位序列后，同归因权限变更重交付保留当前已选维度。
    await click(button(container, "岗位序列 · +2.67 / −2.54"));
    expect(container.querySelector('[data-dimension="job_family"]')).not.toBeNull();
    rerender(
      <AttributionPanel
        attribution={{ ...scannedRate, scope_changed: true }}
        explain={record.host.explain}
        explore={() => ({ group: () => {} })}
      />,
    );
    expect(container.querySelector('[data-dimension="job_family"]')).not.toBeNull();
    expect(container.textContent).not.toContain("按此维度查看主卡");
    // 非百分比加权对比图例不带（个百分点）。
    const tenureMeasure = { key: "tenure", title: "平均司龄", default_dimension: org.key };
    rerender(
      <AttributionPanel
        attribution={{
          ...scannedRate,
          measure: tenureMeasure,
          measures: [tenureMeasure],
          dimensions: [{ ...weighted, rate_effect_total: 0.73, mix_effect_total: 0 }],
        }}
      />,
    );
    expect(container.textContent).toContain("自身贡献 / 构成贡献");
    expect(container.textContent).not.toContain("差值按原值计算");
    expect(container.textContent).not.toContain("自身贡献 / 构成贡献（个百分点）");
    expect(container.textContent).toContain("组织 · +0.73 / 0");
  });

  test("切换与扫描期间保留当前结果、柔化内容并暂禁探索入口，失败可改选其他维度恢复", async () => {
    const scanPending = deferred<AttributionPayload>();
    let failJob = true;
    const explain = async (input: { measure?: string; dimensions?: string[] }) => {
      if (!input.dimensions) return scanPending.promise;
      if (input.dimensions[0] === job.key && failJob) throw new Error("网络异常");
      return { ...headcount, dimensions: [{ ...counts, ...job }] };
    };
    const { container } = render(
      <AttributionPanel
        attribution={headcount}
        explain={explain}
        explore={() => ({ group: () => {}, filter: () => () => {} })}
      />,
    );
    expect(container.textContent).toContain("按此维度查看主卡");
    await click(button(container, "扫描各维度"));
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toBe("正在扫描各维度…");
    expect(container.querySelector('.pa-refreshing[aria-busy="true"]')).not.toBeNull();
    expect(container.querySelector('[aria-busy="true"] [role="status"]')).toBeNull();
    expect(slice(container, "Org A").cells).toContain("+200");
    expect(button(container, "按此维度查看主卡").hasAttribute("disabled")).toBe(true);
    expect(container.querySelector('[aria-label^="只看这个群体"]')).toBeNull();
    // 扫描期间改选岗位序列会中止扫描并触发单维请求；该请求失败后行内报错且仍保留原结果。
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), job.title));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("网络异常");
    expect(slice(container, "Org A").cells).toContain("+200");
    // 重试成功后清除报错并切换到岗位序列。
    failJob = false;
    await click(button(container, "重试"));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-dimension="job_family"]')).not.toBeNull();
    expect(container.textContent).toContain("按此维度查看主卡");
    // 当原选中维度不在扫描结果中时，优先落到首个 explained 维度而非排在前面的 protected 维度。
    const scannedWithoutJob: AttributionPayload = {
      ...headcount,
      scanned: true,
      dimensions: [protectedDim, counts],
    };
    scanPending.resolve(scannedWithoutJob);
    await click(button(container, "扫描各维度"));
    expect(container.querySelector('[data-dimension="org_name"]')).not.toBeNull();
  });

  test("宿主在请求失败后撤销 explain 能力时隐藏行内错误与无效重试，保留只读阅读", async () => {
    const failed = deferred<AttributionPayload>();
    const { container, rerender } = render(
      <AttributionPanel attribution={headcount} explain={() => failed.promise} />,
    );
    await click(button(container, "扫描各维度"));
    await act(async () => failed.reject(new Error("这张卡片已过期")));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("这张卡片已过期");
    rerender(<AttributionPanel attribution={headcount} />);
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).not.toContain("重试");
    expect(slice(container, "Org A").cells).toContain("+200");
  });

  test("可加构成沿用单位，先展示十项并可展开全部", async () => {
    const measure = {
      default_dimension: "org_name",
      key: "gap",
      title: "编制缺口",
      value_unit: { symbol: "人" },
    };
    const payload: AttributionPayload = {
      ...deviations,
      measure,
      measures: [measure],
      current_total: 11,
      dimensions: [
        {
          ...org,
          kind: "additive_structure",
          status: "explained",
          positive_total: 11,
          negative_total: 0,
          slices: Array.from({ length: 11 }, (_, i) => ({
            key: i,
            contribution: 1,
            share: 1 / 11,
          })),
        },
      ],
    };
    AttributionPayloadSchema.parse(payload);
    const { container } = render(<AttributionPanel attribution={payload} />);
    expect(container.querySelectorAll("[data-slice]").length).toBe(10);
    expect(container.textContent).toContain("占总量");
    await click(button(container, "展开全部"));
    expect(container.querySelectorAll("[data-slice]").length).toBe(11);
    await click(button(container, "收起至前"));
    expect(container.querySelectorAll("[data-slice]").length).toBe(10);
  });
});

async function openBreakdown(container: ParentNode) {
  await click(labelled(container, "归因拆解"));
  const choices = container.querySelector('[aria-label="选择拆解指标"]');
  if (choices) await click(button(choices, "在职人数"));
}

describe("卡片上的归因拆解", () => {
  test("多指标表格没有焦点时先选拆解对象，不按列顺序发请求", async () => {
    const asked: string[] = [];
    const { container } = render(
      <CrystalBoxCard
        payload={regroupable}
        host={{
          ...host,
          explain: async (input) => {
            asked.push(input.measure!);
            return leaveRate;
          },
        }}
      />,
    );
    await click(labelled(container, "归因拆解"));
    expect(asked).toEqual([]);
    await click(button(labelled(container, "选择拆解指标"), "离职率"));
    expect(asked).toEqual(["leave_rate"]);
  });

  const host = { dimensions: catalog };
  const explains = { ...host, explain: async () => headcount };

  test("单一时点、分组可改且有可用维度的卡片才有入口", () => {
    const offered = (element: Parameters<typeof renderHtml>[0]) =>
      renderHtml(element).includes("归因拆解");
    expect(offered(<CrystalBoxCard payload={regroupable} host={explains} />)).toBe(true);
    expect(offered(<CrystalBoxCard payload={regroupable} host={host} />)).toBe(false);
    expect(offered(<CrystalBoxCard payload={pointCard} host={explains} />)).toBe(false);
    expect(
      offered(<CrystalBoxCard payload={regroupable} host={{ ...explains, dimensions: [] }} />),
    ).toBe(true);
    const overTime = { ...trend, reading: regroupable.reading };
    expect(offered(<CrystalBoxCard payload={overTime} host={explains} />)).toBe(false);

    const mixed = structuredClone(regroupable);
    mixed.reading.uses.leave_rate!.site.step = "leave_rate";
    delete mixed.columns.find((c) => c.key === "leave_rate")!.attribution;
    expect(offered(<CrystalBoxCard payload={asChart(mixed, "leave_rate")} host={explains} />)).toBe(
      false,
    );
    expect(offered(<CrystalBoxCard payload={asChart(mixed, "headcount")} host={explains} />)).toBe(
      true,
    );
  });

  test("每次展开按舞台目标请求，切换归因指标期间保留当前面板，收起再开重新加载", async () => {
    const asked: { measure?: string; dimensions?: string[] }[] = [];
    let answer = deferred<AttributionPayload>();
    const explain = (input: { measure?: string; dimensions?: string[] }) => {
      asked.push(input);
      return answer.promise;
    };
    const { container } = render(
      <CrystalBoxCard payload={regroupable} host={{ ...host, explain }} />,
    );
    const panel = () => container.querySelector('[data-attribution="panel"]');
    expect(asked).toEqual([]);
    await openBreakdown(container);
    expect(asked).toEqual([{ measure: "headcount", dimensions: ["org_name"] }]);
    expect(panel()?.querySelector('[role="status"]')?.textContent).toContain("正在按维度拆解");
    answer.resolve(headcount);
    await click(container);
    expect(slice(panel()!, "Org A").cells).toContain("+200");

    expect(container.querySelector('[aria-label="收起归因"]')).toBeNull();
    await click(button(container, "返回主卡"));
    expect(document.activeElement).toBe(labelled(container, "归因拆解"));
    expect(panel()).toBeNull();
    await openBreakdown(container);
    expect(asked).toHaveLength(2);

    answer = deferred();
    await pickMeasure(panel()!, "离职率");
    expect(asked.at(-1)).toEqual({ measure: "leave_rate", dimensions: ["org_name"] });
    expect(panel()?.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(panel()?.querySelector('[role="status"]')?.textContent).toBe("正在切换拆解…");
    expect(slice(panel()!, "Org A").cells).toContain("+200");
    answer.resolve(leaveRate);
    await click(container);
    expect(panel()!.querySelector('[data-breakdown="weighted_change"]')).not.toBeNull();
    await click(button(container, "返回主卡"));
    answer = deferred();
    await openBreakdown(container);
    expect(asked).toHaveLength(4);
    expect(panel()?.textContent).not.toContain("离职率");
    answer.resolve(headcount);
    await click(container);
    expect(slice(panel()!, "Org A").cells).toContain("+200");
  });

  test("图表聚焦不可归因列后切回表格，入口仍指向首个可归因指标", async () => {
    const mixed = structuredClone(regroupable);
    mixed.reading.uses.leave_rate!.site.step = "leave_rate";
    delete mixed.columns.find((c) => c.key === "leave_rate")!.attribution;
    const asked: string[] = [];
    const { container } = render(
      <CrystalBoxCard
        payload={asChart(mixed, "leave_rate")}
        host={{
          ...host,
          explain: async ({ measure }) => {
            asked.push(measure!);
            return headcount;
          },
        }}
      />,
    );
    expect(container.querySelector('[aria-label="归因拆解"]')).toBeNull();
    await presentation(container, "表格");
    await openBreakdown(container);
    expect(asked).toEqual(["headcount"]);
  });

  test("拆解读者正在看的指标", async () => {
    const asked: { measure?: string; dimensions?: string[] }[] = [];
    const explain = async (input: { measure?: string; dimensions?: string[] }) => {
      asked.push(input);
      return input.measure === "headcount" ? headcount : leaveRate;
    };
    const deltas = regroupable.rows.map((row, i) => ({
      key_values: { org_name: row.org_name!.value },
      measure_key: "leave_rate",
      measure_title: "离职率",
      quantity: "rate" as const,
      diff: 0.01 * (i + 1),
      pct_change: 0.2,
      current_value: Number(row.leave_rate!.value),
      reference_value: 0.03,
    }));
    const compared = {
      ...regroupable,
      comparison: {
        kind: "yoy" as const,
        current_label: "2026-11",
        reference_label: "2025-11",
        comparable: true,
        measure_pairs: [headcountPair, ratePair],
        formula: "current - reference" as const,
        reference_run_id: "run-0",
        reference_clock: { kind: "point" as const, at: "2025-11" },
        reference_row_count: 2,
        deltas: [
          ...deltas,
          ...deltas.map((d) => ({ ...d, measure_key: "headcount", quantity: "stock" as const })),
        ],
        suppressed_delta_count: 0,
      },
    };
    const { container } = render(<CrystalBoxCard payload={compared} host={{ ...host, explain }} />);
    await presentation(container, "图表");
    await pickMeasure(container, "离职率");
    await openBreakdown(container);
    expect(asked).toEqual([{ measure: "leave_rate", dimensions: ["org_name"] }]);
    await click(button(container, "返回主卡"));
    await presentation(container, "表格");
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    await openBreakdown(container);
    expect(asked.map((a) => a.measure)).toEqual(["leave_rate", "headcount"]);
    await click(button(container, "返回主卡"));
    await presentation(container, "图表");
    await openBreakdown(container);
    expect(asked.map((a) => a.measure)).toEqual(["leave_rate", "headcount", "leave_rate"]);
    asked.length = 0;
    cleanup();

    const focused = asChart(compared, "leave_rate");
    const saved = render(<CrystalBoxCard payload={focused} host={{ ...host, explain }} />);
    await click(labelled(saved.container, "归因拆解"));
    expect(asked).toEqual([{ measure: "leave_rate", dimensions: ["org_name"] }]);
  });

  test("群体筛选保留范围，空值用 is_null 并可从无层级卡返回", async () => {
    const before: CrystalBoxPayload = {
      ...regroupable,
      view_spec: {
        ...regroupable.view_spec,
        filters: [{ column: "job_family", op: "in", values: ["技术", "产品"] }],
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      },
    };
    const record = recorder(explains);
    const { container, rerender } = render(<CrystalBoxCard payload={before} host={record.host} />);
    await openBreakdown(container);
    expect(container.querySelector('[aria-label="查询控件"]')).toBeNull();
    await click(labelled(container, "只看这个群体，空"));
    const filters = [...before.view_spec.filters!, { column: "org_name", op: "is_null" as const }];
    expect(record.patches).toEqual([{ filters, require_same_org_scope: true }]);
    const next = record.apply({
      ...before,
      run_id: "next",
      view_spec: { ...before.view_spec, filters },
    });
    rerender(<CrystalBoxCard {...next} host={record.host} />);
    await click(button(container, "返回原范围"));
    expect(record.patches[1]).toEqual({
      require_same_org_scope: true,
      filters: before.view_spec.filters!,
    });
  });

  test("强匿名禁止空筛选，查看相同分组时也能回到主卡", async () => {
    const record = recorder({ ...explains, membershipOnly: true });
    const { container, rerender } = render(
      <CrystalBoxCard payload={regroupable} host={record.host} />,
    );
    await openBreakdown(container);
    expect(container.querySelector('[aria-label="只看这个群体，空"]')).toBeNull();
    await click(labelled(container, "只看这个群体，Org A"));
    expect(record.patches[0]).toEqual({
      require_same_org_scope: true,
      filters: [{ column: "org_name", op: "eq", value: "Org A" }],
    });
    await click(button(container, "按此维度查看主卡"));
    expect(record.patches[1]).toEqual({ require_same_org_scope: true, group_by: ["org_name"] });
    const panel = container.querySelector('[data-attribution="panel"]');
    expect(panel).not.toBeNull();
    rerender(<CrystalBoxCard payload={regroupable} host={{ ...record.host, busy: true }} />);
    expect(container.querySelector('[data-attribution="panel"]')).toBe(panel);
    rerender(
      <CrystalBoxCard
        payload={regroupable}
        host={{ ...record.host, feedback: { error: "重算失败" } }}
      />,
    );
    expect(container.querySelector('[data-attribution="panel"]')).toBe(panel);
    await act(async () =>
      rerender(
        <CrystalBoxCard {...record.apply({ ...regroupable, run_id: "next" })} host={record.host} />,
      ),
    );
    expect(document.activeElement).toBe(labelled(container, "归因拆解"));
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
  });

  test("主卡不能共同分组时隐藏编辑动作，显式对照筛选和一次性对照禁用群体筛选", async () => {
    for (const kind of ["peer", "run", "latest"] as const) {
      const payload: CrystalBoxPayload = {
        ...regroupable,
        comparison: {
          kind,
          ...(kind === "peer" && {
            slice: { filters: [{ column: "job_family", op: "eq", value: "技术" }] },
          }),
          current_label: "当前",
          reference_label: "对照",
          comparable: true,
          measure_pairs: [headcountPair, ratePair],
          formula: "current - reference",
          reference_run_id: "run-0",
          reference_clock: { kind: "point", at: "2025-11" },
          reference_row_count: 2,
          deltas: [],
          suppressed_delta_count: 0,
        },
      };
      const record = recorder(explains);
      const { container, rerender } = render(
        <CrystalBoxCard payload={payload} host={record.host} />,
      );
      await openBreakdown(container);
      expect(container.textContent).toContain("按此维度查看主卡");
      expect(container.querySelector('[aria-label^="只看这个群体"]')).toBeNull();
      const limited = catalog.filter((d) => d.key !== "org_name");
      rerender(<CrystalBoxCard payload={payload} host={{ ...record.host, dimensions: limited }} />);
      expect(container.textContent).not.toContain("按此维度查看主卡");
      cleanup();
    }
  });

  test("失败时显示原因，可就地重试；换了运行即中止在途请求并收起", async () => {
    const signals: AbortSignal[] = [];
    let answer: () => Promise<AttributionPayload> = () => Promise.reject(new Error("查询超时"));
    const explain = (_: { measure?: string; dimensions?: string[] }, signal: AbortSignal) => {
      signals.push(signal);
      return answer();
    };
    const card = (run_id: string) => (
      <CrystalBoxCard payload={{ ...regroupable, run_id }} host={{ ...host, explain }} />
    );
    const { container, rerender } = render(card("run-1"));
    await openBreakdown(container);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("查询超时");
    answer = () => new Promise(() => {});
    await click(button(container, "重试"));
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    await act(async () => rerender(card("run-2")));
    expect(document.activeElement).toBe(labelled(container, "归因拆解"));
    expect(signals[1]!.aborted).toBe(true);
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    expect(labelled(container, "归因拆解").getAttribute("aria-expanded")).toBe("false");
  });

  test("切换指标沿用双方支持的当前维度", async () => {
    const calls: { measure?: string; dimensions?: string[] }[] = [];
    const explain = async (input: { measure?: string; dimensions?: string[] }) => {
      calls.push(input);
      if (input.measure === "leave_rate") return leaveRate;
      return {
        ...headcount,
        measures: headcount.measures.map((m) => ({ ...m, default_dimension: "job_family" })),
        available_dimensions: [{ ...org, also_for: ["leave_rate"] }, job],
      };
    };
    const { container } = render(
      <CrystalBoxCard payload={regroupable} host={{ ...host, explain }} />,
    );
    await openBreakdown(container);
    await pickMeasure(container, "离职率");
    expect(calls[1]).toEqual({ measure: "leave_rate", dimensions: ["org_name"] });
  });

  test("同一运行切换访问或重新交付主卡时收起面板并中止在途请求", async () => {
    const signals: AbortSignal[] = [];
    const pending = deferred<AttributionPayload>();
    const changed = { ...regroupable };
    const explain = async (_: unknown, signal: AbortSignal) => {
      signals.push(signal);
      if (signals.length === 2) return pending.promise;
      return signals.length === 1 ? headcount : { ...headcount, available_dimensions: [org] };
    };
    const card = (payload: CrystalBoxPayload, visit = 1) => (
      <CrystalBoxCard payload={payload} visitKey={visit} host={{ ...host, explain }} />
    );
    const { container, rerender } = render(card(regroupable));
    await openBreakdown(container);
    expect(container.textContent).toContain("+200");
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), "岗位序列"));
    rerender(card(changed));
    expect(signals[1]!.aborted).toBe(true);
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    pending.resolve({ ...headcount, dimensions: [{ ...counts, ...job }] });
    await openBreakdown(container);
    expect(signals).toHaveLength(3);
    expect(container.querySelector('[data-dimension="job_family"]')).toBeNull();
    expect(container.textContent).toContain("+200");
    await act(async () => rerender(card(changed, 2)));
    expect(document.activeElement).toBe(labelled(container, "归因拆解"));
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
  });

  test("主卡与独立归因按目标指标自己的默认维度切换，整卡没有公共分组也可拆解", async () => {
    for (const standalone of [false, true]) {
      const calls: unknown[] = [];
      const initial = {
        ...headcount,
        measures: [headcount.measure, { ...leaveRate.measure, default_dimension: job.key }],
        available_dimensions: [org],
      };
      const explain = async (input: unknown) => {
        calls.push(input);
        return (input as { measure: string }).measure === "leave_rate"
          ? { ...leaveRate, dimensions: [{ ...weighted, ...job }], available_dimensions: [job] }
          : initial;
      };
      const { container } = render(
        standalone ? (
          <AttributionCard attribution={initial} host={{ explain }} />
        ) : (
          <CrystalBoxCard payload={regroupable} host={{ dimensions: [], explain }} />
        ),
      );
      if (!standalone) await openBreakdown(container);
      await pickMeasure(container, "离职率");
      expect(calls.at(-1)).toEqual({ measure: "leave_rate", dimensions: ["job_family"] });
      expect(container.querySelector('[data-dimension="job_family"]')).not.toBeNull();
      cleanup();
    }
  });

  test("展示当前响应的组织权限提示并停用两种快捷操作", async () => {
    const record = recorder({
      ...host,
      explain: async ({ dimensions }) =>
        dimensions?.[0] === job.key
          ? { ...headcount, scope_changed: true, dimensions: [{ ...counts, ...job }] }
          : headcount,
    });
    const { container } = render(<CrystalBoxCard payload={regroupable} host={record.host} />);
    await openBreakdown(container);
    expect(container.textContent).toContain("按此维度查看主卡");
    await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), job.title));
    expect(container.textContent).toContain(
      "当前账号的组织权限已变化，请先重新查询主卡后再继续探索。",
    );
    expect(container.textContent).not.toContain("按此维度查看主卡");
    expect(container.querySelector('[aria-label^="只看这个群体"]')).toBeNull();
    await click(button(container, "返回主卡"));
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
  });

  test("切换到扫描结果之外的维度时替换整份结果和可选项", async () => {
    const first = { ...headcount, scanned: true as const, dimensions: [counts, protectedDim] };
    const narrowed = {
      ...headcount,
      available_dimensions: [org, job],
    };
    for (const standalone of [false, true]) {
      const calls: string[] = [];
      const response = deferred<AttributionPayload>();
      const explain = async ({ dimensions }: { dimensions?: string[] }) => {
        const key = dimensions?.[0] ?? "scan";
        calls.push(key);
        if (key === job.key) return response.promise;
        if (key === "scan") return first;
        return calls.includes(job.key) ? narrowed : headcount;
      };
      const { container } = render(
        standalone ? (
          <AttributionPanel attribution={first} explain={explain} />
        ) : (
          <CrystalBoxCard payload={regroupable} host={{ ...host, explain }} />
        ),
      );
      if (!standalone) {
        await openBreakdown(container);
        await click(button(container, "扫描各维度"));
      }
      expect(container.textContent).toContain("职级 · 受保护");
      await click(exact(await openMenu(container, "切换拆解维度，当前为组织"), job.title));
      response.resolve({ ...narrowed, dimensions: [{ ...counts, ...job }] });
      await click(container);
      expect(container.querySelector('[data-dimension="job_family"]')).not.toBeNull();
      expect(container.querySelector('[aria-label="各维度线索"]')).toBeNull();
      expect(container.textContent).toContain("扫描各维度");
      const menu = await openMenu(container, "切换拆解维度，当前为岗位序列");
      expect(menu.textContent).not.toContain("职级");
      if (standalone) await click(exact(menu, org.title));
      else {
        await click(exact(menu, job.title));
        await click(button(container, "返回主卡"));
        await openBreakdown(container);
      }
      expect(calls.slice(-2)).toEqual([job.key, org.key]);
      expect(container.querySelector('[data-dimension="org_name"]')).not.toBeNull();
      expect(container.textContent).not.toContain("职级 · 受保护");
      cleanup();
    }
  });

  test("固定组织与动态平均年龄组合卡只看初级后可独立撤销筛选", async () => {
    const mixed = structuredClone(regroupable);
    const fixed = mixed.reading.uses.headcount!;
    delete fixed.grouping;
    fixed.site.step = fixed.key;
    delete mixed.columns.find((c) => c.key === "headcount")!.attribution;
    const age = mixed.columns.find((c) => c.key === "leave_rate")!;
    age.title = "平均年龄";
    age.attribution!.default_dimension = "job_level";
    const pinned = { column: "org_name", op: "eq", value: "Org A" } as const;
    mixed.view_spec.filters = [pinned];
    const level = { key: "job_level", title: "职级" };
    const measure = { key: age.key, title: age.title, default_dimension: level.key };
    const record = recorder({
      dimensions: [...catalog, { ...level, scalar: "string", groupable: true }],
      explain: async () => ({
        ...deviations,
        measure,
        measures: [measure],
        available_dimensions: [level],
        dimensions: [
          {
            ...level,
            status: "explained",
            kind: "weighted_deviation",
            denominator_title: "人数",
            slices: [{ key: "初级", current: 26, weight: 1, gap: 0, deviation: 0 }],
          },
        ],
      }),
    });
    const { container, rerender } = render(<CrystalBoxCard payload={mixed} host={record.host} />);
    await openBreakdown(container);
    expect(container.textContent).not.toContain("按此维度查看主卡");
    await click(labelled(container, "只看这个群体，初级"));
    const filters = [pinned, { column: level.key, op: "eq" as const, value: "初级" }];
    expect(record.patches).toEqual([{ filters, require_same_org_scope: true }]);
    const next = record.apply({
      ...mixed,
      run_id: "next",
      view_spec: { ...mixed.view_spec, filters },
    });
    rerender(<CrystalBoxCard {...next} host={record.host} />);
    await click(button(container, "返回原范围"));
    expect(record.patches[1]).toEqual({ require_same_org_scope: true, filters: [pinned] });
  });

  test("加权变化在展示精度下为零时，摘要提示接近零且线索展示零值双数", () => {
    const delta = 0.501 - 0.5;
    const measure = { key: "mean", title: "均值", default_dimension: org.key };
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...leaveRate,
          measure,
          measures: [measure],
          scanned: true,
          current_total: 0.501,
          reference_total: 0.5,
          delta,
          dimensions: [
            {
              ...weighted,
              positive_total: delta,
              rate_effect_total: delta,
              mix_effect_total: 0,
              slices: [
                {
                  ...weighted.slices[0]!,
                  current: 0.501,
                  reference: 0.5,
                  contribution: delta,
                  share: 1,
                  rate_effect: delta,
                  mix_effect: 0,
                  weight: 1,
                  reference_weight: 1,
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(container.textContent).toContain("整体变化接近零");
    expect(container.textContent).toContain("组织 · 0 / 0");
    expect(container.textContent).not.toContain("贡献较大");
  });

  test("摘要与线索按整体值判定，观察期说明随面板显示", () => {
    const small = {
      ...counts,
      positive_total: 0.4,
      negative_total: 0,
      slices: Array.from({ length: 100 }, (_, i) => ({
        ...counts.slices[0]!,
        key: i,
        contribution: 0.004,
        share: 0.01,
      })),
    };
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...headcount,
          scanned: true,
          delta: 0.4,
          dimensions: [small],
          scope: ["入职未满 90 天已排除 36 人"],
        }}
      />,
    );
    expect(container.textContent).not.toContain("接近零");
    expect(container.textContent).toContain("贡献同向");
    expect(container.textContent).toContain("入职未满 90 天已排除 36 人");
  });
});
