import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  compileHybridUnit,
  type CrystalBoxPayload,
  isLocalMetricRef,
  isLocalUnitId,
} from "@pa/kernel";
import { manageBoard } from "../src/kernel/board_actions.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import type { CardResult } from "../src/kernel/inputs.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import { UnitRepository } from "../src/kernel/unit_repository.ts";
import type { Principal } from "../src/platform/principal.ts";
import { type AuditRequest, TILE_ROWS } from "../src/protocol/index.ts";
import { store } from "../src/kernel/write_plan.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite, type SqliteDatabase } from "../src/storage/sqlite.ts";
import { UnitOfWork } from "../src/storage/unit_of_work.ts";
import {
  CATALOG,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  heldTo,
  PRINCIPALS,
  singleCall,
  VINTAGE_1,
  VINTAGE_2,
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
const p5Aggregate = {
  title: "P5 人数简写",
  source: "staff",
  time: "at(clock)",
  where: "job_level = 'P5'",
  measures: {
    p5_count: { op: "count_distinct", column: "employee_id", title: "P5 人数" },
  },
};

function card(result: CardResult): CrystalBoxPayload {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}
const askInline = (
  service: KernelService,
  inline: unknown,
  extra: object = {},
  p: Principal = admin,
) => service.queries.runAlgebraicQuery(p, { metrics: [{ inline }], clock, ...extra });
const headcounts = ({ rows }: CrystalBoxPayload, col = "headcount") =>
  Object.fromEntries(rows.map((r) => [r.org_name?.value, r[col]?.value]));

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

test("inline metrics compute without registering personal metrics and deduplicate identical formulas", () =>
  withKernel(async ({ service, db }) => {
    const first = card(await askInline(service, derived));
    assert.deepEqual(headcounts(first), { "Org A": 4, "Org B": 3 });
    assert.ok(isLocalUnitId(singleCall(first).unit_id), singleCall(first).unit_id);
    assert.equal(singleCall(first).version, "local");
    assert.equal(singleCall(first).local, true);
    assert.equal(isLocalMetricRef(first.view_spec.metrics[0]!), true);
    assert.equal(first.title, derived.title);
    assert.equal(first.trust_badge, "derived");
    assert.deepEqual(
      first.diffs?.map(({ diff }) => [diff.base.id, diff.equivalence]),
      [[HEADCOUNT_UNIT.id, "calculation"]],
    );
    assert.deepEqual(heldTo(singleCall(first).reading), [["job_level", "P5"]]);

    const again = card(
      await askInline(service, { ...derived, steps: JSON.stringify(derived.steps) }),
    );
    assert.equal(again.run_id, first.run_id);

    const renamed = card(await askInline(service, { ...derived, title: "骨干人数" }));
    const plain = card(await askInline(service, standalone));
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
    const byPeople = card(await askInline(service, { ...measured, primary_measure: "headcount" }));
    const byRecords = card(await askInline(service, { ...measured, primary_measure: "records" }));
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

test("inline, aggregate shorthand and certified metrics compose freely in one query with pinned calls", () =>
  withKernel(async ({ service, db }) => {
    const queryTool = createKernelToolSurface({ kernel: service })
      .modelToolsFor(admin)
      .find((t) => t.name === "query")!;
    for (const bad of [
      { recipe: derived, clock },
      { metrics: [{ id: HEADCOUNT_UNIT.id }], clock },
      { metrics: [{ inline: { ...derived, sample_params: {} } }], clock },
      { metrics: [{ inline: { ...derived, domain: "规模" } }], clock },
      { metrics: [{ inline: { ...derived, metric_id: "p5" } }], clock },
    ])
      assert.equal(queryTool.inputSchema.safeParse(bad).success, false, JSON.stringify(bad));
    assert.ok(queryTool.inputSchema.safeParse({ metrics: [{ inline: derived }], clock }).success);
    assert.ok(
      queryTool.inputSchema.safeParse({ metrics: [{ aggregate: p5Aggregate }], clock }).success,
    );

    // Side-by-side mix: certified + inline + aggregate shorthand (and JSON-string aggregate).
    const mixed = card(
      await service.queries.runAlgebraicQuery(admin, {
        clock,
        group_by: ["org_name"],
        metrics: [
          HEADCOUNT_UNIT.id,
          { inline: derived, as: "inline_p5" },
          { aggregate: JSON.stringify(p5Aggregate), as: "agg_p5" },
        ],
      }),
    );
    assert.deepEqual(
      mixed.rows.map((r) => [
        r.org_name?.value,
        r.headcount?.value,
        r.inline_p5?.value,
        r.agg_p5?.value,
      ]),
      [
        ["Org A", 6, 4, 4],
        ["Org B", 4, 3, 3],
      ],
    );
    const { run: mixedRun } = await service.cards.open(admin, mixed.run_id);
    assert.equal(mixedRun.local_units?.length, 2);
    assert.equal(mixed.view_spec.metrics.filter((m) => isLocalMetricRef(m)).length, 2);

    // Aggregate shorthand rejects specialized sources without leaking unauthorized metadata.
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [
          {
            aggregate: {
              title: "匿名问卷简写",
              source: "pulse",
              time: "latest_on_or_before(clock)",
              measures: { n: { op: "count", title: "份数" } },
            },
          },
        ],
      }),
      "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
    );
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [
          {
            aggregate: {
              title: "存续流简写",
              source: "survival",
              time: "at(clock)",
              measures: { n: { op: "count", title: "人数" } },
            },
          },
        ],
      }),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
    );
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [
          {
            aggregate: {
              title: "汇总表简写",
              source: "hc_plan",
              time: "at(clock)",
              measures: { n: { op: "sum", column: "planned_headcount", title: "编制" } },
            },
          },
        ],
      }),
      "PARAM_INVALID",
    );

    // Inline calls pin callee versions and forbid calling local_ units.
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
    const { run_id } = card(await askInline(service, calling));
    const { run } = await service.cards.open(admin, run_id);
    assert.equal(run.local_units?.[0]?.nodes.find((n) => n.op === "call")?.version, "1");

    await refusedWith(
      service.queries.runAlgebraicQuery(admin, {
        from: run_id,
        metrics: [
          {
            inline: {
              title: "调用局部指标",
              steps: [{ id: "bad", op: "call", unit_id: run.local_units![0]!.id }],
            },
          },
        ],
      }),
      "LIFECYCLE_INVALID",
    );
    assert.deepEqual(units(db), []);
  }));

