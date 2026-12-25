import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decideStage,
  type ResultShape,
  type Stage,
  STAGE_RULES,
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
