import { strict as assert } from "node:assert";
import { test } from "node:test";
import { compileHybridUnit, type CrystalBoxPayload, isSyntheticMetricId } from "@pa/kernel";
import { manageBoard } from "../src/kernel/board_actions.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import { type AuditRequest, TILE_ROWS } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";
import {
  filteredHeadcount,
  HEADCOUNT_UNIT,
  heldTo,
  PRINCIPALS,
  VINTAGE_2,
  singleCall,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const clock = "2026-10";
/** P5 staff only, derived from the official headcount. */
const derived = filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数");
/** The same steps as a calculation of its own. */
const { based_on: _, ...standalone } = derived;
const byLevel = {
  title: "指定职级在职人数",
  params: [{ name: "level", type: "string", title: "职级", default: "P5" }],
  steps: [
    HEADCOUNT_UNIT.steps[0],
    { id: "level", op: "filter", from: "base", where: "job_level = param(level)" },
    { ...HEADCOUNT_UNIT.steps[1], from: "level" },
  ],
};

function card(result: CardResult): CrystalBoxPayload {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}
const ask = (service: KernelService, recipe: unknown, extra: object = {}, p: Principal = admin) =>
  service.queries.runAlgebraicQuery(p, { recipe, clock, ...extra });
const headcounts = ({ rows }: CrystalBoxPayload) =>
  Object.fromEntries(rows.map((r) => [r.org_name?.value, r.headcount?.value]));

const rowsOf = (db: SqliteDatabase, sql: string) =>
  (db.prepare(sql).all() as Record<string, unknown>[]).map((row) => ({ ...row }));
const units = (db: SqliteDatabase) =>
  rowsOf(db, "SELECT id, version, space, status, title, parent_id FROM kernel_unit ORDER BY rowid");

async function refusedWith(run: Promise<CardResult>, code: string, message?: RegExp) {
  const result = await run;
  assert.ok(!result.ok, "expected a refusal");
  assert.equal(result.diagnostics[0]?.code, code, JSON.stringify(result.diagnostics));
  if (message) assert.match(result.diagnostics[0].message, message);
}
const forbidden = (error: unknown) =>
  error instanceof KernelRequestError && error.code === "FORBIDDEN";

test("a recipe is computed without registering a metric, and an equal recipe is the same run", () =>
  withKernel(async ({ service, db }) => {
    const first = card(await ask(service, derived));
    assert.deepEqual(headcounts(first), { "Org A": 4, "Org B": 3 });
    assert.ok(isSyntheticMetricId(singleCall(first).unit_id), singleCall(first).unit_id);
    assert.equal(singleCall(first).version, "draft");
    assert.equal(first.title, derived.title);
    assert.equal(first.trust_badge, "derived");
    assert.deepEqual(
      first.diffs?.map(({ diff }) => [diff.base.id, diff.equivalence]),
      [[HEADCOUNT_UNIT.id, "calculation"]],
    );
    assert.deepEqual(heldTo(singleCall(first).reading), [["job_level", "P5"]]);

    const again = card(await ask(service, { ...derived, steps: JSON.stringify(derived.steps) }));
    assert.equal(again.run_id, first.run_id);

    const renamed = card(await ask(service, { ...derived, title: "骨干人数" }));
    const plain = card(await ask(service, standalone));
    const measured = {
      ...standalone,
      steps: [
        ...standalone.steps.slice(0, 2),
        {
          ...standalone.steps[2],
          measures: {
            ...HEADCOUNT_UNIT.steps[1]!.measures,
            records: { op: "count", title: "记录数" },
          },
        },
      ],
    };
    const byPeople = card(await ask(service, { ...measured, primary_measure: "headcount" }));
    const byRecords = card(await ask(service, { ...measured, primary_measure: "records" }));
    assert.equal(plain.trust_badge, "draft");
    assert.equal(plain.diffs, undefined);
    assert.equal(byRecords.primary_measure, "records");
    const cards = [first, renamed, plain, byPeople, byRecords];
    assert.equal(new Set(cards.map((c) => c.run_id)).size, 5);
    assert.equal(new Set(cards.map((c) => singleCall(c).unit_id)).size, 5);

    assert.deepEqual(units(db), []);
    assert.equal((await service.metrics.listPersonalMetrics(admin)).length, 0);
    assert.equal(JSON.stringify(await service.catalog.browseCatalog(admin)).includes("P5"), false);
  }));

test("a recipe stands alone, holds six fields and its callees are pinned", () =>
  withKernel(async ({ service }) => {
    const query = createKernelToolSurface({ kernel: service })
      .modelToolsFor(admin)
      .find((t) => t.name === "query")!;
    for (const input of [
      { recipe: derived, metrics: [HEADCOUNT_UNIT.id] },
      { recipe: derived, from: "some_view" },
      { recipe: { ...derived, sample_params: {} } },
      { recipe: { ...derived, domain: "规模" } },
      { recipe: { ...derived, metric_id: "p5" } },
    ])
      assert.equal(query.inputSchema.safeParse(input).success, false, JSON.stringify(input));
    assert.ok(query.inputSchema.safeParse({ recipe: derived, clock }).success);

    const calling = {
      title: "人数倍增",
      steps: [
        { id: "official", op: "call", unit_id: HEADCOUNT_UNIT.id },
        {
          id: "doubled",
          op: "derive",
          from: "official",
          cols: { twice: { expr: "headcount * 2", title: "两倍人数" } },
        },
      ],
    };
    const { run_id } = card(await ask(service, calling));
    const { run } = await service.cards.open(admin, run_id);
    assert.equal(run.recipe?.nodes.find((n) => n.op === "call")?.version, "1");
  }));

test("a derived recipe compares with its official parent and one that changes nothing is refused", () =>
  withKernel(async ({ service, db }) => {
    const compared = await ask(service, derived, { compare_to: "baseline" });
    card(compared);
    assert.equal(compared.comparison?.kind, "baseline");
    assert.deepEqual(
      compared.comparison.deltas.map((d) => d.diff),
      [-2, -1],
    );
    const { run_id } = card(await ask(service, derived));
    const baseline = await service.queries.compareBaseline(admin, { run_id });
    assert.equal(baseline.parent.id, HEADCOUNT_UNIT.id);
    assert.equal(baseline.baseline.trust_badge, "certified");

    const { based_on } = derived;
    const unchanged = { title: "照抄", steps: HEADCOUNT_UNIT.steps, based_on };
    await refusedWith(ask(service, unchanged), "LIFECYCLE_INVALID", /完全一致/);
    await refusedWith(
      ask(service, { ...derived, based_on: { unit_id: "missing" } }),
      "REFERENCE_UNKNOWN",
    );
    await refusedWith(ask(service, standalone, { compare_to: "latest" }), "PARAM_INVALID");
    await refusedWith(
      ask(service, { ...standalone, steps: [{ id: "x", op: "scan", source: "nowhere" }] }),
      "SYNTAX_ERROR",
    );
    assert.deepEqual(units(db), []);
  }));

test("a recipe takes its parameters from their defaults and a rerun overrides them", () =>
  withKernel(async ({ service }) => {
    const p5 = card(await ask(service, byLevel));
    assert.deepEqual(headcounts(p5), { "Org A": 4, "Org B": 3 });
    assert.deepEqual(singleCall(p5).bound_args.level?.value, "P5");
    const level = { ...byLevel.params[0], default: undefined };
    const required = { ...byLevel, params: [level] };
    await refusedWith(ask(service, required), "PARAM_INVALID");
    const given = await service.queries.runAlgebraicQuery(
      admin,
      { recipe: required, clock },
      { params: { level: "P5" } },
    );
    assert.deepEqual(headcounts(card(given)), headcounts(p5));

    const p6 = card(
      await service.queries.rerunCard(admin, { run_id: p5.run_id, params: { level: "P6" } }),
    );
    assert.deepEqual(singleCall(p6).bound_args.level?.value, "P6");
    assert.equal(singleCall(p6).unit_id, singleCall(p5).unit_id);
  }));

test("a recipe's card reopens, reruns and joins other metrics until its viewer loses the grant", () =>
  withKernel(async ({ service, publish }) => {
    const original = card(await ask(service, derived));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    assert.equal((await service.cards.resolveCard(admin, run_id)).payload.run_id, run_id);
    assert.equal(
      card(await service.queries.runAlgebraicQuery(admin, { from: run_id })).run_id,
      run_id,
    );
    const earlier = card(await service.queries.rerunCard(admin, { run_id, clock: "2026-09" }));
    assert.equal(singleCall(earlier).unit_id, unit_id);
    assert.equal(earlier.diffs?.[0]?.diff.base.id, HEADCOUNT_UNIT.id);
    const beside = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: run_id,
        metrics: [{ id: unit_id, as: "p5" }, HEADCOUNT_UNIT.id],
      }),
    );
    assert.deepEqual(
      beside.rows.map((r) => [r.p5?.value, r.headcount?.value]),
      [
        [4, 6],
        [3, 4],
      ],
    );
    assert.equal(beside.title, `${derived.title}、${HEADCOUNT_UNIT.title}`);
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, { metrics: [unit_id] }),
      "REFERENCE_UNKNOWN",
    );

    const narrowed = { ...admin, orgScope: analystA.orgScope };
    await assert.rejects(service.cards.resolveCard(narrowed, run_id), forbidden);
    await assert.rejects(
      service.queries.runAlgebraicQuery(narrowed, { from: run_id, limit: 1 }),
      forbidden,
    );
    await assert.rejects(service.cards.resolveCard(viewerB, run_id), /不存在/);
    // A rerun computes the recipe anew, under the grant the caller holds now.
    assert.deepEqual(headcounts(card(await service.queries.rerunCard(narrowed, { run_id }))), {
      "Org A": 4,
    });

    await publish(VINTAGE_2);
    assert.equal((await service.cards.resolveCard(admin, run_id)).stale, true);
    const replayed = card(await service.queries.rerunCard(admin, { run_id, limit: 1 }));
    assert.equal(singleCall(replayed).unit_id, unit_id);
    assert.notEqual(replayed.publication_version, VINTAGE_2);
  }));

