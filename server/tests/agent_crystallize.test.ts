import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { AttributionPayload, CrystalBoxPayload } from "@pa/kernel/protocol";
import { ORTHOGONAL_DIMENSIONS_NOTE } from "@pa/kernel/protocol";
import { AgentRequestError, type KernelAgentService } from "../src/agent/index.ts";
import { attributionSummary, comparisonSummary } from "../src/kernel/brief_board.ts";
import type { AgentTurnView, BoardView } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  agentFor,
  call,
  converse,
  REVOKE_RUN,
  say,
  scripted,
  sessionOf,
  type Step,
} from "./agent_fixture.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const query = (more: object = {}) =>
  call("query", { metrics: ["headcount_by_org"], clock: "2026-10", ...more });
const RECIPE = {
  title: "在职人数（临时）",
  steps: [HEADCOUNT_UNIT.steps[0], HEADCOUNT_UNIT.steps[1]],
};
/** One answer: a certified card, an unnamed recipe and a comparison, each shown after its text. */
const ANSWER: Step[] = [
  () => [query()],
  () => [call("query", { recipe: RECIPE, clock: "2026-10" })],
  () => [query({ clock: "2026-11", compare_to: "mom" })],
  () => [say("人数平稳。\n[E1]\n临时口径如下[E2]。\n[E2]\n环比见下。\n[E3]")],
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
const prose = ({ id }: AgentTurnView, block_index: number) =>
  ({ kind: "prose", turn_id: id, block_index }) as const;
const exhibit = ({ id }: AgentTurnView, evidence_id: string, more: object = {}) => ({
  kind: "exhibit" as const,
  turn_id: id,
  evidence_id,
  ...more,
});
const texts = ({ tiles }: BoardView) =>
  tiles.flatMap((t) =>
    t.kind === "markdown" ? [[t.markdown_text, t.authored_publication_version]] : [],
  );

test("an answer becomes a board in one request: text dated by its cards, cards as views, a comparison in words", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    const board = await agent.crystallizeBrief(analystA, {
      ...REQUEST,
      session_id,
      description: "每周一更新",
      items: [
        prose(turn, 0),
        exhibit(turn, "E1", { save_title: "组织人数", description: "口径见说明" }),
        prose(turn, 2),
        exhibit(turn, "E2", { intent: "snapshot" }),
        exhibit(turn, "E3"),
      ],
    });
    assert.deepEqual(
      [board.title, board.description, board.preset, board.owner],
      ["人数周报", "每周一更新", "dashboard", "self"],
    );
    assert.deepEqual(
      board.tiles.map((t) => t.kind),
      ["markdown", "artifact", "markdown", "artifact", "markdown"],
    );
    const [first, second, comparison] = texts(board);
    assert.deepEqual(
      [first, second],
      [
        ["人数平稳。", VINTAGE_1],
        ["临时口径如下。", VINTAGE_1],
      ],
    );
    assert.match(comparison![0]!, /2026年11月 对比 2026年10月[\s\S]*- Org A · /);
    assert.equal(comparison![1], VINTAGE_1);
    const views = board.tiles.flatMap((t) =>
      t.kind === "artifact" && t.available ? [t.artifact] : [],
    );
    assert.deepEqual(
      views.map((v) => [v.title, v.description, v.vintage_pin.mode, v.clock_pin.mode]),
      [
        ["组织人数", "口径见说明", "latest", "relative"],
        [RECIPE.title, undefined, "pinned", "fixed"],
      ],
      "a view follows the board's preset unless the request says otherwise",
    );
    assert.equal(views[1]!.logic_pin.metrics[0]!.status, "draft", "the recipe became a metric");
    const cells = board.tiles.flatMap(({ layout: { x, y, w, h } }) =>
      Array.from({ length: w * h }, (_, i) => `${x + (i % w)},${y + Math.floor(i / w)}`),
    );
    assert.equal(new Set(cells).size, cells.length, "no two tiles overlap");
    assert.ok(board.tiles.every(({ layout: { x, w } }) => x + w <= 12));
  }));

test("text no card backs is dated by the data current when the board is made", () =>
  withKernel(async ({ service, db, publish }) => {
    const agent = agentFor(
      service,
      db,
      scripted([() => [query()], () => [say("甲。\n[E1]")], () => [say("您好。")]]).provider,
    );
    const { session_id, turn } = await answered(agent);
    const { turn: greeting } = await answered(agent, "你好", session_id);
    await publish(VINTAGE_2);
    const board = await agent.crystallizeBrief(analystA, {
      ...REQUEST,
      session_id,
      items: [prose(turn, 0), prose(greeting, 0)],
    });
    assert.deepEqual(texts(board), [
      ["甲。", VINTAGE_1],
      ["您好。", VINTAGE_2],
    ]);
  }));

