import assert from "node:assert/strict";
import { test } from "bun:test";
import {
  agentHandoff,
  alignComparison,
  quantitiesCompatible,
  CrystalBoxPayloadSchema,
  KernelError,
  type CrystalBoxPayload,
} from "@pa/kernel";
import { z } from "zod";
import { compactComparisonForAgent, formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { manageBoard } from "../src/kernel/board_actions.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import { demoTest } from "./demo_fixture.ts";
import {
  HEADCOUNT_UNIT,
  ORG_A_OCTOBER,
  PACK_IDS,
  PRINCIPALS,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const unit_id = HEADCOUNT_UNIT.id;
const draft = { title: "人数", steps: HEADCOUNT_UNIT.steps, primary_measure: "headcount" };
const filtered = {
  ...draft,
  steps: [
    draft.steps[0],
    { id: "keep", op: "filter", from: "base", where: "job_level = 'P5'" },
    { ...draft.steps[1], from: "keep" },
  ],
};
const query = { metrics: [unit_id], clock: "2026-10" };
const unknown = (e: unknown) =>
  e instanceof KernelError && e.diagnostics[0]?.code === "REFERENCE_UNKNOWN";
function success<T extends { ok: boolean }>(value: T): Extract<T, { ok: true }> {
  assert.ok(value.ok, JSON.stringify(value));
  return value as Extract<T, { ok: true }>;
}

test("catalog search expands term references, inspect is selective and lookup respects live scope and suppression", () =>
  withKernel(async ({ service }) => {
    const terms = {
      listActive: () => [
        {
          id: "t",
          revision: 1,
          name: "规模",
          aliases: ["规模口径", "人员统计"],
          definition: "正式员工数",
          members: [unit_id, "staff"],
          member_status: {},
          context: "月末统计，不含实习生",
          archived_at: null,
          updated_at: "",
        },
        {
          id: "bare",
          revision: 1,
          name: "编制",
          aliases: [],
          definition: "计划人数",
          members: [],
          member_status: {},
          context: null,
          archived_at: null,
          updated_at: "",
        },
      ],
    };
    const catalog = createKernelToolSurface({ kernel: service, terms })
      .modelToolsFor(analystA)
      .find((t) => t.name === "catalog")!;
    const inspect = { metrics: [unit_id] };
    for (const input of [
      { inspect: {} },
      { inspect: { unfold: true } },
      { inspect, search: "人数" },
      { inspect, domain: "规模" },
    ])
      assert.equal((await catalog.execute(analystA, input)).ok, false);
    for (const input of [{ search: "规模" }, { domain: "规模" }]) {
      const result = success(await catalog.execute(analystA, { ...input, include_guide: true }));
      assert.ok("guide" in result.structured && "metrics" in result.structured);
    }
    assert.deepEqual(
      Object.keys(success(await catalog.execute(analystA, { include_guide: true })).structured),
      ["guide"],
    );
    const map = await service.catalog.browseCatalog(
      analystA,
      { search: "人员统计 正式" },
      { terms },
    );
    assert.deepEqual(
      map.metrics.map((m) => m.id),
      [unit_id],
    );
    assert.deepEqual(
      map.sources.map((s) => s.id),
      ["staff"],
    );
    assert.deepEqual(map.terms, [
      {
        name: "规模",
        aliases: ["规模口径", "人员统计"],
        definition: "正式员工数",
        context: "月末统计，不含实习生",
        members: [unit_id, "staff"],
      },
    ]);
    const byContext = await service.catalog.browseCatalog(
      analystA,
      { search: "实习生" },
      { terms },
    );
    assert.deepEqual(
      byContext.terms?.map((t) => t.name),
      ["规模"],
    );
    const bare = await service.catalog.inspectCatalog(
      analystA,
      { inspect: { terms: "编制" } },
      { terms },
    );
    assert.deepEqual(bare.terms, [
      { name: "编制", aliases: [], definition: "计划人数", members: [] },
    ]);
    const details = await service.catalog.inspectCatalog(
      analystA,
      { inspect: { sources: ["staff"], terms: "规模口径" }, include_guide: true },
      { terms },
    );
    assert.deepEqual(Object.keys(details).sort(), ["guide", "sources", "terms"]);
    assert.match(String(details.guide), /define_metric/);
    assert.match(JSON.stringify(details.sources), /employee_type.*regular/);
    const [source] = details.sources as {
      columns: { name: string }[];
    }[];
    assert.ok(!source?.columns.some((c) => c.name === "perf_rating"));
    assert.ok(!source?.columns.some((c) => c.name === "employee_name"));
    assert.equal("withheld_columns" in (source ?? {}), false);
    assert.equal(
      (await service.catalog.browseCatalog(admin)).sources.find((s) => s.id === "staff")
        ?.description,
      undefined,
    );
    for (const inspect of [
      { metrics: ["missing"] },
      { sources: ["staff", "missing"] },
      { views: ["missing"] },
    ])
      await assert.rejects(service.catalog.inspectCatalog(analystA, { inspect }), unknown);
    const { found: lookup } = await service.catalog.lookupEntities(analystA, {
      orgs: { search: "org a" },
      dimensions: [
        { column: "job_level", search: "p", limit: 1 },
        { column: "org_name", sources: ["staff"] },
        { column: "employee_name" },
        { column: "perf_rating" },
        { column: "dept_path", sources: ["pulse"] },
      ],
    });
    assert.deepEqual(lookup.orgs?.organizations, ["Org A"]);
    const values = lookup.dimensions!;
    assert.equal(values[0]?.values.length, 1);
    assert.deepEqual(values[1]?.values, ["Org A"]);
    assert.match(values[2]?.note ?? "", /catalog/);
    assert.ok(values.slice(2).every((d) => !d.values.length));
    await assert.rejects(
      service.catalog.lookupEntities(analystA, {
        dimensions: [
          {
            column: "department_id",
            sources: ["staff"],
            org_scope: [{ kind: "scoped", organizations: ["Org B"] }],
          },
        ],
      }),
      /未知组织「Org B」/,
    );
    const { found: d } = await service.catalog.lookupEntities(admin, {
      dimensions: [{ column: "department_id", sources: ["staff"] }],
    });
    assert.ok(!d.dimensions![0]!.values.includes("D21"));
    const { found: survival } = await service.catalog.lookupEntities(admin, {
      dimensions: [{ column: "is_active" }, { column: "is_active", sources: ["survival"] }],
    });
    for (const result of survival.dimensions!) {
      assert.deepEqual(result.values, []);
      assert.match(result.note!, /attach_survival.*不支持直接枚举/);
    }
  }));

test("personal metrics are static, immutable and owner-scoped, revisions drift from pinned views", () =>
  withKernel(async ({ service, db }) => {
    const count = () => db.prepare("SELECT count(*) AS n FROM kernel_run").get();
    const before = count();
    const same = await service.metrics.defineMetric(admin, {
      title: draft.title,
      steps: draft.steps,
      based_on: { unit_id },
    });
    assert.ok(!same.ok && same.diagnostics[0]?.code === "LIFECYCLE_INVALID");
    const invalid = await service.metrics.defineMetric(admin, {
      title: "明细",
      steps: [draft.steps[0]],
    });
    assert.ok(!invalid.ok);
    assert.equal((await service.catalog.browseCatalog(admin)).personal_metrics, undefined);
    const first = success(
      await service.metrics.defineMetric(admin, {
        ...draft,
        id_hint: "trial",
        params: "[]",
        steps: JSON.stringify(draft.steps),
      }),
    );
    assert.match(first.metric_id, /^trial_[0-9a-f]{6}$/);
    assert.equal(first.version, "1");
    assert.equal(first.status, "draft");
    const typoRevise = await service.metrics.defineMetric(admin, {
      ...draft,
      metric_id: "nonexistent_metric",
    });
    assert.ok(!typoRevise.ok && typoRevise.diagnostics[0]?.code === "REFERENCE_UNKNOWN");
    const other = success(
      await service.metrics.defineMetric(analystA, { ...draft, id_hint: first.metric_id }),
    );
    assert.match(other.metric_id, new RegExp(`^${first.metric_id}_[0-9a-f]{6}$`));
    assert.equal(other.version, "1");
    await assert.rejects(
      service.catalog.inspectCatalog(analystA, { inspect: { metrics: [first.metric_id] } }),
      unknown,
    );
    const derived = success(
      await service.metrics.defineMetric(admin, { ...filtered, based_on: { unit_id } }),
    );
    assert.match(derived.metric_id, /^m_[0-9a-f]{8}$/);
    assert.equal(derived.diff?.equivalence, "calculation");
    assert.equal(derived.status, "derived");
    assert.deepEqual(count(), before);
    const mixed = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        metrics: [
          { unit_id, as: "official" },
          { unit_id: derived.metric_id, as: "derived" },
          { unit_id: first.metric_id, as: "draft" },
        ],
        compare_to: "baseline",
      }),
    );
    assert.equal(mixed.payload.trust_badge, "draft");
    assert.deepEqual(
      mixed.payload.diffs?.map(({ unit_id: head, diff }) => [head, diff.base.id]),
      [[derived.metric_id, unit_id]],
    );
    assert.deepEqual(
      formatQueryForAgent(mixed.payload).rows.find((r) => r.org_name === "Org A"),
      {
        org_name: "Org A",
        official: 6,
        derived: 4,
        draft: 6,
        official__reference: 6,
        official__delta: 0,
        official__pct_change: 0,
        derived__reference: 6,
        derived__delta: -2,
        derived__pct_change: -0.333333333333,
        draft__reference: 6,
        draft__delta: 0,
        draft__pct_change: 0,
      },
    );
    assert.equal(
      mixed.comparison?.deltas.find(
        (d) => d.measure_key === "derived" && d.key_values.org_name === "Org A",
      )?.diff,
      -2,
    );
    assert.deepEqual(mixed.comparison?.diffs, mixed.payload.diffs);
    const inspected = await service.catalog.inspectCatalog(admin, {
      inspect: { run_id: mixed.payload.run_id },
    });
    const run = inspected.run as Record<string, unknown>;
    const compact = formatQueryForAgent(mixed.payload);
    assert.deepEqual(run.diffs, compact.diffs);
    assert.deepEqual(run.comparison, compact.comparison);
    // The model reads what changed and the steps it was written in, as the card tells them.
    const { unchanged_steps: _, ...told } = mixed.payload.diffs![0]!.diff;
    assert.deepEqual(compact.diffs?.[0]?.diff, told);
    const original = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, metrics: [first.metric_id] }),
    ).payload;
    const saved = await service.views.saveViewByIntent(admin, {
      run_id: original.run_id,
      intent: "snapshot",
    });
    const revision = success(
      await service.metrics.defineMetric(admin, { ...filtered, metric_id: first.metric_id }),
    );
    assert.equal(revision.metric_id, first.metric_id);
    assert.equal(revision.version, "2");
    const recipes = await service.catalog.inspectCatalog(admin, {
      inspect: { metrics: [`${first.metric_id}@1`, first.metric_id] },
    });
    const [historical, current] = recipes.metrics as { version: string; steps: unknown }[];
    assert.equal(historical?.version, "1");
    assert.equal(current?.version, "2");
    assert.notDeepEqual(historical?.steps, current?.steps);
    for (const suffix of ["@99", "@", "@@1", "@1@2", "@?", "@-1"])
      await assert.rejects(
        service.catalog.inspectCatalog(admin, { inspect: { metrics: [first.metric_id + suffix] } }),
      );
    const versionOf = ({ view_spec }: CrystalBoxPayload) => view_spec.metrics[0]?.version;
    assert.equal(versionOf(await service.cards.getCrystalPayload(admin, original.run_id)), "1");
    const latest = success(
      await service.queries.runAlgebraicQuery(admin, {
        from: saved.id,
        compare_to: "latest",
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      }),
    );
    assert.equal(versionOf(latest.payload), "2");
    assert.equal(latest.payload.rows.length, 1);
    assert.equal(latest.comparison?.diffs?.[0]?.diff.equivalence, "calculation");
    assert.equal(latest.comparison?.deltas[0]?.diff, -2);
    assert.equal(latest.comparison?.deltas[0]?.pct_change, -2 / 6);
    assert.equal(
      versionOf(
        success(await service.queries.runAlgebraicQuery(admin, { from: saved.id })).payload,
      ),
      "1",
    );
    assert.equal(
      versionOf(
        success(
          await service.queries.runAlgebraicQuery(admin, { from: saved.id, pin_mode: "latest" }),
        ).payload,
      ),
      "2",
    );
    await assert.rejects(
      service.metrics.certifyMetric(analystA, {}),
      (e) => e instanceof KernelRequestError && e.status === 403,
    );
    assert.ok(
      service.audit.getAuditOverview(admin).by_action.some((a) => a.action === "define_metric"),
    );
  }));

