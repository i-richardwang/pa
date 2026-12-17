import { join } from "node:path";
import { copyFile, mkdir, symlink, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  assembleSemanticPackage,
  appErrorPayload,
  catalogDto,
  defaultPresentation,
  inspectChartForm,
  validateStaticPresentation,
  deriveChannelPoolFromQuery,
  type Presentation,
  PRESENTATION_LIMITS,
  queryRunResponseDto,
  recordsPage,
  requireReference,
  type SemanticQuery,
} from "@pa/semantic";
import { withSample } from "./engine_fixture.ts";
import { executeQuery } from "../src/engine/query_executor.ts";
import { authorizeCatalog } from "../src/engine/access_control.ts";
import { resultPresentation } from "../src/core/result_presentation.ts";
import { authorizedTimeContext, createDuckDbEngine } from "../src/engine/snapshot_manager.ts";
import { projectRecords } from "../src/engine/record_projection.ts";
import { localAdmin } from "../src/core/auth.ts";
import { createServices } from "../src/core/services.ts";
import { createCapabilities } from "../src/capabilities/registry.ts";
import { inspectInput } from "../src/core/query_service.ts";
import { describeError } from "../src/core/contracts.ts";
import { ValidationError as PlatformValidationError } from "../src/platform/errors.ts";
import {
  ForbiddenError,
  ValidationError,
  LimitExceededError,
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  QueryTimeoutError,
  EngineError,
} from "../src/engine/errors.ts";
import { protocolFixture } from "./protocol_fixture.ts";
import { readConfig } from "../src/config.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite } from "../src/storage/sqlite.ts";
const metric = (id: string) => ({ kind: "metric" as const, metric: id, key: id });
const months = { kind: "range", from: "2025-01", to: "2025-02", grain: "month" } as const;
const query: SemanticQuery = { time: months, columns: [metric("n")] };
test("record inspection takes exactly one source with only the overrides that source accepts", () => {
  const cell = { column: "n", cell_coordinates: {} };
  for (const source of [
    { kind: "run", run_id: "run" },
    { kind: "report", report_id: "report" },
    { kind: "report", report_id: "report", board_id: "board", time_override: null, org_filter: [] },
    { kind: "query", query, time_override: months },
  ])
    assert.ok(inspectInput.safeParse({ ...cell, source }).success, JSON.stringify(source));
  for (const input of [
    { ...cell, run_id: "run" },
    { ...cell, source: { kind: "run", run_id: "run", time_override: months } },
    { ...cell, source: { kind: "run", run_id: "run", report_id: "report" } },
    { ...cell, source: { kind: "query", query, board_id: "board" } },
    { ...cell, source: { kind: "report", board_id: "board" } },
  ])
    assert.equal(inspectInput.safeParse(input).success, false, JSON.stringify(input));
});
test("whole-period KPIs recompute nonadditive counts and signed comparisons from population aggregates", () =>
  withSample(async (engine) => {
    const { totals, columns } = await executeQuery(engine, localAdmin, {
      ...query,
      dimensions: ["unit"],
      columns: [metric("n"), metric("units")],
      sort: { kind: "column", column: "n", limit: { count: 1 }, direction: "desc" },
    });
    assert.equal(totals?.metrics[0].value, 5);
    assert.equal(totals?.metrics[1].value, 4);
    assert.deepEqual(totals?.metrics[0].period, {
      from: "2025-01",
      to: "2025-02",
      label: "2025-01 至 2025-02",
    });
    assert.equal(columns.find((c) => c.key === "n")?.additive, true);
    assert.equal(columns.find((c) => c.key === "units")?.additive, false);
    const result = await executeQuery(engine, localAdmin, {
      time: { kind: "month", month: "2025-02", compare: "previous_period" },
      columns: [
        metric("n"),
        metric("units"),
        {
          kind: "calc",
          key: "r",
          title: "比例",
          format: "percent",
          expr: { op: "/", left: "units", right: "n" },
        },
      ],
    });
    assert.deepEqual(result.totals?.metrics[0].comparisons, [
      { label: "较上期", format: "percent", value: 3, decimals: 1 },
    ]);
    assert.deepEqual(result.totals?.metrics[2].comparisons, [
      { label: "较上期", format: "percentage_point", value: 0, decimals: 1 },
    ]);
    const noBase = await executeQuery(engine, localAdmin, {
      time: { kind: "month", month: "2025-01", compare: "previous_period" },
      columns: [metric("n")],
    });
    assert.equal(noBase.totals?.metrics[0].comparisons[0].value, null);
  }));
