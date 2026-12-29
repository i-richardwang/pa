import assert from "node:assert/strict";
import { test } from "bun:test";
import { agentHandoffPrompt, applyViewFilterPatch, sameViewFilter } from "@pa/kernel/protocol";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { createKernelToolSurface, type KernelTool } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

const { admin, analystA } = PRINCIPALS;

function toolOf(tools: readonly KernelTool[], name: string): KernelTool {
  const found = tools.find((t) => t.name === name);
  assert.ok(found, `missing tool ${name}`);
  return found;
}

const staffAggregate = {
  title: "在职人数",
  source: "staff",
  time: "at(clock)",
  measures: {
    headcount: { op: "count_distinct", column: "employee_id", title: "在职人数" },
  },
};

test("run_id follow-ups support incremental filters, uniform null clears, natural org_scope and lookup from run_id", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const tools = surface.modelToolsFor(admin);
    const query = toolOf(tools, "query");
    const lookup = toolOf(tools, "lookup");

    // 1. Fresh query with ergonomic object org_scope (no `kind: "scoped"` wrapper) and initial filter.
    const r1 = await query.execute(admin, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-10",
      org_scope: { organizations: ["Org A"] },
      filters: [{ column: "job_level", value: "P5" }],
    });
    assert.ok(r1.ok, JSON.stringify(r1));
    assert.deepEqual(r1.structured.org_scope, [{ kind: "scoped", organizations: ["Org A"] }]);
    assert.deepEqual(r1.structured.filters, [{ column: "job_level", op: "eq", value: "P5" }]);
    const run1 = r1.structured.run_id as string;

    // 2. lookup candidate values directly from run_id inherits card sources and org_scope.
    const looked = await lookup.execute(admin, {
      dimensions: [{ from: run1, column: "job_level" }],
    });
    assert.ok(looked.ok, JSON.stringify(looked));
    const dim = (looked.structured.dimensions as { from: string; values: string[] }[])[0]!;
    assert.equal(dim.from, run1);
    assert.ok(dim.values.includes("P5"));
    assert.ok(dim.values.includes("P6"));

    // Mixing `from` with `sources` or `org_scope` is rejected cleanly.
    const badLookup = await lookup.execute(admin, {
      dimensions: [{ from: run1, column: "job_level", sources: ["staff"] }],
    });
    assert.equal(badLookup.ok, false);
    assert.equal(badLookup.error.code, "VALIDATION_ERROR");

    // 3. Incremental filter `{ add }` keeps the existing filter intact instead of silently replacing it.
    const r2 = await query.execute(admin, {
      from: run1,
      filters: { add: [{ column: "perf_rating", value: "A" }] },
    });
    assert.ok(r2.ok, JSON.stringify(r2));
    assert.deepEqual(r2.structured.filters, [
      { column: "job_level", op: "eq", value: "P5" },
      { column: "perf_rating", op: "eq", value: "A" },
    ]);
    const run2 = r2.structured.run_id as string;

    // Direct contradiction on an already-filtered column is rejected with actionable remove+add hint.
    const conflict = await query.execute(admin, {
      from: run2,
      filters: { add: [{ column: "job_level", value: "P6" }] },
    });
    assert.equal(conflict.ok, false);
    assert.match(conflict.error.diagnostics?.[0]?.suggestion ?? "", /remove/);

    // Incremental `{ add }` without `from` is rejected.
    const freshPatch = await query.execute(admin, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-10",
      filters: { add: [{ column: "job_level", value: "P5" }] },
    });
    assert.equal(freshPatch.ok, false);

    // 4. Incremental `{ remove, add }` switches one column while keeping the other, plus compare & sort.
    const r3 = await query.execute(admin, {
      from: run2,
      filters: {
        remove: ["job_level"],
        add: [{ column: "job_level", value: "P6" }],
      },
      group_by: ["org_name"],
      compare_to: "mom",
      sort: "-headcount",
      limit: 5,
    });
    assert.ok(r3.ok, JSON.stringify(r3));
    assert.deepEqual(r3.structured.filters, [
      { column: "perf_rating", op: "eq", value: "A" },
      { column: "job_level", op: "eq", value: "P6" },
    ]);
    const cmp = r3.structured.comparison as { replays_on_edit: boolean; persists_on_save: boolean };
    assert.equal(cmp.replays_on_edit, true);
    assert.equal(cmp.persists_on_save, true);

    // 5. Uniform `null` clears filters, group_by, sort, limit, org_scope and compare_to in one rule.
    const r4 = await query.execute(admin, {
      from: r3.structured.run_id as string,
      filters: null,
      group_by: null,
      sort: null,
      limit: null,
      org_scope: null,
      compare_to: null,
    });
    assert.ok(r4.ok, JSON.stringify(r4));
    assert.equal(r4.structured.filters, undefined);
    assert.deepEqual(r4.structured.group_by, []);
    assert.equal(r4.structured.sort, undefined);
    assert.equal(r4.structured.limit, undefined);
    assert.equal(r4.structured.org_scope, undefined);
    assert.equal(r4.structured.comparison, undefined);
  }));

