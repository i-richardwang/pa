import assert from "node:assert/strict";
import { test } from "node:test";
import { cardGrouping, columnDefinition } from "@pa/kernel";
import type { KernelService } from "../src/kernel/service.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;
const clock = "2026-10";

function okCard(result: CardResult) {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}

const staffScan = { id: "raw", op: "scan", source: "staff", time: "at(clock)" };
const dimsParam = (fallback: string[]) => [
  { name: "dims", type: "dimensions", title: "分组", default: fallback },
];

async function groupingMetrics(service: KernelService) {
  const define = async (input: unknown) => {
    const res = await service.metrics.defineMetric(admin, input);
    assert.ok(res.ok, JSON.stringify(res));
    return res.metric_id;
  };
  const levelShare = await define({
    title: "职级人数占比",
    primary_measure: "level_share",
    params: dimsParam(["org_name"]),
    steps: [
      staffScan,
      {
        id: "num",
        op: "aggregate",
        from: "raw",
        by: ["param(dims)", "job_level"],
        measures: { members: { op: "count_distinct", column: "employee_id", title: "职级人数" } },
      },
      {
        id: "den",
        op: "aggregate",
        from: "raw",
        by: ["param(dims)"],
        measures: { total: { op: "count_distinct", column: "employee_id", title: "总人数" } },
      },
      { id: "joined", op: "left_join", left: "num", right: "den", on: ["param(dims)"] },
      {
        id: "calc",
        op: "derive",
        from: "joined",
        cols: {
          level_share: {
            expr: "safe_div(members, total)",
            title: "职级人数占比",
            value_unit: "percent",
          },
        },
      },
      { id: "out", op: "select", from: "calc", cols: ["param(dims)", "job_level", "level_share"] },
    ],
  });
  const count = (key: string, title: string, fixed?: string) =>
    define({
      title,
      params: dimsParam([fixed ? "org_name" : "department_id"]),
      steps: [
        staffScan,
        {
          id: "agg",
          op: "aggregate",
          from: "raw",
          by: fixed ? ["param(dims)", fixed] : ["param(dims)"],
          measures: { [key]: { op: "count_distinct", column: "employee_id", title } },
        },
      ],
    });
  const levelCount = await count("level_people", "各职级人数", "job_level");
  const deptFixed = await count("dept_people", "各部门人数", "department_id");
  const ordinaryCount = await count("people", "人数");
  const anotherCount = await count("others", "另一项人数");
  const planTotal = await define({
    title: "计划编制",
    primary_measure: "planned",
    params: dimsParam(["org_name"]),
    steps: [
      { id: "raw", op: "scan", source: "hc_plan", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "raw",
        by: ["param(dims)"],
        measures: { planned: { op: "sum", column: "planned_headcount", title: "计划编制" } },
      },
    ],
  });
  return { levelShare, levelCount, ordinaryCount, anotherCount, deptFixed, planTotal };
}