test("future counts and calculations stay null and carry publication status", () =>
  withSample(async (e) => {
    await assert.rejects(
      executeQuery(e, localAdmin, { ...query, time: { kind: "month", month: "2025-03" } }),
      /尚未发布/,
    );
    const r = await executeQuery(e, localAdmin, {
      ...query,
      time: { ...months, to: "2025-03" },
      columns: [
        metric("n"),
        { kind: "calc", key: "ratio", title: "比例", expr: { op: "/", left: "n", right: "n" } },
      ],
    });
    assert.deepEqual(
      r.rows.map((v) => v.n),
      [1, 4, null],
    );
    assert.equal(r.rows[2].ratio, null);
    assert.equal(r.metadata.buckets[2].observation?.status, "no_release");
    assert.equal(r.columns[1].periods?.[2].observation?.status, "no_release");
    assert.equal(r.totals?.metrics[0].value, null);
    const grouped = await executeQuery(e, localAdmin, {
      ...query,
      time: { ...months, to: "2025-03" },
      dimensions: ["org"],
    });
    const last = grouped.rows.filter((r) => r.bucket_idx === 2);
    assert.equal(last.length, 2);
    assert.ok(last.every((r) => r.n === null));
  }));
test("filter-only hierarchy references add parents and a locked parent keeps chart channels free", () =>
  withSample(async (e) => {
    const r = await executeQuery(e, localAdmin, {
      ...query,
      filters: [{ dimension: "band", op: "one_of", value: ["z"] }],
    });
    assert.ok(r.columns.some((c) => c.key === "org"));
    const locked = await executeQuery(e, localAdmin, {
      ...query,
      dimensions: ["band"],
      filters: [{ dimension: "org", op: "one_of", value: ["org"] }],
    });
    assert.equal(locked.columns.find((c) => c.key === "org")?.locked_single_value, true);
    assert.equal(locked.columns.find((c) => c.key === "band")?.locked_single_value, false);
    const q: SemanticQuery = {
      ...query,
      dimensions: ["org", "band"],
      columns: [{ kind: "percent_of_total", key: "fraction", metric: "n", over_dimension: "org" }],
    };
    await assert.rejects(
      executeQuery(e, localAdmin, q),
      (error: unknown) =>
        error instanceof ValidationError &&
        error.diagnostics?.[0]?.code === "percent_of_total_hierarchy_conflict",
    );
    const list = await e.listDimensionValues(localAdmin, "band");
    assert.deepEqual(list.values, ["z", "a"]);
    list.values.pop();
    assert.deepEqual((await e.listDimensionValues(localAdmin, "band")).values, ["z", "a"]);
  }));
test("distinct record projection pages entity representatives in a stable order", () =>
  withSample(async (base, dir) => {
    const d = base.catalog.datasets.get("sample")!,
      m = base.catalog.metrics.get("n")!;
    const dataset = {
      ...d,
      dimensions: [
        ...d.dimensions,
        { id: "entity", column: "low", internal: true, type: "number" },
      ],
      record_set: { ...d.record_set!, entity_key: "entity" },
    };
    const c = assembleSemanticPackage({
      manifest: base.catalog.manifest,
      policies: base.catalog.policies,
      datasets: [dataset],
      metrics: [{ ...m, agg: { op: "count_distinct", column: "low" } }],
    });
    const e = await createDuckDbEngine({ catalog: c, dataDir: dir });
    try {
      const q: SemanticQuery = { ...query, time: { ...months, grain: "total" } };
      const r = await executeQuery(e, localAdmin, q);
      const page = recordsPage.parse(
        await projectRecords(e, localAdmin, {
          query: q,
          column: "n",
          cell_coordinates: {},
          expected_as_of: "2025-01",
          limit: 1,
        }),
      );
      assert.equal(page.total_matched, r.rows[0].n);
      assert.equal(page.total_matched, 1);
      assert.equal(page.has_more, false);
      assert.equal(page.rows[0].record_id, 1);
      assert.equal(page.data_changed, true);
      assert.equal(page.expected_as_of, "2025-01");
      const next = await projectRecords(e, localAdmin, {
        query: q,
        column: "n",
        cell_coordinates: {},
        offset: 1,
        expected_as_of: page.data_as_of,
      });
      assert.deepEqual(next.rows, []);
      assert.equal(next.data_changed, false);
    } finally {
      await e.close();
    }
  }));