test("catalog.inspect.unfold resolves unambiguous sub-metric unit_id and disambiguates repeated calls", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const tools = surface.modelToolsFor(admin);
    const catalog = toolOf(tools, "catalog");
    const define = toolOf(tools, "define_metric");

    const singleWrapper = await define.execute(admin, {
      title: "单次调用包装",
      steps: [
        { id: "hires_step", op: "call", unit_id: HEADCOUNT_UNIT.id },
        {
          id: "out",
          op: "derive",
          from: "hires_step",
          cols: { doubled: { expr: "headcount * 2", title: "双倍人数", value_unit: "number" } },
        },
      ],
    });
    assert.ok(singleWrapper.ok, JSON.stringify(singleWrapper));
    const singleId = singleWrapper.structured.metric_id as string;

    // Unambiguous callee unit_id expands identically to passing step id.
    const byUnit = await catalog.execute(admin, {
      inspect: { metrics: [singleId], unfold: [HEADCOUNT_UNIT.id] },
    });
    const byStep = await catalog.execute(admin, {
      inspect: { metrics: [singleId], unfold: ["hires_step"] },
    });
    assert.ok(byUnit.ok, JSON.stringify(byUnit));
    assert.ok(byStep.ok, JSON.stringify(byStep));
    assert.deepEqual(byUnit.structured.metrics, byStep.structured.metrics);

    // Repeated calls to the same unit_id refuse unit_id and list the step IDs to choose from.
    const doubleWrapper = await define.execute(admin, {
      title: "双次调用包装",
      steps: [
        { id: "first_call", op: "call", unit_id: HEADCOUNT_UNIT.id },
        { id: "second_call", op: "call", unit_id: HEADCOUNT_UNIT.id },
        {
          id: "joined",
          op: "left_join",
          left: "first_call",
          right: "second_call",
          on: ["org_name"],
          right_prefix: "b_",
        },
        {
          id: "out",
          op: "derive",
          from: "joined",
          cols: {
            total: { expr: "headcount + b_headcount", title: "合并人数", value_unit: "number" },
          },
        },
      ],
    });
    assert.ok(doubleWrapper.ok, JSON.stringify(doubleWrapper));
    const ambiguous = await catalog.execute(admin, {
      inspect: {
        metrics: [doubleWrapper.structured.metric_id as string],
        unfold: [HEADCOUNT_UNIT.id],
      },
    });
    assert.equal(ambiguous.ok, false);
    assert.match(ambiguous.error.diagnostics?.[0]?.suggestion ?? "", /first_call.*second_call/);
  }));

