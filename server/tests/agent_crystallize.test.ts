import { strict as assert } from "node:assert";
import { test } from "node:test";
import { AgentRequestError, type KernelAgentService } from "../src/agent/index.ts";
import type { AgentTurnView, BoardView } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  converse,
  REVOKE_RUN,
  runIdFrom,
  say,
  scripted,
  sessionOf,
  type Step,
} from "./agent_fixture.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { analystA, viewerB } = PRINCIPALS;
const query = (more: object = {}) =>
  call("query", { metrics: ["headcount_by_org"], clock: "2026-10", ...more });
const RECIPE = {
  title: "在职人数（临时）",
  steps: [HEADCOUNT_UNIT.steps[0], HEADCOUNT_UNIT.steps[1]],
};
/** One answer: a certified card, an inline metric and a comparison, beside one card only checked. */
const ANSWER: Step[] = [
  () => [query()],
  () => [call("query", { metrics: [{ inline: RECIPE }], clock: "2026-10" })],
  () => [
    query({ clock: "2026-11", compare_to: "mom" }),
    query({ clock: "2026-09", present: false }),
  ],
  () => [say("人数平稳。\n\n环比见卡片。")],
];
const REQUEST = { title: "人数周报", preset: "dashboard", visibility: "private" } as const;

const refusal = (code: string, status: number) => (error: unknown) => {
  assert.ok(error instanceof AgentRequestError, String(error));
  assert.deepEqual([error.code, error.status], [code, status], error.message);
  return true;
};
const count = (db: SqliteDatabase, table: string) =>
  Number(Object.values(db.prepare(`SELECT count(*) FROM ${table}`).get() as object)[0]);
const written = (db: SqliteDatabase) =>
  ["kernel_artifact", "kernel_unit", "kernel_board", "kernel_board_tile"].map((t) => count(db, t));

async function answered(agent: KernelAgentService, message = "人数如何", session_id?: string) {
  const events = await converse(agent, analystA, { message, ...(session_id && { session_id }) });
  const id = sessionOf(events);
  return { session_id: id, turn: (await agent.getSession(analystA, id))!.turns.at(-1)! };
}
const prose = ({ id }: AgentTurnView) => ({ kind: "prose", turn_id: id }) as const;
const card = ({ id, cards }: AgentTurnView, index: number, more: object = {}) => ({
  kind: "card" as const,
  turn_id: id,
  run_id: cards![index]!.run_id,
  ...more,
});
const texts = ({ tiles }: BoardView) =>
  tiles.flatMap((t) =>
    t.kind === "markdown" ? [[t.markdown_text, t.authored_publication_version]] : [],
  );

test("an answer becomes a board in one request: text dated by its cards, cards as views, a live comparison tile", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    const board = await agent.crystallizeBrief(analystA, {
      ...REQUEST,
      session_id,
      description: "每周一更新",
      items: [
        prose(turn),
        card(turn, 0, { save_title: "组织人数", description: "口径见说明" }),
        card(turn, 1, { intent: "snapshot" }),
        card(turn, 2),
      ],
    });
    assert.deepEqual(
      [board.title, board.description, board.preset, board.owner],
      ["人数周报", "每周一更新", "dashboard", "self"],
    );
    assert.deepEqual(
      board.tiles.map((t) => t.kind),
      ["markdown", "artifact", "artifact", "artifact"],
    );
    const [text] = texts(board);
    assert.deepEqual(text, ["人数平稳。\n\n环比见卡片。", VINTAGE_1]);
    const views = board.tiles.flatMap((t) =>
      t.kind === "artifact" && t.available ? [t.artifact] : [],
    );
    assert.deepEqual(
      views.slice(0, 2).map((v) => [v.title, v.description, v.vintage_pin.mode, v.clock_pin.mode]),
      [
        ["组织人数", "口径见说明", "latest", "relative"],
        [RECIPE.title, undefined, "pinned", "fixed"],
      ],
      "a view follows the board's preset unless the request says otherwise",
    );
    assert.equal(
      views[1]!.logic_pin.metrics[0]!.status,
      "draft",
      "the inline metric stays a draft local metric on the saved view",
    );
    assert.equal(count(db, "kernel_unit"), 0, "saving an inline view registers no personal metric");
    assert.equal(views[2]!.view_spec.compare_to, "mom");
    assert.equal(views[2]!.clock_pin.mode, "relative");
    const replay = await service.queries.runArtifactCard(
      analystA,
      { artifact_id: views[2]!.id },
      { compare_to: "yoy" },
    );
    assert.ok(replay.ok && replay.payload.comparison?.kind === "mom");
    const cells = board.tiles.flatMap(({ layout: { x, y, w, h } }) =>
      Array.from({ length: w * h }, (_, i) => `${x + (i % w)},${y + Math.floor(i / w)}`),
    );
    assert.equal(new Set(cells).size, cells.length, "no two tiles overlap");
    assert.ok(board.tiles.every(({ layout: { x, w } }) => x + w <= 12));
  }));

