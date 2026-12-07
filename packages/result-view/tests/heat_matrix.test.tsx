import { expect, test } from "bun:test";
import { compileTableShading } from "../src/compiler/table_shading.ts";
import { INLINE_ROWS } from "../src/components/DataTable.tsx";
import { HeatMatrix } from "../src/components/HeatMatrix.tsx";
import type { TableColumn, TableModel } from "../src/components/ViewModels.ts";
import type { ViewScene } from "../src/scene.ts";
import { cleanup, fireEvent, render } from "./_dom.ts";

const month = (key: string, label: string): TableColumn => ({
  kind: "value",
  label,
  formatKey: "headcount",
  format: "number",
  numeric: true,
  drillable: true,
  headerPath: [{ key, label }],
});

const columns: TableColumn[] = [
  {
    kind: "label",
    label: "部门",
    formatKey: "dept",
    numeric: false,
    headerPath: [{ key: "row:0:dept", label: "部门" }],
  },
  month("m1", "1月"),
  month("m2", "2月"),
  {
    kind: "delta",
    label: "较上月",
    formatKey: "headcount",
    format: "percent",
    numeric: true,
    headerPath: [{ key: "delta", label: "较上月" }],
  },
];

function matrix(rowCount = 2, values = true): TableModel {
  const rows = Array.from({ length: rowCount }, (_, i) =>
    i === 1 ? ["市场", 20, null, null] : [`部门${i}`, 100 + i, 60, 0.125],
  );
  const shading = compileTableShading(
    { palette: "#5695f1", values },
    columns,
    rows,
    new Set(["headcount"]),
  );
  return {
    columns,
    rows,
    sourceRows: rows.map((row, i) => [null, i * 2, row[2] === null ? null : i * 2 + 1, null]),
    summaryRows: [["总计", 300, 200, 0.05]],
    shading,
    layout: "matrix",
  };
}

function mount(
  model: TableModel,
  scene: ViewScene = "page",
  open?: { can: (row: number, column: number) => boolean; calls: [number, number][] },
) {
  if (!model.shading) throw new Error("矩阵需要着色");
  return render(
    <HeatMatrix
      model={model}
      shading={model.shading}
      scene={scene}
      allRows={scene !== "card"}
      canOpenCell={open?.can}
      onOpenCell={open ? (row, column) => open.calls.push([row, column]) : undefined}
    />,
  );
}

test("热力矩阵用网格语义渲染，表头只读不排序，行头与数值居中分列", () => {
  const { container, getAllByRole, queryByRole } = mount(matrix());
  expect(container.querySelector("table")).not.toBeNull();
  expect(getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "部门",
    "1月",
    "2月",
    "较上月",
  ]);
  expect(getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual([
    "部门0",
    "市场",
    "总计",
  ]);
  expect(queryByRole("button")).toBeNull();
  const cell = getAllByRole("cell")[0];
  expect(cell.className).toContain("rounded-[5px] border-2 border-transparent");
  expect(cell.firstElementChild?.className).toContain("justify-center");
  expect(cell.firstElementChild?.className).toContain("rounded-[3px]");
  cleanup();
});

test("单元格按值着色，空值与保护值显示破折号且不着色，差值列与总计行不着色", () => {
  const { getAllByRole } = mount(matrix());
  const rows = getAllByRole("row").slice(1);
  const faces = (row: HTMLElement) =>
    Array.from(row.querySelectorAll("td")).map((cell) => cell.firstElementChild as HTMLElement);
  const [top, , delta] = faces(rows[0]);
  expect(top.getAttribute("style")).toMatch(/background-color/);
  expect(delta.getAttribute("style")).toBeNull();
  expect(delta.textContent).toBe("+12.5%");

  const [, empty] = faces(rows[1]);
  expect(empty.textContent).toBe("—");
  expect(empty.getAttribute("style")).toBeNull();
  expect(empty.className).toContain("text-tertiary");

  const total = rows.at(-1) as HTMLElement;
  expect(total.textContent).toContain("总计");
  for (const face of faces(total)) {
    expect(face.getAttribute("style")).toBeNull();
    expect(face.className).toContain("font-book");
  }
  cleanup();
});

test("关闭数值显示时着色保留、数字透明", () => {
  const { getAllByRole } = mount(matrix(2, false));
  const face = getAllByRole("cell")[0].firstElementChild as HTMLElement;
  expect(face.getAttribute("style")).toMatch(/background-color/);
  expect(face.className).toContain("text-transparent");
  cleanup();
});

test("可下钻的单元格是按钮，悬停描边并按原始结果行回传坐标", () => {
  const calls: [number, number][] = [];
  const { getByRole, queryByRole } = mount(matrix(), "page", {
    can: (row) => row !== 2,
    calls,
  });
  fireEvent.click(getByRole("button", { name: "查看明细：1月 100" }));
  expect(calls).toEqual([[0, 1]]);
  expect(queryByRole("button", { name: "查看明细：1月 20" })).toBeNull();
  const frame = getByRole("button", { name: "查看明细：2月 60" }).parentElement;
  expect(frame?.className).toContain("has-[button:hover]:border-interactive-strong");
  cleanup();
});

test("卡片场景只露出前几行并可展开，整页场景显示全部行", () => {
  const many = matrix(INLINE_ROWS + 3);
  const card = mount(many, "card");
  expect(card.getAllByRole("rowheader")).toHaveLength(INLINE_ROWS + 1);
  fireEvent.click(card.getByRole("button", { name: "展开全部" }));
  expect(card.getAllByRole("rowheader")).toHaveLength(INLINE_ROWS + 4);
  cleanup();

  const page = mount(many, "page");
  expect(page.getAllByRole("rowheader")).toHaveLength(INLINE_ROWS + 4);
  expect(page.queryByRole("button", { name: "展开全部" })).toBeNull();
  cleanup();
});

test("没有总计行时网格模板不含零次重复，避免整条声明失效", () => {
  const model = { ...matrix(), summaryRows: undefined };
  const { container } = mount(model);
  const style = container.querySelector("table")?.getAttribute("style") ?? "";
  expect(style).not.toContain("repeat(0");
  expect(style).toContain("repeat(2, minmax(32px, 1fr))");
  cleanup();
});
