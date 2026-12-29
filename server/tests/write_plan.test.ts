import { strict as assert } from "node:assert";
import { test } from "bun:test";
import { boardWrite, manageBoard } from "../src/kernel/board_actions.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface, type KernelToolSurface } from "../src/kernel/tools.ts";
import { planWrite, reword, store, type WriteRequest } from "../src/kernel/write_plan.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { WriteChange } from "../src/protocol/index.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { UnitOfWork } from "../src/storage/unit_of_work.ts";
import { agentFor, call, converse, ofType, say, scripted, sessionOf } from "./agent_fixture.ts";
import {
  filteredHeadcount,
  HEADCOUNT_UNIT,
  heldTo,
  ORG_A_OCTOBER,
  PRINCIPALS,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const P5 = filteredHeadcount("p5", "job_level = 'P5'", "P5 在职人数");
const P6 = filteredHeadcount("p6", "job_level = 'P6'", "P6 在职人数");

const conflict = (error: unknown) => {
  const { code, message, status } = error as { code: string; message: string; status: number };
  assert.deepEqual([code, status], ["CONFLICT", 409], message);
  assert.match(message, /状态已变化/);
  return true;
};
const TABLES = ["kernel_unit", "kernel_certification", "kernel_artifact", "kernel_board"];
const written = (db: SqliteDatabase) =>
  TABLES.map((table) => db.prepare(`SELECT * FROM ${table}`).all().length);
const everything = (db: SqliteDatabase) =>
  [...TABLES, "kernel_board_tile"].map((table) => db.prepare(`SELECT * FROM ${table}`).all());

/** The writing tools of `principal`, called as the built-in agent calls them. */
function toolsOf(service: KernelService, db: SqliteDatabase, principal: Principal) {
  const boards = new KernelBoardService({ kernel: service, db });
  const surface = createKernelToolSurface({ kernel: service, boards });
  const tool = (name: string) => {
    const found = surface.modelToolsFor(principal).find((t) => t.name === name);
    assert.ok(found?.propose, name);
    return { ...found, propose: found.propose };
  };
  return {
    boards,
    async plan(name: string, input: object): Promise<WriteChange> {
      const planned = await tool(name).propose(principal, input);
      assert.ok(planned.ok, JSON.stringify(planned));
      return planned.change;
    },
    async run(name: string, input: object) {
      return tool(name).execute(principal, input);
    },
  };
}
async function runOf(service: KernelService, principal: Principal, metric = HEADCOUNT_UNIT.id) {
  const run = await service.queries.runAlgebraicQuery(principal, {
    metrics: [metric],
    clock: "2026-10",
  });
  assert.ok(run.ok, JSON.stringify(run));
  return run.payload.run_id;
}
async function defined(service: KernelService, principal: Principal, definition: unknown) {
  const metric = await service.metrics.defineMetric(principal, definition);
  assert.ok(metric.ok, JSON.stringify(metric));
  return metric.metric_id;
}

test("a dry run over MCP is the plan the agent proposes; its digest admits that write and no other", () =>
  withKernel(async ({ service, db, webDir }) => {
    const { boards, plan } = toolsOf(service, db, admin);
    const mcp = async (name: string, args: object) => {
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
            params: { name, arguments: args },
          }),
        }),
        admin,
        { kernel: service, boards },
        false,
        webDir,
      );
      const body = await response.text();
      const data = body.startsWith("{")
        ? body
        : body
            .split("\n")
            .find((line) => line.startsWith("data:"))!
            .slice(5);
      return JSON.parse(data).result;
    };
    const metric_id = await defined(service, admin, P5);
    const run_id = await runOf(service, admin);
    const requests: [string, WriteChange["kind"], object, object][] = [
      ["define_metric", "metric.define", P6, { title: "P6 人数" }],
      [
        "certify_metric",
        "metric.certify",
        { metric_id, id: "p5_headcount", version: "1", checks: [{ ...ORG_A_OCTOBER, expect: 4 }] },
        { description: "只含 P5" },
      ],
      ["save_view", "view.save", { run_id, intent: "live" }, { visibility: "shared" }],
      [
        "board",
        "board.write",
        { action: "create", title: "周报", tiles: [{ markdown: "说明" }] },
        { tiles: [{ markdown: "另一段说明" }] },
      ],
    ];
    for (const [name, kind, input, edit] of requests) {
      const before = written(db);
      const dry = await mcp(name, { ...input, dry_run: true });
      assert.notEqual(dry.isError, true, JSON.stringify(dry.content));
      const { change } = dry.structuredContent as { change: WriteChange };
      assert.equal(change.kind, kind);
      assert.match(change.digest, /^[0-9a-f]{64}$/);
      const review = await plan(name, input);
      assert.doesNotMatch(JSON.stringify(dry), /"sql"|SELECT /);
      if (review.kind === "metric.define" || review.kind === "metric.certify") {
        const { sql, ...rest } = review;
        assert.ok(sql?.blocks.length);
        assert.deepEqual(change, JSON.parse(JSON.stringify(rest)));
      } else assert.deepEqual(change, JSON.parse(JSON.stringify(review)));
      assert.deepEqual(written(db), before, `${name}: a dry run writes nothing`);

      const refused = await mcp(name, { ...input, ...edit, expect_digest: change.digest });
      assert.equal(refused.isError, true);
      assert.equal(JSON.parse(refused.content[0].text).code, "CONFLICT");
      assert.deepEqual(written(db), before, `${name}: a refused write changes nothing`);

      const done = await mcp(name, { ...input, expect_digest: change.digest });
      assert.notEqual(done.isError, true, JSON.stringify(done.content));
      assert.notDeepEqual(written(db), before, name);
    }
  }));

