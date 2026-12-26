import { strict as assert } from "node:assert";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { KernelError } from "@pa/kernel";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { store } from "../src/kernel/write_plan.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { WriteChange } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  CATALOG,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  HEADCOUNT_V2,
  MONTHLY_PLAN,
  ORG_A_OCTOBER,
  PACK_IDS,
  PRINCIPALS,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
const refusal = (code: string) => (error: unknown) =>
  error instanceof KernelRequestError && error.code === code;
const P5_IN_ORG_A = { ...ORG_A_OCTOBER, expect: 4 };
const P6_OVERALL = {
  clock: "2026-10",
  params: { level: "P6", group_by: [] },
  column: "headcount",
  expect: 3,
  decimals: 0,
};
const OCTOBER = { kind: "point", at: "2026-10" };
const NOVEMBER = { kind: "point", at: "2026-11" };
/** Personnel of one level, whose level and grouping are its reader's to choose. */
const BY_LEVEL = {
  title: "指定职级在职人数",
  params: [
    { name: "level", type: "string", title: "职级", default: "P5" },
    { name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] },
  ],
  steps: [
    HEADCOUNT_UNIT.steps[0],
    { id: "level", op: "filter", from: "base", where: "job_level = param(level)", label: "职级" },
    { ...HEADCOUNT_UNIT.steps[1], from: "level", by: ["param(group_by)"] },
  ],
};

async function defined(service: KernelService, principal: Principal, definition: unknown) {
  const metric = await service.metrics.defineMetric(principal, definition);
  assert.ok(metric.ok, JSON.stringify(metric));
  return metric.metric_id;
}
const unitJson = (db: SqliteDatabase, id: string) => {
  const row = db.prepare("SELECT unit_json FROM kernel_unit WHERE id = ?").get(id);
  return JSON.parse((row as { unit_json: string }).unit_json) as Record<string, unknown>;
};
const stored = (db: SqliteDatabase) =>
  ["kernel_unit", "kernel_certification"].map(
    (table) => db.prepare(`SELECT * FROM ${table}`).all().length,
  );

/** The record of a version certified in the console. */
async function recordOf(service: KernelService, id: string, principal = admin) {
  const behind = await service.metrics.getCertificationRecord(principal, id, "1");
  assert.ok(behind.source === "certified" && behind.record);
  return behind.record;
}
async function planned(service: KernelService, request: object, principal = admin) {
  const change: WriteChange = await service.metrics.planCertification(principal, request);
  assert.ok(change.kind === "metric.certify");
  return change;
}

test("certifying stamps a metric as it is: its recipe is unchanged and its evidence is kept apart", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const certified = await service.metrics.certifyMetric(admin, {
      metric_id,
      id: "headcount_by_level",
      version: "1",
      title: "职级在职人数",
      checks: [P5_IN_ORG_A],
    });
    assert.ok(certified.ok, JSON.stringify(certified));
    const draft = unitJson(db, metric_id);
    const official = unitJson(db, "headcount_by_level");
    for (const field of ["nodes", "params", "output", "primary_measure"])
      assert.deepEqual(official[field], draft[field], field);
    assert.deepEqual(
      [official.title, official.status, official.space],
      ["职级在职人数", "certified", "certified"],
    );
    assert.doesNotMatch(JSON.stringify(official), /assertions|invariants|expect/);

    const record = await recordOf(service, "headcount_by_level");
    assert.match(record.logic_digest, /^[0-9a-f]{64}$/);
    assert.deepEqual(
      [record.certified_by, record.publication_version, record.org_scope],
      [admin.userId, VINTAGE_1, admin.orgScope],
    );
    // What the author vouched for, and what the metric gave on the data of the day: each names the
    // very cell it was read from, so the same run finds it again under any later default.
    assert.deepEqual(record.evidence, certified.evidence);
    const latest = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_level"],
      clock: "2026-11",
      group_by: [],
    });
    assert.ok(latest.ok);
    const value = latest.payload.rows[0]?.headcount?.value;
    assert.equal(typeof value, "number");
    assert.deepEqual(record.evidence, [
      {
        basis: "attested",
        figure: {
          clock: OCTOBER,
          params: { level: "P5", group_by: ["org_name"] },
          row_where: { org_name: "Org A" },
          column: "headcount",
          org_scope: admin.orgScope,
        },
        expect: 4,
        decimals: 0,
      },
      {
        basis: "snapshot",
        figure: {
          clock: NOVEMBER,
          params: { level: "P5", group_by: [] },
          column: "headcount",
          org_scope: admin.orgScope,
        },
        value,
      },
    ]);
  }));

