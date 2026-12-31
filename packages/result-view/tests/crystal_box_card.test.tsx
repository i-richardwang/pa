// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import type {
  BaselineComparison,
  CrystalBoxPayload,
  DimensionValues,
  QueryComparison,
} from "@pa/kernel/protocol";
import type { CrystalDrillCell } from "../src/card_host.ts";
import { compileCrystalChart } from "../src/compiler/crystal_chart.ts";
import { readoutModel } from "../src/compiler/readout.ts";
import { ReadingCard, RecordConditions } from "../src/components/ReadingCard.tsx";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
  base,
  calledWith,
  derived,
  pointCard,
  headcountPair,
  ratePair,
  regroupable,
  trend,
  wide,
  asTable,
  dimensions,
  orgDirectory,
  button,
  choose,
  hasPill,
  measureOf,
  pickMeasure,
  pill,
  popup,
  popupOpen,
  displayOffers,
  presentation,
  labelled,
  exact,
  click,
  type,
  pressEscape,
  openPill,
  openMenu,
  recorder,
  deferred,
} from "./_card.ts";
import {
  cardOf,
  column,
  define,
  figure,
  leaf,
  leavers,
  literal,
  op,
  read,
  rows,
  step,
  use,
} from "./_reading.ts";

test("官方认证的结果不加标记，只有派生与探索草稿才在标题旁说明；版本号不上屏", () => {
  const mark = (payload: CrystalBoxPayload) => {
    const { container } = render(<CrystalBoxCard payload={payload} />);
    const shown = [
      container.querySelector("article")!.getAttribute("data-trust"),
      container.querySelector("[data-trust-mark]")?.textContent,
    ];
    expect(container.querySelector("h2")!.parentElement!.textContent).not.toContain("v3");
    cleanup();
    return shown;
  };
  expect(mark(base)).toEqual(["certified", undefined]);
  expect(mark(derived)).toEqual(["derived", "基于官方派生"]);
  expect(mark({ ...base, trust_badge: "draft" })).toEqual(["draft", "探索草稿"]);
});

test("派生结果只用一行说明来源与改动数，差异与官方对比都要点开才看", async () => {
  const { container } = render(<CrystalBoxCard payload={derived} />);
  const origin = container.querySelector('[aria-label="派生来源"]')!;
  expect(origin.querySelector("p")?.textContent).toBe("基于「在职人数（按组织）」派生 · 1 处改动");
  expect(container.textContent).not.toContain("职级 = P5");
  await click(button(container, "查看差异"));
  expect(origin.textContent).toContain("职级 = P5");
  expect(origin.textContent).toContain("定义已变，名称「在职人数」沿用");
  await click(button(container, "收起差异"));
  expect(container.textContent).not.toContain("职级 = P5");
  expect(renderHtml(<CrystalBoxCard payload={base} />)).not.toContain("查看差异");
});

test("多个派生指标合成一句计数，展开后逐项分组；只改名称的如实说明", async () => {
  const [change] = derived.diffs!;
  const renamed = {
    ...change!,
    use_id: "m_1",
    unit_id: "m_1a2b3c4d",
    title: "期末人数",
    diff: {
      ...change!.diff,
      equivalence: "wording" as const,
      changes: [],
      steps: [],
    },
  };
  const { container } = render(
    <CrystalBoxCard payload={{ ...derived, diffs: [change!, renamed] }} />,
  );
  const origin = container.querySelector('[aria-label="派生来源"]')!;
  expect(origin.querySelector("p")?.textContent).toBe("含 2 项派生指标 · 1 处改动");
  await click(button(container, "查看差异"));
  expect(Array.from(origin.querySelectorAll("h4"), (h) => h.textContent)).toEqual([
    "P5 在职人数",
    "期末人数",
  ]);
  expect(labelled(container, "期末人数").textContent).toContain(
    "仅名称、说明、显示倍率或引用版本有调整，计算逻辑不变",
  );
  cleanup();
  const lone = render(<CrystalBoxCard payload={{ ...derived, diffs: [renamed] }} />);
  expect(labelled(lone.container, "派生来源").textContent).toContain(
    "仅名称、说明、显示倍率或引用版本有调整",
  );
});

test("治理条只在结果被改动时出现：人数不足的隐藏与未满观察期的排除", () => {
  const html = renderHtml(<CrystalBoxCard payload={base} />);
  expect(html).toContain("人数不足已隐藏 2 个单元格");
  expect(html).toContain(
    "在职人数 · 未满 18 个月观察期的样本已自动排除（2026年9月 2 条、2026年10月 3 条）",
  );
  expect(html).not.toContain("5 条");
  const [gate] = base.run_facts.gates;
  if (gate?.kind !== "censored") throw new Error("expected a censor gate");
  const [first, second] = gate.excluded;
  const censored = (excluded: typeof gate.excluded) =>
    renderHtml(
      <CrystalBoxCard
        payload={{ ...base, run_facts: { ...base.run_facts, gates: [{ ...gate, excluded }] } }}
      />,
    );
  const withheld = { ...second!, count: null };
  expect(censored([withheld])).toContain(
    "2026年10月 未满 18 个月观察期的样本已自动排除（排除数量受保护）",
  );
  expect(censored([first!, withheld])).toContain("2026年9月 2 条、2026年10月 排除数量受保护");
  const quiet = renderHtml(<CrystalBoxCard payload={pointCard} />);
  expect(quiet).not.toContain('data-governance="');
});

test("图表只提示当前度量受影响的观察期，回到全表仍能定位到该列", () => {
  const focused = (measure: string) =>
    renderHtml(
      <CrystalBoxCard
        payload={{
          ...trend,
          view_spec: {
            ...trend.view_spec,
            presentation: { plot: { kind: "series", layers: [{ measure }] } },
          },
        }}
      />,
    );
  expect(focused("headcount")).toContain('data-governance="censored"');
  expect(focused("leave_rate")).not.toContain('data-governance="censored"');
  expect(focused("leave_rate")).not.toContain('data-governance="starred"');
  expect(renderHtml(<CrystalBoxCard payload={asTable(trend)} />)).toContain(
    "在职人数 · 未满 18 个月观察期",
  );
});

test("表格以锁形标记呈现被隐藏的单元格并格式化比率", () => {
  const { container } = render(<CrystalBoxCard payload={asTable(base)} />);
  const suppressed = container.querySelectorAll('[data-suppressed="true"]');
  expect(suppressed.length).toBe(2);
  expect(suppressed[0]?.getAttribute("title")).toBe("样本量低于隐私保护阈值，已隐藏");
  expect(suppressed[0]?.textContent).toBe("—");
  expect(container.textContent).toContain("1,200");
  expect(container.textContent).toContain("4.2%");
});

test("单行纯指标结果以读数卡片呈现", () => {
  const html = renderHtml(
    <CrystalBoxCard
      payload={{
        ...base,
        clock: { kind: "point", at: "2026-10" },
        columns: [base.columns[2]!],
        rows: [{ headcount: { value: 42 } }],
      }}
    />,
  );
  expect(html).toContain('data-stage-kind="kpi"');
  expect(html).not.toContain("<table");
  expect(html).not.toContain("显示方式");
  expect(html).toContain("在职人数");
  expect(html).toContain("42");
  expect(html).toContain("2026年10月");
});

test("实名明细只由宿主出借：有 drilldown 时单元格可点，没有时给出去处提示", async () => {
  const cells: CrystalDrillCell[] = [];
  const { container } = render(
    <CrystalBoxCard payload={asTable(base)} host={{ drilldown: (cell) => cells.push(cell) }} />,
  );
  const drillable = container.querySelectorAll('button[data-drilldown-cell="true"]');
  expect(drillable.length).toBe(2);
  await click(drillable[0]!);
  expect(cells).toEqual([{ measure: "headcount", row: 0 }]);
  expect(container.querySelector("[data-drill-hint]")).toBeNull();
  cleanup();

  const locked = render(
    <CrystalBoxCard
      payload={asTable({ ...base, columns: base.columns.map(({ drilldown: _d, ...col }) => col) })}
      host={{ drilldown: () => undefined }}
    />,
  );
  expect(locked.container.querySelectorAll('button[data-drilldown-cell="true"]').length).toBe(0);
  expect(locked.container.querySelector("[data-drill-hint]")).toBeNull();
  cleanup();

  // A surface that cannot open links only says where the records live.
  const widget = render(
    <CrystalBoxCard payload={asTable(base)} host={{ edit: () => undefined }} />,
  );
  expect(widget.container.querySelectorAll('button[data-drilldown-cell="true"]').length).toBe(0);
  const hint = widget.container.querySelector("[data-drill-hint]");
  expect(hint?.textContent).toBe("实名明细需在 PA Studio 查看");
  // It stands beside the caliber, not among the conditions the reader can change.
  expect(hint?.closest('[aria-label="查询控件"]')).toBeNull();
});

test("名单显示目标读数的筛选和度量条件，分母记录排除分子的专属条件", () => {
  const where = op("=", column("绩效", "rating"), literal("A"));
  const group = rows("staff", [
    read("source", "员工", "月末"),
    step("level", { r: "filter", where: op("=", column("职级", "level"), literal("P5")) }),
  ]);
  const figures = { high: figure("高绩效", group, { where }), everyone: figure("全部", group) };
  const high = leaf({ figures }, "high");
  const ratio = op("/", high, leaf({ figures }, "everyone"));
  for (const denominator of [false, true]) {
    const reading = define([{ title: "高绩效", formula: denominator ? ratio : high }], {
      figures,
      rows: [group],
    });
    const payload: CrystalBoxPayload = {
      ...pointCard,
      reading: cardOf(use("metric", "high", reading, { key: "headcount" })),
      columns: [
        {
          ...pointCard.columns[1]!,
          drilldown: { kind: denominator ? "denominator" : "records", dimensions: [] },
        },
      ],
    };
    const text = renderHtml(<RecordConditions payload={payload} measure="headcount" />);
    expect(text).toContain("职级 = P5");
    expect(text.includes("绩效 = A")).toBe(!denominator);
  }
});

test("单个数字的操作区分人员名单、分母和构成记录，外部宿主只提供跳转", async () => {
  const cells: CrystalDrillCell[] = [];
  const card = (kind: "records" | "denominator" | "people"): CrystalBoxPayload => ({
    ...pointCard,
    columns: [{ ...pointCard.columns[1]!, drilldown: { kind, dimensions: [] } }],
    rows: [{ headcount: { value: 3 } }],
  });
  const local = { drilldown: (cell: CrystalDrillCell) => cells.push(cell) };
  const { container, rerender, getByRole } = render(
    <CrystalBoxCard payload={card("people")} host={local} />,
  );
  expect(container.querySelector("[data-drilldown-cell]")?.getAttribute("title")).toContain(
    "人员名单",
  );
  await click(getByRole("button", { name: "查看人员名单" }));
  expect(cells).toEqual([{ measure: "headcount", row: 0 }]);
  rerender(<CrystalBoxCard payload={card("denominator")} host={local} />);
  expect(getByRole("button", { name: "查看分母记录" })).toBeTruthy();
  rerender(
    <CrystalBoxCard payload={card("records")} host={{ openRecordsLink: local.drilldown }} />,
  );
  await click(getByRole("button", { name: "在 PA Studio 中查看构成记录" }));
  expect(cells).toHaveLength(2);
  rerender(
    <CrystalBoxCard
      payload={{
        ...card("people"),
        rows: [{ headcount: { value: null, suppressed: true } }],
      }}
      host={local}
    />,
  );
  expect(container.querySelector("[data-drilldown-cell]")).toBeNull();
  expect(container.textContent).not.toContain("查看人员名单");
});