test("an audit entry spells out the recipe, so its logic outlives the run", () =>
  withKernel(async ({ service, db }) => {
    const { run_id } = card(await ask(service, derived));
    const { recipe } = (await service.cards.open(admin, run_id)).run;
    await service.queries.exportCsv(admin, { run_id });
    await refusedWith(ask(service, derived, { sort: "-nowhere" }), "REFERENCE_UNKNOWN");
    await service.queries.runAlgebraicQuery(admin, { metrics: [HEADCOUNT_UNIT.id], clock });
    db.exec("DELETE FROM kernel_run");

    const requests = rowsOf(db, "SELECT request_json FROM kernel_audit_log ORDER BY id").map(
      (row) => JSON.parse(String(row.request_json)) as AuditRequest,
    );
    const recipes = requests.map((request) => {
      assert.equal(request.kind, "view");
      return request.view.recipe;
    });
    assert.equal(recipes.length, 4);
    for (const kept of recipes.slice(0, 3)) assert.deepEqual(compileHybridUnit(kept), recipe);
    assert.equal(recipes[3], undefined);
  }));

test("saving a recipe's card names the metric in the same transaction and keeps its digest", () =>
  withKernel(async ({ service, db }) => {
    const original = card(await ask(service, derived, { group_by: undefined }));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    const { governance } = (await service.cards.open(admin, run_id)).run;

    db.exec(
      "CREATE TRIGGER no_views BEFORE INSERT ON kernel_artifact BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    await assert.rejects(service.views.saveViewByIntent(admin, { run_id }), /full/);
    assert.deepEqual(units(db), []);
    db.exec("DROP TRIGGER no_views");

    const saved = await service.views.saveViewByIntent(admin, { run_id, title: "骨干" });
    const [named, ...others] = units(db);
    assert.equal(others.length, 0);
    assert.match(String(named?.id), /^m_[0-9a-f]{8}$/);
    assert.deepEqual(
      { ...named, id: "" },
      {
        id: "",
        version: "1",
        space: "personal",
        status: "derived",
        title: derived.title,
        parent_id: HEADCOUNT_UNIT.id,
      },
    );
    assert.deepEqual(saved.view_spec.metrics, [
      { unit_id: named!.id, version: "1", measures: "all" },
    ]);
    assert.deepEqual(saved.logic_pin.metrics, [
      { unit_id: named!.id, version: "1", status: "derived", title: derived.title },
    ]);
    assert.equal(saved.logic_pin.logic_digest, governance.logic_digest);
    assert.ok("closure" in saved.drift && saved.drift.closure?.status === "current");
    assert.deepEqual(
      (await service.metrics.listPersonalMetrics(admin)).map((m) => m.id),
      [named!.id],
    );

    const replayed = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
    assert.equal(singleCall(replayed).unit_id, named!.id);
    assert.equal(replayed.diffs?.[0]?.diff.base.id, HEADCOUNT_UNIT.id);
    const drift = await service.queries.compareArtifactDrift(admin, saved.id);
    assert.ok(drift.comparison.deltas.every((d) => d.diff === 0));
    // The card on screen is still the run it was.
    assert.equal(
      singleCall((await service.cards.resolveCard(admin, run_id)).payload).unit_id,
      unit_id,
    );
  }));

test("a tile of figures alone is compact, one with a chart keeps the standard height", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const grouped = card(await ask(service, derived));
    const total = card(
      await ask(service, {
        title: "总人数",
        steps: [HEADCOUNT_UNIT.steps[0], { ...HEADCOUNT_UNIT.steps[1], by: [] }],
      }),
    );
    const figures = await manageBoard(service, admin, boards, {
      action: "create",
      title: "数字与图",
      tiles: [{ run_id: total.run_id }, { run_id: grouped.run_id }],
    });
    assert.deepEqual(
      figures.tiles.map((t) => t.layout.h),
      [TILE_ROWS.compact, TILE_ROWS.standard],
    );
  }));

