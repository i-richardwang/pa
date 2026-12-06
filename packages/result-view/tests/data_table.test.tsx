import { expect, test } from "bun:test";
import { SERIES_COLORS } from "../src/chart_config.ts";
import { compileTableShading } from "../src/compiler/table_shading.ts";
import { DataTable, INLINE_ROWS, resolveTableSort } from "../src/components/DataTable.tsx";
import type { TableModel } from "../src/components/ViewModels.ts";
import type { ViewScene } from "../src/scene.ts";
import { cleanup, fireEvent, render, renderHtml } from "./_dom.ts";

const column = (label: string, formatKey: string, numeric: boolean, group?: string) => ({
  label,
  formatKey,
  numeric,
  kind: numeric ? ("value" as const) : ("label" as const),
  headerPath: group
    ? [
        { key: `group:${formatKey}`, label: group },
        { key: `leaf:${formatKey}:${label}`, label },
      ]
    : [{ key: `field:${formatKey}`, label }],
});

const flat: TableModel = {
  columns: [
    column("组织", "hr.organization_name", false),
    column("在职人数", "hr.active_employee_count", true),
  ],
  rows: [
    ["研发", 120],
    ["市场", 45],
  ],
};

const grouped: TableModel = {
  columns: [
    column("组织", "hr.organization_name", false),
    column("1月", "hr.active_employee_count", true, "在职人数"),
    column("2月", "hr.active_employee_count", true, "在职人数"),
    column("1月", "hr.turnover_count", true, "离职人数"),
    column("2月", "hr.turnover_count", true, "离职人数"),
  ],
  rows: [["研发", 120, 122, 3, 4]],
};

const renderTable = (model: TableModel, options: { allRows?: boolean; scene?: ViewScene } = {}) =>
  renderHtml(
    <DataTable model={model} scene={options.scene ?? "card"} allRows={options.allRows ?? true} />,
  );

const count = (html: string, needle: string) => html.split(needle).length - 1;
const countTag = (html: string, tag: string) =>
  (html.match(new RegExp(`<${tag}[ >]`, "gi")) ?? []).length;

test("单层表头：每列一个 th，数值列的表头和单元格都右对齐", async () => {
  const html = await renderTable(flat);
  expect(countTag("<thead><th>a</th><th>b</th></thead>", "th")).toBe(2);
  expect(countTag(html, "th")).toBe(2);
  expect(html).toContain("组织");
  expect(html).toContain("在职人数");
  expect(count(html, "text-right")).toBe(flat.rows.length + 1);
  expect(count(html, "flex-row-reverse")).toBe(1);
});

test("切换模型后，只有原排序列仍指向同一列时才保留排序", () => {
  const active = {
    column: 1,
    columnKey: JSON.stringify([
      flat.columns[1].formatKey,
      flat.columns[1].headerPath.map(({ key }) => key),
    ]),
    dir: 1 as const,
  };
  expect(resolveTableSort(active, flat.columns)).toEqual(active);
  expect(resolveTableSort(active, flat.columns.slice(0, 1))).toBeNull();
  expect(
    resolveTableSort(active, [flat.columns[0], column("离职人数", "hr.turnover_count", true)]),
  ).toBeNull();
});

test("表体：明细用常规字重，空值显示破折号，文本列有最大宽度", async () => {
  const withNull: TableModel = {
    columns: flat.columns,
    rows: [
      ["研发", 120],
      [null, null],
    ],
  };
  const html = await renderTable(withNull);
  expect(count(html, "font-normal")).toBeGreaterThanOrEqual(4);
  expect(html).not.toContain("font-bold");
  expect(html).not.toContain("font-semibold");
  expect(count(html, "—")).toBe(2);
  expect(html).toContain('class="text-pa-faint">—');
  expect(html).toMatch(/class="truncate" style="max-width:\s*780px;?"/);
});

test("两层表头：分组单元格 colSpan 覆盖整组，不分组的列 rowSpan 跨两行", async () => {
  const html = await renderTable(grouped);
  expect(html.toLowerCase()).toContain('colspan="2"');
  expect(html.toLowerCase()).toContain('rowspan="2"');
  expect(countTag(html, "th")).toBe(3 + 4);
  expect(count(html, ">组织<")).toBe(1);
});

