import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import type {
  BaselineComparison,
  CrystalBoxPayload,
  KernelCell,
  PlotSpec,
  QueryComparison,
} from "@pa/kernel/protocol";
import type { CardHost, SaveSource } from "../src/card_host.ts";
import { defaultPresentationOf, planSavePresentation } from "../src/compiler/stage_presentation.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
  asChart,
  asTable,
  base,
  button,
  choose,
  click,
  derived,
  dimensions,
  labelled,
  measureOf,
  openPill,
  openPlotEditor,
  pickMeasure,
  pill,
  headcountPair,
  pointCard,
  popupOpen,
  displayOffers,
  presentation,
  pressEscape,
  recorder,
  regroupable,
  trend,
  type,
  wide,
} from "./_card.ts";

afterEach(cleanup);

const HIDDEN: KernelCell = { value: null, suppressed: true };

const comparisonOver = (
  payload: CrystalBoxPayload,
  diff: (i: number) => number,
  patch: Partial<QueryComparison> = {},
): QueryComparison => ({
  kind: "yoy",
  current_label: "2026-11",
  reference_label: "2025-11",
  comparable: true,
  measure_pairs: [headcountPair],
  formula: "current - reference",
  reference_run_id: "run-ref",
  reference_clock: { kind: "point", at: "2025-11" },
  reference_row_count: payload.rows.length,
  suppressed_delta_count: 0,
  deltas: payload.rows.map((row, i) => ({
    key_values: { org_name: row.org_name!.value },
    measure_key: "headcount",
    measure_title: "在职人数",
    quantity: "stock",
    current_value: 100 + diff(i),
    reference_value: 100,
    diff: diff(i),
    pct_change: diff(i) / 100,
  })),
  ...patch,
});

const labels = (container: ParentNode) =>
  Array.from(container.querySelectorAll("tbody tr td:first-child"), (cell) => cell.textContent);
const stage = (container: ParentNode) =>
  container.querySelector("[data-stage]")?.getAttribute("data-stage");

test("磁贴只在屏幕上真是指标卡时收起对比面板；图表画不出、落到表格时面板仍在", () => {
  const kpi = {
    ...pointCard,
    view_spec: { ...pointCard.view_spec, presentation: { default_view: "kpi" as const } },
    comparison: comparisonOver(pointCard, () => 5),
  };
  const inline = render(<CrystalBoxCard payload={kpi} variant="tile" />);
  expect(stage(inline.container)).toBe("kpi");
  expect(inline.container.querySelector("[data-comparison]")).toBeNull();
  cleanup();

  const twice = { ...pointCard, rows: [...pointCard.rows, pointCard.rows[0]!] };
  const fallen = render(
    <CrystalBoxCard
      payload={{ ...twice, comparison: comparisonOver(twice, () => 5) }}
      variant="tile"
    />,
  );
  expect(stage(fallen.container)).toBe("table");
  expect(fallen.container.querySelector("[data-comparison]")).not.toBeNull();
});

test("换到画不成趋势的指标时以表格代替并说明，指标选择器仍在，可以换回", async () => {
  const sparse: CrystalBoxPayload = {
    ...trend,
    rows: trend.rows.map((row) =>
      row.__clock_label!.value === "2026-11" ? row : { ...row, leave_rate: HIDDEN },
    ),
  };
  const { container } = render(<CrystalBoxCard payload={asChart(sparse, "headcount")} />);
  expect(stage(container)).toBe("chart");
  await pickMeasure(container, "离职率");
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="undrawable"]')?.textContent).toContain(
    "1 个观察时点",
  );
  expect(measureOf(container)).toBe("离职率");
  await pickMeasure(container, "在职人数");
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
});