test("certification drops optional groups but preserves the period of a stock", () =>
  withKernel(async ({ service }) => {
    const metric_id = await defined(service, admin, MONTHLY_PLAN);
    const inspection = await service.metrics.inspectMetric(admin, metric_id);
    assert.deepEqual(
      inspection.fixed_dimensions?.map((c) => c.key),
      ["plan_month"],
    );
    const change = await planned(service, { metric_id, id: "monthly_plan", version: "1" });
    const snapshot = change.evidence.find((e) => e.basis === "snapshot");
    assert.ok(snapshot);
    assert.deepEqual(snapshot.figure.params, { by: ["plan_month"] });
    assert.deepEqual(Object.keys(snapshot.figure.row_where!), ["plan_month"]);
    assert.equal(snapshot.value, 13);
  }));

test("a check names the entire row while recorded arguments omit intrinsic axes", () =>
  withKernel(async ({ service }) => {
    const metric_id = await defined(service, admin, {
      ...BY_LEVEL,
      steps: [
        ...BY_LEVEL.steps.slice(0, -1),
        { ...BY_LEVEL.steps.at(-1), by: ["org_name", "param(group_by)"] },
      ],
    });
    const change = await planned(service, {
      metric_id,
      id: "staff_by_organization",
      version: "1",
      checks: [{ ...P5_IN_ORG_A, params: { group_by: ["org_name"] } }],
    });
    const attested = change.evidence.find((e) => e.basis === "attested");
    assert.ok(attested);
    assert.deepEqual(attested.figure.row_where, { org_name: "Org A" });
    assert.deepEqual(attested.figure.params, { level: "P5", group_by: [] });
  }));

test("what a certification will put on record is seen before it is given", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const request = { metric_id, id: "headcount_by_level", version: "1" };
    const before = stored(db);
    const change = await planned(service, request);
    assert.deepEqual(
      change.evidence.map((e) => e.basis),
      ["snapshot"],
    );
    assert.deepEqual(stored(db), before);
    await assert.rejects(
      service.metrics.planCertification(analystA, request),
      refusal("FORBIDDEN"),
    );
    // A figure that does not hold is told here, not after the author has confirmed it.
    await assert.rejects(
      service.metrics.planCertification(admin, {
        ...request,
        checks: [{ ...P5_IN_ORG_A, expect: 5 }],
      }),
      (e) => e instanceof KernelError && /期望 5，实际为 4/.test(e.diagnostics[0]!.message),
    );

    const certified = await service.metrics.certifyMetric(admin, request);
    assert.ok(certified.ok, JSON.stringify(certified));
    assert.deepEqual((await recordOf(service, request.id)).evidence, change.evidence);
  }));

test("a certification is another one on other data or for another part of the organization", () =>
  withKernel(async ({ service, publish }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const request = { metric_id, id: "headcount_by_level", version: "1", checks: [P5_IN_ORG_A] };
    const { digest, evidence } = await planned(service, request);
    assert.equal((await planned(service, request)).digest, digest);

    const inOrgA = { ...admin, orgScope: analystA.orgScope };
    const scoped = await planned(service, request, inOrgA);
    assert.notEqual(scoped.digest, digest);
    assert.ok(scoped.evidence.every((e) => e.figure.org_scope === analystA.orgScope));

    // The same rows published again: every figure is the same, the publication is not.
    await publish(VINTAGE_2);
    const moved = await planned(service, request);
    assert.deepEqual(moved.evidence, evidence);
    assert.notEqual(moved.digest, digest);
  }));

