import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, renderHtml } from "./_dom.ts";
import {
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  type AttributionSlice,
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
  measureOf,
  pickMeasure,
  pointCard,
  headcountPair,
  ratePair,
  presentation,
  regroupable,
  trend,
} from "./_card.ts";

afterEach(cleanup);

type Explained = Extract<AttributionDimension, { status: "explained" }>;
const explained = (
  key: string,
  title: string,
  slices: AttributionSlice[],
  patch: Partial<Explained> = {},
): Explained => ({
  key,
  title,
  status: "explained",
  conservation: "additive",
  signal: { kind: "divergence", value: 175 },
  slices,
  total_slices: slices.length,
  truncated: false,
  ...patch,
});
const withheld = {
  key: "job_level",
  title: "职级",
  status: "protected",
  reason: PROTECTED_REASON,
} as const;

/** Headcount grew by 100: one organization grew, one shrank, one is new and one is gone. */
const headcount: AttributionPayload = {
  run_id: "attr_headcount",
  base_run_id: "run-1",
  mode: "change",
  title: "在职人数（按组织） · 归因拆解",
  trust_badge: "certified",
  publication_version: "20261201T000000Z",
  measure: { key: "headcount", title: "在职人数", quantity: "stock" },
  measures: [
    { key: "headcount", title: "在职人数" },
    { key: "leave_rate", title: "离职率" },
  ],
  current_label: "2026-11",
  reference_label: "2025-11",
  current_total: 2100,
  reference_total: 2000,
  delta: 100,
  dimensions: [
    explained("org_name", "组织", [
      {
        key: "Org A",
        status: "active",
        current: 1400,
        reference: 1200,
        delta: 200,
        contribution: 200,
        share: 2,
      },
      {
        key: "Org B",
        status: "active",
        current: 600,
        reference: 750,
        delta: -150,
        contribution: -150,
        share: -1.5,
      },
      {
        key: "Org C",
        status: "new",
        current: 100,
        reference: null,
        delta: 100,
        contribution: 100,
        share: 1,
      },
      {
        key: null,
        status: "vanished",
        current: null,
        reference: 50,
        delta: -50,
        contribution: -50,
        share: -0.5,
      },
    ]),
    explained(
      "job_family",
      "岗位序列",
      [
        {
          key: "技术",
          status: "active",
          current: 900,
          reference: 850,
          delta: 50,
          contribution: 50,
          share: 0.5,
        },
      ],
      { signal: { kind: "concentration", value: 0.62 }, total_slices: 14, truncated: true },
    ),
    withheld,
    { key: "city", title: "城市", status: "skipped", reason: "该维度的查询没有成功" },
  ],
  unexplored: [{ key: "gender", title: "性别" }],
};

/** The leave rate rose from 4% to 5%, through the rates themselves and through the weights. */
const leaveRate: AttributionPayload = {
  ...headcount,
  run_id: "attr_leave_rate",
  measure: { key: "leave_rate", title: "离职率", quantity: "rate" },
  current_total: 0.05,
  reference_total: 0.04,
  delta: 0.01,
  dimensions: [
    explained(
      "org_name",
      "组织",
      [
        {
          key: "Org A",
          status: "active",
          current: 0.06,
          reference: 0.05,
          delta: 0.01,
          contribution: 0.0125,
          share: 1.25,
          rate_effect: 0.0085,
          mix_effect: 0.004,
          weight: 0.7,
          reference_weight: 0.6,
        },
        {
          key: "Org C",
          status: "new",
          current: 0.02,
          reference: null,
          delta: null,
          contribution: -0.0025,
          share: -0.25,
          rate_effect: 0,
          mix_effect: -0.0025,
          weight: 0.1,
          reference_weight: 0,
        },
      ],
      { conservation: "ratio_bennet", signal: { kind: "divergence", value: 0.0768 } },
    ),
  ],
  unexplored: [],
};

