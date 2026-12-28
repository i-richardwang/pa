import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  agentHandoff,
  explainableMeasures,
  columnDefinition,
  type CrystalBoxPayload,
  PROTECTED_REASON,
} from "@pa/kernel/protocol";
import { localAdmin } from "../src/core/auth.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { formatAttributionForAgent } from "../src/kernel/agent_format.ts";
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

const sum = (d: Explained) =>
  d.slices.reduce((total, s) => total + ("deviation" in s ? s.deviation : s.contribution), 0);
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
      assert.equal(dimension.kind, "additive_structure");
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
      current: "本组数值",
      reference: "对照数值",
      contribution: "整体贡献",
      share: "占总变化",
    });
    assert.deepEqual(
      read.dimensions.map((d) => [d.slices.length, d.total_slices, d.truncated]),
      change.dimensions.map((d) => {
        const { slices } = split(change, d.key);
        return [1, slices.length, slices.length > 1];
      }),
    );
    assert.ok(change.available_dimensions.length > 2);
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
    assert.equal(chosen.dimensions[0]?.status, "unconserved");
    assert.deepEqual(formatAttributionForAgent(chosen).unconserved, chosen.dimensions);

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
    const onDemand = await explain(service, ANALYST, {
      run_id: card.run_id,
      dimensions: ["org_name"],
    });
    assert.ok(onDemand.available_dimensions.some((d) => d.key === "perf_rating"));
    const reopened = await service.cards.openAttribution(demoted, onDemand.run_id);
    assert.doesNotMatch(JSON.stringify(reopened), /perf_rating|绩效/);
    assert.equal(reopened.redacted_dimensions, 1);
    const narrowed = await service.cards.getCrystalPayload(demoted, card.run_id);
    assert.equal(
      narrowed.columns.find((c) => c.attribution)?.attribution?.default_dimension,
      card.columns.find((c) => c.attribution)?.attribution?.default_dimension,
    );
    await assert.rejects(
      service.attributions.explain(demoted, { run_id: attribution.run_id }, { channel: "agent" }),
      forbidden,
    );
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
      assert.ok(whole.dimensions.length > 8);
      assert.equal(whole.scanned, true);
      assert.equal(whole.available_dimensions[0]?.key, "age");
      assert.ok(!whole.dimensions.some((d) => d.key === "age"));
      for (const key of ["job_level_band", "job_family_name"])
        assert.ok(whole.dimensions.some((d) => d.key === key));
      const byAge = await explain(service, localAdmin, {
        run_id: card.run_id,
        dimensions: ["age"],
      });
      assert.equal(byAge.scanned, undefined);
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
      assert.ok(whole.dimensions.length > 8);
      assert.ok(whole.available_dimensions.length > whole.dimensions.length);
      const compared = await query(service, localAdmin, { ...overall, compare_to: "yoy" });
      const change = await explain(service, localAdmin, { run_id: compared.run_id });
      close(change.delta!, compared.comparison!.deltas[0]!.diff);
      const deviation = split(whole, "gender"),
        move = split(change, "gender");
      assert.equal(deviation.kind, "weighted_deviation");
      assert.ok(move.kind === "weighted_change");
      close(sum(deviation), 0);
      close(sum(move), change.delta!);
      close(move.rate_effect_total + move.mix_effect_total, change.delta!);
      assert.equal(move.denominator_title, "月均在职人数");
      const formatted = formatAttributionForAgent(change, { top_n: 1 });
      const compact = formatted.dimensions.find((d) => d.key === "gender");
      assert.ok(compact?.kind === "weighted_change");
      assert.equal(compact.slices.length, 1);
      assert.equal(compact.total_slices, move.slices.length);
      assert.equal(compact.rate_effect_total, move.rate_effect_total);
      assert.equal(compact.mix_effect_total, move.mix_effect_total);
      assert.equal(compact.midpoint, move.midpoint);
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

    // The mixed view has no disclosed whole for either measure.
    const metrics = [
      { unit_id: metric.metric_id, as: "by_org_hc" },
      { unit_id: plain.metric_id, as: "overall_hc" },
    ];
    const mixed = await query(service, ANALYST, {
      metrics,
      group_by: ["org_name"],
      clock: "2026-11",
    });
    assert.equal(mixed.overall_row, undefined);
    await assert.rejects(
      explain(service, ANALYST, { run_id: mixed.run_id, measure: "overall_hc" }),
      /未披露|不是单一总量/,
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

test("a broader grant still explains the original effective organization on both sides", () =>
  withPeople(async ({ service, db }) => {
    const limited = { ...ANALYST, orgScope: PRINCIPALS.analystA.orgScope };
    const card = await query(service, limited, {
      metrics: [{ inline: single }],
      clock: "2026-11",
      compare_to: "mom",
    });
    const input = { run_id: card.run_id, dimensions: ["job_level"] };
    const result = await explain(service, ANALYST, input);
    assert.equal(result.current_total, card.rows[0]!.headcount!.value);
    assert.equal(result.delta, card.comparison!.deltas[0]?.diff);
    assert.equal(result.dimensions.length, 1);
    assert.equal(result.comparison_kind, "time");
    assert.equal(result.scope_changed, true);
    const store = new KernelStore(db);
    const { members, findings } = store.getAttribution(ANALYST, result.run_id);
    assert.ok(!("scope_changed" in findings));
    assert.ok(!("scope_changed" in card));
    assert.equal(
      (await service.cards.openAttribution(limited, result.run_id)).scope_changed,
      undefined,
    );
    const initial = store.getRun(ANALYST, card.run_id);
    assert.equal(members.length, 4);
    for (const m of members) {
      const run = store.getAttributionRun(ANALYST, m.run_id);
      assert.deepEqual(run.viewer.org_clauses, initial.viewer.org_clauses);
      if (m.dimension) assert.equal(run.values.overall_row, undefined);
    }
    assert.equal(store.recordAttribution(initial, findings, members.toReversed()), result.run_id);
    db.prepare("UPDATE kernel_attribution SET attribution_json=? WHERE id=?").run(
      JSON.stringify(findings),
      result.run_id,
    );
    await assert.rejects(
      service.cards.openAttribution(ANALYST, result.run_id),
      /已过期，请重新拆解/,
    );
  }));

test("a grouped card must have a readable and matching whole", () =>
  withPeople(async ({ service, db }) => {
    const card = await query(service, ANALYST, {
      metrics: [{ inline: single }],
      clock: "2026-11",
      group_by: ["org_name"],
      limit: 1,
    });
    assert.ok(card.overall_row);
    const result = await explain(service, ANALYST, {
      run_id: card.run_id,
      dimensions: ["org_name"],
    });
    assert.match(result.scope_note!, /全部分组/);
    assert.equal(result.current_total, card.overall_row.headcount!.value);
    assert.ok(split(result, "org_name").slices.length > 1);
    db.prepare(
      "UPDATE kernel_run SET values_json=json_set(values_json,'$.overall_row.headcount.value',999) WHERE id=?",
    ).run(card.run_id);
    await assert.rejects(
      explain(service, ANALYST, { run_id: card.run_id }),
      /重算整体与原卡数值不一致/,
    );
    db.prepare(
      "UPDATE kernel_run SET values_json=json_remove(values_json,'$.overall_row') WHERE id=?",
    ).run(card.run_id);
    await assert.rejects(explain(service, ANALYST, { run_id: card.run_id }), /未披露/);
  }));

test("the agent sees both signs, explicit nulls and uncut totals", () =>
  withPeople(async ({ service }) => {
    const card = await query(service, ANALYST, {
      metrics: [{ inline: single }],
      clock: "2026-11",
      compare_to: "mom",
    });
    const data = await explain(service, ANALYST, { run_id: card.run_id, dimensions: ["org_name"] });
    const result = formatAttributionForAgent(
      {
        ...data,
        dimensions: [
          {
            key: "org",
            title: "组织",
            kind: "additive_change",
            status: "explained",
            positive_total: 19,
            negative_total: -1,
            slices: [10, 9, -1].map((n) => ({
              key: String(n),
              status: n > 0 ? "new" : "vanished",
              current: n > 0 ? n : null,
              reference: n > 0 ? null : 1,
              contribution: n,
              share: null,
            })),
          },
        ],
      },
      { top_n: 2 },
    );
    const d = result.dimensions[0]!;
    assert.ok(d.kind === "additive_change");
    assert.deepEqual(
      d.slices.map((s) => s.key),
      ["10", "-1"],
    );
    assert.deepEqual(
      d.slices.map((s) => s.status_label),
      ["新增", "消失"],
    );
    assert.equal(d.total_slices, 3);
    assert.equal(d.positive_total, 19);
    assert.equal(d.slices[1]!.current, null);
    assert.equal(d.slices[0]!.share, null);
  }));

test(
  "the checked demo graph determines entry and family independently of the figures",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      for (const [metric, kind] of [
        ["avg_age", "weighted_ratio"],
        ["avg_tenure_years", "weighted_ratio"],
        ["monthly_net_change", "additive_signed"],
        ["headcount_plan_gap", "additive_signed"],
        ["ytd_avg_headcount", "additive"],
        ["active_headcount", "additive"],
        ["headcount_share", undefined],
      ] as const) {
        const card = await query(service, localAdmin, {
          metrics: [metric],
          group_by: ["organization_name"],
        });
        assert.equal(
          card.columns.find((c) => c.role === "measure")?.attribution?.kind,
          kind,
          metric,
        );
        assert.equal(explainableMeasures(card).length, kind && kind !== "additive" ? 1 : 0, metric);
        if (!kind) {
          await assert.rejects(explain(service, localAdmin, { run_id: card.run_id }), /不支持归因/);
          continue;
        }
        const data = await explain(service, localAdmin, {
          run_id: card.run_id,
          dimensions: ["organization_name"],
        });
        assert.equal(data.available_dimensions[0]?.key, "organization_name");
        const d = split(data, "organization_name");
        assert.equal(
          d.kind,
          kind === "weighted_ratio" ? "weighted_deviation" : "additive_structure",
          metric,
        );
        if (d.kind === "weighted_deviation") assert.match(d.denominator_title, /有.+记录数/);
      }
    }),
);