test("a preview stands under an id of its own, whoever has taken that id since", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const stand_in = { metric_id, id: "certification_preview", version: "1" };
    const taken = await service.metrics.certifyMetric(admin, stand_in);
    assert.ok(taken.ok, JSON.stringify(taken));
    const before = stored(db);
    const preview = await service.metrics.planCertification(admin, stand_in, {}, { preview: true });
    assert.ok(preview.kind === "metric.certify");
    assert.deepEqual(
      preview.evidence.map((e) => e.basis),
      ["snapshot"],
    );
    // Asked for in earnest, the same id is refused, before anyone confirms it and after.
    await assert.rejects(planned(service, stand_in), refusal("CONFLICT"));
    await assert.rejects(service.metrics.certifyMetric(admin, stand_in), refusal("CONFLICT"));
    // Even held to the digest of the preview, since nothing but its plan ever looks past the id.
    await assert.rejects(
      service.metrics.certifyMetric(admin, stand_in, {}, preview.digest),
      refusal("CONFLICT"),
    );
    assert.deepEqual(stored(db), before);
  }));

test("a certification confirmed on one publication is not given on the next", () =>
  withKernel(async ({ service, db, publish }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const request = { metric_id, id: "headcount_by_level", version: "1" };
    const seen = await planned(service, request);
    const before = stored(db);
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });
    const outdated = service.metrics.certifyMetric(admin, request, {}, seen.digest);
    await assert.rejects(outdated, (error: unknown) => {
      assert.ok(error instanceof KernelRequestError);
      assert.deepEqual([error.status, error.code], [409, "CONFLICT"]);
      assert.equal(error.message, "状态已变化，请确认最新内容后再提交");
      return true;
    });
    assert.deepEqual(stored(db), before);

    const latest = await planned(service, request);
    assert.notEqual(latest.digest, seen.digest);
    const clocks = [seen, latest].map(({ evidence }) => evidence[0]!.figure.clock);
    assert.deepEqual(clocks, [NOVEMBER, { kind: "point", at: "2026-12" }]);
    // Another title, description or figure is another certification too.
    for (const edit of [{ title: "别的名字" }, { description: "说明" }, { checks: [P5_IN_ORG_A] }])
      await assert.rejects(
        service.metrics.certifyMetric(admin, { ...request, ...edit }, {}, latest.digest),
        refusal("CONFLICT"),
      );
    const certified = await service.metrics.certifyMetric(admin, request, {}, latest.digest);
    assert.ok(certified.ok, JSON.stringify(certified));
    assert.deepEqual((await recordOf(service, request.id)).evidence, latest.evidence);
  }));

test("a figure is held to the digits it was given to, and only a measure can be one", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, {
      ...BY_LEVEL,
      title: "每编制单元人数",
      steps: [
        ...BY_LEVEL.steps,
        {
          id: "scaled",
          op: "derive",
          from: HEADCOUNT_UNIT.steps[1]!.id,
          cols: { per_unit: { expr: "headcount / 32", title: "每编制单元人数" } },
        },
      ],
      primary_measure: "headcount",
    });
    const official = { metric_id, id: "headcount_by_level", version: "1" };
    const before = stored(db);
    // Four people over 32 are 0.125, half way between two figures of two decimals.
    const eighth = { ...P5_IN_ORG_A, column: "per_unit", decimals: 2 };
    const refusedFor = async (check: object) => {
      const result = await service.metrics.certifyMetric(admin, { ...official, checks: [check] });
      assert.ok(!result.ok, JSON.stringify(check));
      assert.equal(result.diagnostics[0]?.node_id, "checks.0");
      return result.diagnostics[0].message;
    };
    assert.match(
      await refusedFor({ ...eighth, expect: 0.12 }),
      /没有对上：期望 0.12，实际为 0.125/,
    );
    assert.match(await refusedFor({ ...eighth, expect: 0.125 }), /小数位数超过了注明的 2 位/);
    assert.match(await refusedFor({ ...P5_IN_ORG_A, expect: 4.4 }), /小数位数超过了注明的 0 位/);
    assert.match(
      await refusedFor({ ...P5_IN_ORG_A, expect: 4.000000000001, decimals: 12 }),
      /没有对上：期望 4.000000000001，实际为 4/,
    );
    assert.match(
      await refusedFor({ ...P5_IN_ORG_A, column: "org_name" }),
      /^第 1 项核对无法进行：只能核对指标度量列，不能核对维度列「.+」$/,
    );
    assert.deepEqual(stored(db), before);
    const certified = await service.metrics.certifyMetric(admin, {
      ...official,
      checks: [{ ...eighth, expect: 0.13 }],
    });
    assert.ok(certified.ok, JSON.stringify(certified));
  }));