test("same inline definition with different call-site params shares one local unit", () =>
  withKernel(async ({ service }) => {
    const levelParam = { ...byLevel.params[0], default: undefined };
    const required = { ...byLevel, params: [levelParam] };
    await refusedWith(askInline(service, required), "PARAM_INVALID");

    const p5 = card(
      await service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [{ inline: required, params: { level: "P5" } }],
      }),
    );
    assert.deepEqual(headcounts(p5), { "Org A": 4, "Org B": 3 });
    assert.deepEqual(singleCall(p5).bound_args.level?.value, "P5");

    // Two invocations of the exact same inline formula with distinct call-site params and aliases.
    const byLevels = {
      title: "指定职级集合人数",
      params: [{ name: "levels", type: "string_list", title: "职级集合" }],
      steps: [
        HEADCOUNT_UNIT.steps[0],
        { id: "level", op: "filter", from: "base", where: "job_level IN (param(levels))" },
        { ...HEADCOUNT_UNIT.steps[1], from: "level" },
      ],
    };
    const both = card(
      await service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [
          { inline: byLevels, params: { levels: ["P5"] }, as: "p5_only" },
          { inline: byLevels, params: { levels: ["P5", "P6"] }, as: "p5_p6" },
        ],
      }),
    );
    assert.deepEqual(
      both.rows.map((r) => [r.org_name?.value, r.p5_only?.value, r.p5_p6?.value]),
      [
        ["Org A", 4, 6],
        ["Org B", 3, 4],
      ],
    );
    const { run } = await service.cards.open(admin, both.run_id);
    assert.equal(
      run.local_units?.length,
      1,
      "identical inline formula shares one local definition",
    );
    assert.equal(both.view_spec.metrics[0]!.unit_id, both.view_spec.metrics[1]!.unit_id);
    // Extracting a card whose two columns share one local unit requires no `measure`.
    const extracted = await service.metrics.defineMetric(admin, {
      from_run: { run_id: both.run_id },
    });
    assert.ok(extracted.ok, JSON.stringify(extracted));

    const p6 = card(
      await service.queries.rerunCard(admin, { run_id: p5.run_id, params: { level: "P6" } }),
    );
    assert.deepEqual(singleCall(p6).bound_args.level?.value, "P6");
    assert.equal(singleCall(p6).unit_id, singleCall(p5).unit_id);
  }));

test("derived inline and aggregate metrics compare with their official parent and refuse zero-diff", () =>
  withKernel(async ({ service, db }) => {
    const compared = await askInline(service, derived, { compare_to: "baseline" });
    card(compared);
    assert.equal(compared.comparison?.kind, "baseline");
    assert.deepEqual(
      compared.comparison.deltas.map((d) => d.diff),
      [-2, -1],
    );
    const { run_id } = card(await askInline(service, derived));
    const baseline = await service.queries.compareBaseline(admin, { run_id });
    assert.equal(baseline.parent.id, HEADCOUNT_UNIT.id);
    assert.equal(baseline.baseline.trust_badge, "certified");

    // Aggregate shorthand with based_on also computes baseline diff and compare_to: "baseline".
    const derivedAgg = await service.queries.runAlgebraicQuery(admin, {
      clock,
      group_by: ["org_name"],
      compare_to: "baseline",
      metrics: [
        {
          aggregate: {
            ...p5Aggregate,
            measures: {
              headcount: { op: "count_distinct", column: "employee_id", title: "P5 在职人数" },
            },
            based_on: { unit_id: HEADCOUNT_UNIT.id },
          },
        },
      ],
    });
    assert.equal(card(derivedAgg).trust_badge, "derived");
    assert.equal(derivedAgg.comparison?.kind, "baseline");

    const { based_on } = derived;
    const unchanged = { title: "照抄", steps: HEADCOUNT_UNIT.steps, based_on };
    await refusedWith(askInline(service, unchanged), "LIFECYCLE_INVALID", /完全一致/);
    await refusedWith(
      askInline(service, { ...derived, based_on: { unit_id: "missing" } }),
      "REFERENCE_UNKNOWN",
    );
    await refusedWith(askInline(service, standalone, { compare_to: "latest" }), "PARAM_INVALID");
    await refusedWith(
      askInline(service, { ...standalone, steps: [{ id: "x", op: "scan", source: "nowhere" }] }),
      "SYNTAX_ERROR",
    );
    assert.deepEqual(units(db), []);
  }));

test("Agent query({ from: run_id }) and Web rerunCard share unified edit, permission, vintage and comparison semantics", () =>
  withKernel(async ({ service, publish }) => {
    const original = card(await askInline(service, derived, { compare_to: "mom" }));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    assert.equal(original.comparison?.kind, "mom");

    // OpenResult (no compute edits): reopens cached result without recomputing.
    assert.equal((await service.cards.resolveCard(admin, run_id)).payload.run_id, run_id);
    assert.equal(
      card(await service.queries.runAlgebraicQuery(admin, { from: run_id })).run_id,
      run_id,
    );

    // Edit inherits compare_to when omitted, and drops it when compare_to: null.
    const editedKeep = card(
      await service.queries.runAlgebraicQuery(admin, { from: run_id, limit: 1 }),
    );
    assert.equal(editedKeep.comparison?.kind, "mom");
    const editedDrop = card(
      await service.queries.runAlgebraicQuery(admin, { from: run_id, compare_to: null }),
    );
    assert.equal(editedDrop.comparison, undefined);

    // Column-order independent metric addition on top of a local metric run.
    const orderA = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: editedDrop.run_id,
        metrics: [{ unit_id, local: true, as: "p5" }, HEADCOUNT_UNIT.id],
      }),
    );
    const orderB = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: editedDrop.run_id,
        metrics: [HEADCOUNT_UNIT.id, { unit_id, local: true, as: "p5" }],
      }),
    );
    assert.deepEqual(
      orderA.rows.map((r) => [r.org_name?.value, r.p5?.value, r.headcount?.value]),
      [
        ["Org A", 4, 6],
        ["Org B", 3, 4],
      ],
    );
    assert.deepEqual(
      orderB.rows.map((r) => [r.org_name?.value, r.p5?.value, r.headcount?.value]),
      [
        ["Org A", 4, 6],
        ["Org B", 3, 4],
      ],
    );
    assert.equal(orderA.title, `${derived.title}、${HEADCOUNT_UNIT.title}`);

    // Replacing a local metric with an official one drops unused local_units from the new run.
    const replaced = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: editedDrop.run_id,
        metrics: [HEADCOUNT_UNIT.id],
      }),
    );
    assert.equal((await service.cards.open(admin, replaced.run_id)).run.local_units, undefined);

    // Local metric IDs cannot be resolved outside their run/view context, nor spoofed on certified metrics.
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, { metrics: [unit_id] }),
      "REFERENCE_UNKNOWN",
    );
    await refusedWith(
      service.queries.runAlgebraicQuery(admin, {
        metrics: [{ unit_id: HEADCOUNT_UNIT.id, local: true }],
      }),
      "REFERENCE_UNKNOWN",
    );

    // Permission narrowing: OpenResult is forbidden, while both Agent edit and Web rerun recompute under narrowed scope.
    const narrowed = { ...admin, orgScope: analystA.orgScope };
    await assert.rejects(service.cards.resolveCard(narrowed, editedDrop.run_id), forbidden);
    await assert.rejects(
      service.queries.runAlgebraicQuery(narrowed, { from: editedDrop.run_id }),
      forbidden,
    );
    await assert.rejects(service.cards.resolveCard(viewerB, editedDrop.run_id), /不存在/);

    const agentNarrowed = card(
      await service.queries.runAlgebraicQuery(narrowed, { from: editedDrop.run_id, limit: 1 }),
    );
    const webNarrowed = card(
      await service.queries.rerunCard(narrowed, { run_id: editedDrop.run_id, limit: 1 }),
    );
    assert.deepEqual(headcounts(agentNarrowed), { "Org A": 4 });
    assert.deepEqual(headcounts(webNarrowed), { "Org A": 4 });

    // Vintage symmetry: both Agent edit and Web rerun stay on VINTAGE_1 until pin_mode: "latest".
    await publish(VINTAGE_2);
    assert.equal((await service.cards.resolveCard(admin, editedDrop.run_id)).stale, true);
    const agentEdit = card(
      await service.queries.runAlgebraicQuery(admin, { from: editedDrop.run_id, limit: 1 }),
    );
    const webEdit = card(
      await service.queries.rerunCard(admin, { run_id: editedDrop.run_id, limit: 1 }),
    );
    assert.equal(agentEdit.publication_version, VINTAGE_1);
    assert.equal(webEdit.publication_version, VINTAGE_1);
    const agentLatest = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: editedDrop.run_id,
        limit: 1,
        pin_mode: "latest",
      }),
    );
    assert.equal(agentLatest.publication_version, VINTAGE_2);
  }));