test("三层表头：按完整路径逐层合并，行维度的表头跨越全部层级", async () => {
  const threeLevels: TableModel = {
    columns: [
      column("组织", "hr.organization_name", false),
      {
        ...column("实际", "hr.active_employee_count", true),
        headerPath: [
          { key: "year:2025", label: "2025" },
          { key: "metric:active_employee_count", label: "在职人数" },
          { key: "scenario:actual", label: "实际" },
        ],
      },
      {
        ...column("计划", "hr.active_employee_count", true),
        headerPath: [
          { key: "year:2025", label: "2025" },
          { key: "metric:active_employee_count", label: "在职人数" },
          { key: "scenario:plan", label: "计划" },
        ],
      },
      {
        ...column("实际", "hr.turnover_rate", true),
        headerPath: [
          { key: "year:2025", label: "2025" },
          { key: "metric:turnover_rate", label: "离职率" },
          { key: "scenario:actual", label: "实际" },
        ],
      },
    ],
    rows: [["研发", 120, 125, 0.04]],
  };
  const html = await renderTable(threeLevels);
  expect(countTag(html, "th")).toBe(7);
  expect(html.toLowerCase()).toContain('colspan="3"');
  expect(html.toLowerCase()).toContain('colspan="2"');
  expect(html.toLowerCase()).toContain('rowspan="3"');
});

test("分组分隔线画在每组第一列左侧并贯穿表体，组边界按 headerPath 变化判断", async () => {
  const html = await renderTable(grouped);
  const bands = new Set(grouped.columns.filter((c) => c.numeric).map((c) => c.headerPath[0]?.key));
  expect(bands.size).toBe(2);
  expect(count(html, "border-l-pa-line")).toBe(bands.size * (2 + grouped.rows.length));
  expect(await renderTable(flat)).not.toContain("border-l");
});