test("a digest covers what a write stores and what it depends on, and nothing it makes up", () =>
  withKernel(async ({ service, db }) => {
    const { boards, plan, run } = toolsOf(service, db, admin);
    const digest = async (name: string, input: object) => (await plan(name, input)).digest;

    const fresh = await digest("define_metric", P5);
    assert.equal(await digest("define_metric", P5), fresh);
    for (const edited of [
      { ...P5, title: "P5 人数" },
      { ...P5, description: "只含 P5" },
      { ...P5, based_on: undefined },
      P6,
    ])
      assert.notEqual(await digest("define_metric", edited), fresh);

    // The version a revision starts from is part of it.
    const metric_id = await defined(service, admin, P5);
    const revision = { ...P6, metric_id };
    const revised = await digest("define_metric", revision);
    await defined(service, admin, { ...P5, metric_id, title: "P5 人数" });
    assert.notEqual(await digest("define_metric", revision), revised);

    const run_id = await runOf(service, admin);
    const view = await digest("save_view", { run_id, intent: "live" });
    for (const edited of [{ visibility: "shared" }, { title: "别名" }, { intent: "snapshot" }])
      assert.notEqual(await digest("save_view", { run_id, intent: "live", ...edited }), view);

    // Someone else's edit of the board makes a reviewed addition a different one.
    const { id: board_id } = await boards.create(admin, { title: "周报", tiles: [] });
    const add = { action: "add_tile", board_id, tiles: [{ markdown: "甲" }] };
    const added = await digest("board", add);
    await run("board", { ...add, tiles: [{ markdown: "乙" }] });
    assert.notEqual(await digest("board", add), added);
    const outcome = await run("board", { ...add, expect_digest: added });
    assert.ok(!outcome.ok && outcome.error.code === "CONFLICT");
    assert.equal((await boards.get(admin, board_id)).tiles.length, 1);
  }));

test("a definition is planned against its official parent and the version it revises, each on its own", () =>
  withKernel(async ({ service, db }) => {
    const { plan } = toolsOf(service, db, admin);
    const created = await plan("define_metric", P5);
    assert.ok(created.kind === "metric.define" && !created.revised);
    assert.equal(created.metric_id, undefined);
    assert.equal(created.revision_diff, undefined);
    assert.equal(created.parent_diff?.base.id, HEADCOUNT_UNIT.id);
    assert.deepEqual(created.editable, ["title", "description"]);
    assert.deepEqual(heldTo(created.reading), [["job_level", "P5"]]);
    assert.equal(created.parent_diff.equivalence, "calculation");

    const metric_id = await defined(service, admin, P5);
    const revised = await plan("define_metric", { ...P6, metric_id });
    assert.ok(revised.kind === "metric.define" && revised.revised);
    assert.equal(revised.metric_id, metric_id);
    assert.deepEqual(
      [revised.revision_diff, revised.parent_diff].map((d) => [d?.base.id, d?.base.version]),
      [
        [metric_id, "1"],
        [HEADCOUNT_UNIT.id, "1"],
      ],
    );
  }));

test("a plan for a shared board carries its text in full and says nobody's scope applies to it", () =>
  withKernel(async ({ service, db }) => {
    const { boards, plan } = toolsOf(service, db, analystA);
    const view = await service.views.saveViewByIntent(analystA, {
      run_id: await runOf(service, analystA),
      intent: "live",
      visibility: "shared",
    });
    const text = `# 结论\n\n${"Org A 在职 6 人。".repeat(200)}`;
    const board = async (input: object) => {
      const change = await plan("board", input);
      assert.ok(change.kind === "board.write");
      return change;
    };
    const create = { action: "create", title: "周报" };
    const shared = await board({
      ...create,
      visibility: "shared",
      tiles: [{ view_id: view.id }, { markdown: text }],
    });
    assert.deepEqual(shared.tiles, [
      { kind: "view", view_id: view.id, title: view.title, follows: "live" },
      { kind: "markdown", content: text },
    ]);
    assert.equal(shared.unscoped_text, true);
    assert.equal(shared.visibility, "shared");
    // The title of a shared board is read by everyone too.
    assert.equal((await board({ ...create, visibility: "shared" })).unscoped_text, true);
    const own = await board({ ...create, tiles: [{ markdown: text }] });
    assert.equal("unscoped_text" in own, false);

    for (const visibility of ["private", "shared"] as const) {
      const { id: board_id } = await boards.create(analystA, {
        title: visibility,
        visibility,
        tiles: [],
      });
      const add = { action: "add_tile", board_id };
      const withText = await board({ ...add, tiles: [{ view_id: view.id }, { markdown: text }] });
      assert.equal(withText.unscoped_text, visibility === "shared" ? true : undefined);
      assert.deepEqual([withText.board_id, withText.board_title], [board_id, visibility]);
      assert.deepEqual(withText.editable, []);
      const viewOnly = await board({ ...add, tiles: [{ view_id: view.id }] });
      assert.equal("unscoped_text" in viewOnly, false);
    }
  }));

test("a proposal is planned anew whenever it is read, and runs only as its user last saw it", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const { id: board_id } = await boards.create(analystA, { title: "周报", tiles: [] });
    const { id: other_id } = await boards.create(analystA, { title: "月报", tiles: [] });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const input = { action: "add_tile", board_id, tiles: [{ markdown: "甲" }] };
    const { provider } = scripted([
      () => [call("board", input, "c1"), call("board", { ...input, board_id: other_id }, "c2")],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider, { surface });
    const events = await converse(agent, analystA, { message: "加一段说明" });
    const session_id = sessionOf(events);
    const proposed = ofType(events, "proposal")[0]!.proposal;
    assert.ok(proposed.change?.kind === "board.write");
    assert.equal(proposed.change.digest, proposed.digest);
    const { id } = proposed;
    const reopened = async (which = 0) => {
      const session = await agent.getSession(analystA, session_id);
      assert.ok(session && !session.locked);
      return session.turns.at(-1)!.proposals![which]!;
    };
    const stored = db.prepare("SELECT * FROM kernel_agent_proposal").get() as object;
    assert.deepEqual(
      Object.keys(stored).filter((column) => /preview|change/.test(column)),
      [],
      "only the request and its digest are kept",
    );
    const seen = await reopened();
    assert.deepEqual([seen.change, seen.changed], [proposed.change, undefined]);

    await boards.update(analystA, board_id, { revision: 1, title: "经营周报" });
    const moved = await reopened();
    assert.equal(moved.changed, true);
    assert.equal(moved.digest, proposed.digest);
    assert.ok(moved.change?.kind === "board.write" && moved.change.board_title === "经营周报");
    await assert.rejects(agent.executeProposal(analystA, id), conflict);
    await assert.rejects(
      agent.executeProposal(analystA, id, { expect_digest: proposed.digest }),
      conflict,
    );
    assert.equal((await boards.get(analystA, board_id)).tiles.length, 0);
    assert.equal((await reopened()).status, "pending");

    // What a proposal needs may be gone altogether, which is no concern of the rest of the session.
    await boards.archive(analystA, other_id);
    const gone = await reopened(1);
    assert.equal(gone.change, undefined);
    assert.match(gone.unavailable_reason!, /归档/);

    const { digest } = (await reopened()).change!;
    const executed = await agent.executeProposal(analystA, id, { expect_digest: digest });
    assert.deepEqual([executed.status, executed.digest], ["executed", digest]);
    const settled = await reopened();
    assert.deepEqual([settled.change, settled.changed], [undefined, undefined]);
    assert.equal((await boards.get(analystA, board_id)).tiles.length, 1);
  }));

