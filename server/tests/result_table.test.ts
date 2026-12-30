import assert from "node:assert/strict";
import { test } from "bun:test";
import {
  alignComparison,
  type CrystalBoxPayload,
  type KernelRow,
  type OutputColumn,
  type QueryComparison,
} from "@pa/kernel";
import { ANSWER_HINT, formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { crystalCsv, csvFilename } from "../src/kernel/card_actions.ts";
import {
  consoleRunUrl,
  projectResultTable,
  recordAnswerBlock,
  recordTarget,
} from "@pa/kernel/protocol";

const clock: OutputColumn = {
  key: "__clock_label",
  title: "观察时点",
  scalar: "string",
  role: "clock",
  suppressible: false,
};
const org: OutputColumn = {
  key: "org",
  title: "组织",
  scalar: "string",
  role: "dimension",
  suppressible: false,
};
const measure = (key: string, title: string, quantity?: "rate" | "stock"): OutputColumn => ({
  key,
  title,
  scalar: "number",
  role: "measure",
  ...(quantity && { quantity }),
  suppressible: true,
});
const headcount = measure("headcount", "在职人数", "stock");

type Cells = Record<string, string | number | null | "hidden">;
const rowsOf = (cells: Cells[]): KernelRow[] =>
  cells.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === "hidden" ? { value: null, suppressed: true as const } : { value },
      ]),
    ),
  );
function card(
  columns: OutputColumn[],
  cells: Cells[],
  rest: Partial<CrystalBoxPayload> = {},
): CrystalBoxPayload {
  const points = [...new Set(cells.flatMap((c) => c.__clock_label ?? []))].map(String);
  return {
    run_id: "run_1",
    reading: { uses: {}, measures: [] },
    clock: { kind: "latest" },
    title: "测试",
    columns,
    rows: rowsOf(cells),
    view_spec: { id: "v", title: "测试", space: "personal", metrics: [] },
    meta: { clock_points: points, suppressed_cell_count: 0 },
    run_facts: {
      clock_points: points,
      gates: [],
      view_filters: [],
      watermarks: [],
      bound_params: {},
    },
    effective_watermarks: {},
    ...rest,
  } as unknown as CrystalBoxPayload;
}
const against = (
  current: CrystalBoxPayload,
  reference: CrystalBoxPayload,
  options: Partial<QueryComparison> = {},
): CrystalBoxPayload => ({
  ...current,
  comparison: alignComparison(current, reference, {
    kind: "yoy",
    current_label: "2026-10",
    reference_label: "2025-10",
    point_pairs: current.meta.clock_points.map((current_label) => ({
      current_label,
      reference_label: current_label.replace("2026", "2025"),
    })),
    ...options,
  }),
});
const lines = (payload: CrystalBoxPayload) =>
  crystalCsv(projectResultTable(payload)).slice(1).trimEnd().split("\r\n");
const titles = (payload: CrystalBoxPayload) =>
  projectResultTable(payload).columns.map((c) => c.title);

test("paired headers survive a comparison with no numeric difference, but need a reference", () => {
  const plain = card([org, headcount], [{ org: "A", headcount: 6 }], {
    overall_row: { headcount: { value: 99 } },
  });
  assert.deepEqual(lines(plain), ["组织,在职人数", "A,6"]);
  const compared = against(plain, card([org, headcount], [{ org: "A", headcount: 4 }]));
  assert.deepEqual(lines(compared), [
    "组织,在职人数（2025年10月）,在职人数（最新一期）,在职人数 差值,在职人数 变化率",
    "A,4,6,2,0.5",
  ]);
  for (const value of [null, "hidden"]) {
    const unavailable = against(plain, card([org, headcount], [{ org: "A", headcount: value }]));
    assert.equal(unavailable.comparison!.comparable, false);
    assert.deepEqual(lines(unavailable), [
      lines(compared)[0],
      value === "hidden" ? "A,—,6,—,—" : "A,,6,,",
    ]);
  }
  const unpaired = against(plain, card([org], [{ org: "A" }]));
  assert.deepEqual(lines(unpaired), lines(plain));
});