test("视图说明仅在运行依据中展示一次，不列出全部指标", async () => {
  const description = "各列使用同一观察范围。";
  const { container } = render(<CrystalBoxCard payload={asTable({ ...pointCard, description })} />);
  expect(container.textContent).not.toContain(description);
  expect(container.textContent).not.toContain("口径说明");
  const toggle = button(container, "运行依据");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(container.textContent?.split(description)).toHaveLength(2);
  expect(container.textContent).toContain("2026年11月员工月末快照");
  expect(container.querySelector("[data-reading]")).toBeNull();
});

test("同一版本的两次引用各带本次实参", async () => {
  const source = base.reading.uses.headcount!;
  const calls = ["P5", "P6"].map((level) => {
    const key = level.toLowerCase();
    return {
      ...source,
      key,
      site: { step: key },
      bound_args: { level: { ...source.bound_args.level!, value: level } },
    };
  });
  const payload = asTable({
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      metrics: calls.map(({ key, bound_args, unit_id, version }) => ({
        unit_id,
        version,
        as: key,
        params: { level: bound_args.level.value },
      })),
    },
    columns: [
      pointCard.columns[0]!,
      ...calls.map(({ key, bound_args }) => ({
        ...pointCard.columns[1]!,
        key,
        title: `在职人数（${bound_args.level.value}）`,
      })),
    ],
    rows: pointCard.rows.map(({ org_name }) => ({
      org_name: org_name!,
      p5: { value: 18 },
      p6: { value: 20 },
    })),
    reading: cardOf(...calls),
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const header = container.querySelector("thead")!;
  for (const level of ["P5", "P6"]) {
    await click(exact(header, `在职人数（${level}）`));
    const detail = popup(`「在职人数（${level}）」的口径`);
    expect(detail.textContent).toContain(`职级 = ${level}`);
    expect(detail.querySelector("pre")).toBeNull();
    await pressEscape();
  }
});

test("别名与多列共用同一套列口径，只有派生列提示名称沿用和差异", async () => {
  const headcount = base.reading.uses.headcount!.reading;
  const derivedUse = use("p5", "m_0a1b2c3d", headcount, {
    key: "p5",
    title: "P5 在职人数",
    measure_key: "headcount",
    measure_title: "在职人数",
    status: "derived",
  });
  const official = use("left", "leavers", leavers, { key: "left" });
  for (const calls of [[derivedUse], [official, derivedUse], [derivedUse, official]]) {
    const payload = asTable({
      ...derived,
      columns: [
        pointCard.columns[0]!,
        ...calls.map(({ key, title }) => ({ ...pointCard.columns[1]!, key, title })),
      ],
      rows: pointCard.rows.map((row) => ({
        org_name: row.org_name!,
        p5: row.headcount!,
        left: { value: 2 },
      })),
      view_spec: {
        ...derived.view_spec,
        metrics: calls.map(({ unit_id, version, key }) => ({ unit_id, version, as: key })),
      },
      reading: cardOf(...calls),
      diffs: [{ ...derived.diffs![0]!, use_id: "p5" }],
    });
    const { container } = render(<CrystalBoxCard payload={payload} />);
    const header = container.querySelector("thead")!;
    await click(exact(header, "P5 在职人数"));
    const detail = popup("「P5 在职人数」的口径");
    expect(detail.querySelector("[data-reading] [data-name-kept]")).not.toBeNull();
    expect(detail.textContent).not.toContain("离职事件");
    await click(button(detail, "与官方指标的差异"));
    expect(detail.textContent).toContain("职级 = P5");
    await pressEscape();
    if (calls.length > 1) {
      await click(exact(header, "离职人数"));
      const other = popup("「离职人数」的口径");
      expect(other.textContent).toContain("离职事件");
      expect(other.querySelector("[data-name-kept]")).toBeNull();
    }
    cleanup();
  }
});

test("只读卡片的控件区只陈述：时点是静态文字，参数不可编辑，没有任何编辑入口", () => {
  const { container } = render(<CrystalBoxCard payload={pointCard} />);
  const controls = labelled(container, "查询控件");
  expect(controls.textContent).toContain("2026年11月");
  expect(controls.textContent).toContain("职级P5");
  const editable = Array.from(controls.querySelectorAll("button")).filter(
    (b) => !b.closest('[aria-label="显示方式"]'),
  );
  expect(editable).toHaveLength(0);
  for (const text of ["对比", "分组", "筛选", "排名", "添加", "让 AI 调整"])
    expect(controls.textContent).not.toContain(text);
  // With nothing to act on, what the figures are read at is still told.
  const bare = render(
    <CrystalBoxCard
      payload={{
        ...calledWith(pointCard, { bound_args: {} }),
        columns: pointCard.columns.map(({ drilldown: _d, ...col }) => col),
      }}
    />,
  );
  expect(labelled(bare.container, "查询控件").textContent).toContain("2026年11月");
});

test("参数胶囊就地编辑：提交为 params 补丁，空值给出提示，Esc 取消", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(container.querySelector('[data-capsules="live"]')).not.toBeNull();
  await click(pill(container, "职级"));
  const level = labelled(container, "职级") as HTMLInputElement;
  expect(level.value).toBe("P5");
  await type(level, "   ");
  await act(() => {
    fireEvent.submit(level.closest("form")!);
  });
  expect(patches).toEqual([]);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("请输入职级");
  await act(() => {
    fireEvent.keyDown(level, { key: "Escape" });
  });
  expect(container.querySelector('input[aria-label="职级"]')).toBeNull();

  await click(pill(container, "职级"));
  const again = labelled(container, "职级");
  await type(again, "P6");
  await act(() => {
    fireEvent.submit(again.closest("form")!);
  });
  expect(patches).toEqual([{ measure: "headcount", params: { level: "P6" } }]);
});

test("观察时点浮层：最新、近 N 月、今年以来与切回单点各发出一个 clock 补丁", async () => {
  const { patches, host } = recorder();
  const point = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(pill(point.container, "观察时点").textContent).toContain("2026年11月");
  let menu = await openPill(point.container, "观察时点", "选择观察时点");
  expect(menu.textContent).not.toContain("切回单点");
  await click(button(menu, "近 6 月"));
  expect(popupOpen("选择观察时点")).toBe(false);
  for (const preset of ["近 12 月", "近 3 月", "今年以来", "最新一期"]) {
    menu = await openPill(point.container, "观察时点", "选择观察时点");
    await click(button(menu, preset));
  }
  expect(patches).toEqual([
    { clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2025-12", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2026-09", to: "2026-11", grain: "month" } },
    { clock: { kind: "range", from: "2026-01", to: "2026-11", grain: "month" } },
    { clock: { kind: "latest" } },
  ]);
  cleanup();

  // A latest clock anchors its presets on the point it resolved to.
  const latest = render(
    <CrystalBoxCard payload={{ ...pointCard, clock: { kind: "latest" } }} host={host} />,
  );
  await click(button(await openPill(latest.container, "观察时点", "选择观察时点"), "近 6 月"));
  expect(patches.at(-1)).toEqual({
    clock: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
  });
  cleanup();

  const range = render(<CrystalBoxCard payload={base} host={host} />);
  await click(button(await openPill(range.container, "观察时点", "选择观察时点"), "切回单点"));
  expect(patches.at(-1)).toEqual({ clock: { kind: "point", at: "2026-10" } });
});

test("观察时点浮层的自定义输入：非法与倒置给出提示不提交，月区间与周区间按粒度提交", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "观察时点", "选择观察时点");
  const [from, to] = Array.from(menu.querySelectorAll("input")) as [
    HTMLInputElement,
    HTMLInputElement,
  ];
  expect(from.value).toBe("2026-11");
  expect(to.value).toBe("");
  const submit = () =>
    act(() => {
      fireEvent.submit(from.closest("form")!);
    });
  await type(from, "2026-13");
  await submit();
  expect(patches).toEqual([]);
  expect(from.getAttribute("aria-invalid")).toBe("true");
  expect(menu.querySelector('[role="alert"]')?.textContent).toContain("格式示例");
  await type(from, "");
  await submit();
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("请输入观察时点");
  await type(from, "2026-10");
  await type(to, "2026-06");
  await submit();
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("起点不能晚于终点");
  expect(patches).toEqual([]);
  await type(from, " 2026-06");
  await type(to, "2026-10 ");
  await submit();
  expect(patches).toEqual([
    { clock: { kind: "range", from: "2026-06", to: "2026-10", grain: "month" } },
  ]);
  expect(popupOpen("选择观察时点")).toBe(false);

  const weekly = await openPill(container, "观察时点", "选择观察时点");
  const [start, end] = Array.from(weekly.querySelectorAll("input"));
  await type(start!, "2026-10-04");
  await type(end!, "2026-10-25");
  await act(() => {
    fireEvent.submit(start!.closest("form")!);
  });
  expect(patches.at(-1)).toEqual({
    clock: { kind: "range", from: "2026-10-04", to: "2026-10-25", grain: "week" },
  });
});

