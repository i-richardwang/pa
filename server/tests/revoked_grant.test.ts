import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { CrystalBoxPayload } from "@pa/kernel";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AgentProposal, WriteChange } from "../src/protocol/index.ts";
import { upsertAccessPack } from "../src/storage/access_packs.ts";
import {
  agentFor,
  call,
  collect,
  converse,
  ofType,
  say,
  scripted,
  sessionOf,
} from "./agent_fixture.ts";
import { HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import {
  filteredHeadcount,
  ORG_A_OCTOBER,
  PACK_IDS,
  PRINCIPALS,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;

function card(result: CardResult): CrystalBoxPayload {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}
async function defined(service: KernelService, principal: Principal, definition: object) {
  const metric = await service.metrics.defineMetric(principal, definition);
  assert.ok(metric.ok, JSON.stringify(metric));
  return metric;
}

test(
  "a card stops naming the metric it derives from once its reader may not read that metric",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const colsOf = (id: string) =>
        service.catalog
          .governance()
          .adminCatalogSources()
          .find((s) => s.id === id)!
          .columns.filter((c) => !c.pii)
          .map((c) => c.name);
      upsertAccessPack(db, "demo_base", {
        name: "demo_base",
        sources: { employee_snapshot: { columns: colsOf("employee_snapshot") } },
      });
      upsertAccessPack(db, "demo_plan", {
        name: "demo_plan",
        sources: { headcount_plan: { columns: colsOf("headcount_plan") } },
      });
      const cleared: Principal = {
        userId: "demo_planner",
        email: "demo_planner@demo.example.test",
        name: "demo_planner",
        role: "user",
        orgScope: { kind: "all" },
        packIds: ["demo_base", "demo_plan"],
      };
      const revoked: Principal = { ...cleared, packIds: ["demo_base"] };
      // Nothing it reads is sensitive; only where it came from is.
      const byOrg = (key: string, measure: object) => [
        { id: "base", op: "scan", source: "employee_snapshot", time: "at(clock)" },
        {
          id: "by_org",
          op: "aggregate",
          from: "base",
          by: ["param(group_by)"],
          measures: { [key]: measure },
        },
      ];
      const params = [
        {
          name: "group_by",
          type: "dimensions",
          title: "分组维度",
          default: ["organization_name"],
        },
      ];
      const { metric_id } = await defined(service, cleared, {
        title: "月末在岗人数",
        based_on: { unit_id: "planned_headcount" },
        steps: byOrg("people", { op: "count_distinct", column: "employee_id", title: "在岗人数" }),
        params,
      });
      const ask = async (principal: Principal, clock = "2026-11", input: object = {}) =>
        card(
          await service.queries.runAlgebraicQuery(principal, {
            metrics: [metric_id],
            clock,
            ...input,
          }),
        );
      // As it reads back from storage, where an absent field is absent and not undefined.
      const shown: CrystalBoxPayload = JSON.parse(JSON.stringify(await ask(cleared)));
      const { run_id } = shown;
      assert.equal(shown.diffs?.[0]?.diff.base.id, "planned_headcount");
      const recipeOf = (principal: Principal, card: string) =>
        service.queries.metricRecipe(principal, { run_id: card, measure: "people" });
      assert.equal((await recipeOf(cleared, run_id)).lineage?.parent_id, "planned_headcount");
      assert.deepEqual(await service.cards.getCrystalPayload(cleared, run_id), shown);

      // The run holds what it computed, and none of what a card says about it.
      const { values_json } = db
        .prepare("SELECT values_json FROM kernel_run WHERE id = ?")
        .get(run_id) as { values_json: string };
      const explaining = ["reading", "diffs", "recipe", "title", "trust_badge"];
      assert.deepEqual(
        Object.keys(JSON.parse(values_json)).filter((field) => explaining.includes(field)),
        [],
      );
      assert.doesNotMatch(values_json, /planned_headcount|计划编制/);

      const first = await ask(revoked);
      const again = await ask(revoked);
      const fresh = await ask(revoked, "2026-10");
      assert.equal(again.run_id, first.run_id);
      assert.notEqual(fresh.run_id, first.run_id);
      const catalog = createKernelToolSurface({ kernel: service })
        .modelToolsFor(revoked)
        .find((t) => t.name === "catalog")!;
      const inspected = await catalog.execute(revoked, { inspect: { run_id, measure: "people" } });
      assert.ok(inspected.ok, JSON.stringify(inspected));
      // Several metrics on one card, one of them derived from what its reader may no longer read.
      const age = await defined(service, cleared, {
        title: "月末在岗平均年龄",
        steps: byOrg("age", { op: "avg", column: "age", title: "平均年龄" }),
        params,
      });
      const several = card(
        await service.queries.runAlgebraicQuery(cleared, {
          metrics: [metric_id, age.metric_id],
          clock: "2026-11",
        }),
      );
      assert.match(JSON.stringify(several.diffs), /planned_headcount/);
      const agent = await service.cards.agentContext(revoked);
      const cards: Record<string, CrystalBoxPayload> = {
        stored: await service.cards.getCrystalPayload(revoked, run_id),
        resolved: (await service.cards.resolveCard(revoked, run_id)).payload,
        several: await service.cards.getCrystalPayload(revoked, several.run_id),
        conversation: (await agent.resolveCard(run_id)).payload as CrystalBoxPayload,
        rerun: card(await service.queries.rerunCard(revoked, { run_id, clock: "2026-10" })),
        compared: await ask(revoked, "2026-11", { compare_to: "mom" }),
        first,
        again,
        fresh,
      };
      for (const [route, payload] of Object.entries(cards)) {
        assert.equal(payload.diffs, undefined, route);
        assert.doesNotMatch(
          JSON.stringify([payload, await recipeOf(revoked, payload.run_id)]),
          /planned_headcount|计划编制|restricted_plan/,
          route,
        );
      }
      assert.doesNotMatch(JSON.stringify(inspected.structured), /planned_headcount|计划编制/);
      assert.deepEqual(cards.several!.rows, several.rows);
      assert.deepEqual(cards.stored!.rows, shown.rows);

      // What leaves the card tells no more than the card: its file and what explains it.
      const file = await service.queries.exportCsv(revoked, { run_id });
      assert.equal(file.row_count, shown.rows.length);
      assert.doesNotMatch(JSON.stringify(file), /planned_headcount|计划编制|restricted_plan/);
      const before = await service.attributions.explain(cleared, { run_id });
      const explained = {
        anew: await service.attributions.explain(revoked, { run_id }),
        stored: await service.cards.openAttribution(revoked, before.run_id),
      };
      for (const [route, attribution] of Object.entries(explained)) {
        assert.equal(attribution.current_total, before.current_total, route);
        assert.doesNotMatch(
          JSON.stringify(attribution),
          /planned_headcount|计划编制|restricted_plan/,
          route,
        );
      }
      assert.deepEqual(cards.stored!.reading, shown.reading);

      // A metric its reader may no longer read has no recipe for them, not even its latest one.
      const plan = await ask(cleared, "2026-11", { metrics: ["planned_headcount"] });
      const column = { run_id: plan.run_id, measure: plan.reading.measures[0]!.key };
      assert.equal((await service.queries.metricRecipe(cleared, column)).id, "planned_headcount");
      await assert.rejects(
        service.queries.metricRecipe(revoked, column),
        (e) => e instanceof KernelRequestError && e.code === "FORBIDDEN",
      );
      const refused = await catalog.execute(revoked, { inspect: column });
      assert.ok(!refused.ok);
      assert.doesNotMatch(JSON.stringify(refused), /计划编制|"steps"/);

      // It is read anew each time, so a grant given back tells the whole again.
      assert.deepEqual(await service.cards.getCrystalPayload(cleared, run_id), shown);
    }),
);