test("write tools reject conflicting fields, silent metric creation, silent comparison drops and expose direct paragraph coordinates", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const tools = surface.modelToolsFor(admin);
    const catalog = toolOf(tools, "catalog");
    const query = toolOf(tools, "query");
    const boardTool = toolOf(tools, "board");
    const defineTool = toolOf(tools, "define_metric");
    const saveTool = toolOf(tools, "save_view");

    // 1. Shared board writing static text requires explicit expect_digest confirmation on direct execution.
    const createSharedArgs = {
      action: "create",
      title: "团队周报",
      visibility: "shared",
      layout_mode: "document",
      tiles: [{ markdown: "# 概览\n\n第一段结论。\n\n重复段。\n\n重复段。" }],
    };
    const needsConfirm = await boardTool.execute(admin, createSharedArgs);
    assert.equal(needsConfirm.ok, false);
    assert.equal(needsConfirm.error.code, "CONFIRMATION_REQUIRED");
    assert.equal(needsConfirm.error.disposition, "ask_user");
    assert.equal(
      needsConfirm.error.change?.kind === "board.write" && needsConfirm.error.change.unscoped_text,
      true,
    );
    const created = await boardTool.execute(admin, {
      ...createSharedArgs,
      expect_digest: needsConfirm.error.change!.digest,
    });
    assert.ok(created.ok, JSON.stringify(created));
    const boardId = created.structured.board_id as string;

    // Private board creation with markdown stays 1-step without expect_digest.
    const privateBoard = await boardTool.execute(admin, {
      action: "create",
      title: "个人笔记",
      tiles: [{ markdown: "私有说明" }],
    });
    assert.ok(privateBoard.ok, JSON.stringify(privateBoard));

    // Shared board adding only a view tile (no markdown) stays 1-step; adding markdown requires confirmation.
    const viewRun = await query.execute(admin, {
      metrics: [HEADCOUNT_UNIT.id],
      clock: "2026-10",
    });
    assert.ok(viewRun.ok);
    const sharedView = await saveTool.execute(admin, {
      run_id: viewRun.structured.run_id as string,
      visibility: "shared",
    });
    assert.ok(sharedView.ok);
    const viewOnlyAdd = await boardTool.execute(admin, {
      action: "add_tile",
      board_id: boardId,
      tiles: [{ view_id: sharedView.structured.view_id as string }],
    });
    assert.ok(viewOnlyAdd.ok, JSON.stringify(viewOnlyAdd));

    const sharedProseAdd = await boardTool.execute(admin, {
      action: "add_tile",
      board_id: boardId,
      tiles: [{ markdown: "新增公开结论" }],
    });
    assert.equal(sharedProseAdd.ok, false);
    assert.equal(sharedProseAdd.error.code, "CONFIRMATION_REQUIRED");

    // A board that flips from private to shared invalidates any earlier dry_run digest.
    const privateId = privateBoard.structured.board_id as string;
    const addArgs = {
      action: "add_tile",
      board_id: privateId,
      tiles: [{ markdown: "按私有板拟定的数字" }],
    };
    const privPreview = await boardTool.execute(admin, { ...addArgs, dry_run: true });
    assert.ok(privPreview.ok, JSON.stringify(privPreview));
    const privDigest = (privPreview.structured.change as { digest: string }).digest;
    const privCurrent = await boards.get(admin, privateId);
    await boards.update(admin, privateId, {
      revision: privCurrent.revision,
      visibility: "shared",
    });
    const staleAfterShare = await boardTool.execute(admin, {
      ...addArgs,
      expect_digest: privDigest,
    });
    assert.equal(staleAfterShare.ok, false);
    assert.equal(staleAfterShare.error.code, "CONFLICT");

    const silentPriv = await boardTool.execute(admin, {
      action: "add_tile",
      board_id: boardId,
      visibility: "private",
      tiles: [{ markdown: "不能悄悄写进共享板" }],
      dry_run: true,
    });
    assert.equal(silentPriv.ok, false);
    assert.match(silentPriv.error.message, /visibility/);

    for (const invalidBoard of [
      { action: "archive", board_id: boardId, tiles: [{ markdown: "无关" }] },
      { action: "create", title: "重名", board_id: boardId },
      { action: "freeze_report", board_id: boardId, preset: "report" },
      { action: "edit_text", board_id: boardId, revision: 1, edits: [] },
    ]) {
      const res = await boardTool.execute(admin, invalidBoard);
      assert.equal(res.ok, false, JSON.stringify(invalidBoard));
      assert.equal(res.error.code, "VALIDATION_ERROR");
    }

    // 2. catalog.inspect.boards returns structured `paragraphs: [{ paragraph, line }]`; unique `before` needs no paragraph index.
    const inspected = await catalog.execute(admin, { inspect: { boards: [boardId] } });
    assert.ok(inspected.ok, JSON.stringify(inspected));
    const board = (
      inspected.structured.boards as {
        revision: number;
        tiles: { id: string; paragraphs?: { paragraph: number; line: number }[] }[];
      }[]
    )[0]!;
    const textTile = board.tiles[0]!;
    assert.deepEqual(textTile.paragraphs, [
      { paragraph: 1, line: 3 },
      { paragraph: 2, line: 5 },
      { paragraph: 3, line: 7 },
    ]);

    // Omitting `paragraph` succeeds when `before` uniquely matches one paragraph.
    const uniqueEditArgs = {
      action: "revise",
      board_id: boardId,
      revision: board.revision,
      edits: [{ tile_id: textTile.id, before: "第一段结论。", after: "更新后的第一段结论。" }],
    };
    const uniqueEdit = await boardTool.execute(admin, { ...uniqueEditArgs, dry_run: true });
    assert.ok(uniqueEdit.ok, JSON.stringify(uniqueEdit));
    const uniqueChange = uniqueEdit.structured.change as {
      mode: string;
      digest: string;
      tiles: { paragraph: number }[];
    };
    assert.equal(uniqueChange.mode, "revise");
    assert.equal(uniqueChange.tiles[0]?.paragraph, 1);

    // Direct revise on shared board prose refuses without expect_digest and succeeds with it.
    const reviseNoDigest = await boardTool.execute(admin, uniqueEditArgs);
    assert.equal(reviseNoDigest.ok, false);
    assert.equal(reviseNoDigest.error.code, "CONFIRMATION_REQUIRED");
    const reviseConfirmed = await boardTool.execute(admin, {
      ...uniqueEditArgs,
      expect_digest: uniqueChange.digest,
    });
    assert.ok(reviseConfirmed.ok, JSON.stringify(reviseConfirmed));

    // Omitting `paragraph` on duplicated text fails and tells the exact candidate paragraph numbers.
    const dupEdit = await boardTool.execute(admin, {
      action: "revise",
      board_id: boardId,
      revision: (reviseConfirmed.structured.board as { revision: number }).revision,
      edits: [{ tile_id: textTile.id, before: "重复段。", after: "修改其中一段。" }],
      dry_run: true,
    });
    assert.equal(dupEdit.ok, false);
    assert.match(dupEdit.error.message, /2、3/);

    // 3. define_metric rejects typo metric_id and mutually exclusive metric_id + id_hint.
    const typo = await defineTool.execute(admin, {
      metric_id: "misspelled_metric",
      aggregate: staffAggregate,
    });
    assert.equal(typo.ok, false);
    assert.equal(typo.error.diagnostics?.[0]?.code, "REFERENCE_UNKNOWN");
    assert.match(typo.error.diagnostics?.[0]?.suggestion ?? "", /id_hint/);

    const bothIds = await defineTool.execute(admin, {
      metric_id: "a",
      id_hint: "b",
      aggregate: staffAggregate,
    });
    assert.equal(bothIds.ok, false);
    assert.match(bothIds.error.message, /id_hint/);

    // 4. Diagnostic comparison reports persists_on_save=false, requires explicit drop_comparison: true to save.
    const rA = await query.execute(admin, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-10",
    });
    const rB = await query.execute(admin, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-11",
    });
    assert.ok(rA.ok && rB.ok);
    const diag = await query.execute(admin, {
      from: rB.structured.run_id as string,
      compare_to: rA.structured.run_id as string,
    });
    assert.ok(diag.ok, JSON.stringify(diag));
    const diagCmp = diag.structured.comparison as {
      replays_on_edit: boolean;
      persists_on_save: boolean;
    };
    assert.equal(diagCmp.replays_on_edit, false);
    assert.equal(diagCmp.persists_on_save, false);

    const silentDrop = await saveTool.execute(admin, { run_id: diag.structured.run_id as string });
    assert.equal(silentDrop.ok, false);
    assert.equal(silentDrop.error.disposition, "ask_user");
    assert.match(silentDrop.error.diagnostics?.[0]?.suggestion ?? "", /drop_comparison: true/);

    const confirmedDrop = await saveTool.execute(admin, {
      run_id: diag.structured.run_id as string,
      drop_comparison: true,
      dry_run: true,
    });
    assert.ok(confirmedDrop.ok, JSON.stringify(confirmedDrop));
    assert.equal(
      (confirmedDrop.structured.change as { comparison_dropped?: true }).comparison_dropped,
      true,
    );

    // Passing drop_comparison on a non-diagnostic card is rejected.
    const badDrop = await saveTool.execute(admin, {
      run_id: rB.structured.run_id as string,
      drop_comparison: true,
    });
    assert.equal(badDrop.ok, false);
    assert.equal(badDrop.error.code, "VALIDATION_ERROR");

    // Console saveArtifact and boards.pinRun enforce the exact same drop_comparison gate.
    const diagRunId = diag.structured.run_id as string;
    await assert.rejects(
      service.views.saveArtifact(admin, { run_id: diagRunId, title: "直接存" }),
      /一次性诊断对比/,
    );
    await assert.rejects(
      boards.pinRun(admin, {
        artifact: { run_id: diagRunId, title: "直接上板" },
        size: { w: 6, h: 8 },
        board: {
          kind: "new",
          title: "测试看板",
          layout_mode: "grid",
          preset: "dashboard",
          visibility: "private",
        },
      }),
      /一次性诊断对比/,
    );
    const pinnedWithConsent = await boards.pinRun(admin, {
      artifact: { run_id: diagRunId, title: "确认后上板", drop_comparison: true },
      size: { w: 6, h: 8 },
      board: {
        kind: "new",
        title: "测试看板",
        layout_mode: "grid",
        preset: "dashboard",
        visibility: "private",
      },
    });
    assert.equal(pinnedWithConsent.tiles.length, 1);

    // 5. intent: "custom" with clock_mode: "relative" infers trailing window from multi-month card instead of collapsing to latest.
    const trend = await query.execute(admin, {
      metrics: [HEADCOUNT_UNIT.id],
      clock: "2026-10..2026-11",
    });
    assert.ok(trend.ok, JSON.stringify(trend));
    const customRel = await saveTool.execute(admin, {
      run_id: trend.structured.run_id as string,
      intent: "custom",
      advanced_pins: { logic_mode: "pinned", vintage_mode: "latest", clock_mode: "relative" },
    });
    assert.ok(customRel.ok, JSON.stringify(customRel));
    const savedTrend = customRel.structured.view as {
      clock_pin: { mode: string; relative?: unknown };
    };
    assert.equal(savedTrend.clock_pin.mode, "relative");
    assert.deepEqual(savedTrend.clock_pin.relative, { kind: "trailing", count: 2, unit: "month" });
  }));

