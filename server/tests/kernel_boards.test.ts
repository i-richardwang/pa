import { hasDrilldown } from "@pa/kernel/protocol";
import { strict as assert } from "node:assert";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "bun:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { activeGroupBy, type KernelRow } from "@pa/kernel";
import { AgentSessionStore } from "../src/agent/store.ts";
import { boardMonthClock, KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { Principal } from "../src/platform/principal.ts";
import { type BoardTileView, type LogicPin, nextTileLayout } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  CATALOG,
  certifyDefinition,
  certifyHeadcountV2,
  HEADCOUNT_V2,
  MONTHLY_PLAN,
  PRINCIPALS,
  seal,
  VINTAGE_1,
  VINTAGE_2,
  singleCall,
  withKernel,
  defineAndQuery,
  filteredHeadcount,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const layout = (x = 0, y = 0, w = 6, h = 4) => ({ x, y, w, h });
const plain = (rows: KernelRow[]) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])));

async function rejectsWith(promise: Promise<unknown>, status: number, message?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof KernelRequestError, String(error));
    assert.equal(error.status, status, error.message);
    if (message) assert.match(error.message, message);
    return true;
  });
}

async function saveArtifact(
  service: KernelService,
  principal: Principal,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const run = await service.queries.runAlgebraicQuery(principal, {
    metrics: ["headcount_by_org"],
    clock: "2026-10",
  });
  assert.ok(run.ok, JSON.stringify(run));
  const saved = await service.views.saveArtifact(principal, {
    run_id: run.payload.run_id,
    ...extra,
  });
  return saved.id;
}

const artifactRecord = (service: KernelService, principal: Principal, id: string) =>
  service.views.findArtifact(principal, id)!;

const rowCount = (db: SqliteDatabase, table: string) =>
  Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);

const auditCount = (db: SqliteDatabase, action: string) =>
  Number(
    (
      db.prepare("SELECT count(*) AS n FROM kernel_audit_log WHERE action = ?").get(action) as {
        n: number;
      }
    ).n,
  );

const pinnedVersion = (pin: LogicPin) => pin.metrics.map((m) => m.version).join("+");

function artifactTileOf(tiles: BoardTileView[]) {
  const tile = tiles.find((t) => t.kind === "artifact");
  assert.ok(tile?.kind === "artifact");
  return tile;
}

test("migration 0009 enforces tile shape and cascades board and session deletion", () =>
  withKernel(async ({ db }) => {
    db.prepare("INSERT INTO kernel_board(id, owner_id, title) VALUES ('b1', 'u1', 'Board')").run();
    const tile = db.prepare(
      "INSERT INTO kernel_board_tile(id, board_id, kind, artifact_id, markdown_text, layout_json) VALUES (?, 'b1', ?, ?, ?, ?)",
    );
    assert.throws(() => tile.run("t1", "markdown", null, null, "{}"));
    assert.throws(() => tile.run("t1", "artifact", null, "text", "{}"));
    assert.throws(() => tile.run("t1", "markdown", null, "text", "{not json"));
    assert.throws(() =>
      db
        .prepare(
          "INSERT INTO kernel_board(id, owner_id, title, preset) VALUES ('b2', 'u1', 'B', 'x')",
        )
        .run(),
    );
    tile.run("t1", "markdown", null, "text", "{}");
    db.prepare("DELETE FROM kernel_board WHERE id = 'b1'").run();
    assert.equal(rowCount(db, "kernel_board_tile"), 0);

    db.prepare(
      "INSERT INTO kernel_agent_session(id, user_id, title, grant_json) VALUES ('s1', 'u1', 'S', '{}')",
    ).run();
    const turn = db.prepare(
      "INSERT INTO kernel_agent_turn(session_id, role, content, messages_json) VALUES ('s1', ?, 'hi', ?)",
    );
    assert.throws(() => turn.run("system", "[]"));
    assert.throws(() => turn.run("user", "not json"));
    turn.run("user", "[]");
    db.prepare("DELETE FROM kernel_agent_session WHERE id = 's1'").run();
    assert.equal(rowCount(db, "kernel_agent_turn"), 0);
  }));

test("boards support owner-only CRUD with stable tile identity and grid-checked layouts", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const artifact = await saveArtifact(service, admin, { title: "组织在职人数" });
    const board = await boards.create(admin, {
      title: "经营周报",
      tiles: [
        { kind: "artifact", artifact_id: artifact, layout: layout() },
        { kind: "markdown", markdown_text: "本周要点", layout: layout(6) },
      ],
    });
    assert.equal(board.preset, "dashboard");
    assert.equal(board.visibility, "private");
    assert.equal(board.owner, "self");
    assert.deepEqual(
      board.tiles.map((t) => [t.kind, t.position]),
      [
        ["artifact", 0],
        ["markdown", 1],
      ],
    );
    const shown = artifactTileOf(board.tiles);
    assert.ok(shown.available);
    assert.equal(shown.artifact.title, "组织在职人数");

    await assert.rejects(
      boards.create(admin, {
        title: "越界",
        tiles: [{ kind: "markdown", markdown_text: "x", layout: layout(8, 0, 6) }],
      }),
      /x \+ w ≤ 12/,
    );
    await rejectsWith(
      boards.create(admin, {
        title: "缺卡",
        tiles: [{ kind: "artifact", artifact_id: "missing", layout: layout() }],
      }),
      404,
    );

    const [first, second] = board.tiles;
    const reordered = await boards.update(admin, board.id, {
      title: "经营周报（新）",
      description: "每周一更新",
      tiles: [
        { id: second!.id, kind: "markdown", markdown_text: "更新要点", layout: layout() },
        { id: first!.id, kind: "artifact", artifact_id: artifact, layout: layout(6) },
      ],
    });
    assert.equal(reordered.title, "经营周报（新）");
    assert.equal(reordered.description, "每周一更新");
    assert.deepEqual(
      reordered.tiles.map((t) => [t.id, t.position]),
      [
        [second!.id, 0],
        [first!.id, 1],
      ],
    );
    await rejectsWith(
      boards.update(admin, board.id, {
        tiles: [{ id: "foreign", kind: "markdown", markdown_text: "x", layout: layout() }],
      }),
      400,
    );
    await rejectsWith(
      boards.update(admin, board.id, {
        tiles: [
          { id: first!.id, kind: "markdown", markdown_text: "x", layout: layout() },
          { id: first!.id, kind: "markdown", markdown_text: "y", layout: layout(6) },
        ],
      }),
      400,
    );

    await rejectsWith(boards.get(analystA, board.id), 404);
    await rejectsWith(boards.update(analystA, board.id, { title: "x" }), 404);
    assert.deepEqual(await boards.list(analystA), []);
    assert.deepEqual(
      (await boards.list(admin, { search: "周报" })).map((b) => [b.id, b.tile_count]),
      [[board.id, 2]],
    );
    assert.deepEqual(await boards.list(admin, { scope: "shared" }), []);

    const archived = await boards.archive(admin, board.id);
    assert.equal(archived.archived, true);
    assert.deepEqual(await boards.list(admin), []);
    await rejectsWith(boards.update(admin, board.id, { title: "x" }), 409, /已归档/);
  }));

test("lists of views, boards and conversations hold every entry, however many there are", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    await saveArtifact(service, admin);
    await boards.create(admin, { title: "周报" });
    const copies = (table: string) => {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[])
        .map((c) => c.name)
        .filter((name) => name !== "id");
      db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
        INSERT INTO ${table}(id,${columns}) SELECT 'copy_' || i,${columns} FROM ${table}, n`);
    };
    copies("kernel_artifact");
    copies("kernel_board");
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 201)
      INSERT INTO kernel_agent_session(id,user_id,title,grant_json)
      SELECT 'session_' || i,'${admin.userId}','对话','{}' FROM n`);
    assert.equal((await service.views.listArtifacts(admin)).length, 201);
    assert.equal((await boards.list(admin)).length, 201);
    assert.equal(new AgentSessionStore(db).list(admin.userId).length, 201);
  }));

test("shared boards hold only shared artifacts and never disclose tiles a viewer cannot read", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const shared = await saveArtifact(service, admin, {
      visibility: "shared",
      vintage_mode: "latest",
    });
    const personal = await saveArtifact(service, admin, { title: "私有卡片" });
    await rejectsWith(
      boards.create(admin, {
        title: "团队看板",
        visibility: "shared",
        tiles: [{ kind: "artifact", artifact_id: personal, layout: layout() }],
      }),
      409,
      /共享看板不能包含私有视图「私有卡片」/,
    );
    const privateBoard = await boards.create(admin, {
      title: "草稿",
      tiles: [{ kind: "artifact", artifact_id: personal, layout: layout() }],
    });
    await rejectsWith(
      boards.update(admin, privateBoard.id, { visibility: "shared" }),
      409,
      /共享看板不能包含私有视图/,
    );
    await rejectsWith(service.views.archiveArtifact(admin, personal), 409, /这个视图固定在看板里/);

    const board = await boards.create(admin, {
      title: "团队看板",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: shared, layout: layout() }],
    });
    const listed = await boards.list(analystA, { scope: "shared" });
    assert.deepEqual(
      listed.map((b) => [b.id, b.owner]),
      [[board.id, "shared"]],
    );
    assert.ok(artifactTileOf((await boards.get(analystA, board.id)).tiles).available);
    await rejectsWith(boards.update(analystA, board.id, { title: "x" }), 403);
    await rejectsWith(boards.freezeAsReport(analystA, board.id), 403);

    await service.views.archiveArtifact(admin, shared);
    const hidden = await boards.get(analystA, board.id);
    const tile = artifactTileOf(hidden.tiles);
    assert.equal(tile.available, false);
    assert.deepEqual(hidden.org_sources, []);
    assert.deepEqual(hidden.latest_org_sources, []);
    assert.doesNotMatch(JSON.stringify(hidden), new RegExp(shared));
    await rejectsWith(boards.update(admin, board.id, { tiles: [] }), 409);
    const moved = await boards.update(admin, board.id, {
      tiles: [{ id: tile.id, kind: "retain", layout: layout(6) }],
    });
    assert.equal(artifactTileOf(moved.tiles).available, false);
    assert.deepEqual(moved.tiles[0].layout, layout(6));
    await rejectsWith(
      service.views.changeArtifact(admin, shared, { title: "archived", visibility: "private" }),
      409,
    );
    await service.views.changeArtifact(admin, shared, { restore: true });
    await rejectsWith(
      service.views.changeArtifact(analystA, shared, { title: "changed", visibility: "private" }),
      403,
    );
    await rejectsWith(
      service.views.changeArtifact(admin, shared, { title: "updated", visibility: "private" }),
      409,
      /正用于共享看板/,
    );
    await service.views.changeArtifact(admin, shared, { title: "updated", visibility: "shared" });
    assert.equal(artifactTileOf((await boards.get(analystA, board.id)).tiles).available, true);
    await service.views.archiveArtifact(admin, shared);
    assert.deepEqual(
      (await boards.update(admin, board.id, { tiles: [], clear_unavailable: true })).tiles,
      [],
    );
  }));