test("comparison cells follow their own row, whatever the order, and stay empty where nothing pairs", () => {
  const compared = against(
    card(
      [org, headcount],
      [
        { org: "new", headcount: 3 },
        { org: "A", headcount: 6 },
        { org: "hidden", headcount: 5 },
        { org: "protected", headcount: "hidden" },
        { org: "zero", headcount: 2 },
        { org: null, headcount: 8 },
      ],
    ),
    card(
      [org, headcount],
      [
        { org: null, headcount: 10 },
        { org: "gone", headcount: 7 },
        { org: "zero", headcount: 0 },
        { org: "protected", headcount: 9 },
        { org: "A", headcount: 8 },
      ],
    ),
    { reference_label: "一个长得放不进表头的对照名称" },
  );
  assert.deepEqual(lines(compared), [
    "组织,在职人数（一个长得放不进表头的对照名称）,在职人数（最新一期）,在职人数 差值,在职人数 变化率",
    "new,,3,,",
    "A,8,6,-2,-0.25",
    "—,,5,,",
    "protected,9,—,—,—",
    "zero,0,2,2,",
    ",10,8,-2,-0.2",
    "gone,7,,,",
  ]);
  assert.ok(crystalCsv(projectResultTable(compared)).includes("gone"));
});

test("several measures and clock points each keep their columns, with the period every row is held against", () => {
  const rate = measure("rate", "离职率", "rate");
  const columns = [clock, org, headcount, rate];
  const compared = against(
    card(columns, [
      { __clock_label: "2026-09", org: "A", headcount: 6, rate: 0.3 },
      { __clock_label: "2026-10", org: "A", headcount: 9, rate: "hidden" },
    ]),
    card(columns, [
      { __clock_label: "2025-10", org: "A", headcount: 10, rate: 0.1 },
      { __clock_label: "2025-09", org: "A", headcount: 3, rate: 0.2 },
    ]),
    { current_label: "2026-09..2026-10", reference_label: "2025-09..2025-10" },
  );
  // The reference rows arrive in reverse order.
  const points = compared.comparison!.deltas.map((d) => [d.clock_label, d.reference_clock_label]);
  assert.equal(new Set(points.map(([, reference]) => reference)).size, 2);
  const { columns: projected, rows } = projectResultTable(compared);
  assert.deepEqual(
    projected
      .filter((c) => !columns.some((original) => original.key === c.key))
      .map(({ key, role, scalar, quantity }) => [key, role, scalar, quantity]),
    [
      ["__reference_clock_label", "clock", "string", undefined],
      ["headcount__reference", "measure", "number", "stock"],
      ["headcount__delta", "measure", "number", "stock"],
      ["headcount__pct_change", "measure", "number", "rate"],
      ["rate__reference", "measure", "number", "rate"],
      ["rate__delta", "measure", "number", "rate"],
    ],
  );
  assert.equal(projected[0]!.title, "对照时点");
  for (const row of rows) {
    const point = row.__clock_label!.value;
    const [, reference] = points.find(([current]) => current === point)!;
    assert.equal(row.__reference_clock_label!.value, reference);
  }

  assert.equal(rows[0]!.rate__delta!.value, 0.1);
  assert.equal(rows[1]!.rate__reference!.value, 0.1);
});

test("a series names its reference points even when protection leaves a single difference", () => {
  const columns = [clock, headcount];
  const series = (september: number | "hidden") =>
    against(
      card(columns, [
        { __clock_label: "2026-09", headcount: 6 },
        { __clock_label: "2026-10", headcount: 9 },
      ]),
      card(columns, [
        { __clock_label: "2025-09", headcount: september },
        { __clock_label: "2025-10", headcount: 4 },
      ]),
      { current_label: "2026-09..2026-10", reference_label: "2025-09..2025-10" },
    );
  const whole = projectResultTable(series(3));
  const cut = series("hidden");
  assert.deepEqual([cut.comparison!.deltas.length, cut.comparison!.suppressed_delta_count], [1, 1]);
  const { columns: kept, rows } = projectResultTable(cut);
  assert.deepEqual(kept, whole.columns);
  assert.ok(kept.some((c) => c.title === "对照时点"));
  assert.deepEqual(
    rows.map((row) => row.__reference_clock_label!.value),
    ["2025-09", "2025-10"],
  );
  // One point on either side is named by the headers.
  const single = (label: string) => card(columns, [{ __clock_label: label, headcount: 6 }]);
  assert.ok(!titles(against(single("2026-10"), single("2025-10"))).includes("对照时点"));
});

test("the overall difference of a rate has no relative change either", () => {
  const rate = measure("rate", "离职率", "rate");
  const side = (value: number) =>
    card([org, headcount, rate], [{ org: "A", headcount: value * 10, rate: value }], {
      overall_row: { headcount: { value: value * 10 }, rate: { value } },
    });
  const { comparison } = formatQueryForAgent(against(side(0.5), side(0.25)));
  const [people, share] = comparison!.overall_delta!;
  assert.deepEqual([people!.diff, people!.pct_change], [2.5, 1]);
  assert.equal(share!.diff, 0.25);
  assert.equal("pct_change" in share!, false);
});