test("board tiles take a recipe's run and name its metric", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const first = card(await ask(service, derived));
    const second = card(await ask(service, byLevel));
    const created = await manageBoard(service, admin, boards, {
      action: "create",
      title: "临时分析",
      visibility: "shared",
      tiles: [{ run_id: first.run_id }],
    });
    const board = await manageBoard(service, admin, boards, {
      action: "add_tile",
      board_id: created.id,
      tiles: [{ run_id: second.run_id }],
    });
    assert.deepEqual(
      units(db).map((u) => [u.title, u.status, /^m_[0-9a-f]{8}$/.test(String(u.id))]),
      [
        [derived.title, "derived", true],
        [byLevel.title, "draft", true],
      ],
    );
    assert.equal(board.tiles.length, 2);
    for (const [i, source] of [first, second].entries()) {
      const run = await boards.runTile(admin, { board_id: board.id, tile_id: board.tiles[i]!.id });
      assert.ok(run.payload, JSON.stringify(run));
      assert.equal(singleCall(run.payload).unit_id, units(db)[i]!.id);
      assert.equal(run.payload.title, source.title);
    }
    // A colleague reads the shared board under their own grant.
    const shared = await boards.runTile(analystA, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
    });
    assert.deepEqual(shared.payload && headcounts(shared.payload), { "Org A": 4 });
    const pinned = await boards.pinRun(admin, {
      artifact: { run_id: first.run_id, visibility: "shared" },
      size: { w: 6, h: 8 },
      board: { kind: "existing", id: board.id, revision: board.revision },
    });
    assert.equal(pinned.tiles.length, 3);
    assert.equal(units(db).length, 3);
    const drift = await boards.compareTileDrift(admin, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
    });
    assert.ok(drift.comparison.deltas.every((d) => d.diff === 0));
  }));