test("one unavailable tile can be dropped by name while the others stay protected", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const [kept, dropped] = [
      await saveArtifact(service, admin, { title: "保留", vintage_mode: "latest" }),
      await saveArtifact(service, admin, { title: "移出", vintage_mode: "latest" }),
    ];
    const board = await boards.create(admin, {
      title: "经营周报",
      tiles: [kept, dropped].map((artifact_id, i) => ({
        kind: "artifact",
        artifact_id,
        layout: layout(i * 6),
      })),
    });
    const [keptTile, droppedTile] = board.tiles.map((t) => t.id);
    await service.views.archiveArtifact(admin, kept);
    await service.views.archiveArtifact(admin, dropped);

    const retained = [{ id: keptTile, kind: "retain", layout: layout() }];
    for (const patch of [
      { tiles: retained },
      { tiles: retained, clear_unavailable: false },
      { tiles: retained, clear_unavailable: [keptTile] },
      { tiles: [], clear_unavailable: [droppedTile] },
      { tiles: [{ kind: "markdown", markdown_text: "替换", layout: layout() }] },
    ])
      await rejectsWith(boards.update(admin, board.id, patch), 409, /有视图已不可用/);
    assert.equal((await boards.get(admin, board.id)).tiles.length, 2);

    const updated = await boards.update(admin, board.id, {
      revision: board.revision,
      tiles: retained,
      clear_unavailable: [droppedTile],
    });
    assert.deepEqual(
      updated.tiles.map((t) => [t.id, t.kind === "artifact" && t.available]),
      [[keptTile, false]],
    );
    await service.views.changeArtifact(admin, kept, { restore: true });
    assert.equal(artifactTileOf((await boards.get(admin, board.id)).tiles).available, true);
  }));

test("a run is pinned onto a new or existing board with its saved view, in one audited step", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const { run_id } = run.payload;
    const created = await boards.pinRun(admin, {
      artifact: { run_id, title: "在职人数快照", visibility: "shared" },
      size: { w: 4, h: 4 },
      board: { kind: "new", title: "新看板", visibility: "shared" },
    });
    assert.deepEqual(
      [created.title, created.visibility, created.revision],
      ["新看板", "shared", 1],
    );
    const first = artifactTileOf(created.tiles);
    assert.ok(first.available);
    assert.deepEqual([first.artifact.title, first.artifact.visibility], ["在职人数快照", "shared"]);
    assert.deepEqual(first.layout, layout(0, 0, 4, 4));

    const appended = await boards.pinRun(admin, {
      artifact: { run_id, visibility: "shared", vintage_mode: "pinned", clock_mode: "fixed" },
      size: { w: 8, h: 8 },
      board: { kind: "existing", id: created.id, revision: created.revision },
    });
    assert.equal(appended.revision, 2);
    assert.deepEqual(appended.tiles[0], created.tiles[0]);
    assert.deepEqual(appended.tiles[1]?.layout, layout(4, 0, 8, 8));
    assert.equal(rowCount(db, "kernel_artifact"), 2);
    assert.deepEqual(
      db
        .prepare(
          "SELECT action, target_id, run_id FROM kernel_audit_log WHERE action LIKE 'board_%' OR action LIKE 'artifact_%'",
        )
        .all()
        .map((entry) => ({ ...(entry as object) })),
      [1, 2].map(() => ({ action: "board_pin", target_id: created.id, run_id })),
    );
  }));

test("a document insertion follows position and preserves existing grid coordinates", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const board = await boards.create(admin, {
      title: "汇报",
      preset: "report",
      tiles: ["首段", "次段"].map((text, i) => ({
        kind: "markdown",
        markdown_text: text,
        layout: layout(6 * i, 0, 6, 4),
      })),
    });
    const updated = await boards.pinRun(admin, {
      artifact: {
        run_id: run.payload.run_id,
        logic_mode: "pinned",
        vintage_mode: "pinned",
        clock_mode: "fixed",
      },
      size: { w: 6, h: 8 },
      board: {
        kind: "existing",
        id: board.id,
        revision: board.revision,
        after_tile_id: board.tiles[0]!.id,
      },
    });
    assert.deepEqual(
      updated.tiles.map((t) => [t.kind, t.layout]),
      [
        ["markdown", layout()],
        ["artifact", layout(0, 4, 12, 8)],
        ["markdown", layout(6)],
      ],
    );
  }));

test("a pin saves the split document and the view together or leaves both untouched", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const { run_id } = run.payload;
    const line = (text: string, x: number) => ({
      kind: "markdown",
      markdown_text: text,
      layout: layout(x),
    });
    const board = await boards.create(admin, {
      title: "动态报告",
      layout_mode: "document",
      tiles: [line("上下", 6)],
    });
    const id = board.tiles[0]!.id;
    const draft = [{ ...line("上", 6), id }, line("下", 0)];
    const pin = (
      target: { id: string; revision: number },
      tiles: object[],
      index: number,
      extra: object = {},
    ) =>
      boards.pinRun(admin, {
        artifact: { run_id, vintage_mode: "latest" },
        size: { w: 6, h: 8 },
        board: {
          kind: "existing",
          id: target.id,
          revision: target.revision,
          document: { tiles, index },
          ...extra,
        },
      });
    const grid = await boards.create(admin, { title: "经营" });
    await rejectsWith(pin(grid, [], 0), 400, /只有文档/);
    await assert.rejects(pin(board, draft, 3), /超出/);
    await assert.rejects(pin(board, draft, 0, { after_tile_id: id }), /插入位置/);
    await rejectsWith(pin(board, [draft[0]!, draft[0]!], 1), 400, /不能重复/);
    assert.deepEqual(await boards.get(admin, board.id), board);
    assert.equal(rowCount(db, "kernel_artifact"), 0);

    const saved = await pin(board, draft, 1);
    assert.equal(saved.revision, board.revision + 1);
    assert.deepEqual(
      saved.tiles.map((t) => (t.kind === "artifact" ? "图" : t.markdown_text)),
      ["上", "图", "下"],
    );
    assert.equal(saved.tiles[0]!.id, id);
    const chart = artifactTileOf(saved.tiles);
    assert.ok(chart.available);
    assert.equal(chart.artifact.vintage_pin.mode, "latest");
    await rejectsWith(pin(board, draft, 1), 409, /刚在别处/);
    const updated = await boards.update(admin, board.id, {
      revision: saved.revision,
      tiles: [
        { ...draft[0], markdown_text: "前言" },
        { kind: "retain", id: chart.id, layout: { ...chart.layout, span: "half" } },
        { ...draft[1], id: saved.tiles[2]!.id },
      ],
    });
    const frozen = await boards.cloneFreeze(admin, board.id);
    assert.equal(frozen.layout_mode, "document");
    assert.equal(frozen.preset, "report");
    assert.deepEqual(
      frozen.tiles.map((t) => t.layout),
      [layout(6), { ...chart.layout, span: "half" }, layout()],
    );
    await rejectsWith(boards.update(admin, frozen.id, { preset: "dashboard" }), 409, /已定稿/);
    await service.views.archiveArtifact(admin, chart.artifact_id);
    const count = rowCount(db, "kernel_artifact");
    await rejectsWith(pin(updated, draft, 1), 409, /有视图已不可用/);
    assert.equal(rowCount(db, "kernel_artifact"), count);
    const next = await pin(updated, [{ kind: "retain", id: chart.id, layout: chart.layout }], 0);
    assert.ok(next.tiles[1]?.kind === "artifact" && !next.tiles[1].available);
    assert.doesNotMatch(JSON.stringify(next), new RegExp(chart.artifact_id));
  }));

test("a pin that the board refuses leaves neither a saved view nor a board behind", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const run = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
    });
    assert.ok(run.ok);
    const { run_id } = run.payload;
    const note = { kind: "markdown", markdown_text: "说明", layout: layout() };
    const board = await boards.create(admin, { title: "看板", tiles: [note] });
    const full = await boards.create(admin, {
      title: "满员",
      tiles: Array.from({ length: 100 }, (_, i) => ({ ...note, layout: layout(0, i, 12, 1) })),
    });
    const report = await boards.create(admin, { title: "定稿", preset: "report", tiles: [note] });
    const theirs = await boards.create(analystA, { title: "他人看板", visibility: "shared" });
    const existing = ({ id, revision }: { id: string; revision: number }) => ({
      kind: "existing",
      id,
      revision,
    });
    const counts = () =>
      ["kernel_artifact", "kernel_board", "kernel_board_tile"].map((t) => rowCount(db, t));
    const before = counts();
    const pin = (target: unknown, artifact: Record<string, unknown> = {}) =>
      boards.pinRun(admin, {
        artifact: { run_id, ...artifact },
        size: { w: 6, h: 8 },
        board: target,
      });

    await rejectsWith(
      pin({ ...existing(board), revision: board.revision + 1 }),
      409,
      /刚在别处改过/,
    );
    await rejectsWith(pin({ ...existing(board), after_tile_id: "missing" }), 409, /刚在别处改过/);
    await rejectsWith(pin(existing(full)), 400, /最多容纳 100 个瓦片/);
    const live = { vintage_mode: "latest" };
    await rejectsWith(pin(existing(report), live), 409, /只能放固定不变的视图/);
    await rejectsWith(pin(existing(theirs)), 403);
    await rejectsWith(pin(existing({ id: "missing", revision: 1 })), 404);
    await rejectsWith(pin({ kind: "new", title: "共享", visibility: "shared" }), 409, /私有视图/);
    await rejectsWith(
      pin({ kind: "new", title: "定稿", preset: "report" }, live),
      409,
      /只能放固定不变的视图/,
    );
    await assert.rejects(pin({ kind: "new", title: " " }));
    db.exec(
      "CREATE TRIGGER refuse_tile BEFORE INSERT ON kernel_board_tile BEGIN SELECT RAISE(ABORT, 'blocked'); END",
    );
    await assert.rejects(pin(existing(board)), /blocked/);
    await assert.rejects(pin({ kind: "new", title: "新看板" }), /blocked/);
    db.exec("DROP TRIGGER refuse_tile");

    assert.deepEqual(counts(), before);
    assert.equal((await boards.get(admin, board.id)).revision, board.revision);
    assert.deepEqual(await service.views.listArtifacts(admin), []);
  }));

