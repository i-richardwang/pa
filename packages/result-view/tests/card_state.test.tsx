import { afterEach, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render, renderHtml } from "./_dom.ts";
import type {
  BaselineComparison,
  CrystalBoxPayload,
  KernelCell,
  QueryComparison,
} from "@pa/kernel/protocol";
import type { CardHost } from "../src/card_host.ts";
import { CrystalBoxCard } from "../src/components/CrystalBoxCard.tsx";
import {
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
  pickMeasure,
  pill,
  pointCard,
  popupOpen,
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
  const { container } = render(<CrystalBoxCard payload={sparse} />);
  expect(stage(container)).toBe("chart");
  await pickMeasure(container, "离职率");
  expect(stage(container)).toBe("table");
  expect(container.querySelector('[data-chart-hint="undrawable"]')?.textContent).toContain(
    "只有一个时点有数值",
  );
  expect(measureOf(container)).toBe("离职率");
  await pickMeasure(container, "在职人数");
  expect(stage(container)).toBe("chart");
  expect(container.querySelector('[data-chart-hint="undrawable"]')).toBeNull();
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
  await click(button(container, "分组对比"));
  expect(button(container, "显示差值")).toBeDefined();
  rerender(
    <CrystalBoxCard
      payload={{ ...payload, comparison: { ...payload.comparison, kind: "peer" } }}
    />,
  );
  expect(button(container, "分组对比")).toBeDefined();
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
  await click(button(container.querySelector("thead")!, "离职率"));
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
  const { container } = render(<CrystalBoxCard payload={asTable(pointCard)} />);
  const header = () => button(container.querySelector("thead")!, "在职人数");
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
    ["组织\t在职人数\t离职率", "研发 一部 （北京）\t1,200\t4.2%", "Org B\t800\t5.0%"].join("\n"),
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

test("对比变为不可比时面板自行展开说明，换回可比后不沿用旧的开合", async () => {
  const at = (patch: Partial<QueryComparison> = {}) => ({
    ...pointCard,
    comparison: comparisonOver(pointCard, () => 5, patch),
  });
  const { container, rerender } = render(<CrystalBoxCard payload={at()} />);
  const toggle = () => container.querySelector("[data-comparison] > button")!;
  const open = () => toggle().getAttribute("aria-expanded");
  expect(open()).toBe("false");
  const note = "请核对分组";
  rerender(<CrystalBoxCard payload={at({ comparable: false, note, deltas: [] })} />);
  expect(open()).toBe("true");
  expect(container.textContent).toContain(note);
  await click(toggle());
  expect(open()).toBe("false");
  rerender(<CrystalBoxCard payload={at()} />);
  expect(open()).toBe("false");
  await click(toggle());
  rerender(<CrystalBoxCard payload={{ ...at(), run_id: "run-2" }} />);
  expect(open()).toBe("true");
  rerender(<CrystalBoxCard payload={at({ reference_label: "2024-11" })} />);
  expect(open()).toBe("false");
});

test("未能逐项对比的分组如实说明，全部对上时不提", async () => {
  const at = (patch: Partial<QueryComparison>) => ({
    ...pointCard,
    comparison: comparisonOver(pointCard, () => 5, patch),
  });
  const { container, rerender } = render(<CrystalBoxCard payload={at({})} />);
  const toggle = () => container.querySelector("[data-comparison] > button")!;
  const gaps = () => container.querySelector("[data-comparison-gaps]");
  await click(toggle());
  expect(toggle().textContent).not.toContain("部分未对比");
  expect(gaps()).toBeNull();
  rerender(
    <CrystalBoxCard payload={at({ unmatched_current_count: 2, unpaired_value_count: 1 })} />,
  );
  expect(toggle().textContent).toContain("部分未对比");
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
    container.querySelectorAll<HTMLElement>('tbody button[title="查看构成记录"]'),
  );
  await act(() => first!.focus());
  expect(lit()).toBe(1);
  await act(() => second!.focus());
  expect(lit()).toBe(1);
  await act(() => button(container, "添加到看板").focus());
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
  await click(kpi.container.querySelector("[data-comparison] > button")!);
  expect(kpi.container.querySelectorAll("[data-delta]").length).toBeGreaterThan(0);
  expect(toned(kpi.container)).toBe(0);
  cleanup();

  const ranked = render(
    <CrystalBoxCard
      payload={{ ...pointCard, columns: pointCard.columns.slice(0, 2), comparison: hair }}
    />,
  );
  await click(button(ranked.container, "显示差值"));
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
  const { container } = render(<CrystalBoxCard payload={trend} host={host} />);
  const article = container.querySelector("article")!;
  for (const name of ["h-full", "min-h-0", "overflow-auto"])
    expect(article.classList.contains(name), name).toBe(true);
  const frame = () => container.querySelector("[data-stage]")!.parentElement!;
  expect(frame().className).toContain("min-h-96");
  await click(presentation(container, "表格"));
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