test("a scaled report is certified and read back at its attested precision", () =>
  withKernel(async ({ service }) => {
    const metric_id = await defined(service, admin, {
      ...BY_LEVEL,
      title: "外部报表核对",
      steps: [
        ...BY_LEVEL.steps,
        {
          id: "values",
          op: "derive",
          from: HEADCOUNT_UNIT.steps[1]!.id,
          cols: {
            amount: {
              expr: "headcount * 8100.045",
              title: "总额",
              value_unit: { symbol: "元", scale: "万" },
            },
            ratio: { expr: "headcount / 500", title: "占比", value_unit: "percent" },
            other: { expr: "headcount / 5", title: "另一占比", value_unit: "percent" },
          },
        },
      ],
      primary_measure: "amount",
    });
    const request = { metric_id, id: "report_figures", version: "1" };
    const amount = { ...P5_IN_ORG_A, column: "amount", expect: 32000, decimals: -3 };
    const ratio = { ...P5_IN_ORG_A, column: "ratio", expect: 0.008, decimals: 3 };
    const whole = { ...amount, expect: 32400, decimals: "units" };
    const checks = [amount, ratio, whole];
    const plan = await planned(service, { ...request, checks });
    assert.notEqual(plan.digest, (await planned(service, { ...request, checks: [amount] })).digest);
    for (const [check, message] of [
      [{ ...amount, decimals: -2 }, /期望 32000 元，实际为 32400.18 元/],
      [{ ...ratio, column: "other" }, /期望 0\.8%，实际为 80%/],
      [{ ...whole, decimals: 0 }, /期望 32400 元，实际为 32400.18 元/],
    ] as const) {
      await assert.rejects(
        planned(service, { ...request, checks: [check] }),
        (e) => e instanceof KernelError && message.test(e.diagnostics[0]!.message),
      );
    }
    const published = await service.metrics.certifyMetric(
      admin,
      { ...request, checks },
      {},
      plan.digest,
    );
    assert.ok(published.ok, JSON.stringify(published));
    const record = await recordOf(service, request.id);
    assert.deepEqual(record.evidence, plan.evidence);
    assert.deepEqual(
      record.evidence.filter((e) => e.basis === "attested").map((e) => [e.expect, e.decimals]),
      [
        [32000, -3],
        [0.008, 3],
        [32400, "units"],
      ],
    );
  }));

test("a certification needs figures that hold, and always takes one of its own", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, BY_LEVEL);
    const official = { metric_id, id: "headcount_by_level", version: "1" };
    const before = stored(db);
    const wrong = await service.metrics.certifyMetric(admin, {
      ...official,
      checks: [P5_IN_ORG_A, { ...P5_IN_ORG_A, expect: 5 }],
    });
    assert.ok(!wrong.ok);
    assert.deepEqual(
      wrong.diagnostics.map((d) => [d.code, d.node_id]),
      [["LIFECYCLE_INVALID", "checks.1"]],
    );
    assert.match(wrong.diagnostics[0]!.message, /第 2 项核对没有对上：期望 5，实际为 4/);
    // Whoever submits a figure vouches for it: they cannot pass it off as the system's own reading,
    // allow it to be off, or leave out how it was rounded.
    const { decimals: _, ...unrounded } = P5_IN_ORG_A;
    for (const extra of [
      { checks: [{ ...P5_IN_ORG_A, basis: "snapshot" }] },
      { checks: [{ ...P5_IN_ORG_A, tolerance: 1 }] },
      { checks: [unrounded] },
      { checks: [{ ...P5_IN_ORG_A, decimals: 13 }] },
      { checks: [{ ...P5_IN_ORG_A, decimals: 0.5 }] },
      { checks: [{ ...P5_IN_ORG_A, description: "Org A 4 人" }] },
      { lift_params: [] },
      { validation_clock: "2026-10" },
      { assertions: [] },
      { sample_params: {} },
      { run_id: "run_x" },
      { metric_id: undefined, run_id: "run_x" },
    ])
      await assert.rejects(service.metrics.certifyMetric(admin, { ...official, ...extra }));
    assert.deepEqual(stored(db), before);

    const certified = await service.metrics.certifyMetric(admin, {
      ...official,
      checks: [P5_IN_ORG_A, P6_OVERALL],
    });
    assert.ok(certified.ok, JSON.stringify(certified));
    assert.deepEqual(
      certified.evidence.map((e) => [e.basis, e.figure.params.level]),
      [
        ["attested", "P5"],
        ["attested", "P6"],
        ["snapshot", "P5"],
      ],
    );
    // A registered version never changes, so neither does the evidence it stands on.
    await assert.rejects(service.metrics.certifyMetric(admin, official), refusal("CONFLICT"));
  }));