test("a new tile lands beside the last row when it fits there, else at the left edge", () => {
  const at = (...layouts: ReturnType<typeof layout>[]) => layouts.map((l) => ({ layout: l }));
  const standard = { w: 6, h: 8 };
  assert.deepEqual(nextTileLayout([], standard), layout(0, 0, 6, 8));
  assert.deepEqual(nextTileLayout(at(layout(0, 0, 6, 8)), standard), layout(6, 0, 6, 8));
  assert.deepEqual(
    nextTileLayout(at(layout(0, 0, 6, 8), layout(6, 0, 6, 8)), standard),
    layout(0, 8, 6, 8),
  );
  // The columns beside the last row are still held by a taller tile that started above it.
  assert.deepEqual(
    nextTileLayout(at(layout(6, 0, 6, 12), layout(0, 4, 6, 8)), standard),
    layout(0, 12, 6, 8),
  );
  const tall = at(layout(0, 0, 4, 12), layout(4, 0, 4, 6));
  assert.deepEqual(nextTileLayout(tall, { w: 4, h: 8 }), layout(8, 0, 4, 8));
  assert.deepEqual(nextTileLayout(tall, standard), layout(0, 12, 6, 8));
  assert.deepEqual(
    nextTileLayout(at(layout(0, 0, 4, 4), layout(4, 0, 8, 12)), { w: 4, h: 4 }),
    layout(0, 4, 4, 4),
  );
});

test("the board describes every readable source before running any tiles, respecting vintage previews", () =>
  withKernel(async ({ db, service, publish, dir }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const snapshot = "20261205T000000Z";
    await publish(snapshot, {
      catalog: {
        sources: {
          ...CATALOG.sources,
          hc_plan: {
            ...CATALOG.sources.hc_plan,
            title: "早期编制",
            org_scope: { org_column: "org_name", context_label: "编制组织" },
          },
        },
      },
    });
    const plan = await defineAndQuery(service, admin, MONTHLY_PLAN, "2026-12", ["plan_month"]);
    assert.ok(plan.ok, JSON.stringify(plan));
    const saved = await service.views.saveArtifact(admin, {
      run_id: plan.payload.run_id,
      vintage_mode: "pinned",
      logic_mode: "pinned",
      clock_mode: "fixed",
    });
    const staff = await saveArtifact(service, admin);
    const board = await boards.create(admin, {
      title: "编制和在职",
      tiles: [
        { kind: "artifact", artifact_id: staff, layout: layout() },
        { kind: "artifact", artifact_id: saved.id, layout: layout(6) },
      ],
    });
    const people = { id: "staff", title: "员工月末快照", level: "department" };
    const planned = { id: "hc_plan", title: "早期编制", level: "organization" };
    assert.deepEqual(board.org_sources, [people, planned]);
    assert.deepEqual(board.latest_org_sources, board.org_sources);
    await publish(VINTAGE_2, {
      catalog: {
        sources: {
          ...CATALOG.sources,
          hc_plan: {
            ...CATALOG.sources.hc_plan,
            org_scope: { org_column: "org_name", context_label: "编制组织" },
          },
        },
      },
    });
    const advanced = await boards.get(admin, board.id);
    assert.deepEqual(advanced.org_sources, board.org_sources);
    assert.deepEqual(advanced.latest_org_sources, [people, { ...planned, title: "编制计划" }]);
    assert.equal(auditCount(db, "board_tile_run"), 0);
    await rename(join(dir, "data", "versions", snapshot), join(dir, "removed"));
    const lost = await boards.get(admin, board.id);
    assert.equal(lost.org_sources, null);
    assert.deepEqual(lost.latest_org_sources, advanced.latest_org_sources);
  }));

test("tile runs only narrow the caller's grant and leave the artifact pins unchanged", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const artifact = await saveArtifact(service, admin, { visibility: "shared" });
    const before = artifactRecord(service, admin, artifact);
    const board = await boards.create(admin, {
      title: "全局看板",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: artifact, layout: layout() }],
    });
    const tile_id = board.tiles[0]!.id;
    const run = (p: Principal, extra: Record<string, unknown> = {}) =>
      boards.runTile(p, { board_id: board.id, tile_id, ...extra });

    const full = await run(admin);
    assert.deepEqual(plain(full.payload.rows), [
      { org_name: "Org A", headcount: 6 },
      { org_name: "Org B", headcount: 4 },
    ]);
    assert.equal(full.resolved_pins.clock.mode, "fixed");
    const orgB = { kind: "scoped", organizations: ["Org B"] };
    const narrowed = await run(admin, { org_scope: [orgB] });
    assert.deepEqual(plain(narrowed.payload.rows), [{ org_name: "Org B", headcount: 4 }]);

    const own = await run(analystA);
    assert.deepEqual(plain(own.payload.rows), [{ org_name: "Org A", headcount: 6 }]);
    // Org-grant ∩ department-filter inside Org A narrows cleanly instead of collapsing to 0 rows.
    const inOrgDept = await run(analystA, {
      org_scope: [{ kind: "scoped", department_ids: ["D11"] }],
    });
    assert.deepEqual(plain(inOrgDept.payload.rows), [{ org_name: "Org A", headcount: 3 }]);
    const foreignDept = await run(analystA, {
      org_scope: [{ kind: "scoped", department_ids: ["D20"] }],
    });
    assert.deepEqual(foreignDept.payload.rows, []);
    // A viewport outside the grant intersects to nothing: a replay never asks the directory.
    const outside = await run(analystA, { org_scope: [orgB] });
    assert.deepEqual(outside.payload.rows, []);
    assert.deepEqual(outside.payload.view_spec.org_scope, [orgB]);

    // A tile whose own view is scoped keeps that scope under every viewport: both clauses hold.
    const orgA = { kind: "scoped", organizations: ["Org A"] };
    const scopedRun = await service.queries.runAlgebraicQuery(admin, {
      metrics: ["headcount_by_org"],
      clock: "2026-10",
      org_scope: [orgA],
    });
    assert.ok(scopedRun.ok);
    const scopedBoard = await boards.pinRun(admin, {
      artifact: {
        run_id: scopedRun.payload.run_id,
        visibility: "shared",
        title: "十月 A 组织人数",
        description: "A 组织全部部门",
      },
      size: { w: 6, h: 4 },
      board: { kind: "new", title: "Org A 看板", visibility: "shared" },
    });
    const scopedTile = { board_id: scopedBoard.id, tile_id: scopedBoard.tiles[0]!.id };
    assert.deepEqual(plain((await boards.runTile(admin, scopedTile)).payload.rows), [
      { org_name: "Org A", headcount: 6 },
    ]);
    const d11 = { kind: "scoped", department_ids: ["D11"] };
    const layered = await boards.runTile(admin, { ...scopedTile, org_scope: [d11] });
    assert.deepEqual(plain(layered.payload.rows), [{ org_name: "Org A", headcount: 3 }]);
    assert.deepEqual(layered.payload.view_spec.org_scope, [orgA, d11]);
    assert.equal(layered.payload.title, scopedRun.payload.title);
    assert.equal(layered.payload.description, undefined);
    assert.deepEqual(
      (await boards.runTile(admin, { ...scopedTile, org_scope: [orgB] })).payload.rows,
      [],
    );
    // Repeating the tile's own clause adds nothing, and another grant sees none of its rows.
    const repeated = await boards.runTile(admin, { ...scopedTile, org_scope: [orgA] });
    assert.deepEqual(repeated.payload.view_spec.org_scope, [orgA]);
    assert.equal(repeated.payload.title, "十月 A 组织人数");
    assert.equal(repeated.payload.description, "A 组织全部部门");
    const restored = await service.queries.rerunCard(admin, {
      run_id: layered.payload.run_id,
      org_scope: [orgA],
    });
    assert.ok(restored.ok);
    assert.deepEqual(restored.payload.view_spec, repeated.payload.view_spec);
    assert.deepEqual((await boards.runTile(viewerB, scopedTile)).payload.rows, []);

    const trial = await run(admin, { clock: "2026-11" });
    assert.equal(trial.resolved_pins.clock.mode, "trial");
    assert.deepEqual(trial.payload.meta.clock_points, ["2026-11"]);
    assert.deepEqual(artifactRecord(service, admin, artifact), before);
  }));