test("query revalidates run references, inherits narrowing, removes reference limits and never exposes suppressed deltas", () =>
  withKernel(async ({ service, db }) => {
    const top = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        limit: 1,
        sort: "-headcount",
        compare_to: "mom",
      }),
    );
    assert.equal(top.payload.rows.length, 1);
    assert.equal(top.comparison?.reference_row_count, 2);
    const uncapped = success(
      await service.queries.runAlgebraicQuery(admin, { from: top.payload.run_id, limit: null }),
    );
    assert.equal(uncapped.payload.rows.length, 2);
    assert.equal(uncapped.payload.view_spec?.limit, undefined);
    assert.equal(
      success(
        await service.queries.runAlgebraicQuery(admin, {
          from: top.payload.run_id,
          clock: "2026-11",
        }),
      ).payload.rows.length,
      1,
    );
    assert.equal(top.payload.overall_row, undefined);
    assert.equal(top.comparison?.deltas[0]?.diff, -1);
    assert.equal(
      (await service.cards.getCrystalPayload(admin, top.comparison!.reference_run_id!)).rows.length,
      2,
    );
    const before = db.prepare("SELECT count(*) AS n FROM kernel_run").get();
    assert.equal(
      success(await service.queries.runAlgebraicQuery(admin, { from: top.payload.run_id })).payload
        .run_id,
      top.payload.run_id,
    );
    assert.deepEqual(db.prepare("SELECT count(*) AS n FROM kernel_run").get(), before);
    const scoped = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      }),
    );
    const narrowed = success(
      await service.queries.runAlgebraicQuery(admin, {
        from: scoped.payload.run_id,
        clock: "2026-11",
        compare_to: top.payload.run_id,
      }),
    );
    assert.equal(narrowed.payload.rows.length, 1);
    const reference = await service.cards.getCrystalPayload(
      admin,
      narrowed.comparison!.reference_run_id!,
    );
    assert.equal(reference.comparison, undefined);
    assert.deepEqual(reference.rows, top.payload.rows);
    await assert.rejects(
      service.queries.runAlgebraicQuery(viewerB, { ...query, compare_to: top.payload.run_id }),
      KernelRequestError,
    );
    const empty = success(
      await service.queries.runAlgebraicQuery(analystA, {
        ...query,
        filters: [{ column: "org_name", value: "Org B" }],
      }),
    );
    assert.match(formatQueryForAgent(empty.payload).empty_result_note!, /lookup/);
    const suppressed = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        filters: [{ column: "department_id", op: "in", values: ["D11", "D21"] }],
        compare_to: { filters: [] },
      }),
    );
    assert.equal(suppressed.comparison?.suppressed_delta_count, 1);
    assert.equal(suppressed.comparison?.deltas.length, 1);
    assert.equal(
      formatQueryForAgent(suppressed.payload).rows.find((r) => r.org_name === "Org B")?.headcount,
      "<suppressed>",
    );
    const peer = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        compare_to: { metrics: [{ unit_id, as: "peer_count" }] },
      }),
    );
    assert.equal(peer.comparison?.measure_pairs[0]?.reference.key, "peer_count");
    assert.equal(peer.comparison?.deltas[0]?.diff, 0);
    const compact = formatQueryForAgent(peer.payload);
    assert.equal("deltas" in compact.comparison!, false);
    assert.equal(compact.rows[0]!.headcount__reference, 6);
    assert.equal(compact.rows[0]!.headcount__delta, 0);
    const details = await service.catalog.inspectCatalog(admin, {
      inspect: { run_id: peer.payload.run_id },
    });
    assert.deepEqual(Object.keys(details), ["run"]);
    // A run says what its columns mean; the recipe behind one is asked for by its name.
    const { reading, run_facts, view_spec } = peer.payload;
    const basis = { ...(details.run as object), reading, run_facts, metrics: view_spec.metrics };
    assert.deepEqual(details.run, basis);
    assert.equal("recipe" in basis, false);
    const column = { run_id: peer.payload.run_id, measure: reading.measures[0]!.key };
    assert.deepEqual((await service.catalog.inspectCatalog(admin, { inspect: column })).run, {
      ...basis,
      recipe: (await service.queries.metricRecipe(admin, column)).recipe,
    });
    for (const req of [
      {},
      { ...query, compare_to: "baseline" },
      { ...query, compare_to: "latest" },
    ]) {
      const bad = await service.queries.runAlgebraicQuery(admin, req);
      assert.ok(!bad.ok && bad.diagnostics[0]?.code === "PARAM_INVALID");
    }
  }));