test("audit entries retain reachable local_units and resolve local metric titles after runs are deleted", () =>
  withKernel(async ({ service, db }) => {
    const { run_id } = card(await askInline(service, derived));
    const { local_units } = (await service.cards.open(admin, run_id)).run;
    assert.equal(local_units?.length, 1);
    const localId = local_units![0]!.id;
    await service.queries.exportCsv(admin, { run_id });
    await refusedWith(askInline(service, derived, { sort: "-nowhere" }), "REFERENCE_UNKNOWN");
    await service.queries.runAlgebraicQuery(admin, { metrics: [HEADCOUNT_UNIT.id], clock });
    db.exec("DELETE FROM kernel_run");

    const requests = rowsOf(db, "SELECT request_json FROM kernel_audit_log ORDER BY id").map(
      (row) => JSON.parse(String(row.request_json)) as AuditRequest,
    );
    const captured = requests.map((request) => {
      assert.equal(request.kind, "view");
      return request.view.local_units;
    });
    assert.equal(captured.length, 4);
    for (const kept of captured.slice(0, 3)) {
      assert.equal(kept?.length, 1);
      assert.deepEqual(compileHybridUnit(kept![0]!), local_units![0]);
    }
    assert.equal(captured[3], undefined);

    const overview = service.audit.getAuditOverview(admin);
    const localEntry = overview.recent.find((e) => e.unit_id === localId);
    assert.equal(localEntry?.unit_title, derived.title);
    assert.equal(localEntry?.metric_titles?.[localId], derived.title);
  }));

test("saving a view or board tile with local metrics keeps local_units on the view and registers zero personal metrics", () =>
  withKernel(async ({ service, db }) => {
    const original = card(await askInline(service, derived));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    const { governance } = (await service.cards.open(admin, run_id)).run;

    const saved = await service.views.saveViewByIntent(admin, { run_id, title: "骨干视图" });
    assert.deepEqual(units(db), [], "saving a view with local metrics must not write kernel_unit");
    assert.equal((await service.metrics.listPersonalMetrics(admin)).length, 0);
    assert.deepEqual(saved.view_spec.metrics, [
      { unit_id, version: "local", local: true, measures: "all" },
    ]);
    assert.deepEqual(saved.logic_pin.metrics, [
      { unit_id, version: "local", status: "derived", title: derived.title },
    ]);
    assert.equal(saved.logic_pin.logic_digest, governance.logic_digest);
    assert.ok("closure" in saved.drift && saved.drift.closure?.status === "current");

    const replayed = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
    assert.equal(singleCall(replayed).unit_id, unit_id);
    assert.equal(singleCall(replayed).local, true);
    assert.equal(replayed.diffs?.[0]?.diff.base.id, HEADCOUNT_UNIT.id);
    const drift = await service.queries.compareArtifactDrift(admin, saved.id);
    assert.ok(drift.comparison.deltas.every((d) => d.diff === 0));

    // Rename and archive also resolve local_units cleanly.
    const renamed = await service.views.changeArtifact(admin, saved.id, {
      title: "骨干视图（改名）",
      visibility: "shared",
    });
    assert.equal(renamed.title, "骨干视图（改名）");
    assert.ok("closure" in renamed.drift && renamed.drift.closure?.status === "current");

    // Board tiles with local metrics also keep personal metrics directory clean.
    const boards = new KernelBoardService({ kernel: service, db });
    const second = card(await askInline(service, byLevel, { clock: "latest", compare_to: "mom" }));
    const created = await manageBoard(service, admin, boards, {
      action: "create",
      title: "临时分析",
      visibility: "shared",
      tiles: [{ run_id: original.run_id }],
    });
    const board = await manageBoard(service, admin, boards, {
      action: "add_tile",
      board_id: created.id,
      tiles: [{ run_id: second.run_id }],
    });
    assert.deepEqual(units(db), []);
    assert.equal(board.tiles.length, 2);
    for (const [i, source] of [original, second].entries()) {
      const run = await boards.runTile(admin, { board_id: board.id, tile_id: board.tiles[i]!.id });
      assert.ok(run.payload, JSON.stringify(run));
      assert.equal(singleCall(run.payload).unit_id, singleCall(source).unit_id);
      assert.equal(run.payload.title, source.title);
      assert.equal(run.payload.view_spec.compare_to, source.view_spec.compare_to);
      assert.deepEqual(run.payload.comparison?.deltas, source.comparison?.deltas);
    }
    const shared = await boards.runTile(analystA, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
    });
    assert.deepEqual(shared.payload && headcounts(shared.payload), { "Org A": 4 });
    const pinned = await boards.pinRun(admin, {
      artifact: { run_id: original.run_id, visibility: "shared" },
      size: { w: 6, h: 8 },
      board: { kind: "existing", id: board.id, revision: board.revision },
    });
    assert.equal(pinned.tiles.length, 3);
    assert.deepEqual(units(db), []);
    const tileDrift = await boards.compareTileDrift(admin, {
      board_id: board.id,
      tile_id: board.tiles[0]!.id,
    });
    assert.ok(tileDrift.comparison.deltas.every((d) => d.diff === 0));
  }));

test("shared view whose local unit calls owner's personal metric replays and copies closure cleanly", () =>
  withKernel(async ({ service, db }) => {
    const ownerMetric = await service.metrics.defineMetric(admin, standalone);
    assert.ok(ownerMetric.ok);
    const localCallingPrivate = {
      title: "双倍 P5 人数",
      steps: [
        { id: "inner", op: "call", unit_id: ownerMetric.metric_id },
        {
          id: "doubled",
          op: "derive",
          from: "inner",
          cols: { twice: { expr: "headcount * 2", title: "双倍人数" } },
        },
        { id: "out", op: "select", from: "doubled", cols: ["org_name", "twice"] },
      ],
    };
    const ownerRun = card(await askInline(service, localCallingPrivate));
    const sharedView = await service.views.saveViewByIntent(admin, {
      run_id: ownerRun.run_id,
      title: "共享局部视图",
      visibility: "shared",
    });

    // Colleague replays the shared view under their own org grant.
    const colleagueReplay = card(
      await service.queries.runArtifactCard(analystA, { artifact_id: sharedView.id }),
    );
    assert.deepEqual(headcounts(colleagueReplay, "twice"), { "Org A": 8 });

    // Colleague saves a copy: copies owner's private callee into colleague's personal space and rewrites the local unit.
    const colleagueCopy = await service.views.saveViewByIntent(analystA, {
      run_id: colleagueReplay.run_id,
      title: "我的副本",
    });
    assert.equal(colleagueCopy.logic_pin.logic_digest, sharedView.logic_pin.logic_digest);
    const colleagueMetrics = await service.metrics.listPersonalMetrics(analystA);
    assert.equal(colleagueMetrics.length, 1, "only the called private metric is copied");
    assert.notEqual(colleagueMetrics[0]!.id, ownerMetric.metric_id);
    assert.equal(isLocalMetricRef(colleagueCopy.view_spec.metrics[0]!), true);

    // Even after the owner archives the original shared view, colleague's copy still replays cleanly.
    await service.views.archiveArtifact(admin, sharedView.id);
    const independent = card(
      await service.queries.runArtifactCard(analystA, { artifact_id: colleagueCopy.id }),
    );
    assert.deepEqual(headcounts(independent, "twice"), { "Org A": 8 });

    // Colleague cannot extract a local metric that calls another owner's uncopied private metric via from_view.
    const sharedView2 = await service.views.saveViewByIntent(admin, {
      run_id: ownerRun.run_id,
      title: "共享局部视图2",
      visibility: "shared",
    });
    const refusedExtract = await service.metrics.defineMetric(analystA, {
      from_view: { view_id: sharedView2.id },
    });
    assert.ok(!refusedExtract.ok);
    assert.equal(units(db).length, 2); // ownerMetric + colleague's copied metric only
  }));