test("card actions keep the viewport's scope and the historical vintage of board tile runs", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const certifiedId = await saveArtifact(service, admin, { visibility: "shared" });
    const forked = await defineAndQuery(
      service,
      admin,
      filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数"),
      "2026-10",
    );
    assert.ok(forked.ok);
    const derivedArt = (
      await service.views.saveArtifact(admin, {
        run_id: forked.payload.run_id,
        visibility: "shared",
      })
    ).id;

    const board = await boards.create(admin, {
      title: "组织过滤测试画布",
      visibility: "shared",
      tiles: [
        { kind: "artifact", artifact_id: certifiedId, layout: layout() },
        { kind: "artifact", artifact_id: derivedArt, layout: layout(6) },
      ],
    });
    const [certTile, derivedTile] = board.tiles;

    // 1. A viewport run carries its scope in its view, so a rerun keeps it across clock changes.
    const filtered = await boards.runTile(admin, {
      board_id: board.id,
      tile_id: certTile!.id,
      org_scope: [{ kind: "scoped", organizations: ["Org B"] }],
    });
    assert.deepEqual(plain(filtered.payload.rows), [{ org_name: "Org B", headcount: 4 }]);
    const rerun = await service.queries.rerunCard(admin, {
      run_id: filtered.payload.run_id,
      clock: "2026-11",
    });
    assert.ok(rerun.ok);
    assert.deepEqual(plain(rerun.payload.rows), [{ org_name: "Org B", headcount: 4 }]);

    // 2. inspectRecords on a filtered tile run returns ONLY people inside the viewport filter.
    const filteredRecords = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: filtered.payload.run_id,
      measure: "headcount",
      row: 0,
    });
    assert.deepEqual(
      filteredRecords.rows.map((r) => r.employee_id),
      ["E09", "E10", "E11", "E12"],
    );
    const deptFiltered = await boards.runTile(admin, {
      board_id: board.id,
      tile_id: certTile!.id,
      org_scope: [{ kind: "scoped", department_ids: ["D11"] }],
    });
    assert.deepEqual(plain(deptFiltered.payload.rows), [{ org_name: "Org A", headcount: 3 }]);
    const deptRecords = await service.drilldown.inspectRecords(admin, {
      kind: "people",
      run_id: deptFiltered.payload.run_id,
      measure: "headcount",
      row: 0,
    });
    assert.deepEqual(
      deptRecords.rows.map((r) => r.employee_id),
      ["E06", "E07", "E08"],
    );

    // 3. compareBaseline on a filtered derived tile run runs the certified parent under the SAME 1-org filter.
    const derivedRun = await boards.runTile(admin, {
      board_id: board.id,
      tile_id: derivedTile!.id,
      org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
    });
    assert.deepEqual(plain(derivedRun.payload.rows), [{ org_name: "Org A", headcount: 4 }]);
    const compared = await service.queries.compareBaseline(admin, {
      run_id: derivedRun.payload.run_id,
    });
    assert.deepEqual(plain(compared.baseline.rows), [{ org_name: "Org A", headcount: 6 }]);
    assert.equal(compared.comparison.deltas.length, 1);
    assert.equal(compared.comparison.deltas[0]?.key_values.org_name, "Org A");

    // 4. rerunCard on a frozen historical-vintage tile stays on that historical vintage after a newer publish.
    await publish(VINTAGE_2);
    const staffV2 = join(dir, "data", "versions", VINTAGE_2, "staff.parquet");
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (SELECT * FROM read_parquet('${staffV2}') WHERE employee_id <> 'E01') TO '${staffV2}.next' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    await rename(`${staffV2}.next`, staffV2);
    await seal(join(dir, "data", "versions", VINTAGE_2));

    const historicalRun = await boards.runTile(admin, {
      board_id: board.id,
      tile_id: certTile!.id,
      org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
    });
    assert.equal(historicalRun.payload.publication_version, VINTAGE_1);
    assert.deepEqual(plain(historicalRun.payload.rows), [{ org_name: "Org A", headcount: 6 }]);
    const historicalRerun = await service.queries.rerunCard(admin, {
      run_id: historicalRun.payload.run_id,
      clock: "2026-11",
    });
    assert.ok(historicalRerun.ok);
    assert.equal(historicalRerun.payload.publication_version, VINTAGE_1);
    assert.equal(hasDrilldown(historicalRerun.payload), false);
    assert.deepEqual(plain(historicalRerun.payload.rows), [{ org_name: "Org A", headcount: 6 }]);
  }));

test("report boards enforce fully locked tiles on create and update", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const live = await saveArtifact(service, admin, {
      visibility: "shared",
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    const locked = await saveArtifact(service, admin, { visibility: "shared" });

    await rejectsWith(
      boards.create(admin, {
        title: "非法定稿",
        preset: "report",
        tiles: [{ kind: "artifact", artifact_id: live, layout: layout() }],
      }),
      409,
      /只能放固定不变的视图/,
    );
    const dashboard = await boards.create(admin, {
      title: "动态看板",
      preset: "dashboard",
      tiles: [{ kind: "artifact", artifact_id: live, layout: layout() }],
    });
    await rejectsWith(
      boards.update(admin, dashboard.id, { preset: "report" }),
      409,
      /只能放固定不变的视图/,
    );

    const report = await boards.create(admin, {
      title: "合规定稿",
      preset: "report",
      tiles: [{ kind: "artifact", artifact_id: locked, layout: layout() }],
    });
    assert.equal(report.preset, "report");
    assert.equal(report.layout_mode, "document");
    await rejectsWith(
      boards.update(admin, report.id, {
        tiles: [
          { id: report.tiles[0]!.id, kind: "artifact", artifact_id: locked, layout: layout() },
          { kind: "artifact", artifact_id: live, layout: layout(6) },
        ],
      }),
      409,
      /只能放固定不变的视图/,
    );
  }));

test("freezing a board as a report uses copy-on-write so live and shared artifacts stay untouched", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const live = await saveArtifact(service, admin, {
      visibility: "shared",
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    const forked = await defineAndQuery(
      service,
      admin,
      filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数"),
      "2026-10",
    );
    assert.ok(forked.ok);
    const sharedDerivedLive = (
      await service.views.saveArtifact(admin, {
        run_id: forked.payload.run_id,
        visibility: "shared",
        vintage_mode: "latest",
      })
    ).id;
    const locked = await saveArtifact(service, admin, { visibility: "shared" });

    // A colleague can freeze a board holding another user's shared live & derived cards via copy-on-write.
    const foreign = await boards.create(analystA, {
      title: "引用他人卡片",
      tiles: [
        { kind: "artifact", artifact_id: live, layout: layout() },
        { kind: "artifact", artifact_id: sharedDerivedLive, layout: layout(6) },
      ],
    });
    const foreignReport = await boards.freezeAsReport(analystA, foreign.id);
    assert.equal(foreignReport.preset, "report");
    const foreignFirst = foreignReport.tiles[0]!;
    const foreignSecond = foreignReport.tiles[1]!;
    assert.ok(foreignFirst.kind === "artifact" && foreignFirst.available);
    assert.ok(foreignSecond.kind === "artifact" && foreignSecond.available);
    assert.notEqual(foreignFirst.artifact_id, live);
    assert.notEqual(foreignSecond.artifact_id, sharedDerivedLive);
    assert.equal(foreignFirst.artifact.owner, "self");
    assert.equal(foreignFirst.artifact.logic_pin.mode, "pinned");
    assert.equal(foreignFirst.artifact.vintage_pin.mode, "pinned");
    assert.equal(foreignFirst.artifact.clock_pin.mode, "fixed");
    // The cloned personal derived unit remains runnable by analystA after copy-on-write.
    const replayedCloned = await boards.runTile(analystA, {
      board_id: foreignReport.id,
      tile_id: foreignSecond.id,
    });
    assert.deepEqual(plain(replayedCloned.payload.rows), [{ org_name: "Org A", headcount: 4 }]);
    // Original colleague artifacts are completely untouched.
    assert.equal(artifactRecord(service, admin, live).logic_pin.mode, "follow");
    assert.equal(artifactRecord(service, admin, live).vintage_pin.mode, "latest");
    assert.equal(artifactRecord(service, admin, live).clock_pin.mode, "relative");
    assert.equal(artifactRecord(service, admin, sharedDerivedLive).vintage_pin.mode, "latest");

    const lockedOnly = await boards.create(analystA, {
      title: "引用已锁定卡片",
      tiles: [{ kind: "artifact", artifact_id: locked, layout: layout() }],
    });
    const artifacts = () => db.prepare("SELECT count(*) AS n FROM kernel_artifact").get();
    const beforeFreeze = artifacts();
    const freezes = auditCount(db, "board_freeze");
    assert.equal((await boards.freezeAsReport(analystA, lockedOnly.id)).preset, "report");
    assert.deepEqual(artifacts(), beforeFreeze);
    assert.equal(auditCount(db, "board_freeze"), freezes + 1);

    // Cross-board isolation: freezing one of admin's boards leaves a live dashboard sharing `live` untouched.
    const liveDashboard = await boards.create(admin, {
      title: "实时经营看板",
      tiles: [{ kind: "artifact", artifact_id: live, layout: layout() }],
    });
    const board = await boards.create(admin, {
      title: "月度报告",
      tiles: [
        { kind: "artifact", artifact_id: live, layout: layout() },
        { kind: "artifact", artifact_id: locked, layout: layout(6) },
      ],
    });
    const report = await boards.freezeAsReport(admin, board.id);
    assert.equal(report.preset, "report");
    const frozenTile = report.tiles[0]!;
    assert.ok(frozenTile.kind === "artifact" && frozenTile.available);
    assert.notEqual(frozenTile.artifact_id, live);
    const frozen = artifactRecord(service, admin, frozenTile.artifact_id);
    assert.equal(frozen.logic_pin.mode, "pinned");
    assert.match(frozen.logic_pin.logic_digest ?? "", /^[0-9a-f]{64}$/);
    assert.deepEqual(frozen.vintage_pin, {
      mode: "pinned",
      publication_version: VINTAGE_1,
      effective_watermarks: { staff: "2026-11" },
    });
    assert.deepEqual(frozen.clock_pin, {
      mode: "fixed",
      clock_spec: { kind: "point", at: "2026-11" },
      resolved_points: ["2026-11"],
    });
    // The live dashboard still references the original unmutated `live` artifact.
    const untouchedTile = artifactTileOf((await boards.get(admin, liveDashboard.id)).tiles);
    assert.ok(untouchedTile.available);
    assert.equal(untouchedTile.artifact_id, live);
    assert.equal(artifactRecord(service, admin, live).logic_pin.mode, "follow");
    assert.equal(artifactRecord(service, admin, live).clock_pin.mode, "relative");
  }));