test("shared DTOs, author visibility, tool projection, usage retention and protocol limits", () =>
  withSample(async (e) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const config = readConfig({ PA_ALLOW_OPEN: "1" }),
        s = createServices(db, e, config.baseUrl),
        caps = createCapabilities(s, config.baseUrl);
      const author = { ...localAdmin, userId: "author", role: "analyst" as const };
      const privateReport = s.reports.create(author, {
        query,
        name: "个人报告",
        presentation: { type: "table", preferences: { table_shading: { palette: "magma" } } },
      });
      const board = s.boards.create(author, { name: "个人看板" });
      for (const read of [
        () => s.reports.get(localAdmin, privateReport.id),
        () => s.boards.get(localAdmin, board.id),
      ])
        assert.throws(read, NotFoundError);
      assert.deepEqual(s.reports.list(localAdmin), []);
      assert.deepEqual(s.boards.list(localAdmin), []);
      const list = await caps.find_reports.invoke(author, {});
      assert.ok(list.ok);
      assert.equal(Object.hasOwn(list.value.reports[0].presentation, "preferences"), false);
      assert.equal(
        (await caps.run_query.invoke(author, { query, presentation: privateReport.presentation }))
          .ok,
        false,
      );
      const lineStack = JSON.parse('{"type":"line","stack":true}');
      for (const attempt of [
        caps.run_query.invoke(author, { query, presentation: lineStack }),
        caps.manage_report.invoke(author, {
          operation: {
            action: "save",
            name: "折线堆叠",
            source: { kind: "query", query },
            presentation: lineStack,
          },
        }),
      ]) {
        const rejected = await attempt;
        assert.equal(!rejected.ok && rejected.error.code, "VALIDATION_ERROR");
      }
      await assert.rejects(s.query.runQuery(author, query, lineStack), z.ZodError);
      const horizontal = await caps.run_query.invoke(author, {
        query,
        presentation: { type: "bar", orientation: "horizontal" },
      });
      assert.ok(horizontal.ok);
      const horizontalView = horizontal.value.presentation;
      assert.equal(horizontalView.type === "bar" && horizontalView.orientation, "horizontal");
      assert.equal(horizontal.value.presentation_fallback, undefined);
      const conflict = await caps.run_query.invoke(author, {
        query: { ...query, columns: [metric("n"), metric("units")] },
        presentation: { type: "bar", y: ["n"], y2: ["units"], orientation: "horizontal" },
      });
      assert.ok(conflict.ok);
      assert.deepEqual(conflict.value.presentation, { type: "table" });
      assert.equal(
        conflict.value.presentation_fallback?.reason,
        "使用双轴或折线系列时仅支持纵向柱状图，当前以表格展示。",
      );
      assert.throws(
        () =>
          s.businessTerms.create(localAdmin, {
            name: "内部",
            definition: "说明",
            members: ["record_id"],
          }),
        PlatformValidationError,
      );
      const term = s.businessTerms.create(localAdmin, {
        name: "计数",
        definition: "说明",
        members: ["n"],
      });
      assert.equal(term.member_status.n, "active");
      assert.throws(
        () => s.businessTerms.update(localAdmin, term.id, { members: ["record_id"] }),
        PlatformValidationError,
      );
      db.prepare("UPDATE business_term SET members_json=? WHERE id=?").run('["removed"]', term.id);
      assert.equal(s.businessTerms.listAdmin(localAdmin)[0].member_status.removed, "offline");
      const catalog = catalogDto.parse(s.catalog.getCatalog(localAdmin));
      assert.ok(catalog.capability_map?.datasets.length);
      const overview = await caps.search_catalog.invoke(localAdmin, {});
      assert.ok(overview.ok);
      assert.equal(overview.value.member_counts.metrics, overview.value.measures.length);
      assert.equal(overview.value.member_counts.dimensions, overview.value.dimensions.length);
      assert.ok(
        overview.value.measures.every(
          (m) =>
            !Object.hasOwn(m, "formula") &&
            !Object.hasOwn(m, "ai_context") &&
            !Object.hasOwn(m, "incompatible_dimensions"),
        ),
      );
      const search = await caps.search_catalog.invoke(localAdmin, { terms: ["Sample"] });
      assert.ok(search.ok);
      assert.ok(
        search.value.measures.every(
          (m) => m.feasibility && "formula" in m && m.formula && m.guards,
        ),
      );
      assert.equal(search.value.measures.length, catalog.measures.length);
      const run = queryRunResponseDto.parse(
        await s.query.runQuery(
          localAdmin,
          { ...query, columns: [metric("units")], dimensions: ["unit"] },
          { type: "pie" },
        ),
      );
      assert.equal(run.presentation_fallback?.actual, "table");
      assert.match(run.structure_title, /按unit/);
      const replay = await s.query.getRunForDisplay(localAdmin, run.run_id);
      assert.equal(replay.run_id, run.run_id);
      assert.equal(replay.explore_url, run.explore_url);
      const [stored] = s.query.listQueryRuns(localAdmin).runs;
      const day = stored.created_at.slice(0, 10);
      assert.deepEqual(s.query.listQueryRuns(localAdmin, { from: day, to: day, limit: 1 }).runs, [
        stored,
      ]);
      assert.deepEqual(s.query.listQueryRuns(localAdmin, { to: "2000-01-01" }).runs, []);
      assert.deepEqual(s.query.listQueryRuns(localAdmin, { from: "2099-01-01" }).runs, []);
      assert.equal(s.query.listQueryRuns(localAdmin).total, 1);
      db.prepare(
        "INSERT INTO usage_log(user_id,capability,outcome,created_at) VALUES('expired','run_query','ok',datetime('now','-91 days'))",
      ).run();
      const usage = s.usage.summary(localAdmin, { search: "执行查询" });
      assert.ok(usage.by_capability.some((t) => t.label === "执行查询"));
      assert.ok(usage.by_user.length);
      assert.ok(!usage.recent_logs.some((t) => t.user_id === "expired"));
      assert.deepEqual(db.prepare("SELECT id FROM usage_log WHERE user_id='expired'").all(), []);
      const { handlers } = protocolFixture(config, db, e);
      for (const [path, handle] of [
        ["/mcp", handlers.handleMcp],
        ["/api/auth/sign-in/email", handlers.handleAuth],
      ] as const) {
        const response = await handle(
          new Request(config.baseUrl + path, { method: "POST", body: " ".repeat(1048577) }),
        );
        assert.equal(response.status, 413);
        assert.equal(response.headers.get("referrer-policy"), "no-referrer");
        assert.equal(response.headers.get("cache-control"), "no-store");
      }
    } finally {
      db.close();
    }
  }));