test("org grant expansion preserves card population on open/explain/lookup and flags drift on both main and independent reference sides", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const tools = surface.modelToolsFor(analystA);
    const query = toolOf(tools, "query");
    const explain = toolOf(tools, "explain");
    const lookup = toolOf(tools, "lookup");

    const narrowed: Principal = {
      ...analystA,
      orgScope: { kind: "scoped", organizations: ["Org A"] },
    };
    const broadened: Principal = {
      ...analystA,
      orgScope: { kind: "all" },
    };

    const initial = await query.execute(narrowed, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-10",
    });
    assert.ok(initial.ok, JSON.stringify(initial));
    const baseRunId = initial.structured.run_id as string;

    // Opening the prior card directly keeps recorded population and tells the model how to recompute.
    const reopened = await query.execute(broadened, { from: baseRunId });
    assert.ok(reopened.ok, JSON.stringify(reopened));
    assert.equal(reopened.structured.scope_changed, true);
    assert.match(String(reopened.structured.scope_changed_note ?? ""), /org_scope: null/);

    // lookup.from and listCardDimensionValues stay bound to the card's recorded population (Org A only).
    const looked = await lookup.execute(broadened, {
      dimensions: [{ from: baseRunId, column: "org_name" }],
    });
    assert.ok(looked.ok, JSON.stringify(looked));
    const dim = (looked.structured.dimensions as { values: string[] }[])[0]!;
    assert.deepEqual(dim.values, ["Org A"]);
    const cardDim = await service.queries.listCardDimensionValues(broadened, {
      run_id: baseRunId,
      column: "org_name",
    });
    assert.deepEqual(cardDim.values, ["Org A"]);

    // Attribution under broadened grant preserves original scope and points to org_scope: null for recompute.
    const explained = await explain.execute(broadened, {
      run_id: baseRunId,
      dimensions: ["job_level"],
    });
    assert.ok(explained.ok, JSON.stringify(explained));
    assert.equal(explained.structured.scope_changed, true);
    assert.match(String(explained.structured.scope_changed_note ?? ""), /组织权限已变化/);
    assert.match(String(explained.structured.next_action ?? ""), /org_scope: null/);

    // Continuing with query({ from: baseRunId }) under broadened grant explicitly warns of scope shift.
    const followup = await query.execute(broadened, {
      from: baseRunId,
      filters: [{ column: "job_level", value: "P5" }],
    });
    assert.ok(followup.ok, JSON.stringify(followup));
    assert.equal(followup.structured.scope_changed, true);
    assert.match(String(followup.structured.scope_changed_note ?? ""), /覆盖人群与原卡片不同/);

    // Explicit org_scope edit on a non-comparison card does not spuriously emit scope_changed.
    const explicitScope = await query.execute(broadened, {
      from: baseRunId,
      org_scope: null,
      filters: [{ column: "job_level", value: "P5" }],
    });
    assert.ok(explicitScope.ok, JSON.stringify(explicitScope));
    assert.equal(explicitScope.structured.scope_changed, undefined);

    // Independent reference slice (compare_to: { org_scope: null }) still detects drift even when main org_scope is passed explicitly.
    const peerCard = await query.execute(narrowed, {
      metrics: [{ aggregate: staffAggregate }],
      clock: "2026-10",
      org_scope: { organizations: ["Org A"] },
      compare_to: { org_scope: null },
    });
    assert.ok(peerCard.ok, JSON.stringify(peerCard));
    const peerFollowup = await query.execute(broadened, {
      from: peerCard.structured.run_id as string,
      org_scope: { organizations: ["Org A"] },
      filters: [{ column: "job_level", value: "P5" }],
    });
    assert.ok(peerFollowup.ok, JSON.stringify(peerFollowup));
    assert.equal(peerFollowup.structured.scope_changed, true);

    // Presentation failure on a drifted follow-up still preserves the scope-change warning.
    const driftedBadPres = await query.execute(broadened, {
      from: baseRunId,
      filters: [{ column: "job_level", value: "P5" }],
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount", value: "delta" },
      },
    });
    assert.equal(driftedBadPres.ok, false);
    assert.match(driftedBadPres.error.next_action, /组织权限已相对原卡片变化/);
  }));