test(
  "strictly anonymous survey ratios use the named denominator and cannot bypass a limited card",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const metrics = ["q12_q01_favorability"];
      const dimensions = ["organization_name"];
      const card = await query(service, localAdmin, { metrics, group_by: [] });
      const data = await explain(service, localAdmin, { run_id: card.run_id, dimensions });
      const groups = split(data, dimensions[0]!);
      assert.ok(groups.kind === "weighted_deviation");
      assert.equal(groups.denominator_title, "Q01 有效答卷数");
      const limited = await query(service, localAdmin, { metrics, group_by: dimensions, limit: 2 });
      assert.equal(limited.overall_row, undefined);
      assert.deepEqual(explainableMeasures(limited), []);
      const runs = count(db, "kernel_run");
      await assert.rejects(
        explain(service, localAdmin, { run_id: limited.run_id, dimensions }),
        /未披露/,
      );
      assert.equal(count(db, "kernel_run"), runs);
    }),
);

test("an ungrouped card keeps unsuppressed measures explainable when a sibling measure is suppressed", () =>
  withKernel(async ({ service }) => {
    const mixed = {
      title: "人数与高职级人数",
      primary_measure: "headcount",
      params: [],
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "base",
          by: ["group_by"],
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
            tiny: {
              op: "count_distinct",
              column: "employee_id",
              where: "job_level = 'P9'",
              title: "极少人数",
            },
          },
        },
      ],
    };
    const card = await query(service, ANALYST, { metrics: [{ inline: mixed }], clock: "2026-11" });
    assert.equal(card.rows[0]!.headcount?.suppressed, undefined);
    assert.equal(card.rows[0]!.tiny?.suppressed, true);
    assert.equal(card.columns.find((c) => c.key === "headcount")?.attribution?.kind, "additive");
    assert.equal(card.columns.find((c) => c.key === "tiny")?.attribution, undefined);
    const data = await explain(service, ANALYST, {
      run_id: card.run_id,
      measure: "headcount",
      dimensions: ["org_name"],
    });
    assert.equal(data.measure.key, "headcount");
    close(sum(split(data, "org_name")), data.current_total);
  }));