test("a certification proposal is an administrator's to confirm, and only its wording theirs to change", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, P5);
    const input = { metric_id, id: "p5_headcount", version: "1" };
    const { provider } = scripted([
      () => [call("certify_metric", input)],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider);
    const events = await converse(agent, admin, { message: "认证这个指标" });
    const { id } = ofType(events, "proposal")[0]!.proposal;
    await assert.rejects(
      agent.executeProposal({ ...admin, role: "user" }, id),
      (e) => (e as { status: number }).status === 403,
    );
    for (const overrides of [{ version: "2" }, { id: "other" }, { checks: [] }])
      await assert.rejects(
        agent.executeProposal(admin, id, { overrides }),
        (e) => (e as { status: number }).status === 400,
      );
    const executed = await agent.executeProposal(admin, id, {
      overrides: { description: "只含 P5" },
    });
    assert.equal(executed.status, "executed", executed.error_message);
    const official = await service.metrics.inspectMetric(admin, "p5_headcount");
    assert.equal(official.metric.description, "只含 P5");
  }));

test("a write its caller may not make, or did not review, stores nothing", () =>
  withKernel(async ({ service, db }) => {
    const { run } = toolsOf(service, db, admin);
    const metric_id = await defined(service, admin, P5);
    const before = written(db);
    await assert.rejects(
      service.metrics.certifyMetric(viewerB, { metric_id, id: "p5_headcount", version: "1" }),
      (e) => e instanceof KernelRequestError && e.code === "FORBIDDEN",
    );
    const outcome = await run("define_metric", { ...P5, expect_digest: "0".repeat(64) });
    assert.ok(!outcome.ok && outcome.error.code === "CONFLICT");
    assert.deepEqual(written(db), before);
  }));

test("rewording a plan touches its words alone, and only a plan nobody touched is stored", async () => {
  const stored: unknown[] = [];
  const db = openSqlite(":memory:");
  const work = new UnitOfWork(db);
  const board = { revision: 3 };
  const base = { action: "create", tiles: [{ markdown: "说明" }] };
  const plan = planWrite({
    kind: "board.write",
    effect: "mutate",
    base,
    guards: [{ planned: { revision: 3 }, now: () => ({ ...board }) }],
    wording: { title: "周报", description: "每周一更新" },
    editable: ["title", "description"],
    describe: ({ title: board_title, description }) => ({
      mode: "create",
      board_title,
      preset: "dashboard",
      visibility: "private",
      ...(description && { description }),
      tiles: [],
    }),
    store(value, wording) {
      stored.push([value, wording]);
      return { value: () => "written" };
    },
  });
  const renamed = reword(plan, { title: " 经营周报 " });
  assert.equal(renamed.base, plan.base);
  assert.equal(renamed.baseDigest, plan.baseDigest);
  assert.notEqual(renamed.planDigest, plan.planDigest);
  assert.ok(renamed.change.kind === "board.write");
  assert.deepEqual(
    [renamed.change.digest, renamed.change.title, renamed.change.board_title],
    [renamed.planDigest, "经营周报", "经营周报"],
  );
  assert.equal(renamed.change.description, "每周一更新");
  assert.equal(reword(renamed, { title: "周报" }).planDigest, plan.planDigest);
  assert.equal("description" in reword(plan, { description: "" }).wording, false);
  for (const overrides of [{ title: "" }, { title: 1 }, { tiles: [] }, { base: {} }])
    assert.throws(() => reword(plan, overrides), JSON.stringify(overrides));
  assert.throws(() => reword({ ...plan, editable: ["title"] }, { description: "别的说明" }));

  // What is written must still be what both digests were taken of, and the state it was planned on.
  for (const tampered of [
    { ...plan, base: { ...base, action: "add_tile" } },
    { ...plan, wording: { title: "别的看板" } },
    { ...plan, guards: [{ planned: { revision: 4 }, now: () => ({ revision: 4 }) }] },
    { ...plan, guards: [] },
  ])
    await assert.rejects(store(tampered, work), conflict);
  // A state that moved is refused though the plan is untouched, and rewording does not renew it.
  board.revision = 4;
  for (const outdated of [plan, renamed]) await assert.rejects(store(outdated, work), conflict);
  board.revision = 3;
  assert.deepEqual(stored, []);
  assert.deepEqual(await store(renamed, work), { value: "written" });
  assert.deepEqual(stored, [[base, { title: "经营周报", description: "每周一更新" }]]);
  db.close();
});