test("对比控件：同比、环比、切片对照与取消对比都落在 compare_to 上", async () => {
  const { patches, host } = recorder({
    dimensions,
    listDimensionValues: async (column) => ({
      column,
      values: column === "org_name" ? ["Org A", "Org B", null] : [],
      truncated: false,
    }),
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect(hasPill(container, "对比")).toBe(false);
  let menu = await openPill(container, "对比", "选择对比方式");
  expect(button(menu, "无对比").getAttribute("aria-pressed")).toBe("true");
  await click(button(menu, "同比"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "环比"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "两年前同期"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "指定对照时间"));
  await click(button(menu, "固定时点"));
  await type(labelled(menu, "对照时点"), "2024-11");
  await click(button(menu, "应用对照时间"));
  menu = await openPill(container, "对比", "选择对比方式");
  await click(button(menu, "切片对照"));
  expect(menu.textContent).toContain("选择要筛选的列");
  await click(button(menu, "组织"));
  // A null candidate is not a membership value; "为空" is its own mode.
  expect(Array.from(menu.querySelectorAll("button[aria-pressed]"), (b) => b.textContent)).toEqual([
    "只看",
    "排除",
    "为空",
    "非空",
    "Org A",
    "Org B",
  ]);
  await click(button(menu, "Org B"));
  await click(button(menu, "应用对照"));
  expect(popupOpen("选择对比方式")).toBe(false);
  expect(patches).toEqual([
    { compare_to: "yoy" },
    { compare_to: "mom" },
    { compare_to: { shift: { years: -2 } } },
    { compare_to: { clock: { kind: "point", at: "2024-11" } } },
    { compare_to: { filters: [{ column: "org_name", op: "eq", value: "Org B" }] } },
  ]);
  cleanup();

  const peer: QueryComparison = {
    ...comparison.comparison,
    kind: "peer",
    reference_label: "组织：Org B",
  };
  const compared = render(
    <CrystalBoxCard payload={{ ...pointCard, comparison: peer }} host={host} />,
  );
  expect(pill(compared.container, "对比").textContent).toContain("切片对照");
  menu = await openPill(compared.container, "对比", "选择对比方式");
  expect(button(menu, "切片对照").getAttribute("aria-pressed")).toBe("true");
  expect(menu.textContent).toContain("当前对照：组织：Org B");
  await click(button(menu, "无对比"));
  expect(patches.at(-1)).toEqual({ compare_to: null });
});

test("分组控件：整行单选立即切换，交叉分组按选择顺序应用，整体清空分组", async () => {
  const { patches, host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  expect(pill(container, "分组").textContent).toContain("组织");
  let menu = await openPill(container, "分组", "选择分组维度");
  expect(menu.textContent).not.toContain("司龄");
  await click(button(menu, "部门"));
  expect(popupOpen("选择分组维度")).toBe(false);

  menu = await openPill(container, "分组", "选择分组维度");
  expect(button(menu, "组织").getAttribute("aria-pressed")).toBe("true");
  expect(button(menu, "组织").textContent).toBe("组织");
  await click(button(menu, "交叉分组"));
  await click(button(menu, "岗位序列"));
  expect(button(menu, "岗位序列").textContent).toBe("岗位序列2");
  expect(button(menu, "组织").textContent).toBe("组织1");
  expect(menu.textContent).toContain("已选 2 / 3");
  await click(button(menu, "是否管理者"));
  expect(button(menu, "部门").disabled).toBe(true);
  await click(button(menu, "是否管理者"));
  expect(button(menu, "部门").disabled).toBe(false);
  await click(button(menu, "应用"));

  menu = await openPill(container, "分组", "选择分组维度");
  await click(button(menu, "交叉分组"));
  await click(button(menu, "部门"));
  await click(button(menu, "取消"));
  expect(document.activeElement).toBe(button(menu, "交叉分组"));
  expect(menu.textContent).not.toContain("已选");
  await click(button(menu, "整体（不分组）"));
  expect(patches).toEqual([
    { group_by: ["dept_name"] },
    { group_by: ["org_name", "job_family"] },
    { group_by: [] },
  ]);
  cleanup();

  const ungrouped = { ...regroupable, view_spec: { ...regroupable.view_spec, group_by: [] } };
  const overall = render(
    <CrystalBoxCard
      payload={{ ...ungrouped, columns: ungrouped.columns.filter((c) => c.role !== "dimension") }}
      host={host}
    />,
  );
  expect(pill(overall.container, "分组").textContent).toContain("整体");
  menu = await openPill(overall.container, "分组", "选择分组维度");
  expect(button(menu, "整体（不分组）").querySelector("svg")).not.toBeNull();
  cleanup();

  const kept = render(<CrystalBoxCard payload={ungrouped} host={host} />);
  expect(pill(kept.container, "分组").textContent).toContain("组织");
  menu = await openPill(kept.container, "分组", "选择分组维度");
  expect(button(menu, "不追加分组").querySelector("svg")).not.toBeNull();
  expect(menu.textContent).toContain("保留组织");
  expect(() => button(menu, "组织")).toThrow();
  await click(button(menu, "部门"));
  expect(patches.at(-1)).toEqual({ group_by: ["dept_name"] });
  cleanup();

  // Appended axis next to an intrinsic axis shows both in the summary and only clears the appended one.
  const appended: CrystalBoxPayload = structuredClone(ungrouped);
  appended.view_spec.group_by = ["dept_name"];
  appended.columns = [
    ungrouped.columns[0]!,
    {
      key: "dept_name",
      title: "部门",
      scalar: "string",
      role: "dimension",
      suppressible: false,
    },
    ...ungrouped.columns.slice(1),
  ];
  for (const use of Object.values(appended.reading.uses)) use.grouping = { value: ["dept_name"] };
  const withAppended = render(<CrystalBoxCard payload={appended} host={host} />);
  expect(pill(withAppended.container, "分组").textContent).toContain("组织 × 部门");
  menu = await openPill(withAppended.container, "分组", "选择分组维度");
  expect(menu.textContent).toContain("保留组织");
  await click(button(menu, "不追加分组"));
  expect(patches.at(-1)).toEqual({ group_by: [] });
  cleanup();

  // When no extra groupable dimension exists beyond the fixed axis, no empty group popup is offered.
  const onlyFixed = render(
    <CrystalBoxCard payload={ungrouped} host={{ ...host, dimensions: [dimensions[0]!] }} />,
  );
  expect(hasPill(onlyFixed.container, "分组")).toBe(false);
  cleanup();

  // An axis intrinsic to one measure can be an explicit grouping for the other.
  const mixed = structuredClone(regroupable);
  const second = mixed.reading.uses.leave_rate!;
  second.site.step = second.key;
  second.grouping = { value: [] };
  const joined = render(<CrystalBoxCard payload={mixed} host={host} />);
  expect(pill(joined.container, "分组").textContent).toContain("组织");
  menu = await openPill(joined.container, "分组", "选择分组维度");
  expect(menu.textContent).toContain("保留组织");
  expect(() => button(menu, "组织")).toThrow();
  await click(button(menu, "部门"));
  expect(patches.at(-1)).toEqual({ group_by: ["org_name", "dept_name"] });
  cleanup();

  const mixedAppended = structuredClone(mixed);
  mixedAppended.view_spec.group_by = ["org_name", "dept_name"];
  mixedAppended.reading.uses.headcount!.grouping!.value = ["org_name", "dept_name"];
  mixedAppended.reading.uses.leave_rate!.grouping!.value = ["dept_name"];
  const joinedAppended = render(<CrystalBoxCard payload={mixedAppended} host={host} />);
  expect(pill(joinedAppended.container, "分组").textContent).toContain("组织 × 部门");
  menu = await openPill(joinedAppended.container, "分组", "选择分组维度");
  await click(button(menu, "不追加分组"));
  expect(patches.at(-1)).toEqual({ group_by: ["org_name"] });
  cleanup();

  // A metric whose grouping is part of its definition offers no grouping control and no drill.
  const fixed = render(
    <CrystalBoxCard
      payload={asTable(pointCard)}
      host={{ ...host, orgHierarchy: ["org_name", "dept_name"] }}
    />,
  );
  const controls = labelled(fixed.container, "查询控件");
  expect(controls.textContent).not.toContain("分组");
  await click(pill(fixed.container, "调整查询"));
  expect(popup("调整查询").textContent).toContain("筛选");
  expect(popup("调整查询").textContent).not.toContain("分组");
  expect(fixed.container.querySelector('button[title^="下钻查看"]')).toBeNull();
});

test("筛选编辑器：枚举、布尔与宿主取值多选，数值与日期按边界输入，空值无需取值", async () => {
  const asked: string[] = [];
  const { patches, host } = recorder({
    dimensions,
    listDimensionValues: async (column) => {
      asked.push(column);
      return { column, values: ["Org A", "Org B"], truncated: false };
    },
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const add = async (column: string) => {
    const menu = await openPill(container, "筛选", "添加筛选");
    await click(button(menu, column));
    return menu;
  };

  let menu = await add("岗位序列");
  expect(asked).toEqual([]);
  expect(button(menu, "应用筛选").hasAttribute("disabled")).toBe(true);
  await click(button(menu, "技术"));
  await click(button(menu, "运营"));
  expect(menu.textContent).toContain("只看 2 项");
  await click(button(menu, "应用筛选"));

  menu = await add("组织");
  expect(asked).toEqual(["org_name"]);
  await click(button(labelled(menu, "筛选方式"), "排除"));
  await click(button(menu, "Org B"));
  await click(button(menu, "应用筛选"));

  menu = await add("是否管理者");
  await click(exact(menu, "是"));
  await click(button(menu, "应用筛选"));

  menu = await add("司龄");
  expect(labelled(menu, "筛选方式").textContent).toContain("大于等于");
  await click(button(labelled(menu, "筛选方式"), "大于等于"));
  const bound = labelled(menu, "司龄边界");
  await type(bound, "三年");
  expect(bound.getAttribute("aria-invalid")).toBe("true");
  expect(button(menu, "应用筛选").hasAttribute("disabled")).toBe(true);
  await type(bound, "3");
  await click(button(menu, "应用筛选"));

  menu = await add("入职日期");
  expect(labelled(menu, "筛选方式").textContent).toContain("不早于");
  await type(labelled(menu, "入职日期取值"), "2026-01-01，2026-02-01");
  await click(button(menu, "应用筛选"));

  menu = await add("司龄");
  await click(button(labelled(menu, "筛选方式"), "为空"));
  expect(menu.querySelector("input")).toBeNull();
  await click(button(menu, "应用筛选"));

  expect(patches).toEqual([
    { filters: [{ column: "job_family", op: "in", values: ["技术", "运营"] }] },
    { filters: [{ column: "org_name", op: "neq", value: "Org B" }] },
    { filters: [{ column: "is_manager", op: "eq", value: true }] },
    { filters: [{ column: "tenure_years", op: "gte", value: 3 }] },
    { filters: [{ column: "hire_date", op: "in", values: ["2026-01-01", "2026-02-01"] }] },
    { filters: [{ column: "tenure_years", op: "is_null" }] },
  ]);
});

test("筛选胶囊：可改写、可移除，其余筛选原样保留；严格匿名源只留“只看”", async () => {
  const filtered: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      filters: [
        { column: "job_family", op: "eq", value: "技术" },
        { column: "tenure_years", op: "gte", value: 3 },
      ],
    },
  };
  const { patches, host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={filtered} host={host} />);
  const chips = container.querySelectorAll("[data-filter-chip]");
  expect(Array.from(chips, (chip) => chip.getAttribute("data-filter-chip"))).toEqual([
    "job_family",
    "tenure_years",
  ]);
  expect(chips[0]?.textContent).toContain("岗位序列：技术");
  await click(chips[0]!.querySelector("button")!);
  const editor = popup("编辑筛选 岗位序列");
  expect(button(editor, "技术").getAttribute("aria-pressed")).toBe("true");
  await click(button(editor, "产品"));
  await click(button(editor, "应用筛选"));
  await click(labelled(container, "移除筛选 司龄"));
  expect(patches).toEqual([
    {
      filters: [
        { column: "job_family", op: "in", values: ["技术", "产品"] },
        { column: "tenure_years", op: "gte", value: 3 },
      ],
    },
    { filters: [{ column: "job_family", op: "eq", value: "技术" }] },
  ]);
  cleanup();

  // Read-only: the filters are stated, never editable.
  const stated = render(<CrystalBoxCard payload={filtered} />);
  expect(stated.container.querySelectorAll("[data-filter-chip]").length).toBe(2);
  expect(stated.container.querySelector("[data-filter-chip] button")).toBeNull();
  cleanup();

  const anonymous = render(
    <CrystalBoxCard payload={pointCard} host={{ ...host, membershipOnly: true }} />,
  );
  const menu = await openPill(anonymous.container, "筛选", "添加筛选");
  await click(button(menu, "岗位序列"));
  expect(menu.querySelector('[aria-label="筛选方式"]')).toBeNull();
  await click(button(menu, "产品"));
  await click(button(menu, "应用筛选"));
  expect(patches.at(-1)).toEqual({
    filters: [{ column: "job_family", op: "eq", value: "产品" }],
  });
});

test("宿主取值读取失败时给出原因，读取中显示加载，关闭浮层即中止请求", async () => {
  const pending = deferred<DimensionValues>();
  const signals: AbortSignal[] = [];
  const { host } = recorder({
    dimensions,
    listDimensionValues: (_column, signal) => {
      signals.push(signal);
      return pending.promise;
    },
  });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  let menu = await openPill(container, "筛选", "添加筛选");
  await click(button(menu, "部门"));
  expect(menu.querySelector('[role="status"]')).not.toBeNull();
  await click(button(menu, "取消"));
  expect(signals[0]?.aborted).toBe(true);
  cleanup();

  const failing = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{
        ...host,
        listDimensionValues: () => Promise.reject(new Error("当前账号无权读取该列")),
      }}
    />,
  );
  menu = await openPill(failing.container, "筛选", "添加筛选");
  await click(button(menu, "部门"));
  expect(menu.querySelector('[role="alert"]')?.textContent).toBe("当前账号无权读取该列");
});

const sortedCard: CrystalBoxPayload = {
  ...base,
  clock: { kind: "point", at: "2026-10" },
  meta: { ...base.meta, clock_points: ["2026-10"] },
  columns: [{ ...base.columns[1]!, ordered_values: ["B", "C", "A"] }, ...base.columns.slice(2)],
  rows: ["C", "A", "B"].map((value, i) => ({
    org_name: { value },
    headcount: { value: [2, 1, 3][i]! },
    leave_rate: { value: 0.5 - i / 10 },
  })),
  view_spec: {
    id: "rank",
    title: "排行",
    space: "personal",
    metrics: base.view_spec.metrics,
    sort: [{ column: "leave_rate", direction: "desc" }],
  },
  overall_row: { headcount: { value: 6 } },
};

test("排名与前 N 项：选列、方向和数量一次提交，非法数量不可提交，可一键清除", async () => {
  const { patches, host } = recorder();
  const { container } = render(<CrystalBoxCard payload={sortedCard} host={host} />);
  expect(pill(container, "排名").textContent).toContain("离职率降序");
  const menu = await openPill(container, "排名", "排名与前 N 项");
  const columns = labelled(menu, "排名依据");
  expect(button(columns, "离职率").getAttribute("aria-pressed")).toBe("true");
  await click(button(columns, "在职人数"));
  await click(button(labelled(menu, "排名方向"), "升序"));
  const limit = menu.querySelector("input")!;
  await type(limit, "0");
  expect(limit.getAttribute("aria-invalid")).toBe("true");
  expect(button(menu, "应用排名").hasAttribute("disabled")).toBe(true);
  await type(limit, "2");
  await act(() => {
    fireEvent.submit(limit.closest("form")!);
  });
  expect(patches).toEqual([{ sort: [{ column: "headcount", direction: "asc" }], limit: 2 }]);

  const again = await openPill(container, "排名", "排名与前 N 项");
  await click(button(labelled(again, "排名依据"), "默认顺序"));
  expect(again.querySelector('[aria-label="排名方向"]')).toBeNull();
  await act(() => {
    fireEvent.submit(again.querySelector("form")!);
  });
  expect(patches.at(-1)).toEqual({ sort: [], limit: null });
  await click(button(await openPill(container, "排名", "排名与前 N 项"), "清除排名与限制"));
  expect(patches.at(-1)).toEqual({ sort: [], limit: null });
  cleanup();

  const limited = render(
    <CrystalBoxCard
      payload={{ ...sortedCard, view_spec: { ...sortedCard.view_spec, limit: 5 } }}
      host={host}
    />,
  );
  expect(pill(limited.container, "排名").textContent).toContain("离职率降序 · 前 5 项");
  cleanup();

  // A single value or a pure time series has no rows to rank.
  const single = render(
    <CrystalBoxCard
      payload={{
        ...pointCard,
        columns: [pointCard.columns[1]!],
        rows: [{ headcount: { value: 1 } }],
      }}
      host={host}
    />,
  );
  await click(pill(single.container, "调整查询"));
  expect(popup("调整查询").textContent).not.toContain("排名");
});

test("增减指标：调序、移除与搜索添加后整组提交为 metrics", async () => {
  const { patches, host } = recorder({
    availableMetrics: [
      { id: "headcount_by_org", title: "在职人数" },
      { id: "leave_rate", title: "离职率" },
      { id: "span_of_control", title: "管理幅度" },
    ],
  });
  const payload: CrystalBoxPayload = {
    ...pointCard,
    view_spec: {
      ...pointCard.view_spec,
      metrics: [{ unit_id: "headcount_by_org", version: "3" }, { unit_id: "leave_rate" }],
    },
  };
  const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
  expect(pill(container, "指标").textContent).toContain("2 项");
  const menu = await openPill(container, "指标", "增减指标");
  expect(labelled(menu, "上移 在职人数").hasAttribute("disabled")).toBe(true);
  expect(labelled(menu, "下移 离职率").hasAttribute("disabled")).toBe(true);
  expect(menu.textContent).not.toContain("没有可添加的指标");
  await type(labelled(menu, "搜索可添加指标"), "幅度");
  await click(button(menu, "管理幅度"));
  expect(menu.textContent).toContain("共 3 项指标");
  expect(menu.textContent).toContain("没有匹配的指标可添加");
  await click(labelled(menu, "上移 管理幅度"));
  await click(labelled(menu, "移除 在职人数"));
  await click(button(menu, "更新指标"));
  expect(patches).toEqual([
    { metrics: [{ unit_id: "span_of_control" }, { unit_id: "leave_rate" }] },
  ]);

  const last = await openPill(container, "指标", "增减指标");
  await click(labelled(last, "移除 离职率"));
  // A card keeps at least one metric.
  expect(labelled(last, "移除 在职人数").hasAttribute("disabled")).toBe(true);
  await click(button(last, "取消"));
  expect(patches.length).toBe(1);
});

test("组织范围：勾选组织与逐级展开的部门后显式应用，清除回到全部可见范围", async () => {
  const { patches, host } = recorder({ orgDirectory });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  const menu = await openPill(container, "组织范围", "选择组织范围");
  expect(menu.textContent).not.toContain("平台组");
  expect(menu.textContent).not.toContain("清除组织范围");
  // Two lists under their own names, so a department never reads as part of the last organization.
  expect(menu.textContent).toMatch(/组织Org AOrg B部门.*研发部/);
  await click(button(menu, "Org B"));
  await click(labelled(menu, "展开 研发部"));
  expect(labelled(menu, "收起 研发部").getAttribute("aria-expanded")).toBe("true");
  await click(button(menu, "平台组"));
  expect(menu.textContent).toContain("已选 2 项");
  expect(patches).toEqual([]);
  await click(button(menu, "应用范围"));
  expect(patches).toEqual([
    { org_scope: [{ kind: "scoped", organizations: ["Org B"], department_ids: ["d2"] }] },
  ]);
  cleanup();

  const within = (org_scope: NonNullable<CrystalBoxPayload["view_spec"]["org_scope"]>) => ({
    ...pointCard,
    department_labels: { d2: "平台组" },
    view_spec: { ...pointCard.view_spec, org_scope },
  });
  const scoped = render(
    <CrystalBoxCard payload={within([{ kind: "scoped", organizations: ["Org A"] }])} host={host} />,
  );
  expect(pill(scoped.container, "组织范围").textContent).toContain("Org A");
  const narrowed = await openPill(scoped.container, "组织范围", "选择组织范围");
  expect(button(narrowed, "Org A").getAttribute("aria-pressed")).toBe("true");
  await type(labelled(narrowed, "搜索组织或部门"), "平台");
  expect(narrowed.textContent).toContain("研发部");
  expect(narrowed.textContent).toContain("平台组");
  expect(narrowed.textContent).not.toContain("Org B");
  await type(labelled(narrowed, "搜索组织或部门"), "不存在");
  expect(narrowed.textContent).toContain("没有匹配的组织或部门");
  await type(labelled(narrowed, "搜索组织或部门"), "平台");
  await click(button(narrowed, "平台组"));
  await click(button(narrowed, "应用范围"));
  expect(patches.at(-1)).toEqual({
    org_scope: [{ kind: "scoped", organizations: ["Org A"], department_ids: ["d2"] }],
  });
  await click(button(await openPill(scoped.container, "组织范围", "选择组织范围"), "清除组织范围"));
  expect(patches.at(-1)).toEqual({ org_scope: null });
  cleanup();

  // A tile's own scope under a board viewport reads as an intersection; choosing by hand starts
  // from nothing and replaces every clause with the one chosen.
  const layered = render(
    <CrystalBoxCard
      payload={within([
        { kind: "scoped", department_ids: ["d2"] },
        { kind: "scoped", organizations: ["Org A"] },
      ])}
      host={host}
    />,
  );
  expect(pill(layered.container, "组织范围").textContent).toContain("平台组 ∩ Org A");
  const both = await openPill(layered.container, "组织范围", "选择组织范围");
  expect(button(both, "Org A").getAttribute("aria-pressed")).toBe("false");
  await click(button(both, "Org B"));
  await click(button(both, "应用范围"));
  expect(patches.at(-1)).toEqual({
    org_scope: [{ kind: "scoped", organizations: ["Org B"], department_ids: [] }],
  });
  cleanup();

  // No directory, no narrowing control.
  const none = render(<CrystalBoxCard payload={pointCard} host={recorder().host} />);
  await click(pill(none.container, "调整查询"));
  expect(popup("调整查询").textContent).not.toContain("组织范围");
});

test("组织层级下钻：点分组名进入下一级并钉住上级，返回按钮原路还原", async () => {
  const { patches, host } = recorder({
    dimensions,
    orgHierarchy: ["org_name", "dept_name"],
  });
  const { container } = render(<CrystalBoxCard payload={asTable(regroupable)} host={host} />);
  expect(container.textContent).not.toContain("返回");
  await click(
    labelled(container, "查询控件").parentElement!.querySelector(
      'button[title="下钻查看「Org A」下级部门"]',
    )!,
  );
  expect(patches).toEqual([
    { group_by: ["dept_name"], filters: [{ column: "org_name", op: "eq", value: "Org A" }] },
  ]);
  cleanup();

  const drilled = structuredClone(regroupable);
  drilled.columns = [
    { ...pointCard.columns[0]!, key: "dept_name", title: "部门" },
    pointCard.columns[1]!,
  ];
  drilled.rows = [
    { dept_name: { value: "研发部" }, headcount: { value: 700 } },
    { dept_name: { value: "销售部" }, headcount: { value: 500 } },
  ];
  drilled.view_spec = {
    ...pointCard.view_spec,
    group_by: ["dept_name"],
    filters: [
      { column: "org_name", op: "eq", value: "Org A" },
      { column: "job_family", op: "eq", value: "技术" },
    ],
  };
  for (const use of Object.values(drilled.reading.uses)) use.grouping = { value: ["dept_name"] };
  const deep = render(<CrystalBoxCard payload={drilled} host={host} />);
  const back = button(deep.container, "返回组织");
  expect(back.title).toBe("Org A · 按部门");
  await click(back);
  expect(patches.at(-1)).toEqual({
    group_by: ["org_name"],
    filters: [{ column: "job_family", op: "eq", value: "技术" }],
  });
  cleanup();

  // A metric whose grouping is part of its definition cannot be taken back up either.
  const fixed = renderHtml(
    <CrystalBoxCard payload={{ ...drilled, reading: pointCard.reading }} host={host} />,
  );
  expect(fixed).not.toContain("返回组织");
});

test("混合分支空值行在表格中可点击下钻并在卡片控件中一步返回，匿名源禁用空值下钻", async () => {
  const hybridDims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "dept_set", title: "部门集", scalar: "string" as const, groupable: true },
    { key: "org_l1", title: "一级部门", scalar: "string" as const, groupable: true },
  ];
  const hybridHierarchies = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  const atDeptSet = asTable(
    calledWith(
      {
        ...regroupable,
        view_spec: {
          ...regroupable.view_spec,
          group_by: ["dept_set"],
          filters: [{ column: "organization_name", op: "eq", value: "CTO" }],
        },
        columns: [
          {
            key: "dept_set",
            title: "部门集",
            scalar: "string",
            role: "dimension",
            suppressible: false,
          },
          regroupable.columns[1]!,
        ],
        rows: [
          { dept_set: { value: "云平台事业群" }, headcount: { value: 300 } },
          { dept_set: { value: null }, headcount: { value: 50 } },
        ],
      },
      {
        grouping: { value: ["dept_set"] },
        bound_args: {},
      },
    ),
  );
  const { patches, host } = recorder({
    dimensions: hybridDims,
    hierarchies: hybridHierarchies,
  });
  const { container } = render(<CrystalBoxCard payload={atDeptSet} host={host} />);
  const nullBtn = container.querySelector('button[title="下钻查看直属下级一级部门"]');
  expect(nullBtn).not.toBeNull();
  await click(nullBtn!);
  expect(patches).toEqual([
    {
      group_by: ["org_l1"],
      filters: [
        { column: "organization_name", op: "eq", value: "CTO" },
        { column: "dept_set", op: "is_null" },
      ],
    },
  ]);
  cleanup();

  // Anonymous source (membershipOnly) must NOT allow clicking the null row.
  const anon = render(
    <CrystalBoxCard payload={atDeptSet} host={{ ...host, membershipOnly: true }} />,
  );
  expect(anon.container.querySelector('button[title="下钻查看直属下级一级部门"]')).toBeNull();
});