test("a single ranked organization does not disclose a whole for a dynamic sibling", () =>
  withPeople(async ({ service }) => {
    const constant = {
      title: "常数均值",
      params: [],
      steps: [
        single.steps[0],
        { id: "constant", op: "derive", from: "base", cols: { one: { expr: "1", title: "常数" } } },
        {
          id: "average",
          op: "aggregate",
          from: "constant",
          by: ["group_by"],
          measures: { mean: { op: "avg", column: "one", title: "均值" } },
        },
      ],
    };
    const card = await query(service, ANALYST, {
      metrics: ["headcount_by_org", { inline: constant }],
      clock: "2026-11",
      sort: "-headcount",
      limit: 1,
    });
    assert.equal(card.rows.length, 1);
    assert.equal(card.rows[0]!.mean?.value, 1);
    assert.equal(card.overall_row, undefined);
    assert.ok(!card.columns.some((c) => c.attribution));
    await assert.rejects(
      explain(service, ANALYST, { run_id: card.run_id, measure: "mean" }),
      /不是单一总量|未披露/,
    );
  }));

test("fixed groups and forwarded groups survive companion edits through renamed calls", () =>
  withPeople(async ({ service }) => {
    const inner = await service.metrics.defineMetric(ANALYST, {
      title: "按组织统计职级占比",
      params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
      steps: [
        single.steps[0],
        {
          id: "part",
          op: "aggregate",
          from: "base",
          by: ["org_name", "group_by"],
          measures: {
            fraction: {
              op: "safe_ratio",
              title: "职级占比",
              numerator: { op: "count", column: "employee_id", where: "job_level = param(level)" },
              denominator: { op: "count", column: "employee_id" },
            },
          },
        },
        {
          id: "keep",
          op: "select",
          from: "part",
          cols: ["group_by", "org_name", "fraction as rate"],
        },
      ],
    });
    assert.ok(inner.ok, JSON.stringify(inner));
    const card = await query(service, ANALYST, {
      metrics: [
        {
          inline: {
            title: "职级构成",
            params: [],
            steps: [
              {
                id: "nested",
                op: "call",
                unit_id: inner.metric_id,
                version: "1",
                args: { level: "P6" },
                group_by: "group_by",
              },
              {
                id: "keep",
                op: "select",
                from: "nested",
                cols: ["group_by", "org_name", "rate as renamed"],
              },
            ],
          },
        },
      ],
      clock: "2026-11",
      filters: [{ column: "org_name", value: "Org A" }],
    });
    const attribution = await explain(service, ANALYST, {
      run_id: card.run_id,
      dimensions: ["job_level"],
    });
    assert.equal(attribution.measure.key, "renamed");
    assert.equal(attribution.current_total, card.rows[0]!.renamed!.value);
    assert.equal(split(attribution, "job_level").kind, "weighted_deviation");
    assert.deepEqual(await service.cards.openAttribution(ANALYST, attribution.run_id), attribution);
  }));