test("a board that cannot be written leaves no view or metric behind", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    const before = written(db);
    // A report holds only locked views; the last of these keeps moving, after the others are saved.
    const items = [prose(turn, 0), exhibit(turn, "E2"), exhibit(turn, "E1", { intent: "live" })];
    const report = { ...REQUEST, session_id, preset: "report" };
    await assert.rejects(agent.crystallizeBrief(analystA, { ...report, items }), /定稿汇报/);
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
      [{ ...prose(turn, 0), markdown: "伪造" }],
      [{ ...prose(turn, 0), authored_publication_version: "v999" }],
      [{ ...exhibit(turn, "E3"), summary: "伪造" }],
      [prose(turn, 0), prose(turn, 0)],
      [exhibit(turn, "E1"), exhibit(turn, "E1", { save_title: "又一份" })],
    ])
      await assert.rejects(ask(items), invalid, JSON.stringify(items));
    const missing = refusal("NOT_FOUND", 404);
    for (const item of [
      prose(turn, 1),
      prose(turn, 99),
      exhibit(turn, "E9"),
      { ...prose(turn, 0), turn_id: turn.id - 1 },
      { ...prose(turn, 0), turn_id: 9999 },
      exhibit(failed, "E1"),
    ])
      await assert.rejects(ask([item]), missing, JSON.stringify(item));
    await assert.rejects(
      agent.crystallizeBrief(viewerB, { ...REQUEST, session_id, items: [prose(turn, 0)] }),
      missing,
    );
    assert.deepEqual(written(db), before);
  }));

test("an answer its user may no longer read cannot be kept, even its text alone", () =>
  withKernel(async ({ service, db }) => {
    const agent = agentFor(service, db, scripted(ANSWER).provider);
    const { session_id, turn } = await answered(agent);
    db.prepare(REVOKE_RUN).run(turn.evidence![1]!.run_id);
    for (const item of [prose(turn, 0), exhibit(turn, "E1")])
      await assert.rejects(
        agent.crystallizeBrief(analystA, { ...REQUEST, session_id, items: [item] }),
        refusal("FORBIDDEN", 403),
      );
  }));

test("a comparison in words lists its largest part and counts the rest", () =>
  withKernel(async ({ service }) => {
    const result = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-11",
      compare_to: "mom",
    });
    assert.ok(result.ok);
    const { payload } = result;
    const comparison = payload.comparison!;
    const [delta] = comparison.deltas;
    const deltas = Array.from({ length: 11 }, () => delta!);
    const summary = comparisonSummary(payload, {
      ...comparison,
      overall_delta: undefined,
      deltas,
      suppressed_delta_count: 1,
    });
    assert.equal(summary.match(/^- /gm)!.length, 8);
    assert.match(summary, /另有 3 项变化未列出。/);
    assert.match(summary, /1 项因保护规则隐藏。/);
    assert.doesNotMatch(summary, /未计算差值/);
    const partial = comparisonSummary(payload, { ...comparison, unmatched_reference_count: 2 });
    assert.match(partial, /另有 2 项仅对照有，未计算差值。/);
    const apart = { ...comparison, deltas: [], overall_delta: undefined, comparable: false };
    const { note: _, ...unexplained } = apart;
    assert.match(comparisonSummary(payload as CrystalBoxPayload, unexplained), /两侧无法逐行对比/);
  }));

test("an attribution in words gives its total, its largest groups and what it could not explain", () => {
  const slice = (key: string, delta: number) => ({
    key,
    status: "both" as const,
    share: null,
    current: 1200,
    reference: 1200 - delta,
    delta,
    contribution: delta,
  });
  const payload = {
    run_id: "attr_1",
    base_run_id: "run_1",
    mode: "change",
    title: "在职人数 · 归因拆解",
    measure: { key: "headcount", title: "在职人数" },
    current_label: "2026-11",
    reference_label: "2026-10",
    current_total: 2000,
    reference_total: 1980,
    delta: 20,
    dimensions: [
      {
        key: "org_name",
        title: "组织",
        status: "explained",
        conservation: "additive",
        slices: [slice("Org A", 14), slice("Org B", 8), slice("Org C", 3), slice("Org D", -5)],
        total_slices: 4,
        truncated: false,
      },
      { key: "job_level", title: "职级", status: "suppressed", reason: "受隐私保护，不可分解" },
    ],
  } as unknown as AttributionPayload;
  assert.deepEqual(attributionSummary(payload).split("\n\n"), [
    "**在职人数 · 归因拆解**",
    "在职人数 1,980 → 2,000（+20） · 2026年11月 对比 2026年10月",
    "- 组织（严格加总守恒，贡献）：Org A +14；Org B +8；Org C +3；另有 1 个分组\n- 职级：受隐私保护，不可分解",
    ORTHOGONAL_DIMENSIONS_NOTE,
  ]);
});