test("存为视图与添加到看板带上读者选过的展示方式；没选过就不带", async () => {
  const kept: unknown[][] = [];
  const planned = (source: SaveSource) => defaultPresentationOf(planSavePresentation(source));
  const host: CardHost = {
    saveView: (source) => void kept.push(["save", planned(source)]),
    pinToBoard: (source) => void kept.push(["pin", planned(source)]),
  };
  const { container } = render(<CrystalBoxCard payload={trend} host={host} />);
  const keep = async () => {
    kept.length = 0;
    await choose(container, "存为视图");
    await choose(container, "添加到看板");
    return kept;
  };
  expect(await keep()).toEqual([
    ["save", undefined],
    ["pin", undefined],
  ]);
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("在职人数");
  await pickMeasure(container, "离职率");
  const focused = {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "leave_rate" }] },
  };
  expect(await keep()).toEqual([
    ["save", focused],
    ["pin", focused],
  ]);
  await presentation(container, "表格");
  expect(await keep()).toEqual([
    ["save", { default_view: "table" }],
    ["pin", { default_view: "table" }],
  ]);
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("离职率");
  expect(await keep()).toEqual([
    ["save", focused],
    ["pin", focused],
  ]);
});

test("能画在一起的指标可以合看也可以只看一项，选择器随时说明画的是什么", async () => {
  const { container } = render(<CrystalBoxCard payload={asChart(pointCard)} />);
  expect(measureOf(container)).toBe("全部指标");
  const editor = await openPlotEditor(container);
  await click(button(editor, "在职人数"));
  expect(measureOf(container)).toBe("离职率");
  expect(stage(container)).toBe("chart");
  await click(button(editor, "全部指标"));
  expect(measureOf(container)).toBe("全部指标");
});

test("视图指定的指标已不在结果里时说明原因；读者换过展示方式后不再提", async () => {
  const { container } = render(<CrystalBoxCard payload={asChart(trend, "gone")} />);
  const hint = () => container.querySelector('[data-chart-hint="focus"]');
  expect(stage(container)).toBe("table");
  expect(hint()?.textContent).toContain("已展示全部指标");
  await presentation(container, "图表");
  expect(stage(container)).toBe("chart");
  expect(hint()).toBeNull();
});

test("同结构换数据时保留读者的选择；分组、指标或对比变了就从头开始", async () => {
  const headcount = { ...wide, columns: wide.columns.slice(0, 2) };
  const compared = {
    ...headcount,
    rows: headcount.rows.map((row, i) => ({ ...row, headcount: { value: 100 + i } })),
  };
  const payload = { ...compared, comparison: comparisonOver(compared, (i) => i - 8) };
  const { container, rerender } = render(<CrystalBoxCard payload={payload} />);
  await click(button(container, "展示全部 16 项"));
  expect(labels(container)).toHaveLength(16);
  rerender(<CrystalBoxCard payload={{ ...payload, run_id: "run-2" }} />);
  expect(labels(container)).toHaveLength(16);

  const regrouped = {
    ...payload,
    run_id: "run-3",
    comparison: undefined,
    columns: [{ ...payload.columns[0]!, key: "dept_name", title: "部门" }, payload.columns[1]!],
    rows: wide.rows.map((row) => ({ dept_name: row.org_name!, headcount: { value: 100 } })),
  };
  rerender(<CrystalBoxCard payload={regrouped} />);
  expect(labels(container)).toHaveLength(15);

  // The paired bars chosen for one comparison are not carried to another kind of it.
  rerender(<CrystalBoxCard payload={payload} />);
  await presentation(container, "分组对比");
  expect(await displayOffers(container)).toContain("显示差值");
  rerender(
    <CrystalBoxCard
      payload={{ ...payload, comparison: { ...payload.comparison, kind: "peer" } }}
    />,
  );
  expect(await displayOffers(container)).toContain("分组对比");
});

