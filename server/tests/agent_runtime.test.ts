import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  type AgentModelProvider,
  AgentRequestError,
  AgentSessionStore,
  type KernelAgentService,
  type ProviderEvent,
} from "../src/agent/index.ts";
import { UnauthorizedError } from "../src/platform/errors.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AgentStreamEvent, AgentTurnView } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  collect,
  ofType,
  REVOKE_RUN,
  say,
  scripted,
  type Step,
  untilAborted,
  withoutHostBlocks,
} from "./agent_fixture.ts";
import { PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const QUERY = { metrics: ["headcount_by_org"], clock: "2026-10" };
const ORG_B: Principal = { ...analystA, orgScope: { kind: "scoped", organizations: ["Org B"] } };

/** A model that says `first`, waits for `release`, then says `rest`. */
function paused(first = "先说一半，", rest = "再说完。") {
  const { promise, resolve: release } = Promise.withResolvers<void>();
  const step: Step = async function* (_request, signal) {
    yield say(first);
    await Promise.race([promise, untilAborted(signal)]);
    yield say(rest);
  };
  return { step, release };
}
const hanging: Step = async function* (_request, signal) {
  yield say("部分回复");
  await untilAborted(signal);
};

const refusal = (code: string, status: number) => (error: unknown) => {
  assert.ok(error instanceof AgentRequestError, String(error));
  assert.deepEqual([error.code, error.status], [code, status], error.message);
  return true;
};
const textOf = (events: readonly AgentStreamEvent[]) =>
  events.flatMap((e) => (e.type === "text_delta" ? [e.delta] : [])).join("");
async function until(
  events: AsyncGenerator<AgentStreamEvent>,
  last: (event: AgentStreamEvent) => boolean,
) {
  const seen: AgentStreamEvent[] = [];
  for (let next = await events.next(); !next.done; next = await events.next()) {
    seen.push(next.value);
    if (last(next.value)) break;
  }
  return seen;
}
const isText = (event: AgentStreamEvent) => event.type === "text_delta";
async function answerOf(agent: KernelAgentService, p: Principal, session: string) {
  const view = await agent.getSession(p, session);
  return view!.turns.at(-1) as AgentTurnView;
}
/** Reads a turn to its end and returns it as its session shows it. */
async function settled(agent: KernelAgentService, p: Principal, turnId: number) {
  const events = await collect(agent.follow(p, turnId));
  const [snapshot] = ofType(events, "snapshot");
  assert.equal(events.at(-1)?.type, "done");
  return { events, turn: snapshot!.turn };
}
/** Resolves once no turn runs any more, whoever may still read it. */
async function idle(db: SqliteDatabase) {
  while (turnRows(db).some(([, status]) => status === "running"))
    await new Promise((resolve) => setTimeout(resolve, 5));
}
const turnRows = (db: SqliteDatabase) =>
  db
    .prepare("SELECT role, status, error_code FROM kernel_agent_turn ORDER BY id")
    .all()
    .map((row) => Object.values(row as Record<string, unknown>));

// ---------------------------------------------------------------------------------------------
// Running apart from any request

test("a turn outlives its reader, who resumes it after any event", () =>
  withKernel(async ({ service, db }) => {
    const { step, release } = paused();
    const agent = agentFor(
      service,
      db,
      scripted([() => [say("先查。"), call("query", QUERY)], step]).provider,
    );
    const receipt = await agent.start(analystA, { message: "在职人数" });
    assert.equal(receipt.status, "running");
    assert.equal(receipt.title, "在职人数");

    const reader = agent.follow(analystA, receipt.turn_id);
    const before = await until(reader, (e) => isText(e) && textOf([e]).includes("一半"));
    await reader.return(undefined);
    assert.deepEqual(
      before.map((e) => e.seq),
      before.map((_, i) => i + 1),
    );
    const seen = before.at(-1)!.seq!;
    assert.equal((await answerOf(agent, analystA, receipt.session_id)).status, "running");

    release();
    const rest = await collect(agent.follow(analystA, receipt.turn_id, seen));
    const live = (rest as AgentStreamEvent[]).filter((e) => e.seq !== undefined);
    assert.deepEqual(
      live.map((e) => e.seq),
      live.map((_, i) => seen + 1 + i),
    );
    assert.equal(textOf(before) + textOf(rest), "先查。先说一半，再说完。");
    assert.deepEqual(
      live.map((e) => (e.type === "turn_state" ? e.status : e.type)),
      ["text_delta", "exhibit", "step_classified", "completed"],
    );
    assert.deepEqual(
      rest.slice(-2).map((e) => e.type),
      ["snapshot", "done"],
    );

    // Once the turn has ended there is nothing left to stream, only what it came to.
    const { events, turn } = await settled(agent, analystA, receipt.turn_id);
    assert.deepEqual(
      events.map((e) => e.type),
      ["snapshot", "done"],
    );
    assert.deepEqual([turn.status, turn.content], ["completed", "先说一半，再说完。"]);
    assert.deepEqual(turn, await answerOf(agent, analystA, receipt.session_id));
  }));

test("each step of a followed turn is filed as trace or as brief", () =>
  withKernel(async ({ service, db }) => {
    const think = (delta: string): ProviderEvent => ({ type: "reasoning_delta", delta });
    const { step, release } = paused("共 6 人[E1]。", "\n[E1]");
    const agent = agentFor(
      service,
      db,
      scripted([() => [think("要先"), think("取数"), say("先查。"), call("query", QUERY)], step])
        .provider,
    );
    const { turn_id } = await agent.start(analystA, { message: "在职人数" });
    const events: AgentStreamEvent[] = [];
    for await (const event of agent.follow(analystA, turn_id)) {
      if (isText(event)) release();
      events.push(event);
    }
    const [evidence] = ofType(events, "evidence");
    assert.deepEqual(
      events
        .map((e) =>
          e.type === "step_classified"
            ? e.kind
            : e.type === "tool_status" || e.type === "turn_state"
              ? e.status
              : e.type,
        )
        // How many pieces a text arrives in depends on how fast its reader is.
        .filter((name, i, all) => !name.endsWith("_delta") || name !== all[i - 1]),
      [
        "running",
        "reasoning_delta",
        "text_delta",
        "trace",
        "running",
        "succeeded",
        "evidence",
        "card",
        "text_delta",
        "exhibit",
        "brief",
        "completed",
        "snapshot",
        "done",
      ],
    );
    assert.equal(textOf(events).includes("[E1]"), false);
    const brief = events.find((e) => e.type === "step_classified" && e.kind === "brief");
    assert.ok(brief?.type === "step_classified" && brief.kind === "brief");
    assert.deepEqual(
      brief.blocks.map((b) => b.kind),
      ["prose", "exhibit"],
    );
    const [exhibit] = ofType(events, "exhibit");
    assert.ok(exhibit && !exhibit.card.unavailable);
    assert.equal(exhibit.card.run_id, evidence!.run_id);

    const { turn } = ofType(events, "snapshot")[0]!;
    assert.deepEqual(
      turn.trace!.map((s) => (s.kind === "tool" ? s.evidence_id : s.text)),
      ["要先取数", "先查。", "E1"],
    );
    const query = turn.trace!.find((s) => s.kind === "tool")!;
    assert.ok(Number.isInteger(query.duration_ms) && query.duration_ms! >= 0);
    assert.deepEqual(
      ofType(events, "tool_status").map((e) => e.duration_ms),
      [undefined, query.duration_ms],
      "only a call that has ended took any time",
    );
    const [prose] = turn.brief!;
    assert.ok(prose?.kind === "prose");
    assert.deepEqual(prose.citations, [{ evidence_id: "E1", offset: 5 }]);
    assert.deepEqual(
      prose.numbers.map((n) => [n.status, prose.markdown.slice(n.start, n.end)]),
      [["verified", "6"]],
    );
    assert.deepEqual(
      turn.evidence!.map((e) => [e.evidence_id, e.presented, e.row_count]),
      [["E1", true, 1]],
    );
    assert.deepEqual(
      turn.followups!.map((f) => f.kind === "compare_to" && f.compare_to),
      ["yoy", "mom"],
    );
  }));

test("cancelling a turn stops it, keeps its partial reply and is its user's alone", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted([hanging, () => [say("好")]]).provider);
    const { turn_id, session_id } = await agent.start(analystA, { message: "在职人数" });
    const following = collect(agent.follow(analystA, turn_id));
    await until(agent.follow(analystA, turn_id), isText);
    await assert.rejects(agent.cancel(viewerB, turn_id), refusal("NOT_FOUND", 404));
    assert.throws(() => agent.follow(viewerB, turn_id), refusal("NOT_FOUND", 404));

    assert.equal((await agent.cancel(analystA, turn_id)).status, "cancelled");
    const events = await following;
    assert.deepEqual(
      ofType(events, "error").map((e) => e.code),
      ["ABORTED"],
    );
    assert.equal(ofType(events, "turn_state").at(-1)?.status, "cancelled");
    const { content, status, error } = await answerOf(agent, analystA, session_id);
    assert.deepEqual([content, status, error?.code], ["部分回复", "cancelled", "ABORTED"]);
    assert.equal((await agent.cancel(analystA, turn_id)).status, "cancelled", "twice is once");

    const next = await agent.start(analystA, { message: "继续", session_id });
    assert.equal((await settled(agent, analystA, next.turn_id)).turn.status, "completed");
  }));