test("closed application errors preserve diagnostics and limit details", () => {
  const diag = { code: "missing", field: "columns", message: "缺少指标", suggestion: "选择指标" };
  for (const [e, code] of [
    [new ForbiddenError(), "FORBIDDEN"],
    [new NotFoundError("缺失"), "NOT_FOUND"],
    [new ConflictError(), "CONFLICT"],
    [new UnauthorizedError(), "UNAUTHORIZED"],
    [new QueryTimeoutError(), "QUERY_TIMEOUT"],
    [new LimitExceededError(2, 3), "LIMIT_EXCEEDED"],
    [new EngineError(429, "限流"), "TOO_MANY_REQUESTS"],
    [new ValidationError("字段错误", [diag]), "VALIDATION_ERROR"],
    [new Error(), "INTERNAL_ERROR"],
  ] as const) {
    const payload = appErrorPayload.parse(describeError(e).error);
    assert.equal(payload.code, code);
    if (e instanceof ValidationError) assert.deepEqual(payload.diagnostics, [diag]);
    if (e instanceof LimitExceededError) assert.deepEqual(payload.details, { limit: 2, actual: 3 });
  }
  const parsed = z.strictObject({ count: z.int().positive() }).safeParse({ count: 0, extra: true });
  assert.equal(parsed.success, false);
  const zodFailure = describeError(parsed.error);
  assert.equal(zodFailure.status, 400);
  assert.equal(zodFailure.error.code, "VALIDATION_ERROR");
  const details = zodFailure.error.details as { field: string; message: string }[];
  assert.ok(details.length >= 2);
  assert.equal(details[0].field, "count");
  for (const item of details) assert.match(item.message, /[\u4e00-\u9fff]/);
});

test("record projection parameter errors return VALIDATION_ERROR with field info", () =>
  withSample(async (e) => {
    const query: SemanticQuery = {
      time: { kind: "month", month: "2025-02" },
      columns: [metric("n")],
    };
    await assert.rejects(
      projectRecords(e, localAdmin, {
        query,
        column: "n",
        cell_coordinates: {},
        limit: 0,
      }),
      (err) => {
        const failure = describeError(err);
        assert.equal(failure.status, 400);
        assert.equal(failure.error.code, "VALIDATION_ERROR");
        const details = failure.error.details as { field: string; message: string }[];
        assert.equal(details[0]?.field, "limit");
        assert.match(details[0]?.message ?? "", /[\u4e00-\u9fff]/);
        return true;
      },
    );
    await assert.rejects(
      projectRecords(e, localAdmin, {
        query,
        column: "missing",
        cell_coordinates: {},
      }),
      (err) => {
        const failure = describeError(err);
        assert.equal(failure.status, 400);
        assert.equal(failure.error.code, "VALIDATION_ERROR");
        assert.equal(failure.error.diagnostics?.[0]?.field, "column");
        assert.match(failure.error.diagnostics?.[0]?.message ?? "", /[\u4e00-\u9fff]/);
        return true;
      },
    );
  }));