test("a proposal confirmed under other words is planned once, and that plan is carried out", () =>
  withKernel(async ({ service, db }) => {
    const metric_id = await defined(service, admin, P5);
    const surface = createKernelToolSurface({ kernel: service });
    let plans = 0;
    const counting: KernelToolSurface = {
      ...surface,
      modelToolsFor: (p) =>
        surface.modelToolsFor(p).map((tool) => ({
          ...tool,
          ...(tool.propose && {
            propose(...args) {
              plans++;
              return tool.propose!(...args);
            },
          }),
        })),
    };
    const { provider } = scripted([
      () => [call("certify_metric", { metric_id, id: "p5_headcount", version: "1" })],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider, { surface: counting });
    const events = await converse(agent, admin, { message: "认证这个指标" });
    const { id, change, digest } = ofType(events, "proposal")[0]!.proposal;
    assert.ok(change?.kind === "metric.certify");
    plans = 0;
    const executed = await agent.executeProposal(admin, id, {
      expect_digest: digest,
      overrides: { title: "P5 人数", description: "只含 P5" },
    });
    assert.equal(executed.status, "executed", executed.error_message);
    assert.equal(plans, 1);
    // The digest on file is the reworded one, and everything but the words is what was shown.
    assert.notEqual(executed.digest, digest);
    const official = await service.metrics.inspectMetric(admin, "p5_headcount");
    assert.deepEqual([official.metric.title, official.metric.description], ["P5 人数", "只含 P5"]);
    assert.equal(official.reading.fp, change.reading.fp);
    const behind = await service.metrics.getCertificationRecord(admin, "p5_headcount", "1");
    assert.ok(behind.source === "certified");
    assert.deepEqual(behind.record?.evidence, change.evidence);
  }));

test("a saved view tells how it follows its data, down to each lock when they differ", () =>
  withKernel(async ({ service, db }) => {
    const { boards, plan, run } = toolsOf(service, db, admin);
    const run_id = await runOf(service, admin);
    const follows = async (input: object) => {
      const { title: _, ...change } = await plan("save_view", { run_id, ...input });
      assert.ok(change.kind === "view.save");
      const { logic_mode, vintage_mode, clock_mode } = { ...change } as Record<string, unknown>;
      return [change.follows, logic_mode, vintage_mode, clock_mode];
    };
    assert.deepEqual(await follows({ intent: "live" }), ["live", undefined, undefined, undefined]);
    assert.deepEqual(await follows({ intent: "snapshot" }), [
      "pinned",
      undefined,
      undefined,
      undefined,
    ]);
    const mixed = {
      intent: "custom",
      advanced_pins: { logic_mode: "follow", vintage_mode: "pinned", clock_mode: "relative" },
    };
    const [kind, ...modes] = await follows(mixed);
    assert.equal(kind, "custom");
    const saved = await run("save_view", { run_id, ...mixed });
    assert.ok(saved.ok, JSON.stringify(saved));
    const [view] = await service.views.listArtifacts(admin);
    const locks = [view!.logic_pin.mode, view!.vintage_pin.mode, view!.clock_pin.mode];
    assert.deepEqual(modes, locks);

    // The same is told of a view on its way to a board, saved already or saved along with it.
    const board = await boards.create(admin, { title: "周报", tiles: [] });
    const change = await plan("board", {
      action: "add_tile",
      board_id: board.id,
      tiles: [{ view_id: view!.id }, { run_id }],
    });
    assert.ok(change.kind === "board.write");
    const [logic_mode, vintage_mode, clock_mode] = locks;
    assert.deepEqual(change.tiles, [
      {
        kind: "view",
        view_id: view!.id,
        title: view!.title,
        follows: "custom",
        logic_mode,
        vintage_mode,
        clock_mode,
      },
      { kind: "view", title: HEADCOUNT_UNIT.title, follows: "live" },
    ]);
  }));

test("a view keeps the way its author asked to see it, tells it before it is stored and locks nothing by it", () =>
  withKernel(async ({ service, db }) => {
    const { boards, plan, run } = toolsOf(service, db, admin);
    const run_id = await runOf(service, admin);
    const presentation = {
      default_view: "chart",
      plot: { kind: "rank", measure: "headcount" },
    } as const;
    const opens = { view: "chart", summary: "排行条（在职人数）" };

    const undecided = await plan("save_view", { run_id });
    assert.ok(undecided.kind === "view.save");
    assert.equal(undecided.opens, undefined);
    const change = await plan("save_view", { run_id, presentation });
    assert.ok(change.kind === "view.save");
    assert.deepEqual(change.opens, opens);
    assert.notEqual(change.digest, undecided.digest);

    const drawn = await service.views.saveViewByIntent(admin, { run_id, presentation });
    const plain = await service.views.saveViewByIntent(admin, { run_id });
    assert.deepEqual(drawn.view_spec.presentation, presentation);
    assert.equal(plain.view_spec.presentation, undefined);
    assert.deepEqual(drawn.logic_pin, plain.logic_pin);
    const reopened = await service.queries.runArtifactCard(admin, { artifact_id: drawn.id });
    assert.ok(reopened.ok, JSON.stringify(reopened));
    assert.deepEqual(reopened.payload.view_spec.presentation, presentation);

    const tiles = [
      { run_id, presentation },
      { run_id, presentation: { default_view: "table" } },
      { run_id },
    ];
    const board = await plan("board", { action: "create", title: "周报", tiles });
    assert.ok(board.kind === "board.write");
    assert.deepEqual(
      board.tiles.map((tile) => tile.kind === "view" && tile.opens),
      [opens, { view: "table" }, undefined],
    );
    const made = await run("board", { action: "create", title: "周报", tiles });
    assert.ok(made.ok, JSON.stringify(made));
    const pinned = await boards.pinRun(admin, {
      artifact: { run_id, presentation },
      size: { w: 6, h: 6 },
      board: { kind: "new", title: "看板" },
    });
    const shown = [
      ...(await boards.get(admin, made.structured.board_id as string)).tiles,
      ...pinned.tiles,
    ];
    assert.deepEqual(
      shown.map((t) => t.kind === "artifact" && t.available && t.artifact.view_spec.presentation),
      [presentation, { default_view: "table" }, undefined, presentation],
    );

    const before = written(db);
    for (const input of [
      {
        run_id,
        presentation: { default_view: "chart", plot: { kind: "rank", measure: "org_name" } },
      },
      { run_id, presentation: { default_view: "chart", plot: { kind: "rank", measure: "gone" } } },
      { run_id, presentation: { sort_by: "headcount" } },
      { action: "archive", view_id: drawn.id, presentation },
    ])
      await assert.rejects(service.views.saveViewByIntent(admin, input));
    const placed = {
      action: "create",
      title: "周报",
      tiles: [{ view_id: drawn.id, presentation }],
    };
    assert.equal((await run("board", placed)).ok, false);
    assert.deepEqual(written(db), before);
  }));

test("freezing a board stores the locks it was approved with, or nothing", () =>
  withKernel(async ({ service, db, publish }) => {
    const { boards, plan, run } = toolsOf(service, db, admin);
    const view = async (metric = HEADCOUNT_UNIT.id) =>
      service.views.saveViewByIntent(admin, {
        run_id: await runOf(service, admin, metric),
        intent: "live",
      });
    const live = await view();
    const board = await boards.create(admin, { title: "周报", tiles: [] });
    const place = async (view_id: string) => {
      const added = await run("board", {
        action: "add_tile",
        board_id: board.id,
        tiles: [{ view_id }],
      });
      assert.ok(added.ok, JSON.stringify(added));
    };
    await place(live.id);
    const request = { action: "freeze_report", board_id: board.id };
    const freeze = () => boards.freezing(admin, board.id).plan({});
    const { digest } = await plan("board", request);
    assert.equal((await plan("board", request)).digest, digest);
    const saved = () => written(db)[2]!;
    const views = saved();

    // Newer data moves what would be locked, so an approval given before it no longer stands.
    await publish(VINTAGE_2);
    const planned = await freeze();
    assert.notEqual(planned.planDigest, digest);
    const outdated = await run("board", { ...request, expect_digest: digest });
    assert.ok(!outdated.ok && outdated.error.code === "CONFLICT");

    // A change of the board or of a view it shows after planning refuses the write as a whole.
    await place((await view()).id);
    await assert.rejects(
      store(planned, service.work),
      (e) => (e as { status: number }).status === 409,
    );
    const replanned = await freeze();
    db.prepare("UPDATE kernel_artifact SET updated_at = 'later' WHERE id = ?").run(live.id);
    await assert.rejects(
      store(replanned, service.work),
      (e) => (e as { status: number }).status === 409,
    );
    assert.equal(saved(), views + 1);
    assert.equal((await boards.get(admin, board.id)).preset, "dashboard");

    const approved = await freeze();
    const base = approved.base as {
      views: { artifact_id: string; view: Record<string, object> }[];
    };
    assert.equal(base.views.length, 2);
    await store(approved, service.work);
    const frozen = await boards.get(admin, board.id);
    assert.equal(frozen.preset, "report");
    // Compare the stored locks to the plan, including bindings private to the executor.
    const locked = frozen.tiles.map((tile) => {
      assert.ok(tile.kind === "artifact" && tile.available);
      const artifact = service.views.findArtifact(admin, tile.artifact_id);
      assert.ok(artifact);
      return artifact;
    });
    for (const [i, { view: planned }] of base.views.entries())
      for (const pin of ["logic_pin", "vintage_pin", "clock_pin"] as const) {
        const held = JSON.parse(JSON.stringify(planned[pin]));
        assert.deepEqual(locked[i]![pin], held, pin);
      }
    assert.deepEqual(
      locked.map((v) => [v.logic_pin.mode, v.vintage_pin.mode, v.clock_pin.mode]),
      Array(2).fill(["pinned", "pinned", "fixed"]),
    );
    assert.ok(locked.every((v) => v.vintage_pin.publication_version === VINTAGE_2));
  }));

/**
 * Plans each write, lets something else change what it was planned on, and carries it out: what
 * only the digest knew of would be written all the same.
 */
test("a write is refused when what it was planned on moves before it is stored", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const { views, metrics, work } = service;
    const saved = async (title: string, visibility: "private" | "shared" = "private") =>
      views.saveViewByIntent(admin, {
        run_id: await runOf(service, admin),
        intent: "live",
        title,
        visibility,
      });
    const onto = async (title: string) => (await boards.create(admin, { title, tiles: [] })).id;
    const adding = (board_id: string, view_id: string) =>
      boardWrite(service, admin, boards, { action: "add_tile", board_id, tiles: [{ view_id }] });
    const place = (board_id: string, view_id: string) =>
      manageBoard(service, admin, boards, { action: "add_tile", board_id, tiles: [{ view_id }] });
    const refused = async (
      { plan }: Pick<WriteRequest<unknown>, "plan">,
      meanwhile: () => unknown,
    ) => {
      const planned = await plan({});
      // Same-millisecond mutations must still be caught by content guards, with no delay.
      await meanwhile();
      const before = JSON.stringify(everything(db));
      await assert.rejects(store(planned, work), conflict);
      assert.equal(JSON.stringify(everything(db)), before, "a refused write changes nothing");
      return planned;
    };

    // A view renamed, or archived, between approving a board and storing it.
    const [board, renamed, gone] = [await onto("周报"), await saved("甲"), await saved("乙")];
    const rename = { title: "改过的名字", visibility: "private" } as const;
    await refused(adding(board, renamed.id), () => views.changeArtifact(admin, renamed.id, rename));
    await refused(adding(board, gone.id), () => views.archiveArtifact(admin, gone.id));
    await refused(adding(board, renamed.id), () => place(board, renamed.id));

    // A board that starts to show a view between the approval of its archive and the archive.
    const [first, second] = [await onto("甲板"), await onto("乙板")];
    const shown = await saved("被引用的视图");
    const alone = await refused(views.archival(admin, shown.id), () => place(first, shown.id));
    assert.ok(alone.change.kind === "archive");
    assert.equal(alone.change.consequences.length, 1);
    // One board more, and one in place of another, are both another set of boards.
    await refused(views.archival(admin, shown.id), () => place(second, shown.id));
    await refused(views.archival(admin, shown.id), async () => {
      await boards.archive(admin, second);
      await place(await onto("丙板"), shown.id);
    });
    await refused(views.archival(admin, shown.id), () =>
      views.changeArtifact(admin, shown.id, rename),
    );

    // A board edited under its own archive or freeze.
    const touch = (id: string) => () => place(id, renamed.id);
    await refused(boards.archival(admin, first), touch(first));
    await refused(boards.freezing(admin, first), touch(first));
    await refused(boards.freezing(admin, first), () =>
      views.changeArtifact(admin, renamed.id, { ...rename, title: "又改" }),
    );

    // A metric revised, or archived, under a revision of it or its certification.
    const metric_id = await defined(service, admin, P5);
    const revision = metrics.definition(admin, { ...P6, metric_id });
    await refused(revision, () => defined(service, admin, { ...P5, metric_id, title: "P5 人数" }));
    const certifying = { metric_id, id: "p5_headcount", version: "1" };
    for (const write of [
      metrics.definition(admin, { ...P6, metric_id }),
      metrics.certification(admin, certifying),
    ]) {
      await refused(write, () => metrics.archivePersonalMetric(admin, metric_id));
      db.prepare("UPDATE kernel_unit SET archived_at = NULL WHERE id = ?").run(metric_id);
    }

    // A metric another one calls is as much part of what it was planned on.
    const caller = metrics.definition(admin, {
      title: "半数",
      steps: [
        { id: "called", op: "call", unit_id: metric_id },
        { id: "halved", op: "derive", from: "called", cols: { half: "headcount / 2" } },
        { id: "half", op: "select", from: "halved", cols: ["org_name", "half"] },
      ],
    });
    await refused(caller, () => metrics.archivePersonalMetric(admin, metric_id));
  }));