test("差值排行按差值大小排列并如实说明；视图自带排序时说明仍按视图排序", () => {
  const rows = wide.rows.map((row, i) => ({ ...row, headcount: { value: 100 + i } }));
  const payload: CrystalBoxPayload = { ...wide, columns: wide.columns.slice(0, 2), rows };
  const compared = { ...payload, comparison: comparisonOver(payload, (i) => i - 8) };
  const hint = (container: ParentNode) =>
    container.querySelector('[data-chart-hint="delta"]')?.textContent;
  const ranked = render(<CrystalBoxCard payload={compared} />);
  expect(hint(ranked.container)).toContain("按差值大小排列");
  expect(labels(ranked.container).slice(0, 3)).toEqual(["分组 0", "分组 15", "分组 1"]);
  cleanup();

  const sorted = render(
    <CrystalBoxCard
      payload={{
        ...compared,
        view_spec: {
          ...payload.view_spec,
          sort: [{ column: "headcount", direction: "asc" }],
        },
      }}
    />,
  );
  expect(hint(sorted.container)).toContain("仍按视图的排序排列");
  expect(labels(sorted.container).slice(0, 3)).toEqual(["分组 0", "分组 1", "分组 2"]);
});

test("表内搜索只属于这一次运行，短表没有搜索框时也绝不筛掉行", async () => {
  const table = asTable(wide);
  const { container, rerender } = render(<CrystalBoxCard payload={table} />);
  await type(labelled(container, "筛选表内数据"), "分组 15");
  expect(labels(container)).toEqual(["分组 15"]);
  const shorter = { ...table, rows: table.rows.slice(0, 15) };
  rerender(<CrystalBoxCard payload={shorter} />);
  expect(container.querySelector('[aria-label="筛选表内数据"]')).toBeNull();
  expect(labels(container)).toHaveLength(15);

  rerender(<CrystalBoxCard payload={{ ...table, run_id: "run-2" }} />);
  expect((labelled(container, "筛选表内数据") as HTMLInputElement).value).toBe("");
  expect(labels(container)).toHaveLength(16);
});

test("换运行后列仍在则列头排序延续，列没了则回到结果自己的顺序", async () => {
  const table = asTable(pointCard);
  const { container, rerender } = render(<CrystalBoxCard payload={table} />);
  await click(labelled(container, "按「离职率」排序"));
  expect(labels(container)).toEqual(["Org B", "Org A"]);
  rerender(<CrystalBoxCard payload={{ ...table, run_id: "run-2" }} />);
  expect(labels(container)).toEqual(["Org B", "Org A"]);
  rerender(
    <CrystalBoxCard payload={{ ...table, run_id: "run-3", columns: table.columns.slice(0, 2) }} />,
  );
  expect(labels(container)).toEqual(["Org A", "Org B"]);
  rerender(<CrystalBoxCard payload={{ ...table, run_id: "run-4" }} />);
  expect(labels(container)).toEqual(["Org A", "Org B"]);
});

test("点已按默认降序排列的列立即转为升序，每次点击都改变行序", async () => {
  const sole = { ...pointCard, columns: pointCard.columns.slice(0, 2) };
  const { container } = render(<CrystalBoxCard payload={asTable(sole)} />);
  const header = () => labelled(container, "按「在职人数」排序");
  const sorted = () => header().closest("th")!.getAttribute("aria-sort");
  expect([sorted(), labels(container)]).toEqual(["descending", ["Org A", "Org B"]]);
  await click(header());
  expect([sorted(), labels(container)]).toEqual(["ascending", ["Org B", "Org A"]]);
  await click(header());
  expect([sorted(), labels(container)]).toEqual(["descending", ["Org A", "Org B"]]);
});

test("复制的表格每行一条、每格一列：格内的制表与换行换成空格；写入失败时给出提示", async () => {
  const payload = asTable({
    ...pointCard,
    rows: [
      { ...pointCard.rows[0]!, org_name: { value: "研发\t一部\r\n（北京）" } },
      pointCard.rows[1]!,
    ],
  });
  const written: string[] = [];
  const status = (container: ParentNode) => container.querySelector('[role="status"]')?.textContent;
  const { container, rerender } = render(
    <CrystalBoxCard
      payload={payload}
      host={{ copyText: async (text) => written.push(text) > 0 }}
    />,
  );
  await choose(container, "复制表格");
  expect(written).toEqual([
    [
      "组织\t在职人数（2026年11月 · 职级 P5）\t离职率（2026年11月 · 职级 P5）",
      "研发 一部 （北京）\t1,200\t4.2%",
      "Org B\t800\t5.0%",
    ].join("\n"),
  ]);
  expect(status(container)).toBe("已复制");

  const failures: NonNullable<CardHost["copyText"]>[] = [
    async () => false,
    async () => {
      throw new Error("NotAllowedError");
    },
  ];
  for (const copyText of failures) {
    rerender(<CrystalBoxCard payload={payload} host={{ copyText }} />);
    await choose(container, "复制表格");
    expect(status(container)).toBe("复制失败，请检查剪贴板权限");
  }
});