test("columns a spreadsheet guard would head alike stay apart in the file", () => {
  const formulas = card(
    [measure("a", "=x"), measure("b", "'=x"), measure("c", "=x")],
    [{ a: 1, b: 2, c: 3 }],
  );
  assert.deepEqual(titles(formulas), ["=x", "'=x（b）", "=x（c）"]);
  assert.deepEqual(lines(formulas), ["'=x,'=x（b）,'=x（c）", "1,2,3"]);
});

test("a file name is cut between characters, never within one", () => {
  const name = csvFilename(`${"汉".repeat(59)}📊尾`, "run_1");
  assert.equal(name, `${"汉".repeat(59)}📊_run1.csv`);
  assert.doesNotThrow(() => encodeURIComponent(name));
  assert.doesNotThrow(() => encodeURIComponent(csvFilename("半个\ud83d字符", "run_1")));
});

test("no two columns share a title or a key, whatever measures and aliases are called", () => {
  const twins = card(
    [org, headcount, measure("again", "在职人数"), measure("odd", "在职人数 差值")],
    [{ org: "A", headcount: 6, again: 5, odd: 1 }],
  );
  assert.deepEqual(titles(twins), ["组织", "在职人数", "在职人数（again）", "在职人数 差值"]);
  const all = titles(against(twins, twins));
  assert.equal(new Set(all).size, all.length, all.join());
  assert.ok(all.includes("在职人数 差值（2）"));
  const keys = card(
    [org, headcount, measure("headcount__delta", "别名")],
    [{ org: "A", headcount: 6, headcount__delta: 1 }],
  );
  const table = projectResultTable(against(keys, keys));
  assert.equal(new Set(table.columns.map((c) => c.key)).size, table.columns.length);
  assert.equal(table.rows[0]!.headcount__delta!.value, 1);
});

test("a baseline is headed 官方 and unrelated peer measures are not paired", () => {
  const current = card([headcount], [{ headcount: 6 }]);
  const leavers = card([measure("leavers", "离职人数", "stock")], [{ leavers: 2 }]);
  assert.deepEqual(titles(against(current, leavers, { kind: "peer", reference_label: "同期" })), [
    "在职人数",
  ]);
  assert.equal(titles(against(current, current, { kind: "baseline" }))[0], "在职人数（官方）");
});

const many = (count: number, columns = [org, headcount], extra: Cells = {}) =>
  card(
    columns,
    Array.from({ length: count }, (_, i) => ({ org: `组织 ${i}`, headcount: i, ...extra })),
  );
const baseUrl = "https://pa.example";

test("a model reads up to a hundred rows whole and thirty of a longer result", () => {
  const whole = formatQueryForAgent(many(100), { baseUrl });
  assert.deepEqual(
    [whole.rows.length, whole.returned_rows, whole.total_rows, whole.truncated],
    [100, 100, 100, false],
  );
  assert.equal("truncation_note" in whole, false);
  assert.equal(whole.answer_hint, ANSWER_HINT);
  assert.equal(whole.console_url, "https://pa.example/explore?run=run_1");

  const long = formatQueryForAgent(many(101), { baseUrl });
  assert.deepEqual(
    [long.rows.length, long.returned_rows, long.total_rows, long.truncated],
    [30, 30, 101, true],
  );
  assert.ok(long.truncation_note);
  assert.equal(long.answer_hint, ANSWER_HINT);
  assert.equal(long.console_url, "https://pa.example/explore?run=run_1");
  assert.equal(long.truncation_reason, "row_limit");
  assert.match(long.truncation_note, /超过 100 行，仅返回前 30 行，共 101 行/);
  assert.match(long.truncation_note, /并非按指标从高到低/);
  assert.match(long.truncation_note, /create_export.*console_url/);

  const note = (view: Partial<CrystalBoxPayload["view_spec"]>) => {
    const payload = many(101);
    const read = formatQueryForAgent({
      ...payload,
      view_spec: { ...payload.view_spec, ...view },
    });
    assert.ok(read.truncation_note);
    // Without an address there is neither a link nor a tool to send the reader to.
    assert.equal("console_url" in read, false);
    assert.doesNotMatch(read.truncation_note, /create_export/);
    return read.truncation_note;
  };
  assert.match(note({ sort: [{ column: "headcount", direction: "desc" }] }), /所请求的排序/);
  assert.match(
    note({ limit: 500, sort: [{ column: "headcount", direction: "asc" }] }),
    /所请求的排序/,
  );
});