test("a session answers one question at a time, whichever process asks", () =>
  withKernel(async ({ service, db }) => {
    const { step, release } = paused();
    const agent = agentFor(service, db, scripted([step]).provider);
    const elsewhere = agentFor(service, db, scripted([]).provider);
    const { session_id, turn_id } = await agent.start(analystA, { message: "第一问" });
    for (const other of [agent, elsewhere])
      await assert.rejects(
        other.start(analystA, { message: "第二问", session_id }),
        refusal("SESSION_BUSY", 409),
      );
    assert.deepEqual(turnRows(db), [
      ["user", "completed", null],
      ["assistant", "running", null],
    ]);
    // Seen from elsewhere the turn is as last saved; without `done` its reader comes back.
    const glimpse = await collect(elsewhere.follow(analystA, turn_id));
    assert.deepEqual(
      glimpse.map((e) => (e.type === "snapshot" ? e.turn.status : e.type)),
      ["running"],
    );
    release();
    await settled(agent, analystA, turn_id);
  }));

test("an idempotency key starts one turn, however often it is sent", () =>
  withKernel(async ({ service, db }) => {
    const { step, release } = paused();
    const { provider, requests } = scripted([step, () => [say("另一位用户")]]);
    const agent = agentFor(service, db, provider);
    const input = { message: "在职人数", idempotency_key: "client-turn-1" };
    const [first, second] = await Promise.all([
      agent.start(analystA, input),
      agent.start(analystA, input),
    ]);
    assert.deepEqual(first, second);
    release();
    await settled(agent, analystA, first.turn_id);
    const late = await agent.start(analystA, { ...input, session_id: first.session_id });
    assert.deepEqual(late, { ...first, status: "completed" });
    assert.equal(agent.listSessions(analystA).length, 1);
    assert.equal(turnRows(db).length, 2);

    const other = await agent.start(viewerB, input);
    assert.notEqual(other.session_id, first.session_id);
    await settled(agent, viewerB, other.turn_id);
    assert.equal(requests.length, 2);
  }));