test("tile drift compares pinned and latest runs and only the owner can upgrade the pins", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const artifact = await saveArtifact(service, admin, { visibility: "shared" });
    const board = await boards.create(admin, {
      title: "漂移看板",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: artifact, layout: layout() }],
    });
    const ref = { board_id: board.id, tile_id: board.tiles[0]!.id };
    assert.equal((await boards.get(admin, board.id)).has_drift, false);

    await certifyHeadcountV2(service, admin);
    await publish(VINTAGE_2);
    // The new publication drops E01 so the latest vintage reads one fewer Org A employee.
    const staff = join(dir, "data", "versions", VINTAGE_2, "staff.parquet");
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (SELECT * FROM read_parquet('${staff}') WHERE employee_id <> 'E01') TO '${staff}.next' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    await rename(`${staff}.next`, staff);
    await seal(join(dir, "data", "versions", VINTAGE_2));

    const viewed = await boards.get(admin, board.id);
    assert.equal(viewed.has_drift, true);
    assert.equal(artifactTileOf(viewed.tiles).kind === "artifact", true);

    const comparison = await boards.compareTileDrift(analystA, ref);
    assert.equal(comparison.comparison.comparable, true);
    assert.equal(comparison.comparison.kind, "latest");
    assert.equal(comparison.comparison.reference_run_id, comparison.pinned.run_id);
    assert.equal(singleCall(comparison.pinned).version, "1");
    assert.equal(comparison.pinned.publication_version, VINTAGE_1);
    assert.equal(singleCall(comparison.latest).version, "2");
    assert.equal(comparison.latest.publication_version, VINTAGE_2);
    const [change, ...others] = comparison.comparison.diffs!;
    assert.deepEqual([change!.unit_id, others.length], ["headcount_by_org", 0]);
    assert.deepEqual([change!.diff.base.version, change!.diff.head.version], ["1", "2"]);
    assert.equal(change!.diff.equivalence, "calculation");
    assert.deepEqual(
      comparison.comparison.deltas.map((d) => [
        d.key_values.org_name,
        d.reference_value,
        d.current_value,
        d.diff,
      ]),
      [["Org A", 6, 5, -1]],
    );

    await rejectsWith(boards.upgradeTilePin(analystA, { ...ref, target: "both" }), 403);
    const logic = await boards.upgradeTilePin(admin, { ...ref, target: "logic" });
    assert.equal(logic.copied, false);
    assert.deepEqual(
      [logic.resolved_pins.logic.unit_version, logic.resolved_pins.vintage.publication_version],
      ["2", VINTAGE_1],
    );
    const afterLogic = artifactRecord(service, admin, artifact);
    assert.equal(pinnedVersion(afterLogic.logic_pin), "2");
    assert.equal(afterLogic.vintage_pin.publication_version, VINTAGE_1);

    await boards.upgradeTilePin(admin, { ...ref, target: "vintage" });
    const upgraded = artifactRecord(service, admin, artifact);
    assert.equal(upgraded.vintage_pin.publication_version, VINTAGE_2);
    assert.equal(upgraded.clock_pin.mode, "fixed");
    assert.deepEqual(
      db
        .prepare(
          "SELECT user_id, outcome, target_id FROM kernel_audit_log WHERE action = 'board_tile_upgrade' ORDER BY id",
        )
        .all()
        .map((row) => ({ ...(row as object) })),
      [
        { user_id: analystA.userId, outcome: "error", target_id: board.id },
        { user_id: admin.userId, outcome: "ok", target_id: board.id },
        { user_id: admin.userId, outcome: "ok", target_id: board.id },
      ],
    );
    assert.equal(auditCount(db, "artifact_run"), 0);
    assert.equal((await boards.get(admin, board.id)).has_drift, false);
    const settled = await boards.compareTileDrift(admin, ref);
    assert.equal(settled.comparison.comparable, true);
    assert.equal(settled.comparison.diffs, undefined);
    assert.ok(settled.comparison.deltas.every((d) => d.diff === 0));
  }));

test("upgradeTilePin uses copy-on-write when shared across boards or owned by another user", () =>
  withKernel(async ({ service, db, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const sharedArtifact = await saveArtifact(service, admin, { visibility: "shared" });
    const board1 = await boards.create(admin, {
      title: "看板一",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: sharedArtifact, layout: layout() }],
    });
    const board2 = await boards.create(admin, {
      title: "看板二",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: sharedArtifact, layout: layout() }],
    });
    const colleagueBoard = await boards.create(analystA, {
      title: "同事看板",
      tiles: [{ kind: "artifact", artifact_id: sharedArtifact, layout: layout() }],
    });

    await publish(VINTAGE_2);

    // Upgrading board1 copy-on-writes because board2 also references sharedArtifact.
    const upgraded1 = await boards.upgradeTilePin(admin, {
      board_id: board1.id,
      tile_id: board1.tiles[0]!.id,
      target: "vintage",
    });
    assert.equal(upgraded1.copied, true);
    assert.notEqual(upgraded1.artifact.id, sharedArtifact);
    assert.equal(upgraded1.artifact.vintage_pin.publication_version, VINTAGE_2);
    // Original artifact and board2 stay pinned at VINTAGE_1.
    assert.equal(
      artifactRecord(service, admin, sharedArtifact).vintage_pin.publication_version,
      VINTAGE_1,
    );
    const tile2 = artifactTileOf((await boards.get(admin, board2.id)).tiles);
    assert.ok(tile2.available);
    assert.equal(tile2.artifact_id, sharedArtifact);
    assert.equal(tile2.artifact.vintage_pin.publication_version, VINTAGE_1);

    // Colleague upgrading their own board's tile pointing at admin's shared card copy-on-writes cleanly.
    const colleagueUpgraded = await boards.upgradeTilePin(analystA, {
      board_id: colleagueBoard.id,
      tile_id: colleagueBoard.tiles[0]!.id,
      target: "vintage",
    });
    assert.equal(colleagueUpgraded.copied, true);
    assert.notEqual(colleagueUpgraded.artifact.id, sharedArtifact);
    assert.equal(colleagueUpgraded.artifact.owner, "self");
    assert.equal(colleagueUpgraded.artifact.vintage_pin.publication_version, VINTAGE_2);
    assert.equal(
      artifactRecord(service, admin, sharedArtifact).vintage_pin.publication_version,
      VINTAGE_1,
    );
  }));