test("run comparisons classify verified clocks, populations and mixed changes independently", () =>
  withPeople(async ({ service, db }) => {
    const source = { metrics: [{ inline: single }], clock: "2026-11" };
    const original = await query(service, ANALYST, source);
    const filters = [{ column: "department_id", value: "D10" }];
    for (const [changes, kind, label] of [
      [{ clock: "2026-10" }, "time", "时点对比"],
      [{ filters }, "group", "群体差异"],
      [{ filters, clock: "2026-10" }, "run", "两次运行对比"],
      [{}, "run", "两次运行对比"],
    ] as const) {
      const other = await query(service, ANALYST, { ...source, ...changes });
      const card = await query(service, ANALYST, {
        from: original.run_id,
        compare_to: other.run_id,
      });
      const target = card.columns.find((c) => c.attribution)?.attribution;
      assert.ok(
        target,
        JSON.stringify({ changes, columns: card.columns, comparison: card.comparison }),
      );
      if ("filters" in changes) assert.notEqual(target.default_dimension, "department_id");
      const opened = await service.cards.getCrystalPayload(ANALYST, card.run_id);
      assert.deepEqual(opened.columns, card.columns);
      const data = await explain(service, ANALYST, {
        run_id: card.run_id,
        dimensions: [target.default_dimension],
      });
      assert.equal(data.comparison_kind, kind);
      assert.equal(data.comparison_label, label);
      assert.ok(data.current_label.includes("2026-11"));
      assert.ok(data.reference_label?.includes(other.meta.clock_points[0]!));
      if ("filters" in changes) {
        assert.ok(!data.available_dimensions.some((d) => d.key === "department_id"));
        assert.match(data.scope!.join(" "), /对照.*D10/);
      }
      if (other.run_id === original.run_id) {
        const store = new KernelStore(db);
        const { members, findings } = store.getAttribution(ANALYST, data.run_id);
        assert.equal(members.length, 2);
        assert.equal(
          store.recordAttribution(store.getRun(ANALYST, card.run_id), findings, [
            ...members,
            ...members,
          ]),
          data.run_id,
        );
      }
    }
  }));