test("多度量分组趋势先给全表，主动切到折线图后可切换指标", async () => {
  const compiled = compileCrystalChart(trend);
  expect(compiled?.chart.form).toBe("line");
  expect(compiled?.chart.categories.map((c) => c.label)).toEqual(["2026-09", "2026-10", "2026-11"]);
  expect(compiled?.chart.series.map((s) => s.name)).toEqual(["Org A", "Org B"]);
  // A suppressed cell is a gap in the series, never a number.
  expect(compiled?.chart.series[1]?.values).toEqual([500, null, 520]);

  const { container } = render(<CrystalBoxCard payload={trend} />);
  expect(container.querySelector("article")?.getAttribute("data-stage-kind")).toBe("grouped_trend");
  expect(container.querySelector('[data-stage="table"]')).not.toBeNull();
  await presentation(container, "图表");
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "line",
  );
  await pickMeasure(container, "离职率");
  expect(measureOf(container)).toBe("离职率");
  await presentation(container, "表格");
  expect(container.querySelector('[data-stage="table"] table')).not.toBeNull();
});

test("单时点分类对比自动编译为排名条形图", () => {
  const categorical: CrystalBoxPayload = {
    ...base,
    clock: { kind: "point", at: "2026-11" },
    columns: [base.columns[1]!, base.columns[2]!],
    rows: [
      { org_name: { value: "Org A" }, headcount: { value: 1200 } },
      { org_name: { value: "Org B" }, headcount: { value: 800 } },
      { org_name: { value: "Org C" }, headcount: { value: null, suppressed: true } },
    ],
    meta: { ...base.meta, clock_points: ["2026-11"], suppressed_cell_count: 1 },
  };
  const compiled = compileCrystalChart(categorical);
  expect(compiled?.chart.form).toBe("bar");
  expect(compiled?.chart.layout).toBe("rank");
  const { container } = render(<CrystalBoxCard payload={categorical} />);
  expect(container.querySelector('[data-stage="chart"]')?.getAttribute("data-chart-form")).toBe(
    "bar",
  );
  expect(container.querySelector("[data-suppressed]")?.textContent).toBe("已隐藏");
});

