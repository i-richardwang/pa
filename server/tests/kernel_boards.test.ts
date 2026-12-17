import { strict as assert } from "node:assert";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import type { KernelRow } from "@pa/kernel";
import type { BoardTileView } from "@pa/kernel/protocol";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import { PRINCIPALS, VINTAGE_1, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;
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
  const run = await service.analyze(principal, {
    mode: "certified",
    unit_id: "headcount_by_org",
    clock: "2026-10",
  });
  assert.ok(run.ok, JSON.stringify(run));
  const saved = (await service.manageArtifacts(principal, {
    action: "save",
    run_id: run.run_id,
    ...extra,
  })) as { artifact: { id: string } };
  return saved.artifact.id;
}

const artifactRecord = (service: KernelService, principal: Principal, id: string) =>
  service.store.findArtifact(principal, id)!;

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
      "INSERT INTO kernel_agent_session(id, user_id, title) VALUES ('s1', 'u1', 'S')",
    ).run();
    const turn = db.prepare(
      "INSERT INTO kernel_agent_turn(session_id, role, content, run_ids_json) VALUES ('s1', ?, 'hi', ?)",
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

test("shared boards hold only shared artifacts and never disclose tiles a viewer cannot read", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const shared = await saveArtifact(service, admin, { visibility: "shared" });
    const personal = await saveArtifact(service, admin, { title: "私有卡片" });
    await rejectsWith(
      boards.create(admin, {
        title: "团队看板",
        visibility: "shared",
        tiles: [{ kind: "artifact", artifact_id: personal, layout: layout() }],
      }),
      409,
      /共享画布不能包含私有卡片《私有卡片》/,
    );
    const privateBoard = await boards.create(admin, {
      title: "草稿",
      tiles: [{ kind: "artifact", artifact_id: personal, layout: layout() }],
    });
    await rejectsWith(
      boards.update(admin, privateBoard.id, { visibility: "shared" }),
      409,
      /共享画布不能包含私有卡片/,
    );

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

    await service.manageArtifacts(admin, { action: "archive", artifact_id: shared });
    const hidden = await boards.get(analystA, board.id);
    const tile = artifactTileOf(hidden.tiles);
    assert.equal(tile.available, false);
    assert.doesNotMatch(JSON.stringify(hidden), new RegExp(shared));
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
    const narrowed = await run(admin, { org_override: orgB });
    assert.deepEqual(plain(narrowed.payload.rows), [{ org_name: "Org B", headcount: 4 }]);

    const own = await run(analystA, { org_override: { kind: "all" } });
    assert.deepEqual(plain(own.payload.rows), [{ org_name: "Org A", headcount: 6 }]);
    // An override outside the grant intersects to nothing rather than widening it.
    const outside = await run(analystA, { org_override: orgB });
    assert.deepEqual(outside.payload.rows, []);

    const trial = await run(admin, { clock: "2026-11" });
    assert.equal(trial.resolved_pins.clock.mode, "trial");
    assert.deepEqual(trial.payload.meta.clock_points, ["2026-11"]);
    assert.deepEqual(artifactRecord(service, admin, artifact), before);
  }));

test("freezing a board as a report locks owned artifacts and refuses others' unlocked ones", () =>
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

    const foreign = await boards.create(analystA, {
      title: "引用他人卡片",
      tiles: [{ kind: "artifact", artifact_id: live, layout: layout() }],
    });
    await rejectsWith(boards.freezeAsReport(analystA, foreign.id), 409, /未完全锁定/);
    assert.equal((await boards.get(analystA, foreign.id)).preset, "dashboard");
    const lockedOnly = await boards.create(analystA, {
      title: "引用已锁定卡片",
      tiles: [{ kind: "artifact", artifact_id: locked, layout: layout() }],
    });
    assert.equal((await boards.freezeAsReport(analystA, lockedOnly.id)).preset, "report");
    assert.equal(auditCount(db, "artifact_freeze"), 0);

    const board = await boards.create(admin, {
      title: "月度报告",
      tiles: [
        { kind: "artifact", artifact_id: live, layout: layout() },
        { kind: "artifact", artifact_id: locked, layout: layout(6) },
      ],
    });
    const report = await boards.freezeAsReport(admin, board.id);
    assert.equal(report.preset, "report");
    const frozen = artifactRecord(service, admin, live);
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
    assert.equal(auditCount(db, "artifact_freeze"), 1);
  }));

const HEADCOUNT_V2 = {
  title: "在职人数（按组织）",
  steps: [
    { id: "base", op: "scan", source: "staff", time: "at(clock)" },
    { id: "senior", op: "filter", from: "base", where: "job_level IN ('P5', 'P6')" },
    {
      id: "by_org",
      op: "aggregate",
      from: "senior",
      by: ["org_name"],
      measures: { headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
    },
  ],
};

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

    const v2 = await service.crystallize(admin, {
      query: { ...HEADCOUNT_V2 },
      id: "headcount_by_org",
      title: "在职人数（按组织）",
      version: "2",
      assertions: [
        {
          id: "org_a_october",
          description: "Org A 10 月 P5/P6 在职 6 人",
          clock: { kind: "point", at: "2026-10" },
          row_where: { org_name: "Org A" },
          column: "headcount",
          expect: 6,
        },
      ],
      validation_clock: "2026-10",
    });
    assert.ok(v2.ok, JSON.stringify(v2));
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

    const viewed = await boards.get(admin, board.id);
    assert.equal(viewed.has_drift, true);
    assert.equal(artifactTileOf(viewed.tiles).kind === "artifact", true);

    const comparison = await boards.compareTileDrift(analystA, ref);
    assert.equal(comparison.pinned.unit_version, "1");
    assert.equal(comparison.pinned.publication_version, VINTAGE_1);
    assert.equal(comparison.latest.unit_version, "2");
    assert.equal(comparison.latest.publication_version, VINTAGE_2);
    assert.ok(comparison.diff, "a logic version change carries a structural diff");
    assert.deepEqual(
      comparison.deltas.map((d) => [
        d.key_values.org_name,
        d.baseline_value,
        d.derived_value,
        d.diff,
      ]),
      [["Org A", 6, 5, -1]],
    );

    await rejectsWith(boards.upgradeTilePin(analystA, { ...ref, target: "both" }), 403);
    const logic = await boards.upgradeTilePin(admin, { ...ref, target: "logic" });
    assert.deepEqual(
      [logic.resolved_pins.logic.unit_version, logic.resolved_pins.vintage.publication_version],
      ["2", VINTAGE_1],
    );
    const afterLogic = artifactRecord(service, admin, artifact);
    assert.equal(afterLogic.logic_pin.unit_version, "2");
    assert.equal(afterLogic.vintage_pin.publication_version, VINTAGE_1);

    await boards.upgradeTilePin(admin, { ...ref, target: "vintage" });
    const upgraded = artifactRecord(service, admin, artifact);
    assert.equal(upgraded.vintage_pin.publication_version, VINTAGE_2);
    assert.equal(upgraded.clock_pin.mode, "fixed");
    assert.equal(auditCount(db, "artifact_upgrade"), 2);
    assert.equal((await boards.get(admin, board.id)).has_drift, false);
    const settled = await boards.compareTileDrift(admin, ref);
    assert.equal(settled.diff, undefined);
    assert.ok(settled.deltas.every((d) => d.diff === 0));
  }));
