// @vitest-environment happy-dom
import { expect, test } from "bun:test";
import { renderHtml } from "./_dom.ts";
import { formatMeasureValue, type OutputColumn, sharedDecimals } from "@pa/kernel/protocol";
import { ValueCell } from "../src/components/ValueCell.tsx";

const column: OutputColumn = {
  key: "headcount",
  title: "在职人数",
  scalar: "number",
  role: "measure",
  quantity: "stock",
  suppressible: true,
};

test("缺失单元格与空值单元格同样以次要色显示占位符，且都不可下钻", async () => {
  const missing = await renderHtml(
    <ValueCell cell={undefined} column={column} onDrill={() => {}} />,
  );
  const empty = await renderHtml(
    <ValueCell cell={{ value: null }} column={column} onDrill={() => {}} />,
  );
  expect(missing).toBe(empty);
  expect(missing).toContain("text-tertiary");
  expect(missing).toContain("—");
  expect(missing).not.toContain("<button");

  const present = await renderHtml(<ValueCell cell={{ value: 0 }} column={column} />);
  expect(present).not.toContain("text-tertiary");
  expect(present).toContain(">0<");
});

test("同一列的数按最长的小数位补齐；整数列与比率不受影响", () => {
  const column = (values: (number | null)[], quantity: "duration" | "rate" = "duration") => {
    const decimals = sharedDecimals(values, { quantity });
    return values.map((value) => formatMeasureValue(value, { quantity }, decimals));
  };
  expect(column([39.89, 40.3, 39.9, 41, null])).toEqual(["39.89", "40.30", "39.90", "41.00", "—"]);
  expect(column([40.5, 41])).toEqual(["40.5", "41.0"]);
  expect(column([222, 1078])).toEqual(["222", "1,078"]);
  expect(column([40.001, 41])).toEqual(["40", "41"]);
  expect(column([0.0825, 0.09], "rate")).toEqual(["8.3%", "9.0%"]);
});