test("reference source chains preserve the calendar anchor for a scoped viewer", () =>
  withSample(async (e) => {
    const base = e.catalog,
      root = base.manifest.time_sources[0];
    const manifest = {
      ...base.manifest,
      time_sources: [
        { ...root, reference_source: "planned" },
        {
          ...root,
          id: "planned",
          primary: false,
          anchor_dataset: "plan_data",
          reference_source: "actual",
        },
        { ...root, id: "actual", primary: false, anchor_dataset: "actual_data" },
      ],
    };
    const dataset = base.datasets.get("sample")!;
    const catalog = assembleSemanticPackage({
      manifest,
      policies: base.policies,
      datasets: [
        dataset,
        ...["planned", "actual"].map((time_source, i) => ({
          ...dataset,
          time_source,
          id: i ? "actual_data" : "plan_data",
          parquet: i ? "actual_data.parquet" : "plan_data.parquet",
          record_set: undefined,
        })),
      ],
      metrics: [base.metrics.get("n")],
    });
    const viewer = {
      ...localAdmin,
      role: "viewer" as const,
      orgScope: { kind: "scoped" as const, organizations: ["org"] },
      sensitiveScopes: [],
    };
    const authorized = authorizeCatalog(catalog, viewer);
    assert.deepEqual([...authorized.visibleTimeSources], ["calendar", "planned", "actual"]);
    const snapshot = {
      ...e.snapshot,
      timeContext: Object.fromEntries(
        [
          ["calendar", "2026-12"],
          ["planned", "2026-06"],
          ["actual", "2025-02"],
        ].map(([k, v]) => [k, { actualThrough: v, availableThrough: v }]),
      ),
    };
    assert.equal(
      authorizedTimeContext(authorized, snapshot, viewer).calendar.actualThrough,
      "2025-02",
    );
  }));
test("record bindings must end at a count or matching distinct entity", () =>
  withSample(async (e) => {
    const base = e.catalog,
      m = base.metrics.get("n")!;
    const assemble = (metrics: unknown[]) =>
      assembleSemanticPackage({
        manifest: base.manifest,
        policies: base.policies,
        datasets: [...base.datasets.values()],
        metrics,
      });
    for (const op of ["avg", "min", "max", "sum", "count_distinct"])
      assert.throws(() => assemble([{ ...m, agg: { op, column: "weight" } }]), /计数|实体键/);
    const d = base.metrics.get("guard_n")!;
    assert.throws(
      () =>
        assemble(
          [...base.metrics.values()].map((m) =>
            m === d ? { ...m, drilldown: { from: "total" } } : m,
          ),
        ),
      /drilldown/,
    );
  }));
test("readability limits use the assigned axis and preserve the requested result rows", () =>
  withSample(async (e) => {
    const base = await executeQuery(e, localAdmin, {
      ...query,
      time: { kind: "latest_month" },
      dimensions: ["unit"],
    });
    const chart = (n: number) => ({
      ...base,
      rows: Array.from({ length: n }, (_, i) => ({ bucket_idx: 0, n: i + 1, unit: String(i) })),
    });
    assert.equal(resultPresentation(chart(12), { type: "pie" }, false).presentation.type, "pie");
    assert.equal(
      resultPresentation(chart(13), { type: "pie" }, false).presentation_fallback?.requested,
      "pie",
    );
    assert.equal(
      resultPresentation(
        chart(PRESENTATION_LIMITS.maxHorizontalCategories + 1),
        { type: "bar" },
        false,
      ).presentation_fallback?.actual,
      "table",
    );
    assert.equal(
      resultPresentation(
        chart(241),
        { type: "table", columns: [{ kind: "dimension", dimension: "unit" }] },
        false,
      ).presentation_fallback?.actual,
      "table",
    );
    const output = resultPresentation(chart(30), { type: "bar" }, false).presentation;
    assert.equal(output.type === "bar" && output.x, "unit");
  }));