const comparison: BaselineComparison = {
  derived_run_id: "run-1",
  baseline_run_id: "run-base",
  parent: { id: "headcount_by_org", version: "3", title: "在职人数（按组织）" },
  baseline: { ...pointCard, run_id: "run-base", trust_badge: "certified" },
  comparison: {
    kind: "baseline",
    comparable: true,
    measure_pairs: [headcountPair, ratePair],
    current_label: "当前结果",
    reference_label: "官方 v3「在职人数（按组织）」",
    formula: "current - reference",
    reference_run_id: "run-base",
    reference_clock: pointCard.clock,
    reference_row_count: 2,
    deltas: [
      {
        key_values: { org_name: "Org A" },
        measure_key: "headcount",
        measure_title: "在职人数",
        quantity: "stock",
        reference_value: 1500,
        current_value: 1200,
        diff: -300,
        pct_change: -0.2,
      },
      {
        key_values: { org_name: "Org A" },
        measure_key: "leave_rate",
        measure_title: "离职率",
        quantity: "rate",
        reference_value: 0.06,
        current_value: 0.042,
        diff: -0.018,
        pct_change: -0.3,
      },
    ],
    suppressed_delta_count: 2,
  },
};

const derivedPoint: CrystalBoxPayload = {
  ...pointCard,
  trust_badge: "derived",
  diffs: derived.diffs,
};

test("派生卡片向宿主取官方指标：加载、差值面板（比率用百分点）与隐藏说明，再次展开不重取", async () => {
  const pending = deferred<BaselineComparison>();
  let calls = 0;
  const { container } = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: () => {
          calls += 1;
          return pending.promise;
        },
      }}
    />,
  );
  const toggle = button(container, "对比官方指标");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await click(toggle);
  expect(calls).toBe(1);
  expect(container.textContent).toContain("正在计算官方指标…");
  expect(button(container, "收起官方指标对比").getAttribute("aria-expanded")).toBe("true");
  await act(async () => {
    pending.resolve(comparison);
    await pending.promise;
  });
  const panel = container.querySelector('[data-baseline="panel"]');
  expect(panel?.textContent).not.toContain("正在计算官方指标…");
  expect(panel?.textContent).toContain("官方 v3「在职人数（按组织）」");
  const headcount = panel?.querySelector('[data-delta="headcount"]')?.textContent ?? "";
  expect(headcount).toContain("Org A");
  expect(headcount).toContain("1,500");
  expect(headcount).toContain("−300");
  expect(headcount).toContain("−20.0%");
  const rate = panel?.querySelector('[data-delta="leave_rate"]')?.textContent ?? "";
  expect(rate).toContain("6.0%");
  expect(rate).toContain("4.2%");
  expect(rate).toContain("−1.8 个百分点");
  expect(panel?.querySelector('[data-baseline="suppressed"]')?.textContent).toContain(
    "另有 2 个单元格因最小样本量保护未计算差值",
  );
  await click(button(container, "收起官方指标对比"));
  expect(container.querySelector('[data-baseline="panel"]')).toBeNull();
  await click(button(container, "对比官方指标"));
  expect(container.querySelector('[data-baseline="panel"]')).not.toBeNull();
  expect(calls).toBe(1);
});

test("官方指标算不出时给出原因并可重试，收起即中止在途请求，认证卡片不提供这项对比", async () => {
  let attempts = 0;
  const failed = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: () =>
          attempts++ ? Promise.resolve(comparison) : Promise.reject(new Error("官方指标不可用")),
      }}
    />,
  );
  await click(button(failed.container, "对比官方指标"));
  expect(
    failed.container.querySelector('[data-baseline="panel"] [role="alert"]')?.textContent,
  ).toBe("官方指标不可用");
  await click(button(failed.container, "重试"));
  const panel = failed.container.querySelector('[data-baseline="panel"]')!;
  expect(panel.querySelector('[role="alert"]')).toBeNull();
  expect(panel.querySelector("[data-delta]")).not.toBeNull();
  cleanup();

  const signals: AbortSignal[] = [];
  const pending = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: (signal) => {
          signals.push(signal);
          return new Promise(() => undefined);
        },
      }}
    />,
  );
  await click(button(pending.container, "对比官方指标"));
  await click(button(pending.container, "收起官方指标对比"));
  expect(signals[0]?.aborted).toBe(true);
  cleanup();

  const incomparable = render(
    <CrystalBoxCard
      payload={derivedPoint}
      host={{
        compareBaseline: async () => ({
          ...comparison,
          comparison: {
            ...comparison.comparison,
            comparable: false,
            deltas: [],
            note: "两侧指标量纲不同",
          },
        }),
      }}
    />,
  );
  await click(button(incomparable.container, "对比官方指标"));
  expect(incomparable.container.textContent).toContain("两侧指标量纲不同");
  expect(incomparable.container.textContent).not.toContain("分组维度不同");
  cleanup();

  const fetch = async () => comparison;
  expect(
    renderHtml(<CrystalBoxCard payload={pointCard} host={{ compareBaseline: fetch }} />),
  ).not.toContain("对比官方指标");
  expect(renderHtml(<CrystalBoxCard payload={derivedPoint} />)).not.toContain("对比官方指标");
});

test("不代发消息，页眉动作触发对应能力", async () => {
  const calls: string[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{
        exportCsv: () => calls.push("export"),
        pinToBoard: () => calls.push("pin"),
        saveView: () => calls.push("save"),
        saveMetric: () => calls.push("saveMetric"),
        certify: () => calls.push("certify"),
      }}
    />,
  );
  expect(container.querySelector('[aria-label="让 AI 调整"]')).toBeNull();
  for (const text of ["添加到看板", "存为视图"]) await choose(container, text);
  for (const text of ["存为个人指标", "发布为官方指标", "导出 CSV"]) await choose(container, text);
  expect(calls).toEqual(["pin", "save", "saveMetric", "certify", "export"]);
  const bare = renderHtml(<CrystalBoxCard payload={pointCard} />);
  for (const text of ["导出 CSV", "添加到看板", "存为视图", "存为个人指标", "发布为官方指标"])
    expect(bare).not.toContain(text);
});