test("running turns are limited per user and overall", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted([hanging, hanging, hanging]).provider, {
      concurrency: { user: 2, total: 3 },
    });
    await agent.start(analystA, { message: "一" });
    await agent.start(analystA, { message: "二" });
    const refused = refusal("TOO_MANY_REQUESTS", 429);
    await assert.rejects(agent.start(analystA, { message: "三" }), refused);
    await agent.start(viewerB, { message: "一" });
    await assert.rejects(agent.start(admin, { message: "一" }), refused);
    assert.equal(agent.listSessions(analystA).length, 2, "a refused question opens no session");
    assert.equal(agent.listSessions(admin).length, 0);
    await agent.close();
    assert.deepEqual(
      turnRows(db).filter(([role]) => role === "assistant"),
      Array(3).fill(["assistant", "failed", "INTERRUPTED"]),
    );
  }));

test("a turn whose process stopped renewing it fails; one still renewed is left alone", () =>
  withKernel(async ({ service, db }) => {
    const { step, release } = paused();
    const holder = agentFor(service, db, scripted([step]).provider, { heartbeatMs: 60_000 });
    const { session_id, turn_id } = await holder.start(analystA, { message: "在职人数" });
    await until(holder.follow(analystA, turn_id), isText);
    const later = (ms: number) =>
      agentFor(service, db, scripted([() => [say("好")]]).provider, {
        now: () => new Date(Date.now() + ms),
      });
    assert.equal((await answerOf(later(40_000), analystA, session_id)).status, "running");

    const after = later(46_000);
    const failed = await answerOf(after, analystA, session_id);
    assert.deepEqual(
      [failed.status, failed.error],
      ["failed", { code: "INTERRUPTED", message: "服务重启或连接异常导致任务中断" }],
    );
    // What the lost process still writes comes too late.
    release();
    const events = await collect(holder.follow(analystA, turn_id));
    assert.equal(ofType(events, "turn_state").at(-1)?.status, "failed");
    assert.equal((await answerOf(holder, analystA, session_id)).status, "failed");
    const next = await after.start(analystA, { message: "继续", session_id });
    assert.equal((await settled(after, analystA, next.turn_id)).turn.status, "completed");
  }));