test("a parameter with no default is read at the value a submitted figure gave it", () =>
  withKernel(async ({ service, db }) => {
    const { default: _, ...level } = BY_LEVEL.params[0]!;
    const metric_id = await defined(service, admin, {
      ...BY_LEVEL,
      params: [level, BY_LEVEL.params[1]],
    });
    const official = { metric_id, id: "headcount_by_level", version: "1" };
    const none = await service.metrics.certifyMetric(admin, official);
    assert.ok(!none.ok && none.diagnostics[0]?.node_id === "checks");
    assert.match(none.diagnostics[0].message, /「职级」没有默认值/);
    assert.deepEqual(stored(db), [1, 0]);

    const certified = await service.metrics.certifyMetric(admin, {
      ...official,
      checks: [P6_OVERALL],
    });
    assert.ok(certified.ok, JSON.stringify(certified));
    assert.deepEqual(certified.evidence.at(-1)?.figure.params, { level: "P6", group_by: [] });
  }));

test("a figure too small to show is no evidence, whoever submits it", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(
      service,
      admin,
      filteredHeadcount("top", "perf_rating = 'A'", "高绩效在职人数"),
    );
    const official = { metric_id, id: "top_performers", version: "1" };
    const none = await service.metrics.certifyMetric(admin, official);
    assert.ok(!none.ok);
    assert.equal(none.diagnostics[0]?.node_id, "checks");
    assert.match(none.diagnostics[0].message, /没有可留底的数值/);
    const guessed = await service.metrics.certifyMetric(admin, {
      ...official,
      checks: [{ ...ORG_A_OCTOBER, expect: 2 }],
    });
    assert.ok(!guessed.ok && guessed.diagnostics[0]?.node_id === "checks.0");
    assert.match(guessed.diagnostics[0].message, /受最小样本量保护/);
    assert.deepEqual(stored(db), [1, 0]);
  }));