test("a wide table is cut to the character budget, however few rows it has", () => {
  const wide = Array.from({ length: 25 }, (_, i) => measure(`measure_number_${i}`, `指标 ${i}`));
  const filler = Object.fromEntries(wide.map((c) => [c.key, 123456.789]));
  const read = formatQueryForAgent(many(90, [org, headcount, ...wide], filler), { baseUrl });
  assert.ok(read.truncation_note);
  assert.deepEqual(
    [read.truncated, read.truncation_reason, read.total_rows],
    [true, "size_limit", 90],
  );
  assert.match(read.truncation_note, /表格过宽/);
  assert.ok(JSON.stringify(read.rows).length <= 24_000);
  const wider = formatQueryForAgent(many(90, [org, headcount], { org: "长".repeat(1_500) }));
  assert.ok(wider.returned_rows > 1 && wider.returned_rows < 30);
  // The budget holds for a first row over it too, which leaves nothing to preview.
  for (const count of [1, 3]) {
    const none = formatQueryForAgent(many(count, [org], { org: "长".repeat(30_000) }), { baseUrl });
    assert.ok(none.truncation_note);
    assert.deepEqual(
      [none.rows, none.returned_rows, none.total_rows, none.truncated, none.truncation_reason],
      [[], 0, count, true, "size_limit"],
    );
    assert.match(none.truncation_note, new RegExp(`已省略预览行，共 ${count} 行。`));
    assert.doesNotMatch(none.truncation_note, /仅返回前|预览行按/);
    assert.ok(none.console_url);
    assert.equal("answer_hint" in none, false);
    assert.ok(JSON.stringify(none).length <= 24_000);
  }
});

test("多行展示卡片附带精简表达提示，单行、空表、静默与名单展开均不附带", () => {
  assert.equal(formatQueryForAgent(many(2)).answer_hint, ANSWER_HINT);
  assert.equal("answer_hint" in formatQueryForAgent(many(1)), false);
  assert.equal("answer_hint" in formatQueryForAgent(many(0)), false);
  assert.equal("answer_hint" in formatQueryForAgent(many(5), { card_presented: false }), false);
  assert.equal(
    "answer_hint" in
      formatQueryForAgent(many(5), {
        records: [{ measure: "headcount", row: "overall", kind: "people" }],
      }),
    false,
  );
});

test("a preview keeps every difference on its row and lists none apart", () => {
  const current = many(150);
  const reference = {
    ...current,
    run_id: "run_ref",
    publication_version: "2025-10-01",
    rows: rowsOf(Array.from({ length: 150 }, (_, i) => ({ org: `组织 ${149 - i}`, headcount: 1 }))),
  };
  const read = formatQueryForAgent(against(current, reference));
  assert.equal(read.rows.length, 30);
  read.rows.forEach((row, i) => {
    assert.deepEqual([row.headcount__reference, row.headcount__delta], [1, i - 1], String(row.org));
  });
  assert.equal("deltas" in read.comparison!, false);
  assert.deepEqual(
    [read.comparison!.reference_run_id, read.comparison!.reference_publication_version],
    ["run_ref", "2025-10-01"],
  );
  const protectedRow = against(
    card(
      [org, headcount],
      [
        { org: "A", headcount: "hidden" },
        { org: "B", headcount: 4 },
      ],
    ),
    card(
      [org, headcount],
      [
        { org: "A", headcount: 3 },
        { org: "B", headcount: 4 },
      ],
    ),
  );
  assert.deepEqual(formatQueryForAgent(protectedRow).rows[0], {
    org: "A",
    headcount: "<suppressed>",
    headcount__reference: 3,
    headcount__delta: "<suppressed>",
    headcount__pct_change: "<suppressed>",
  });
});

test("每人金额以基本单位导出，差值同单位，变化率仍为比例", () => {
  const perPerson: OutputColumn = {
    ...measure("avg", "人均金额", "rate"),
    value_unit: { symbol: "元/人", scale: "万" },
  };
  const make = (avg: number) => card([perPerson], [{ avg }]);
  const compared = against(make(30000), make(20000));
  assert.deepEqual(lines(compared), [
    "人均金额（2025年10月）（元/人）,人均金额（最新一期）（元/人）,人均金额 差值（元/人）,人均金额 变化率",
    "20000,30000,10000,0.5",
  ]);
  const agent = formatQueryForAgent(compared);
  assert.deepEqual(
    agent.columns.map((c) => c.value_unit),
    [perPerson.value_unit, perPerson.value_unit, perPerson.value_unit, "percent"],
  );
  assert.deepEqual(agent.rows[0], {
    avg: 30000,
    avg__reference: 20000,
    avg__delta: 10000,
    avg__pct_change: 0.5,
  });
});