test("batch upgrade copies others' shared views, isolates a failing tile and counts only drifted tiles", () =>
  withKernel(async ({ service, db, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const own = await saveArtifact(service, analystA);
    const broken = await saveArtifact(service, analystA);
    const shared = await saveArtifact(service, admin, { visibility: "shared" });
    const board = await boards.create(analystA, {
      title: "批量升级",
      tiles: [
        { kind: "artifact", artifact_id: own, layout: layout(0, 0) },
        { kind: "artifact", artifact_id: shared, layout: layout(6, 0) },
        { kind: "artifact", artifact_id: broken, layout: layout(0, 4) },
        { kind: "markdown", markdown_text: "说明", layout: layout(6, 4) },
      ],
    });
    const tileOf = (artifactId: string) =>
      board.tiles.find((t) => t.kind === "artifact" && t.available && t.artifact_id === artifactId)!
        .id;
    assert.deepEqual(await boards.batchUpgradeDrift(analystA, board.id), {
      tiles: [],
      failures: [],
      summary: { drifted: 0, upgraded: 0, copied: 0, skipped: 0 },
    });

    await publish(VINTAGE_2);
    const replay = service.queries.replayArtifact.bind(service.queries);
    service.queries.replayArtifact = async (principal, input, options, envelope) => {
      const replayed = await replay(principal, input, options, envelope);
      const { artifact_id, vintage_override } = input as Record<string, unknown>;
      return artifact_id === broken && vintage_override
        ? {
            value: {
              ok: false,
              resolved_pins: replayed.value.resolved_pins,
              diagnostics: [
                { code: "REFERENCE_UNKNOWN", node_id: "", message: "来源已下线", suggestion: "" },
              ],
            },
          }
        : replayed;
    };
    const result = await boards.batchUpgradeDrift(analystA, board.id);
    assert.deepEqual(result.summary, { drifted: 3, upgraded: 2, copied: 1, skipped: 1 });
    assert.deepEqual(
      result.failures.map((f) => [f.tile_id, f.message]),
      [[tileOf(broken), "升级后的卡片无法在当前权限与治理策略下运行，已保持原锁定"]],
    );
    assert.deepEqual(
      result.tiles.map((t) => t.tile_id),
      [tileOf(own), tileOf(shared)],
    );
    assert.equal(artifactRecord(service, admin, shared).vintage_pin.publication_version, VINTAGE_1);
    assert.equal(artifactRecord(service, analystA, own).vintage_pin.publication_version, VINTAGE_2);
    const after = new Map(
      (await boards.get(analystA, board.id)).tiles.flatMap((t) =>
        t.kind === "artifact" && t.available ? [[t.id, t] as const] : [],
      ),
    );
    assert.equal(after.get(tileOf(own))!.has_drift, false);
    const copy = after.get(tileOf(shared))!;
    assert.notEqual(copy.artifact.id, shared);
    assert.equal(copy.artifact.owner, "self");
    assert.equal(copy.has_drift, false);
    assert.equal(after.get(tileOf(broken))!.has_drift, true);

    service.queries.replayArtifact = replay;
    assert.deepEqual((await boards.batchUpgradeDrift(analystA, board.id)).summary, {
      drifted: 1,
      upgraded: 1,
      copied: 0,
      skipped: 0,
    });
    await rejectsWith(boards.batchUpgradeDrift(admin, board.id), 404);
  }));

test("compareTileDrift respects independent saved pins, aligns resolved clock and flags incompatible schemas", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    // Snapshot a historical publication whose own bundled package only contains v1.
    const VINTAGE_SNAP = "20261205T000000Z";
    await publish(VINTAGE_SNAP, { catalog: CATALOG });
    // Artifact follows latest logic, pins vintage VINTAGE_SNAP, and uses relative latest clock.
    const followLogicPinnedVintage = await saveArtifact(service, admin, {
      logic_mode: "follow",
      vintage_mode: "pinned",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    const fullyPinned = await saveArtifact(service, admin, {
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    const board = await boards.create(admin, {
      title: "独立图钉漂移画布",
      tiles: [
        { kind: "artifact", artifact_id: followLogicPinnedVintage, layout: layout() },
        { kind: "artifact", artifact_id: fullyPinned, layout: layout(6) },
      ],
    });
    const [followTile, pinnedTile] = board.tiles;

    // Publish v2 as a PACKAGE unit (not DB) and VINTAGE_2 with a newer watermark (2026-12)
    // and one fewer Org A employee. VINTAGE_SNAP's bundled package still only has v1!
    await writeFile(
      join(dir, "package", "units", "headcount_by_org_v2.json"),
      JSON.stringify({
        id: "headcount_by_org",
        version: "2",
        status: "certified",
        space: "certified",
        ...HEADCOUNT_V2,
      }),
    );
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });
    const staffV2 = join(dir, "data", "versions", VINTAGE_2, "staff.parquet");
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      await conn.run(
        `COPY (SELECT * FROM read_parquet('${staffV2}') WHERE employee_id <> 'E01') TO '${staffV2}.next' (FORMAT parquet)`,
      );
    } finally {
      conn.closeSync();
      duck.closeSync();
    }
    await rename(`${staffV2}.next`, staffV2);
    await seal(join(dir, "data", "versions", VINTAGE_2));

    const tile = { board_id: board.id, tile_id: pinnedTile!.id, pin_mode: "pinned" };
    const original = await boards.runTile(admin, tile);
    const preview = await boards.runTile(admin, { ...tile, vintage_override: "latest" });
    assert.equal(preview.payload.publication_version, VINTAGE_2);
    assert.equal(singleCall(preview.payload).version, "1");
    assert.deepEqual(preview.resolved_pins.logic, original.resolved_pins.logic);
    assert.deepEqual(preview.resolved_pins.clock, original.resolved_pins.clock);
    assert.equal((await boards.runTile(admin, tile)).payload.publication_version, VINTAGE_SNAP);

    // 1. Live logic (package v2, absent from VINTAGE_SNAP/package) executes against historical VINTAGE_SNAP!
    const hybrid = await service.queries.runArtifactCard(admin, {
      artifact_id: fullyPinned,
      logic_override: "latest",
      vintage_override: "pinned",
    });
    assert.ok(hybrid.ok);
    assert.equal(singleCall(hybrid.payload).version, "2");
    assert.equal(hybrid.payload.publication_version, VINTAGE_SNAP);
    const hybridRerun = await service.queries.rerunCard(admin, {
      run_id: hybrid.payload.run_id,
      clock: "2026-11",
    });
    assert.ok(hybridRerun.ok);
    assert.equal(singleCall(hybridRerun.payload).version, "2");
    assert.equal(hybridRerun.payload.publication_version, VINTAGE_SNAP);

    // 2. compareTileDrift respects `logic_mode: "follow"` on baseline AND locks latest to baseline's resolved clock (2026-11).
    const drift = await boards.compareTileDrift(admin, {
      board_id: board.id,
      tile_id: followTile!.id,
    });
    assert.equal(drift.comparison.comparable, true);
    assert.equal(singleCall(drift.pinned).version, "2");
    assert.equal(drift.pinned.publication_version, VINTAGE_SNAP);
    assert.deepEqual(drift.pinned.meta.clock_points, ["2026-11"]);
    assert.equal(singleCall(drift.latest).version, "2");
    assert.equal(drift.latest.publication_version, VINTAGE_2);
    assert.deepEqual(drift.latest.meta.clock_points, ["2026-11"]);
    assert.equal(drift.comparison.diffs, undefined);
    assert.deepEqual(
      drift.comparison.deltas.map((d) => [d.key_values.org_name, d.diff]),
      [
        ["Org A", -1],
        ["Org B", 0],
      ],
    );

    // 3. When v3 changes output grouping dimensions, compareTileDrift sets comparable: false.
    const byDepartment = {
      title: "在职人数（按部门）",
      steps: [
        { id: "base", op: "scan", source: "staff", time: "at(clock)" },
        {
          id: "by_dept",
          op: "aggregate",
          from: "base",
          by: ["department_id"],
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
          },
        },
      ],
    };
    const d11 = {
      row_where: { department_id: "D11" },
      column: "headcount",
      expect: 3,
      decimals: 0,
    };
    await certifyDefinition(service, admin, byDepartment, {
      id: "headcount_by_org",
      version: "3",
      checks: [{ clock: "2026-10", ...d11 }],
    });

    const incompatible = await boards.compareTileDrift(admin, {
      board_id: board.id,
      tile_id: pinnedTile!.id,
    });
    assert.equal(incompatible.pinned.view_spec.group_by, undefined);
    assert.equal(incompatible.latest.view_spec.group_by, undefined);
    assert.deepEqual(activeGroupBy(incompatible.pinned), ["org_name"]);
    assert.deepEqual(activeGroupBy(incompatible.latest), ["department_id"]);
    assert.equal(incompatible.comparison.comparable, false);
    assert.ok(incompatible.comparison.note);
    assert.deepEqual(incompatible.comparison.deltas, []);
    assert.equal(incompatible.comparison.suppressed_delta_count, 0);

    // P1-A: upgrading logic-only to package v2 (absent from VINTAGE_SNAP/package) while keeping
    // historical VINTAGE_SNAP, AND freezing a board with follow-logic + pinned VINTAGE_SNAP, must
    // both replay cleanly afterwards instead of returning 404.
    const upgradeBoard = await boards.create(admin, {
      title: "历史数据升级逻辑画布",
      tiles: [{ kind: "artifact", artifact_id: fullyPinned, layout: layout() }],
    });
    const upgraded = await boards.upgradeTilePin(admin, {
      board_id: upgradeBoard.id,
      tile_id: upgradeBoard.tiles[0]!.id,
      target: "logic",
    });
    assert.equal(pinnedVersion(upgraded.artifact.logic_pin), "3");
    assert.equal(upgraded.artifact.vintage_pin.publication_version, VINTAGE_SNAP);
    const replayedUpgrade = await boards.runTile(admin, {
      board_id: upgradeBoard.id,
      tile_id: upgradeBoard.tiles[0]!.id,
    });
    assert.equal(singleCall(replayedUpgrade.payload).version, "3");
    assert.deepEqual(activeGroupBy(replayedUpgrade.payload), ["department_id"]);
    assert.equal(replayedUpgrade.payload.publication_version, VINTAGE_SNAP);

    // Also verify package-only v2 (not DB-crystallized v3): delete v3 from DB so latest is package v2.
    db.prepare("DELETE FROM kernel_unit WHERE id = 'headcount_by_org' AND version = '3'").run();
    const pkgUpgradeBoard = await boards.create(admin, {
      title: "包内新版逻辑搭配历史数据",
      tiles: [{ kind: "artifact", artifact_id: fullyPinned, layout: layout() }],
    });
    const pkgUpgraded = await boards.upgradeTilePin(admin, {
      board_id: pkgUpgradeBoard.id,
      tile_id: pkgUpgradeBoard.tiles[0]!.id,
      target: "logic",
    });
    assert.equal(pinnedVersion(pkgUpgraded.artifact.logic_pin), "2");
    assert.equal(pkgUpgraded.artifact.vintage_pin.publication_version, VINTAGE_SNAP);
    const pkgReplayed = await boards.runTile(admin, {
      board_id: pkgUpgradeBoard.id,
      tile_id: pkgUpgradeBoard.tiles[0]!.id,
    });
    assert.equal(singleCall(pkgReplayed.payload).version, "2");
    assert.equal(pkgReplayed.payload.publication_version, VINTAGE_SNAP);

    const freezeHybridBoard = await boards.create(admin, {
      title: "跟随包内新逻辑锁定历史数据并定稿",
      tiles: [{ kind: "artifact", artifact_id: followLogicPinnedVintage, layout: layout() }],
    });
    const frozenHybrid = await boards.freezeAsReport(admin, freezeHybridBoard.id);
    assert.equal(frozenHybrid.preset, "report");
    const frozenReplayed = await boards.runTile(admin, {
      board_id: frozenHybrid.id,
      tile_id: frozenHybrid.tiles[0]!.id,
    });
    assert.equal(singleCall(frozenReplayed.payload).version, "2");
    assert.equal(frozenReplayed.payload.publication_version, VINTAGE_SNAP);
  }));

test("P0-B: historical replay checks org ownership against the historical publication, not current", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    // Snapshot VINTAGE_HIST where D20 (/1/D20/ subtree) belongs to Org B.
    const VINTAGE_HIST = "20261206T000000Z";
    await publish(VINTAGE_HIST, { catalog: CATALOG });
    const histArtifact = await saveArtifact(service, admin, {
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    const board = await boards.create(admin, {
      title: "跨版本组织迁移校验画布",
      visibility: "shared",
      tiles: [{ kind: "artifact", artifact_id: histArtifact, layout: layout() }],
    });

    // Publish VINTAGE_2 where D20 (/1/D20/ subtree) was reorganized from Org B into Org A across
    // every org-scoped source!
    await publish(VINTAGE_2, { catalog: CATALOG });
    const orgParquets = [
      "staff.parquet",
      "leavers.parquet",
      "hc_plan.parquet",
      "pulse.parquet",
    ].map((name) => join(dir, "data", "versions", VINTAGE_2, name));
    const duck = await DuckDBInstance.create(":memory:");
    const conn = await duck.connect();
    try {
      for (const parquet of orgParquets) {
        await conn.run(
          `COPY (
              SELECT * REPLACE (
                CASE WHEN starts_with(dept_path, '/1/D20/') THEN 'Org A' ELSE org_name END AS org_name
              )
              FROM read_parquet('${parquet}')
            ) TO '${parquet}.next' (FORMAT parquet)`,
        );
        await rename(`${parquet}.next`, parquet);
      }
      await seal(join(dir, "data", "versions", VINTAGE_2));
    } finally {
      conn.closeSync();
      duck.closeSync();
    }

    // Under current VINTAGE_2, D20 (/1/D20/) belongs solely to Org A, so Org A user narrowing to
    // D20 reads Org A's 4 employees cleanly.
    const liveRun = await boards.runTile(analystA, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
      pin_mode: "latest",
      org_scope: [{ kind: "scoped", department_ids: ["D20"] }],
    });
    assert.deepEqual(liveRun.payload.rows, [
      { org_name: { value: "Org A" }, headcount: { value: 4 } },
    ]);

    // Replaying the historical VINTAGE_HIST tile where D20 belonged to Org B MUST fail closed
    // (zero rows) and never disclose Org B's historical records to analystA!
    const histRun = await boards.runTile(analystA, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
      pin_mode: "pinned",
      org_scope: [{ kind: "scoped", department_ids: ["D20"] }],
    });
    assert.deepEqual(histRun.payload.rows, []);
  }));

test("P1-B: concurrent board update during freezeAsReport rejects commit and preserves report lock invariant", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const liveA = await saveArtifact(service, admin, {
      title: "动态卡片 A",
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
    });
    const liveB = await saveArtifact(service, admin, {
      title: "动态卡片 B",
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
    });
    const board = await boards.create(admin, {
      title: "并发定稿竞争画布",
      tiles: [{ kind: "artifact", artifact_id: liveA, layout: layout() }],
    });

    // Trigger freezeAsReport and concurrently mutate the board to add an unlocked live tile while
    // freezeAsReport awaits runArtifactCard.
    const freezePromise = boards.freezeAsReport(admin, board.id);
    const updatePromise = boards.update(admin, board.id, {
      tiles: [
        { id: board.tiles[0]!.id, kind: "artifact", artifact_id: liveA, layout: layout() },
        { kind: "artifact", artifact_id: liveB, layout: layout(6) },
      ],
    });
    const [freezeResult, updateResult] = await Promise.allSettled([freezePromise, updatePromise]);
    assert.equal(updateResult.status, "fulfilled");
    assert.equal(freezeResult.status, "rejected");
    assert.ok(
      freezeResult.reason instanceof KernelRequestError && freezeResult.reason.status === 409,
      String(freezeResult.reason),
    );
    const after = await boards.get(admin, board.id);
    assert.equal(after.preset, "dashboard");
    assert.equal(after.tiles.length, 2);
  }));