test("a view of a run is refused once the shared view behind it is no longer its caller's to read", () =>
  withKernel(async ({ service }) => {
    const { views, queries, work } = service;
    const shared = await views.saveViewByIntent(admin, {
      // Of a metric only its author has, so what the reader saves takes a copy of it.
      run_id: await runOf(service, admin, await defined(service, admin, P5)),
      intent: "live",
      visibility: "shared",
    });
    const replay = await queries.runArtifactCard(analystA, { artifact_id: shared.id });
    assert.ok(replay.ok, JSON.stringify(replay));
    const copy = { run_id: replay.payload.run_id, intent: "live" };
    const planned = await views.byIntent(analystA, copy).plan({});
    await views.changeArtifact(admin, shared.id, { title: shared.title, visibility: "private" });
    await assert.rejects(store(planned, work), (e) => (e as { status: number }).status === 404);
    assert.deepEqual(await views.listArtifacts(analystA), []);
  }));

test("new words for a definition are the same change of digest as asking for them outright", () =>
  withKernel(async ({ service }) => {
    const planning = (input: object) => service.metrics.definition(admin, input).plan({});
    const title = "P5 人数";
    const description = "只含 P5";
    const plan = await planning(P5);
    for (const words of [{ title }, { description }, { title, description }]) {
      const reworded = reword(plan, words);
      const asked = await planning({ ...P5, ...words });
      assert.equal(reworded.baseDigest, asked.baseDigest);
      assert.equal(reworded.planDigest, asked.planDigest);
      assert.notEqual(reworded.planDigest, plan.planDigest);
      assert.deepEqual(reworded.change, asked.change);
    }
  }));