test("不可比原因随卡片更新，不另画明细表", async () => {
  const at = (patch: Partial<QueryComparison> = {}) => ({
    ...pointCard,
    comparison: comparisonOver(pointCard, () => 5, patch),
  });
  const { container, rerender } = render(<CrystalBoxCard payload={at()} />);
  const note = "请核对分组";
  rerender(<CrystalBoxCard payload={at({ comparable: false, note, deltas: [] })} />);
  expect(container.textContent).toContain(note);
  expect(container.querySelector("[data-comparison] table")).toBeNull();
  rerender(<CrystalBoxCard payload={at()} />);
  expect(container.textContent).not.toContain(note);
});

test("未能逐项对比的分组如实说明，全部对上时不提", async () => {
  const at = (patch: Partial<QueryComparison>) => ({
    ...pointCard,
    comparison: comparisonOver(pointCard, () => 5, patch),
  });
  const { container, rerender } = render(<CrystalBoxCard payload={at({})} />);
  const gaps = () => container.querySelector("[data-comparison-gaps]");

  expect(gaps()).toBeNull();
  rerender(
    <CrystalBoxCard payload={at({ unmatched_current_count: 2, unpaired_value_count: 1 })} />,
  );

  expect(gaps()?.textContent).toMatch(/另有 2 项仅.+有、1 个数值有一侧为空，未计算差值。/);
});

test("磁贴的对照期算不出时，数值照常显示并说明原因", () => {
  const failed: QueryComparison = {
    kind: "mom",
    current_label: "2025",
    reference_label: "上一期",
    comparable: false,
    note: "对照期无法计算：年份粒度仅支持同比，不支持环比",
    formula: "current - reference",
    measure_pairs: [],
    reference_row_count: 0,
    suppressed_delta_count: 0,
    deltas: [],
  };
  const kpi = {
    ...pointCard,
    columns: pointCard.columns.slice(1),
    rows: [{ headcount: { value: 1200 }, leave_rate: { value: 0.042 } }],
  };
  for (const payload of [kpi, pointCard]) {
    const { container } = render(
      <CrystalBoxCard payload={{ ...payload, comparison: failed }} variant="tile" />,
    );
    expect(container.querySelector("[data-comparison]")?.textContent).toContain(failed.note!);
    expect(container.querySelector("[data-stage]")).not.toBeNull();
    cleanup();
  }
});

test("指标卡磁贴只有在对比覆盖不全时才展开对比面板", () => {
  const kpi = {
    ...pointCard,
    columns: pointCard.columns.slice(1),
    rows: [{ headcount: { value: 1200 }, leave_rate: { value: 0.042 } }],
  };
  const panel = (patch: Partial<QueryComparison>) => {
    const { container } = render(
      <CrystalBoxCard
        payload={{ ...kpi, comparison: { ...comparisonOver(pointCard, () => 5), ...patch } }}
        variant="tile"
      />,
    );
    const shown = container.querySelector("[data-comparison]") !== null;
    cleanup();
    return shown;
  };
  expect(panel({})).toBe(false);
  expect(panel({ unpaired_value_count: 1 })).toBe(true);
});