const slice = (scope: ParentNode, name: string) => {
  const row = scope.querySelector<HTMLElement>(`[data-slice="${name}"]`);
  if (!row) throw new Error(`slice ${name} not found`);
  return {
    cells: Array.from(row.querySelectorAll("td:not([data-line])"), (c) => c.textContent),
    /** The columns a narrow panel puts on a line of their own once they are asked for. */
    others: row.querySelector("[data-line]")?.textContent,
    bar: row.querySelector<HTMLElement>("[data-bar]"),
    badge: row.querySelector("[data-slice-status]")?.textContent,
  };
};
/** The columns of a wide panel; the working behind a figure is hidden until it is asked for. */
const headers = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("th"))
    .filter((th) => th.textContent && !th.classList.contains("hidden"))
    .map((th) => th.textContent);
/** The columns that stay where the card is narrow. */
const essential = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("th[data-column]"))
    .filter((th) => !/(?:^|\s)(?:pa-stacked:)?hidden(?:\s|$)/.test(th.className))
    .map((th) => th.textContent);
const reading = (scope: ParentNode) => scope.querySelector<HTMLElement>("[data-conservation]");

test("独立归因卡使用归因自身的计算范围", () => {
  const scope = ["组织范围：第一事业部", "职级：P5"];
  const { container } = render(<AttributionCard attribution={{ ...headcount, scope }} host={{}} />);
  expect(container.textContent).toContain("组织范围：第一事业部 · 职级：P5");
});

test("测试用的归因结果都符合协议", () => {
  for (const payload of [headcount, leaveRate])
    expect(AttributionPayloadSchema.parse(payload)).toEqual(payload);
});