test("a query shows its result as asked, and one built on a view keeps that view's way unless told", () =>
  withKernel(async ({ service }) => {
    const ask = async (input: object) =>
      success(await service.queries.runAlgebraicQuery(admin, input)).payload;
    const presentation = {
      default_view: "chart" as const,
      plot: { kind: "rank" as const, measure: "headcount" },
    };
    assert.equal((await ask(query)).view_spec.presentation, undefined);
    const drawn = await ask({ ...query, presentation });
    assert.deepEqual(drawn.view_spec.presentation, presentation);

    const saved = await service.views.saveViewByIntent(admin, { run_id: drawn.run_id });
    assert.deepEqual(saved.view_spec.presentation, presentation);
    for (const from of [drawn.run_id, saved.id])
      assert.deepEqual((await ask({ from })).view_spec.presentation, presentation);
    const table = { default_view: "table" };
    const other = await ask({ from: saved.id, presentation: table });
    assert.deepEqual(other.view_spec.presentation, table);
    assert.deepEqual(
      (await service.views.getArtifact(admin, saved.id)).view_spec.presentation,
      presentation,
    );

    for (const [measure, code] of [
      ["gone", "MEASURE_UNKNOWN"],
      ["org_name", "MEASURE_NOT_NUMERIC"],
    ] as const) {
      await assert.rejects(
        service.queries.runAlgebraicQuery(admin, {
          ...query,
          presentation: { plot: { kind: "rank", measure } },
        }),
        (err: unknown) => {
          assert.ok(err instanceof KernelRequestError);
          assert.equal(err.code, code);
          assert.ok(err.runId);
          assert.ok(err.plottableMeasures?.some((m) => m.key === "headcount"));
          assert.match(err.diagnostics?.[0]?.suggestion ?? "", /headcount/);
          return true;
        },
      );
    }
  }));

test("comparison keeps every aligned delta and computes zero and negative reference changes without suppressed values", () =>
  withKernel(async ({ service }) => {
    const payload = success(await service.queries.runAlgebraicQuery(admin, query)).payload;
    const make = (value: number): CrystalBoxPayload => ({
      ...payload,
      rows: Array.from({ length: 289 }, (_, i) => ({
        org_name: { value: String(i) },
        headcount: { value: i === 0 ? 0 : value, ...(i === 288 && { suppressed: true as const }) },
      })),
    });
    const result = alignComparison(make(1), make(-2), {
      kind: "peer",
      current_label: "a",
      reference_label: "b",
    });
    assert.equal(result.deltas.length, 288);
    // A model reads each beside its row, as many as it reads rows.
    const read = formatQueryForAgent({ ...make(1), comparison: result });
    assert.deepEqual([read.returned_rows, read.total_rows, read.truncated], [30, 289, true]);
    assert.ok(read.rows.slice(1).every((row) => row.headcount__delta === 3));
    assert.equal(result.deltas[0]?.pct_change, null);
    assert.equal(result.deltas[1]?.pct_change, 1.5);
    assert.equal(result.suppressed_delta_count, 1);
  }));

test("board tiles follow visibility, wrap at twelve columns and freeze by copy on write", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const run_id = success(await service.queries.runAlgebraicQuery(admin, query)).payload.run_id;
    const live = await service.views.saveViewByIntent(admin, {
      run_id,
      trailing_window: "last_6_months",
    });
    assert.equal(live.logic_pin.mode, "follow");
    assert.equal(live.vintage_pin.mode, "latest");
    assert.deepEqual(live.clock_pin.relative, { kind: "trailing", count: 6, unit: "month" });
    await assert.rejects(
      service.views.saveViewByIntent(admin, {
        run_id,
        intent: "snapshot",
        trailing_window: "latest",
      }),
      /trailing_window/,
    );
    for (const extra of [
      { run_id },
      { intent: "live" },
      { trailing_window: "last_6_months" },
      { advanced_pins: { logic_mode: "pinned", vintage_mode: "pinned", clock_mode: "fixed" } },
      { title: "不能改名" },
      { visibility: "shared" },
    ])
      await assert.rejects(
        service.views.saveViewByIntent(admin, { action: "archive", view_id: live.id, ...extra }),
        /归档.*不能/,
      );
    for (const badSave of [
      { run_id, view_id: live.id },
      {
        run_id,
        intent: "snapshot",
        advanced_pins: { logic_mode: "pinned", vintage_mode: "latest", clock_mode: "fixed" },
      },
      {
        run_id,
        intent: "live",
        advanced_pins: { logic_mode: "pinned", vintage_mode: "latest", clock_mode: "relative" },
      },
      { run_id, intent: "custom" },
    ])
      await assert.rejects(service.views.saveViewByIntent(admin, badSave));
    assert.equal((await service.views.getArtifact(admin, live.id)).archived, false);
    const hybrid = await service.views.saveViewByIntent(admin, {
      run_id,
      intent: "custom",
      advanced_pins: { logic_mode: "pinned", vintage_mode: "latest", clock_mode: "relative" },
    });
    assert.equal(hybrid.vintage_pin.mode, "latest");
    const before = (await service.catalog.browseCatalog(admin)).saved_views.length;
    for (const extra of [
      { tiles: [{ run_id }, { run_id: "missing" }] },
      { tiles: [{ run_id }, { view_id: "missing" }] },
      { visibility: "shared", tiles: [{ run_id }, { view_id: live.id }] },
      { preset: "report", tiles: [{ run_id }, { view_id: live.id }] },
      { tile: { run_id } },
    ]) {
      await assert.rejects(
        manageBoard(service, admin, boards, {
          action: "create",
          title: "无效看板",
          ...extra,
        }),
      );
      assert.equal((await service.catalog.browseCatalog(admin)).saved_views.length, before);
    }
    const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;
    const createShared = {
      action: "create",
      title: "经营",
      visibility: "shared",
      tiles: [{ run_id, width: "2/3" }, { run_id, width: "1/3" }, { markdown: "说明" }],
    };
    const needsConfirm = await boardTool.execute(admin, createShared);
    assert.equal(needsConfirm.ok, false);
    assert.equal(needsConfirm.error.code, "CONFIRMATION_REQUIRED");
    const result = success(
      await boardTool.execute(admin, {
        ...createShared,
        expect_digest: needsConfirm.error.change!.digest,
      }),
    );
    const board_id = result.structured.board_id as string;
    await assert.rejects(
      manageBoard(service, admin, boards, { action: "add_tile", board_id, tiles: [] }),
    );
    const board = await boards.get(admin, board_id);
    assert.deepEqual(
      board.tiles.map(({ layout: { x, y, w, h } }) => [x, y, w, h]),
      [
        [0, 0, 8, 8],
        [8, 0, 4, 8],
        [0, 8, 12, 4],
      ],
    );
    const first = board.tiles[0];
    assert.ok(first?.kind === "artifact" && first.available);
    assert.equal(first.artifact.visibility, "shared");
    assert.equal(first.artifact.logic_pin.mode, "follow");
    const frozen = await manageBoard(service, admin, boards, {
      action: "freeze_report",
      board_id,
    });
    assert.equal(frozen.preset, "report");
    assert.equal(frozen.layout_mode, "grid");
    assert.deepEqual(
      frozen.tiles.map((t) => t.layout),
      board.tiles.map((t) => t.layout),
    );
    const trend = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, clock: "last_6_months" }),
    ).payload.run_id;
    const document = await manageBoard(service, admin, boards, {
      action: "create",
      title: "趋势",
      layout_mode: "document",
      tiles: [{ run_id: trend }],
    });
    assert.equal(document.layout_mode, "document");
    assert.equal(document.preset, "dashboard");
    const [moving] = document.tiles;
    assert.equal(moving?.layout.w, 12);
    assert.ok(moving?.kind === "artifact" && moving.available);
    assert.deepEqual(moving.artifact.clock_pin.relative, {
      kind: "trailing",
      count: 6,
      unit: "month",
    });
    const updated = await manageBoard(service, admin, boards, {
      action: "add_tile",
      board_id,
      tiles: [{ run_id }],
    });
    for (const t of updated.tiles)
      if (t.kind === "artifact") {
        assert.ok(t.available);
        assert.deepEqual(
          [t.artifact.logic_pin.mode, t.artifact.vintage_pin.mode, t.artifact.clock_pin.mode],
          ["pinned", "pinned", "fixed"],
        );
      }
    assert.equal(updated.tiles.at(-1)?.layout.w, 6);
    assert.equal(
      (await service.catalog.browseCatalog(admin, {}, { boards })).boards?.[0]?.tile_count,
      4,
    );
    assert.ok(
      (await manageBoard(service, admin, boards, { action: "archive", board_id })).archived,
    );
    assert.ok(
      (await service.views.saveViewByIntent(admin, { action: "archive", view_id: live.id }))
        .archived,
    );
  }));