test("单元格通过 sourceRows 对应原始结果行；差值列和空单元格不提供明细入口", async () => {
  const pivot: TableModel = {
    columns: [
      column("组织", "hr.organization_name", false),
      column("2025", "hr.active_employee_count", true),
      column("2026", "hr.active_employee_count", true),
      { ...column("较2025年", "hr.delta", true), kind: "delta" },
    ],
    rows: [
      ["研发", 120, 130, 10],
      ["市场", null, 45, null],
    ],
    sourceRows: [
      [null, 2, 0, 0],
      [null, null, 1, 1],
    ],
  };
  const asked: [number, number][] = [];
  const html = await renderHtml(
    <DataTable
      model={pivot}
      scene="card"
      allRows
      canOpenCell={(row, col) => {
        asked.push([row, col]);
        return true;
      }}
    />,
  );
  const recordCells = html.match(/<button aria-label="查看明细[^>]*/g) ?? [];
  expect(recordCells).toHaveLength(3);
  for (const cell of recordCells) {
    expect(cell).toContain("hover:text-pa-accent");
    expect(cell.replace(/(hover|focus-visible):\S+/g, "")).not.toContain("text-pa-accent");
  }
  expect(asked).toEqual([
    [2, 1],
    [0, 2],
    [1, 2],
  ]);
});

test("总计行吸附在表头下方，不计入明细行数，也不提供明细入口", async () => {
  const asked: number[] = [];
  const html = await renderHtml(
    <DataTable
      model={{ ...flat, summaryRows: [["总体", 165]] }}
      scene="page"
      allRows
      canOpenCell={(row) => {
        asked.push(row);
        return true;
      }}
    />,
  );
  const band = html.match(/<tbody aria-label="总体"[\s\S]*?<\/tbody>/)?.[0] ?? "";
  expect(band).not.toBe("");
  expect(html.indexOf(band)).toBeLessThan(html.indexOf("研发"));
  expect(band).not.toContain("<button");
  expect(asked).toEqual([0, 1]);
});

test("非全屏截断到 INLINE_ROWS 并支持点击展开与收起全部行", () => {
  const many: TableModel = {
    columns: flat.columns,
    rows: Array.from({ length: INLINE_ROWS + 5 }, (_, i) => [`组织${i}`, i]),
  };
  const { container, getByRole } = render(<DataTable model={many} scene="card" allRows={false} />);
  expect(container.innerHTML).toContain(`已显示前 ${INLINE_ROWS} 行 · 共 ${many.rows.length} 行`);
  expect(countTag(container.innerHTML, "tr")).toBe(1 + INLINE_ROWS);

  fireEvent.click(getByRole("button", { name: "展开全部" }));
  expect(countTag(container.innerHTML, "tr")).toBe(1 + many.rows.length);

  fireEvent.click(getByRole("button", { name: "收起" }));
  expect(countTag(container.innerHTML, "tr")).toBe(1 + INLINE_ROWS);
  cleanup();
});

test("热力着色渲染 inset ShadeChip、ink/inverse 字色与仅颜色隐藏数值", async () => {
  const shaded: TableModel = {
    ...flat,
    shading: compileTableShading(
      { palette: SERIES_COLORS[0] },
      flat.columns,
      flat.rows,
      new Set(["hr.active_employee_count"]),
    ),
  };
  const html = await renderTable(shaded, { scene: "page" });
  const chips = html.match(/<div[^>]*data-slot="shade-chip"[^>]*>/g) ?? [];
  expect(chips).toHaveLength(2);
  expect(chips.find((c) => c.includes("1.000"))).toContain("text-pa-ink-fg");
  expect(chips.find((c) => c.includes("0.050"))).toContain("text-pa-ink");
  expect(chips[0]).toContain("-mx-1.5 -my-1.5");

  const colorOnly: TableModel = {
    ...shaded,
    shading: { ...shaded.shading!, values: false },
  };
  const hiddenHtml = await renderTable(colorOnly, { scene: "page" });
  const hiddenChips = hiddenHtml.match(/<div[^>]*data-slot="shade-chip"[^>]*>/g) ?? [];
  expect(hiddenChips).toHaveLength(2);
  for (const chip of hiddenChips) expect(chip).toContain("text-transparent");
});

test("首列是维度时横向固定，首列是数值时不固定", async () => {
  const html = await renderTable(flat, { scene: "page" });
  const cells = [...html.matchAll(/<t[dh] class="([^"]*)"/g)].map((match) => match[1]);
  expect(cells.filter((cls) => cls.includes("sticky left-0")).length).toBe(1 + flat.rows.length);

  const numericFirst = await renderTable(
    {
      columns: [flat.columns[1], flat.columns[0]],
      rows: flat.rows.map(([name, value]) => [value, name]),
    },
    { scene: "page" },
  );
  expect(numericFirst).not.toContain("sticky left-0");
});

test("点击表头可切换升序与降序排列", () => {
  const { container, getByTitle } = render(<DataTable model={flat} scene="card" allRows />);
  const order = () =>
    Array.from(container.querySelectorAll("tbody tr td:first-child")).map((n) => n.textContent);
  expect(order()).toEqual(["研发", "市场"]);

  fireEvent.click(getByTitle("在职人数"));
  expect(order()).toEqual(["市场", "研发"]);

  fireEvent.click(getByTitle("在职人数"));
  expect(order()).toEqual(["研发", "市场"]);
  cleanup();
});

const SPACING_CLASS = /^(?:p|px|py|pt|pb|pl|pr|h|min-h|max-h)-/;
const nonSpacing = (className: string) =>
  className
    .split(/\s+/)
    .filter((name) => name && !SPACING_CLASS.test(name))
    .sort();

const classOf = (html: string, pattern: RegExp) => html.match(pattern)?.[1] ?? "";

test("瓦片场景的密度只改内边距，字号、线色和底色与整页场景相同", async () => {
  expect(nonSpacing("px-2 py-1.5 text-sm border-pa-line-subtle")).toEqual([
    "border-pa-line-subtle",
    "text-sm",
  ]);
  const model: TableModel = { ...flat, summaryRows: [["总体", 165]] };
  const tile = await renderTable(model, { scene: "tile" });
  const wide = await renderTable(model, { scene: "page" });
  const sites: Array<[string, RegExp]> = [
    ["表头格", /<th class="([^"]*)"/],
    ["总体格", /aria-label="总体"[\s\S]*?<td class="([^"]*)"/],
    ["明细格", /<td class="([^"]*)"[^>]*><div[^>]*>研发/],
  ];
  for (const [site, pattern] of sites) {
    const a = classOf(tile, pattern);
    const b = classOf(wide, pattern);
    expect(a, `没有找到 ${site}`).not.toBe("");
    expect(nonSpacing(a)).toEqual(nonSpacing(b));
  }
});
