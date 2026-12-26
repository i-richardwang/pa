import { strict as assert } from "node:assert";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import {
  certifyDefinition,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  heldTo,
  PACK_IDS,
  PRINCIPALS,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const P5 = filteredHeadcount("p5", "job_level = 'P5'", "P5 在职人数");
const P6 = filteredHeadcount("p6", "job_level = 'P6'", "P6 在职人数");

async function defined(service: KernelService, principal: Principal, definition: unknown) {
  const metric = await service.metrics.defineMetric(principal, definition);
  assert.ok(metric.ok, JSON.stringify(metric));
  return metric.metric_id;
}

test("what a metric's tests hold never decides who finds it or what they read about it", async () => {
  // Neither parameter has a default, so only its type says what a reading may put there.
  const unit = {
    ...HEADCOUNT_UNIT,
    id: "headcount_by_level",
    title: "指定职级在职人数",
    params: [
      { name: "level", type: "string", title: "职级" },
      { name: "group_by", type: "dimensions", title: "分组" },
    ],
    steps: [
      HEADCOUNT_UNIT.steps[0],
      { id: "level", op: "filter", from: "base", where: "job_level = param(level)" },
      { ...HEADCOUNT_UNIT.steps[1], from: "level", by: ["param(group_by)"] },
    ],
  };
  const check = (id: string, params: object, more: object) => ({
    id,
    description: `内部核对 ${id}`,
    clock: { kind: "point", at: "2026-10" },
    column: "headcount",
    params,
    ...more,
  });
  const p5 = check(
    "p5",
    { level: "P5", group_by: ["org_name"] },
    {
      row_where: { org_name: "Org A" },
      expect: 4,
    },
  );
  const p6 = check("p6", { level: "P6", group_by: [] }, { expect: 2 });
  const seen = async (assertions: object[]) => {
    let read: unknown;
    await withKernel(async ({ service, dir }) => {
      await writeFile(
        join(dir, "package", "units", `${unit.id}.json`),
        JSON.stringify({ ...unit, assertions }),
      );
      const catalog = createKernelToolSurface({ kernel: service })
        .modelToolsFor(analystA)
        .find((t) => t.name === "catalog")!;
      const told = await catalog.execute(analystA, { inspect: { metrics: [unit.id] } });
      const { certified_units } = await service.catalog.discoverWorkspace(analystA, {});
      assert.ok(certified_units.some((u) => u.id === unit.id));
      read = {
        certified_units,
        listed: await service.metrics.listCertifiedUnits(analystA),
        inspected: await service.metrics.inspectMetric(analystA, unit.id),
        browsed: await service.catalog.browseCatalog(analystA),
        told: told.ok && told.structured,
      };
    });
    return read;
  };
  const [first, reversed, wrong, none] = await Promise.all([
    seen([p5, p6]),
    seen([p6, p5]),
    seen([{ ...p5, params: { level: "P99", group_by: ["job_level"] }, expect: 999 }, p6]),
    seen([]),
  ]);
  assert.deepEqual(reversed, first);
  assert.deepEqual(wrong, first);
  assert.deepEqual(none, first);
  assert.doesNotMatch(
    JSON.stringify(first),
    /内部核对|"(assertions?|invariants|expect|assertion_count)"/,
  );
});

test("where a metric came from and what it calls are two things", () =>
  withKernel(async ({ service }) => {
    const derived = await defined(service, admin, P5);
    const caller = await defined(service, admin, {
      title: "引用在职人数",
      steps: [{ id: "ref", op: "call", unit_id: HEADCOUNT_UNIT.id }],
    });
    const inspect = (id: string) => service.metrics.inspectMetric(admin, id);

    const fromParent = await inspect(derived);
    assert.deepEqual(fromParent.derived_from, {
      id: HEADCOUNT_UNIT.id,
      version: "1",
      title: HEADCOUNT_UNIT.title,
      status: "certified",
    });
    assert.deepEqual(fromParent.calls, []);
    assert.equal(fromParent.diff?.base.id, HEADCOUNT_UNIT.id);
    assert.deepEqual(
      [fromParent.diff.equivalence, fromParent.diff.changes.map((c) => c.part)],
      ["calculation", ["rows"]],
    );
    assert.deepEqual(heldTo(fromParent.reading), [["job_level", "P5"]]);

    const fromCall = await inspect(caller);
    assert.deepEqual(fromCall.calls, [
      { unit_id: HEADCOUNT_UNIT.id, version: "1", title: HEADCOUNT_UNIT.title, sources: ["staff"] },
    ]);
    assert.deepEqual([fromCall.derived_from, fromCall.diff], [undefined, undefined]);
    assert.deepEqual(fromCall.sources, ["staff"]);

    const parent = await inspect(HEADCOUNT_UNIT.id);
    assert.deepEqual(
      parent.downstream.map((u) => u.id),
      [caller],
    );
  }));

test("a parent its reader may no longer read goes unnamed, and so does every difference from it", () =>
  withKernel(async ({ service }) => {
    const cleared: Principal = { ...analystA, packIds: [...analystA.packIds, PACK_IDS.perf] };
    const title = "高绩效在职人数";
    await certifyDefinition(
      service,
      admin,
      { title, steps: filteredHeadcount("top", "perf_rating <> 'C'", title).steps },
      { id: "top_performers", version: "1" },
    );
    const metric_id = await defined(service, cleared, {
      ...P5,
      based_on: { unit_id: "top_performers" },
    });
    const query = { metrics: [metric_id], clock: "2026-10" };
    const known = await service.metrics.inspectMetric(cleared, metric_id);
    assert.equal(known.derived_from?.title, title);
    const [listed] = await service.metrics.listPersonalMetrics(cleared);
    assert.deepEqual(listed?.derived_from, known.derived_from);
    const shown = await service.queries.runAlgebraicQuery(cleared, query);
    assert.ok(shown.ok && shown.payload.diffs?.[0]?.diff.base.id === "top_performers");

    const inspected = await service.metrics.inspectMetric(analystA, metric_id);
    assert.equal(inspected.metric.status, "derived");
    assert.deepEqual([inspected.derived_from, inspected.diff], [undefined, undefined]);
    const run = await service.queries.runAlgebraicQuery(analystA, query);
    assert.ok(run.ok);
    assert.equal(run.payload.diffs, undefined);
    for (const [where, read] of Object.entries({
      inspected,
      listed: await service.metrics.listPersonalMetrics(analystA),
      catalog: await service.catalog.inspectCatalog(analystA, {
        inspect: { metrics: [metric_id] },
      }),
      card: run.payload,
    }))
      assert.doesNotMatch(JSON.stringify(read), /高绩效|top_performers|perf_rating/, where);
  }));

test("every derived metric of a view keeps its own difference from its own parent", () =>
  withKernel(async ({ service }) => {
    const p5 = await defined(service, admin, P5);
    const p6 = await defined(service, admin, P6);
    const result = await service.queries.runAlgebraicQuery(admin, {
      metrics: [{ unit_id: p5, as: "p5" }, HEADCOUNT_UNIT.id, { unit_id: p6, as: "p6" }],
      clock: "2026-10",
    });
    assert.ok(result.ok, JSON.stringify(result));
    const { diffs, reading } = result.payload;
    assert.deepEqual(
      diffs?.map(({ unit_id, title, diff }) => [
        unit_id,
        title,
        diff.base.id,
        diff.steps.flatMap(({ before, after }) =>
          !before && after?.op === "filter" ? [after.where] : [],
        ),
      ]),
      [
        [p5, P5.title, HEADCOUNT_UNIT.id, ["job_level = 'P5'"]],
        [p6, P6.title, HEADCOUNT_UNIT.id, ["job_level = 'P6'"]],
      ],
    );
    // A change is told of the very use of the metric it belongs to.
    const uses = new Map(Object.values(reading.uses).map((use) => [use.site.step, use.unit_id]));
    for (const { use_id, unit_id } of diffs!) assert.equal(uses.get(use_id), unit_id);

    const saved = await service.views.saveViewByIntent(admin, {
      run_id: result.payload.run_id,
      intent: "live",
    });
    for (const [metric_id, definition] of [
      [p5, P5],
      [p6, P6],
    ] as const)
      await defined(service, admin, {
        ...definition,
        metric_id,
        steps: [
          ...definition.steps.slice(0, 2),
          { id: "org_a", op: "filter", from: definition.steps[1]!.id, where: "org_name = 'Org A'" },
          { ...HEADCOUNT_UNIT.steps[1], from: "org_a" },
        ],
      });
    const drift = await service.queries.compareArtifactDrift(admin, saved.id);
    assert.deepEqual(
      drift.comparison.diffs?.map(({ unit_id, diff }) => [
        unit_id,
        diff.base.version,
        diff.head.version,
        diff.changes.map((c) => [c.part, c.step?.step]),
      ]),
      [
        [p5, "1", "2", [["rows", "org_a"]]],
        [p6, "1", "2", [["rows", "org_a"]]],
      ],
    );
  }));

test("inspectMetric reports fixed_dimensions for fixed and intrinsic-axis metrics, and omits them otherwise", () =>
  withKernel(async ({ service }) => {
    const fixed = await service.metrics.inspectMetric(admin, HEADCOUNT_UNIT.id);
    assert.deepEqual(
      fixed.fixed_dimensions?.map((d) => d.key),
      ["org_name"],
    );

    const selectable = await defined(service, admin, {
      title: "可选分组人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [HEADCOUNT_UNIT.steps[0], { ...HEADCOUNT_UNIT.steps[1], by: ["param(group_by)"] }],
    });
    assert.equal(
      (await service.metrics.inspectMetric(admin, selectable)).fixed_dimensions,
      undefined,
    );

    const intrinsic = await defined(service, admin, {
      title: "固有轴加可选分组",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
      steps: [
        HEADCOUNT_UNIT.steps[0],
        { ...HEADCOUNT_UNIT.steps[1], by: ["param(group_by)", "org_name"] },
      ],
    });
    assert.deepEqual(
      (await service.metrics.inspectMetric(admin, intrinsic)).fixed_dimensions?.map((d) => d.key),
      ["org_name"],
    );
  }));
