import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, renderHtml } from "./_dom.ts";
import {
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  type AttributionSlice,
  ORTHOGONAL_DIMENSIONS_NOTE,
  PROTECTED_REASON,
} from "@pa/kernel/protocol";
import { AttributionCard } from "../src/components/AttributionCard.tsx";
import { AttributionPanel } from "../src/components/AttributionPanel.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
  button,
  click,
  deferred,
  dimensions as catalog,
  exact,
  labelled,
  pointCard,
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
    cells: Array.from(row.querySelectorAll("td"), (c) => c.textContent),
    bar: row.querySelector<HTMLElement>("[data-bar]"),
    badge: row.querySelector("[data-slice-status]")?.textContent,
  };
};
const headers = (scope: ParentNode) =>
  Array.from(scope.querySelectorAll("th"), (c) => c.textContent).filter(Boolean);
const conservation = (scope: ParentNode) => scope.querySelector("[data-conservation]")?.textContent;

test("测试用的归因结果都符合协议", () => {
  for (const payload of [headcount, leaveRate])
    expect(AttributionPayloadSchema.parse(payload)).toEqual(payload);
});

describe("归因面板", () => {
  test("可加总量：先给出两侧总量与差值，再按分组列出正负贡献", () => {
    const { container } = render(<AttributionPanel attribution={headcount} />);
    expect(container.textContent).toContain("2,000 → 2,100");
    expect(container.textContent).toContain("+100");
    expect(container.textContent).toContain("2025-11 → 2026-11");
    expect(container.textContent).toContain(ORTHOGONAL_DIMENSIONS_NOTE);
    expect(conservation(container)).toBe("严格加总守恒");
    expect(headers(container)).toEqual(["组织", "贡献", "占总变化", "对照 → 当前"]);

    const [grown, shrunk] = [slice(container, "Org A"), slice(container, "Org B")];
    expect(grown.cells).toEqual(["Org A", "", "+200", "200%", "1,200 → 1,400"]);
    expect(shrunk.cells).toEqual(["Org B", "", "−150", "−150%", "750 → 600"]);
    // Bars start at the middle and reach its edge at the largest contribution.
    expect(grown.bar?.dataset.bar).toBe("positive");
    expect([grown.bar?.style.left, grown.bar?.style.width]).toEqual(["50%", "50%"]);
    expect(shrunk.bar?.dataset.bar).toBe("negative");
    expect([shrunk.bar?.style.left, shrunk.bar?.style.width]).toEqual(["12.5%", "37.5%"]);
    expect(slice(container, "Org C").badge).toBe("新增");
    expect(slice(container, "—")).toMatchObject({
      badge: "消失",
      cells: ["—消失", "", "−50", "−50%", "50 → —"],
    });
  });

  test("比率总量：贡献拆成水平效应与结构效应，并给出权重的变化", () => {
    const { container } = render(<AttributionPanel attribution={leaveRate} />);
    expect(container.textContent).toContain("4% → 5%");
    expect(container.textContent).toContain("+1 pp");
    expect(conservation(container)).toBe("比率水平+结构守恒");
    expect(button(container, "组织").textContent).toBe("组织 · 分异 7.68 pp");
    expect(headers(container)).toEqual([
      "组织",
      "贡献",
      "水平效应",
      "结构效应",
      "占总变化",
      "对照 → 当前",
      "权重",
    ]);
    expect(slice(container, "Org A").cells.slice(2)).toEqual([
      "+1.25 pp",
      "+0.85 pp",
      "+0.4 pp",
      "125%",
      "5% → 6%",
      "60% → 70%",
    ]);
    expect(slice(container, "Org C").cells).toContain("−0.25 pp");
    expect(slice(container, "Org C").badge).toBe("新增");
  });

  test("比率的构成：条形是把整体拉高或拉低的幅度", () => {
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
    expect(headers(container)).toEqual(["组织", "拉动幅度", "占总量", "分组数值", "权重"]);
    expect(slice(container, "Org B").cells).toEqual(["Org B", "", "−1 pp", "30%", "3%", "50%"]);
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
    expect(conservation(container)).toBe("描述性切片");
    expect(headers(container)).toEqual(["组织", "差值", "对照 → 当前"]);
    expect(container.textContent).toContain("不能相加成总量");
    // A group without both sides has no difference, rather than one of its whole value.
    expect(slice(container, "Org C").cells.slice(2)).toEqual(["—", "— → 29"]);
    expect(slice(container, "Org C").bar).toBeNull();
    expect(exact(container, "组织")).toBeDefined();
  });

  test("一次只看一个维度，标出分异或集中度；受保护、跳过与未拆解的维度如实列出", async () => {
    const { container } = render(<AttributionPanel attribution={headcount} />);
    expect(labelled(container, "分解维度，按分异或集中程度排序")).toBeDefined();
    expect(button(container, "组织").textContent).toBe("组织 · 分异 175");
    expect(button(container, "组织").getAttribute("aria-pressed")).toBe("true");
    await click(button(container, "岗位序列 · 集中度 62%"));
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
    expect(fixed.container.querySelector('[aria-label="归因指标"]')).toBeNull();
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
    await click(exact(labelled(container, "归因指标"), "离职率"));
    expect(asked).toEqual(["leave_rate"]);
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
    const overTime = { ...trend, param_defs: regroupable.param_defs };
    expect(offered(<CrystalBoxCard payload={overTime} host={explains} />)).toBe(false);
  });

  test("首次展开才计算，收起再展开沿用结果；切换指标时保留当前结果直到新结果到达", async () => {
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
    await click(exact(labelled(container, "归因指标"), "离职率"));
    expect(asked.at(-1)).toEqual({ measure: "leave_rate" });
    expect(panel()?.textContent).toContain("+200");
    answer.resolve(leaveRate);
    await click(container);
    expect(conservation(panel()!)).toBe("比率水平+结构守恒");
  });

  test("拆解读者正在看的指标", async () => {
    const asked: { measure?: string }[] = [];
    const explain = async (input: { measure?: string }) => {
      asked.push(input);
      return leaveRate;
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
    await click(exact(container, "离职率"));
    expect(exact(container, "离职率").getAttribute("aria-pressed")).toBe("true");
    await click(button(container, "归因拆解"));
    expect(asked).toEqual([{ measure: "leave_rate" }]);
  });

  test("失败时显示原因，再次展开重新计算；换了运行即中止在途请求并收起", async () => {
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
    await click(button(container, "收起归因"));
    answer = () => new Promise(() => {});
    await click(button(container, "归因拆解"));
    expect(signals).toHaveLength(2);
    expect(signals[1]!.aborted).toBe(false);
    expect(container.querySelector('[role="alert"]')).toBeNull();

    rerender(card("run-2"));
    expect(signals[1]!.aborted).toBe(true);
    expect(container.querySelector('[data-attribution="panel"]')).toBeNull();
    expect(button(container, "归因拆解").getAttribute("aria-expanded")).toBe("false");
  });
});