test("a revision of a metric its author may no longer read tells and takes over nothing of it", () =>
  withKernel(async ({ service, db, webDir }) => {
    const cleared: Principal = { ...analystA, packIds: [...analystA.packIds, PACK_IDS.perf] };
    const secret = /高绩效|perf_rating|只看绩效|绩效域|top/;
    const { metric_id } = await defined(service, cleared, {
      ...filteredHeadcount("top", "perf_rating = 'A'", "高绩效在职人数"),
      metric_id: "people",
      domain: "绩效域",
      description: "只看绩效 A",
    });
    const revision = {
      metric_id,
      title: "正式员工",
      steps: filteredHeadcount("regular", "employee_type = 'regular'", "正式员工").steps,
    };
    const planned = async (principal: Principal): Promise<WriteChange> =>
      (await service.metrics.definition(principal, revision).plan({})).change;
    const told = await planned(cleared);
    assert.ok(told.kind === "metric.define" && told.revision_diff);
    assert.match(JSON.stringify(told.revision_diff), secret);

    const response = await serveKernelMcp(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "define_metric", arguments: { ...revision, dry_run: true } },
        }),
      }),
      analystA,
      { kernel: service },
      false,
      webDir,
    );
    const dry = await response.text();
    assert.match(dry, /正式员工/);
    assert.doesNotMatch(dry, secret);
    assert.doesNotMatch(dry, /revision_diff|parent_diff/);

    const change = await planned(analystA);
    assert.ok(change.kind === "metric.define");
    assert.deepEqual([change.revised, change.metric_id], [true, metric_id]);
    assert.deepEqual([change.revision_diff, change.parent_diff], [undefined, undefined]);
    assert.doesNotMatch(JSON.stringify(change), secret);

    // It is still the next version of the same metric, and stands on its own.
    const { version, status, domain } = await defined(service, analystA, revision);
    assert.deepEqual([version, status, domain], ["2", "draft", undefined]);
    const { unit_json } = db
      .prepare("SELECT unit_json FROM kernel_unit WHERE id = ? AND version = '2'")
      .get(metric_id) as { unit_json: string };
    assert.doesNotMatch(unit_json, secret);
  }));