test("官方指标对比只属于发起它的那次运行：换运行即中止在途请求并收起面板", async () => {
  const requests: { signal: AbortSignal; resolve: (value: BaselineComparison) => void }[] = [];
  const host: CardHost = {
    compareBaseline: (signal) => new Promise((resolve) => void requests.push({ signal, resolve })),
  };
  const { container, rerender } = render(<CrystalBoxCard payload={derived} host={host} />);
  await click(button(container, "对比官方指标"));
  expect(container.querySelector('[data-baseline="panel"]')).not.toBeNull();
  const next = { ...derived, run_id: "run-2" };
  rerender(<CrystalBoxCard payload={next} host={host} />);
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(container.querySelector('[data-baseline="panel"]')).toBeNull();
  await act(async () => {
    requests[0]!.resolve({ comparison: comparisonOver(derived, () => 1) } as BaselineComparison);
  });
  expect(container.querySelector('[data-baseline="panel"]')).toBeNull();
  await click(button(container, "对比官方指标"));
  expect(requests).toHaveLength(2);
  expect(requests[1]!.signal.aborted).toBe(false);
});

const drillHost = (extra: CardHost = {}) =>
  recorder({ dimensions, orgHierarchy: ["org_name", "dept_name"], ...extra });
const drillable = (container: ParentNode) =>
  Array.from(container.querySelectorAll('button[title^="下钻查看"]'), (b) => b.textContent);

test("空组织与受保护组织在排行、表格与透视表里都不可下钻，真实组织按原值下钻", async () => {
  const cells: KernelCell[] = [{ value: "Org A" }, { value: null }, HIDDEN, HIDDEN];
  const rows = cells.map((org_name, i) => ({ org_name, headcount: { value: 40 - i } }));
  const ranked: CrystalBoxPayload = {
    ...regroupable,
    columns: pointCard.columns.slice(0, 2),
    rows,
  };
  const family = { ...pointCard.columns[0]!, key: "job_family", title: "岗位序列" };
  const crossed = (columns: CrystalBoxPayload["columns"]): CrystalBoxPayload => ({
    ...ranked,
    view_spec: { ...ranked.view_spec, group_by: columns.map((c) => c.key) },
    columns: [...columns, ranked.columns[1]!],
    rows: rows.flatMap((row) =>
      ["技术", "产品"].map((value) => ({ ...row, job_family: { value } })),
    ),
  });
  const org = ranked.columns[0]!;
  const surfaces: [string, CrystalBoxPayload, string[]][] = [
    ["chart", ranked, ["dept_name"]],
    ["table", asTable(ranked), ["dept_name"]],
    ["matrix", crossed([org, family]), ["dept_name", "job_family"]],
    ["matrix", crossed([family, org]), ["job_family", "dept_name"]],
  ];
  for (const [surface, payload, group_by] of surfaces) {
    const { patches, host } = drillHost();
    const { container } = render(<CrystalBoxCard payload={payload} host={host} />);
    expect(stage(container)).toBe(surface);
    expect(drillable(container)).toEqual(["Org A"]);
    if (surface !== "table") expect(container.textContent).toContain("未分类");
    await click(container.querySelector('button[title^="下钻查看"]')!);
    expect(patches).toEqual([
      { group_by, filters: [{ column: "org_name", op: "eq", value: "Org A" }] },
    ]);
    cleanup();
  }
});

test("键盘焦点离开透视表后列高亮随之清除", async () => {
  const payload: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      pointCard.columns[0]!,
      { ...pointCard.columns[0]!, key: "level", title: "职级" },
      pointCard.columns[1]!,
    ],
    rows: ["P5", "P6"].map((level) => ({
      org_name: { value: "Org A" },
      level: { value: level },
      headcount: { value: 10 },
    })),
  };
  const { container } = render(
    <CrystalBoxCard
      payload={payload}
      host={{ drilldown: () => undefined, pinToBoard: () => {} }}
    />,
  );
  const lit = () =>
    Array.from(container.querySelectorAll("thead th")).filter((th) =>
      th.className.includes("text-primary"),
    ).length;
  const [first, second] = Array.from(
    container.querySelectorAll<HTMLElement>('tbody button[data-drilldown-cell="true"]'),
  );
  await act(() => first!.focus());
  expect(lit()).toBe(1);
  await act(() => second!.focus());
  expect(lit()).toBe(1);
  await act(() => labelled(container, "更多操作").focus());
  expect(lit()).toBe(0);
});

