import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  agentHandoff,
  columnDefinition,
  type CrystalBoxPayload,
  PROTECTED_REASON,
} from "@pa/kernel/protocol";
import { localAdmin } from "../src/core/auth.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  converse,
  lastToolResult,
  ofType,
  REVOKE_RUN,
  say,
  scripted,
  sessionOf,
} from "./agent_fixture.ts";
import { DEMO_DATA_DIR, HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import { CATALOG, PACK_IDS, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;
const ANALYST: Principal = {
  ...admin,
  userId: "analyst_all",
  role: "user",
  packIds: [PACK_IDS.standard, PACK_IDS.perf],
};

/** The fixture package without an anonymity threshold, so every group of its few people shows. */
const OPEN = structuredClone(CATALOG);
OPEN.sources.staff.k_anonymity = 0;

const HEADCOUNT = {
  title: "在职人数",
  primary_measure: "headcount",
  params: [],
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    {
      id: "by_group",
      op: "aggregate",
      from: "base",
      by: ["group_by"],
      measures: {
        headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
        levels: { op: "count_distinct", column: "job_level", title: "职级数" },
      },
    },
  ],
};
const single = {
  ...HEADCOUNT,
  title: "人数",
  steps: [
    HEADCOUNT.steps[0],
    {
      ...HEADCOUNT.steps[1],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

async function query(service: KernelService, p: Principal, input: object) {
  const result = await service.queries.runAlgebraicQuery(p, input);
  assert.ok(result.ok, JSON.stringify(result));
  return result.payload;
}
const explain = (service: KernelService, p: Principal, input: object) =>
  service.attributions.explain(p, input);
const count = (db: SqliteDatabase, table: string) =>
  (db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

type Explained = Extract<AttributionDimension, { status: "explained" }>;
function split({ dimensions }: AttributionPayload, key: string): Explained {
  const found = dimensions.find((d) => d.key === key);
  assert.ok(found?.status === "explained", JSON.stringify(found));
  return found;
}
const byKey = ({ slices }: Explained) =>
  Object.fromEntries(slices.map((s) => [String(s.key), s.contribution]));
const sum = (d: Explained) => d.slices.reduce((total, s) => total + s.contribution!, 0);
const close = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≉ ${expected}`);

const refusal = (pattern: RegExp) => (error: unknown) => {
  assert.match(String((error as Error).message), pattern);
  const { diagnostics } = error as { diagnostics?: { suggestion?: string }[] };
  assert.ok(diagnostics?.[0]?.suggestion);
  return true;
};
const forbidden = (error: unknown) =>
  error instanceof KernelRequestError && error.status === 403 && error.code === "FORBIDDEN";

/** `fn` on the fixture's people without an anonymity threshold. */
const withPeople = (fn: Parameters<typeof withKernel>[0]) =>
  withKernel(async (fx) => {
    await fx.publish(VINTAGE_2, { catalog: OPEN });
    await fn(fx);
  });

test("a card's total splits by each dimension on its own and its comparison by the change", () =>
  withPeople(async ({ service }) => {
    const card = await query(service, ANALYST, { metrics: [{ inline: single }], clock: "2026-11" });
    const whole = await explain(service, ANALYST, { run_id: card.run_id });
    AttributionPayloadSchema.parse(whole);
    assert.match(whole.run_id, /^attr_/);
    assert.equal(whole.base_run_id, card.run_id);
    assert.equal(whole.mode, "structure");
    assert.equal(whole.current_total, card.rows[0]!.headcount!.value);
    assert.deepEqual(whole.measures, [whole.measure]);
    assert.equal(whole.measure.title, "在职人数");
    for (const { key } of whole.dimensions) {
      const dimension = split(whole, key);
      assert.equal(dimension.conservation, "additive");
      close(sum(dimension), whole.current_total);
    }

    const compared = await query(service, ANALYST, { from: card.run_id, compare_to: "mom" });
    const change = await explain(service, ANALYST, {
      run_id: compared.run_id,
      dimensions: ["job_level", "org_name"],
    });
    assert.equal(change.mode, "change");
    assert.equal(change.delta, change.current_total - change.reference_total!);
    assert.equal(change.delta, compared.comparison!.deltas[0]!.diff);
    assert.deepEqual(change.dimensions.map((d) => d.key).toSorted(), ["job_level", "org_name"]);
    for (const { key } of change.dimensions) close(sum(split(change, key)), change.delta);

    // The record holds every slice; `top_n` decides how many of them a model reads.
    const [tool] = createKernelToolSurface({ kernel: service })
      .modelToolsFor(ANALYST)
      .filter((t) => t.name === "explain");
    const outcome = await tool!.execute(ANALYST, { run_id: change.run_id, top_n: 1 });
    assert.ok(outcome.ok);
    assert.deepEqual(outcome.card?.payload, change, "asking for fewer slices reopens the record");
    const read = outcome.structured as {
      field_labels: Record<string, string>;
      dimensions: { slices: object[]; total_slices: number; truncated: boolean }[];
    };
    assert.deepEqual(read.field_labels, {
      current: "分组数值",
      reference: "对照数值",
      delta: "差值",
      contribution: "贡献",
    });
    assert.deepEqual(
      read.dimensions.map((d) => [d.slices.length, d.total_slices, d.truncated]),
      change.dimensions.map((d) => {
        const { slices } = split(change, d.key);
        return [1, slices.length, slices.length > 1];
      }),
    );
    assert.deepEqual(change.unexplored, []);
  }));

test("attribution keeps the card's unit choices and reports raw figures to the model", () =>
  withPeople(async ({ service }) => {
    const unit = { symbol: "人", scale: "万" };
    const recipe = {
      ...HEADCOUNT,
      steps: [
        HEADCOUNT.steps[0],
        {
          ...HEADCOUNT.steps[1],
          measures: {
            headcount: {
              op: "count_distinct",
              column: "employee_id",
              title: "在职人数",
              value_unit: unit,
            },
            levels: {
              op: "count_distinct",
              column: "job_level",
              title: "职级数",
              value_unit: { symbol: "个" },
            },
          },
        },
      ],
    };
    const card = await query(service, ANALYST, { metrics: [{ inline: recipe }], clock: "2026-11" });
    const tool = createKernelToolSurface({ kernel: service })
      .modelToolsFor(ANALYST)
      .find((t) => t.name === "explain")!;
    const outcome = await tool.execute(ANALYST, { run_id: card.run_id, measure: "headcount" });
    assert.ok(outcome.ok);
    const payload = AttributionPayloadSchema.parse(outcome.card?.payload);
    assert.deepEqual(
      payload.measures.map((measure) => measure.value_unit),
      [unit, { symbol: "个" }],
    );
    assert.deepEqual(payload.measure, payload.measures[0]);
    const read = outcome.structured as Pick<
      AttributionPayload,
      "measure" | "measures" | "current_total"
    >;
    assert.deepEqual(read.measure, { ...payload.measure, title: "在职人数（人）" });
    assert.deepEqual(
      read.measures.map(({ title }) => title),
      ["在职人数（人）", "职级数（个）"],
    );
    assert.equal(read.current_total, card.rows[0]!.headcount!.value);
  }));

test("a card that cannot be explained is refused with what to do instead", () =>
  withPeople(async ({ service, db }) => {
    const on = (input: object) =>
      query(service, ANALYST, { metrics: [{ inline: single }], ...input });
    const refused = async (card: CrystalBoxPayload, pattern: RegExp, input: object = {}) =>
      assert.rejects(
        explain(service, ANALYST, { run_id: card.run_id, ...input }),
        refusal(pattern),
      );
    await refused(await on({ clock: ["2026-10", "2026-11"] }), /单个时点.*包含 2 个时点/);

    const several = await query(service, ANALYST, {
      metrics: [{ inline: HEADCOUNT }],
      clock: "2026-11",
    });
    await refused(several, /用 measure 指定一个：headcount（在职人数）、levels（职级数）/);
    await refused(several, /没有可归因的指标列「missing」/, { measure: "missing" });
    const chosen = await explain(service, ANALYST, {
      run_id: several.run_id,
      measure: "levels",
      dimensions: ["org_name"],
    });
    assert.equal(chosen.measure.key, "levels");
    assert.equal(split(chosen, "org_name").conservation, "non_partitioning");
    assert.equal(split(chosen, "org_name").slices[0]!.contribution, null);

    const apart = await on({
      clock: "2026-11",
      group_by: ["org_name"],
      compare_to: { metrics: undefined, filters: [{ column: "org_name", value: "没有的组织" }] },
    });
    assert.equal(apart.comparison?.comparable, false);
    await refused(apart, /两侧不可比/);

    await refused(
      await query(service, ANALYST, { metrics: ["headcount_by_org"], clock: "2026-11" }),
      /分组固定在指标定义里/,
    );
    const pinned = await on({
      clock: "2026-11",
      filters: [{ column: "org_name", value: "Org A" }],
    });
    await refused(pinned, /不能按「org_name」拆解/, { dimensions: ["org_name"] });
    const left = await explain(service, ANALYST, { run_id: pinned.run_id });
    assert.ok(!left.dimensions.some((d) => d.key === "org_name"));

    const failures = db
      .prepare(
        "SELECT error_code, json_extract(request_json,'$.kind') AS kind FROM kernel_audit_log WHERE action='explain' AND outcome='error'",
      )
      .all() as { error_code: string; kind: string }[];
    assert.equal(failures.length, 6);
    assert.ok(failures.every((f) => f.error_code === "PARAM_INVALID" && f.kind === "attribution"));
  }));

test("one metric of a composed card is explained on its own, under the name the card gives it", () =>
  withPeople(async ({ service }) => {
    const define = async (definition: object) => {
      const metric = await service.metrics.defineMetric(ANALYST, definition);
      assert.ok(metric.ok, JSON.stringify(metric));
      return metric.metric_id;
    };
    const people = await define(single);
    const seniors = await define({
      ...single,
      title: "高职级人数",
      steps: [
        single.steps[0],
        { id: "senior", op: "filter", from: "base", where: "job_level = 'P6'" },
        { ...single.steps[1], from: "senior" },
      ],
    });
    const card = await query(service, ANALYST, {
      metrics: [people, { unit_id: seniors, as: "seniors" }],
      clock: "2026-11",
      group_by: ["org_name"],
      sort: "-seniors",
      limit: 1,
    });
    const alone = await query(service, ANALYST, { metrics: [seniors], clock: "2026-11" });
    const attribution = await explain(service, ANALYST, {
      run_id: card.run_id,
      measure: "seniors",
    });
    assert.equal(attribution.current_total, alone.rows[0]!.headcount!.value);
    assert.deepEqual(
      attribution.measures.map((m) => m.key),
      ["headcount", "seniors"],
    );
    close(sum(split(attribution, "org_name")), attribution.current_total);
  }));

test("two calls of one metric keep their arguments, names and definition apart everywhere a column is read", () =>
  withPeople(async ({ service }) => {
    const metric = await service.metrics.defineMetric(ANALYST, {
      ...single,
      title: "职级人数",
      params: [
        ...HEADCOUNT.params,
        { name: "level", type: "string", title: "职级", default: "P5" },
      ],
      steps: [
        single.steps[0],
        { id: "at_level", op: "filter", from: "base", where: "job_level = param(level)" },
        { ...single.steps[1], from: "at_level" },
      ],
    });
    assert.ok(metric.ok, JSON.stringify(metric));
    const { metric_id } = metric;
    const alone = async (level: string) => {
      const metrics = [{ unit_id: metric_id, params: { level } }];
      const payload = await query(service, ANALYST, { metrics, clock: "2026-11" });
      return payload.rows[0]!.headcount!.value as number;
    };
    const called = (level: string) => ({
      unit_id: metric_id,
      as: level.toLowerCase(),
      params: { level },
    });
    const titleOf = (level: string) => `在职人数（职级 ${level}）`;
    const levels = ["P5", "P6"];
    for (const order of [levels, levels.toReversed()]) {
      const card = await query(service, ANALYST, {
        metrics: order.map(called),
        clock: "2026-11",
        group_by: ["org_name"],
      });
      const { run_id } = card;
      const file = await service.queries.exportCsv(ANALYST, { run_id });
      assert.deepEqual(
        agentHandoff(card).metrics.map(({ measure, params }) => [measure, params]),
        order.map((level) => [level.toLowerCase(), { level }]),
      );
      for (const level of order) {
        const measure = level.toLowerCase();
        assert.equal(card.columns.find((c) => c.key === measure)?.title, titleOf(level));
        assert.ok(file.content.split("\n")[0]!.includes(titleOf(level)));
        assert.equal(columnDefinition(card, measure)?.bound_args.level?.value, level);
        const attribution = await explain(service, ANALYST, { run_id, measure });
        assert.equal(attribution.measure.title, titleOf(level));
        assert.equal(attribution.current_total, await alone(level));
      }
      // One metric stands behind both columns, so both lead to one recipe.
      const [a, b] = await Promise.all(
        ["p5", "p6"].map((measure) => service.queries.metricRecipe(ANALYST, { run_id, measure })),
      );
      assert.deepEqual(a?.recipe, b?.recipe);
      assert.equal(a?.recipe.id, metric_id);
      assert.notDeepEqual(a?.sql, b?.sql);
      assert.match(JSON.stringify(a?.sql), /P5/);
      assert.match(JSON.stringify(b?.sql), /P6/);

      // An edit reaches the call behind the column it names and no other.
      const edited = await service.queries.rerunCard(ANALYST, {
        run_id,
        measure: "p6",
        params: { level: "P7" },
      });
      assert.ok(edited.ok, JSON.stringify(edited));
      assert.deepEqual(
        edited.payload.view_spec.metrics.map((ref) => [ref.as, ref.params]),
        order.map((level) => [level.toLowerCase(), { level: level === "P6" ? "P7" : level }]),
      );
    }
    const both = await query(service, ANALYST, { metrics: levels.map(called), clock: "2026-11" });
    assert.equal(both.title, levels.map(titleOf).join("、"));
    const saved = await service.views.saveArtifact(ANALYST, {
      run_id: both.run_id,
      title: "各职级人数",
      visibility: "private",
    });
    const reopened = await service.views.getArtifact(ANALYST, saved.id);
    for (const view of [saved, reopened]) {
      assert.equal("params" in view.logic_pin, false);
      assert.deepEqual(
        view.view_spec.metrics.map(({ as, params }) => [as, params]),
        levels.map((level) => [level.toLowerCase(), { level }]),
      );
    }
    const misplaced = await service.queries.rerunCard(ANALYST, {
      run_id: both.run_id,
      measure: "p5",
      params: { group_by: ["org_name"] },
    });
    assert.deepEqual(!misplaced.ok && misplaced.diagnostics.map((d) => d.code), [
      "REFERENCE_UNKNOWN",
    ]);
    for (const edit of [
      { params: { level: "P7" } },
      { params: { level: "P7" }, measure: "headcount" },
    ]) {
      const refused = await service.queries.rerunCard(ANALYST, { run_id: both.run_id, ...edit });
      assert.deepEqual(!refused.ok && refused.diagnostics.map((d) => d.code), ["PARAM_INVALID"]);
    }
  }));

test("a group below the anonymity threshold withholds its dimension and names no remainder", () =>
  withKernel(async ({ service }) => {
    const card = await query(service, ANALYST, { metrics: [{ inline: single }], clock: "2026-11" });
    const attribution = await explain(service, ANALYST, {
      run_id: card.run_id,
      dimensions: ["org_name", "department_id"],
    });
    const guarded = attribution.dimensions.find((d) => d.key === "department_id");
    assert.deepEqual(guarded, {
      key: "department_id",
      title: "部门",
      status: "protected",
      reason: PROTECTED_REASON,
    });
  }));

test("equal attributions share one record, which keeps its runs exactly as long as its card", () =>
  withPeople(async ({ service, db }) => {
    const card = await query(service, ANALYST, { metrics: [{ inline: single }], clock: "2026-11" });
    const input = { run_id: card.run_id, dimensions: ["org_name", "job_level"] };
    const first = await explain(service, ANALYST, input);
    const runs = count(db, "kernel_run");
    assert.deepEqual(await explain(service, ANALYST, input), first);
    assert.deepEqual([count(db, "kernel_attribution"), count(db, "kernel_run")], [1, runs]);
    const other = await explain(service, { ...ANALYST, userId: "someone_else" }, input).catch(
      (error) => error,
    );
    assert.equal((other as KernelRequestError).status, 404);
    assert.deepEqual(
      await explain(service, ANALYST, { run_id: first.run_id }),
      first,
      "its handle alone reopens it",
    );
    assert.deepEqual(await explain(service, ANALYST, { run_id: first.run_id, top_n: 1 }), first);
    const again = await explain(service, ANALYST, {
      run_id: first.run_id,
      dimensions: ["org_name"],
    });
    assert.equal(again.base_run_id, card.run_id);
    assert.notEqual(again.run_id, first.run_id);

    const members = db
      .prepare("SELECT dimension, run_id FROM kernel_attribution_run WHERE attribution_id = ?")
      .all(first.run_id) as { dimension: string | null; run_id: string }[];
    // The ungrouped query already is the overall result of this measure.
    assert.deepEqual(
      members.filter((m) => !m.dimension).map((m) => m.run_id),
      [card.run_id],
    );
    assert.deepEqual(members.flatMap((m) => m.dimension ?? []).sort(), ["job_level", "org_name"]);
    // The runs of its dimensions expired first; the card's lease still holds them.
    const grouped = members.filter((m) => m.dimension).map((m) => m.run_id);
    db.prepare(
      "UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z' WHERE id IN (SELECT value FROM json_each(?))",
    ).run(JSON.stringify(grouped));
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(await explain(service, ANALYST, { run_id: first.run_id }), first);

    db.prepare("UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z'").run();
    await assert.rejects(
      explain(service, ANALYST, { run_id: first.run_id }),
      (error: unknown) => error instanceof KernelRequestError && error.status === 404,
    );
    new KernelStore(db).purgeExpiredRuns();
    assert.deepEqual(
      ["kernel_attribution", "kernel_attribution_run", "kernel_run"].map((t) => count(db, t)),
      [0, 0, 0],
    );
  }));

test("a dimension whose domain is revoked leaves alone; the card's own revocation refuses it all", () =>
  withPeople(async ({ service, db }) => {
    const card = await query(service, ANALYST, { metrics: [{ inline: single }], clock: "2026-11" });
    const attribution = await explain(service, ANALYST, {
      run_id: card.run_id,
      dimensions: ["perf_rating", "org_name"],
    });
    const demoted: Principal = { ...ANALYST, packIds: [PACK_IDS.standard] };
    const left = await service.cards.openAttribution(demoted, attribution.run_id);
    assert.deepEqual(
      left.dimensions,
      attribution.dimensions.filter((d) => d.key === "org_name"),
    );
    assert.equal(left.redacted_dimensions, 1);
    assert.doesNotMatch(JSON.stringify(left), /perf_rating|绩效/);
    // A conversation may have written about what is gone, so there it is refused as a whole.
    const { resolveCard } = await service.cards.agentContext(demoted);
    await assert.rejects(resolveCard(attribution.run_id), forbidden);

    db.prepare(REVOKE_RUN).run(card.run_id);
    await assert.rejects(service.cards.openAttribution(ANALYST, attribution.run_id), forbidden);
  }));

test("an attribution belongs to its session: shown, read back, retained and locked with it", () =>
  withPeople(async ({ service, db }) => {
    const card = await query(service, ANALYST, { metrics: [{ inline: single }], clock: "2026-11" });
    let handle = "";
    const script = scripted([
      () => [call("query", { from: card.run_id })],
      () => [call("explain", { run_id: card.run_id, dimensions: ["perf_rating", "org_name"] })],
      (request) => {
        const seen = JSON.parse(lastToolResult(request)) as Record<string, unknown>;
        handle = String(seen.run_id);
        return [say("主要来自第一大组织。")];
      },
      ({ messages }) => {
        assert.ok(messages.some((m) => m.role === "tool" && m.content.includes(handle)));
        return [say("好的。")];
      },
    ]);
    const agent = agentFor(service, db, script.provider);
    const events = await converse(agent, ANALYST, { message: "人数由什么构成" });
    const shown = [
      [card.run_id, undefined],
      [handle, card.run_id],
    ];
    assert.deepEqual(
      ofType(events, "card_ref").map((c) => [c.run_id, c.base_run_id]),
      shown,
    );
    const session_id = sessionOf(events);
    const turn = (await agent.getSession(ANALYST, session_id))!.turns[1]!;
    assert.deepEqual(
      turn.cards!.map((c) => [c.run_id, c.base_run_id]),
      shown,
    );
    assert.deepEqual(
      turn.followups!.map((f) => [f.kind, f.run_id, f.kind === "group_by" && f.group_by]),
      [
        ["group_by", card.run_id, ["perf_rating"]],
        ["group_by", card.run_id, ["org_name"]],
      ],
      "an attribution leads on to the card it explains",
    );

    // The turn outlives every lease, and holds all runs of its attribution with it.
    db.prepare("UPDATE kernel_run SET expires_at='2000-01-01T00:00:00.000Z'").run();
    new KernelStore(db).purgeExpiredRuns();
    assert.equal((await agent.getSession(ANALYST, session_id))!.locked, undefined);
    await converse(agent, ANALYST, { session_id, message: "继续" });

    // Losing one dimension's run locks the whole session, prose included.
    const { run_id } = db
      .prepare(
        "SELECT run_id FROM kernel_attribution_run WHERE attribution_id = ? AND dimension = 'perf_rating'",
      )
      .get(handle) as { run_id: string };
    db.prepare(REVOKE_RUN).run(run_id);
    const hidden = (await agent.getSession(ANALYST, session_id))!;
    assert.deepEqual([hidden.locked, hidden.turns], [true, []]);

    await agent.deleteSession(ANALYST, session_id);
    new KernelStore(db).purgeExpiredRuns();
    assert.equal(count(db, "kernel_attribution"), 0);
  }));

test(
  "automatic attribution puts categories before a displayed numeric key",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const card = await query(service, localAdmin, {
        metrics: ["active_headcount"],
        group_by: ["age"],
      });
      const whole = await explain(service, localAdmin, { run_id: card.run_id });
      assert.equal(whole.dimensions.length, 8);
      assert.ok(whole.unexplored.some((d) => d.key === "age"));
      const byAge = await explain(service, localAdmin, {
        run_id: card.run_id,
        dimensions: ["age"],
      });
      assert.equal(byAge.dimensions[0]?.key, "age");
    }),
);

test(
  "the demo turnover rate splits into rates and mix that sum to its value and its change",
  { skip: !HAS_DEMO_DATA && `missing ${DEMO_DATA_DIR}` },
  () =>
    withDemoService(async ({ service }) => {
      const overall = { metrics: ["ytd_voluntary_turnover_rate"], group_by: [] };
      const card = await query(service, localAdmin, overall);
      const whole = await explain(service, localAdmin, { run_id: card.run_id });
      assert.equal(whole.current_total, card.rows[0]!.voluntary_turnover_rate!.value);
      assert.equal(whole.trust_badge, "certified");
      assert.equal(whole.dimensions.length, 8);
      assert.ok(whole.unexplored.length > 0);
      const compared = await query(service, localAdmin, { ...overall, compare_to: "yoy" });
      const change = await explain(service, localAdmin, { run_id: compared.run_id });
      close(change.delta!, compared.comparison!.deltas[0]!.diff);
      for (const [attribution, total] of [
        [whole, whole.current_total],
        [change, change.delta!],
      ] as const)
        for (const { key } of attribution.dimensions) {
          const all = await explain(service, localAdmin, {
            run_id: attribution.base_run_id,
            dimensions: [key],
          });
          const dimension = split(all, key);
          assert.equal(dimension.conservation, "ratio_bennet", key);
          close(sum(dimension), total);
          if (attribution.mode === "change")
            for (const s of dimension.slices)
              close(s.rate_effect! + s.mix_effect!, s.contribution!);
        }
      for (const { dimensions } of [whole, change]) {
        const signals = dimensions.map((d) => (d.status === "explained" ? d.signal! : undefined));
        assert.ok(signals.every((s) => s?.kind === "divergence"));
        const values = signals.map((s) => s!.value);
        assert.deepEqual(
          values,
          values.toSorted((a, b) => b - a),
        );
      }
      const ranked = whole.dimensions.map((d) => d.key);
      assert.equal(ranked[0], "tenure_band", JSON.stringify(ranked));
      assert.ok(ranked.includes("employment_type"));
      assert.ok(Object.keys(byKey(split(change, "gender"))).length >= 2);
    }),
);

test("intrinsic output axes require a single-value filter and never misreport multi-row totals as privacy", () =>
  withPeople(async ({ service }) => {
    const withIntrinsic = {
      title: "按组织在职人数",
      primary_measure: "headcount",
      params: [],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "by_org",
          op: "aggregate",
          from: "base",
          by: ["group_by", "org_name"],
          measures: { headcount: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    };
    const metric = await service.metrics.defineMetric(ANALYST, withIntrinsic);
    assert.ok(metric.ok, JSON.stringify(metric));
    const plain = await service.metrics.defineMetric(ANALYST, single);
    assert.ok(plain.ok, JSON.stringify(plain));

    // Unpinned or multi-value `in` is refused as non-single-total, never as a privacy refusal.
    for (const filters of [
      undefined,
      [{ column: "org_name", op: "in", values: ["Org A", "Org B"] }],
    ]) {
      const card = await query(service, ANALYST, {
        metrics: [metric.metric_id],
        clock: "2026-11",
        ...(filters && { filters }),
      });
      await assert.rejects(explain(service, ANALYST, { run_id: card.run_id }), (error: unknown) => {
        const message = String((error as Error).message);
        assert.match(message, /固有分组维度|不是单一总量/);
        assert.doesNotMatch(message, /隐私/);
        return true;
      });
    }

    // Pinning the intrinsic axis with `eq` or single-value `in` unlocks attribution on remaining dims.
    for (const filter of [
      { column: "org_name", op: "eq", value: "Org A" },
      { column: "org_name", op: "in", values: ["Org A"] },
    ]) {
      const card = await query(service, ANALYST, {
        metrics: [metric.metric_id],
        clock: "2026-11",
        filters: [filter],
      });
      const attr = await explain(service, ANALYST, { run_id: card.run_id });
      assert.ok(!attr.dimensions.some((d) => d.key === "org_name"));
      assert.ok(attr.dimensions.some((d) => d.key === "job_level" && d.status === "explained"));
      close(sum(split(attr, "job_level")), attr.current_total);
    }

    // Mixed view: only the explainable measure is offered and chosen when `measure` is omitted.
    const metrics = [
      { unit_id: metric.metric_id, as: "by_org_hc" },
      { unit_id: plain.metric_id, as: "overall_hc" },
    ];
    const mixed = await query(service, ANALYST, {
      metrics,
      group_by: ["org_name"],
      clock: "2026-11",
    });
    const attr = await explain(service, ANALYST, { run_id: mixed.run_id });
    assert.equal(attr.measure.key, "overall_hc");
    assert.deepEqual(
      attr.measures.map((m) => m.key),
      ["overall_hc"],
    );
    await assert.rejects(
      explain(service, ANALYST, { run_id: mixed.run_id, measure: "by_org_hc" }),
      /固有分组维度|不是单一总量/,
    );

    // A benchmark removes the extra job levels but still aligns both measures by organization.
    const byLevel = await query(service, ANALYST, {
      metrics,
      group_by: ["org_name", "job_level"],
      filters: [{ column: "org_name", value: "Org A" }],
      clock: "2026-11",
    });
    assert.ok(byLevel.rows.length > 1);
    const org = mixed.rows.find((row) => row.org_name!.value === "Org A")!;
    for (const key of ["by_org_hc", "overall_hc"])
      assert.deepEqual(byLevel.overall_row?.[key], org[key]);
  }));
