import { join } from "node:path";
import { writeFile, link, mkdir, symlink } from "node:fs/promises";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleSemanticPackage,
  appErrorPayload,
  catalogDto,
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
import { describeError } from "../src/core/contracts.ts";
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
test("whole-period KPIs recompute nonadditive counts and signed comparisons from population aggregates", () =>
  withSample(async (engine) => {
    const { totals, columns } = await executeQuery(engine, localAdmin, {
      ...query,
      dimensions: ["unit"],
      columns: [metric("n"), metric("units")],
      sort: { by: "n", limit: 1, direction: "desc" },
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
      assert.throws(
        () =>
          s.businessTerms.create(localAdmin, {
            name: "内部",
            definition: "说明",
            members: ["record_id"],
          }),
        ValidationError,
      );
      const term = s.businessTerms.create(localAdmin, {
        name: "计数",
        definition: "说明",
        members: ["n"],
      });
      assert.equal(term.member_status.n, "active");
      assert.throws(
        () => s.businessTerms.update(localAdmin, term.id, { members: ["record_id"] }),
        ValidationError,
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
});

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
      resultPresentation(chart(51), { type: "bar" }, false).presentation_fallback?.actual,
      "table",
    );
    assert.equal(
      resultPresentation(chart(241), { type: "table", columns: ["unit"] }, false)
        .presentation_fallback?.actual,
      "table",
    );
    const output = resultPresentation(chart(30), { type: "bar" }, false);
    assert.equal(output.presentation.x, "unit");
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
        await link(parquet, join(versionDir, file));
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
    const intent = { type: "bar", x: "unit", y: ["n"] } as const;
    const rows = Array.from({ length: 31 }, (_, i) => ({ bucket_idx: 0, n: 1, unit: String(i) }));
    const view = { ...intent, y: [...intent.y] };
    assert.equal(resultPresentation({ ...base, rows }, view, false).presentation.type, "bar");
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
      resultPresentation(pivot, { type: "table", columns: ["unit", "segment"] }, false)
        .presentation,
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