test("四舍五入为零的差值在指标卡、对比表与差值排行里都不着涨跌色", async () => {
  const hair = comparisonOver(pointCard, () => 0.001);
  const single = {
    ...pointCard,
    columns: pointCard.columns.slice(0, 2),
    rows: pointCard.rows.slice(0, 1),
  };
  const toned = (container: ParentNode) =>
    container.querySelectorAll(".text-chart-positive, .text-chart-negative, [data-bar]").length;
  const kpi = render(<CrystalBoxCard payload={{ ...single, comparison: hair }} />);
  expect(stage(kpi.container)).toBe("kpi");
  expect(kpi.container.querySelector("[data-comparison] table")).toBeNull();
  expect(toned(kpi.container)).toBe(0);
  cleanup();

  const ranked = render(
    <CrystalBoxCard
      payload={{ ...pointCard, columns: pointCard.columns.slice(0, 2), comparison: hair }}
    />,
  );
  await presentation(ranked.container, "显示差值");
  expect(toned(ranked.container)).toBe(0);
});

test("全屏里就地编辑参数时，第一次 Esc 只取消编辑并把焦点交还胶囊，第二次才退出全屏", async () => {
  const { host, patches } = recorder();
  const { container } = render(<CrystalBoxCard payload={base} host={host} />);
  const article = container.querySelector("article")!;
  await click(labelled(container, "全屏"));
  await click(pill(container, "职级"));
  const input = labelled(container, "职级");
  expect(document.activeElement).toBe(input);
  await type(input, "P7");
  await act(() => {
    fireEvent.keyDown(input, { key: "Escape" });
  });
  expect(container.querySelector('[data-card-layer="inline"]')).toBeNull();
  expect(document.activeElement).toBe(pill(container, "职级"));
  expect(article.getAttribute("role")).toBe("dialog");
  await pressEscape();
  expect(article.getAttribute("role")).toBeNull();
  expect(patches).toEqual([]);
});

test("全屏接管焦点与页面滚动，Tab 在卡片内循环，退出后原样交还", async () => {
  const { host } = recorder({ dimensions });
  const { container } = render(<CrystalBoxCard payload={pointCard} host={host} />);
  document.body.style.overflow = "clip";
  const opener = labelled(container, "全屏");
  await act(() => opener.focus());
  await click(opener);
  const article = container.querySelector<HTMLElement>("article")!;
  expect(document.activeElement).toBe(article);
  expect(document.body.style.overflow).toBe("hidden");

  const stops = Array.from(article.querySelectorAll<HTMLElement>("button:not(:disabled)"));
  const tab = (shiftKey: boolean) =>
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey });
    });
  await tab(true);
  expect(document.activeElement).toBe(stops.at(-1)!);
  await tab(false);
  expect(document.activeElement).toBe(stops[0]!);
  await act(() => stops[1]!.focus());
  await tab(false);
  expect(document.activeElement).toBe(stops[1]!);

  await pressEscape();
  expect(document.body.style.overflow).toBe("clip");
  expect(document.activeElement).toBe(labelled(container, "全屏"));
});

test("全屏中打开的浮层先收下 Esc；卡片在全屏中卸载时也归还页面滚动", async () => {
  const { host } = recorder({ dimensions });
  const { container, unmount } = render(<CrystalBoxCard payload={regroupable} host={host} />);
  await click(labelled(container, "全屏"));
  await openPill(container, "分组", "选择分组维度");
  await pressEscape();
  expect(popupOpen("选择分组维度")).toBe(false);
  expect(document.body.style.overflow).toBe("hidden");
  unmount();
  expect(document.body.style.overflow).toBe("");
});