test("a run neither reopens nor replays once its personal metric is gone", () =>
  withKernel(async ({ service, db }) => {
    const metric = success(await service.metrics.defineMetric(admin, draft));
    const original = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, metrics: [metric.metric_id] }),
    ).payload;
    const recorded = await service.cards.getCrystalPayload(admin, original.run_id);
    assert.deepEqual(recorded.view_spec.metrics, [
      { unit_id: metric.metric_id, version: metric.version, measures: "all" },
    ]);
    assert.deepEqual(recorded.rows, original.rows);
    const replay = { from: original.run_id, clock: "2026-11", limit: 1, sort: "-headcount" };
    const rerun = success(await service.queries.runAlgebraicQuery(admin, replay));
    assert.equal(rerun.payload.rows.length, 1);
    await service.cards.getCrystalPayload(admin, rerun.payload.run_id);

    db.prepare("DELETE FROM kernel_unit WHERE id=?").run(metric.metric_id);
    // The run holds a reference to its metric, not a copy: without the metric nothing vouches for it.
    for (const orphaned of [
      service.cards.getCrystalPayload(admin, original.run_id),
      service.queries.runAlgebraicQuery(admin, { from: original.run_id }),
    ])
      await assert.rejects(
        orphaned,
        (e) => e instanceof KernelRequestError && e.code === "FORBIDDEN",
      );
    for (const edited of [
      await service.queries.runAlgebraicQuery(admin, replay),
      await service.queries.rerunCard(admin, { run_id: original.run_id, clock: "2026-11" }),
    ])
      assert.deepEqual(!edited.ok && edited.diagnostics.map((d) => d.code), ["REFERENCE_UNKNOWN"]);
    const named = await service.queries.runAlgebraicQuery(admin, {
      ...query,
      metrics: [metric.metric_id],
    });
    assert.deepEqual(!named.ok && named.diagnostics.map((d) => d.code), ["REFERENCE_UNKNOWN"]);
    assert.equal((await service.catalog.browseCatalog(admin)).personal_metrics, undefined);
  }));

test("Studio 参数与卡片切维共用 F2，切换分组清理失效排序", () =>
  withKernel(async ({ service }) => {
    const metric = success(
      await service.metrics.defineMetric(admin, {
        title: "人数",
        params: [],
        steps: [draft.steps[0], { ...draft.steps[1], by: ["group_by"] }],
      }),
    );
    const metrics = [metric.metric_id];
    const studio = success(
      await service.queries.runAlgebraicQuery(
        admin,
        { ...query, metrics, group_by: [] },
        { title: "全体人数" },
      ),
    ).payload;
    assert.equal(studio.title, "全体人数");
    assert.deepEqual(studio.view_spec?.group_by, []);
    assert.equal(studio.rows[0]?.headcount?.value, 10);
    assert.equal(
      (
        await service.queries.runAlgebraicQuery(
          admin,
          { ...query, metrics },
          { certifiedOnly: true },
        )
      ).ok,
      false,
    );
    {
      const group_by = ["org_name"];
      const grouped = success(
        await service.queries.runAlgebraicQuery(admin, {
          ...query,
          metrics,
          group_by,
          sort: "+org_name",
        }),
      ).payload;
      assert.equal(grouped.view_spec?.sort?.[0]?.column, "org_name");
      {
        const result = success(
          await service.queries.rerunCard(admin, { run_id: grouped.run_id, group_by: [] }),
        ).payload;
        assert.equal(result.view_spec?.sort, undefined);
        assert.deepEqual(result.view_spec?.group_by, []);
        assert.deepEqual(result.rows, studio.rows);
      }
    }
  }));

test("definition pins calls, certification rejects incorrect checks, and baseline card actions retain slices", () =>
  withKernel(async ({ service }) => {
    const wrapper = success(
      await service.metrics.defineMetric(admin, {
        title: "调用人数",
        steps: [{ id: "ref", op: "call", unit_id }],
      }),
    );
    const result = success(
      await service.queries.runAlgebraicQuery(admin, { metrics: [wrapper.metric_id] }),
    );
    const wrapped = result.payload;
    const [ref] = (
      await service.queries.metricRecipe(admin, {
        run_id: wrapped.run_id,
        measure: wrapped.reading.measures[0]!.key,
      })
    ).recipe.steps;
    assert.ok(ref?.op === "call" && ref.version === "1");
    const failed = await service.metrics.certifyMetric(admin, {
      metric_id: wrapper.metric_id,
      id: "published",
      title: "人数",
      version: "1",
      checks: [{ ...ORG_A_OCTOBER, expect: 9999 }],
    });
    assert.ok(!failed.ok && failed.diagnostics[0]?.node_id === "checks.0");
    assert.match(failed.diagnostics[0].message, /期望 9999，实际为 6/);
    assert.equal(
      (await service.metrics.listCertifiedUnits(admin)).some((m) => m.id === "published"),
      false,
    );
    const derived = success(
      await service.metrics.defineMetric(admin, { ...filtered, based_on: { unit_id } }),
    );
    const sliced = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        metrics: [{ unit_id: derived.metric_id, as: "count_level" }],
        filters: [{ column: "org_name", value: "Org A" }],
        limit: 1,
      }),
    );
    const comparison = await service.queries.compareBaseline(admin, {
      run_id: sliced.payload.run_id,
    });
    assert.equal(comparison.parent.id, unit_id);
    assert.equal(comparison.baseline.rows.length, 1);
    assert.equal(comparison.comparison.deltas[0]?.diff, -2);
  }));

test("catalog lists published content before the caller's own and shortens long descriptions", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ kernel: service, db });
    const terms = {
      listActive: () => [
        {
          id: "t",
          revision: 1,
          name: "规模",
          aliases: [],
          definition: "正式员工数",
          members: [],
          member_status: {},
          context: null,
          archived_at: null,
          updated_at: "",
        },
      ],
    };
    const long = "按月末快照统计。".repeat(30);
    const described = (title: string, description: string) =>
      service.metrics.defineMetric(admin, { ...draft, title, description });
    const { metric_id } = success(await described("长说明", long));
    success(await described("刚好", "数".repeat(160)));
    const map = await service.catalog.browseCatalog(
      admin,
      { include_guide: true },
      { boards, terms },
    );
    assert.deepEqual(Object.keys(map), [
      "guide",
      "publication_version",
      "published_at",
      "watermarks",
      "official_views",
      "metrics",
      "sources",
      "terms",
      "viewer",
      "personal_metrics",
      "saved_views",
      "boards",
    ]);
    assert.equal(map.metrics[0]?.description, HEADCOUNT_UNIT.description);
    assert.deepEqual(
      map.personal_metrics?.map((m) => m.description),
      [`${long.slice(0, 160)}…`, "数".repeat(160)],
    );
    const inspected = await service.catalog.inspectCatalog(admin, {
      inspect: { metrics: [metric_id] },
    });
    assert.equal((inspected.metrics as { description: string }[])[0]?.description, long);
  }));

