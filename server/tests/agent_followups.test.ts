import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AttributionDimension, AttributionPayload } from "@pa/kernel/protocol";
import { agentScope, attributionTitle, cardGrouping } from "@pa/kernel/protocol";
import { attributionFollowups, legalFollowups } from "../src/agent/followups.ts";
import { MONTHLY_PLAN, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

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
      const followups = legalFollowups(result.payload, explained);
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

test("inspection, live and reopened cards only offer operations that reach the population", () =>
  withKernel(async ({ service, db }) => {
    const { analystA } = PRINCIPALS;
    for (const deduplicate of [false, true]) {
      const metric = await service.metrics.defineMetric(analystA, {
        title: deduplicate ? "取每人最新一条" : "按人员统计",
        params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
        steps: [
          { id: "base", op: "scan", source: "staff", time: "at(clock)" },
          {
            id: "kept",
            op: "select",
            from: "base",
            cols: ["employee_id", "org_name", "snapshot_month"],
          },
          ...(deduplicate
            ? [
                {
                  id: "latest",
                  op: "dedupe",
                  from: "kept",
                  by: ["employee_id"],
                  order: ["snapshot_month desc"],
                  keep: "first",
                },
              ]
            : []),
          {
            id: "counts",
            op: "aggregate",
            from: deduplicate ? "latest" : "kept",
            by: ["param(group_by)"],
            measures: { people: { op: "count_distinct", column: "employee_id" } },
          },
        ],
      });
      assert.ok(metric.ok, JSON.stringify(metric));
      const query = (options = {}) =>
        service.queries.runAlgebraicQuery(analystA, {
          metrics: [metric.metric_id],
          clock: "2026-10",
          ...options,
        });
      const result = await query();
      assert.ok(result.ok, JSON.stringify(result));
      const { payload } = result;
      const dimensions = payload.controls!.dimensions;
      assert.deepEqual(
        dimensions.filter((d) => d.groupable).map((d) => d.key),
        ["org_name"],
      );
      assert.equal(
        dimensions.some((d) => d.key === "job_level"),
        !deduplicate,
      );
      assert.ok(!dimensions.some((d) => d.key === "employee_id" || d.key === "perf_rating"));
      assert.ok(!legalFollowups(payload).some((f) => f.kind === "group_by"));
      assert.deepEqual(
        (await service.metrics.inspectMetric(analystA, metric.metric_id)).dimensions,
        dimensions,
      );
      const catalog = await service.catalog.inspectCatalog(analystA, {
        inspect: { metrics: [metric.metric_id], run_id: payload.run_id },
      });
      assert.deepEqual((catalog.run as { controls: unknown }).controls, payload.controls);
      assert.deepEqual((catalog.metrics as { controls: unknown }[])[0]!.controls, payload.controls);
      const reopened = await service.cards.getCrystalPayload(analystA, payload.run_id);
      assert.deepEqual(reopened.controls, payload.controls);
      assert.deepEqual(reopened.rows, payload.rows);
      assert.ok(
        db
          .prepare(
            "SELECT id FROM kernel_run WHERE id=? AND json_type(values_json, '$.controls') IS NULL",
          )
          .get(payload.run_id),
      );
      assert.equal(
        (await query({ filters: [{ column: "job_level", value: "P5" }] })).ok,
        !deduplicate,
      );
      assert.equal((await query({ group_by: ["job_level"] })).ok, false);
    }
  }));

test("a monthly stock retains its period through suggestions, reruns and reopening", () =>
  withKernel(async ({ service }) => {
    const { analystA } = PRINCIPALS;
    const metric = await service.metrics.defineMetric(analystA, MONTHLY_PLAN);
    assert.ok(metric.ok, JSON.stringify(metric));
    const result = await service.queries.runAlgebraicQuery(analystA, {
      metrics: [metric.metric_id],
      clock: "2026-12",
      group_by: ["plan_month"],
    });
    assert.ok(result.ok, JSON.stringify(result));
    const { payload } = result;
    const saved = await service.cards.getCrystalPayload(analystA, payload.run_id);
    for (const card of [payload, saved]) {
      assert.deepEqual(cardGrouping(card).required, ["plan_month"]);
      assert.deepEqual(agentScope(card).required_group_by, ["plan_month"]);
      assert.ok(!legalFollowups(card).some((f) => f.kind === "explain"));
    }
    const splits = legalFollowups(saved).filter((f) => f.kind === "group_by");
    assert.ok(splits.some((f) => f.group_by.includes("org_name")));
    for (const split of splits) assert.equal(split.group_by[0], "plan_month");
    const grouped = await service.queries.rerunCard(analystA, {
      run_id: saved.run_id,
      group_by: ["plan_month", "org_name"],
    });
    assert.ok(grouped.ok, JSON.stringify(grouped));
    assert.deepEqual(cardGrouping(grouped.payload).extra, ["org_name"]);
    assert.equal(grouped.payload.overall_row, undefined);
    const cleared = await service.queries.rerunCard(analystA, {
      run_id: grouped.payload.run_id,
      group_by: cardGrouping(grouped.payload).required,
    });
    assert.ok(cleared.ok, JSON.stringify(cleared));
    assert.deepEqual(cleared.payload.rows, payload.rows);
  }));

test("attribution followups preserve required alignment keys and respect base card controls", () =>
  withKernel(async ({ service }) => {
    const { analystA } = PRINCIPALS;
    const intrinsic = await service.metrics.defineMetric(analystA, {
      title: "按组织人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "grouped",
          op: "aggregate",
          from: "base",
          by: ["param(group_by)", "org_name"],
          measures: { org_hc: { op: "count_distinct", column: "employee_id" } },
        },
      ],
    });
    const plain = await service.metrics.defineMetric(analystA, {
      title: "总人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "grouped",
          op: "aggregate",
          from: "base",
          by: ["param(group_by)"],
          measures: { total_hc: { op: "count_distinct", column: "employee_id" } },
        },
      ],
    });
    assert.ok(intrinsic.ok && plain.ok);

    // Single metric with unpinned intrinsic axis hides `explain`; pinning unlocks it.
    const unpinned = await service.queries.runAlgebraicQuery(analystA, {
      metrics: [intrinsic.metric_id],
      clock: "2026-10",
    });
    assert.ok(unpinned.ok);
    assert.ok(!legalFollowups(unpinned.payload).some((f) => f.kind === "explain"));

    const pinned = await service.queries.runAlgebraicQuery(analystA, {
      metrics: [intrinsic.metric_id],
      clock: "2026-10",
      filters: [{ column: "org_name", op: "in", values: ["Org A"] }],
    });
    assert.ok(pinned.ok);
    assert.ok(legalFollowups(pinned.payload).some((f) => f.kind === "explain"));

    // Mixed view: attributionFollowups keeps required alignment key `org_name` and drops non-groupable dims.
    const mixed = await service.queries.runAlgebraicQuery(analystA, {
      metrics: [intrinsic.metric_id, plain.metric_id],
      group_by: ["org_name"],
      clock: "2026-10",
    });
    assert.ok(mixed.ok);
    const signal = { kind: "divergence" as const, value: 0.2 };
    const next = attributionFollowups(
      attribution([
        explained("department_id", "部门", signal),
        explained("not_in_base", "不存在维度", signal),
      ]),
      mixed.payload,
    );
    assert.deepEqual(
      next.map((f) => (f.kind === "group_by" ? f.group_by : [])),
      [["org_name", "department_id"]],
    );

    // Non-regroupable base card yields no group_by followups.
    const fixed = await service.queries.runAlgebraicQuery(analystA, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(fixed.ok);
    assert.deepEqual(
      attributionFollowups(
        attribution([explained("department_id", "部门", signal)]),
        fixed.payload,
      ),
      [],
    );
  }));