test("certification evidence is read by administrators within the scope it was taken in", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(
      service,
      admin,
      filteredHeadcount("p5", "job_level = 'P5'", "P5 人数"),
    );
    const official = { metric_id, id: "p5_headcount", version: "1" };
    await assert.rejects(service.metrics.certifyMetric(analystA, official), refusal("FORBIDDEN"));
    const certified = await service.metrics.certifyMetric(admin, official);
    assert.ok(certified.ok, JSON.stringify(certified));
    const read = (p: Principal, id = official.id, version = "1") =>
      service.metrics.getCertificationRecord(p, id, version);
    assert.equal((await recordOf(service, official.id)).unit_id, official.id);
    await assert.rejects(read(analystA), refusal("FORBIDDEN"));
    await assert.rejects(read({ ...admin, orgScope: analystA.orgScope }), refusal("FORBIDDEN"));
    // Zero-pack admin has no implicit business-data privilege over persisted certification evidence.
    await assert.rejects(read({ ...admin, packIds: [] }), refusal("FORBIDDEN"));

    // The package answers for its own metrics. A console version whose record is gone says so
    // instead of passing for one of those, and one nobody certified is neither.
    assert.deepEqual(await read(admin, HEADCOUNT_UNIT.id), { source: "package" });
    await assert.rejects(read(admin, official.id, "2"), refusal("NOT_FOUND"));
    await assert.rejects(read(admin, metric_id), refusal("NOT_FOUND"));
    db.prepare("DELETE FROM kernel_certification").run();
    assert.deepEqual(await read(admin), { source: "certified" });

    const actions = db
      .prepare(
        "SELECT action, outcome, unit_id, accessed_sources_json FROM kernel_audit_log WHERE action IN ('certify', 'certification_record') ORDER BY id",
      )
      .all()
      .map((row) => Object.values(row as object));
    assert.deepEqual(actions, [
      ["certify", "error", official.id, "[]"],
      ["certify", "ok", official.id, '["staff"]'],
      ["certification_record", "ok", official.id, '["staff"]'],
      ["certification_record", "error", official.id, "[]"],
      ["certification_record", "error", official.id, "[]"],
      ["certification_record", "error", official.id, "[]"],
      ["certification_record", "ok", HEADCOUNT_UNIT.id, "[]"],
      ["certification_record", "error", official.id, "[]"],
      ["certification_record", "error", metric_id, "[]"],
      ["certification_record", "ok", official.id, "[]"],
    ]);
  }));

test("preview avoids call-chain collisions, and commit refuses queued vintage or subject drift", () =>
  withKernel(async ({ service, db, publish }) => {
    // Even when a draft calls an official metric literally named `certification_preview@1`,
    // previewing it must choose a free stand-in id instead of failing with a circular call.
    const baseId = await defined(service, admin, BY_LEVEL);
    const baseOfficial = await service.metrics.certifyMetric(admin, {
      metric_id: baseId,
      id: "certification_preview",
      version: "1",
    });
    assert.ok(baseOfficial.ok);
    const callerId = await defined(service, admin, {
      title: "引用预览占位指标",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
      steps: [
        {
          id: "called",
          op: "call",
          unit_id: "certification_preview",
          version: "1",
          args: { level: "P5", group_by: "param(group_by)" },
        },
        {
          id: "doubled",
          op: "derive",
          from: "called",
          cols: { doubled: { expr: "headcount * 2", title: "双倍人数" } },
        },
      ],
      primary_measure: "doubled",
    });
    const preview = await service.metrics.planCertification(
      admin,
      { metric_id: callerId, id: "certification_preview", version: "1" },
      {},
      { preview: true },
    );
    assert.equal(preview.kind, "metric.certify");
    assert.ok(preview.evidence.length > 0);

    // Revising an unpinned subject or switching the publication between plan() and store()
    // must be refused inside the commit transaction with 409 CONFLICT.
    const before = stored(db);
    const floatingPlan = await service.metrics
      .certification(admin, { metric_id: callerId, id: "caller_official", version: "1" })
      .plan({});
    const revised = await service.metrics.defineMetric(admin, {
      metric_id: callerId,
      title: "引用预览占位指标（改版）",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
      steps: [
        {
          id: "called",
          op: "call",
          unit_id: "certification_preview",
          version: "1",
          args: { level: "P5", group_by: "param(group_by)" },
        },
        {
          id: "doubled",
          op: "derive",
          from: "called",
          cols: { doubled: { expr: "headcount * 3", title: "三倍人数" } },
        },
      ],
      primary_measure: "doubled",
    });
    assert.ok(revised.ok);
    await assert.rejects(store(floatingPlan, service.work), refusal("CONFLICT"));

    const vintagePlan = await service.metrics
      .certification(admin, {
        metric_id: callerId,
        version_to_certify: "2",
        id: "caller_official",
        version: "1",
      })
      .plan({});
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });
    await assert.rejects(store(vintagePlan, service.work), refusal("CONFLICT"));
    assert.deepEqual(stored(db), [before[0] + 1, before[1]]);
  }));