test("a long step keeps its lease, and a turn ended elsewhere stops at its next heartbeat", () =>
  withKernel(async ({ service, db }) => {
    const stopped = Promise.withResolvers<void>();
    const step: Step = async function* (_request, signal) {
      yield say("部分回复");
      await untilAborted(signal).finally(stopped.resolve);
    };
    const agent = agentFor(service, db, scripted([step]).provider, {
      leaseMs: 60,
      heartbeatMs: 10,
    });
    const elsewhere = agentFor(service, db, scripted([]).provider);
    const { session_id, turn_id } = await agent.start(analystA, { message: "在职人数" });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal((await answerOf(elsewhere, analystA, session_id)).status, "running");
    assert.equal((await elsewhere.cancel(analystA, turn_id)).status, "cancelled");
    await stopped.promise;
    const events = await collect(agent.follow(analystA, turn_id));
    assert.equal(events.at(-1)?.type, "done");
    assert.equal((await answerOf(agent, analystA, session_id)).status, "cancelled");
  }));

test("deleting a session stops its running turn first", () =>
  withKernel(async ({ service, db }) => {
    let stopped = false;
    const step: Step = async function* (_request, signal) {
      yield say("部分回复");
      await untilAborted(signal).finally(() => {
        stopped = agent.listSessions(analystA).length === 1;
      });
    };
    const agent = agentFor(service, db, scripted([step]).provider);
    const { session_id, turn_id } = await agent.start(analystA, { message: "在职人数" });
    await until(agent.follow(analystA, turn_id), isText);
    assert.equal(await agent.deleteSession(viewerB, session_id), false);
    assert.equal(await agent.deleteSession(analystA, session_id), true);
    assert.equal(stopped, true);
    assert.deepEqual([agent.listSessions(analystA), turnRows(db)], [[], []]);
  }));

// ---------------------------------------------------------------------------------------------
// Permissions while a turn runs

