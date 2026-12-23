import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AttributionDimension, AttributionPayload } from "@pa/kernel/protocol";
import { attributionTitle } from "@pa/kernel/protocol";
import {
  citedText,
  composeBrief,
  MarkerFilter,
  shownBlocks,
  type StoredBlock,
} from "../src/agent/brief.ts";
import { attributionFollowups, legalFollowups } from "../src/agent/followups.ts";
import { type EvidenceTable, verifyNumbers } from "../src/agent/grounding.ts";
import type { BriefBlock, VerifiedNumberSpan } from "../src/protocol/index.ts";
import { PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const known =
  (...ids: string[]) =>
  (id: string) =>
    ids.includes(id);
const outline = (blocks: readonly StoredBlock[]) =>
  blocks.map((b) =>
    b.kind === "exhibit"
      ? b.evidence_id
      : b.kind === "prose"
        ? b.citations.map((c) => c.evidence_id)
        : b.kind,
  );

test("markers never reach the reader, however the stream splits them", () => {
  const text = "[开头] 人数上升[E12]，见表\n[E3]\n[E1234] 与 [备注] 与 [E";
  const expected = "[开头] 人数上升，见表\n\n[E1234] 与 [备注] 与 [E";
  for (let size = 1; size <= text.length; size++) {
    const filter = new MarkerFilter();
    let shown = "";
    for (let i = 0; i < text.length; i += size) shown += filter.push(text.slice(i, i + size));
    assert.equal(shown + filter.flush(), expected, `pieces of ${size}`);
  }
  const holding = new MarkerFilter();
  assert.equal(holding.push("见 [E12"), "见 ", "only a possible marker is held back");
  assert.equal(holding.push("3 名员工"), "[E123 名员工");
});

test("a marker alone on its line exhibits the card; inside a sentence it cites it", () => {
  const brief = composeBrief(
    "人数为 6 人 [E1]，环比持平[E2]。\n\n[E1]\n\n后续关注编制。",
    known("E1", "E2"),
  );
  assert.equal(brief.content, "人数为 6 人，环比持平。\n\n后续关注编制。");
  assert.deepEqual(shownBlocks(brief), [
    {
      kind: "prose",
      markdown: "人数为 6 人，环比持平。",
      citations: [
        { evidence_id: "E1", offset: 7 },
        { evidence_id: "E2", offset: 12 },
      ],
      numbers: [],
    },
    { kind: "exhibit", evidence_id: "E1" },
    { kind: "prose", markdown: "后续关注编制。", citations: [], numbers: [] },
  ]);
  assert.equal(
    citedText(brief),
    "人数为 6 人[E1]，环比持平[E2]。\n\n[E1]\n\n后续关注编制。",
    "the model reads back what it cited",
  );
});

test("a brief exhibits every card placed on its own line, each once, and drops evidence it never had", () => {
  const ids = ["E1", "E2", "E3", "E4", "E5"];
  const brief = composeBrief(
    `结论。\n${ids.map((id) => `[${id}]`).join("\n")}\n[E1]\n[E9]`,
    known(...ids),
  );
  assert.deepEqual(outline(brief.blocks), [["E1"], ...ids]);
  assert.deepEqual(outline(composeBrief("[E1] [E2]\n正文", known("E1", "E2")).blocks), [
    "E1",
    "E2",
    [],
  ]);
  const unknown = composeBrief("结论[E9]。\n[E9]", known("E1"));
  assert.deepEqual([unknown.content, outline(unknown.blocks)], ["结论。", [[]]]);
});

test("text that cites nothing exhibits the fallback after it", () => {
  assert.deepEqual(outline(composeBrief("共 6 人。", known("E1", "E2"), "E2").blocks), [[], "E2"]);
  assert.deepEqual(outline(composeBrief("共 6 人[E1]。", known("E1", "E2"), "E2").blocks), [
    ["E1"],
  ]);
  assert.deepEqual(composeBrief("", known(), undefined), { content: "", blocks: [] });
});

// ---------------------------------------------------------------------------------------------
// Numbers stated in prose

const TABLE: EvidenceTable = {
  columns: [
    { key: "month", title: "月份", scalar: "string", role: "clock" },
    { key: "org", title: "组织", scalar: "string", role: "dimension" },
    { key: "rate", title: "离职率", scalar: "number", role: "measure", quantity: "rate" },
    { key: "headcount", title: "在职人数", scalar: "number", role: "measure", quantity: "stock" },
  ],
  rows: [
    { month: "2026-10", org: "甲", rate: 0.1254, headcount: 12345 },
    { month: "2026-10", org: "乙", rate: 0.031, headcount: 230000000 },
    { month: "2026-10", org: "丙", rate: "<suppressed>", headcount: 880 },
  ],
  overall_row: { rate: 0.0872, headcount: 230013225 },
  total_rows: 3,
  comparison: {
    deltas: [
      {
        key_values: { org: "甲" },
        clock_label: "2026-10",
        measure_key: "rate",
        reference_value: 0.1034,
        diff: 0.022,
        pct_change: 0.2128,
      },
      {
        key_values: { org: "乙" },
        clock_label: "2026-10",
        measure_key: "headcount",
        reference_value: 237600000,
        diff: -7600000,
        pct_change: -0.032,
      },
    ],
  },
};

const prose = (markdown: string, citations: [string, number][] = []): BriefBlock => ({
  kind: "prose",
  markdown,
  citations: citations.map(([evidence_id, offset]) => ({ evidence_id, offset })),
  numbers: [],
});
function numbersIn(
  block: BriefBlock,
  evidence: Record<string, EvidenceTable> = { E1: TABLE },
): VerifiedNumberSpan[] {
  const [checked] = verifyNumbers([block], new Map(Object.entries(evidence)));
  assert.ok(checked?.kind === "prose");
  return checked.numbers;
}
/** Each number the check reports, as written, with its outcome. */
const reported = (markdown: string, evidence?: Record<string, EvidenceTable>) =>
  numbersIn(prose(markdown, [["E1", markdown.length]]), evidence).map((n) => [
    markdown.slice(n.start, n.end),
    n.status,
  ]);

test("a stated number holds when the evidence rounds to it at its own precision", () => {
  const verified = (...written: string[]) =>
    written.forEach((text) => {
      assert.deepEqual(reported(`离职率为 ${text}。`), [[text, "verified"]], text);
    });
  verified("12.5%", "12.54%", "13%", "１２．５％", "125.4‰", "0.125", "12,345", "12345");
  verified("1.2万", "2.3亿", "2.3 亿", "8.7%", "-3.2%");
  for (const text of ["12%", "12.6%", "12.55%", "12,346", "1.3万", "2.6亿", "+3.2%"])
    assert.deepEqual(reported(`离职率为 ${text}。`), [[text, "unverified"]], text);
  assert.deepEqual(reported("较上月上升 2.2 个百分点，增幅 21.3%，乙下降 3.2%"), [
    ["2.2 个百分点", "verified"],
    ["21.3%", "verified"],
    ["3.2%", "verified"],
  ]);
  assert.deepEqual(
    reported("提高了 2.2%"),
    [["2.2%", "unverified"]],
    "a rate gap is not a percentage",
  );
  assert.deepEqual(reported("提高了 12.5pp"), [["12.5pp", "unverified"]]);
});

test("a hedge allows one unit of the last digit", () => {
  for (const hedge of ["约", "近", "大约 ", "超过", "不足"])
    assert.deepEqual(reported(`离职率${hedge}12%`), [["12%", "verified"]], hedge);
  assert.deepEqual(reported("离职率约 15%"), [["15%", "unverified"]]);
});

test("dates, spans, ranks, lists, code and identifiers state no figure", () => {
  for (const text of [
    "2026-10-31 与 2026年10月、10月31日、2026 年度、18:30",
    "近 6 个月、前 3 名、连续 4 个季度、过去 12 周、第 2 位",
    "1. 第一点\n2. 第二点",
    "`rate > 99.9%`、P5 职级、v3.14、https://example.test/2048",
    "分 2 步，共 3 类",
  ])
    assert.deepEqual(reported(text), [], text);
  assert.deepEqual(reported("共 7 人"), [], "a small count that matches nothing raises no doubt");
  assert.deepEqual(reported("另有 456 人"), [["456", "unverified"]]);
});

test("a number binds to one cell only when a single figure of the cited card states it", () => {
  const bound = (markdown: string, evidence?: Record<string, EvidenceTable>) =>
    numbersIn(prose(markdown, [["E1", markdown.length]]), evidence)[0];
  assert.deepEqual(bound("甲为 12.5%"), {
    start: 3,
    end: 8,
    status: "verified",
    evidence_id: "E1",
    cell: { row_index: 0, col_key: "rate" },
  });
  assert.deepEqual(bound("整体 8.7%"), {
    start: 3,
    end: 7,
    status: "verified",
    evidence_id: "E1",
    cell: { col_key: "rate" },
  });
  assert.deepEqual(bound("上升 2.2 个百分点"), {
    start: 3,
    end: 11,
    status: "verified",
    evidence_id: "E1",
    cell: { row_index: 0, col_key: "rate", comparison: "diff" },
  });
  const twice = { ...TABLE, rows: [...TABLE.rows, { ...TABLE.rows[0]!, org: "丁" }] };
  assert.deepEqual(bound("甲为 12.5%", { E1: twice }), {
    start: 3,
    end: 8,
    status: "verified",
    evidence_id: "E1",
  });
});

test("the nearest citation decides which of two matching cards a number belongs to", () => {
  const text = "上月 12.5%，本月 12.5%。";
  const both = { E1: TABLE, E2: TABLE };
  const ids = (block: BriefBlock) =>
    numbersIn(block, both).map((n) => n.status === "verified" && n.evidence_id);
  assert.deepEqual(
    ids(
      prose(text, [
        ["E1", 8],
        ["E2", 17],
      ]),
    ),
    ["E1", "E2"],
  );
  const beside = verifyNumbers(
    [prose("12.5%"), { kind: "exhibit", evidence_id: "E2" }],
    new Map(Object.entries(both)),
  );
  assert.ok(beside[0]?.kind === "prose");
  assert.deepEqual(
    beside[0].numbers.map((n) => n.status === "verified" && n.evidence_id),
    ["E2"],
    "without a citation the card shown next to the text counts",
  );
  const elsewhere = { E1: { ...TABLE, rows: [], comparison: undefined }, E2: TABLE };
  assert.deepEqual(
    numbersIn(prose("12.5%", [["E1", 5]]), elsewhere),
    [{ start: 0, end: 5, status: "unverified" }],
    "a card the text does not point to vouches for nothing",
  );
});

const explained = (
  key: string,
  title: string,
  signal: Extract<AttributionDimension, { status: "explained" }>["signal"],
): AttributionDimension => ({
  key,
  title,
  status: "explained",
  conservation: signal?.kind === "concentration" ? "additive" : "ratio_bennet",
  signal,
  slices: [],
  total_slices: 0,
  truncated: false,
});
const attribution = (dimensions: AttributionDimension[]): AttributionPayload => ({
  run_id: "attr_1",
  base_run_id: "run_1",
  mode: "structure",
  title: attributionTitle("离职率"),
  trust_badge: "certified",
  publication_version: "v1",
  measure: { key: "rate", title: "离职率", quantity: "rate" },
  measures: [{ key: "rate", title: "离职率" }],
  current_label: "2026-10",
  current_total: 0.5,
  dimensions,
  unexplored: [],
});

test("a divergence is stated in the unit of the measure, a concentration as a percentage", () => {
  const spread = attribution([
    explained("tenure", "司龄", { kind: "divergence", value: 0.0768 }),
    explained("org", "组织", null),
  ]);
  const text = "司龄的分异为 7.68 个百分点，而不是 7.68%";
  const [checked] = verifyNumbers([prose(text, [["E1", text.length]])], new Map([["E1", spread]]));
  assert.ok(checked?.kind === "prose");
  assert.deepEqual(
    checked.numbers.map((n) => [text.slice(n.start, n.end), n.status]),
    [
      ["7.68 个百分点", "verified"],
      ["7.68%", "unverified"],
    ],
  );
  const held = {
    ...attribution([explained("org", "组织", { kind: "concentration", value: 0.42 })]),
    measure: { key: "headcount", title: "在职人数", quantity: "stock" as const },
  };
  const [share] = verifyNumbers([prose("集中度 42%", [["E1", 7]])], new Map([["E1", held]]));
  assert.ok(share?.kind === "prose");
  assert.deepEqual(
    share.numbers.map((n) => n.status),
    ["verified"],
  );
});

// ---------------------------------------------------------------------------------------------
// Next steps

test("an attribution leads on to its card, split by the three dimensions that tell most", () => {
  const signal = { kind: "divergence" as const, value: 0.1 };
  const followups = attributionFollowups(
    attribution([
      ...["司龄", "职级", "部门", "组织"].map((title, i) => explained(`d${i}`, title, signal)),
      { key: "gender", title: "性别", status: "protected", reason: "受保护" },
    ]),
  );
  assert.deepEqual(followups[0], {
    kind: "group_by",
    run_id: "run_1",
    label: "按司龄拆分",
    prompt: "把「离职率」按司龄拆分查看",
    group_by: ["d0"],
  });
  assert.deepEqual(
    followups.map((f) => f.label),
    ["按司龄拆分", "按职级拆分", "按部门拆分"],
  );
  assert.deepEqual(
    attributionFollowups(
      attribution([{ key: "org", title: "组织", status: "skipped", reason: "取值过多" }]),
    ),
    [],
  );
});

test("next steps are read off the card: unused groupings and comparisons it does not show", () =>
  withKernel(async ({ service }) => {
    const { analystA } = PRINCIPALS;
    const sources = (await service.cards.agentContext(analystA)).sources();
    const metric = await service.metrics.defineMetric(analystA, {
      title: "在职人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "grouped",
          op: "aggregate",
          from: "base",
          by: ["param(group_by)"],
          measures: { headcount: { op: "count_distinct", column: "employee_id" } },
        },
      ],
    });
    assert.ok(metric.ok, JSON.stringify(metric));
    const next = async (
      input: object,
      metrics: unknown[] = [metric.metric_id],
      explained = false,
    ) => {
      const result = await service.queries.runAlgebraicQuery(analystA, {
        metrics,
        clock: "2026-10",
        ...input,
      });
      assert.ok(result.ok, JSON.stringify(result));
      const followups = legalFollowups(result.payload, sources, explained);
      assert.ok(followups.length <= 4);
      assert.ok(followups.every((f) => f.run_id === result.payload.run_id && f.prompt));
      return followups.map((f) =>
        f.kind === "group_by" ? f.group_by[0] : f.kind === "compare_to" ? f.compare_to : f.kind,
      );
    };
    assert.deepEqual(await next({}), ["department_id", "dept_path", "explain", "yoy"]);
    assert.deepEqual(
      await next({}, undefined, true),
      ["department_id", "dept_path", "yoy", "mom"],
      "an attribution the answer already gave is not offered again",
    );
    assert.deepEqual(await next({ group_by: ["department_id"] }), [
      "dept_path",
      "employee_type",
      "explain",
      "yoy",
    ]);
    assert.deepEqual(
      await next({ filters: [{ column: "department_id", value: "D10" }], compare_to: "mom" }),
      ["dept_path", "employee_type", "explain", "yoy"],
      "a column pinned to one value would show a single group",
    );
    assert.deepEqual(
      await next({}, ["headcount_by_org"]),
      ["yoy", "mom"],
      "a certified grouping is part of the metric",
    );
  }));