test("重算中保留原表格并禁用操作，操作失败以可关闭提示呈现而不清空卡片", async () => {
  let dismissed = 0;
  const drills: CrystalDrillCell[] = [];
  const { container } = render(
    <CrystalBoxCard
      payload={regroupable}
      host={{
        busy: true,
        edit: () => undefined,
        dimensions,
        orgDirectory,
        drilldown: (cell) => drills.push(cell),
        exportCsv: () => undefined,
        feedback: { error: "当前账号无权查看该组织", dismiss: () => (dismissed += 1) },
      }}
    />,
  );
  expect(container.querySelector("article")?.getAttribute("aria-busy")).toBe("true");
  expect(container.querySelector('[data-stage="table"]')).not.toBeNull();
  expect(container.querySelector('[role="status"][aria-label="重算进度"]')?.textContent).toContain(
    "正在重算，仍显示上次结果",
  );
  for (const label of ["观察时点", "分组", "职级", "调整查询"])
    expect(pill(container, label).matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(button(await openMenu(container, "更多操作"), "导出 CSV").hasAttribute("disabled")).toBe(
    true,
  );
  await pressEscape();
  await click(pill(container, "观察时点"));
  expect(popupOpen("选择观察时点")).toBe(false);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "当前账号无权查看该组织",
  );
  await click(labelled(container, "关闭提示"));
  expect(dismissed).toBe(1);
  cleanup();
  const noticed = render(
    <CrystalBoxCard payload={pointCard} host={{ feedback: { notice: "已复制当前结果引用" } }} />,
  );
  expect(noticed.container.querySelector('footer [role="status"]')?.textContent).toBe(
    "已复制当前结果引用",
  );
});

test("没有可读的数字时不提供归因拆解与导出", async () => {
  const host = { ...recorder({ dimensions }).host, exportCsv: () => undefined };
  const { container, rerender } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  expect((await openMenu(container, "更多操作")).textContent).toContain("导出 CSV");
  await pressEscape();
  rerender(<CrystalBoxCard payload={{ ...pointCard, rows: [] }} host={host} />);
  expect(container.querySelector('[aria-label="更多操作"]')).toBeNull();
  expect(container.querySelector('[aria-label="归因拆解"]')).toBeNull();
});

test("嵌入阅读卡省去标题框和查询控件并保留异常治理提示", () => {
  const tileHtml = renderHtml(<ReadingCard payload={pointCard} frame="standard" />);
  expect(tileHtml).toContain('data-trust="certified"');
  expect(tileHtml).not.toContain("<h2");
  expect(tileHtml).not.toContain("查询控件");
  expect(tileHtml).not.toContain("口径说明");
  expect(tileHtml).not.toContain("全屏");

  const suppressedHtml = renderHtml(
    <ReadingCard
      payload={{ ...pointCard, meta: { ...pointCard.meta, suppressed_cell_count: 3 } }}
      frame="standard"
    />,
  );
  expect(suppressedHtml).toContain("人数不足已隐藏 3 个单元格");
});

test("查询卡片展示六类对比、分期与整体差值、保护和不可比说明", async () => {
  const delta = {
    measure_key: "leave_rate",
    measure_title: "离职率",
    quantity: "rate" as const,
    reference_value: 0.06,
    current_value: 0.042,
    diff: -0.018,
    pct_change: -0.3,
    key_values: {},
  };
  const queried: QueryComparison = {
    kind: "baseline",
    current_label: "本期",
    reference_label: "上期",
    formula: "current - reference",
    reference_clock: { kind: "latest" },
    reference_run_id: "ref",
    reference_row_count: 2,
    comparable: true,
    suppressed_delta_count: 1,
    measure_pairs: [
      { current: ratePair.current, reference: { key: "active_rate", title: "主动离职率" } },
    ],
    overall_delta: [delta],
    deltas: [
      {
        ...delta,
        key_values: { org_name: "Org A" },
        clock_label: "2026-10",
        reference_clock_label: "2025-10",
      },
    ],
  };
  for (const kind of ["baseline", "latest", "yoy", "mom", "run", "peer"] as const) {
    const { container } = render(
      <CrystalBoxCard
        payload={{ ...derived, comparison: { ...queried, kind } }}
        host={{ compareBaseline: async () => comparison }}
      />,
    );
    const panel = container.querySelector(`[data-comparison="${kind}"]`)!;
    expect(panel.querySelector("table")).toBeNull();
    expect(panel.textContent).toContain("最小样本量");
    expect(container.querySelector("thead")?.textContent).toContain("主动离职率");
    expect(container.textContent?.includes("对比官方指标")).toBe(kind !== "baseline");
    cleanup();
  }
  // An incomparable reference opens by itself: the reason is the whole message.
  const unavailable = {
    ...queried,
    comparable: false,
    note: "请核对分组",
    deltas: [],
    overall_delta: undefined,
  };
  expect(renderHtml(<CrystalBoxCard payload={{ ...base, comparison: unavailable }} />)).toContain(
    "请核对分组",
  );
});

test("查询排序相同时沿用本地表头排序，显式改变查询排序时按新结果顺序展示", async () => {
  const { container, rerender } = render(<CrystalBoxCard payload={asTable(sortedCard)} />);
  await click(labelled(container.querySelector("thead")!, "按「在职人数」排序当前结果"));
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
  const next = { ...structuredClone(sortedCard), run_id: "same-order" };
  rerender(<CrystalBoxCard payload={asTable(next)} />);
  expect(labels()).toEqual(["B", "C", "A"]);
  const changed: CrystalBoxPayload = {
    ...next,
    run_id: "new-order",
    rows: next.rows.toReversed(),
    view_spec: { ...next.view_spec, sort: [{ column: "leave_rate", direction: "asc" }] },
  };
  rerender(<CrystalBoxCard payload={asTable(changed)} />);
  expect(labels()).toEqual(["B", "A", "C"]);
  expect(container.querySelector('[data-sort="chosen"]')).toBeNull();
  expect(container.querySelector('th[aria-sort="ascending"]')?.textContent).toContain("离职率");
  rerender(<CrystalBoxCard payload={asTable(next)} />);
  expect(labels()).toEqual(["C", "A", "B"]);
});

test("按次指标排序的表格在取消列头排序后恢复内核行序", async () => {
  const { container } = render(<CrystalBoxCard payload={sortedCard} />);
  await presentation(container, "表格");
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
  const sort = () =>
    click(labelled(container.querySelector("thead")!, "按「在职人数」排序当前结果"));
  expect(labels()).toEqual(["C", "A", "B"]);
  await sort();
  expect(labels()).toEqual(["B", "C", "A"]);
  await sort();
  expect(labels()).toEqual(["A", "C", "B"]);
  await sort();
  expect(labels()).toEqual(["C", "A", "B"]);
});

test("升序排名图和表格保持一致，限一行时仍显示整体基准", async () => {
  const payload: CrystalBoxPayload = {
    ...sortedCard,
    columns: sortedCard.columns.slice(0, 2),
    rows: [1, 0, 2].map((i) => sortedCard.rows[i]!),
    view_spec: { ...sortedCard.view_spec, sort: [{ column: "headcount", direction: "asc" }] },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr"), (r) => r.textContent?.match(/[ABC]/)?.[0]);
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  await presentation(container, "排行条");
  expect(labels().slice(0, 3)).toEqual(["A", "C", "B"]);
  await presentation(container, "表格");
  expect(labels()).toEqual(["A", "C", "B"]);
  const single = { ...payload, rows: payload.rows.slice(0, 1) };
  rerender(<CrystalBoxCard payload={single} />);
  expect(container.querySelector("tfoot")).toBeNull();
  rerender(
    <CrystalBoxCard payload={{ ...single, view_spec: { ...payload.view_spec, limit: 1 } }} />,
  );
  expect(container.querySelector("tfoot")?.textContent).toBe("整体6");
});

test("律 7 · 表格按维度和主度量降序展示内核行序，单行仍保留榜首与整体", async () => {
  for (const [column, indices] of [
    ["org_name", [0, 2, 1]],
    ["headcount", [2, 0, 1]],
  ] as const) {
    const rows = indices.map((i) => sortedCard.rows[i]!);
    const view_spec = { ...sortedCard.view_spec, sort: [{ column, direction: "desc" as const }] };
    const payload = { ...sortedCard, rows, view_spec };
    const { container, rerender, unmount } = render(<CrystalBoxCard payload={payload} />);
    await presentation(container, "表格");
    const labels = () =>
      Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent);
    expect(labels()).toEqual(rows.map((r) => String(r.org_name!.value)));
    rerender(
      <CrystalBoxCard
        payload={{ ...payload, rows: rows.slice(0, 1), view_spec: { ...view_spec, limit: 1 } }}
      />,
    );
    expect(labels()).toEqual([String(rows[0]!.org_name!.value)]);
    expect(container.querySelector("tfoot")?.textContent).toContain("整体");
    unmount();
  }
});

test("有负值的排行以零为中心，整体基准与受保护行按行标识", () => {
  const payload = {
    ...pointCard,
    columns: [pointCard.columns[0]!, pointCard.columns[2]!],
    overall_row: { leave_rate: { value: 0.1 } },
    rows: [0.2, -0.1, null].map((value, i) => ({
      org_name: { value: String(i) },
      leave_rate: { value, ...(i === 2 && { suppressed: true as const }) },
    })),
  };
  const { container } = render(<ReadingCard payload={payload} frame="standard" />);
  expect(container.querySelector('[data-bar="negative"]')?.getAttribute("style")).toContain(
    "left: 25%",
  );
  expect(container.querySelector('[data-bar="positive"]')?.getAttribute("style")).toContain(
    "left: 50%",
  );
  expect(container.querySelectorAll('[data-axis="zero"]').length).toBe(3);
  expect(container.querySelectorAll('[data-benchmark="true"]').length).toBe(3);
  expect(container.querySelector("[data-suppressed]")?.textContent).toBe("已隐藏");
});