test("Concurrent upgradeTilePin on the same exclusive artifact rejects lost updates with 409", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const VINTAGE_SNAP = "20261205T000000Z";
    await publish(VINTAGE_SNAP, { catalog: CATALOG });
    const exclusive = await saveArtifact(service, admin, {
      title: "独占定稿卡片",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    const board = await boards.create(admin, {
      title: "并发升级保护画布",
      preset: "report",
      tiles: [{ kind: "artifact", artifact_id: exclusive, layout: layout() }],
    });
    const tileId = board.tiles[0]!.id;

    // Publish package v2 + VINTAGE_2 so both logic and vintage can be upgraded independently.
    await writeFile(
      join(dir, "package", "units", "headcount_by_org_v2.json"),
      JSON.stringify({
        id: "headcount_by_org",
        version: "2",
        status: "certified",
        space: "certified",
        ...HEADCOUNT_V2,
      }),
    );
    await publish(VINTAGE_2, { watermarks: { staff: "2026-12", survival: "2026-12" } });

    // Concurrent logic + vintage upgrades on the same exclusive artifact: one wins, the other MUST
    // fail with 409 CONFLICT instead of silently overwriting the winning pin with stale state.
    const [rLogic, rVintage] = await Promise.allSettled([
      boards.upgradeTilePin(admin, { board_id: board.id, tile_id: tileId, target: "logic" }),
      boards.upgradeTilePin(admin, { board_id: board.id, tile_id: tileId, target: "vintage" }),
    ]);
    const fulfilled = [rLogic, rVintage].filter((r) => r.status === "fulfilled");
    const rejected = [rLogic, rVintage].filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(
      rejected[0]!.reason instanceof KernelRequestError && rejected[0]!.reason.status === 409,
      String(rejected[0]!.reason),
    );
    const winning = fulfilled[0]!.value.artifact;
    const saved = await service.views.getArtifact(admin, exclusive);
    assert.equal(pinnedVersion(saved.logic_pin), pinnedVersion(winning.logic_pin));
    assert.equal(saved.vintage_pin.publication_version, winning.vintage_pin.publication_version);

    // Retrying the other upgrade sequentially now merges cleanly so BOTH v2 and VINTAGE_2 land.
    const nextTarget = pinnedVersion(saved.logic_pin) === "2" ? "vintage" : "logic";
    const merged = await boards.upgradeTilePin(admin, {
      board_id: board.id,
      tile_id: tileId,
      target: nextTarget,
    });
    assert.equal(pinnedVersion(merged.artifact.logic_pin), "2");
    assert.equal(merged.artifact.vintage_pin.publication_version, VINTAGE_2);
  }));

test("board viewport preserves month span across years and relative trailing counts", () => {
  const fixed = {
    mode: "fixed",
    resolved_points: [],
    clock_spec: { kind: "point", at: "2026-02" },
  } as const;
  const pin = { ...fixed, resolved_points: [] };
  assert.deepEqual(boardMonthClock(pin, "2027-01"), { kind: "point", at: "2027-01" });
  assert.deepEqual(
    boardMonthClock(
      { ...pin, clock_spec: { kind: "series", points: ["2025-09", "2025-11", "2025-12"] } },
      "2027-01",
    ),
    { kind: "series", points: ["2026-10", "2026-12", "2027-01"] },
  );
  assert.deepEqual(
    boardMonthClock(
      {
        ...pin,
        clock_spec: { kind: "range", grain: "week", from: "2025-09-01", to: "2025-09-08" },
        resolved_points: ["2025-09-01", "2025-09-08"],
      },
      "2027-01",
    ),
    { kind: "range", grain: "week", from: "2027-01-24", to: "2027-01-31" },
  );
  const range = { kind: "range", grain: "month", from: "2026-11", to: "2027-01" } as const;
  assert.deepEqual(
    boardMonthClock(
      { ...pin, clock_spec: { ...range, from: "2026-01", to: "2026-03" } },
      "2027-01",
    ),
    range,
  );
  assert.deepEqual(
    boardMonthClock(
      { ...pin, mode: "relative", relative: { kind: "trailing", unit: "month", count: 3 } },
      "2027-01",
    ),
    range,
  );
});

test("a copy of a shared view owns every personal metric behind it and outlives the owner's", () =>
  withKernel(async ({ service, db, publish }) => {
    const [alice, bob] = ["alice", "bob"].map((userId) => ({ ...admin, userId })) as [
      Principal,
      Principal,
    ];
    const boards = new KernelBoardService({ db, kernel: service });
    const define = async (definition: unknown) => {
      const metric = await service.metrics.defineMetric(alice, definition);
      assert.ok(metric.ok, JSON.stringify(metric));
      return metric.metric_id;
    };
    const base = await define(
      filteredHeadcount("regulars", "employee_type = 'regular'", "正式员工"),
    );
    const calling = (title: string, measure: string) =>
      define({
        title,
        steps: [
          { id: "ref", op: "call", unit_id: base },
          { id: "out", op: "select", from: "ref", cols: ["org_name", `headcount as ${measure}`] },
        ],
      });
    const metrics = [await calling("甲封装", "first"), await calling("乙封装", "second")];
    const run = await service.queries.runAlgebraicQuery(alice, { metrics, clock: "2026-10" });
    assert.ok(run.ok, JSON.stringify(run));
    const shared = await service.views.saveArtifact(alice, {
      run_id: run.payload.run_id,
      visibility: "shared",
      vintage_mode: "latest",
    });
    const tiles = [{ kind: "artifact", artifact_id: shared.id, layout: layout() }];
    const owned = (owner: Principal) =>
      (
        db
          .prepare("SELECT id, version, unit_json FROM kernel_unit WHERE owner_id=? ORDER BY rowid")
          .all(owner.userId) as { id: string; version: string; unit_json: string }[]
      ).map(({ id, version, unit_json }) => ({
        id,
        version,
        calls: (JSON.parse(unit_json) as { nodes: { op: string; unit_id?: string }[] }).nodes
          .filter((node) => node.op === "call")
          .map((node) => node.unit_id),
      }));
    const originals = owned(alice);
    assert.equal(originals.length, 3);

    const replayed = await service.queries.runArtifactCard(bob, { artifact_id: shared.id });
    assert.ok(replayed.ok);
    const copy = await service.views.saveArtifact(bob, { run_id: replayed.payload.run_id });
    // The base both wrappers call is copied once, and only the copies call it.
    const copies = owned(bob);
    assert.equal(copies.length, 3);
    const [copiedBase] = copies.filter((unit) => !unit.calls.length);
    assert.deepEqual(
      copies.flatMap((unit) => unit.calls),
      [copiedBase!.id, copiedBase!.id],
    );
    assert.deepEqual(
      copies.map((unit) => unit.version),
      originals.map((unit) => unit.version),
    );

    const frozen = await boards.create(bob, { title: "定稿", tiles });
    await boards.freezeAsReport(bob, frozen.id);
    const upgraded = await boards.create(bob, { title: "升级", tiles });
    await publish(VINTAGE_2);
    const upgrade = await boards.upgradeTilePin(bob, {
      board_id: upgraded.id,
      tile_id: upgraded.tiles[0]!.id,
      target: "both",
    });
    assert.equal(upgrade.artifact.owner, "self");

    db.prepare("DELETE FROM kernel_unit WHERE owner_id=?").run(alice.userId);
    const gone = await service.queries.runArtifactCard(bob, { artifact_id: shared.id });
    assert.equal(gone.ok, false);
    const kept = await service.queries.runArtifactCard(bob, { artifact_id: copy.id });
    assert.ok(kept.ok, JSON.stringify(kept));
    assert.deepEqual(plain(kept.payload.rows), plain(run.payload.rows));
    for (const board of [frozen, upgraded]) {
      const tile = await boards.runTile(bob, { board_id: board.id, tile_id: board.tiles[0]!.id });
      assert.deepEqual(plain(tile.payload.rows), plain(run.payload.rows));
      assert.ok(!("status" in tile.drift), JSON.stringify(tile.drift));
      assert.equal(tile.drift.logic.status, "current");
    }
  }));

test("a view shown on a live board keeps what that board relies on", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const change = (id: string, title: string, visibility: "shared" | "private") =>
      service.views.changeArtifact(admin, id, { title, visibility });
    const place = (artifact_id: string, boardVisibility: "shared" | "private") =>
      boards.create(admin, {
        title: "看板",
        visibility: boardVisibility,
        tiles: [{ kind: "artifact", artifact_id, layout: layout() }],
      });

    // A fully locked view is evidence on any live board: neither field moves until it is off it.
    const locked = await saveArtifact(service, admin, { visibility: "shared" });
    const evidence = await place(locked, "private");
    for (const [title, visibility] of [
      ["改名", "shared"],
      [artifactRecord(service, admin, locked).title, "private"],
    ] as const)
      await rejectsWith(change(locked, title, visibility), 409, /这个视图固定在看板里/);
    await boards.archive(admin, evidence.id);
    assert.equal((await change(locked, "改名", "private")).title, "改名");

    // A live view may be renamed anywhere, but stays shared while a shared board shows it.
    const live = await saveArtifact(service, admin, {
      visibility: "shared",
      vintage_mode: "latest",
    });
    const team = await place(live, "shared");
    assert.equal((await change(live, "滚动视图", "shared")).title, "滚动视图");
    await rejectsWith(change(live, "滚动视图", "private"), 409, /正用于共享看板/);
    await boards.update(admin, team.id, { visibility: "private" });
    assert.equal((await change(live, "滚动视图", "private")).visibility, "private");
    assert.ok(artifactTileOf((await boards.get(admin, team.id)).tiles).available);
  }));