test("adding an ordinary metric inherits the table grain across Web and query edits without polluting share denominators", () =>
  withKernel(async ({ service }) => {
    const m = await groupingMetrics(service);
    const base = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [m.levelShare],
        group_by: ["org_name"],
        clock,
        sort: "-level_share",
        limit: 2,
      }),
    );
    assert.deepEqual(base.view_spec.group_by, ["org_name"]);
    assert.deepEqual(
      base.columns.filter((c) => c.role === "dimension").map((c) => c.key),
      ["org_name", "job_level"],
    );

    for (const metrics of [
      [m.levelShare, m.ordinaryCount],
      [m.ordinaryCount, m.levelShare],
    ]) {
      const runs = [
        await service.queries.rerunCard(admin, { run_id: base.run_id, metrics }),
        await service.queries.runAlgebraicQuery(admin, { from: base.run_id, metrics }),
      ];
      for (const card of runs.map(okCard)) {
        assert.deepEqual(card.view_spec.group_by, ["org_name", "job_level"]);
        assert.deepEqual(card.view_spec.sort, base.view_spec.sort);
        assert.equal(card.view_spec.limit, 2);
        assert.deepEqual(cardGrouping(card), {
          required: ["job_level"],
          fixed: ["job_level"],
          extra: ["org_name"],
          axes: ["job_level", "org_name"],
        });
        assert.deepEqual(columnDefinition(card, "level_share")?.bound_args.dims?.value, [
          "org_name",
        ]);
        assert.deepEqual(columnDefinition(card, "people")?.bound_args.dims?.value, [
          "org_name",
          "job_level",
        ]);
        const orgAP5 = card.rows.find(
          (r) => r.org_name?.value === "Org A" && r.job_level?.value === "P5",
        );
        const orgBP5 = card.rows.find(
          (r) => r.org_name?.value === "Org B" && r.job_level?.value === "P5",
        );
        assert.equal(orgAP5?.people?.value, 4);
        assert.equal(orgAP5?.level_share?.value, 4 / 6);
        assert.equal(orgBP5?.people?.value, 3);
        assert.equal(orgBP5?.level_share?.value, 3 / 4);
      }
    }
    const aliased = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        from: base.run_id,
        metrics: [
          { unit_id: m.levelShare, as: "s" },
          { unit_id: m.ordinaryCount, as: "n" },
        ],
        sort: "-s",
      }),
    );
    assert.deepEqual(aliased.view_spec.group_by, ["org_name", "job_level"]);
    assert.equal(
      aliased.rows.find((r) => r.org_name?.value === "Org A" && r.job_level?.value === "P5")?.s
        ?.value,
      4 / 6,
    );

    const flat = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [m.levelShare],
        group_by: [],
        clock,
      }),
    );
    assert.deepEqual(flat.view_spec.group_by, []);
    for (const metrics of [
      [m.levelShare, m.ordinaryCount],
      [m.ordinaryCount, m.levelShare],
    ]) {
      const aligned = okCard(
        await service.queries.rerunCard(admin, { run_id: flat.run_id, metrics }),
      );
      assert.deepEqual(aligned.view_spec.group_by, ["job_level"]);
      assert.deepEqual(columnDefinition(aligned, "level_share")?.bound_args.dims?.value, []);
      assert.deepEqual(columnDefinition(aligned, "people")?.bound_args.dims?.value, ["job_level"]);
      const p5 = aligned.rows.find((r) => r.job_level?.value === "P5");
      const p6 = aligned.rows.find((r) => r.job_level?.value === "P6");
      assert.deepEqual(
        [p5?.people?.value, p5?.level_share?.value, p6?.people?.value, p6?.level_share?.value],
        [7, 7 / 10, 3, 3 / 10],
      );
    }

    const pureFixed = okCard(
      await service.queries.runAlgebraicQuery(admin, { metrics: [HEADCOUNT_UNIT.id], clock }),
    );
    assert.equal(pureFixed.view_spec.group_by, undefined);
    for (const metrics of [
      [HEADCOUNT_UNIT.id, m.ordinaryCount],
      [m.ordinaryCount, HEADCOUNT_UNIT.id],
    ]) {
      const aligned = okCard(
        await service.queries.rerunCard(admin, { run_id: pureFixed.run_id, metrics }),
      );
      assert.deepEqual(aligned.view_spec.group_by, ["org_name"]);
      assert.equal(aligned.rows.find((r) => r.org_name?.value === "Org A")?.people?.value, 6);
    }
  }));