test("only an explicitly referenced private working copy accepts direct revisions for this turn", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const make = (title: string, visibility: "private" | "shared" = "private") =>
      boards.create(analystA, {
        title,
        visibility,
        layout_mode: "document",
        tiles: [{ kind: "markdown", markdown_text: "原文", layout: { x: 0, y: 0, w: 12, h: 4 } }],
      });
    const board = await make("月报");
    const other = await make("周报");
    const shared = await make("共享月报", "shared");
    const rewrite = (b: typeof board) =>
      call(
        "board",
        {
          action: "revise",
          board_id: b.id,
          revision: b.revision,
          edits: [{ tile_id: b.tiles[0]!.id, paragraph: 1, before: "原文", after: "新文" }],
        },
        b.id,
      );
    const { provider, requests } = scripted([
      () => [rewrite(other), rewrite(board)],
      () => [say("月报已更新。")],
      () => [rewrite(other)],
      () => [say("等待确认。")],
      () => [rewrite(shared)],
      () => [say("等待确认。")],
      () => [rewrite(other)],
      () => [say("等待确认。")],
    ]);
    const agent = agentFor(service, db, provider, {
      surface: createKernelToolSurface({ kernel: service, boards }),
    });
    const request = (b: typeof board) => ({
      message: "改写正文",
      context: { board_id: b.id },
      direct_edit: { board_id: b.id, revision: b.revision },
    });
    await assert.rejects(
      agent.start(analystA, { ...request(board), context: { board_id: other.id } }),
      /须引用/,
    );
    const events = await converse(agent, analystA, request(board));
    const proposals = ofType(events, "proposal").map((e) => e.proposal);
    assert.deepEqual(
      proposals.map((p) => p.status),
      ["pending", "executed"],
    );
    assert.equal(proposals[1]?.result?.board_id, board.id);
    assert.equal(JSON.parse(requests[1]!.messages.at(-1)!.content!).status, "executed");
    const current = await boards.get(analystA, board.id);
    assert.equal(current.revision, board.revision + 1);
    await assert.rejects(agent.executeProposal(analystA, proposals[1]!.id), /已处理/);
    for (const input of [
      { ...request(other), direct_edit: { board_id: other.id, revision: other.revision + 1 } },
      request(shared),
      { message: "直接修改周报", session_id: sessionOf(events), context: { board_id: other.id } },
    ]) {
      const result = await converse(agent, analystA, input);
      assert.deepEqual(
        ofType(result, "proposal").map((e) => e.proposal.status),
        ["pending"],
      );
    }
    for (const b of [other, shared])
      assert.equal((await boards.get(analystA, b.id)).revision, b.revision);
  }));

test("a rewrite is confirmed against the exact occurrence and revision shown to the reader", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const layout = { x: 0, y: 0, w: 12, h: 4 };
    const before = "同一段。";
    const after = "只修改第二段。";
    const original = ["# 周报", before, before, "- 保留列表"].join("\r\n\r\n");
    const board = await boards.create(analystA, {
      title: "周报",
      visibility: "shared",
      layout_mode: "document",
      tiles: [{ kind: "markdown", markdown_text: original, layout }],
    });
    const tile_id = board.tiles[0]!.id;
    const input = {
      action: "revise",
      board_id: board.id,
      revision: board.revision,
      edits: [{ tile_id, paragraph: 2, before, after }],
    };
    const { provider } = scripted([
      () => [call("board", input, "c1"), call("board", input, "c2")],
      () => [say("请确认。")],
    ]);
    const agent = agentFor(service, db, provider, {
      surface: createKernelToolSurface({ kernel: service, boards }),
    });
    const events = await converse(agent, analystA, { message: "只改第二段" });
    const proposal = ofType(events, "proposal")[0]!.proposal;
    const change = proposal.change;
    assert.ok(change?.kind === "board.write" && change.mode === "revise");
    assert.equal(change.unscoped_text, true);
    assert.deepEqual(change.tiles, [{ ...input.edits[0], kind: "paragraph", position: 2 }]);
    assert.deepEqual((await boards.get(analystA, board.id)).tiles, board.tiles);
    await assert.rejects(manageBoard(service, viewerB, boards, input));
    assert.equal(
      (await agent.executeProposal(analystA, proposal.id, { expect_digest: proposal.digest }))
        .status,
      "executed",
    );
    const updated = await boards.get(analystA, board.id);
    assert.equal(updated.revision, board.revision + 1);
    assert.equal(updated.tiles[0]!.id, tile_id);
    assert.deepEqual(
      updated.tiles.map(
        (t) =>
          t.kind === "markdown" && [
            t.markdown_text,
            t.model_authored,
            t.authored_publication_version,
          ],
      ),
      [
        ["# 周报\r\n\r\n同一段。", undefined, undefined],
        [after, true, undefined],
        ["- 保留列表", undefined, undefined],
      ],
    );
    const session = await agent.getSession(analystA, sessionOf(events));
    assert.ok(session && !session.locked);
    const stale = session.turns.at(-1)!.proposals![1]!;
    assert.equal(stale.change, undefined);
    assert.match(stale.unavailable_reason!, /最新内容/);
    const refused = await agent.executeProposal(analystA, stale.id, {
      expect_digest: stale.digest,
    });
    assert.equal(refused.status, "pending");
    assert.equal(refused.unavailable_reason, stale.unavailable_reason);
    assert.deepEqual((await boards.get(analystA, board.id)).tiles, updated.tiles);
  }));