test("query distinguishes requests for individual output from restricted population filters", () =>
  withKernel(async ({ service }) => {
    const tool = createKernelToolSurface({ kernel: service })
      .modelToolsFor(admin)
      .find((t) => t.name === "query")!;
    const scan = HEADCOUNT_UNIT.steps[0]!;
    const inline = (...steps: object[]) => ({ metrics: [{ inline: { title: "名单", steps } }] });
    const aggregate = {
      title: "人数",
      source: "staff",
      time: "at(clock)",
      measures: { people: { op: "count_distinct", column: "employee_id" } },
    };
    const count = { metrics: [{ aggregate }] };
    const diagnose = async (input: object, user = admin) => {
      const result = await tool.execute(user, { clock: "2026-10", ...input }, { channel: "agent" });
      assert.ok(!result.ok, JSON.stringify(input));
      return result.error;
    };
    for (const input of [
      inline(scan, { id: "out", op: "select", from: "base", cols: ["employee_name", "org_name"] }),
      inline(scan),
      { ...count, group_by: ["employee_name"] },
      { ...count, group_by: ["employee_id"] },
    ]) {
      const error = await diagnose(input);
      assert.equal(error.disposition, "retry_with_fix", JSON.stringify(error));
      assert.ok(
        error.diagnostics?.some((d) =>
          /保留人群条件.*查询人数.*present: \{records:true\}/.test(d.suggestion),
        ),
        JSON.stringify(error),
      );
    }
    for (const input of [
      { ...count, filters: [{ column: "employee_name", op: "eq", value: "Name" }] },
      { ...count, filters: [{ column: "employee_id", op: "eq", value: "E04" }] },
      { metrics: [{ aggregate: { ...aggregate, where: "employee_name = 'Name'" } }] },
      inline({ ...scan, source: "pulse" }),
    ]) {
      const error = await diagnose(input);
      assert.equal(error.disposition, "stop_and_explain", JSON.stringify(error));
      assert.doesNotMatch(JSON.stringify(error), /present: \{records:true\}/);
    }
    const blocked = await diagnose({ ...count, group_by: ["perf_rating"] }, analystA);
    assert.equal(blocked.disposition, "stop_and_explain", JSON.stringify(blocked));
    const fixed = success(
      await tool.execute(admin, { ...count, clock: "2026-10", present: { records: true } }),
    );
    assert.deepEqual(fixed.structured.record_actions, [{ measure: "people", kind: "people" }]);
  }));

test("query schema stays compact, disjoint-dimension comparisons fail safe, labels disambiguate and empty lookup rejects", () =>
  withKernel(async ({ service }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;
    for (const extra of [{ title: "标题" }, { params: {} }, { certifiedOnly: true }])
      assert.equal(queryTool.inputSchema.safeParse({ ...query, ...extra }).success, false);
    const querySchema = z.toJSONSchema(queryTool.inputSchema, {
      io: "input",
      target: "draft-2020-12",
      unrepresentable: "any",
    }) as {
      $defs?: {
        MetricItem?: {
          anyOf?: { type?: string; required?: string[]; additionalProperties?: boolean }[];
        };
      };
    };
    const schemaLen = JSON.stringify(querySchema).length;
    const metricItemDef = querySchema.$defs?.MetricItem;
    assert.ok(metricItemDef, "query schema shares $defs.MetricItem across metrics and compare_to");
    assert.equal(metricItemDef.anyOf?.length, 4);
    assert.deepEqual(
      metricItemDef.anyOf?.slice(1).map((branch) => ({
        required: branch.required,
        additionalProperties: branch.additionalProperties,
      })),
      [
        { required: ["unit_id"], additionalProperties: false },
        { required: ["inline"], additionalProperties: false },
        { required: ["aggregate"], additionalProperties: false },
      ],
    );
    const certify = surface.modelToolsFor(admin).find((t) => t.name === "certify_metric")!;
    const length = JSON.stringify(
      z.toJSONSchema(certify.inputSchema, {
        io: "input",
        target: "draft-2020-12",
        unrepresentable: "any",
      }),
    ).length;
    assert.ok(length < 2200, `certify_metric schema size ${length}`);
    const explain = surface.modelToolsFor(admin).find((t) => t.name === "explain")!;
    assert.deepEqual(Object.keys(explain.inputSchema.shape), [
      "run_id",
      "measure",
      "dimensions",
      "top_n",
      "present",
    ]);
    const explainLen = JSON.stringify(z.toJSONSchema(explain.inputSchema, { io: "input" })).length;
    assert.ok(explainLen < 700, `explain schema size ${explainLen}`);
    // Shared $defs/MetricItem keeps strict 3-branch query schema compact (< 10500 chars).
    assert.ok(schemaLen < 10500, `expected compact query schema < 10500 chars, got ${schemaLen}`);

    await assert.rejects(
      service.catalog.lookupEntities(admin, {}),
      (e: unknown) => e instanceof KernelError && e.diagnostics[0]?.code === "PARAM_INVALID",
    );

    const byLevelMetric = success(
      await service.metrics.defineMetric(admin, {
        title: "按职级人数",
        primary_measure: "headcount",
        steps: [draft.steps[0], { ...draft.steps[1], by: ["job_level"] }],
      }),
    );
    const byOrg = success(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [unit_id],
        clock: "2026-10",
      }),
    );
    const byLevel = success(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [byLevelMetric.metric_id],
        clock: "2026-10",
      }),
    );
    const mismatched = alignComparison(byOrg.payload, byLevel.payload, {
      kind: "run",
      current_label: "按组织",
      reference_label: "按职级",
    });
    assert.equal(mismatched.comparable, false);
    assert.deepEqual(mismatched.deltas, []);

    const mom = success(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [unit_id],
        clock: "2026-11",
        compare_to: "mom",
      }),
    );
    assert.equal(mom.comparison?.comparable, true);
    assert.equal(mom.comparison?.current_label, "2026-11");
    assert.equal(mom.comparison?.reference_label, "2026-10");
    assert.ok(mom.comparison?.deltas.length);
    const pair = mom.comparison!.measure_pairs[0]!;
    assert.deepEqual(pair.reference, pair.current);
  }));

