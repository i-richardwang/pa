import assert from "node:assert/strict";
import { test } from "node:test";
import type { QuantityKind } from "@pa/kernel/protocol";
import {
  assignAxes,
  categoricalForm,
  decideStage,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_MULTI_MEASURES,
  opensDrawn,
  plotsTogether,
  type ResultShape,
  type Stage,
  STAGE_RULES,
  seriesMark,
  stageModes,
  unitCount,
} from "../src/compiler/chart_decision.ts";

const shape = (over: Partial<ResultShape> = {}): ResultShape => ({
  rows: 6,
  clocks: 1,
  dimensions: 1,
  measures: 1,
  numericMeasures: 1,
  limited: false,
  ...over,
});

/** The stage of every shape, written out independently of the rule table it checks. */
function expectedStage(s: ResultShape): Stage {
  if (s.rows === 0) return "empty";
  if (s.measures === 0) return "table";
  if (s.rows === 1) {
    if (s.dimensions === 0) return "kpi";
    if (s.dimensions === 1 && s.measures === 1 && !s.limited) return "kpi";
    return "table";
  }
  if (s.numericMeasures === 0) return "table";
  if (s.clocks > 1) {
    if (s.dimensions === 0) return "trend";
    if (s.dimensions === 1) return "grouped_trend";
    return "table";
  }
  if (s.dimensions === 1) return "categorical";
  if (s.dimensions === 2) return "matrix";
  return "table";
}

test("舞台决策表穷举：行数、时点数、维度数、度量数与截断的每种组合都只落在一个舞台", () => {
  const seen = new Set<Stage>();
  let count = 0;
  for (const rows of [0, 1, 2, 30])
    for (const clocks of [1, 2, 12])
      for (const dimensions of [0, 1, 2, 3])
        for (const measures of [0, 1, 3])
          for (const numericMeasures of [0, 1, 3])
            for (const limited of [false, true]) {
              if (numericMeasures > measures || clocks > Math.max(rows, 1)) continue;
              const s = { rows, clocks, dimensions, measures, numericMeasures, limited };
              assert.equal(decideStage(s), expectedStage(s), JSON.stringify(s));
              seen.add(decideStage(s));
              count += 1;
            }
  assert.ok(count > 200);
  assert.deepEqual([...seen].toSorted(), [
    "categorical",
    "empty",
    "grouped_trend",
    "kpi",
    "matrix",
    "table",
    "trend",
  ]);
  assert.equal(STAGE_RULES.at(-1)?.when(shape({ dimensions: 9 })), true);
});

test("舞台决策表的关键行：单值进指标卡，时间序列进趋势，单维进排行，二维进透视", () => {
  assert.equal(decideStage(shape({ rows: 1, dimensions: 0 })), "kpi");
  assert.equal(decideStage(shape({ rows: 1, dimensions: 1 })), "kpi");
  assert.equal(decideStage(shape({ rows: 1, dimensions: 1, measures: 2 })), "table");
  assert.equal(decideStage(shape({ rows: 1, dimensions: 1, limited: true })), "table");
  assert.equal(decideStage(shape({ rows: 12, clocks: 12, dimensions: 0 })), "trend");
  assert.equal(decideStage(shape({ rows: 24, clocks: 12, dimensions: 1 })), "grouped_trend");
  assert.equal(decideStage(shape({ rows: 48, clocks: 12, dimensions: 2 })), "table");
  assert.equal(decideStage(shape({ dimensions: 1 })), "categorical");
  assert.equal(decideStage(shape({ dimensions: 2 })), "matrix");
  assert.equal(decideStage(shape({ dimensions: 3 })), "table");
  assert.equal(decideStage(shape({ numericMeasures: 0 })), "table");
});

test("多行结果始终保留视图切换：指标卡只给短结果，视图要求时再长也给", () => {
  const trend = shape({ rows: 12, clocks: 12, dimensions: 0 });
  assert.deepEqual(stageModes(trend, false), ["kpi", "chart", "table"]);
  const wide = shape({ rows: 40 });
  assert.deepEqual(stageModes(wide, false), ["chart", "table"]);
  assert.deepEqual(stageModes(wide, true), ["kpi", "chart", "table"]);
  assert.deepEqual(stageModes(shape({ dimensions: 3 }), false), ["kpi", "table"]);
  assert.deepEqual(stageModes(shape({ rows: 1, dimensions: 0 }), false), ["kpi"]);
  assert.deepEqual(stageModes(shape({ rows: 0 }), false), ["kpi"]);
});

const measures = (...kinds: (QuantityKind | undefined)[]) =>
  kinds.map((quantity) => ({ quantity }));

test("自动画图只给单个指标，或不分组、同一量纲的趋势；其余多指标先给表格", () => {
  const stages = ["trend", "grouped_trend", "categorical", "matrix"] as const;
  for (const stage of stages) {
    assert.equal(opensDrawn(stage, measures("rate")), true, stage);
    assert.equal(opensDrawn(stage, measures("flow", "flow")), stage === "trend", stage);
    assert.equal(opensDrawn(stage, measures("stock", "rate")), false, stage);
  }
});

test("分轴复用内核的量纲兼容律：同量纲共轴，未标注只与可加量共轴", () => {
  assert.deepEqual(assignAxes(measures("stock", "stock", "rate")), [0, 0, 1]);
  assert.deepEqual(assignAxes(measures("rate", "rate")), [0, 0]);
  assert.deepEqual(assignAxes(measures("stock", "flow")), [0, 1]);
  assert.deepEqual(assignAxes(measures(undefined, "stock", "rate")), [0, 0, 1]);
  assert.deepEqual(assignAxes(measures("rate", undefined)), [0, 1]);
  assert.deepEqual(assignAxes(measures("duration", "ordinal")), [0, 1]);
  assert.deepEqual(assignAxes([]), []);

  assert.equal(unitCount(measures("stock", "stock")), 1);
  assert.equal(unitCount(measures("stock", "rate", "rate")), 2);
  assert.equal(unitCount(measures("stock", "rate", "duration")), 3);
});