test("a demoted administrator keeps nothing they were shown as one, however wide their data", () =>
  withKernel(async ({ service, db }) => {
    const { metric_id } = await defined(
      service,
      admin,
      filteredHeadcount("p5", "job_level = 'P5'", "P5 在职人数"),
    );
    const checks = [{ ...ORG_A_OCTOBER, expect: 4 }];
    const { provider } = scripted([
      () => [call("certify_metric", { metric_id, id: "p5_headcount", version: "1", checks }, "c1")],
      () => [call("define_metric", filteredHeadcount("p6", "job_level = 'P6'", "P6 人数"), "c2")],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider);
    const events = await converse(agent, admin, { message: "认证这个指标" });
    const session_id = sessionOf(events);
    const [certification, definition] = ofType(events, "proposal").map((e) => e.proposal);

    const fields = [
      "id",
      "turn_id",
      "tool",
      "effect",
      "title",
      "digest",
      "change",
      "changed",
      "status",
      "result",
      "error_message",
      "created_at",
      "resolved_at",
    ];
    const sent: AgentProposal[] = [certification!, definition!];
    // The turn is streamed again in full to whoever follows it, live or after it ended.
    const { turn_id } = certification!;
    for (const frames of [events, await collect(agent.follow(admin, turn_id))]) {
      const shown = ofType(frames, "snapshot").flatMap((e) => e.turn.proposals ?? []);
      assert.deepEqual(
        shown.map((p) => p.id),
        [certification!.id, definition!.id],
      );
      assert.ok(shown.every((p) => !("input" in p)));
      sent.push(...shown);
    }
    const reopened = await agent.getSession(admin, session_id);
    assert.equal(reopened?.locked, undefined);
    sent.push(...reopened!.turns.flatMap((t) => t.proposals ?? []));
    sent.push(await agent.dismissProposal(admin, definition!.id));

    const demoted: Principal = {
      ...admin,
      role: "user",
    };
    // They read every row they did before, so a card of theirs still opens.
    const run = card(
      await service.queries.runAlgebraicQuery(admin, { metrics: [metric_id], clock: "2026-10" }),
    );
    assert.ok(await service.cards.getCrystalPayload(demoted, run.run_id));

    const lockedOut = async () => {
      const session = await agent.getSession(demoted, session_id);
      assert.deepEqual([session?.locked, session?.turns], [true, []]);
      assert.doesNotMatch(JSON.stringify(session), /expect|p5_headcount|evidence/);
      const frames = await collect(agent.follow(demoted, turn_id));
      assert.deepEqual(ofType(frames, "snapshot"), []);
    };
    await lockedOut();
    for (const act of [
      () => agent.executeProposal(demoted, certification!.id),
      () => agent.dismissProposal(demoted, certification!.id),
      () => agent.start(demoted, { message: "继续", session_id }),
    ])
      await assert.rejects(act(), (e) => (e as { status: number }).status === 403);

    // The role given back opens it again; what is carried out answers without the request too.
    const executed = await agent.executeProposal(admin, certification!.id);
    assert.equal(executed.status, "executed", executed.error_message);
    sent.push(executed);
    // Carried out, it is still what an administrator was shown, and nothing pending is needed for that.
    await lockedOut();
    for (const proposal of sent)
      assert.deepEqual(
        Object.keys(proposal).filter((field) => !fields.includes(field)),
        [],
        proposal.status,
      );
    assert.deepEqual(
      new Set(sent.map((p) => p.status)),
      new Set(["pending", "dismissed", "executed"]),
    );
  }));
