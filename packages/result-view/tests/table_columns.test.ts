import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload, KernelCell, OutputColumn } from "@pa/kernel/protocol";
import { tableColumns } from "../src/compiler/table_columns.ts";

const column = (key: string, patch: Partial<OutputColumn> = {}): OutputColumn => ({
  key,
  title: key,
  role: "dimension",
  scalar: "string",
  suppressible: false,
  ...patch,
});
const MEASURE = column("hc", { role: "measure", scalar: "number" });
const table = (columns: OutputColumn[], rows: Record<string, KernelCell["value"]>[]) =>
  tableColumns({
    columns,
    rows: rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { value }])),
    ),
  } as CrystalBoxPayload).map(({ column: c, code }) => [c.key, !!code]);

const CODED = [column("dept_code"), column("dept_name"), MEASURE];

test("与名称一一对应的编码列排到名称之后并弱化，一列也不丢", () => {
  assert.deepEqual(
    table(CODED, [
      { dept_code: "data", dept_name: "数据分析", hc: 1 },
      { dept_code: "design", dept_name: "用户体验", hc: 2 },
    ]),
    [
      ["dept_name", false],
      ["dept_code", true],
      ["hc", false],
    ],
  );
});

test("编码分得比名称更细或更粗时，它承载信息，原样保留", () => {
  const kept = [
    ["dept_code", false],
    ["dept_name", false],
    ["hc", false],
  ];
  assert.deepEqual(
    table(CODED, [
      { dept_code: "d1", dept_name: "数据分析", hc: 1 },
      { dept_code: "d2", dept_name: "数据分析", hc: 2 },
    ]),
    kept,
  );
  assert.deepEqual(
    table(CODED, [
      { dept_code: "d1", dept_name: "数据分析", hc: 1 },
      { dept_code: "d1", dept_name: "用户体验", hc: 2 },
    ]),
    kept,
  );
});