test("paragraph edits reject ambiguity and structural changes atomically and retain the original evidence", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const size = { w: 6, h: 4 };
    const board_id = boards.addTiles(
      analystA,
      { title: "动态", visibility: "private", preset: "dashboard", layout_mode: "grid" },
      [
        { kind: "markdown", markdown_text: "甲\n\n乙", size, authored_publication_version: "old" },
        { kind: "markdown", markdown_text: "[来源][1]\n\n[1]: /source", size },
      ],
    );
    const original = await boards.get(analystA, board_id);
    const { id: tile_id, layout } = original.tiles[0]!;
    const edit = { tile_id, paragraph: 2, before: "乙", after: "改写" };
    const input = { action: "revise", revision: original.revision, board_id, edits: [edit] };
    const run = (args: object) => manageBoard(service, analystA, boards, { ...input, ...args });
    for (const args of [
      { edits: [edit, edit] },
      { edits: [edit, { ...edit, paragraph: 1, before: "错误原文" }] },
      { edits: [{ ...edit, tile_id: original.tiles[1]!.id, paragraph: 1, before: "[来源][1]" }] },
      { edits: [{ ...edit, tile_id: "missing" }] },
      { title: "额外改名" },
      { revision: undefined },
      ...["# 标题", "- 列表", "分段\n\n另一段", "乙", "   "].map((after) => ({
        edits: [{ ...edit, after }],
      })),
    ])
      await assert.rejects(run(args));
    assert.deepEqual(await boards.get(analystA, board_id), original);
    await run({});
    const revised = await boards.get(analystA, board_id);
    assert.deepEqual(revised.tiles, [
      { ...original.tiles[0]!, markdown_text: "甲\n\n改写" },
      original.tiles[1]!,
    ]);
    const manual = async (markdown_text: string) =>
      (
        await boards.update(analystA, board_id, {
          tiles: [{ id: tile_id, layout, kind: "markdown", markdown_text }],
        })
      ).tiles[0]!;
    const partial = await manual("补充\n\n改写");
    assert.ok(
      partial.kind === "markdown" &&
        partial.model_authored &&
        partial.authored_publication_version === "old",
    );
    const full = await manual("全部重写");
    assert.ok(
      full.kind === "markdown" && !full.model_authored && !full.authored_publication_version,
    );
  }));

test("direct edits follow the turn's own revisions but never create a new view", () =>
  withKernel(async ({ service, db }) => {
    const { boards } = toolsOf(service, db, admin);
    const run_id = await runOf(service, admin);
    const saved = (title: string) =>
      service.views.saveViewByIntent(admin, { run_id, title, intent: "live" });
    const source = await saved("原图");
    const replacement = await saved("替换图");
    const layout = { x: 0, y: 0, w: 12, h: 4 };
    const board = await boards.create(admin, {
      title: "月报",
      layout_mode: "document",
      visibility: "private",
      tiles: [
        { kind: "markdown", markdown_text: "说明", layout },
        { kind: "artifact", artifact_id: source.id, layout: { ...layout, y: 4 } },
      ],
    });
    const text = board.tiles[0]!.id;
    const chart = board.tiles[1]!.id;
    const base = { action: "revise", board_id: board.id, revision: board.revision };
    const { provider } = scripted([
      () => [
        call(
          "board",
          {
            ...base,
            replacements: [{ tile_id: chart, view_id: replacement.id }],
            order: [chart, text],
          },
          "swap",
        ),
      ],
      () => [
        call(
          "board",
          {
            ...base,
            revision: board.revision + 1,
            edits: [{ tile_id: text, paragraph: 1, before: "说明", after: "新说明" }],
          },
          "revise",
        ),
      ],
      () => [
        call(
          "board",
          { ...base, revision: board.revision + 2, replacements: [{ tile_id: chart, run_id }] },
          "create",
        ),
      ],
      () => [say("已换图并更新说明。另存新图还需确认。")],
    ]);
    const agent = agentFor(service, db, provider, {
      surface: createKernelToolSurface({ kernel: service, boards }),
    });
    const before = written(db);
    const events = await converse(agent, admin, {
      message: "先把换好的图移到最前，再改图下说明，最后另存一张新图",
      context: { mentions: [{ kind: "board", id: board.id }] },
      direct_edit: { board_id: board.id, revision: board.revision },
    });
    assert.deepEqual(
      ofType(events, "proposal").map((e) => e.proposal.status),
      ["executed", "executed", "pending"],
    );
    assert.deepEqual(written(db), before);
    const updated = await boards.get(admin, board.id);
    assert.equal(updated.revision, board.revision + 2);
    const [first, second] = updated.tiles;
    assert.ok(
      first?.kind === "artifact" && first.available && first.artifact_id === replacement.id,
    );
    assert.ok(second?.kind === "markdown" && second.markdown_text === "新说明");
  }));

test("one board revision rewrites, replaces and reorders the original items without changing a second board", () =>
  withKernel(async ({ service, db }) => {
    const { boards, plan } = toolsOf(service, db, admin);
    const run_id = await runOf(service, admin);
    const view = await service.views.saveViewByIntent(admin, {
      run_id,
      title: "原图",
      intent: "live",
    });
    const layout = { x: 0, y: 0, w: 12, h: 4 };
    const figure = {
      kind: "artifact",
      artifact_id: view.id,
      layout: { ...layout, y: 4, span: "half" },
    };
    const note = { kind: "markdown", layout, markdown_text: "第一段\n\n第二段" };
    const board = await boards.create(admin, {
      title: "月报",
      layout_mode: "document",
      tiles: [note, figure],
    });
    const other = await boards.create(admin, { title: "另一个引用", tiles: [figure] });
    const text = board.tiles[0]!.id;
    const chart = board.tiles[1]!.id;
    const request = {
      action: "revise",
      board_id: board.id,
      revision: board.revision,
      edits: [{ tile_id: text, paragraph: 2, before: "第二段", after: "修订后的第二段" }],
      replacements: [{ tile_id: chart, run_id, presentation: { default_view: "table" } }],
      order: [chart, text],
    };
    const initial = everything(db);
    const change = await plan("board", request);
    assert.ok(change.kind === "board.write" && change.mode === "revise");
    assert.equal(change.replacements?.[0]?.before.view_id, view.id);
    assert.equal(change.replacements?.[0]?.after.run_id, run_id);
    assert.equal(change.replacements?.[0]?.after.opens?.view, "table");
    assert.deepEqual(
      change.order?.map((t) => [t.tile_id, t.from, t.to]),
      [
        [chart, 2, 1],
        [text, 1, 2],
      ],
    );
    assert.deepEqual(everything(db), initial);
    const approved = await boardWrite(service, admin, boards, request).plan({});
    assert.equal(approved.planDigest, change.digest);
    // A failure after saving the new view must roll back that view as well.
    db.exec(`CREATE TEMP TRIGGER fail_board BEFORE UPDATE ON kernel_board
      BEGIN SELECT RAISE(ABORT, 'cancel revision'); END;`);
    await assert.rejects(store(approved, service.work), /cancel revision/);
    db.exec("DROP TRIGGER fail_board");
    assert.deepEqual(everything(db), initial);
    const { value: result } = await store(approved, service.work);
    assert.equal(result.revision, board.revision + 1);
    const [first, second, third] = result.tiles;
    assert.ok(first?.kind === "artifact" && first.available);
    assert.equal(first.id, chart);
    assert.deepEqual(first.layout, figure.layout);
    assert.notEqual(first.artifact_id, view.id);
    assert.equal(first.artifact.view_spec.presentation?.default_view, "table");
    assert.ok(second?.kind === "markdown" && second.id === text && !second.model_authored);
    assert.ok(
      third?.kind === "markdown" &&
        third.model_authored &&
        third.markdown_text === "修订后的第二段",
    );
    assert.deepEqual((await boards.get(admin, other.id)).tiles, other.tiles);
    await assert.rejects(store(approved, service.work));
    await assert.rejects(manageBoard(service, admin, boards, request), /最新内容/);
  }));