test("schema validation unwraps nested union errors, rejects empty org_scope, and solves per-column filter constraints cleanly", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const tools = surface.modelToolsFor(admin);
    const query = toolOf(tools, "query");
    const certify = toolOf(tools, "certify_metric");

    // 1. Empty org_scope clauses are refused rather than silently matching zero rows.
    for (const badScope of [
      {},
      { organizations: [] },
      { department_ids: [] },
      [{ kind: "scoped" }],
    ]) {
      const res = await query.execute(admin, {
        metrics: [HEADCOUNT_UNIT.id],
        clock: "2026-10",
        org_scope: badScope,
      });
      assert.equal(res.ok, false, JSON.stringify(badScope));
      assert.equal(res.error.code, "VALIDATION_ERROR");
      assert.match(res.error.message, /org_scope/);
    }

    // 2. Union error unwrapping reports exact nested fields for metric items and compare_to.shift.
    const badMeasureMode = await query.execute(admin, {
      metrics: [{ unit_id: HEADCOUNT_UNIT.id, measures: "foo" }],
      clock: "2026-10",
    });
    assert.equal(badMeasureMode.ok, false);
    assert.match(badMeasureMode.error.message, /metrics\.0\.measures/);

    const badInlineAndMeasures = await query.execute(admin, {
      metrics: [{ inline: { title: "x", steps: 123 }, measures: "foo" }],
      clock: "2026-10",
    });
    assert.equal(badInlineAndMeasures.ok, false);
    assert.match(badInlineAndMeasures.error.message, /metrics\.0\.inline\.steps/);
    assert.match(badInlineAndMeasures.error.message, /metrics\.0\.measures/);
    assert.match(badInlineAndMeasures.error.next_action, /include_guide: true/);

    const badShift = await query.execute(admin, {
      metrics: [HEADCOUNT_UNIT.id],
      clock: "2026-10",
      compare_to: { shift: { years: "-2" } },
    });
    assert.equal(badShift.ok, false);
    assert.match(badShift.error.message, /compare_to\.shift\.years/);
    assert.doesNotMatch(badShift.error.message, /Unrecognized key/i);

    // 3. certify_metric row_where.output error does NOT falsely suggest formula guide.
    const badCheck = await certify.execute(admin, {
      metric_id: "m1",
      id: "m1_official",
      version: "1",
      checks: [
        {
          clock: "2026-10",
          column: "headcount",
          expect: 1,
          decimals: 0,
          row_where: { output: { invalid: true } },
        },
      ],
    });
    assert.equal(badCheck.ok, false);
    assert.doesNotMatch(badCheck.error.next_action, /include_guide/);

    // 4. Filter solver: canonical set equality, missing remove detection, multi-way & numeric contradictions, timestamp tolerance.
    assert.equal(
      sameViewFilter(
        { column: "job_level", op: "in", values: ["P5", "P6"] },
        { column: "job_level", op: "in", values: ["P6", "P5", "P5"] },
      ),
      true,
    );
    const missingRemove = applyViewFilterPatch([{ column: "job_level", op: "eq", value: "P5" }], {
      remove: ["job_lvl"],
    });
    assert.equal(missingRemove.ok, false);
    assert.equal(missingRemove.kind, "missing_remove");
    assert.deepEqual(missingRemove.existing_columns, ["job_level"]);

    for (const [base, add] of [
      [[{ column: "n", op: "in", values: [1] }], [{ column: "n", op: "not_in", values: [1] }]],
      [[{ column: "n", op: "eq", value: 1 }], [{ column: "n", op: "lt", value: 1 }]],
      [[{ column: "n", op: "gt", value: 30 }], [{ column: "n", op: "lt", value: 20 }]],
      [
        [
          { column: "c", op: "in", values: ["A", "B"] },
          { column: "c", op: "in", values: ["B", "C"] },
        ],
        [{ column: "c", op: "in", values: ["A", "C"] }],
      ],
      [
        [
          { column: "n", op: "gte", value: 10 },
          { column: "n", op: "lte", value: 10 },
        ],
        [{ column: "n", op: "neq", value: 10 }],
      ],
    ] as const) {
      const patched = applyViewFilterPatch(base as never, { add: add as never });
      assert.equal(patched.ok, false, JSON.stringify({ base, add }));
      assert.equal(patched.kind, "conflict");
    }

    // Equivalent timestamp strings with `T` vs space must not be falsely flagged as conflicting.
    const tsOk = applyViewFilterPatch([{ column: "ts", op: "eq", value: "2026-10-15T00:00:00" }], {
      add: [{ column: "ts", op: "eq", value: "2026-10-15 00:00:00" }],
    });
    assert.equal(tsOk.ok, true);

    // 5. agentHandoffPrompt surfaces fixed_group_by and required_group_by.
    const fixedPrompt = agentHandoffPrompt({
      run_id: "r1",
      title: "固定分组卡",
      trust_badge: "certified",
      group_by: ["org_name"],
      fixed_group_by: true,
      clock: { kind: "latest" },
      metrics: [{ measure: "hc", title: "人数", unit_id: "hc", version: "1", params: {} }],
    });
    assert.match(fixedPrompt, /fixed_group_by/);
    const reqPrompt = agentHandoffPrompt({
      run_id: "r2",
      title: "必要分组卡",
      trust_badge: "certified",
      group_by: ["org_name", "job_level"],
      required_group_by: ["org_name"],
      clock: { kind: "latest" },
      metrics: [{ measure: "hc", title: "人数", unit_id: "hc", version: "1", params: {} }],
    });
    assert.match(reqPrompt, /required_group_by.*\["org_name"\]/);
  }));
