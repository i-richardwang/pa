import assert from "node:assert/strict";
import { test } from "node:test";
import { type CrystalBoxPayload, QueryComparisonSchema } from "../src/protocol/card.ts";
import { alignComparison, comparisonGaps } from "../src/protocol/comparison.ts";
import type { KernelCell, KernelRow, OutputColumn } from "../src/protocol/types.ts";

const column = (key: string, role: OutputColumn["role"]): OutputColumn => ({
  key,
  title: key,
  scalar: role === "measure" ? "number" : "string",
  role,
  suppressible: role === "measure",
});
const HIDDEN: KernelCell = { value: null, suppressed: true };
type Figure = number | null | KernelCell;
const cell = (value: Figure): KernelCell =>
  typeof value === "object" && value !== null ? value : { value };

/** A card grouped by `org`, over the parts of a payload an alignment reads. */
function card(
  groups: [org: string | KernelCell, n: Figure][],
  { limit, clocks = ["2026-11"] }: { limit?: number; clocks?: string[] } = {},
) {
  const rows = groups.map(
    ([org, n]): KernelRow => ({ org: typeof org === "string" ? { value: org } : org, n: cell(n) }),
  );
  return {
    run_id: "run",
    publication_version: "v1",
    clock: { kind: "point", at: "2026-11" },
    view_spec: { limit },
    meta: { clock_points: clocks },
    columns: [
      column("org", "dimension"),
      column("n", "measure"),
      ...(clocks.length > 1 ? [column("__clock_label", "clock")] : []),
    ],
    rows:
      clocks.length > 1
        ? clocks.flatMap((value) => rows.map((row) => ({ ...row, __clock_label: { value } })))
        : rows,
  } as unknown as CrystalBoxPayload;
}
const align = (current: CrystalBoxPayload, reference: CrystalBoxPayload) =>
  alignComparison(current, reference, {
    kind: "peer",
    current_label: "本期",
    reference_label: "上期",
  });
const COUNTS = [
  "unmatched_current_count",
  "unmatched_reference_count",
  "ambiguous_key_count",
  "unpaired_value_count",
] as const;
const counts = (result: ReturnType<typeof align>) => COUNTS.map((key) => result[key]);

test("新增、消失与一侧为空的行逐项计数，配上对的照常给出差值", () => {
  const result = align(
    card([
      ["A", 5],
      ["B", 7],
      ["新增一", 1],
      ["新增二", 2],
      ["一侧为空", 3],
    ]),
    card([
      ["A", 4],
      ["B", 9],
      ["消失", 6],
      ["一侧为空", null],
    ]),
  );
  assert.equal(result.comparable, true);
  assert.deepEqual(
    result.deltas.map((d) => [d.key_values.org, d.diff]),
    [
      ["A", 1],
      ["B", -2],
    ],
  );
  assert.deepEqual(counts(result), [2, 1, undefined, 1]);
  assert.equal(
    comparisonGaps(result),
    "另有 2 项仅当前有、1 项仅对照有、1 个数值有一侧为空，未计算差值。",
  );
  assert.deepEqual(QueryComparisonSchema.parse(result), result);
});

test("全部对齐时不带任何计数字段，旧记录仍通过合同", () => {
  const result = align(card([["A", 5]]), card([["A", 4]]));
  for (const key of COUNTS) assert.equal(Object.hasOwn(result, key), false, key);
  assert.equal(comparisonGaps(result), undefined);
  assert.deepEqual(QueryComparisonSchema.parse(result), result);
});

test("分组键在任一侧重复时，两侧相关的行都计入重复而不取其一", () => {
  const result = align(
    card([
      ["A", 5],
      ["A", 6],
      ["B", 7],
      ["C", 1],
    ]),
    card([
      ["A", 4],
      ["B", 9],
      ["C", 1],
      ["C", 2],
    ]),
  );
  assert.deepEqual(
    result.deltas.map((d) => d.key_values.org),
    ["B"],
  );
  assert.deepEqual(counts(result), [undefined, undefined, 6, undefined]);
});

test("对上了分组却没有一对可相减的数值时不可比，并写明原因", () => {
  for (const [current, reference, note, suppressed] of [
    [HIDDEN, 4, /都受最小样本量保护/, 2],
    [null, 4, /至少有一侧为空/, 0],
    [null, null, /至少有一侧为空/, 0],
  ] as const) {
    const result = align(
      card([
        ["A", current],
        ["B", current],
      ]),
      card([
        ["A", reference],
        ["B", reference],
      ]),
    );
    assert.equal(result.comparable, false);
    assert.deepEqual(result.deltas, []);
    assert.match(result.note!, note);
    assert.equal(result.suppressed_delta_count, suppressed);
  }
  const mixed = align(
    card([
      ["A", HIDDEN],
      ["B", null],
    ]),
    card([
      ["A", 1],
      ["B", 2],
    ]),
  );
  assert.equal(mixed.comparable, false);
  assert.match(mixed.note!, /保护或有一侧为空/);
});

test("前 N 项截断的一侧缺少某个分组，不算该分组消失", () => {
  const full = card([
    ["A", 4],
    ["B", 3],
    ["C", 2],
  ]);
  const top = card([["A", 5]], { limit: 1 });
  assert.deepEqual(counts(align(top, full)), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(counts(align(full, top)), [undefined, undefined, undefined, undefined]);
  // A limit that cut nothing still leaves the absence as evidence, at every clock point.
  const clocks = ["2026-10", "2026-11"];
  const roomy = card(
    [
      ["A", 5],
      ["B", 5],
    ],
    { limit: 3, clocks },
  );
  assert.deepEqual(counts(align(roomy, card([["A", 4]], { clocks }))), [
    2,
    undefined,
    undefined,
    undefined,
  ]);
});

test("分组名受保护的行计入受保护的数值，不当作新增或消失", () => {
  const result = align(
    card([
      ["A", 5],
      [HIDDEN, 2],
    ]),
    card([
      ["A", 4],
      [HIDDEN, 3],
    ]),
  );
  assert.equal(result.deltas.length, 1);
  assert.equal(result.suppressed_delta_count, 1);
  assert.deepEqual(counts(result), [undefined, undefined, undefined, undefined]);
});