test("a singleton membership and equality select the same population across months", () =>
  withPeople(async ({ service }) => {
    const base = { metrics: [{ inline: single }] };
    const eq = { column: "org_name", op: "eq", value: "Org A" };
    const previous = await query(service, ANALYST, { ...base, clock: "2026-10", filters: [eq] });
    for (const values of [["Org A"], ["Org A", "Org A"]]) {
      const card = await query(service, ANALYST, {
        ...base,
        clock: "2026-11",
        filters: [{ column: eq.column, op: "in", values }, ...(values.length > 1 ? [eq] : [])],
        compare_to: previous.run_id,
      });
      const result = await explain(service, ANALYST, {
        run_id: card.run_id,
        dimensions: ["job_level"],
      });
      assert.equal(result.comparison_kind, "time");
    }
  }));

test(
  "a comparison follows the formal measure pair through aliases on both sides",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      for (const metric of [
        { unit_id: "avg_age" },
        { unit_id: "new_hire_90d_attrition", params: { hire_year: 2026 } },
      ]) {
        const previous = await query(service, localAdmin, {
          metrics: [{ ...metric, as: "before" }],
          clock: "2026-10",
        });
        const card = await query(service, localAdmin, {
          metrics: [{ ...metric, as: "after" }],
          clock: "2026-11",
          compare_to: previous.run_id,
        });
        assert.equal(card.comparison?.kind, "run");
        assert.equal(card.comparison?.measure_pairs[0]?.reference.key, "before");
        const [target] = explainableMeasures(card);
        assert.equal(target?.key, "after");
        const axis = target!.attribution!.default_dimension;
        const result = await explain(service, localAdmin, {
          run_id: card.run_id,
          measure: "after",
          dimensions: [axis],
        });
        assert.equal(result.comparison_kind, "time");
        assert.equal(result.current_total, card.rows[0]!.after!.value);
        assert.equal(result.reference_total, previous.rows[0]!.before!.value);
        assert.equal(split(result, axis).kind, "weighted_change");
        close(sum(split(result, axis)), result.delta!);
        if (metric.params) {
          assert.match(result.scope!.join(" "), /当前.*2026.*93 条.*对照.*2026.*124 条/);
        }
        assert.deepEqual(await service.cards.openAttribution(localAdmin, result.run_id), result);
      }
    }),
);