test("a recipe is certified once it is a metric, never by its card or the id it ran under", () =>
  withKernel(async ({ service, db }) => {
    const original = card(await ask(service, standalone));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    const metric = await service.metrics.defineMetric(admin, standalone);
    assert.ok(metric.ok, JSON.stringify(metric));
    const { metric_id } = metric;
    const before = units(db);
    const official = {
      id: "p5_headcount",
      version: "1",
      checks: [
        { clock, row_where: { org_name: "Org A" }, column: "headcount", expect: 4, decimals: 0 },
      ],
    };
    const synthetic = await service.metrics.certifyMetric(admin, {
      ...official,
      metric_id: unit_id,
    });
    assert.ok(!synthetic.ok && synthetic.diagnostics[0]?.code === "REFERENCE_UNKNOWN");
    // A card is not something to certify, alone or beside the metric it shows.
    for (const subject of [{ run_id }, { run_id, metric_id }])
      await assert.rejects(service.metrics.certifyMetric(admin, { ...official, ...subject }));
    await assert.rejects(
      service.metrics.certifyMetric(admin, { ...official, metric_id, id: "metric_deadbeef" }),
      /业务指标标识/,
    );
    await assert.rejects(
      service.metrics.defineMetric(admin, { ...standalone, metric_id: "metric_deadbeef" }),
      /业务指标标识/,
    );
    assert.deepEqual(units(db), before);

    const sealed = await service.metrics.certifyMetric(admin, { ...official, metric_id });
    assert.ok(sealed.ok, JSON.stringify(sealed));
    assert.deepEqual(units(db), [
      ...before,
      {
        id: "p5_headcount",
        version: "1",
        space: "certified",
        status: "certified",
        title: derived.title,
        parent_id: null,
      },
    ]);
  }));