test("static metric previews, inherited parameters, certification and wrapped provenance agree", () =>
  withKernel(async ({ service }) => {
    const params = [{ name: "year", type: "year", title: "年份", default: 2025 }];
    const count = { op: "count_distinct", column: "employee_id" };
    const aggregate = {
      ...draft.steps[1],
      by: ["group_by"],
      measures: { headcount: count },
    };
    const definition = {
      title: "按组人数",
      domain: "规模",
      steps: [draft.steps[0], aggregate],
      params,
    };
    // A measure without a title goes by its metric's; an official metric has to name each.
    const untitled = success(await service.metrics.defineMetric(admin, definition));
    assert.equal(untitled.primary_measure, "headcount");
    assert.equal(untitled.columns.at(-1)?.title, definition.title);
    assert.equal(untitled.reading.measures[0]?.title, definition.title);
    const refused = await service.metrics.certifyMetric(admin, {
      metric_id: untitled.metric_id,
      id: "certified_people",
      version: "1",
    });
    assert.ok(!refused.ok && refused.diagnostics[0]?.code === "LIFECYCLE_INVALID");
    assert.match(refused.diagnostics[0].message, /没有名称/);
    const original = success(
      await service.metrics.defineMetric(admin, {
        ...definition,
        steps: [
          draft.steps[0],
          { ...aggregate, measures: { headcount: { ...count, title: "在职人数" } } },
        ],
      }),
    );
    // A parameter with no default is held to its type, and nobody has to make a value up for it.
    const sample = {
      ...definition,
      params: [{ name: "year", type: "year", title: "年份" }],
    };
    await assert.rejects(
      service.metrics.defineMetric(admin, { ...sample, sample_params: { year: 2025 } }),
    );
    const required = success(await service.metrics.defineMetric(admin, sample));
    const inspect = async (id: string, unfold = false) => {
      const details = await service.catalog.inspectCatalog(admin, {
        inspect: { metrics: [id], unfold },
      });
      return (details.metrics as Record<string, unknown>[])[0]!;
    };
    const info = await inspect(original.metric_id);
    assert.deepEqual(info.reading, original.reading);
    assert.ok("reading" in (await inspect(required.metric_id)));
    const expanded = await inspect(original.metric_id, true);
    for (const { steps, output } of [info, expanded] as { steps: unknown; output: unknown }[])
      assert.ok(Array.isArray(steps) && output === "by_org");
    const certification = {
      title: "人数基线",
      id: "certified_people",
      version: "1",
      domain: "规模",
      checks: [{ ...ORG_A_OCTOBER, group_by: ["org_name"] }],
    };
    const bad = await service.metrics.certifyMetric(admin, {
      ...certification,
      metric_id: original.metric_id,
      checks: [{ ...ORG_A_OCTOBER, clock: "last_1_years" }],
    });
    assert.ok(!bad.ok && bad.diagnostics[0]?.code === "CLOCK_INVALID");
    success(
      await service.metrics.certifyMetric(admin, {
        ...certification,
        description: "官方全员人数说明",
        metric_id: original.metric_id,
      }),
    );
    const based_on = { unit_id: certification.id };
    const derived = success(
      await service.metrics.defineMetric(admin, {
        title: "五级人数",
        based_on,
        steps: [
          draft.steps[0],
          filtered.steps[1],
          { ...aggregate, from: "keep", measures: { headcount: count, extra: count } },
        ],
      }),
    );
    assert.equal(derived.domain, "规模");
    assert.equal(derived.primary_measure, "headcount");
    assert.deepEqual(derived.params, params);
    assert.equal(derived.diff?.equivalence, "calculation");
    const derivedInfo = await inspect(derived.metric_id);
    assert.equal(derivedInfo.description, undefined);
    assert.deepEqual(derivedInfo.lineage, { parent_id: certification.id, parent_version: "1" });
    const overridden = success(
      await service.metrics.defineMetric(admin, {
        ...filtered,
        based_on,
        domain: "其他",
        params: [],
      }),
    );
    assert.deepEqual(overridden.params, []);
    assert.equal(overridden.domain, "其他");
    const revision = {
      metric_id: overridden.metric_id,
      title: "人数修订",
      steps: [
        draft.steps[0],
        filtered.steps[1],
        { ...aggregate, from: "keep", measures: { headcount: count, extra: count } },
      ],
    };
    const customParams = [
      ...params,
      { type: "year", title: "入职年份", name: "hire_year", default: 2025 },
    ];
    success(
      await service.metrics.defineMetric(admin, {
        ...revision,
        description: "自定义说明",
        params: customParams,
        primary_measure: "extra",
      }),
    );
    const next = success(await service.metrics.defineMetric(admin, revision));
    assert.equal(next.status, "derived");
    assert.equal(next.domain, "其他");
    assert.deepEqual(next.params, customParams);
    assert.equal(next.primary_measure, "extra");
    const multiMeasure = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, metrics: [next.metric_id] }),
    ).payload;
    assert.equal(multiMeasure.primary_measure, "extra");
    assert.equal(
      success(await service.queries.rerunCard(admin, { run_id: multiMeasure.run_id })).payload
        .primary_measure,
      "extra",
    );
    assert.equal(next.columns.find((c) => c.key === "extra")?.title, revision.title);
    assert.ok(next.reading.measures.some((m) => m.title === revision.title));
    const nextInfo = await inspect(next.metric_id);
    assert.equal(nextInfo.description, "自定义说明");
    assert.equal((nextInfo.lineage as { parent_id: string }).parent_id, certification.id);
    const item = (await service.catalog.browseCatalog(admin)).personal_metrics?.find(
      (m) => m.id === next.metric_id,
    );
    assert.equal(item?.supports_group_by, true);
    assert.deepEqual(item?.params, ["year", "hire_year"]);
    const fallback = success(
      await service.metrics.defineMetric(admin, {
        ...revision,
        steps: [
          draft.steps[0],
          filtered.steps[1],
          { ...aggregate, from: "keep", measures: { headcount: count, other: count } },
        ],
      }),
    );
    assert.equal(fallback.primary_measure, "headcount");
    const detached = success(
      await service.metrics.defineMetric(admin, { ...revision, based_on: null }),
    );
    assert.equal(detached.status, "draft");
    assert.ok(!("lineage" in (await inspect(detached.metric_id))));
    assert.equal(detached.diff, undefined);
    assert.equal(success(await service.metrics.defineMetric(admin, revision)).status, "draft");
    for (const metric of [derived, original]) {
      const { payload } = success(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: [metric.metric_id],
          clock: "2026-10",
          limit: 1,
        }),
      );
      const [called] = agentHandoff(payload).metrics;
      assert.deepEqual([called?.unit_id, called?.version], [metric.metric_id, metric.version]);
      const live = await service.views.saveViewByIntent(admin, {
        run_id: payload.run_id,
        intent: "live",
      });
      assert.equal(live.logic_pin.mode, "pinned");
      assert.equal(
        (await service.catalog.browseCatalog(admin)).saved_views.find((v) => v.id === live.id)
          ?.intent,
        "live",
      );
      if (metric === original)
        success(
          await service.metrics.certifyMetric(admin, {
            ...certification,
            id: "studio_people",
            metric_id: original.metric_id,
          }),
        );
    }
    const result = success(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [derived.metric_id],
        clock: "2026-10",
        filters: [{ column: "org_name", value: "Org A" }],
        limit: 1,
        compare_to: "baseline",
      }),
    );
    assert.equal(result.payload.diffs?.[0]?.diff.base.id, certification.id);
    assert.match(result.comparison!.reference_label, /人数基线/);
    const rerun = success(
      await service.queries.rerunCard(admin, { run_id: result.payload.run_id, clock: "2026-11" }),
    );
    assert.deepEqual(rerun.payload.diffs, result.payload.diffs);
  }));

test("fixed grouping, self-healing from and peer labels describe the actual comparison", () =>
  withKernel(async ({ service }) => {
    const correct = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, group_by: ["org_name"] }),
    );
    assert.equal(correct.payload.view_spec.metrics[0]?.unit_id, unit_id);
    for (const input of [
      { ...query, group_by: [] },
      { ...query, group_by: ["job_level"] },
      { from: unit_id },
    ]) {
      const bad = await service.queries.runAlgebraicQuery(admin, input);
      assert.ok(!bad.ok && bad.diagnostics[0]?.code === "PARAM_INVALID");
      assert.match(
        bad.diagnostics[0].message,
        "from" in input ? /metrics: .*headcount_by_org/ : /org_name/,
      );
    }
    const personal = success(await service.metrics.defineMetric(admin, draft));
    await assert.rejects(
      service.queries.runAlgebraicQuery(analystA, { from: personal.metric_id }),
      (e) =>
        e instanceof KernelRequestError && e.code === "NOT_FOUND" && e.message.includes("catalog"),
    );
    const org = (name: string) => [{ kind: "scoped", organizations: [name] }];
    const disjoint = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        org_scope: org("Org A"),
        compare_to: { org_scope: org("Org B") },
      }),
    ).comparison!;
    assert.match(disjoint.current_label, /Org A/);
    assert.match(disjoint.reference_label, /Org B/);
    assert.equal(disjoint.comparable, false);
    assert.match(disjoint.note!, /不分组/);
    assert.equal(disjoint.reference_row_count, 1);
    const empty = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        compare_to: { clock: "2026-11", filters: [{ column: "job_level", value: "invalid" }] },
      }),
    ).comparison!;
    assert.equal(empty.reference_row_count, 0);
    assert.equal(empty.comparable, false);
    assert.match(empty.reference_label, /职级：invalid.*2026-11/);
    assert.match(empty.note!, /对照侧结果为空/);
    assert.doesNotMatch(empty.note!, /lookup|group_by/);
    assert.match(compactComparisonForAgent(empty, []).empty_reference_note!, /lookup.*禁止报为 0/);
    const time = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        clock: ["2026-10", "2026-11"],
        compare_to: "mom",
      }),
    ).comparison!;
    assert.deepEqual(
      new Set(time.deltas.map((d) => [d.clock_label, d.reference_clock_label].join("/"))),
      new Set(["2026-10/2026-09", "2026-11/2026-10"]),
    );
    const yoy = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, compare_to: "yoy" }),
    );
    assert.equal(yoy.payload.comparison?.kind, "yoy");
    const noMeasures = alignComparison(
      correct.payload,
      { ...correct.payload, columns: correct.payload.columns.filter((c) => c.role !== "measure") },
      { kind: "peer", current_label: "本期", reference_label: "对照" },
    );
    assert.equal(noMeasures.comparable, false);
    assert.match(noMeasures.note!, /数值指标列/);
  }));

