import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AttributionDimension, AttributionPayload } from "@pa/kernel/protocol";
import { attributionTitle } from "@pa/kernel/protocol";
import { attributionFollowups, legalFollowups } from "../src/agent/followups.ts";
import { PRINCIPALS, withKernel } from "./kernel_fixture.ts";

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