test("define_metric supports aggregate shorthand and explicit extraction from_run / from_view with invariant logic digest", () =>
  withKernel(async ({ service, db }) => {
    // 1. Mutual exclusion checks.
    for (const bad of [
      { title: "无来源" },
      { title: "双来源", steps: standalone.steps, aggregate: p5Aggregate },
      { from_run: { run_id: "r1" }, from_view: { view_id: "v1" } },
      { aggregate: p5Aggregate, output: "result" },
    ])
      await assert.rejects(service.metrics.defineMetric(admin, bad));

    // 2. Define via aggregate shorthand.
    const fromAgg = await service.metrics.defineMetric(admin, {
      metric_id: "p5_agg_metric",
      aggregate: p5Aggregate,
    });
    assert.ok(fromAgg.ok, JSON.stringify(fromAgg));
    assert.equal(fromAgg.title, p5Aggregate.title);
    const aggRun = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [fromAgg.metric_id],
        group_by: ["org_name"],
        clock,
      }),
    );
    assert.deepEqual(headcounts(aggRun, "p5_count"), { "Org A": 4, "Org B": 3 });

    // 3. Explicit extraction from_run preserves executionDigest identically.
    const localCard = card(await askInline(service, derived));
    const localRunRecord = (await service.cards.open(admin, localCard.run_id)).run;
    const extracted = await service.metrics.defineMetric(admin, {
      metric_id: "p5_extracted",
      from_run: { run_id: localCard.run_id },
    });
    assert.ok(extracted.ok, JSON.stringify(extracted));
    assert.equal(extracted.status, "derived");
    assert.equal(extracted.diff?.base.id, HEADCOUNT_UNIT.id);
    const extractedCard = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [extracted.metric_id],
        clock,
      }),
    );
    const extractedRunRecord = (await service.cards.open(admin, extractedCard.run_id)).run;
    assert.equal(
      extractedRunRecord.governance.logic_digest,
      localRunRecord.governance.logic_digest,
      "extracting a local metric to v1 personal metric must preserve logic_digest identically",
    );

    // 4. Multi-local-unit card requires `measure`; extracting official metric is refused.
    const multiLocal = card(
      await service.queries.runAlgebraicQuery(admin, {
        clock,
        group_by: ["org_name"],
        metrics: [
          HEADCOUNT_UNIT.id,
          { inline: derived, as: "p5_inline" },
          { aggregate: p5Aggregate, as: "p5_agg" },
        ],
      }),
    );
    const missingMeasure = await service.metrics.defineMetric(admin, {
      from_run: { run_id: multiLocal.run_id },
    });
    assert.ok(!missingMeasure.ok && missingMeasure.diagnostics[0]?.code === "PARAM_INVALID");
    const officialRefused = await service.metrics.defineMetric(admin, {
      from_run: { run_id: multiLocal.run_id, measure: "headcount" },
    });
    assert.ok(!officialRefused.ok && officialRefused.diagnostics[0]?.code === "LIFECYCLE_INVALID");
    const chosen = await service.metrics.defineMetric(admin, {
      title: "提取自多指标卡",
      from_run: { run_id: multiLocal.run_id, measure: "p5_agg" },
    });
    assert.ok(chosen.ok, JSON.stringify(chosen));
    assert.equal(chosen.title, "提取自多指标卡");

    // 5. Explicit extraction from_view works and checks permissions.
    const savedLocal = await service.views.saveViewByIntent(admin, {
      run_id: localCard.run_id,
      title: "待提取视图",
      visibility: "shared",
    });
    const fromView = await service.metrics.defineMetric(analystA, {
      title: "同事提取的 P5",
      from_view: { view_id: savedLocal.id },
    });
    assert.ok(fromView.ok, JSON.stringify(fromView));
    const noPack: Principal = { ...analystA, packIds: [] };
    await assert.rejects(
      service.metrics.defineMetric(noPack, { from_view: { view_id: savedLocal.id } }),
    );
    // Permission-revoked user cannot extract from an old run either (neither pack revocation nor org narrowing).
    await assert.rejects(
      service.metrics.defineMetric(
        { ...admin, packIds: [] },
        { from_run: { run_id: localCard.run_id } },
      ),
      forbidden,
    );
    const revokedAdmin = { ...admin, orgScope: analystA.orgScope };
    await assert.rejects(
      service.metrics.defineMetric(revokedAdmin, { from_run: { run_id: localCard.run_id } }),
      forbidden,
    );

    // 6. Attribution ratio companion stays isolated and cannot be extracted.
    const ratioCard = card(
      await service.queries.runAlgebraicQuery(admin, {
        clock,
        metrics: [
          {
            aggregate: {
              title: "P5 占比",
              source: "staff",
              time: "at(clock)",
              measures: {
                p5_rate: {
                  op: "safe_ratio",
                  title: "P5 占比",
                  value_unit: "percent",
                  numerator: {
                    op: "count_distinct",
                    column: "employee_id",
                    where: "job_level = 'P5'",
                  },
                  denominator: { op: "count_distinct", column: "employee_id" },
                },
              },
            },
          },
        ],
      }),
    );
    const unitsBeforeExplain = units(db).length;
    const explained = await service.attributions.explain(admin, {
      run_id: ratioCard.run_id,
      dimensions: ["org_name"],
    });
    assert.equal(explained.dimensions[0]?.status, "explained");
    assert.equal(
      units(db).length,
      unitsBeforeExplain,
      "attribution companion never touches kernel_unit",
    );
    const companionRuns = rowsOf(
      db,
      `SELECT run_id FROM kernel_attribution_run WHERE attribution_id = '${explained.run_id}' AND dimension = 'org_name'`,
    );
    assert.ok(companionRuns.length > 0);
    const refusedCompanion = await service.metrics.defineMetric(admin, {
      from_run: { run_id: String(companionRuns[0]!.run_id) },
    });
    assert.ok(
      !refusedCompanion.ok && refusedCompanion.diagnostics[0]?.code === "LIFECYCLE_INVALID",
      JSON.stringify(refusedCompanion),
    );
  }));