test("宿主全屏时卡片撑满外框并在内部滚动，图表保住可读高度，表格占满余下空间", async () => {
  const host: CardHost = { fullscreen: { active: true, toggle: () => undefined } };
  const { container } = render(
    <CrystalBoxCard payload={asChart(trend, "headcount")} host={host} />,
  );
  const article = container.querySelector("article")!;
  for (const name of ["h-full", "min-h-0", "overflow-auto"])
    expect(article.classList.contains(name), name).toBe(true);
  const frame = () => container.querySelector("[data-stage]")!.parentElement!;
  expect(frame().className).toContain("min-h-96");
  await presentation(container, "表格");
  expect(frame().className).toContain("min-h-64");
  expect(container.querySelector('[data-stage="table"]')?.className).toContain(
    "min-h-0 flex-1 overflow-auto",
  );
  cleanup();

  const inline = renderHtml(
    <CrystalBoxCard payload={trend} host={{ fullscreen: { active: false } }} />,
  );
  expect(inline).not.toContain("h-full min-h-0");
});

test("两列数值加一列文本时，切图只点名一列，保存和钉看板再打开仍是该列", async () => {
  const mixed: CrystalBoxPayload = {
    ...pointCard,
    columns: [
      ...pointCard.columns,
      { key: "band", title: "职级带", role: "measure", scalar: "string", suppressible: false },
    ],
    rows: pointCard.rows.map((row) => ({ ...row, band: { value: "P5" } })),
  };
  const kept: unknown[] = [];
  const planned = (source: SaveSource) => defaultPresentationOf(planSavePresentation(source));
  const host: CardHost = {
    saveView: (source) => void kept.push(planned(source)),
    pinToBoard: (source) => void kept.push(planned(source)),
  };
  const { container } = render(<CrystalBoxCard payload={asChart(mixed)} host={host} />);
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="coverage"]')).not.toBeNull();
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("在职人数");
  const editor = await openPlotEditor(container);
  expect(editor.textContent).not.toContain("全部指标");
  await click(button(editor, "离职率"));
  await click(button(editor, "在职人数"));
  await pressEscape();
  await presentation(container, "排行条");
  await choose(container, "存为视图");
  await choose(container, "添加到看板");
  const chosen = {
    default_view: "chart" as const,
    plot: { kind: "rank" as const, measure: "leave_rate" },
  };
  expect(kept).toEqual([chosen, chosen]);
  cleanup();
  const reopened = render(
    <CrystalBoxCard
      payload={{ ...mixed, view_spec: { ...mixed.view_spec, presentation: chosen } }}
      variant="tile"
    />,
  );
  expect(stage(reopened.container)).toBe("chart");
  expect(measureOf(reopened.container)).toBe("离职率");
  expect(reopened.container.textContent).toContain("仅绘制");
  await presentation(reopened.container, "表格");
  expect(stage(reopened.container)).toBe("table");
});

test("点名列的技术别名被不同指标复用后，先展示完整结果并说明原因", async () => {
  const { container, rerender } = render(<CrystalBoxCard payload={pointCard} />);
  await click(labelled(container, "按「离职率」排序"));
  expect(labels(container)).toEqual(["Org B", "Org A"]);
  await presentation(container, "图表");
  const editor = await openPlotEditor(container);
  await click(button(editor, "在职人数"));
  await pressEscape();
  const next = {
    ...pointCard,
    run_id: "run-2",
    reading: {
      ...pointCard.reading,
      uses: {
        ...pointCard.reading.uses,
        leave_rate: { ...pointCard.reading.uses.leave_rate!, unit_id: "another_rate" },
      },
    },
  };
  rerender(<CrystalBoxCard payload={next} />);
  expect(stage(container)).toBe("table");
  expect(labels(container)).toEqual(["Org A", "Org B"]);
  expect(container.querySelector('[data-chart-hint="focus"]')).not.toBeNull();
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("全部指标");
});