test("明细金额的筛选条件与汇总金额的展示倍率相互独立", () => {
  const amount: OutputColumn = {
    ...measure("amount_sum", "金额合计"),
    value_unit: { symbol: "元", scale: "万" },
  };
  const result = card([amount], [{ amount_sum: 180000 }]);
  const filter = { column: "amount", op: "gte", value: 100000 } as const;
  result.view_spec.filters = [filter];
  result.run_facts.view_filters = [{ filter, title: "金额", value_unit: { symbol: "元" } }];
  const agent = formatQueryForAgent(result);
  assert.deepEqual(agent.run_facts.view_filters, result.run_facts.view_filters);
  assert.match(agent.columns[0]!.title, /明细 · 金额（元）≥100000/);
  assert.match(lines(result)[0]!, /明细 · 金额（元）≥100000/);
});

test("模型从结构化单元格区分空值、零值和隐藏值", () => {
  const row = card(
    [measure("missing", "未命中"), measure("zero", "实为零"), measure("guarded", "受保护")],
    [{ missing: null, zero: 0, guarded: "hidden" }],
  );
  const read = formatQueryForAgent(row);
  assert.deepEqual(read.rows, [{ missing: null, zero: 0, guarded: "<suppressed>" }]);
  assert.equal("empty_measure_notes" in read, false);
});

test("单侧为空保留对侧原值与仅对照侧存在的分组", () => {
  const cols = [org, headcount];
  const payload = against(
    card(cols, [{ org: "A", headcount: null }]),
    card(cols, [
      { org: "A", headcount: 4 },
      { org: "B", headcount: 8 },
    ]),
  );
  const table = projectResultTable(payload);
  assert.deepEqual(
    table.rows.map((row) => [
      row.org?.value,
      row.headcount?.value,
      row.headcount__reference?.value,
      row.headcount__delta?.value,
    ]),
    [
      ["A", null, 4, null],
      ["B", null, 8, null],
    ],
  );
  assert.deepEqual(
    formatQueryForAgent(payload).rows.map((r) => r.headcount__reference),
    [4, 8],
  );
});

test("展开对照表时扁平列不携带交互下钻元数据，且智能体摘要仅报告可下钻的当前指标", () => {
  const drillable: OutputColumn = {
    ...headcount,
    drilldown: { kind: "people", dimensions: ["org"], overall: "records" },
  };
  const payload = against(
    card([org, drillable], [{ org: "A", headcount: 6 }]),
    card([org, headcount], [{ org: "A", headcount: 4 }]),
  );
  const table = projectResultTable(payload);
  assert.ok(table.columns.every((col) => !("drilldown" in col)));
  const agent = formatQueryForAgent(payload);
  assert.deepEqual(agent.record_actions, [{ measure: "headcount", kind: "people" }]);
  payload.overall_row = { headcount: { value: 6 } };
  const summary = { measure: "headcount", row: "overall" as const };
  const rows = { ...summary, kind: "records" as const };
  assert.deepEqual(recordTarget(payload, summary), rows);
  assert.equal(recordAnswerBlock(payload, { ...summary, kind: "people" }), "mismatch");
  assert.deepEqual(formatQueryForAgent(payload, { records: [rows] }).record_actions, [
    { measure: "headcount", kind: "records" },
  ]);
});

test("模型仅获得可打开的记录链接，区分分母队列和被保护的数值", () => {
  const ratio: OutputColumn = {
    ...measure("ratio", "占比", "rate"),
    drilldown: { kind: "denominator", dimensions: [] },
  };
  const hidden = formatQueryForAgent(card([ratio], [{ ratio: "hidden" }]), { baseUrl });
  assert.equal("can_drilldown" in hidden || "drillable_measures" in hidden, false);
  assert.deepEqual(hidden.record_actions, [{ measure: "ratio", unavailable: "suppressed" }]);
  const shown = formatQueryForAgent(card([ratio], [{ ratio: 0.5 }]), { baseUrl });
  assert.deepEqual(shown.record_actions, [
    {
      measure: "ratio",
      kind: "denominator",
      url: consoleRunUrl(baseUrl, "run_1", [{ measure: "ratio", row: 0, kind: "denominator" }]),
    },
  ]);
});