test("对照选区替换主选区，查看者和看板的约束同时作用于两侧", () =>
  withKernel(async ({ service }) => {
    const scope = (name: string) => [{ kind: "scoped" as const, organizations: [name] }];
    const org_scope = scope("Org A");
    for (const peer of [scope("Org B"), null]) {
      const current = success(
        await service.queries.runAlgebraicQuery(admin, {
          ...query,
          org_scope,
          compare_to: { org_scope: peer },
        }),
      ).payload;
      assert.equal(current.comparison!.reference_row_count, peer ? 1 : 2);
      const artifact = await service.views.saveViewByIntent(admin, {
        run_id: current.run_id,
        title: "选区对照",
        intent: "snapshot",
      });
      const narrowed = success(
        await service.queries.runArtifactCard(admin, { artifact_id: artifact.id }, { org_scope }),
      ).payload;
      assert.deepEqual(narrowed.view_spec.org_scope, org_scope);
      assert.deepEqual(narrowed.view_spec.compare_to, {
        org_scope: [...(peer ?? []), ...org_scope],
      });
      assert.equal(narrowed.comparison!.reference_row_count, peer ? 0 : 1);
      const limited = success(
        await service.queries.runArtifactCard(
          { ...admin, orgScope: org_scope[0]! },
          { artifact_id: artifact.id },
        ),
      ).payload;
      assert.equal(limited.comparison!.reference_row_count, peer ? 0 : 1);
    }
    const temporary = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        org_scope,
        compare_to: { metrics: query.metrics, org_scope: scope("Org B") },
      }),
    ).payload;
    assert.equal(temporary.comparison!.reference_row_count, 1);
  }));

test("stored comparisons revalidate both live grants and leave their runs immutable", () =>
  withKernel(async ({ service, db }) => {
    const scope = { kind: "scoped" as const, organizations: ["Org A"] };
    const restricted = { ...admin, orgScope: scope };
    const allowed = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, org_scope: [scope] }),
    ).payload;
    await service.cards.getCrystalPayload(restricted, allowed.run_id);
    const { payload } = success(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        org_scope: [scope],
        compare_to: { org_scope: null },
      }),
    );
    const stored = CrystalBoxPayloadSchema.parse(
      await service.cards.getCrystalPayload(admin, payload.run_id),
    );
    assert.equal(stored.comparison?.reference_row_count, 2);
    assert.equal(stored.comparison?.reference_run_id, payload.comparison?.reference_run_id);
    await assert.rejects(
      service.cards.getCrystalPayload(restricted, payload.run_id),
      (e) => e instanceof KernelRequestError && e.code === "FORBIDDEN",
    );
    await assert.rejects(
      service.queries.runAlgebraicQuery(restricted, { from: payload.run_id }),
      KernelRequestError,
    );
    const record = db
      .prepare("SELECT base_run_id, reference_run_id FROM kernel_run_comparison WHERE id = ?")
      .get(payload.run_id) as { base_run_id: string; reference_run_id: string };
    assert.equal(record.reference_run_id, stored.comparison?.reference_run_id);
    assert.equal(record.base_run_id, allowed.run_id);
    assert.equal(
      (await service.cards.getCrystalPayload(admin, allowed.run_id)).comparison,
      undefined,
    );
    assert.deepEqual(
      db
        .prepare(
          "SELECT id FROM kernel_run WHERE json_type(values_json, '$.comparison') IS NOT NULL",
        )
        .all(),
      [],
    );
  }));

test("comparisons require compatible quantities and nonempty results on both sides", () =>
  withKernel(async ({ service }) => {
    const payload = success(await service.queries.runAlgebraicQuery(admin, query)).payload;
    const options = { kind: "peer", current_label: "本期", reference_label: "参考" } as const;
    const make = (quantity?: "rate" | "stock" | "flow", key = "headcount"): CrystalBoxPayload => ({
      ...payload,
      columns: [
        { key, title: key, role: "measure", scalar: "number", quantity, suppressible: false },
      ],
      rows: [{ [key]: { value: 5 } }],
      overall_row: { [key]: { value: 8 } },
    });
    const stock = make("stock");
    for (const other of [make("rate"), make("flow"), make("rate", "other")]) {
      const result = alignComparison(stock, other, options);
      assert.equal(result.comparable, false);
      assert.match(result.note!, /量纲不同（存量 vs (流量|比率)）|没有可配对/);
      assert.deepEqual(result.deltas, []);
      assert.equal(result.overall_delta, undefined);
      assert.equal(
        alignComparison(stock, other, { ...options, kind: "baseline" }).comparable,
        false,
      );
    }
    for (const q of ["ordinal", "duration", "rate"] as const) {
      assert.equal(quantitiesCompatible(q, q), true);
      assert.equal(quantitiesCompatible(undefined, q), false);
      assert.equal(quantitiesCompatible(q, undefined), false);
    }
    assert.equal(alignComparison(stock, make(undefined, "other"), options).deltas.length, 0);
    const empty = { ...stock, rows: [], overall_row: undefined };
    for (const [a, b, side] of [
      [empty, stock, "当前侧"],
      [stock, empty, "对照侧"],
      [empty, empty, "两侧"],
    ] as const) {
      const result = alignComparison(a, b, options);
      assert.equal(result.comparable, false);
      assert.ok(result.note?.startsWith(side));
      assert.match(result.note!, /结果为空（0 行）/);
      assert.doesNotMatch(result.note!, /lookup|不分组/);
      assert.equal(result.overall_delta, undefined);
    }
    const duplicate = { ...stock, rows: [...stock.rows, ...stock.rows] };
    assert.doesNotMatch(alignComparison(duplicate, stock, options).note!, /不分组/);
    const missingValue = {
      ...payload,
      rows: payload.rows.map((r) => ({ ...r, headcount: { value: null } })),
    };
    const unvalued = alignComparison(payload, missingValue, options);
    assert.equal(unvalued.comparable, false);
    assert.match(unvalued.note!, /至少有一侧为空/);
  }));

test("the agent hears which groups a comparison leaves out and when a source ends before the clock", () =>
  withKernel(async ({ service }) => {
    const run = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, compare_to: "mom" }),
    );
    const { comparison, columns } = run.payload;
    const whole = compactComparisonForAgent(comparison!, columns);
    assert.equal("coverage_note" in whole, false);
    assert.equal("unmatched_current_count" in whole, false);
    const partial = compactComparisonForAgent(
      { ...comparison!, unmatched_current_count: 2, ambiguous_key_count: 1 },
      columns,
    );
    assert.equal(partial.unmatched_current_count, 2);
    assert.equal(partial.ambiguous_key_count, 1);
    assert.match(partial.coverage_note!, /不等于整体变化/);

    const empty = { ...run.payload, rows: [] };
    const note = (effective_watermarks: Record<string, string>) =>
      formatQueryForAgent({ ...empty, effective_watermarks }).empty_result_note!;
    const [clock] = empty.meta.clock_points;
    assert.doesNotMatch(note({ staff: clock! }), /仅截至/);
    assert.match(note({ staff: "2020-01", leavers: clock! }), /staff 仅截至 2020-01，早于观察时点/);
  }));