test("event file watermarks bound monthly and year-to-date counts on a shared clock", () =>
  withSample(async (base, dir) => {
    const anchor = requireReference(base.catalog.datasets, "sample");
    const events = requireReference(base.catalog.metrics, "n");
    const parquet = requireReference(base.snapshot.files, "sample");
    const catalog = assembleSemanticPackage({
      manifest: base.catalog.manifest,
      policies: base.catalog.policies,
      datasets: [
        anchor,
        { ...anchor, id: "events", parquet: "events.parquet", record_set: undefined },
      ],
      metrics: [{ ...events, dataset: "events", drilldown: undefined }],
    });
    for (const { watermark, monthlyCounts, yearToDateCount } of [
      { watermark: "2025-03", monthlyCounts: [1, 4, 0, null], yearToDateCount: 5 },
      { watermark: undefined, monthlyCounts: [1, 4, null, null], yearToDateCount: null },
      { watermark: "2025-01", monthlyCounts: [1, null, null, null], yearToDateCount: null },
    ] as const) {
      const release = watermark ?? "row-max";
      const dataDir = join(dir, release);
      const versionDir = join(dataDir, "v2");
      await mkdir(versionDir, { recursive: true });
      for (const file of ["sample.parquet", "events.parquet"])
        await copyFile(parquet, join(versionDir, file));
      await writeFile(
        join(versionDir, "manifest.json"),
        JSON.stringify({
          schema_version: 2,
          version: "v2",
          content_fingerprint: release,
          files: {
            "sample.parquet": { available_through: "2025-03" },
            "events.parquet": { available_through: watermark },
          },
        }),
      );
      await symlink("v2", join(dataDir, "current"));
      const e = await createDuckDbEngine({ catalog, dataDir });
      try {
        assert.equal(e.snapshot.asOfMonth, "2025-03");
        const monthly = await executeQuery(e, localAdmin, {
          ...query,
          time: { ...months, to: "2025-04" },
        });
        assert.deepEqual(
          monthly.rows.map((row) => row.n),
          monthlyCounts,
          release,
        );
        assert.equal(monthly.metadata.buckets.at(-1)?.observation?.status, "no_release");
        const yearToDate = await executeQuery(e, localAdmin, {
          ...query,
          time: { kind: "ytd", grain: "total" },
        });
        assert.equal(yearToDate.metadata.buckets[0].to, "2025-03");
        assert.equal(yearToDate.rows[0].n, yearToDateCount, release);
      } finally {
        await e.close();
      }
    }
  }));

test("observation axes expose only rows within the anchor file watermark", () =>
  withSample(async (base, dir) => {
    const sample = requireReference(base.catalog.datasets, "sample");
    const metric = requireReference(base.catalog.metrics, "n");
    const catalog = assembleSemanticPackage({
      manifest: {
        ...base.catalog.manifest,
        domains: base.catalog.manifest.domains.map((domain) => ({
          ...domain,
          time_source: "waves",
        })),
        time_sources: [
          {
            id: "waves",
            kind: "observation",
            title: "Waves",
            anchor_dataset: sample.id,
            observation: { id_dimension: "wave_date", date_dimension: "wave_date" },
          },
        ],
      },
      policies: base.catalog.policies,
      datasets: [
        {
          ...sample,
          time_source: "waves",
          dimensions: [
            ...sample.dimensions,
            {
              id: "wave_date",
              column: "month_date",
              type: "date",
              title: "Wave date",
              description: "Observation date",
              dimension_group: "group",
            },
          ],
        },
      ],
      metrics: [metric],
    });
    await writeFile(
      join(dir, "v1", "manifest.json"),
      JSON.stringify({
        schema_version: 2,
        version: "v1",
        content_fingerprint: "january",
        as_of_month: "2025-02",
        files: { "sample.parquet": { available_through: "2025-01" } },
      }),
    );
    const e = await createDuckDbEngine({ catalog, dataDir: dir });
    try {
      const result = await executeQuery(e, localAdmin, {
        ...query,
        time: { kind: "observation", selection: { kind: "latest" } },
      });
      assert.deepEqual(result.metadata.time_context?.waves.occurrences, [
        { id: "2025-01-01", date: "2025-01-01", title: "2025-01-01" },
      ]);
      assert.equal(result.metadata.buckets[0].observation?.occurrence?.id, "2025-01-01");
      assert.equal(result.rows[0].n, 1);
    } finally {
      await e.close();
    }
  }));