test("同比趋势在同一张图里配对呈现当期与对照，并标出未满观察期", () => {
  const payload: CrystalBoxPayload = {
    ...base,
    columns: [base.columns[0]!, base.columns[2]!],
    rows: base.meta.clock_points.map((value) => ({
      __clock_label: { value },
      headcount: { value: 1200 },
    })),
    comparison: {
      ...comparison.comparison,
      kind: "yoy",
      reference_label: "去年同期",
      reference_exclusions: [
        {
          kind: "censored",
          columns: ["headcount"],
          amount: 18,
          unit: "month",
          k: 2,
          excluded: [{ clock_label: "2025-10", count: null }],
        },
      ],
      deltas: base.meta.clock_points
        .map((clock_label, i) => ({
          ...comparison.comparison.deltas[0]!,
          clock_label,
          reference_clock_label: clock_label.replace("2026", "2025"),
          key_values: {},
          reference_value: 1500 + i,
          diff: -300 - i,
        }))
        .reverse(),
    },
  };
  const chart = compileCrystalChart(payload)!.chart;
  expect(chart.series.map((s) => [s.pair, s.values])).toEqual([
    [undefined, [1200, 1200]],
    [0, [1500, 1501]],
  ]);
  expect(chart.series.map((s) => s.censored)).toEqual([["2026-09", "2026-10"], ["2026-10"]]);
  expect(chart.censored).toEqual(["2026-10"]);
  const onlyReference = { ...payload, run_facts: { ...payload.run_facts, gates: [] } };
  const other = compileCrystalChart(onlyReference)!.chart;
  expect(other.series.map((s) => s.censored)).toEqual([[], ["2026-10"]]);
  expect(other.censored).toBeUndefined();
  expect(readoutModel(other, 0).rows[0]!.name).not.toContain("未满");
  expect(readoutModel(other, 1).rows[0]!.name).toContain("对照已排除未满观察期样本");
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const note = container.querySelector('[data-governance="reference-censored"]');
  expect(note?.textContent).toMatch(/对照.*在职人数.*2025年10月.*排除数量受保护/);
  expect(container.querySelector('[data-legend="reference"]')?.textContent).toContain(
    "对照 去年同期",
  );
  const starred = container.querySelector('[data-governance="starred"]');
  expect(starred?.textContent).toMatch(/^\* .*观察期未满，数值仍会变化$/);
  expect(starred?.parentElement?.querySelector('[data-governance="censored"]')).not.toBeNull();
});

test("多度量分类对比先给表格，切图后可切换差值并查看明细", async () => {
  const payload = { ...pointCard, comparison: comparison.comparison };
  const chart = compileCrystalChart(payload)!.chart;
  expect(chart.series.map((s) => [s.mark, s.pair])).toEqual([
    ["bar", undefined],
    ["bar", 0],
  ]);
  const { container } = render(<CrystalBoxCard payload={payload} />);
  expect(container.querySelector('[data-stage="table"]')).not.toBeNull();
  await presentation(container, "图表");
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();
  expect(container.innerHTML.indexOf('data-stage="chart"')).toBeLessThan(
    container.innerHTML.indexOf("data-comparison"),
  );
  await presentation(container, "显示差值");
  expect(await displayOffers(container)).toContain("分组对比");
  expect(container.querySelector('[data-bar="negative"]')).not.toBeNull();
  expect(container.textContent).toContain("−300");
});

test("分组总览筛到一行仍是表格，选指标卡可内联对照，各种初始展示都允许切换", async () => {
  const one = {
    ...pointCard,
    rows: pointCard.rows.slice(0, 1),
    comparison: comparison.comparison,
  };
  expect(renderHtml(<CrystalBoxCard payload={one} />)).toContain('data-stage="table"');
  const payload: CrystalBoxPayload = {
    ...one,
    view_spec: { ...one.view_spec, presentation: { default_view: "kpi" } },
  };
  const html = renderHtml(<CrystalBoxCard payload={payload} />);
  expect(html).toContain('data-stage="kpi"');
  expect(html).toContain("−1.8 个百分点");
  expect(html).toContain("−20.0%");
  expect(html).toContain("官方 v3「在职人数（按组织）」");
  expect(html.indexOf("−1.8 个百分点")).toBeLessThan(html.indexOf("data-comparison"));
  // KPI tiles keep the protection notice even when the delta fits inline.
  const tile = renderHtml(<ReadingCard payload={payload} frame="standard" />);
  expect(tile).toContain("−1.8 个百分点");
  expect(tile).toContain("受最小样本量保护");
  expect(
    renderHtml(
      <CrystalBoxCard
        payload={{
          ...base,
          columns: [base.columns[0]!, base.columns[2]!],
          rows: base.rows.slice(0, 1),
        }}
      />,
    ),
  ).toContain('data-stage="kpi"');
  for (const default_view of ["auto", "chart", "table", "kpi"] as const) {
    const view = {
      ...sortedCard,
      view_spec: { ...sortedCard.view_spec, presentation: { default_view } },
    };
    const { container } = render(<CrystalBoxCard payload={view} />);
    const opened = default_view === "auto" ? "table" : default_view;
    expect(container.querySelector(`[data-stage="${opened}"]`)).not.toBeNull();
    const offered = await displayOffers(container);
    expect(offered).toContain("指标卡");
    expect(offered).toContain("表格");
    expect(offered.length).toBeGreaterThan(2);
    await presentation(container, opened === "table" ? "图表" : "表格");
    expect(
      container.querySelector(`[data-stage="${opened === "table" ? "chart" : "table"}"]`),
    ).not.toBeNull();
    cleanup();
  }
});

test("时点在首列时整体标记放在维度列，升降序均将空值与隐藏值置底", async () => {
  const payload: CrystalBoxPayload = asTable({
    ...pointCard,
    columns: base.columns,
    overall_row: { headcount: { value: 3 } },
    rows: [null, 2, 999, 1].map((value, i) => ({
      org_name: { value: String(i) },
      headcount: { value, ...(i === 2 && { suppressed: true as const }) },
    })),
  });
  const { container } = render(<CrystalBoxCard payload={payload} />);
  const labels = () =>
    Array.from(container.querySelectorAll("tbody tr td:nth-child(2)"), (td) => td.textContent);
  for (const expected of [
    ["1", "3", "0", "2"],
    ["3", "1", "0", "2"],
  ]) {
    await click(labelled(container.querySelector("thead")!, "按「在职人数」排序当前结果"));
    expect(labels()).toEqual(expected);
  }
  expect(container.querySelector("tfoot td:nth-child(2)")?.textContent).toBe("整体4 行");
  expect(container.innerHTML).not.toContain("999");
});

test("矩阵热力颜色编码正负值，零、缺失和受保护单元格各自可辨", () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      pointCard.columns[0]!,
      { ...pointCard.columns[0]!, key: "dim" },
      pointCard.columns[1]!,
    ],
    rows: [-2, 1, 0, 0.001, null, null].map((value, i) => ({
      org_name: { value: "A" },
      dim: { value: String(i) },
      headcount: { value, ...(i === 5 && { suppressed: true as const }) },
    })),
  };
  const tinted = render(<CrystalBoxCard payload={payload} />).container.querySelectorAll(
    '[data-stage="matrix"] tbody td[style]',
  );
  // What shows as zero takes no hue, however small the figure behind it.
  expect(Array.from(tinted, (cell) => cell.textContent)).toEqual(["−2", "1"]);
  cleanup();
  const html = renderHtml(<CrystalBoxCard payload={payload} />);
  expect(html).toContain('data-stage-kind="matrix"');
  expect(html).toContain("透视表");
  expect(html).toContain("var(--chart-positive)");
  expect(html).toContain("var(--chart-negative)");
  expect(html).toContain('data-suppressed="true"');
  expect(html).toContain(">0</span>");
});

test("限高嵌入的单指标从标题下方开始，只有全屏才居中", () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    columns: [pointCard.columns[1]!],
    rows: [{ headcount: { value: 123 } }],
    view_spec: { ...pointCard.view_spec, presentation: { default_view: "kpi" } },
  };
  const card = (active: boolean) => (
    <CrystalBoxCard
      payload={payload}
      surface={{ kind: "inline", bounded: true }}
      host={{ fullscreen: { active } }}
    />
  );
  const { container, rerender } = render(card(false));
  const grid = () => container.querySelector('[data-stage="kpi"]')!.className;
  expect(grid()).toContain("content-start");
  expect(grid()).not.toContain("text-center");
  rerender(card(true));
  expect(grid()).toContain("content-center text-center");
});

test("大表按可见文本筛选且隐藏值无法命中", async () => {
  const { container } = render(<CrystalBoxCard payload={asTable(wide)} />);
  const search = labelled(container, "筛选表内数据");
  for (const [value, count] of [
    ["分组 15", 1],
    ["987,654", 0],
    ["已隐藏", 1],
    ["", 16],
  ] as const) {
    await type(search, value);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(count);
  }
});

test("嵌入时暂停全屏搜索，表格与复制恢复全量，再次放大恢复草稿", async () => {
  const payload = asTable(wide);
  const written: string[] = [];
  const host = { copyText: async (text: string) => written.push(text) > 0 };
  const card = (expanded: boolean) => (
    <ReadingCard payload={payload} host={host} frame="standard" expanded={expanded} />
  );
  const { container, rerender } = render(card(false));
  const search = () => container.querySelector<HTMLInputElement>('[aria-label="筛选表内数据"]');
  expect(search()).toBeNull();
  rerender(card(true));
  await type(search()!, "分组 15");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
  await presentation(container, "复制匹配行");
  expect(written[0]?.split("\n")).toHaveLength(2);
  rerender(card(false));
  expect(search()).toBeNull();
  expect(container.querySelectorAll("tbody tr")).toHaveLength(16);
  await click(button(await openMenu(container, "显示方式"), "复制表格"));
  expect(written[1]?.split("\n")).toHaveLength(17);
  rerender(card(true));
  expect(search()?.value).toBe("分组 15");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
});

test("带名单的阅读卡放大后，筛选匹配行的复制与全量导出都只作用于汇总", async () => {
  const payload = asTable({ ...wide, overall_row: { headcount: { value: 12345 } } });
  const written: string[] = [];
  let exported = 0;
  const { container } = render(
    <ReadingCard
      payload={payload}
      host={{ copyText: async (text) => written.push(text) > 0, exportCsv: () => exported++ }}
      frame="standard"
      expanded
      supplement={<span>名单明细</span>}
    />,
  );
  expect(labelled(container, "导出汇总 CSV")).toBeTruthy();
  await presentation(container, "复制汇总表");
  expect(written[0]?.split("\n")).toHaveLength(18);
  await type(labelled(container, "筛选表内数据"), "分组 15");
  await presentation(container, "复制汇总表匹配行与整体");
  expect(written[1]?.split("\n")).toEqual([
    expect.stringContaining("在职人数"),
    expect.stringContaining("分组 15"),
    expect.stringContaining("整体\t12,345"),
  ]);
  await click(labelled(container, "导出完整汇总 CSV"));
  expect(exported).toBe(1);
  await type(labelled(container, "筛选表内数据"), "分组 99");
  expect(container.textContent).toContain("没有匹配行");
  expect((await displayOffers(container)).join("")).not.toContain("复制");
  expect(labelled(container, "导出完整汇总 CSV")).toBeTruthy();
});

test("超过 500 行时只画前 500 行并说明总数，搜索仍覆盖全部行", async () => {
  const group = (i: number) => `第${String(i).padStart(4, "0")}组`;
  const long = asTable({
    ...wide,
    rows: Array.from({ length: 700 }, (_, i) => ({
      org_name: { value: group(i + 1) },
      headcount: { value: 1000 - i },
    })),
    overall_row: { headcount: { value: 12345 } },
  });
  const { container, rerender } = render(<CrystalBoxCard payload={long} />);
  const drawn = () => container.querySelectorAll("tbody tr:not([data-row-cap])");
  const notice = () => container.querySelector("tbody tr[data-row-cap]");
  expect(drawn()).toHaveLength(500);
  expect(container.querySelector("tbody")!.lastElementChild).toBe(notice());
  expect(notice()!.textContent).toBe("仅展示前 500 行（共 700 行），可搜索筛选");
  rerender(<CrystalBoxCard payload={long} host={{ exportCsv: () => {} }} />);
  expect(notice()!.textContent).toBe("仅展示前 500 行（共 700 行），可搜索筛选或导出完整 CSV");
  expect(container.querySelector("tfoot")?.textContent).toContain("12,345");
  expect(container.querySelector("tbody")!.textContent).not.toContain(group(600));
  await type(labelled(container, "筛选表内数据"), group(600));
  expect(Array.from(drawn(), (row) => row.textContent)).toEqual([
    expect.stringContaining(group(600)),
  ]);
  expect(notice()).toBeNull();
  rerender(<ReadingCard payload={long} frame="standard" />);
  expect(notice()?.textContent).toContain("放大后可搜索筛选");
  expect(notice()?.textContent).not.toContain("导出");
});