test("a tile of figures alone is compact, one with a chart keeps the standard height", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const grouped = card(await askInline(service, derived));
    const total = card(
      await askInline(service, {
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

test("a local metric is certified only after explicit extraction, and local_ prefix is reserved", () =>
  withKernel(async ({ service, db }) => {
    const original = card(await askInline(service, standalone));
    const { run_id } = original;
    const { unit_id } = singleCall(original);
    const metric = await service.metrics.defineMetric(admin, { from_run: { run_id } });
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
    for (const subject of [{ run_id }, { run_id, metric_id }])
      await assert.rejects(service.metrics.certifyMetric(admin, { ...official, ...subject }));
    await assert.rejects(
      service.metrics.certifyMetric(admin, { ...official, metric_id, id: "local_deadbeef" }),
      /业务指标标识/,
    );
    await assert.rejects(
      service.metrics.defineMetric(admin, { ...standalone, metric_id: "local_deadbeef" }),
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

test("P0-1: shared view exposes only exact pinned (unit_id, version) closure and blocks edits from resolving unshared versions or hidden dependencies", () =>
  withKernel(async ({ service, db }) => {
    const stepOn = (where: string, col: string, title: string) => [
      HEADCOUNT_UNIT.steps[0],
      { id: "f", op: "filter", from: "base", where },
      {
        id: "result",
        op: "aggregate",
        from: "f",
        by: ["param(group_by)"],
        measures: { [col]: { op: "count_distinct", column: "employee_id", title } },
      },
    ];
    const params = [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }];

    // Owner (admin) creates B@1, A@1 -> B@1, unshared C@1, and unshared A@2 -> C@1.
    const depB = await service.metrics.defineMetric(admin, {
      title: "私人依赖 B",
      params,
      steps: stepOn("job_level = 'P5'", "b_cnt", "B 人数"),
    });
    assert.ok(depB.ok, JSON.stringify(depB));
    const depC = await service.metrics.defineMetric(admin, {
      title: "未共享依赖 C",
      params,
      steps: stepOn("job_level = 'P6'", "c_cnt", "C 人数"),
    });
    assert.ok(depC.ok, JSON.stringify(depC));

    const callUnitSteps = (targetId: string, version: string, col: string, out: string) => [
      {
        id: "inner",
        op: "call",
        unit_id: targetId,
        version,
        args: { group_by: "param(group_by)" },
      },
      {
        id: "result",
        op: "derive",
        from: "inner",
        columns: { [out]: { expr: `${col} * 1`, title: out } },
      },
    ];
    const metricAv1 = await service.metrics.defineMetric(admin, {
      title: "共享指标 A",
      params,
      steps: callUnitSteps(depB.metric_id, depB.version, "b_cnt", "a_val"),
    });
    assert.ok(metricAv1.ok, JSON.stringify(metricAv1));
    assert.equal(metricAv1.version, "1");

    // 1. Shared view via local unit calling A@1, and shared view directly pinning A@1.
    const localRun = card(
      await askInline(service, {
        title: "局部包裹 A@1",
        params,
        steps: [
          {
            id: "a_call",
            op: "call",
            unit_id: metricAv1.metric_id,
            version: "1",
            args: { group_by: "param(group_by)" },
          },
          {
            id: "result",
            op: "derive",
            from: "a_call",
            columns: { wrapped: { expr: "a_val + 1", title: "包裹值" } },
          },
        ],
      }),
    );
    const sharedViaLocal = await service.views.saveArtifact(admin, {
      run_id: localRun.run_id,
      title: "共享局部视图（仅含 A@1）",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    const directRun = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [{ unit_id: metricAv1.metric_id, version: "1" }],
        clock,
      }),
    );
    const sharedDirect = await service.views.saveArtifact(admin, {
      run_id: directRun.run_id,
      title: "共享直接视图（锁定 A@1）",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });

    // Now owner publishes unshared A@2 -> C@1.
    const metricAv2 = await service.metrics.defineMetric(admin, {
      metric_id: metricAv1.metric_id,
      title: "未共享新版 A@2",
      params,
      steps: callUnitSteps(depC.metric_id, depC.version, "c_cnt", "a_val"),
    });
    assert.ok(metricAv2.ok, JSON.stringify(metricAv2));
    assert.equal(metricAv2.version, "2");

    // Verify UnitRepository.resolverForArtifact loads ONLY A@1 and B@1, never A@2 or C@1.
    const repo = new UnitRepository(db, () => new Date(), new UnitOfWork(db));
    const pkgUnits = (await service.publications.snapshot()).units;
    const directRecord = service.views.findArtifact(analystA, sharedDirect.id)!;
    const directRegistry = repo.resolverForArtifact(analystA, directRecord, pkgUnits);
    assert.ok(directRegistry.resolve(metricAv1.metric_id, "1"));
    assert.equal(directRegistry.resolve(metricAv1.metric_id, "2"), undefined);
    assert.ok(directRegistry.resolve(depB.metric_id, "1"));
    assert.equal(directRegistry.resolve(depC.metric_id, "1"), undefined);

    // Reader (analystA) can replay both shared views at A@1.
    const readerLocal = card(
      await service.queries.runArtifactCard(analystA, { artifact_id: sharedViaLocal.id }),
    );
    assert.equal(readerLocal.rows[0]?.wrapped?.value, 5);
    const readerDirect = card(
      await service.queries.runArtifactCard(analystA, { artifact_id: sharedDirect.id }),
    );
    assert.equal(readerDirect.rows[0]?.a_val?.value, 4);

    // Reader CANNOT switch direct shared view to unshared A@2 via from_run, from_view, or rerunCard.
    await refusedWith(
      service.queries.runAlgebraicQuery(analystA, {
        from: readerDirect.run_id,
        metrics: [{ unit_id: metricAv1.metric_id, version: "2" }],
      }),
      "REFERENCE_UNKNOWN",
    );
    await refusedWith(
      service.queries.runAlgebraicQuery(analystA, {
        from: sharedDirect.id,
        metrics: [{ unit_id: metricAv1.metric_id, version: "2" }],
      }),
      "REFERENCE_UNKNOWN",
    );
    await refusedWith(
      service.queries.rerunCard(analystA, {
        run_id: readerDirect.run_id,
        metrics: [{ unit_id: metricAv1.metric_id, version: "2" }],
      }),
      "REFERENCE_UNKNOWN",
    );

    // Reader CANNOT pull out hidden dependencies B@1 or C@1, nor A@1 from the local-wrapped view,
    // nor call any of the owner's private units inside a newly authored inline formula.
    for (const target of [
      metricAv1.metric_id,
      { unit_id: metricAv1.metric_id, version: "2" },
      depB.metric_id,
      depC.metric_id,
    ]) {
      await refusedWith(
        service.queries.runAlgebraicQuery(analystA, {
          from: readerLocal.run_id,
          metrics: [target],
        }),
        "REFERENCE_UNKNOWN",
      );
    }
    for (const target of [depB.metric_id, depC.metric_id]) {
      await refusedWith(
        service.queries.runAlgebraicQuery(analystA, {
          from: readerDirect.run_id,
          metrics: [target],
        }),
        "REFERENCE_UNKNOWN",
      );
    }
    for (const target of [
      { unit_id: metricAv1.metric_id, version: "1" },
      { unit_id: metricAv1.metric_id, version: "2" },
      { unit_id: depB.metric_id, version: "1" },
      { unit_id: depC.metric_id, version: "1" },
    ]) {
      await refusedWith(
        service.queries.runAlgebraicQuery(analystA, {
          from: readerDirect.run_id,
          metrics: [
            {
              inline: {
                title: "试图调用原作者私人指标",
                params,
                steps: [
                  {
                    id: "steal",
                    op: "call",
                    unit_id: target.unit_id,
                    version: target.version,
                    args: { group_by: "param(group_by)" },
                  },
                ],
                output: "steal",
              },
            },
          ],
        }),
        "REFERENCE_UNKNOWN",
      );
    }

    // pin_mode: "latest" on the pinned shared view still resolves only A@1 (never A@2).
    const latestOnShared = card(
      await service.queries.runAlgebraicQuery(analystA, {
        from: sharedDirect.id,
        pin_mode: "latest",
      }),
    );
    assert.equal(latestOnShared.rows[0]?.a_val?.value, 4);
    assert.equal(latestOnShared.view_spec.metrics[0]?.version, "1");
  }));

test("P1-1: historical from_run and pinned from_view refuse silent logic_digest drift and primary_measure override", () =>
  withKernel(async ({ service, publish }) => {
    const localCard = card(await askInline(service, standalone));
    const pinnedView = await service.views.saveArtifact(admin, {
      run_id: localCard.run_id,
      title: "锁定历史口径视图",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });

    // Extracting forbids overriding primary_measure (which would alter logic_digest).
    await assert.rejects(
      service.metrics.defineMetric(admin, {
        from_run: { run_id: localCard.run_id },
        primary_measure: "headcount",
      }),
      /primary_measure/,
    );
    await assert.rejects(
      service.metrics.defineMetric(admin, {
        from_view: { view_id: pinnedView.id },
        primary_measure: "headcount",
      }),
      /primary_measure/,
    );

    // Publish a new vintage whose staff default_predicate changes the statistical population.
    const alteredCatalog = structuredClone(CATALOG);
    alteredCatalog.sources.staff.default_predicate = {
      kind: "binary",
      op: "eq",
      left: { kind: "col", name: "job_level" },
      right: { kind: "lit", value: "P5" },
    };
    await publish("2026-10-v2-pred", { catalog: alteredCatalog });

    // Both from_run (historical run) and from_view (pinned historical view) MUST reject drift.
    const fromRunDrifted = await service.metrics.defineMetric(admin, {
      title: "历史漂移提取",
      from_run: { run_id: localCard.run_id },
    });
    assert.equal(fromRunDrifted.ok, false, JSON.stringify(fromRunDrifted));
    if (!fromRunDrifted.ok) assert.equal(fromRunDrifted.diagnostics[0]?.code, "LIFECYCLE_INVALID");

    const fromViewDrifted = await service.metrics.defineMetric(admin, {
      title: "锁定视图漂移提取",
      from_view: { view_id: pinnedView.id },
    });
    assert.equal(fromViewDrifted.ok, false, JSON.stringify(fromViewDrifted));
    if (!fromViewDrifted.ok)
      assert.equal(fromViewDrifted.diagnostics[0]?.code, "LIFECYCLE_INVALID");
  }));

test("reserved metric ids are refused by definition, certification, generation and persistence", () =>
  withKernel(async ({ service, db }) => {
    const before = units(db);
    const repo = new UnitRepository(db, () => new Date(), new UnitOfWork(db));
    const baseUnits = (await service.publications.snapshot()).units;
    for (const bad of ["local", "local_", "local_x", "view_1234abcd"]) {
      assert.throws(() => repo.newPersonalId(baseUnits, bad), /保留/);
      const compiled = compileHybridUnit({ ...standalone, id: bad, version: "1" });
      assert.throws(() => repo.registerUnit(admin.userId, compiled, baseUnits), /保留/);
      await assert.rejects(
        service.metrics.defineMetric(admin, { ...standalone, metric_id: bad }),
        /业务指标标识|保留/,
      );
      await assert.rejects(
        service.metrics.certifyMetric(admin, {
          metric_id: "any_metric",
          id: bad,
          version: "1",
          checks: [],
        }),
        /业务指标标识/,
      );
    }
    assert.deepEqual(units(db), before);
  }));

test("P1-5: define_metric extraction guards catch revoked shared views and publication switches between plan and commit", () =>
  withKernel(async ({ service, db, publish }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const defineTool = surface.modelToolsFor(analystA).find((t) => t.name === "define_metric")!;

    const ownerRun = card(await askInline(service, standalone));
    const shared = await service.views.saveArtifact(admin, {
      run_id: ownerRun.run_id,
      title: "共享局部视图 TOCTOU",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "latest",
      clock_mode: "fixed",
    });
    const readerRun = card(
      await service.queries.runArtifactCard(analystA, { artifact_id: shared.id }),
    );

    // 1. Revoking the shared view between plan and commit rejects both from_run and from_view with 409.
    const propFromRun = await defineTool.propose!(analystA, {
      title: "提取自共享运行",
      from_run: { run_id: readerRun.run_id },
    });
    assert.ok(propFromRun.ok, JSON.stringify(!propFromRun.ok && propFromRun.error));
    const propFromView = await defineTool.propose!(analystA, {
      title: "提取自共享视图",
      from_view: { view_id: shared.id },
    });
    assert.ok(propFromView.ok, JSON.stringify(!propFromView.ok && propFromView.error));

    await service.views.changeArtifact(admin, shared.id, {
      title: shared.title,
      visibility: "private",
    });
    const beforeRevoke = units(db);
    for (const proposal of [propFromRun, propFromView]) {
      const committed = await proposal.commit();
      assert.equal(committed.ok, false);
      if (!committed.ok) assert.equal(committed.error.code, "CONFLICT");
    }
    assert.deepEqual(units(db), beforeRevoke);

    // 2. Switching live publication between plan and commit rejects both from_run and from_view with 409.
    await service.views.changeArtifact(admin, shared.id, {
      title: shared.title,
      visibility: "shared",
    });
    const propRunPub = await defineTool.propose!(analystA, {
      title: "发布切换前计划 run",
      from_run: { run_id: readerRun.run_id },
    });
    assert.ok(propRunPub.ok, JSON.stringify(!propRunPub.ok && propRunPub.error));
    const propViewPub = await defineTool.propose!(analystA, {
      title: "发布切换前计划 view",
      from_view: { view_id: shared.id },
    });
    assert.ok(propViewPub.ok, JSON.stringify(!propViewPub.ok && propViewPub.error));

    await publish("2026-10-v2-toctou");
    const beforePub = units(db);
    for (const proposal of [propRunPub, propViewPub]) {
      const committed = await proposal.commit();
      assert.equal(committed.ok, false);
      if (!committed.ok) assert.equal(committed.error.code, "CONFLICT");
    }
    assert.deepEqual(units(db), beforePub);
  }));

test("P2-2: user local metrics named attribution_numerator/attribution_denominator extract cleanly while internal attribution companion runs are rejected", () =>
  withKernel(async ({ service, db }) => {
    // 1. User-authored local metric with columns literally named attribution_numerator & attribution_denominator.
    const customNamed = card(
      await askInline(service, {
        title: "自定义归因列名指标",
        steps: [
          HEADCOUNT_UNIT.steps[0],
          {
            id: "result",
            op: "aggregate",
            from: "base",
            by: ["org_name"],
            measures: {
              attribution_numerator: {
                op: "count_distinct",
                column: "employee_id",
                where: "job_level = 'P5'",
                title: "分子人数",
              },
              attribution_denominator: {
                op: "count_distinct",
                column: "employee_id",
                title: "分母人数",
              },
            },
          },
        ],
      }),
    );
    assert.ok(customNamed.rows.length > 0);
    const extracted = await service.metrics.defineMetric(admin, {
      title: "合法提取的同名列指标",
      from_run: { run_id: customNamed.run_id },
    });
    assert.ok(extracted.ok, JSON.stringify(extracted));

    // 2. Real internal companion run generated by AttributionService on a ratio metric is strictly rejected.
    const ratioCard = card(
      await askInline(service, {
        title: "P5 占比",
        params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
        steps: [
          HEADCOUNT_UNIT.steps[0],
          {
            id: "result",
            op: "aggregate",
            from: "base",
            by: ["param(group_by)"],
            measures: {
              p5_ratio: {
                op: "safe_ratio",
                title: "P5 占比",
                value_unit: "percent",
                numerator: {
                  op: "count_distinct",
                  column: "employee_id",
                  where: "job_level = 'P5'",
                },
                denominator: { op: "count_distinct", column: "employee_id" },
              },
            },
          },
        ],
      }),
    );
    const explained = await service.attributions.explain(admin, { run_id: ratioCard.run_id });
    assert.ok(explained.dimensions.length > 0);
    const memberRows = rowsOf(
      db,
      `SELECT m.run_id, r.governance_json FROM kernel_attribution_run m
       JOIN kernel_run r ON r.id = m.run_id
       WHERE m.attribution_id = '${explained.run_id}' AND m.run_id != '${ratioCard.run_id}'`,
    );
    const companion = memberRows.find(
      (r) =>
        (JSON.parse(String(r.governance_json)) as { internal_attribution?: boolean })
          .internal_attribution === true,
    );
    assert.ok(companion, "expected an internal_attribution companion run");
    const run_id = String(companion.run_id);
    assert.deepEqual(
      (await service.cards.openAttribution(admin, explained.run_id)).dimensions,
      explained.dimensions,
    );
    for (const attempt of [
      () => service.cards.getCrystalPayload(admin, run_id),
      () => service.queries.runAlgebraicQuery(admin, { from: run_id }),
      () => service.queries.runAlgebraicQuery(admin, { from: run_id, clock }),
      () => service.queries.rerunCard(admin, { run_id, clock }),
      () => service.views.saveArtifact(admin, { run_id }),
      () => service.views.saveViewByIntent(admin, { run_id }),
      () =>
        manageBoard(service, admin, new KernelBoardService({ kernel: service, db }), {
          action: "create",
          title: "内部运行",
          tiles: [{ run_id }],
        }),
    ])
      await assert.rejects(attempt(), /归因内部辅助运行/);
    const blocked = await service.metrics.defineMetric(admin, {
      title: "试图提取归因内部辅助指标",
      from_run: { run_id: String(companion.run_id) },
    });
    assert.equal(blocked.ok, false, JSON.stringify(blocked));
    if (!blocked.ok) assert.equal(blocked.diagnostics[0]?.code, "LIFECYCLE_INVALID");
  }));

test("P2-4: saving an edited shared view copies only foreign private metrics and preserves caller's own personal metrics", () =>
  withKernel(async ({ service, db }) => {
    const ownerMetric = await service.metrics.defineMetric(admin, {
      ...standalone,
      title: "管理员私人指标",
    });
    assert.ok(ownerMetric.ok, JSON.stringify(ownerMetric));
    const ownerRun = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [ownerMetric.metric_id],
        clock,
      }),
    );
    const shared = await service.views.saveArtifact(admin, {
      run_id: ownerRun.run_id,
      title: "管理员共享视图",
      visibility: "shared",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });

    const readerOwn = await service.metrics.defineMetric(analystA, {
      title: "分析师自有私人指标",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          id: "result",
          op: "aggregate",
          from: "base",
          by: ["org_name"],
          measures: {
            own_cnt: { op: "count_distinct", column: "employee_id", title: "自有计数" },
          },
        },
      ],
    });
    assert.ok(readerOwn.ok, JSON.stringify(readerOwn));

    // Reader opens shared view, appends their own personal metric, and saves as their own view.
    const edited = card(
      await service.queries.runAlgebraicQuery(analystA, {
        from: shared.id,
        metrics: [ownerMetric.metric_id, readerOwn.metric_id],
      }),
    );
    const readerUnitsBefore = rowsOf(
      db,
      `SELECT id FROM kernel_unit WHERE owner_id = '${analystA.userId}' AND space = 'personal'`,
    );
    const saved = await service.views.saveArtifact(analystA, {
      run_id: edited.run_id,
      title: "分析师另存视图",
      visibility: "private",
    });
    const readerUnitsAfter = rowsOf(
      db,
      `SELECT id FROM kernel_unit WHERE owner_id = '${analystA.userId}' AND space = 'personal'`,
    );

    // Only admin's private metric was copied; analystA's own metric was NOT duplicated.
    assert.equal(readerUnitsAfter.length, readerUnitsBefore.length + 1);
    const savedMetricIds = saved.view_spec.metrics.map((m) => m.unit_id);
    assert.ok(savedMetricIds.includes(readerOwn.metric_id));
    assert.ok(!savedMetricIds.includes(ownerMetric.metric_id));
  }));

test("latest and drift never promote a local call's private A@2 over the displayed A@1", () =>
  withKernel(async ({ service }) => {
    const first = await service.metrics.defineMetric(admin, standalone);
    assert.ok(first.ok);
    const unit_id = first.metric_id;
    const second = await service.metrics.defineMetric(admin, {
      metric_id: unit_id,
      title: "含内部列的新版",
      steps: [
        ...standalone.steps,
        {
          op: "derive",
          id: "extra",
          from: HEADCOUNT_UNIT.steps[1].id,
          cols: { unique_hidden: { expr: "headcount * 2", title: "内部列" } },
        },
      ],
    });
    assert.ok(second.ok, JSON.stringify(second));
    assert.equal(second.version, "2");
    const wrapper = {
      inline: {
        title: "局部调用",
        steps: [
          { id: "inner", op: "call", unit_id, version: "2" },
          {
            id: "calc",
            op: "derive",
            from: "inner",
            cols: { wrapped: { expr: "headcount + 1", title: "人数加一" } },
          },
          { id: "out", op: "select", from: "calc", cols: ["org_name", "wrapped"] },
        ],
      },
    };
    const direct = { unit_id, version: "1", measures: "all" };
    const original = card(
      await service.queries.runAlgebraicQuery(admin, { metrics: [direct, wrapper], clock }),
    );
    const { id: artifact_id } = await service.views.saveArtifact(admin, {
      run_id: original.run_id,
      visibility: "shared",
    });
    const check = (payload: CrystalBoxPayload) => {
      assert.equal(payload.view_spec.metrics[0]?.version, "1");
      assert.deepEqual(
        payload.columns.map((c) => c.key),
        ["org_name", "headcount", "wrapped"],
      );
      assert.doesNotMatch(JSON.stringify(payload), /unique_hidden/);
    };
    for (const principal of [admin, analystA]) {
      for (const mode of [
        { pin_mode: "pinned" },
        { pin_mode: "latest" },
        { logic_override: "latest" },
      ])
        check(card(await service.queries.runArtifactCard(principal, { artifact_id, ...mode })));
      check(
        card(
          await service.queries.runAlgebraicQuery(principal, {
            from: artifact_id,
            pin_mode: "latest",
          }),
        ),
      );
      check(
        card(
          await service.queries.runAlgebraicQuery(principal, {
            from: artifact_id,
            compare_to: "latest",
          }),
        ),
      );
      const drift = await service.queries.compareArtifactDrift(principal, artifact_id);
      check(drift.pinned);
      check(drift.latest);
      assert.doesNotMatch(JSON.stringify(drift), /unique_hidden/);
    }
    await refusedWith(
      service.queries.runAlgebraicQuery(analystA, {
        from: artifact_id,
        metrics: [{ unit_id, version: "2" }],
      }),
      "REFERENCE_UNKNOWN",
    );
    for (const metrics of [[direct], [wrapper], [direct, wrapper]]) {
      const { run_id } = card(await service.queries.runAlgebraicQuery(admin, { metrics, clock }));
      await assert.rejects(
        service.views.saveArtifact(admin, { run_id, visibility: "shared", logic_mode: "follow" }),
        /官方指标/,
      );
      await assert.rejects(
        service.views.saveViewByIntent(admin, { run_id, advanced_pins: { logic_mode: "follow" } }),
        /官方指标/,
      );
      const live = await service.views.saveViewByIntent(admin, { run_id, intent: "live" });
      assert.equal(live.logic_pin.mode, "pinned");
    }
  }));

test("extraction checks persisted bindings, scope, role and bans inside the write transaction", async () => {
  const authDb = await openSqlite(":memory:");
  try {
    await migrateDatabase(authDb, "server/src/storage/auth_migrations");
    await withKernel(
      async ({ db, service }) => {
        const { userId, role, orgScope, packIds } = admin;
        const bind = () =>
          db
            .prepare("INSERT INTO user_access_pack(user_id,pack_id) VALUES(?,?)")
            .run(userId, packIds[0]!);
        bind();
        const { run_id } = card(await askInline(service, standalone));
        const { id: view_id } = await service.views.saveArtifact(admin, { run_id });
        const before = units(db);
        const conflict = async (change: () => unknown) => {
          const plans = await Promise.all(
            [{ from_run: { run_id } }, { from_view: { view_id } }].map((source) =>
              service.metrics.definition(admin, source).plan({}),
            ),
          );
          change();
          for (const plan of plans)
            await assert.rejects(
              store(plan, service.work),
              (e: unknown) =>
                e instanceof KernelRequestError && e.status === 409 && e.code === "CONFLICT",
            );
          assert.deepEqual(units(db), before);
        };
        // A binding can be the only persisted state for an injected principal.
        await conflict(() =>
          db.prepare("DELETE FROM user_access_pack WHERE user_id=?").run(userId),
        );
        bind();
        authDb
          .prepare(
            "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt,role) VALUES(?,?,?,1,0,0,?)",
          )
          .run(userId, admin.name, admin.email, role);
        db.prepare(
          "INSERT INTO user_authorization(user_id,role,org_scope_json,revision) VALUES(?,?,?,1)",
        ).run(userId, role, JSON.stringify(orgScope));
        await conflict(() =>
          db.prepare("DELETE FROM user_access_pack WHERE user_id=?").run(userId),
        );
        bind();
        const scope = (value: Principal["orgScope"]) =>
          db
            .prepare("UPDATE user_authorization SET org_scope_json=? WHERE user_id=?")
            .run(JSON.stringify(value), userId);
        await conflict(() => scope(analystA.orgScope));
        scope(orgScope);
        await conflict(() => db.exec("UPDATE user_authorization SET role='user'"));
        db.exec("UPDATE user_authorization SET role='admin'");
        await conflict(() => authDb.exec("UPDATE user SET banned=1"));
        authDb.exec("UPDATE user SET banned=0");
        const plan = await service.metrics.definition(admin, { from_run: { run_id } }).plan({});
        assert.ok((await store(plan, service.work)).value.ok);
      },
      { authDb },
    );
  } finally {
    authDb.close();
  }
});

test("local metrics survive business ranking, presentation handles, snapshot replay and cell inspection", () =>
  withKernel(async ({ service, db }) => {
    const query = (input: object) => service.queries.runAlgebraicQuery(admin, input).then(card);
    const compare_to = { clock: { kind: "point", at: "2026-09" } };
    const ranked = await query({
      metrics: [{ inline: byLevel }, { aggregate: p5Aggregate }],
      group_by: ["org_name"],
      clock,
      compare_to,
      sort: [{ column: "p5_count", value: "delta", direction: "desc" }],
      limit: 1,
    });
    assert.equal(ranked.rows.length, 1);
    assert.equal(ranked.comparison?.deltas.length, 2);
    const shown = await query({ from: ranked.run_id, presentation: { default_view: "table" } });
    const saved = await service.views.saveViewByIntent(admin, {
      run_id: shown.run_id,
      intent: "snapshot",
    });
    assert.equal(service.views.findArtifact(admin, saved.id)?.local_units?.length, 2);
    const replay = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
    for (const current of [await query({ from: shown.run_id }), replay]) {
      assert.deepEqual(current.rows, ranked.rows);
      assert.deepEqual(current.view_spec.compare_to, compare_to);
      assert.deepEqual(current.comparison?.deltas, ranked.comparison?.deltas);
      for (const measure of ["headcount", "p5_count"]) {
        assert.ok(current.columns.find((c) => c.key === measure)?.drilldown);
        const page = await service.drilldown.inspectRecords(admin, {
          run_id: current.run_id,
          measure,
          row: 0,
        });
        assert.equal(page.total_records, current.rows[0]![measure]!.value);
      }
    }
    for (const from of [saved.id, shown.run_id]) {
      const edited = await query({ from, clock: "2026-11" });
      assert.deepEqual(edited.view_spec.compare_to, compare_to);
      const cleared = await query({ from, compare_to: null });
      assert.equal(cleared.comparison, undefined);
      assert.equal(cleared.view_spec.sort, undefined);
      assert.equal(cleared.view_spec.limit, undefined);
      assert.equal(cleared.rows.length, 2);
      const limited = await service.queries.runAlgebraicQuery(admin, {
        from,
        compare_to: null,
        limit: 1,
      });
      assert.ok(!limited.ok);
      assert.equal(limited.diagnostics[0]?.disposition, "ask_user");
    }
    assert.deepEqual(units(db), []);
  }));

test("a peer with its own local formula replays on edit without adding that formula to the current view", () =>
  withKernel(async ({ service, db }) => {
    const query = (input: object) => service.queries.runAlgebraicQuery(admin, input).then(card);
    const peer = { metrics: [{ aggregate: p5Aggregate, as: "headcount" }] };
    const original = await query({ metrics: [{ inline: byLevel }], clock, compare_to: peer });
    const edited = card(
      await service.queries.rerunCard(admin, { run_id: original.run_id, clock: "2026-11" }),
    );
    for (const current of [original, await query({ from: original.run_id }), edited]) {
      assert.equal(current.comparison?.kind, "peer");
      assert.deepEqual(current.comparison?.slice, peer);
      assert.equal(current.view_spec.compare_to, undefined);
      const { run } = await service.cards.open(admin, current.run_id);
      const ref = await service.cards.open(admin, run.comparison!.reference_run_id);
      assert.deepEqual(
        run.local_units?.map((u) => u.title),
        [byLevel.title],
      );
      assert.deepEqual(
        ref.run.local_units?.map((u) => u.title),
        [p5Aggregate.title],
      );
      assert.deepEqual(ref.run.clock, current.clock);
    }
    const cleared = await query({ from: edited.run_id, compare_to: null });
    assert.equal(cleared.comparison, undefined);
    const saved = await service.views.saveViewByIntent(admin, { run_id: original.run_id });
    assert.equal(saved.view_spec.compare_to, undefined);
    assert.deepEqual(units(db), []);
  }));