test("grid revisions use visible slots and protect unavailable references, sharing and frozen views", () =>
  withKernel(async ({ service, db }) => {
    const { boards } = toolsOf(service, db, admin);
    const run_id = await runOf(service, admin);
    const make = (
      title: string,
      visibility: "private" | "shared" = "shared",
      intent: "snapshot" | "live" = "snapshot",
    ) => service.views.saveViewByIntent(admin, { run_id, title, visibility, intent });
    const source = await make("来源");
    const next = await make("替换");
    const hidden = await make("已归档");
    const privateView = await make("私有", "private");
    const live = await make("动态", "shared", "live");
    const cell = (x: number, w: number) => ({ x, y: 0, w, h: 6 });
    const board = await boards.create(admin, {
      title: "定稿",
      layout_mode: "grid",
      preset: "report",
      visibility: "shared",
      tiles: [
        { kind: "markdown", markdown_text: "说明", layout: cell(4, 5) },
        { kind: "artifact", artifact_id: source.id, layout: cell(0, 4) },
        { kind: "artifact", artifact_id: hidden.id, layout: cell(9, 3) },
      ],
    });
    const [text, chart, missing] = board.tiles.map((t) => t.id) as [string, string, string];
    db.prepare("UPDATE kernel_artifact SET archived_at=updated_at WHERE id=?").run(hidden.id);
    const input = {
      action: "revise",
      board_id: board.id,
      revision: board.revision,
      order: [text, chart, missing],
      replacements: [{ tile_id: chart, view_id: next.id }],
    };
    const before = everything(db);
    for (const patch of [
      { order: [chart, chart, missing] },
      { order: [text, chart] },
      { order: [missing, chart, text] },
      { order: [text, chart, "foreign"] },
      { order: [chart, text, missing] },
      { replacements: [{ tile_id: chart, view_id: live.id }] },
      { replacements: [{ tile_id: chart, view_id: privateView.id }] },
      { replacements: [...input.replacements, ...input.replacements] },
      { replacements: [{ tile_id: chart, view_id: source.id }] },
      { replacements: [{ tile_id: missing, view_id: next.id }] },
      { replacements: [{ tile_id: text, view_id: next.id }] },
      { replacements: [{ tile_id: chart, view_id: next.id, run_id }] },
      { edits: [{ tile_id: text, paragraph: 1, before: "原文已变", after: "修订" }] },
      { visibility: "private" },
      { revision: undefined },
    ])
      await assert.rejects(manageBoard(service, admin, boards, { ...input, ...patch }));
    await assert.rejects(manageBoard(service, analystA, boards, input));
    assert.deepEqual(everything(db), before);
    const approved = await boardWrite(service, admin, boards, input).plan({});
    db.prepare("UPDATE kernel_artifact SET title=? WHERE id=?").run("改名", next.id);
    await assert.rejects(store(approved, service.work));
    const updated = await manageBoard(service, admin, boards, input);
    assert.deepEqual(
      updated.tiles.map((t) => [t.id, t.layout]),
      [
        [text, cell(0, 4)],
        [chart, cell(4, 5)],
        [missing, cell(9, 3)],
      ],
    );
    const [, replaced, kept] = updated.tiles;
    assert.ok(
      replaced?.kind === "artifact" && replaced.available && replaced.artifact_id === next.id,
    );
    assert.ok(kept?.kind === "artifact" && !kept.available);
  }));

test("manual insertion retains verified model fragments, including an inline split, undo and a paragraph break", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const size = { w: 12, h: 4 };
    const markdown_text = "前**半段后半**段";
    const id = boards.addTiles(
      admin,
      { title: "文档", layout_mode: "document", preset: "dashboard", visibility: "private" },
      [{ kind: "markdown", size, markdown_text, authored_publication_version: "old" }],
    );
    const original = await boards.get(admin, id);
    const source = original.tiles[0]!;
    const chart = await service.views.saveViewByIntent(admin, {
      run_id: await runOf(service, admin),
    });
    const base = { kind: "markdown", id: source.id, layout: source.layout };
    const first = { ...base, markdown_text: "前**半段**" };
    const second = {
      kind: "markdown",
      split_from: source.id,
      markdown_text: "**后半**段",
      layout: { ...source.layout, y: 8 },
    };
    const figure = { kind: "artifact", artifact_id: chart.id, layout: { ...source.layout, y: 4 } };
    for (const invalid of [
      { split_from: "foreign" },
      { markdown_text: "未经核对" },
      { markdown_text: "后半段" },
      { model_authored: true },
    ]) {
      await assert.rejects(
        boards.update(admin, id, {
          revision: original.revision,
          tiles: [first, figure, { ...second, ...invalid }],
        }),
      );
    }
    const split = await boards.update(admin, id, {
      revision: original.revision,
      tiles: [first, figure, second],
    });
    const sourced = (tiles: typeof split.tiles) =>
      tiles.every(
        (t) =>
          t.kind !== "markdown" || (t.model_authored && t.authored_publication_version === "old"),
      );
    assert.ok(sourced(split.tiles));
    assert.equal(new Set(split.tiles.map((t) => t.id)).size, 3);
    assert.equal("split_from" in split.tiles[2]!, false);
    const undo = await boards.update(admin, id, {
      revision: split.revision,
      tiles: [{ ...base, markdown_text }],
    });
    assert.ok(sourced(undo.tiles));
    const lineBreak = await boards.update(admin, id, {
      revision: undo.revision,
      tiles: [{ ...base, markdown_text: "前**半段**\n\n**后半**段" }],
    });
    assert.ok(sourced(lineBreak.tiles));
  }));