describe("归因面板", () => {
  test("可加总量：先给出两侧总量与差值，再按分组列出正负贡献", async () => {
    const { container } = render(<AttributionPanel attribution={headcount} />);
    expect(container.textContent).toContain("2,000 → 2,100");
    expect(container.textContent).toContain("+100");
    expect(container.textContent).toContain("2025年11月 → 2026年11月");
    // Every dimension accounts for the whole by itself; adding them up would count it twice.
    expect(container.querySelector('[data-note="orthogonal"]')?.textContent).toContain(
      "维度之间不能相加",
    );
    expect(reading(container)?.dataset.conservation).toBe("additive");
    expect(reading(container)?.textContent).toStartWith("各分组的贡献相加，等于总变化。");
    // Nothing is cut off where the panel is narrow: the other columns wait for a line of their own.
    expect(essential(container)).toEqual(["占总变化"]);
    expect(slice(container, "Org A").others).toBeUndefined();
    const more = button(container, "两期数值");
    expect(more.parentElement!.className).toBe("hidden pa-stacked:inline");
    await click(more);
    expect(slice(container, "Org A").others).toBe("对照 → 当前 1,200 → 1,400");
    expect(headers(container)).toEqual(["组织", "贡献", "占总变化", "对照 → 当前"]);
    expect(labelled(container, "拆解维度，按分组间差异或集中程度排序")).toBeDefined();

    const [grown, shrunk] = [slice(container, "Org A"), slice(container, "Org B")];
    expect(grown.cells).toEqual(["Org A", "", "+200", "200.0%", "1,200 → 1,400"]);
    expect(shrunk.cells).toEqual(["Org B", "", "−150", "−150.0%", "750 → 600"]);
    // Bars start at the middle and reach its edge at the largest contribution.
    expect(grown.bar?.dataset.bar).toBe("positive");
    expect([grown.bar?.style.left, grown.bar?.style.width]).toEqual(["50%", "50%"]);
    expect(shrunk.bar?.dataset.bar).toBe("negative");
    expect([shrunk.bar?.style.left, shrunk.bar?.style.width]).toEqual(["12.5%", "37.5%"]);
    expect(slice(container, "Org C").badge).toBe("新增");
    expect(slice(container, "—")).toMatchObject({
      badge: "消失",
      cells: ["—消失", "", "−50", "−50.0%", "50 → —"],
    });
  });

  test("分组超过 10 项时先列前 10 项，可就地展开全部，切换维度后回到前 10 项", async () => {
    const parts = (count: number) =>
      Array.from({ length: count }, (_, i): AttributionSlice => {
        const part = { current: count - i, contribution: count - i, share: (count - i) / 100 };
        return { key: `组 ${i + 1}`, status: "active", ...part };
      });
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...headcount,
          dimensions: [
            explained("org_name", "组织", parts(25)),
            explained("job_family", "岗位序列", parts(12)),
            explained("city", "城市", parts(10)),
            // A record that kept only the first slices has no more to list.
            explained("band", "职级", parts(10), { total_slices: 14, truncated: true }),
          ],
        }}
      />,
    );
    const listed = () => container.querySelectorAll("[data-slice]").length;
    const more = button(container, "展开全部 25 项");
    expect(listed()).toBe(10);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).toContain("按大小列出前 10 项，共 25 项；加总按全部分组核对。");
    const width = slice(container, "组 10").bar?.style.width;
    await click(more);
    expect(listed()).toBe(25);
    expect(slice(container, "组 10").bar?.style.width).toBe(width);
    expect(container.textContent).not.toContain("按大小列出");
    await click(button(container, "收起至前 10 项"));
    expect(listed()).toBe(10);
    await click(button(container, "展开全部 25 项"));
    await click(button(container, "岗位序列"));
    expect(listed()).toBe(10);
    expect(button(container, "展开全部 12 项")).toBeDefined();
    await click(button(container, "城市"));
    expect(listed()).toBe(10);
    expect(container.textContent).not.toMatch(/展开全部|按大小列出/);
    await click(button(container, "职级"));
    expect(container.textContent).toContain("按大小列出前 10 项，共 14 项");
    expect(container.textContent).not.toContain("展开全部");
  });

  test("比率总量：先说一句人话，水平效应、结构效应与权重在「怎么算的」里展开", async () => {
    const { container } = render(<AttributionPanel attribution={leaveRate} />);
    expect(container.textContent).toContain("4.0% → 5.0%");
    expect(container.textContent).toContain("+1.00 个百分点");
    expect(reading(container)?.dataset.conservation).toBe("ratio_bennet");
    expect(reading(container)?.textContent).not.toMatch(/守恒|水平效应|结构效应/);
    expect(essential(container)).toEqual(["占总变化"]);
    const how = button(container, "怎么算的");
    expect(how.getAttribute("aria-expanded")).toBe("false");
    await click(how);
    expect(document.getElementById(how.getAttribute("aria-controls")!)?.textContent).toContain(
      "贡献 = 水平效应 + 结构效应",
    );
    expect(headers(container)).toEqual([
      "组织",
      "贡献",
      "占总变化",
      "对照 → 当前",
      "水平效应",
      "结构效应",
      "权重",
    ]);
    expect(slice(container, "Org A").cells.slice(2)).toEqual([
      "+1.25 个百分点",
      "125.0%",
      "5.0% → 6.0%",
      "+0.85 个百分点",
      "+0.40 个百分点",
      "60.0% → 70.0%",
    ]);
    expect(slice(container, "Org A").others).toContain("水平效应 +0.85 个百分点");
    expect(slice(container, "Org C").cells).toContain("−0.25 个百分点");
    expect(slice(container, "Org C").badge).toBe("新增");
  });

  test("人均指标的归因沿用人均单位，贡献占比与权重仍按百分比读", () => {
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...leaveRate,
          measure: {
            key: "books",
            title: "人均借阅量",
            quantity: "rate",
            value_unit: { symbol: "册/人" },
          },
        }}
      />,
    );
    expect(container.textContent).toContain("人均借阅量（册/人）");
    expect(container.textContent).toContain("0.04 → 0.05");
    expect(container.textContent).not.toMatch(/pp|百分点/);
    expect(slice(container, "Org A").cells).toEqual([
      "Org A",
      "",
      "+0.01",
      "125.0%",
      "0.05 → 0.06",
      "+0.01",
      "0",
      "60.0% → 70.0%",
    ]);
  });

  test("比率的构成：条形是把整体拉高或拉低的幅度", async () => {
    const { reference_label: _, reference_total: __, delta: ___, ...point } = leaveRate;
    const pull = (key: string, current: number, deviation: number): AttributionSlice => ({
      key,
      status: "active",
      current,
      contribution: current / 2,
      share: current / 0.1,
      deviation,
      weight: 0.5,
    });
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...point,
          mode: "structure",
          dimensions: [
            explained("org_name", "组织", [pull("Org A", 0.07, 0.01), pull("Org B", 0.03, -0.01)], {
              conservation: "ratio_bennet",
            }),
          ],
        }}
      />,
    );
    await click(button(container, "怎么算的"));
    expect(headers(container)).toEqual(["组织", "拉动幅度", "占总量", "分组数值", "权重"]);
    expect(slice(container, "Org B").cells).toEqual([
      "Org B",
      "",
      "−1.00 个百分点",
      "30.0%",
      "3.0%",
      "50.0%",
    ]);
    expect(slice(container, "Org B").bar?.dataset.bar).toBe("negative");
  });

  test("不能加总的指标只并列数值：不出现占比，也不称为贡献", () => {
    const { container } = render(
      <AttributionPanel
        attribution={{
          ...headcount,
          measure: { key: "avg_age", title: "平均年龄" },
          dimensions: [
            explained(
              "org_name",
              "组织",
              [
                {
                  key: "Org A",
                  status: "active",
                  current: 33,
                  reference: 32.5,
                  delta: 0.5,
                  contribution: null,
                  share: null,
                },
                {
                  key: "Org C",
                  status: "new",
                  current: 29,
                  reference: null,
                  delta: null,
                  contribution: null,
                  share: null,
                },
              ],
              { conservation: "non_partitioning", signal: null },
            ),
          ],
        }}
      />,
    );
    expect(reading(container)?.dataset.conservation).toBe("non_partitioning");
    expect(reading(container)?.textContent).toContain("不能相加成总量");
    expect(Array.from(container.querySelectorAll("th"), (th) => th.textContent)).toEqual([
      "组织",
      "",
      "差值",
      "对照 → 当前",
    ]);
    // One dimension has no other to be added up with.
    expect(container.querySelector('[data-note="orthogonal"]')).toBeNull();
    // A group without both sides has no difference, rather than one of its whole value.
    expect(slice(container, "Org C").cells.slice(2)).toEqual(["—", "— → 29"]);
    expect(slice(container, "Org C").bar).toBeNull();
    // Nothing to choose between either: the table already names the one dimension.
    expect(container.querySelector('[aria-label^="拆解维度"]')).toBeNull();
  });

  test("一次只看一个维度，排序依据在提示里；受保护、跳过与未拆解的维度如实列出", async () => {
    const { container } = render(<AttributionPanel attribution={headcount} />);
    expect(exact(container, "组织").title).toBe("分组间差异 175");
    expect(exact(container, "组织").getAttribute("aria-pressed")).toBe("true");
    expect(exact(container, "岗位序列").title).toBe("集中度 62.0%");
    await click(exact(container, "岗位序列"));
    expect(container.querySelector('[data-slice="Org A"]')).toBeNull();
    expect(slice(container, "技术").cells).toContain("+50");
    expect(container.textContent).toContain("按大小列出前 1 项，共 14 项；加总按全部分组核对。");

    const guarded = container.querySelector('[data-dimension-status="protected"]');
    expect(guarded?.textContent).toBe(`职级：${PROTECTED_REASON}`);
    expect(container.querySelector('[data-dimension-status="skipped"]')?.textContent).toBe(
      "城市：该维度的查询没有成功",
    );
    expect(container.textContent).toContain("另有未拆解的维度：性别");
    expect(container.textContent).not.toContain("其他");
  });

  test("没有任何维度可以展示时说明原因，不留空表", () => {
    const html = renderHtml(
      <AttributionPanel
        attribution={{
          ...headcount,
          dimensions: [withheld],
          unexplored: [],
          redacted_dimensions: 2,
        }}
      />,
    );
    expect(html).toContain("没有可以展示的分解维度");
    expect(html).toContain(PROTECTED_REASON);
    expect(html).toContain("另有 2 个维度因当前权限不再显示");
    expect(html).not.toContain("<table");
  });

  test("只有可以改指标的界面才给出指标切换", async () => {
    const fixed = render(<AttributionPanel attribution={headcount} />);
    expect(measureOf(fixed.container)).toBeUndefined();
    const asked: string[] = [];
    const { container } = render(
      <AttributionCard
        attribution={headcount}
        host={{ feedback: { error: "无权访问" } }}
        onMeasure={(measure) => void asked.push(measure)}
      />,
    );
    expect(container.querySelector("h2")?.textContent).toBe(headcount.title);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("无权访问");
    await pickMeasure(container, "离职率");
    expect(asked).toEqual(["leave_rate"]);
  });

  test("归因的指标切换菜单显示各自的单位", async () => {
    const amount = {
      key: "amount",
      title: "总额",
      value_unit: { symbol: "元", scale: "万" },
    } as const;
    const average = {
      key: "average",
      title: "人均费用",
      quantity: "rate",
      value_unit: { symbol: "元/人月" },
    } as const;
    const asked: string[] = [];
    const { container } = render(
      <AttributionPanel
        attribution={{ ...headcount, measure: amount, measures: [amount, average] }}
        onMeasure={(measure) => void asked.push(measure)}
      />,
    );
    expect(container.textContent).toContain("总额（万元）");
    await pickMeasure(container, "人均费用（元/人月）");
    expect(asked).toEqual(["average"]);
  });
});

