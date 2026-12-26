import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisControls } from "../src/engine/controls.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { composeView } from "../src/engine/view.ts";
import { activeGroupBy, cardGrouping, regroupable, requiredGroupBy } from "../src/protocol/card.ts";
import { demo, demoSources } from "./demo.ts";

const org = "organization_name";
const dept = "department_name";
const level = "job_level_band";

test("不同指标各自保留固有维度，交叉分析中只有共同追加的维度可以移除", () => {
  const registry = demo.registry.clone();
  const metrics = [org, dept].map((key) => {
    const id = `by_${key}`;
    registry.register(
      compileHybridUnit({
        id,
        title: id,
        params: [{ name: "dims", title: "分组", type: "dimensions", default: [] }],
        steps: [
          { id: "raw", op: "scan", source: "employee_snapshot", time: "at(clock)" },
          {
            id: "total",
            op: "aggregate",
            from: "raw",
            by: ["param(dims)", key],
            measures: { [id]: { op: "count_distinct", column: "employee_id", title: "人数" } },
          },
        ],
      }),
    );
    return { unit_id: id };
  });
  const card = composeView({
    ...demo,
    registry,
    view: {
      id: "mixed",
      title: "对齐分组",
      space: "personal",
      metrics,
      group_by: [org, dept, level],
    },
  });
  assert.equal(regroupable(card), true);
  assert.deepEqual(activeGroupBy(card), [org, dept, level]);
  assert.deepEqual(cardGrouping(card), {
    required: [org, dept],
    fixed: [org, dept],
    extra: [level],
    axes: [org, dept, level],
  });
  const { dimensions } = analysisControls(
    card.parts.map((p) => p.checked),
    demoSources,
    card.columns,
  );
  assert.deepEqual(
    [org, dept, level].map((key) => dimensions.find((d) => d.key === key)?.groupable),
    [false, false, true],
  );
  const reset = composeView({
    ...demo,
    registry,
    view: { ...card.view_spec, group_by: requiredGroupBy(card) },
  });
  assert.deepEqual(cardGrouping(reset).extra, []);
  assert.deepEqual(cardGrouping(reset).fixed, [org, dept]);
});

test("普通指标的追加分组可以移除，旧卡片缺少分组时仍可读取输出维度", () => {
  const card = composeView({
    ...demo,
    view: {
      id: "people",
      title: "人数",
      space: "personal",
      metrics: [{ unit_id: "active_headcount" }],
      group_by: [org],
    },
  });
  assert.deepEqual(cardGrouping(card), { required: [], fixed: [], extra: [org], axes: [org] });
  const saved = { ...card, view_spec: { ...card.view_spec, group_by: undefined } };
  assert.deepEqual(activeGroupBy(saved), [org]);
  assert.deepEqual(cardGrouping(saved).fixed, [org]);
  const empty = { ...card, reading: { ...card.reading, uses: {} } };
  assert.equal(regroupable(empty), false);
  assert.deepEqual(requiredGroupBy(empty), []);
});