test(
  "all certified Demo measures reconcile November comparisons and tenure reconciles every month on every axis",
  { skip: !HAS_DEMO_DATA, timeout: 120_000 },
  () =>
    withDemoService(async ({ service }) => {
      const { units } = await service.publications.snapshot();
      assert.equal(units.length, 31);
      const compare = async (id: string, clock: string) => {
        const card = await query(service, localAdmin, { metrics: [id], clock, compare_to: "mom" });
        if (id === "headcount_share") {
          assert.equal(
            card.columns.find((c) => c.attribution),
            undefined,
          );
          await assert.rejects(
            explain(service, localAdmin, { run_id: card.run_id }),
            /未披露|不支持/,
          );
          return;
        }
        const dimensions =
          id === "avg_tenure_years"
            ? card.controls!.dimensions.filter((d) => d.groupable).map((d) => d.key)
            : ["organization_name"];
        const data = await explain(service, localAdmin, { run_id: card.run_id, dimensions });
        assert.equal(data.mode, "change");
        assert.equal(data.comparison_kind, "time");
        assert.equal(data.dimensions.length, dimensions.length);
        for (const { key } of data.dimensions) {
          const d = split(data, key);
          close(sum(d), data.delta);
          if (d.kind === "weighted_change")
            close(d.rate_effect_total + d.mix_effect_total, data.delta);
        }
        return data.dimensions.length;
      };
      let tenure = 0;
      for (const { id } of units) {
        const size = await compare(id, "2026-11");
        if (id === "avg_tenure_years") tenure += size!;
      }
      for (let i = 1; i < 12; i++) {
        const clock = new Date(Date.UTC(2026, 10 - i, 1)).toISOString().slice(0, 7);
        const size = await compare("avg_tenure_years", clock);
        assert.equal(size, 14);
        tenure += size;
      }
      assert.equal(tenure, 168);
    }),
);