test("presentation guards share vertical-bar limits, Cartesian table limits and raw single-row KPI eligibility", () =>
  withSample(async (e) => {
    const base = await executeQuery(e, localAdmin, {
      ...query,
      time: { kind: "latest_month" },
      dimensions: ["unit"],
    });
    const view: Extract<Presentation, { type: "bar" }> = { type: "bar", x: "unit", y: ["n"] };
    const rows = Array.from({ length: PRESENTATION_LIMITS.maxVerticalCategories + 1 }, (_, i) => ({
      bucket_idx: 0,
      n: 1,
      unit: String(i),
    }));
    for (const orientation of ["horizontal", "vertical"] as const) {
      const requested = { ...view, orientation };
      const inspection = inspectChartForm({ ...base, rows }, requested);
      const guarded = resultPresentation({ ...base, rows }, requested, false);
      assert.equal(inspection.enabled, orientation === "horizontal");
      if (inspection.enabled) assert.deepEqual(guarded.presentation, requested);
      else
        assert.equal(
          guarded.presentation_fallback?.reason,
          `${inspection.reason}，当前以表格展示。`,
        );
    }
    assert.deepEqual(
      resultPresentation(
        { ...base, rows },
        {
          ...view,
          preferences: { series: { n: { form: "line" } } },
        },
        false,
      ).presentation,
      { type: "table" },
    );
    const pivot = {
      ...base,
      columns: [...base.columns, { key: "segment", title: "组", role: "dimension" as const }],
      rows: rows.slice(0, 16).map((r, i) => ({ ...r, segment: i })),
    };
    assert.deepEqual(
      resultPresentation(
        pivot,
        {
          type: "table",
          columns: [
            { kind: "dimension", dimension: "unit" },
            { kind: "dimension", dimension: "segment" },
          ],
        },
        false,
      ).presentation,
      {
        type: "table",
        columns: [],
      },
    );
    const single = {
      ...base,
      columns: base.columns.filter((c) => c.role !== "dimension"),
      rows: [rows[0]],
      totals: undefined,
    };
    assert.equal(resultPresentation(single, { type: "kpi" }, false).presentation.type, "kpi");
    assert.equal(
      resultPresentation({ ...single, rows: rows.slice(0, 2) }, { type: "kpi" }, false).presentation
        .type,
      "table",
    );
    assert.equal(
      resultPresentation({ ...base, rows: [rows[0]], totals: undefined }, { type: "kpi" }, false)
        .presentation.type,
      "table",
    );
    const rateResult = {
      ...base,
      columns: base.columns.map((c) =>
        c.key === "n" ? { ...c, format: "percent" as const, additive: false } : c,
      ),
    };
    assert.equal(
      resultPresentation(rateResult, { type: "bar", x: "unit", y: ["n"], stack: true }, false)
        .presentation.type,
      "table",
    );
  }));

test("omitted presentations follow the query shape and never drop default measures", () =>
  withSample(async (engine) => {
    const catalog = authorizeCatalog(engine.catalog, localAdmin);
    const shape = (input: SemanticQuery) =>
      defaultPresentation(input, catalog, { as_of_month: engine.snapshot.asOfMonth }).type;
    const single = { ...query, time: { kind: "month", month: "2025-02" } } as const;
    assert.equal(shape(query), "line");
    assert.equal(shape({ ...query, dimensions: ["unit"] }), "line");
    assert.equal(shape(single), "kpi");
    assert.equal(shape({ ...single, time: { ...single.time, compare: "previous_period" } }), "kpi");
    assert.equal(shape({ ...single, dimensions: ["unit"] }), "bar");
    assert.equal(shape({ ...single, dimensions: ["unit"], summary: "grand_total" }), "table");
    const manyKpis = Array.from({ length: PRESENTATION_LIMITS.maxKpiMetrics + 1 }, (_, i) => ({
      ...metric("n"),
      key: `n${i}`,
    }));
    assert.equal(shape({ ...single, columns: manyKpis }), "table");

    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const services = createServices(db, engine, "http://pa.test");
      const run = await services.query.runQuery(localAdmin, { ...single, dimensions: ["unit"] });
      assert.equal(run.presentation.type, "bar");
      const explicit = await services.query.runQuery(localAdmin, single, { type: "table" });
      assert.equal(explicit.presentation.type, "table");
      const report = services.reports.create(localAdmin, { name: "Trend", query });
      assert.equal(report.presentation.type, "line");
    } finally {
      db.close();
    }
  }));

test("chart inspection and the server guard agree on single-period comparisons and grouped trends", () =>
  withSample(async (engine) => {
    for (const dimensions of [[], ["unit"]]) {
      for (const time of [
        months,
        { kind: "month", month: "2025-02", compare: "previous_period" } as const,
      ]) {
        const result = await executeQuery(engine, localAdmin, { ...query, time, dimensions });
        for (const type of ["bar", "line", "kpi", "pie"] as const) {
          const inspected = inspectChartForm(result, type);
          if (inspected.enabled) {
            const applied = resultPresentation(result, { type }, false);
            assert.equal(applied.presentation.type, type);
            assert.equal(applied.presentation_fallback, undefined);
          } else {
            const { presentation_fallback } = resultPresentation(result, { type }, false);
            assert.equal(presentation_fallback?.reason, `${inspected.reason}，当前以表格展示。`);
          }
        }
        assert.equal(inspectChartForm(result, "bar").enabled, true);
        assert.equal(inspectChartForm(result, "line").enabled, time.kind === "range");
        assert.equal(inspectChartForm(result, "pie").enabled, false);
      }
    }
  }));