test("each step runs under the user's permissions of that moment; narrower ones end the turn", () =>
  withKernel(async ({ service, db }) => {
    const revoked = new UnauthorizedError("账号已停用");
    for (const later of [ORG_B, revoked]) {
      let changed = false;
      const { provider, requests } = scripted([
        () => {
          changed = true;
          return [say("先查。"), call("query", QUERY)];
        },
      ]);
      const agent = agentFor(service, db, provider, {
        resolvePrincipal: async (userId) => {
          assert.equal(userId, analystA.userId);
          if (!changed) return analystA;
          if (later instanceof Error) throw later;
          return later;
        },
      });
      const { session_id, turn_id } = await agent.start(analystA, { message: "Org A 在职人数" });
      if (later instanceof Error) {
        // Following an account suspended mid-turn closes cleanly without leaking a snapshot.
        const events = await collect(agent.follow(analystA, turn_id));
        assert.deepEqual(
          ofType(events, "error").map((e) => e.code),
          ["PERMISSION_CHANGED"],
        );
        assert.equal(ofType(events, "snapshot").length, 0);
      }
      await idle(db);
      const { status, error, trace } = await answerOf(agent, analystA, session_id);
      assert.deepEqual([status, error?.code], ["failed", "PERMISSION_CHANGED"]);
      assert.equal(trace?.length, 2, "what it had gathered stays readable to who could see it");
      assert.equal((await answerOf(agent, ORG_B, session_id)).redacted, true);
      assert.equal(requests.length, 1, "nothing reached the model again");
    }

    // A transient lookup fault fails as an agent error, not as a permission change.
    let fault = false;
    const faulty = agentFor(
      service,
      db,
      scripted([
        () => {
          fault = true;
          return [say("先查。"), call("query", QUERY)];
        },
      ]).provider,
      {
        resolvePrincipal: async () => {
          if (!fault) return analystA;
          throw new Error("SQLITE_BUSY");
        },
      },
    );
    const { session_id } = await faulty.start(analystA, { message: "Org A 在职人数" });
    await idle(db);
    const failed = await answerOf(faulty, analystA, session_id);
    assert.deepEqual([failed.status, failed.error?.code], ["failed", "AGENT_ERROR"]);
  }));

test("a turn that gains permissions midway is readable only with them", () =>
  withKernel(async ({ service, db }) => {
    const wider: Principal = { ...analystA, orgScope: { kind: "all" } };
    let current: Principal = analystA;
    const { provider, requests } = scripted([
      () => {
        current = wider;
        return [call("query", QUERY)];
      },
      () => [call("query", { ...QUERY, clock: "2026-11" })],
      () => [say("Org A 与 Org B 合计。")],
    ]);
    const agent = agentFor(service, db, provider, { resolvePrincipal: async () => current });
    const { session_id, turn_id } = await agent.start(analystA, { message: "在职人数" });
    assert.equal((await settled(agent, analystA, turn_id)).turn.redacted, undefined);
    const results = requests[2]!.messages.flatMap((m) =>
      m.role === "tool" ? [(JSON.parse(m.content) as { rows: unknown[] }).rows.length] : [],
    );
    assert.deepEqual(results, [1, 2]);
    assert.equal((await answerOf(agent, wider, session_id)).redacted, undefined);
    assert.equal((await answerOf(agent, analystA, session_id)).redacted, true);
  }));

test("every delivery of a card authorizes it anew", () =>
  withKernel(async ({ service, db }) => {
    const { step, release } = paused("说明。", "[E1]");
    const agent = agentFor(service, db, scripted([() => [call("query", QUERY)], step]).provider);
    const { turn_id } = await agent.start(analystA, { message: "在职人数" });
    const [card] = ofType(await until(agent.follow(analystA, turn_id), isText), "card");
    assert.equal(card!.payload.run_id, card!.run_id);

    db.prepare(REVOKE_RUN).run(card!.run_id);
    release();
    const { events, turn } = await settled(agent, analystA, turn_id);
    assert.deepEqual(ofType(events, "card"), []);
    for (const { card: shown } of ofType(events, "exhibit")) assert.equal(shown.unavailable, true);
    assert.equal(turn.redacted, true);
    assert.deepEqual([turn.trace, turn.brief, turn.evidence], [[], [], []]);
  }));

// ---------------------------------------------------------------------------------------------
// What the host looks up in the model's place