test(
  "Demo shortcuts require the same effective scope on both sides while old results stay readable",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const orgScope = { kind: "scoped" as const, organizations: ["产品与技术事业部"] };
      const limited = { ...localAdmin, orgScope };
      const base = { metrics: ["active_headcount"], clock: "2026-11" };
      const card = await query(service, limited, base);
      assert.equal(card.rows[0]?.active_headcount?.value, 1078);
      const ask = { run_id: card.run_id, dimensions: ["job_level_band"] };
      const old = await explain(service, limited, ask);
      assert.equal(old.scope_changed, undefined);
      const filters = [{ column: "job_level_band", op: "eq", value: "初级" }];
      const shortcut = { run_id: card.run_id, filters, require_same_org_scope: true };
      const subset = await service.queries.rerunCard(limited, shortcut);
      assert.ok(subset.ok);
      assert.equal(subset.payload.rows[0]?.active_headcount?.value, 273);
      const back = { ...shortcut, run_id: subset.payload.run_id, filters: [] };
      const restored = await service.queries.rerunCard(limited, back);
      assert.ok(restored.ok);
      assert.equal(restored.payload.rows[0]?.active_headcount?.value, 1078);

      const changed = /当前账号的组织权限已变化，请先重新查询主卡后再继续探索/;
      for (const input of [shortcut, back, { ...shortcut, group_by: ask.dimensions }])
        await assert.rejects(service.queries.rerunCard(localAdmin, input), changed);
      const ordinary = await service.queries.rerunCard(localAdmin, {
        run_id: card.run_id,
        filters,
      });
      assert.ok(ordinary.ok);
      assert.equal(ordinary.payload.rows[0]?.active_headcount?.value, 580);
      const fresh = await explain(service, localAdmin, ask);
      assert.equal(fresh.scope_changed, true);
      assert.ok(!("scope_changed" in formatAttributionForAgent(fresh)));
      const level = split(fresh, "job_level_band");
      assert.ok(level.kind === "additive_structure");
      assert.equal(level.slices.find((s) => s.key === "初级")?.contribution, 273);
      assert.deepEqual(await service.cards.openAttribution(localAdmin, old.run_id), fresh);

      const compared = await query(service, localAdmin, { ...base, compare_to: card.run_id });
      assert.equal(compared.view_spec.org_scope, undefined);
      const difference = await explain(service, localAdmin, { ...ask, run_id: compared.run_id });
      assert.equal(difference.comparison_kind, "group");
      assert.match(difference.reference_label!, /产品与技术事业部/);
      assert.match(difference.scope!.join(" "), /当前.*全部授权组织.*对照.*产品与技术事业部/);
      assert.deepEqual(
        await service.cards.openAttribution(localAdmin, difference.run_id),
        difference,
      );
      const peer = await query(service, limited, {
        ...base,
        org_scope: [orgScope],
        compare_to: { org_scope: null },
      });
      const other = await explain(service, localAdmin, { ...ask, run_id: peer.run_id });
      assert.equal(other.scope_changed, true);
      await assert.rejects(
        service.queries.rerunCard(localAdmin, { ...shortcut, run_id: peer.run_id }),
        changed,
      );
      const pinned = await query(service, limited, {
        ...base,
        org_scope: [orgScope],
        compare_to: "yoy",
      });
      const unchanged = await explain(service, localAdmin, { ...ask, run_id: pinned.run_id });
      assert.equal(unchanged.scope_changed, undefined);
      const kept = await service.queries.rerunCard(localAdmin, {
        ...shortcut,
        run_id: pinned.run_id,
      });
      assert.ok(kept.ok);
      assert.equal(kept.payload.rows[0]?.active_headcount?.value, 273);
      for (const edit of [
        { org_scope: null },
        { compare_to: { org_scope: null } },
        { compare_to: ordinary.payload.run_id },
      ])
        await assert.rejects(
          service.queries.rerunCard(localAdmin, { ...shortcut, run_id: pinned.run_id, ...edit }),
          changed,
        );
      await assert.rejects(
        service.queries.rerunCard(localAdmin, {
          ...shortcut,
          run_id: ordinary.payload.run_id,
          org_scope: [orgScope],
        }),
        changed,
      );

      const invalid = await query(
        service,
        {
          ...limited,
          orgScope: { ...orgScope, organizations: [...orgScope.organizations, "已失效的组织"] },
        },
        base,
      );
      const unknown = await query(service, localAdmin, { ...base, compare_to: invalid.run_id });
      const result = await explain(service, localAdmin, { ...ask, run_id: unknown.run_id });
      assert.equal(result.comparison_kind, "group");
      assert.equal(result.scope_changed, true);
      assert.match(result.scope!.join(" "), /当前.*全部授权组织.*对照.*原运行的受限组织/);
      assert.match(result.reference_label!, /原运行的受限组织/);
      assert.doesNotMatch(JSON.stringify(result), /已失效/);
    }),
);

test(
  "Demo measures use their own dimensions and share only legal axes when switching",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const filters = [
        { column: "organization_name", value: "产品与技术事业部" },
        { column: "department_name", value: "工程研发" },
      ];
      const card = await query(service, localAdmin, {
        metrics: ["avg_age", "headcount_plan_gap"],
        clock: "2026-11",
        filters,
      });
      const targets = explainableMeasures(card);
      assert.equal(targets.length, 2);
      const [age, gap] = targets;
      assert.notEqual(age!.attribution!.default_dimension, gap!.attribution!.default_dimension);
      for (const c of targets) {
        const key = c.attribution!.default_dimension;
        const a = await explain(service, localAdmin, {
          run_id: card.run_id,
          measure: c.key,
          dimensions: [key],
        });
        assert.equal(a.measures.length, 2);
        assert.equal(a.measure.default_dimension, key);
        assert.equal(a.dimensions[0]?.status, "explained");
        assert.equal(a.available_dimensions[0]?.key, key);
        if (c === age) assert.equal(a.available_dimensions[0]?.also_for, undefined);
        else assert.deepEqual(a.available_dimensions[0]?.also_for, [age!.key]);
      }
      const pinned = await query(service, localAdmin, {
        metrics: ["avg_age", "headcount_plan_gap"],
        clock: "2026-11",
        filters: [
          ...filters,
          {
            column: "legal_entity_name",
            value: (
              await query(service, localAdmin, {
                metrics: ["avg_age"],
                clock: "2026-11",
                filters,
                group_by: ["legal_entity_name"],
              })
            ).rows[0]!.legal_entity_name!.value,
          },
        ],
      });
      assert.deepEqual(
        explainableMeasures(pinned).map((c) => c.key),
        ["avg_age"],
      );
    }),
);