test("report definitions validate effective channels on save, update and restore; board overrides rebind sparse channels", () =>
  withSample(async (engine) => {
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const services = createServices(db, engine, "http://localhost");
      const caps = createCapabilities(services, "http://localhost");
      const catalog = authorizeCatalog(engine.catalog, localAdmin);
      const dto = catalogDto.parse(services.catalog.getCatalog(localAdmin));
      const single: SemanticQuery = {
        ...query,
        time: { kind: "month", month: "2025-02" },
        dimensions: ["org"],
        columns: [metric("n"), metric("units")],
      };
      const locked: SemanticQuery = {
        ...single,
        dimensions: ["band"],
        filters: [{ dimension: "org", op: "one_of", value: ["A", "A"] }],
      };
      for (const source of [catalog, dto]) {
        const pool = deriveChannelPoolFromQuery(locked, source);
        assert.deepEqual(pool.dimensions, ["band"]);
        assert.deepEqual(pool.additive, { n: true, units: false });
        validateStaticPresentation(source, locked, { type: "pie", x: "band", y: ["n"] });
        validateStaticPresentation(source, locked, {
          type: "table",
          columns: [{ kind: "dimension", dimension: "org" }, { kind: "metrics" }],
        });
        assert.throws(
          () => validateStaticPresentation(source, { ...locked, filters: [] }, { type: "pie" }),
          /分类维度/,
        );
        validateStaticPresentation(source, query, { type: "kpi" });
      }

      const invalidViews: Presentation[] = [
        { type: "kpi" },
        { type: "pie", y: ["units"] },
        { type: "line" },
        { type: "bar", y2: ["n"] },
        { type: "bar", y: ["n", "n"] },
        { type: "bar", x: "band" },
        { type: "bar", y: ["units"], stack: true },
        { type: "bar", y: ["n"], y2: ["units"], stack: true },
        {
          type: "bar",
          y: ["n"],
          orientation: "horizontal",
          preferences: { series: { n: { form: "line" } } },
        },
        { type: "bar", preferences: { series: { missing: { form: "line" } } } },
        { type: "table", columns: [{ kind: "dimension", dimension: "missing" }] },
      ];
      for (const presentation of invalidViews) {
        assert.throws(
          () =>
            services.reports.create(localAdmin, { name: "展示校验", query: single, presentation }),
          ValidationError,
        );
      }
      const report = services.reports.create(localAdmin, {
        name: "按组织分组",
        query: single,
        presentation: { type: "bar", x: "org", y: ["n"] },
      });
      assert.throws(
        () =>
          services.reports.update(
            localAdmin,
            report.id,
            { query: { ...single, time: months } },
            report.revision,
          ),
        ValidationError,
      );
      assert.throws(
        () =>
          services.reports.update(
            localAdmin,
            report.id,
            { presentation: { type: "kpi" } },
            report.revision,
          ),
        ValidationError,
      );
      assert.equal(services.reports.get(localAdmin, report.id).revision, report.revision);
      const managed = await caps.manage_report.invoke(localAdmin, {
        operation: {
          action: "save",
          name: "单期间折线",
          source: { kind: "query", query: single },
          presentation: { type: "line" },
        },
      });
      assert.ok(!managed.ok);
      assert.equal(managed.error.code, "VALIDATION_ERROR");
      const board = services.boards.create(localAdmin, { name: "时间覆盖" });
      services.boards.addReport(localAdmin, board.id, report.id, board.revision);
      const run = await services.boards.runTile(localAdmin, board.id, report.id, {
        time_override: months,
      });
      assert.equal(run.presentation.type === "bar" && run.presentation.groupBy, "org");
      assert.equal(run.presentation_fallback, undefined);
      const saved = services.reports.get(localAdmin, report.id).presentation;
      assert.equal(saved.type === "bar" && saved.x, "org");
      const updated = services.reports.update(
        localAdmin,
        report.id,
        { query: { ...single, time: months }, presentation: { type: "line" } },
        report.revision,
      );
      const fallback = await services.boards.runTile(localAdmin, board.id, report.id, {
        time_override: single.time,
      });
      assert.equal(fallback.presentation_fallback?.requested, "line");
      assert.equal(fallback.presentation.type, "table");
      const grouped = services.reports.create(localAdmin, {
        query: { ...single, dimensions: ["band"] },
        name: "组织与职级",
        presentation: { type: "bar", x: "org", groupBy: "band", y: ["n"] },
      });
      services.boards.addReport(
        localAdmin,
        board.id,
        grouped.id,
        services.boards.get(localAdmin, board.id).revision,
      );
      const scoped = await services.boards.runTile(localAdmin, board.id, grouped.id, {
        org_filter: ["org"],
      });
      assert.equal(scoped.presentation_fallback, undefined);
      assert.deepEqual(scoped.presentation, { type: "bar", x: "band", y: ["n"] });
      const restored = services.reports.restoreRevision(
        localAdmin,
        report.id,
        report.revision,
        updated.revision,
      );
      assert.deepEqual(restored.presentation, report.presentation);
    } finally {
      db.close();
    }
  }));