test("共轴要求基本单位与显示尺度均相同，缺失的量纲只能借用同一单位的量纲", () => {
  const stock = { quantity: "stock" } as const;
  const books = { ...stock, value_unit: { symbol: "册" } };
  const copies = { ...stock, value_unit: { scale: "万", symbol: "册" } } as const;
  const shared = { value_unit: { symbol: "册", scale: "万" } } as const;
  const people = { ...stock, value_unit: { symbol: "人" } };
  assert.deepEqual(assignAxes([people, shared, copies]), [0, 1, 1]);
  assert.deepEqual(assignAxes([books, copies]), [0, 1]);
  assert.deepEqual(assignAxes([books, stock]), [0, 1]);
  assert.equal(unitCount([people, books, copies]), 3);
  assert.equal(plotsTogether([people, books, copies], false), false);
  assert.equal(opensDrawn("trend", [people, books]), false);
  const perReader = { quantity: "rate", value_unit: { symbol: "册/人" } } as const;
  assert.deepEqual(assignAxes([perReader, { quantity: "rate", value_unit: "percent" }]), [0, 1]);
});

test("分轴与量纲计数不随度量的先后而变：互不兼容的已标注量纲从不共轴", () => {
  const orders = <T>(items: T[]): T[][] =>
    items.length < 2
      ? [items]
      : items.flatMap((item, i) =>
          orders(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]),
        );
  for (const kinds of [
    [undefined, "stock", "flow"],
    [undefined, undefined, "stock", "rate"],
    [undefined, "rate", "duration"],
    [undefined, "stock", "flow", "rate"],
  ] as (QuantityKind | undefined)[][]) {
    const counts = new Set(orders(kinds).map((order) => unitCount(measures(...order))));
    assert.equal(counts.size, 1, `${kinds}`);
    for (const order of orders(kinds)) {
      if (unitCount(measures(...order)) > 2) continue;
      const axes = assignAxes(measures(...order));
      for (const axis of [0, 1]) {
        const concrete = order.filter((kind, i) => kind !== undefined && axes[i] === axis);
        assert.ok(new Set(concrete).size <= 1, `${order} → ${axes}`);
      }
    }
  }
  assert.deepEqual(assignAxes(measures(undefined, "stock", "flow")), [0, 0, 1]);
  assert.deepEqual(assignAxes(measures("flow", undefined, "stock")), [0, 0, 1]);
  assert.equal(unitCount(measures(undefined, "stock", "flow")), 2);
  assert.equal(unitCount(measures(undefined, undefined)), 1);
  assert.equal(unitCount([]), 0);
});

test("同图条件：至多四个度量、至多两种量纲，且没有对比", () => {
  assert.equal(plotsTogether(measures("stock"), false), false);
  assert.equal(plotsTogether(measures("stock", "rate"), false), true);
  assert.equal(plotsTogether(measures("stock", "rate"), true), false);
  assert.equal(plotsTogether(measures("stock", "rate", "duration"), false), false);
  assert.equal(
    plotsTogether(measures(...Array<QuantityKind>(MAX_MULTI_MEASURES).fill("stock")), false),
    true,
  );
  assert.equal(
    plotsTogether(measures(...Array<QuantityKind>(MAX_MULTI_MEASURES + 1).fill("stock")), false),
    false,
  );
});

test("图元决策表穷举：流量随时间成柱，其余随时间成线；分类主轴成柱，次轴成点", () => {
  const kinds = ["stock", "flow", "rate", "duration", "ordinal", "attribute", undefined] as const;
  for (const quantity of kinds)
    for (const axis of [0, 1] as const) {
      assert.equal(
        seriesMark("trend", quantity, axis),
        quantity === "flow" ? "bar" : "line",
        `trend ${quantity} ${axis}`,
      );
      assert.equal(
        seriesMark("categorical", quantity, axis),
        axis === 0 ? "bar" : "point",
        `categorical ${quantity} ${axis}`,
      );
    }
});

test("分类形态决策表：对比成对柱，超过上限或读者要求时改为差值排行；多度量成组柱，否则排行", () => {
  const one = measures("stock");
  const two = measures("stock", "rate");
  const many = MAX_GROUPED_BAR_CATEGORIES + 1;
  assert.equal(categoricalForm({ categories: 6, measures: one, compared: false }), "rank");
  assert.equal(categoricalForm({ categories: 6, measures: two, compared: false }), "grouped_bars");
  assert.equal(categoricalForm({ categories: many, measures: two, compared: false }), "rank");
  assert.equal(
    categoricalForm({
      categories: 6,
      measures: measures("stock", "rate", "duration"),
      compared: false,
    }),
    "rank",
  );
  assert.equal(
    categoricalForm({ categories: 6, measures: one, compared: true }),
    "comparison_bars",
  );
  assert.equal(
    categoricalForm({ categories: MAX_GROUPED_BAR_CATEGORIES, measures: two, compared: true }),
    "comparison_bars",
  );
  assert.equal(categoricalForm({ categories: many, measures: one, compared: true }), "delta_rank");
  assert.equal(
    categoricalForm({ categories: many, measures: one, compared: true, deltaOnly: false }),
    "comparison_bars",
  );
  assert.equal(
    categoricalForm({ categories: 3, measures: one, compared: true, deltaOnly: true }),
    "delta_rank",
  );
});