test(
  "Demo explanations retain observation exclusions, withhold degenerate calls and reject scaled overlap",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const cohort = await query(service, localAdmin, {
        metrics: [{ unit_id: "new_hire_90d_attrition", params: { hire_year: 2026 } }],
        clock: "2026-11",
        compare_to: "mom",
      });
      const result = await explain(service, localAdmin, {
        run_id: cohort.run_id,
        dimensions: ["organization_name"],
      });
      assert.match(result.scope!.join(" "), /当前.*90 天.*93 条.*对照.*124 条/);
      assert.deepEqual(formatAttributionForAgent(result).scope, result.scope);
      assert.deepEqual(await service.cards.openAttribution(localAdmin, result.run_id), result);
      const derived = await service.metrics.defineMetric(localAdmin, {
        title: "在职记录数",
        based_on: { unit_id: "active_headcount" },
        params: [],
        steps: [
          { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
          {
            id: "total",
            op: "aggregate",
            from: "base",
            by: ["group_by"],
            measures: {
              active_headcount: {
                op: "count",
                column: "employee_id",
                title: "在职人数",
                quantity: "stock",
              },
            },
          },
        ],
      });
      assert.ok(derived.ok, JSON.stringify(derived));
      const original = await query(service, localAdmin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
      });
      for (const compare_to of ["baseline", original.run_id]) {
        const card = await query(service, localAdmin, {
          metrics: [derived.metric_id],
          clock: "2026-11",
          compare_to,
        });
        const data = await explain(service, localAdmin, {
          run_id: card.run_id,
          dimensions: ["organization_name"],
        });
        assert.equal(data.comparison_kind, "caliber");
        assert.match(data.current_label, /2026-11/);
        assert.match(data.reference_label!, /2026-11/);
      }
      const inline = async (steps: object[]) =>
        query(service, localAdmin, {
          metrics: [{ inline: { title: "拆解测试", params: [], steps } }],
          clock: "2026-11",
        });
      const wrapped = await inline([
        { id: "share", op: "call", unit_id: "headcount_share", version: "1", group_by: "group_by" },
        {
          id: "out",
          op: "select",
          from: "share",
          cols: ["group_by", "headcount_share as proportion"],
        },
      ]);
      assert.ok(!wrapped.columns.some((c) => c.attribution));
      await assert.rejects(explain(service, localAdmin, { run_id: wrapped.run_id }), /不支持归因/);
      const scaled = await inline([
        { id: "staff", op: "scan", source: "employee_snapshot", time: "at(clock)" },
        {
          id: "orgs",
          op: "aggregate",
          from: "staff",
          by: ["group_by"],
          measures: {
            orgs: { op: "count_distinct", column: "organization_name", title: "组织数" },
          },
        },
        {
          id: "scale",
          op: "derive",
          from: "orgs",
          cols: { small: { expr: "orgs * 0.000000000001", title: "缩放组织数" } },
        },
        { id: "out", op: "select", from: "scale", cols: ["group_by", "small"] },
      ]);
      const data = await explain(service, localAdmin, {
        run_id: scaled.run_id,
        dimensions: ["job_level_band"],
      });
      assert.equal(data.dimensions[0]!.status, "unconserved");
    }),
);