test("text no card backs is dated by the data its turn ran on, not by what is current since", () =>
  withKernel(async ({ service, db, publish }) => {
    const agent = agentFor(
      service,
      db,
      scripted([() => [query()], () => [say("甲。")], () => [say("您好。")]]).provider,
    );
    const { session_id, turn } = await answered(agent);
    const { turn: greeting } = await answered(agent, "你好", session_id);
    await publish(VINTAGE_2);
    const board = await agent.crystallizeBrief(analystA, {
      ...REQUEST,
      session_id,
      layout_mode: "document",
      items: [prose(turn), prose(greeting)],
    });
    assert.equal(board.layout_mode, "document");
    assert.equal(board.preset, "dashboard");
    assert.deepEqual(texts(board), [
      ["甲。", VINTAGE_1],
      ["您好。", VINTAGE_1],
    ]);
    db.exec("UPDATE kernel_agent_turn SET publication_version = NULL");
    const unknown = await agent.crystallizeBrief(analystA, {
      ...REQUEST,
      session_id,
      items: [prose(greeting)],
    });
    assert.deepEqual(texts(unknown), [["您好。", VINTAGE_2]], "an older turn recorded none");
  }));

test("a board that cannot be written leaves no view or metric behind", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    const before = written(db);
    // A report holds only locked views; the last of these keeps moving, after the others are saved.
    const items = [prose(turn), card(turn, 1), card(turn, 0, { intent: "live" })];
    const report = { ...REQUEST, session_id, preset: "report" };
    await assert.rejects(agent.crystallizeBrief(analystA, { ...report, items }), /已定稿/);
    assert.deepEqual(written(db), before);
    const kept = await agent.crystallizeBrief(analystA, { ...report, items: items.slice(0, 2) });
    assert.equal(kept.tiles.length, 2);
  }));

test("a request names content of the caller's own session and can add none of its own", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([...ANSWER, () => [query()], () => [say("  ")]]).provider,
    );
    const { session_id, turn } = await answered(agent);
    const { turn: failed } = await answered(agent, "再来", session_id);
    assert.equal(failed.status, "failed");
    const before = written(db);
    const ask = (items: object[], more: object = {}) =>
      agent.crystallizeBrief(analystA, { ...REQUEST, session_id, items, ...more });
    const invalid = refusal("VALIDATION_ERROR", 400);
    for (const items of [
      [],
      [{ ...prose(turn), markdown: "伪造" }],
      [{ ...prose(turn), authored_publication_version: "v999" }],
      [{ ...card(turn, 2), summary: "伪造" }],
      [prose(turn), prose(turn)],
      [card(turn, 0), card(turn, 0, { save_title: "又一份" })],
    ])
      await assert.rejects(ask(items), invalid, JSON.stringify(items));
    const missing = refusal("NOT_FOUND", 404);
    const { run_id: checked } = db
      .prepare("SELECT run_id FROM kernel_agent_turn_run ORDER BY rowid DESC LIMIT 1 OFFSET 1")
      .get() as { run_id: string };
    for (const item of [
      { ...card(turn, 0), run_id: checked },
      { ...prose(turn), turn_id: turn.id - 1 },
      { ...prose(turn), turn_id: 9999 },
      card(failed, 0),
    ])
      await assert.rejects(ask([item]), missing, JSON.stringify(item));
    await assert.rejects(
      agent.crystallizeBrief(viewerB, { ...REQUEST, session_id, items: [prose(turn)] }),
      missing,
    );
    assert.deepEqual(written(db), before);
  }));

test("an answer its user may no longer read cannot be kept, even its text alone", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    db.prepare(REVOKE_RUN).run(turn.cards![1]!.run_id);
    for (const item of [prose(turn), card(turn, 0)])
      await assert.rejects(
        agent.crystallizeBrief(analystA, { ...REQUEST, session_id, items: [item] }),
        refusal("FORBIDDEN", 403),
      );
  }));

test("诊断对比卡不能随正文和视图写入看板，拒绝后不留下部分内容", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(
      service,
      db,
      scripted([
        () => [query()],
        (request) => [query({ clock: "2026-11", compare_to: runIdFrom(request) })],
        () => [say("历史对比如上。")],
      ]).provider,
    );
    const { session_id, turn } = await answered(agent);
    assert.deepEqual(
      turn.cards?.map((c) => c.view_unsupported),
      [undefined, true],
    );
    const before = written(db);
    await assert.rejects(
      agent.crystallizeBrief(analystA, {
        ...REQUEST,
        session_id,
        items: [prose(turn), card(turn, 0), card(turn, 1)],
      }),
      { code: "VALIDATION_ERROR", message: /诊断对比卡不支持存为视图/ },
    );
    assert.deepEqual(written(db), before);
  }));