test("点名的图切到表格再切回仍画原列，另存表格只保存表格，显式带 plot 的旧表格预设重开仍记图表焦点", async () => {
  const cases: [CrystalBoxPayload, PlotSpec][] = [
    [pointCard, { kind: "rank", measure: "leave_rate" }],
    [trend, { kind: "series", layers: [{ measure: "leave_rate" }] }],
  ];
  for (const [payload, expectedPlot] of cases) {
    const saved: unknown[] = [];
    const savedPlans: unknown[] = [];
    const host: CardHost = {
      saveView: (source) => {
        const plan = planSavePresentation(source);
        saved.push(defaultPresentationOf(plan));
        savedPlans.push(plan.kind);
      },
    };
    const { container } = render(
      <CrystalBoxCard payload={asChart(payload, "leave_rate")} host={host} />,
    );
    expect(measureOf(container)).toBe("离职率");
    await presentation(container, "表格");
    await choose(container, "存为视图");
    await presentation(container, "图表");
    expect(measureOf(container)).toBe("离职率");
    await choose(container, "存为视图");
    // 回到与初始打开完全一致的图表时，savePlan 为 inherit（chosen 为 undefined），服务端原样继承 expectedPlot
    expect(saved).toEqual([{ default_view: "table" }, undefined]);
    expect(savedPlans).toEqual(["replace", "inherit"]);
    cleanup();
    const reopenedSaved: unknown[] = [];
    const reopened = render(
      <CrystalBoxCard
        variant="tile"
        host={{
          saveView: (source) =>
            void reopenedSaved.push(defaultPresentationOf(planSavePresentation(source))),
        }}
        payload={{
          ...payload,
          view_spec: {
            ...payload.view_spec,
            presentation: { default_view: "table", plot: expectedPlot },
          },
        }}
      />,
    );
    expect(stage(reopened.container)).toBe("table");
    await presentation(reopened.container, "图表");
    expect(measureOf(reopened.container)).toBe("离职率");
    cleanup();
  }
  const { container } = render(<CrystalBoxCard payload={asChart(pointCard, "leave_rate")} />);
  const editor = await openPlotEditor(container);
  await click(button(editor, "全部指标"));
  await pressEscape();
  await presentation(container, "表格");
  await presentation(container, "图表");
  expect(measureOf(container)).toBe("全部指标");
});

test("单值摘要只用于嵌入的指标卡，显式表格和放大阅读保留各自的展示", () => {
  const scalar: CrystalBoxPayload = {
    ...pointCard,
    columns: [pointCard.columns[1]!],
    rows: [{ headcount: { value: 1200 } }],
    view_spec: { ...pointCard.view_spec, presentation: { default_view: "kpi" } },
  };
  const { container, rerender } = render(<CrystalBoxCard variant="standard" payload={scalar} />);
  const surface = () => container.querySelector("[data-surface]")?.getAttribute("data-surface");
  expect(surface()).toBe("summary");
  rerender(<CrystalBoxCard variant="compact" payload={asTable(scalar)} />);
  expect(surface()).toBe("compact");
  expect(stage(container)).toBe("table");
  rerender(<CrystalBoxCard variant="compact" payload={scalar} expanded />);
  expect(surface()).toBe("analysis");
});

test("紧凑预览按当前顺序展示前五行，展开不丢行，放大与收回保留阅读选择", async () => {
  const payload = asTable(wide);
  const { container, rerender } = render(<CrystalBoxCard variant="compact" payload={payload} />);
  const count = () => container.querySelectorAll("tbody tr").length;
  expect(count()).toBe(5);
  expect(container.textContent).not.toContain("987,654");
  const more = button(container, "展开全部");
  expect(more.textContent).toContain("已显示前 5 行，共 16 行");
  await click(more);
  expect(count()).toBe(16);
  rerender(<CrystalBoxCard variant="compact" expanded payload={payload} />);
  expect(count()).toBe(16);
  rerender(<CrystalBoxCard variant="compact" payload={payload} />);
  expect(count()).toBe(16);
  await click(button(container, "收起至前 5 行"));
  expect(count()).toBe(5);
  rerender(<CrystalBoxCard variant="standard" payload={payload} />);
  expect(count()).toBe(16);
});
