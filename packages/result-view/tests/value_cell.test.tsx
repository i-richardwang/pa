import { expect, test } from "bun:test";
import { renderHtml } from "./_dom.ts";
import type { OutputColumn } from "@pa/kernel/protocol";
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