describe("卡片上的归因拆解", () => {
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
    ).toBe(false);
    const overTime = { ...trend, reading: regroupable.reading };
    expect(offered(<CrystalBoxCard payload={overTime} host={explains} />)).toBe(false);

    // A metric with an unpinned intrinsic axis offers no attribution until pinned to one value.
    const intrinsic = structuredClone(regroupable);
    intrinsic.view_spec.group_by = [];
    intrinsic.reading.uses.headcount!.grouping!.value = [];
    intrinsic.reading.uses.leave_rate!.grouping!.value = [];
    expect(offered(<CrystalBoxCard payload={intrinsic} host={explains} />)).toBe(false);
    const pinned = {
      ...intrinsic,
      view_spec: {
        ...intrinsic.view_spec,
        filters: [{ column: "org_name", op: "eq" as const, value: "Org A" }],
      },
    };
    expect(offered(<CrystalBoxCard payload={pinned} host={explains} />)).toBe(true);

    // Mixed card: focusing an unexplainable measure hides the button; focusing the explainable one shows it.
    const mixed = structuredClone(regroupable);
    mixed.reading.uses.leave_rate!.site.step = "leave_rate";
    mixed.reading.uses.leave_rate!.grouping = { value: [] };
    expect(offered(<CrystalBoxCard payload={asChart(mixed, "leave_rate")} host={explains} />)).toBe(
      false,
    );
    expect(offered(<CrystalBoxCard payload={asChart(mixed, "headcount")} host={explains} />)).toBe(
      true,
    );
  });

  test("首次展开才计算，收起再展开沿用结果；切换归因指标时清空旧结果，收起后按舞台目标重开", async () => {
    const asked: { measure?: string }[] = [];
    let answer = deferred<AttributionPayload>();
    const explain = (input: { measure?: string }) => {
      asked.push(input);
      return answer.promise;
    };
    const { container } = render(
      <CrystalBoxCard payload={regroupable} host={{ ...host, explain }} />,
    );
    const panel = () => container.querySelector('[data-attribution="panel"]');
    expect(asked).toEqual([]);
    await click(button(container, "归因拆解"));
    expect(asked).toEqual([{ measure: "headcount" }]);
    expect(panel()?.getAttribute("aria-busy")).toBe("true");
    answer.resolve(headcount);
    await click(container);
    expect(slice(panel()!, "Org A").cells).toContain("+200");

    const toggle = button(container, "收起归因");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(panel()!.id);
    await click(toggle);
    expect(panel()).toBeNull();
    await click(button(container, "归因拆解"));
    expect(asked).toHaveLength(1);

    answer = deferred();
    await pickMeasure(panel()!, "离职率");
    expect(asked.at(-1)).toEqual({ measure: "leave_rate" });
    expect(panel()?.textContent).not.toContain("+200");
    answer.resolve(leaveRate);
    await click(container);
    expect(reading(panel()!)?.dataset.conservation).toBe("ratio_bennet");
    await click(button(container, "收起归因"));
    answer = deferred();
    await click(button(container, "归因拆解"));
    expect(asked.at(-1)).toEqual({ measure: "headcount" });
    expect(panel()?.textContent).not.toContain("离职率");
    answer.resolve(headcount);
    await click(container);
    expect(slice(panel()!, "Org A").cells).toContain("+200");
  });

  test("图表聚焦不可归因列后切回表格，入口仍指向首个可归因指标", async () => {
    const mixed = structuredClone(regroupable);
    mixed.reading.uses.leave_rate!.site.step = "leave_rate";
    mixed.reading.uses.leave_rate!.grouping = { value: [] };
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
    await click(button(container, "归因拆解"));
    expect(asked).toEqual(["headcount"]);
  });

  test("拆解读者正在看的指标", async () => {
    const asked: { measure?: string }[] = [];
    const explain = async (input: { measure?: string }) => {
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
    await click(button(container, "归因拆解"));
    expect(asked).toEqual([{ measure: "leave_rate" }]);
    await presentation(container, "表格");
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    await click(button(container, "归因拆解"));
    expect(asked).toEqual([{ measure: "leave_rate" }, { measure: "headcount" }]);
    await click(button(container, "收起归因"));
    await presentation(container, "图表");
    await click(button(container, "归因拆解"));
    expect(asked.map((a) => a.measure)).toEqual(["leave_rate", "headcount", "leave_rate"]);
    asked.length = 0;
    cleanup();

    const focused = asChart(compared, "leave_rate");
    const saved = render(<CrystalBoxCard payload={focused} host={{ ...host, explain }} />);
    await click(button(saved.container, "归因拆解"));
    expect(asked).toEqual([{ measure: "leave_rate" }]);
  });

  test("失败时显示原因，可就地重试；换了运行即中止在途请求并收起", async () => {
    const signals: AbortSignal[] = [];
    let answer: () => Promise<AttributionPayload> = () => Promise.reject(new Error("查询超时"));
    const explain = (_: { measure?: string }, signal: AbortSignal) => {
      signals.push(signal);
      return answer();
    };
    const card = (run_id: string) => (
      <CrystalBoxCard payload={{ ...regroupable, run_id }} host={{ ...host, explain }} />
    );
    const { container, rerender } = render(card("run-1"));
    await click(button(container, "归因拆解"));
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("查询超时");
    answer = () => new Promise(() => {});
    await click(button(container, "重试"));
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    rerender(card("run-2"));
    expect(signals[1]!.aborted).toBe(true);
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    expect(button(container, "归因拆解").getAttribute("aria-expanded")).toBe("false");
  });
});