test("对比主表只画前 500 行并说明总数，整体差值始终在列", async () => {
  const entry = {
    measure_key: "headcount",
    measure_title: "在职人数",
    reference_value: 1,
    current_value: 2,
    diff: 1,
    pct_change: 1,
  };
  const comparison: QueryComparison = {
    kind: "mom",
    current_label: "2026-10",
    reference_label: "2026-09",
    formula: "current - reference",
    reference_clock: { kind: "latest" },
    reference_run_id: "ref",
    reference_row_count: 501,
    measure_pairs: [headcountPair],
    comparable: true,
    suppressed_delta_count: 0,
    overall_delta: [{ ...entry, key_values: {} }],
    deltas: Array.from({ length: 501 }, (_, i) => ({
      ...entry,
      key_values: { org_name: `分组 ${i}` },
    })),
  };
  const rows = comparison.deltas.map(({ key_values }) => ({
    org_name: { value: key_values.org_name! },
    headcount: { value: 2 },
    leave_rate: { value: 0 },
  }));
  const { container } = render(
    <CrystalBoxCard
      payload={{ ...wide, rows, comparison, overall_row: { headcount: { value: 2 } } }}
    />,
  );
  expect(container.querySelectorAll("tbody [data-delta]")).toHaveLength(500);
  expect(container.querySelector("tfoot [data-delta]")?.textContent).toBe("+1");
  expect(container.querySelector("[data-row-cap]")?.textContent).toContain("501");
});

test("全屏只切换同一节点的布局：视图、表内筛选与列头排序都留在原处，Esc 逐层退出", async () => {
  let preview: HTMLElement | undefined;
  const { host } = recorder({
    dimensions,
    isolatePreview(surface) {
      preview = surface;
      return () => {
        preview = undefined;
      };
    },
  });
  const { container } = render(<CrystalBoxCard payload={wide} host={host} />);
  const article = container.querySelector("article")!;
  await presentation(container, "表格");
  await type(labelled(container, "筛选表内数据"), "分组 1");
  await click(labelled(container.querySelector("thead")!, "按「在职人数」排序当前结果"));
  const state = () => ({
    mode: labelled(container, "显示方式").textContent,
    search: (labelled(container, "筛选表内数据") as HTMLInputElement).value,
    rows: Array.from(container.querySelectorAll("tbody tr td:first-child"), (c) => c.textContent),
  });
  const before = state();
  expect(before.mode).toBe("表格");
  expect(before.rows).toEqual([
    "分组 15",
    "分组 14",
    "分组 13",
    "分组 12",
    "分组 11",
    "分组 10",
    "分组 1",
  ]);
  expect(article.getAttribute("role")).toBeNull();
  expect(preview).toBeUndefined();

  await click(labelled(container, "全屏"));
  expect(container.querySelector("article")).toBe(article);
  expect(article.getAttribute("role")).toBe("dialog");
  expect(preview === article).toBe(true);
  expect(article.getAttribute("aria-modal")).toBe("true");
  expect(article.getAttribute("aria-label")).toBe("在职人数（按组织） · 全屏预览");
  expect(article.className).toContain("fixed inset-0");
  expect(state()).toEqual(before);

  // A popup opened in full screen lives inside it and takes the first Escape.
  await click(pill(container, "观察时点"));
  expect(article.contains(popup("选择观察时点"))).toBe(true);
  await pressEscape();
  expect(popupOpen("选择观察时点")).toBe(false);
  expect(article.getAttribute("role")).toBe("dialog");
  expect(preview === article).toBe(true);
  await pressEscape();
  expect(article.getAttribute("role")).toBeNull();
  expect(preview).toBeUndefined();
  expect(container.querySelector("article")).toBe(article);
  expect(state()).toEqual(before);

  await click(labelled(container, "全屏"));
  await click(labelled(container, "退出全屏"));
  expect(article.getAttribute("role")).toBeNull();
  expect(preview).toBeUndefined();
  expect(state()).toEqual(before);
});

test("全屏保留图表内的度量选择与差值切换；焦点在别的对话框里时 Esc 归它，通知条不拦 Esc", async () => {
  const { container } = render(<CrystalBoxCard payload={trend} />);
  await presentation(container, "图表");
  await pickMeasure(container, "离职率");
  await click(labelled(container, "全屏"));
  expect(measureOf(container)).toBe("离职率");
  expect(container.querySelector('[data-stage="chart"]')).not.toBeNull();

  const sheet = document.createElement("div");
  sheet.setAttribute("role", "dialog");
  const field = sheet.appendChild(document.createElement("input"));
  document.body.append(sheet);
  await act(() => {
    fireEvent.keyDown(field, { key: "Escape" });
  });
  expect(container.querySelector("article")?.getAttribute("role")).toBe("dialog");
  // A toast announces itself as a dialog yet never holds the keyboard.
  await pressEscape();
  expect(container.querySelector("article")?.getAttribute("role")).toBeNull();
  expect(measureOf(container)).toBe("离职率");
  sheet.remove();
});

test("宿主接管全屏时卡片只转达意图；框架可受控展开 tile 并拿回页眉", async () => {
  let toggles = 0;
  const hosted = render(
    <CrystalBoxCard
      payload={pointCard}
      host={{ fullscreen: { active: false, toggle: () => (toggles += 1) } }}
    />,
  );
  await click(labelled(hosted.container, "全屏"));
  expect(toggles).toBe(1);
  expect(hosted.container.querySelector("article")?.getAttribute("role")).toBeNull();
  hosted.rerender(
    <CrystalBoxCard
      payload={pointCard}
      host={{ fullscreen: { active: true, toggle: () => (toggles += 1) } }}
    />,
  );
  const active = hosted.container.querySelector("article")!;
  expect(active.getAttribute("role")).toBeNull();
  expect(active.className).not.toContain("fixed");
  await click(labelled(hosted.container, "退出全屏"));
  expect(toggles).toBe(2);
  await pressEscape();
  expect(toggles).toBe(2);
  cleanup();

  // A surface that cannot go full screen offers no button for it.
  const fixed = renderHtml(
    <CrystalBoxCard payload={pointCard} host={{ fullscreen: { active: false } }} />,
  );
  expect(fixed).not.toContain("全屏");

  const changes: boolean[] = [];
  const tile = render(
    <ReadingCard
      payload={pointCard}
      frame="standard"
      expanded
      onExpandedChange={(next) => changes.push(next)}
    />,
  );
  const expanded = tile.container.querySelector("article")!;
  expect(expanded.getAttribute("role")).toBe("dialog");
  expect(expanded.querySelector("h2")?.textContent).toBe("在职人数（按组织）");
  expect(expanded.querySelector('[aria-label="查询控件"]')).toBeNull();
  await pressEscape();
  await click(labelled(tile.container, "退出全屏"));
  expect(changes).toEqual([false, false]);
});

test("所有查询控件都是卡片自己的浮层：整张卡片没有任何原生 select 或月份输入", async () => {
  const { host } = recorder({
    dimensions,
    orgDirectory,
    orgHierarchy: ["org_name", "dept_name"],
    availableMetrics: [{ id: "leave_rate", title: "离职率" }],
    listDimensionValues: async (column) => ({ column, values: ["Org A"], truncated: false }),
  });
  const { container } = render(
    <CrystalBoxCard payload={{ ...sortedCard, reading: regroupable.reading }} host={host} />,
  );
  for (const [label, popupLabel] of [
    ["组织范围", "选择组织范围"],
    ["观察时点", "选择观察时点"],
    ["对比", "选择对比方式"],
    ["分组", "选择分组维度"],
    ["筛选", "添加筛选"],
    ["排名", "排名与前 N 项"],
    ["指标", "增减指标"],
  ] as const) {
    const menu = await openPill(container, label, popupLabel);
    expect(menu.className).toContain("pa-popup-surface");
    expect(
      document.querySelectorAll('select, input[type="month"], input[type="date"]').length,
    ).toBe(0);
    await pressEscape();
    expect(popupOpen(popupLabel)).toBe(false);
  }
});

test("观察期只参与筛选时，选中的人数趋势保留入选依据，不给人数打星", () => {
  const subject = "入职队列 12 个月公司留存率（入职年份 2025）";
  const payload: CrystalBoxPayload = {
    ...trend,
    view_spec: {
      ...trend.view_spec,
      presentation: { plot: { kind: "series", layers: [{ measure: "headcount" }] } },
    },
    run_facts: {
      ...trend.run_facts,
      gates: [
        {
          kind: "censored",
          subject,
          columns: [],
          selection: ["headcount"],
          amount: 12,
          unit: "month",
          k: 0,
          excluded: [{ clock_label: "2026-10", count: 36 }],
        },
      ],
    },
  };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  const note = container.querySelector('[data-governance="censored"]')!.textContent;
  expect(note).toContain("入选依据");
  expect(note).toContain(subject);
  expect(note).toContain("36 条");
  expect(note).not.toContain("在职人数");
  expect(container.querySelector('[data-governance="starred"]')).toBeNull();
  expect(
    compileCrystalChart(payload, {
      plot: { kind: "series", layers: [{ measure: "headcount" }] },
    })!.chart.censored,
  ).toBeUndefined();
  rerender(
    <CrystalBoxCard
      payload={{
        ...payload,
        run_id: "unrelated",
        view_spec: {
          ...payload.view_spec,
          presentation: { plot: { kind: "series", layers: [{ measure: "leave_rate" }] } },
        },
      }}
    />,
  );
  expect(container.querySelector('[data-governance="censored"]')).toBeNull();
});

test("单期普通人数不提供归因入口，同一指标可比后提供", () => {
  const payload = structuredClone(regroupable);
  for (const c of payload.columns)
    if (c.key === "headcount") c.attribution = { kind: "additive", default_dimension: "org_name" };
  const host = {
    dimensions,
    explain: async () => {
      throw new Error("不应预取");
    },
  };
  expect(renderHtml(<CrystalBoxCard payload={payload} host={host} />)).not.toContain("归因拆解");
  payload.comparison = {
    kind: "mom",
    current_label: "本月",
    reference_label: "上月",
    formula: "current - reference",
    comparable: true,
    reference_row_count: 2,
    measure_pairs: [headcountPair],
    deltas: [],
    suppressed_delta_count: 0,
  };
  expect(renderHtml(<CrystalBoxCard payload={payload} host={host} />)).toContain("归因拆解");
});