test("explicit group_by, fresh queries, and remove/replace/reorder/sort edits keep their original semantics", () =>
  withKernel(async ({ service }) => {
    const m = await groupingMetrics(service);
    const single = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [m.levelShare],
        group_by: ["org_name"],
        clock,
        sort: "+job_level",
        limit: 1,
      }),
    );

    for (const req of [
      { from: single.run_id, metrics: [m.levelShare, m.ordinaryCount], group_by: [] },
      { from: single.run_id, metrics: [m.levelShare, m.ordinaryCount], group_by: ["org_name"] },
      { metrics: [m.levelShare, m.ordinaryCount], group_by: [], clock },
      { metrics: [m.levelShare, m.ordinaryCount], group_by: ["org_name"], clock },
    ]) {
      const rejected = await service.queries.runAlgebraicQuery(admin, req);
      assert.ok(!rejected.ok && rejected.diagnostics[0]?.code === "PARAM_INVALID");
      assert.match(rejected.diagnostics[0].message, /输出分组与视图不一致/);
    }
    const cleared = okCard(
      await service.queries.rerunCard(admin, { run_id: single.run_id, group_by: [] }),
    );
    assert.deepEqual(cleared.view_spec.group_by, []);

    const rankConflict = await service.queries.rerunCard(admin, {
      run_id: single.run_id,
      metrics: [m.ordinaryCount],
    });
    assert.ok(!rankConflict.ok);
    assert.equal(rankConflict.diagnostics[0]?.disposition, "ask_user");
    assert.deepEqual(rankConflict.diagnostics[0]?.ranking?.removed, ["job_level"]);

    for (const metrics of [[m.ordinaryCount], [m.ordinaryCount, m.anotherCount], [m.planTotal]]) {
      const replaced = okCard(
        await service.queries.rerunCard(admin, {
          run_id: single.run_id,
          metrics,
          limit: null,
        }),
      );
      assert.deepEqual(replaced.view_spec.group_by, ["org_name"]);
      assert.equal(replaced.view_spec.sort, undefined);
    }

    const pureFixed = okCard(
      await service.queries.runAlgebraicQuery(admin, { metrics: [HEADCOUNT_UNIT.id], clock }),
    );
    const swapped = okCard(
      await service.queries.rerunCard(admin, {
        run_id: pureFixed.run_id,
        metrics: [m.ordinaryCount],
      }),
    );
    assert.deepEqual(swapped.view_spec.group_by, []);

    const pair = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [m.levelShare, m.levelCount],
        clock,
      }),
    );
    assert.deepEqual(pair.view_spec.group_by, []);
    for (const edit of [
      { metrics: [m.levelShare] },
      { metrics: [m.levelCount, m.levelShare] },
      { sort: "-level_people" },
      { clock: "2026-11" },
    ]) {
      const edited = okCard(
        await service.queries.rerunCard(admin, { run_id: pair.run_id, ...edit }),
      );
      assert.deepEqual(edited.view_spec.group_by, []);
    }

    const combined = okCard(
      await service.queries.rerunCard(admin, {
        run_id: single.run_id,
        metrics: [m.levelShare, m.ordinaryCount],
      }),
    );
    const back = okCard(
      await service.queries.rerunCard(admin, {
        run_id: combined.run_id,
        metrics: [m.levelShare],
      }),
    );
    assert.deepEqual(back.view_spec.group_by, ["org_name"]);
    assert.equal(back.run_id, single.run_id);
  }));

test("genuinely incompatible metric additions are still rejected in either order", () =>
  withKernel(async ({ service }) => {
    const m = await groupingMetrics(service);
    const fixedCard = okCard(
      await service.queries.runAlgebraicQuery(admin, { metrics: [m.levelShare], clock }),
    );
    for (const incompatible of [m.planTotal, m.deptFixed, HEADCOUNT_UNIT.id]) {
      for (const metrics of [
        [m.levelShare, incompatible],
        [incompatible, m.levelShare],
      ]) {
        const res = await service.queries.rerunCard(admin, { run_id: fixedCard.run_id, metrics });
        assert.ok(!res.ok, `expected rejection for ${JSON.stringify(metrics)}`);
      }
    }

    const ordinaryCard = okCard(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [m.ordinaryCount],
        group_by: ["org_name"],
        clock,
      }),
    );
    for (const metrics of [
      [m.ordinaryCount, m.levelShare],
      [m.levelShare, m.ordinaryCount],
    ]) {
      const res = await service.queries.rerunCard(admin, { run_id: ordinaryCard.run_id, metrics });
      assert.ok(!res.ok && res.diagnostics[0]?.code === "PARAM_INVALID");
      assert.match(res.diagnostics[0].message, /输出分组与视图不一致/);
    }
  }));