test("getCertificationRecord fails closed when suppression tightens, logic_digest drifts after purge, or legacy governance proof is absent", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    // P1-1: raising staff.k_anonymity invalidates historical certification figures just like cards.
    const v2Id = await defined(service, admin, HEADCOUNT_V2);
    const certV2 = await service.metrics.certifyMetric(admin, {
      metric_id: v2Id,
      id: "headcount_by_org",
      version: "2",
      checks: [ORG_A_OCTOBER],
    });
    assert.ok(certV2.ok, JSON.stringify(certV2));
    assert.equal(
      (await service.metrics.getCertificationRecord(admin, "headcount_by_org", "2")).source,
      "certified",
    );

    const tighter = structuredClone(CATALOG);
    tighter.sources.staff.k_anonymity = 7;
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(tighter));
    await assert.rejects(
      service.metrics.getCertificationRecord(admin, "headcount_by_org", "2"),
      refusal("FORBIDDEN"),
    );
    const tightenedAudit = db
      .prepare(
        "SELECT outcome, error_code, accessed_sources_json FROM kernel_audit_log WHERE action = 'certification_record' ORDER BY id DESC LIMIT 1",
      )
      .get() as { outcome: string; error_code: string | null; accessed_sources_json: string };
    assert.deepEqual(
      {
        outcome: tightenedAudit.outcome,
        error_code: tightenedAudit.error_code,
        accessed_sources_json: tightenedAudit.accessed_sources_json,
      },
      { outcome: "error", error_code: "FORBIDDEN", accessed_sources_json: "[]" },
    );

    // Restore original catalog to test P1-2 (logic_digest drift after historical vintage purge) and NULL governance.
    await writeFile(join(dir, "package", "catalog.json"), JSON.stringify(CATALOG));
    const perfCallee = {
      ...HEADCOUNT_UNIT,
      id: "perf_filtered_hc",
      version: "1",
      title: "绩效筛选人数",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        { id: "pf", op: "filter", from: "base", where: "perf_rating IS NOT NULL", label: "有绩效" },
        { ...HEADCOUNT_UNIT.steps[1], from: "pf" },
      ],
    };
    const origUnitsPath = join(dir, "package", "units", "perf_filtered_hc.json");
    await writeFile(origUnitsPath, JSON.stringify(perfCallee));
    const callerDraft = await defined(service, admin, {
      title: "调用绩效筛选人数",
      steps: [
        { id: "c", op: "call", unit_id: "perf_filtered_hc", version: "1" },
        { id: "d", op: "derive", from: "c", cols: { out: { expr: "headcount", title: "人数" } } },
      ],
      primary_measure: "out",
    });
    const certifiedCaller = await service.metrics.certifyMetric(admin, {
      metric_id: callerDraft,
      id: "caller_of_perf",
      version: "1",
    });
    assert.ok(certifiedCaller.ok, JSON.stringify(certifiedCaller));

    // Publish VINTAGE_2 where `perf_filtered_hc@1` drops the perf_rating filter, then purge VINTAGE_1.
    const relaxedCallee = {
      ...HEADCOUNT_UNIT,
      id: "perf_filtered_hc",
      version: "1",
      title: "绩效筛选人数",
    };
    await writeFile(origUnitsPath, JSON.stringify(relaxedCallee));
    await publish(VINTAGE_2);
    await rm(join(dir, "data", "versions", VINTAGE_1), { recursive: true, force: true });

    const noPerfAdmin: Principal = { ...admin, packIds: [PACK_IDS.standard] };
    await assert.rejects(
      service.metrics.getCertificationRecord(noPerfAdmin, "caller_of_perf", "1"),
      refusal("FORBIDDEN"),
    );
    await assert.rejects(
      service.metrics.getCertificationRecord(admin, "caller_of_perf", "1"),
      refusal("FORBIDDEN"),
    );

    // Pre-0025 legacy certification rows lacking `evidence_governance_json` fail closed too.
    db.prepare(
      "UPDATE kernel_certification SET evidence_governance_json = NULL WHERE unit_id = 'headcount_by_org' AND unit_version = '2'",
    ).run();
    await assert.rejects(
      service.metrics.getCertificationRecord(admin, "headcount_by_org", "2"),
      refusal("FORBIDDEN"),
    );
  }));