test("clock structure and period alignment apply to peer, stored run and drift comparisons", () =>
  withKernel(async ({ service }) => {
    const current = success(
      await service.queries.runAlgebraicQuery(admin, { ...query, clock: ["2026-10", "2026-11"] }),
    ).payload;
    const series = (points: string[]): CrystalBoxPayload => ({
      ...current,
      meta: { ...current.meta, clock_points: points },
      rows: points
        .flatMap((label, index) =>
          current.rows
            .filter((r) => r.__clock_label?.value === current.meta.clock_points[index])
            .map((r) => ({ ...r, __clock_label: { value: label } })),
        )
        .reverse(),
    });
    const single = success(await service.queries.runAlgebraicQuery(admin, query)).payload;
    const reference = series(["2026-08", "2026-09"]);
    for (const kind of ["peer", "run"] as const) {
      const options = { kind, current_label: "当前", reference_label: "对照" };
      const result = alignComparison(current, reference, {
        ...options,
        point_pairs: [
          { current_label: "2026-10", reference_label: "2026-08" },
          { current_label: "2026-11", reference_label: "2026-09" },
        ],
      });
      assert.equal(result.comparable, true);
      assert.deepEqual(
        new Set(result.deltas.map((d) => [d.clock_label, d.reference_clock_label].join("/"))),
        new Set(["2026-10/2026-08", "2026-11/2026-09"]),
      );
      assert.ok(result.deltas.every((d) => d.diff === 0));
      const overlap = alignComparison(current, series(["2026-09", "2026-10"]), {
        ...options,
        point_pairs: [
          { current_label: "2026-10", reference_label: "2026-09" },
          { current_label: "2026-11", reference_label: "2026-10" },
        ],
      });
      assert.deepEqual(
        new Set(overlap.deltas.map((d) => d.reference_clock_label)),
        new Set(["2026-09", "2026-10"]),
      );
      for (const [a, b, reason] of [
        [single, current, /单期 vs 多期/],
        [current, single, /单期 vs 多期/],
        [current, series(["2026-08"]), /2 期 vs 1 期/],
      ] as const) {
        const invalid = alignComparison(a, b, options);
        assert.equal(invalid.comparable, false);
        assert.match(invalid.note!, reason);
        assert.deepEqual(invalid.deltas, []);
      }
    }
    const drift = alignComparison(current, reference, {
      kind: "latest",
      current_label: "最新",
      reference_label: "锁定",
    });
    assert.equal(drift.comparable, false);
  }));

test("律 8 · 组织收窄与撤销数据权限包只缩小可见集，任一侧失权均拒绝对比重放", () =>
  withKernel(async ({ service }) => {
    const wide = {
      ...analystA,
      orgScope: { kind: "all" as const },
      packIds: [...analystA.packIds, PACK_IDS.perf],
    };
    const scoped = { ...wide, orgScope: analystA.orgScope };
    const revoked = { ...wide, packIds: analystA.packIds };
    const perf = success(
      await service.metrics.defineMetric(wide, {
        ...draft,
        title: "绩效分组人数",
        steps: [draft.steps[0], { ...draft.steps[1], by: ["perf_rating"] }],
      }),
    );
    const sensitive = { ...query, metrics: [perf.metric_id] };
    async function visible(p: typeof analystA) {
      const map = await service.catalog.browseCatalog(p, {});
      const { found: lookup } = await service.catalog.lookupEntities(p, {
        dimensions: ["org_name", "perf_rating"].map((column) => ({ column, sources: ["staff"] })),
      });
      const result = success(
        await service.queries.runAlgebraicQuery(p, { ...query, compare_to: "mom" }),
      );
      return {
        ids: [...map.sources, ...map.metrics, ...(map.personal_metrics ?? [])].map((m) => m.id),
        orgs: lookup.dimensions![0]!.values,
        perf: lookup.dimensions![1]!.values,
        rows: result.payload.rows.map((r) => r.org_name!.value),
        deltas: result.comparison!.deltas.map((d) => d.key_values.org_name),
      };
    }
    const all = await visible(wide);
    assert.ok(all.ids.includes(perf.metric_id) && all.perf.length);
    for (const p of [scoped, revoked, analystA]) {
      const subset = await visible(p);
      for (const key of ["ids", "orgs", "perf", "rows", "deltas"] as const) {
        const available = new Set<unknown>(all[key]);
        assert.ok(subset[key].every((v) => available.has(v)));
      }
      if (p.orgScope.kind === "scoped") {
        assert.deepEqual(subset.orgs, ["Org A"]);
        assert.deepEqual(subset.rows, ["Org A"]);
        assert.deepEqual(subset.deltas, ["Org A"]);
      }
      if (!p.packIds.includes(PACK_IDS.perf)) {
        assert.deepEqual(subset.perf, []);
        assert.ok(!subset.ids.includes(perf.metric_id));
        assert.equal((await service.queries.runAlgebraicQuery(p, sensitive)).ok, false);
        await assert.rejects(
          service.catalog.inspectCatalog(p, { inspect: { metrics: [perf.metric_id] } }),
          unknown,
        );
      }
    }
    const restricted = { ...query, org_scope: [scoped.orgScope] };
    for (const [current, reference, viewer] of [
      [query, sensitive, revoked],
      [sensitive, query, revoked],
      [restricted, query, scoped],
      [query, restricted, scoped],
    ] as const) {
      const ref = success(await service.queries.runAlgebraicQuery(wide, reference)).payload;
      const { payload } = success(
        await service.queries.runAlgebraicQuery(wide, { ...current, compare_to: ref.run_id }),
      );
      assert.equal(payload.comparison?.reference_run_id, ref.run_id);
      await service.cards.getCrystalPayload(wide, payload.run_id);
      await assert.rejects(
        service.cards.getCrystalPayload(viewer, payload.run_id),
        (e) => e instanceof KernelRequestError && e.code === "FORBIDDEN",
      );
    }
  }));

demoTest("Demo 查询换指标与取消分组清理失效排序，官方身份限定于原视图", async ({ service }) => {
  const run = async (input: unknown) =>
    success(await service.queries.runAlgebraicQuery(admin, input)).payload;
  const metrics = ["active_headcount"];
  const sorted = await run({
    metrics: ["active_fte"],
    group_by: ["organization_name"],
    sort: "-active_fte",
    compare_to: { metrics },
  });
  assert.equal(sorted.comparison?.comparable, false);
  const swapped = await run({ from: sorted.run_id, metrics });
  assert.equal(swapped.view_spec?.sort, undefined);
  assert.ok(swapped.rows.length && swapped.rows[0]?.active_headcount);
  {
    const group_by = ["organization_name"];
    const grouped = await run({ metrics, group_by, sort: "+organization_name" });
    const overall = await run({ from: grouped.run_id, group_by: [] });
    assert.equal(overall.view_spec?.sort, undefined);
    assert.equal(overall.rows.length, 1);
    const rerun = success(
      await service.queries.rerunCard(admin, { run_id: grouped.run_id, group_by: [] }),
    ).payload;
    assert.equal(rerun.view_spec?.sort, undefined);
    assert.deepEqual(rerun.view_spec?.group_by, []);
    assert.deepEqual(rerun.rows, overall.rows);
  }
  const from = "workforce_structure_by_level";
  const official = (await run({ from })).view_spec!;
  assert.equal(official.space, "official");
  assert.ok(official.domain && official.description);
  assert.deepEqual((await run({ from, filters: [] })).view_spec, official);
  const unrankedLimit = await service.queries.runAlgebraicQuery(admin, { from, limit: 1 });
  assert.equal(unrankedLimit.ok, false);
  if (!unrankedLimit.ok) assert.equal(unrankedLimit.diagnostics[0]?.disposition, "ask_user");
  for (const patch of [
    { group_by: ["organization_name"] },
    { clock: "2026-10" },
    { sort: "-active_headcount" },
    { sort: "-active_headcount", limit: 1 },
    { org_scope: [{ kind: "scoped", organizations: ["产品与技术事业部"] }] },
  ]) {
    const modified = (await run({ from, ...patch })).view_spec!;
    assert.equal(modified.space, "personal");
    assert.notEqual(modified.id, official.id);
    assert.notEqual(modified.title, official.title);
    assert.equal(modified.domain, undefined);
    assert.equal(modified.description, undefined);
  }
  const fresh = (await run({ from, metrics })).view_spec!;
  assert.match(fresh.id, /^view_[a-f0-9]{8}$/);
  assert.notEqual(fresh.id, official.id);
  assert.equal(fresh.space, "personal");
  assert.equal(fresh.title, "在职人数");
  for (const key of ["domain", "description", "presentation", "assertions", "invariants"])
    assert.ok(!Object.hasOwn(fresh, key));
  const cohort = "hire_cohort_retention";
  const year = (hire_year: number) => ({ unit_id: cohort, params: { hire_year } });
  for (const metric of [cohort, year(2024)]) {
    const { comparison } = await run({
      metrics: [metric],
      compare_to: { metrics: [year(2023)] },
    });
    assert.equal(comparison?.current_label, "入职年份=2024");
    assert.equal(comparison?.reference_label, "入职年份=2023");
  }
});