test("tiles showing one view upgrade together in a batch and part ways when only one moves", () =>
  withKernel(async ({ service, db, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const own = await saveArtifact(service, admin);
    const elsewhere = await saveArtifact(service, admin);
    const tile = (artifact_id: string, x: number, y: number) => ({
      kind: "artifact",
      artifact_id,
      layout: layout(x, y),
    });
    const board = await boards.create(admin, {
      title: "同图两处",
      tiles: [tile(own, 0, 0), tile(elsewhere, 6, 0), tile(own, 0, 4), tile(elsewhere, 6, 4)],
    });
    const other = await boards.create(admin, { title: "另一看板", tiles: [tile(elsewhere, 0, 0)] });
    const single = await boards.create(admin, {
      title: "单卡升级",
      tiles: [tile(await saveArtifact(service, admin), 0, 0)],
    });
    const lone = artifactTileOf(single.tiles);
    assert.ok(lone.available);
    await boards.update(admin, single.id, {
      tiles: [{ id: lone.id, ...tile(lone.artifact_id, 0, 0) }, tile(lone.artifact_id, 6, 0)],
    });
    const shown = async (id: string) =>
      (await boards.get(admin, id)).tiles.map((t) =>
        t.kind === "artifact" && t.available
          ? [t.artifact_id, t.artifact.vintage_pin.publication_version]
          : [],
      );
    await publish(VINTAGE_2);

    const artifacts = rowCount(db, "kernel_artifact");
    const result = await boards.batchUpgradeDrift(admin, board.id);
    assert.deepEqual(result.summary, { drifted: 4, upgraded: 4, copied: 2, skipped: 0 });
    assert.deepEqual(
      result.tiles.map((t) => t.tile_id),
      board.tiles.map((t) => t.id),
    );
    // Only the view another board shows is copied, once for both of its tiles.
    assert.equal(rowCount(db, "kernel_artifact"), artifacts + 1);
    const copy = result.tiles[1]!.artifact.id;
    assert.deepEqual(await shown(board.id), [
      [own, VINTAGE_2],
      [copy, VINTAGE_2],
      [own, VINTAGE_2],
      [copy, VINTAGE_2],
    ]);
    assert.deepEqual(await shown(other.id), [[elsewhere, VINTAGE_1]]);

    const moved = await boards.upgradeTilePin(admin, {
      board_id: single.id,
      tile_id: lone.id,
      target: "both",
    });
    assert.notEqual(moved.artifact.id, lone.artifact_id);
    assert.deepEqual(await shown(single.id), [
      [moved.artifact.id, VINTAGE_2],
      [lone.artifact_id, VINTAGE_1],
    ]);
  }));

test("the queries of one board action share one time budget", () =>
  withKernel(async ({ service, db, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const budgets = new Set<unknown>();
    const run = service.gate.run.bind(service.gate);
    service.gate.run = (envelope, work) => {
      budgets.add(envelope.budget);
      return run(envelope, work);
    };
    const shared = async (act: () => Promise<unknown>) => {
      budgets.clear();
      await act();
      assert.equal(budgets.size, 1);
      assert.ok(![...budgets].includes(undefined));
    };
    const ids = [
      await saveArtifact(service, admin, { vintage_mode: "latest" }),
      await saveArtifact(service, admin, { title: "本月", vintage_mode: "latest" }),
    ];
    const board = await boards.create(admin, {
      title: "预算",
      tiles: ids.map((artifact_id, i) => ({
        kind: "artifact",
        artifact_id,
        layout: layout(i * 6),
      })),
    });
    await publish(VINTAGE_2);
    await shared(() => boards.freezeAsReport(admin, board.id));
    await publish("20261220T000000Z");
    await shared(() => boards.batchUpgradeDrift(admin, board.id));
    await shared(() =>
      service.catalog.lookupEntities(admin, {
        dimensions: [{ column: "org_name" }, { column: "job_level" }],
      }),
    );
  }));

test("text written by the server keeps its publication until a person rewrites it, and no request can claim one", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const written = { kind: "markdown" as const, markdown_text: "    Org A 在职 7 人  \n" };
    const size = { w: 6, h: 4 };
    const id = boards.addTiles(
      admin,
      { title: "简报看板", preset: "dashboard", visibility: "private" },
      [
        { ...written, authored_publication_version: VINTAGE_1, size },
        { kind: "markdown", markdown_text: "人工备注", size },
        { kind: "artifact", artifact_id: await saveArtifact(service, admin), size },
      ],
    );
    const board = await boards.get(admin, id);
    const authored = (tiles: readonly BoardTileView[]) =>
      tiles.flatMap((t) =>
        t.kind === "markdown" ? [[t.markdown_text, t.authored_publication_version]] : [],
      );
    assert.deepEqual(authored(board.tiles), [
      [written.markdown_text, VINTAGE_1],
      ["人工备注", undefined],
    ]);
    assert.equal("authored_publication_version" in board.tiles[1]!, false);

    // Moving a tile keeps its authorship, and so does the frozen copy of the board.
    const [prose, note, card] = board.tiles;
    const kept = [
      { id: note!.id, kind: "retain" as const, layout: layout(0, 4) },
      { id: card!.id, kind: "retain" as const, layout: layout(0, 8) },
    ];
    await rejectsWith(boards.update(admin, board.id, { tiles: kept }), 400, /保留的视图/);
    const rest = [
      { id: note!.id, kind: "markdown" as const, markdown_text: "人工备注", layout: layout(0, 4) },
      kept[1]!,
    ];
    const moved = await boards.update(admin, board.id, {
      tiles: [{ ...written, id: prose!.id, layout: layout(6) }, ...rest],
    });
    assert.deepEqual(authored(moved.tiles)[0], [written.markdown_text, VINTAGE_1]);
    const frozen = await boards.cloneFreeze(admin, board.id);
    assert.deepEqual(authored(frozen.tiles), authored(moved.tiles));

    // A copy keeps it as long as it is one, of a tile its author may read.
    const copyOf = async (principal: Principal, markdown_text: string) => {
      const copy = await boards.create(principal, {
        title: "副本",
        tiles: [{ kind: "markdown", markdown_text, copy_of: prose!.id, layout: layout() }],
      });
      return authored(copy.tiles)[0]![1];
    };
    assert.equal(await copyOf(admin, written.markdown_text), VINTAGE_1);
    assert.equal(await copyOf(admin, "Org A 在职 9 人"), undefined);
    assert.equal(await copyOf(viewerB, written.markdown_text), undefined);

    const added = boards.addTiles(admin, { id, revision: moved.revision }, [
      { kind: "markdown", markdown_text: "补充", size },
    ]);
    const extended = await boards.get(admin, added);
    assert.deepEqual(authored(extended.tiles), [...authored(moved.tiles), ["补充", undefined]]);

    // The same words in a tile of their own are a person's, and so is every edit.
    const retyped = await boards.update(admin, board.id, {
      tiles: [
        { ...written, id: prose!.id, layout: layout(6) },
        { ...written, layout: layout(0, 12) },
        ...rest,
      ],
    });
    assert.deepEqual(authored(retyped.tiles).slice(0, 2), [
      [written.markdown_text, VINTAGE_1],
      [written.markdown_text, undefined],
    ]);
    const edited = { ...written, id: prose!.id, layout: layout() };
    const rewritten = await boards.update(admin, board.id, {
      tiles: [{ ...edited, markdown_text: "Org A 在职 8 人" }, ...rest],
    });
    assert.deepEqual(authored(rewritten.tiles)[0], ["Org A 在职 8 人", undefined]);
    const claimed = { ...edited, authored_publication_version: VINTAGE_1 };
    await assert.rejects(
      boards.update(admin, board.id, { tiles: [claimed, ...rest] }),
      /authored_publication_version/,
    );
    await assert.rejects(
      boards.create(admin, {
        title: "x",
        tiles: [{ ...written, layout: layout(), authored_publication_version: VINTAGE_1 }],
      }),
      /authored_publication_version/,
    );
  }));

test("报告风格随作品复制定稿，独立于锁定策略、内容和他人的修订", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const style = {
      palette: Array.from({ length: 8 }, (_, i) => `#2${i}43ab`),
      design: "briefing",
    };
    const original = await boards.create(admin, {
      title: "月报",
      layout_mode: "document",
      visibility: "shared",
      tiles: [{ kind: "markdown", layout: layout(), markdown_text: "**本月**\n\n原文" }],
    });
    assert.equal(original.chart_style, undefined);
    const saved = await boards.update(admin, original.id, {
      revision: original.revision,
      chart_style: {
        ...style,
        palette: style.palette.map((color) => color.toUpperCase()),
      },
    });
    assert.deepEqual(saved.chart_style, style);
    assert.deepEqual(saved.tiles, original.tiles);
    assert.deepEqual((await boards.get(viewerB, original.id)).chart_style, style);
    const catalog = await service.catalog.inspectCatalog(
      admin,
      { inspect: { boards: [original.id] } },
      { boards },
    );
    const [visible] = catalog.boards as Record<string, unknown>[];
    assert.equal(visible?.id, original.id);
    assert.ok(!Object.hasOwn(visible!, "chart_style"));
    await rejectsWith(
      boards.update(admin, original.id, { revision: original.revision, chart_style: null }),
      409,
    );
    await assert.rejects(boards.update(viewerB, original.id, { chart_style: null }));
    for (const invalid of [
      { ...style, design: "unknown" },
      { ...style, line: "soft" },
      { ...style, palette: [] },
      { ...style, palette: style.palette.with(2, style.palette[1]!) },
      { ...style, palette: [{ light: "#123456", dark: "#222222" }, ...style.palette.slice(1)] },
      { ...style, palette: style.palette.with(0, "#fafafa") },
      { ...style, palette: style.palette.with(0, "var(--color)") },
      { ...style, palette: "unknown" },
    ])
      await assert.rejects(boards.update(admin, original.id, { chart_style: invalid }));
    const renamed = await boards.update(admin, original.id, {
      revision: saved.revision,
      title: "新版月报",
    });
    assert.deepEqual(renamed.chart_style, style);
    const frozen = await boards.cloneFreeze(admin, original.id);
    const preset = { design: "editorial", palette: "mineral" };
    const styled = await boards.update(admin, original.id, { chart_style: preset });
    assert.deepEqual(styled.chart_style, preset);
    const copy = await boards.create(admin, { title: "副本", chart_style: renamed.chart_style });
    assert.deepEqual(copy.chart_style, style);
    const reset = await boards.update(admin, original.id, { chart_style: null });
    assert.equal(reset.chart_style, undefined);
    assert.deepEqual((await boards.get(admin, frozen.id)).chart_style, style);
  }));