test("the directory is looked up by the host and precedes the conversation without posing as a tool call", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([
      () => [say("第一答")],
      () => [say("第二答")],
      () => [say("第三答")],
    ]);
    const agent = agentFor(service, db, provider);
    const first = await agent.start(analystA, { message: "第一问" });
    await settled(agent, analystA, first.turn_id);
    const { session_id } = first;
    const second = await agent.start(analystA, { message: "第二问", session_id });
    await settled(agent, analystA, second.turn_id);
    const twin: Principal = { ...analystA, userId: "analyst_twin" };
    await settled(agent, twin, (await agent.start(twin, { message: "第一问" })).turn_id);

    const [one, two, other] = requests.map((r) => r.messages);
    for (const messages of [one!, two!])
      assert.ok(messages.every((m) => m.role !== "tool" && !("tool_calls" in m)));
    assert.deepEqual(two!.slice(1).map(withoutHostBlocks), [
      { role: "user", content: "第一问" },
      { role: "assistant", content: "第一答" },
      { role: "user", content: "第二问" },
    ]);
    const block = (text: string, name: string) =>
      new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`).exec(text)?.[1];
    const workspace = block(one![1]!.content, "workspace")!;
    assert.equal(block(two![1]!.content, "workspace"), workspace);
    assert.equal(block(other![1]!.content, "workspace"), workspace, "shared by equal grants");
    assert.match(workspace, /无需再调用无参 `catalog`/);
    const published = JSON.parse(workspace.split("\n").at(-1)!) as Record<string, unknown>;
    assert.ok(published.publication_version && published.metrics && published.sources);
    for (const personal of ["viewer", "personal_metrics", "saved_views", "boards"])
      assert.equal(personal in published, false, personal);
    assert.match(block(one![1]!.content, "caller")!, /"viewer"/);
    assert.equal(block(two![1]!.content, "caller"), undefined, "only the newest question has it");
    assert.ok(two!.at(-1)!.content.startsWith("<caller>"));

    assert.deepEqual(
      db
        .prepare("SELECT action, channel, source FROM kernel_audit_log ORDER BY id")
        .all()
        .map((row) => Object.values(row as Record<string, unknown>)),
      Array(3).fill(["tool.catalog", "agent", "host_grounding"]),
    );
  }));

test("the page a question comes from is described only as far as its user may see it", () =>
  withKernel(async ({ service, db }) => {
    const { provider, requests } = scripted([() => [say("好")], () => [say("好")]]);
    const agent = agentFor(service, db, provider);
    const run = await service.queries.runAlgebraicQuery(analystA, QUERY);
    const foreign = await service.queries.runAlgebraicQuery(viewerB, QUERY);
    assert.ok(run.ok && foreign.ok);
    const ask = async (context: object) => {
      const { turn_id, session_id } = await agent.start(analystA, { message: "解释", context });
      await settled(agent, analystA, turn_id);
      return { session_id, sent: requests.at(-1)!.messages.at(-1)!.content };
    };
    const own = await ask({
      run_id: run.payload.run_id,
      unit_id: "headcount_by_org",
      mentions: [{ kind: "source", id: "staff" }],
    });
    assert.ok(own.sent.includes(`run_id=${run.payload.run_id}`));
    assert.ok(own.sent.includes("metric_id=headcount_by_org"));
    assert.ok(own.sent.includes("source_id=staff"));
    const hidden = await ask({
      run_id: foreign.payload.run_id,
      board_id: "secret_board",
      unit_id: "secret_metric",
      mentions: [{ kind: "view", id: "secret_view" }],
    });
    assert.doesNotMatch(hidden.sent, /secret|当前页面|提及/);
    assert.equal(hidden.sent.includes(foreign.payload.run_id), false);

    // The card asked about is a dependency of the turn from then on.
    db.prepare(REVOKE_RUN).run(run.payload.run_id);
    assert.equal((await answerOf(agent, analystA, own.session_id)).redacted, true);
  }));

test("a store never ends the running turns of a database it opens", () =>
  withKernel(async ({ service, db }) => {
    const provider: AgentModelProvider = scripted([hanging]).provider;
    const agent = agentFor(service, db, provider);
    await agent.start(analystA, { message: "在职人数" });
    new AgentSessionStore(db, () => new Date("2099-01-01T00:00:00Z"));
    assert.deepEqual(turnRows(db).at(-1), ["assistant", "running", null]);
    await agent.close();
  }));
