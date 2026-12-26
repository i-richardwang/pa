import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  CardHostContextSchema,
  type CrystalBoxPayload,
  DimensionValuesSchema,
  MAX_DIMENSION_CANDIDATES,
  RankingConflictSchema,
  type QueryComparison,
} from "@pa/kernel";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { serveKernelMcp } from "../src/kernel/mcp.ts";
import type { QueryResult } from "../src/kernel/query.ts";
import type { KernelService } from "../src/kernel/service.ts";
import type { Principal } from "../src/platform/principal.ts";
import { DEMO_DATA_DIR, HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import {
  CATALOG,
  filteredHeadcount,
  HEADCOUNT_UNIT,
  PRINCIPALS,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin, analystA, viewerB } = PRINCIPALS;
const query = { metrics: ["headcount_by_org"], clock: "2026-10" };
const november = { kind: "point", at: "2026-11" } as const;

function ok(result: QueryResult): CrystalBoxPayload {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}

const compared = (payload: CrystalBoxPayload): QueryComparison => {
  assert.ok(payload.comparison, "the card lost its comparison");
  return payload.comparison;
};

test("编辑卡片时省略 compare_to 沿用同比、环比与官方指标，null 才取消对比", () =>
  withKernel(async ({ service }) => {
    const rerun = async (run_id: string, edit: Record<string, unknown>) =>
      ok(await service.queries.rerunCard(admin, { run_id, ...edit }));
    const card = ok(
      await service.queries.runAlgebraicQuery(admin, { ...query, compare_to: "mom" }),
    );
    assert.equal(compared(card).kind, "mom");

    // Every other edit of the view leaves the comparison in place and recomputes it.
    const moved = await rerun(card.run_id, { clock: november });
    assert.equal(compared(moved).kind, "mom");
    assert.deepEqual(compared(moved).reference_clock, { kind: "point", at: "2026-10" });
    for (const edit of [
      { sort: "-headcount", limit: 1 },
      { filters: [{ column: "job_level", op: "eq", value: "P5" }] },
      { org_scope: [{ kind: "scoped", organizations: ["Org A"] }] },
    ])
      assert.equal(compared(await rerun(moved.run_id, edit)).kind, "mom", JSON.stringify(edit));

    const yearly = await rerun(moved.run_id, { compare_to: "yoy" });
    assert.equal(compared(yearly).kind, "yoy");
    assert.equal(compared(await rerun(yearly.run_id, { limit: 1 })).kind, "yoy");

    const plain = await rerun(yearly.run_id, { compare_to: null });
    assert.equal(plain.comparison, undefined);
    assert.equal((await rerun(plain.run_id, { clock: november })).comparison, undefined);

    const metric = await service.metrics.defineMetric(
      admin,
      filteredHeadcount("p5_only", "job_level = 'P5'", "P5 在职人数", "仅 P5"),
    );
    assert.ok(metric.ok);
    const derived = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [{ unit_id: metric.metric_id, version: metric.version }],
        clock: "2026-10",
        compare_to: "baseline",
      }),
    );
    assert.equal(compared(derived).kind, "baseline");
    const derivedNext = await rerun(derived.run_id, { clock: november });
    assert.equal(compared(derivedNext).kind, "baseline");
    assert.deepEqual(compared(derivedNext).reference_clock, november);
  }));

test("切片对照连同它的切片一起沿用；历史运行与版本对比不随编辑重放", () =>
  withKernel(async ({ service }) => {
    const slice = { filters: [{ column: "job_level", op: "eq", value: "P5" }] };
    const peer = ok(
      await service.queries.runAlgebraicQuery(admin, { ...query, compare_to: slice }),
    );
    assert.equal(compared(peer).kind, "peer");
    assert.deepEqual(compared(peer).slice, slice);

    const edited = ok(
      await service.queries.rerunCard(admin, {
        run_id: peer.run_id,
        clock: november,
        sort: "-headcount",
      }),
    );
    assert.equal(compared(edited).kind, "peer");
    assert.deepEqual(compared(edited).slice, slice);
    assert.equal(compared(edited).reference_label, compared(peer).reference_label);
    assert.deepEqual(compared(edited).reference_clock, november);

    // A comparison against one stored run is a fact about that run, not a rule to re-apply.
    const first = ok(await service.queries.runAlgebraicQuery(admin, query));
    const against = ok(
      await service.queries.runAlgebraicQuery(admin, {
        ...query,
        clock: "2026-11",
        compare_to: first.run_id,
      }),
    );
    assert.equal(compared(against).kind, "run");
    const saved = await service.views.saveArtifact(admin, { run_id: first.run_id });
    const latest = ok(
      await service.queries.runAlgebraicQuery(admin, { from: saved.id, compare_to: "latest" }),
    );
    assert.equal(compared(latest).kind, "latest");
    for (const original of [against, latest]) {
      const from = original.run_id;
      for (const edits of [{}, { presentation: { default_view: "table" } }]) {
        const opened = ok(await service.queries.runAlgebraicQuery(admin, { from, ...edits }));
        assert.deepEqual(opened.rows, original.rows);
        assert.deepEqual(opened.comparison, original.comparison);
      }
      const edited = ok(await service.queries.runAlgebraicQuery(admin, { from, limit: 1 }));
      const next = ok(await service.queries.rerunCard(admin, { run_id: from, limit: 1 }));
      assert.equal(edited.comparison, undefined);
      assert.equal(next.comparison, undefined);
    }
  }));

test("卡片候选值按卡片自己的组织范围与来源读取，敏感列、实名列与匿名源的非安全切片一律为空", () =>
  withKernel(async ({ service }) => {
    const values = async (p: Principal, run_id: string, column: string) =>
      (await service.queries.listCardDimensionValues(p, { run_id, column })).values.toSorted();
    const card = ok(await service.queries.runAlgebraicQuery(admin, query));
    assert.deepEqual(await values(admin, card.run_id, "org_name"), ["Org A", "Org B"]);
    assert.deepEqual(await values(admin, card.run_id, "department_id"), ["D10", "D11", "D20"]);
    for (const column of ["employee_name", "employee_id", "no_such_column"])
      assert.deepEqual(await values(admin, card.run_id, column), [], column);
    // The restricted rating is the admin's to slice by, and nobody else's.
    assert.deepEqual(await values(admin, card.run_id, "perf_rating"), ["A", "B"]);

    // The card narrowed to Org A offers Org A's values, whatever its viewer could see elsewhere.
    const narrowed = ok(
      await service.queries.rerunCard(admin, {
        run_id: card.run_id,
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      }),
    );
    assert.deepEqual(await values(admin, narrowed.run_id, "org_name"), ["Org A"]);
    assert.deepEqual(await values(admin, narrowed.run_id, "department_id"), ["D10", "D11"]);

    // A viewer's own grant bounds the values, and another user's run is not theirs to probe.
    const own = ok(await service.queries.runAlgebraicQuery(analystA, query));
    assert.deepEqual(await values(analystA, own.run_id, "org_name"), ["Org A"]);
    assert.deepEqual(await values(analystA, own.run_id, "perf_rating"), []);
    await assert.rejects(
      service.queries.listCardDimensionValues(viewerB, { run_id: card.run_id, column: "org_name" }),
      (e) => e instanceof KernelRequestError && ["NOT_FOUND", "FORBIDDEN"].includes(e.code),
    );
    await assert.rejects(
      service.queries.listCardDimensionValues(admin, { run_id: card.run_id }),
      /column/,
    );

    const survey = await service.metrics.defineMetric(admin, {
      title: "组织问卷人数",
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "pulse",
          time: "all_history",
          by: ["org_name"],
          measures: { n: { op: "count_distinct", column: "response_id" } },
        },
      ],
    });
    assert.ok(survey.ok);
    const anonymous = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [{ unit_id: survey.metric_id, version: survey.version }],
        clock: "2026-10",
      }),
    );
    assert.deepEqual(await values(admin, anonymous.run_id, "org_name"), ["Org A", "Org B"]);
    for (const column of ["dept_path", "score", "response_id"])
      assert.deepEqual(await values(admin, anonymous.run_id, column), [], column);
  }));

async function call(
  service: KernelService,
  p: Principal,
  webDir: string,
  name: string,
  args: unknown,
) {
  const response = await serveKernelMcp(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    p,
    { kernel: service },
    false,
    webDir,
  );
  const body = await response.text();
  assert.equal(response.status, 200, body);
  const data = JSON.parse(
    body.startsWith("{")
      ? body
      : (body
          .split("\n")
          .find((l) => l.startsWith("data:"))
          ?.slice(5) ?? "{}"),
  );
  assert.ok(!data.error, JSON.stringify(data.error));
  return data.result;
}

test("排名冲突只提供新视图的已授权列，换固定分组后每个候选都能重提", () =>
  withKernel(async ({ service, webDir, db }) => {
    const metric = await service.metrics.defineMetric(admin, {
      title: "职级分布",
      primary_measure: "levels",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          ...HEADCOUNT_UNIT.steps[1],
          by: ["job_level"],
          measures: {
            levels: { op: "count_distinct", column: "job_level", title: "职级数" },
            people: { op: "count_distinct", column: "employee_id", title: "总人数" },
          },
        },
      ],
    });
    assert.ok(metric.ok, JSON.stringify(metric));
    const shown = await call(service, admin, webDir, "query", {
      ...query,
      clock: ["2026-10", "2026-11"],
      sort: "+org_name",
      limit: 1,
    });
    const { run_id } = shown.structuredContent;
    const metrics = [{ unit_id: metric.metric_id, version: metric.version }];
    const runCount = () => db.prepare("SELECT COUNT(*) AS n FROM kernel_run").get();
    const before = runCount();
    const fromCard = await call(service, admin, webDir, "rerun_card", {
      run_id,
      metrics,
      widget_token: shown._meta.widget_token,
    });
    const fromAgent = await call(service, admin, webDir, "query", { from: run_id, metrics });
    assert.deepEqual(runCount(), before);
    for (const result of [fromCard, fromAgent]) {
      assert.equal(result.isError, true);
      assert.equal(result._meta?.payload, undefined);
      const failure = JSON.parse(result.content[0].text);
      assert.equal(failure.disposition, "ask_user");
      assert.match(failure.next_action, /等用户选择/);
      assert.equal(failure.diagnostics[0].disposition, "ask_user");
    }
    const conflict = RankingConflictSchema.parse(
      JSON.parse(fromCard.content[0].text).diagnostics[0].ranking,
    );
    assert.deepEqual(JSON.parse(fromAgent.content[0].text).diagnostics[0].ranking, conflict);
    assert.deepEqual(conflict, {
      removed: ["org_name"],
      limit: 1,
      options: [
        { key: "job_level", title: "职级" },
        { key: "levels", title: "职级数" },
        { key: "people", title: "总人数" },
      ],
    });
    for (const { key: column } of conflict.options) {
      const sort = [{ column, direction: "desc" }];
      const ranked = ok(await service.queries.rerunCard(admin, { run_id, metrics, sort }));
      assert.deepEqual(ranked.view_spec.sort, sort);
      assert.equal(ranked.view_spec.limit, 1);
    }
    const all = ok(await service.queries.rerunCard(admin, { run_id, metrics, limit: null }));
    assert.equal(all.view_spec.limit, undefined);
    assert.deepEqual(
      all.columns.filter((c) => c.role !== "clock").map(({ key, title }) => ({ key, title })),
      conflict.options,
    );
  }));

test("/mcp 把卡片控件上下文放在 _meta.widget_context：维度、组织目录、卡片组织范围与可加指标，模型看不到", () =>
  withKernel(async ({ service, webDir }) => {
    const shown = await call(service, admin, webDir, "query", query);
    const context = CardHostContextSchema.parse(shown._meta.widget_context);
    const keys = (dimensions: typeof context.dimensions) => dimensions.map((d) => d.key).toSorted();
    assert.deepEqual(keys(context.dimensions), [
      "department_id",
      "dept_path",
      "employee_type",
      "job_level",
      "org_name",
      "perf_rating",
    ]);
    // `headcount_by_org` fixes its grouping in the metric definition, so every dimension is filter-only.
    assert.ok(context.dimensions.every((d) => !d.groupable && d.scalar === "string"));
    assert.equal(context.membership_only, false);
    assert.deepEqual(context.org_directory.organizations, ["Org A", "Org B"]);
    assert.deepEqual(context.org_directory.departments.map((d) => d.department_id).toSorted(), [
      "D10",
      "D11",
      "D20",
      "D21",
    ]);
    assert.equal(shown._meta.payload.view_spec.org_scope, undefined);
    assert.deepEqual(context.available_metrics, [
      { id: "headcount_by_org", title: "在职人数（按组织）", primary_measure: "headcount" },
    ]);
    assert.equal(
      (await service.metrics.listCertifiedUnits(admin))[0]?.primary_measure,
      "headcount",
    );
    // Neither identities nor restricted columns are ever offered, and none of it reaches the model.
    const offered = JSON.stringify(context);
    for (const hidden of ["employee_name", "employee_id", "snapshot_month", "Person "])
      assert.equal(offered.includes(hidden), false, hidden);
    assert.equal(
      JSON.stringify([shown.content, shown.structuredContent]).includes("org_directory"),
      false,
    );
    const silent = await call(service, admin, webDir, "query", { ...query, present: false });
    assert.equal(silent._meta.widget_context, undefined);

    // An edit answers with the card it produced, which names its own organization scope.
    const scope = [{ kind: "scoped", organizations: ["Org A"] }];
    const narrowed = await call(service, admin, webDir, "rerun_card", {
      run_id: shown.structuredContent.run_id,
      widget_token: shown._meta.widget_token,
      org_scope: scope,
    });
    assert.equal(narrowed.isError, undefined, JSON.stringify(narrowed));
    const narrowedContext = CardHostContextSchema.parse(narrowed._meta.widget_context);
    assert.deepEqual(narrowed._meta.payload.view_spec.org_scope, scope);
    assert.deepEqual(narrowedContext.org_directory.organizations, ["Org A", "Org B"]);
    const widened = await call(service, admin, webDir, "rerun_card", {
      run_id: narrowed.structuredContent.run_id,
      widget_token: narrowed._meta.widget_token,
      org_scope: null,
    });
    assert.equal(widened._meta.payload.view_spec.org_scope, undefined);

    // The directory is the viewer's own: a scoped analyst is offered only their organization.
    const scoped = await call(service, analystA, webDir, "query", query);
    const own = CardHostContextSchema.parse(scoped._meta.widget_context);
    assert.deepEqual(own.org_directory.organizations, ["Org A"]);
    // The restricted rating column is offered to the admin above and withheld here.
    assert.equal(keys(own.dimensions).includes("perf_rating"), false);
    assert.equal(keys(own.dimensions).includes("job_level"), true);
    assert.deepEqual(own.org_directory.departments.map((d) => d.department_id).toSorted(), [
      "D10",
      "D11",
    ]);
  }));

test("候选值恰好列满时不算截断，多出一项才如实标明", () =>
  withKernel(async ({ service }) => {
    const { run_id } = ok(await service.queries.runAlgebraicQuery(admin, query));
    const listing = async (count: number) => {
      service.queries.dimensionValues = async () =>
        Array.from({ length: count }, (_, i) => `v${i}`);
      const input = { run_id, column: "org_name" };
      const { values, truncated } = await service.queries.listCardDimensionValues(admin, input);
      return [values.length, truncated];
    };
    assert.deepEqual(await listing(MAX_DIMENSION_CANDIDATES), [MAX_DIMENSION_CANDIDATES, false]);
    assert.deepEqual(await listing(MAX_DIMENSION_CANDIDATES + 1), [MAX_DIMENSION_CANDIDATES, true]);
  }));

test("/mcp 的 list_dimension_values 只凭本卡片的 widget_token 作答，候选值只走 _meta.payload", () =>
  withKernel(async ({ service, webDir }) => {
    const shown = await call(service, admin, webDir, "query", query);
    const run_id = shown.structuredContent.run_id as string;
    const listed = await call(service, admin, webDir, "list_dimension_values", {
      run_id,
      widget_token: shown._meta.widget_token,
      column: "org_name",
    });
    assert.equal(listed.isError, undefined, JSON.stringify(listed));
    assert.deepEqual(DimensionValuesSchema.parse(listed._meta.payload), {
      column: "org_name",
      values: ["Org A", "Org B"],
      truncated: false,
    });
    assert.deepEqual(listed.structuredContent, { run_id, column: "org_name", value_count: 2 });
    assert.equal(
      JSON.stringify([listed.content, listed.structuredContent]).includes("Org A"),
      false,
    );

    const hidden = await call(service, admin, webDir, "list_dimension_values", {
      run_id,
      widget_token: shown._meta.widget_token,
      column: "employee_name",
    });
    assert.deepEqual(DimensionValuesSchema.parse(hidden._meta.payload).values, []);

    // A token minted for one card does not open another, nor does it serve another user.
    const other = await call(service, admin, webDir, "query", { ...query, clock: "2026-11" });
    for (const [p, args] of [
      [admin, { run_id: other.structuredContent.run_id, widget_token: shown._meta.widget_token }],
      [analystA, { run_id, widget_token: shown._meta.widget_token }],
      [admin, { run_id }],
    ] as const) {
      const refused = await call(service, p, webDir, "list_dimension_values", {
        ...args,
        column: "org_name",
      });
      assert.equal(refused.isError, true);
      assert.equal(JSON.parse(refused.content[0].text).code, "FORBIDDEN");
      assert.equal(refused._meta?.payload, undefined);
    }
  }));

test("卡片候选值只看主统计对象来源：资格/观测源缺列不挡主对象列，也不泄漏观测源独有列", () =>
  withKernel(async ({ service }) => {
    const values = async (p: Principal, run_id: string, column: string) =>
      (await service.queries.listCardDimensionValues(p, { run_id, column })).values.toSorted();

    // Main population is `leavers`, qualified via semi_join against `staff` (which lacks `leave_type`).
    const qualifiedLeavers = await service.metrics.defineMetric(admin, {
      title: "在职口径内离职人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        { id: "pop", op: "scan", source: "staff", time: "all_history" },
        { id: "gone", op: "scan", source: "leavers", time: "all_history" },
        { id: "in_pop", op: "semi_join", left: "gone", right: "pop", on: ["employee_id"] },
        {
          id: "agg",
          op: "aggregate",
          from: "in_pop",
          by: ["param(group_by)"],
          measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    });
    assert.ok(qualifiedLeavers.ok, JSON.stringify(qualifiedLeavers));

    const leaversCard = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [qualifiedLeavers.metric_id],
        clock: "2026-10",
      }),
    );
    assert.deepEqual(await values(admin, leaversCard.run_id, "leave_type"), [
      "involuntary",
      "voluntary",
    ]);
    assert.deepEqual(await values(admin, leaversCard.run_id, "employee_name"), []);
    // Scoped org still bounds the candidate values on `leavers`.
    const scopedCard = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [qualifiedLeavers.metric_id],
        clock: "2026-10",
        org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      }),
    );
    assert.deepEqual(await values(admin, scopedCard.run_id, "leave_type"), ["voluntary"]);

    // Main population is `staff`, left_join `leavers` only observes outcomes: `leave_type` must not leak.
    const observedStaff = await service.metrics.defineMetric(admin, {
      title: "在职员工离职观测",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [
        { id: "pop", op: "scan", source: "staff", time: "at(clock)" },
        { id: "gone", op: "scan", source: "leavers", time: "all_history" },
        {
          id: "obs",
          op: "left_join",
          left: "pop",
          right: "gone",
          on: ["employee_id"],
          right_prefix: "lv_",
          org_attribution: "left",
        },
        {
          id: "agg",
          op: "aggregate",
          from: "obs",
          by: ["param(group_by)"],
          measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    });
    assert.ok(observedStaff.ok, JSON.stringify(observedStaff));
    const observedCard = ok(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [observedStaff.metric_id],
        clock: "2026-10",
      }),
    );
    assert.deepEqual(await values(admin, observedCard.run_id, "leave_type"), []);
    assert.deepEqual(await values(admin, observedCard.run_id, "job_level"), ["P5", "P6"]);
  }));

test(
  "demo ytd_leavers 支持按 leave_type 枚举候选值、筛选与分组，其他仅观测或双源指标不泄漏",
  { skip: !HAS_DEMO_DATA && `missing ${DEMO_DATA_DIR}` },
  () =>
    withDemoService(async ({ service }) => {
      const leavers = ok(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["ytd_leavers"],
          clock: "2026-11",
        }),
      );
      assert.ok(leavers.controls?.dimensions.some((d) => d.key === "leave_type" && d.groupable));
      const { values } = await service.queries.listCardDimensionValues(admin, {
        run_id: leavers.run_id,
        column: "leave_type",
      });
      assert.deepEqual(values.toSorted(), ["主动离职", "其他离职", "被动离职"]);

      const grouped = ok(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["ytd_leavers"],
          clock: "2026-11",
          group_by: ["leave_type"],
          filters: [{ column: "leave_type", op: "eq", value: "主动离职" }],
        }),
      );
      assert.deepEqual(
        grouped.rows.map((r) => r.leave_type?.value),
        ["主动离职"],
      );

      // PII and hidden columns remain closed on ytd_leavers.
      for (const blocked of ["employee_name", "department_id"]) {
        const res = await service.queries.listCardDimensionValues(admin, {
          run_id: leavers.run_id,
          column: blocked,
        });
        assert.deepEqual(res.values, [], blocked);
      }

      // Observation-only (new_hire_90d_attrition) and dual-population (ytd_total_turnover_rate) do not expose leave_type.
      for (const metric of ["new_hire_90d_attrition", "ytd_total_turnover_rate"]) {
        const card = ok(
          await service.queries.runAlgebraicQuery(admin, {
            metrics: [metric],
            clock: "2026-11",
          }),
        );
        const res = await service.queries.listCardDimensionValues(admin, {
          run_id: card.run_id,
          column: "leave_type",
        });
        assert.deepEqual(res.values, [], metric);
      }
    }),
);

test("跨来源筛选只提供各来源都允许的值，开放取值不限制其他来源", () =>
  withKernel(async ({ service, publish }) => {
    const metric = async (source: string, time: string, title: string) => {
      const result = await service.metrics.defineMetric(admin, {
        title,
        params: [{ name: "group_by", type: "dimensions", title: "分组", default: [] }],
        steps: [
          { id: "s", op: "scan", source, time },
          {
            id: "a",
            op: "aggregate",
            from: "s",
            by: ["param(group_by)"],
            measures: { [`${source}_n`]: { op: "count_distinct", column: "employee_id", title } },
          },
        ],
      });
      assert.ok(result.ok);
      return result.metric_id;
    };
    const pair = [
      await metric("staff", "at(clock)", "在职人数"),
      await metric("leavers", "all_history", "离职人数"),
    ];
    let seq = 0;
    const withDomains = async (staffDomain?: string[], leaversDomain?: string[]) => {
      const catalog = structuredClone(CATALOG);
      catalog.sources.staff.columns.department_id = {
        ...catalog.sources.staff.columns.department_id,
        ...(staffDomain && { ordered_values: staffDomain }),
      };
      catalog.sources.leavers.columns.department_id = {
        ...catalog.sources.leavers.columns.department_id,
        ...(leaversDomain && { ordered_values: leaversDomain }),
      };
      const vintage = `${VINTAGE_2}_${++seq}`;
      await publish(vintage, { catalog });
      const card = ok(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: pair,
          clock: "2026-10",
          group_by: [],
        }),
      );
      const option = card.controls?.dimensions.find((d) => d.key === "department_id");
      const fromCard = await service.queries.listCardDimensionValues(admin, {
        run_id: card.run_id,
        column: "department_id",
      });
      const fromGeneral = await service.queries.listDimensionValues(admin, {
        source_ids: ["staff", "leavers"],
        column: "department_id",
      });
      assert.deepEqual(fromCard, fromGeneral);
      assert.equal(option?.groupable, false);
      assert.equal(option?.ordered_values, undefined);
      return { card, ...fromCard };
    };
    const all = ["D10", "D11", "D20", "D21"];
    const shared = ["D10", "D20"];
    for (const [staff, leavers, expected] of [
      [all, ["D20", "D10", "D99"], shared],
      [all, all.toReversed(), all],
      // D11 and D21 are absent from the leavers in this fixture. Only a declared domain limits them.
      [all, undefined, all],
      [undefined, shared, shared],
    ] satisfies [string[] | undefined, string[] | undefined, string[]][]) {
      const { card, values, truncated } = await withDomains(staff, leavers);
      assert.deepEqual(values, expected);
      assert.equal(truncated, false);
      const run = (patch: object) =>
        service.queries.rerunCard(admin, { run_id: card.run_id, ...patch });
      for (const value of values)
        ok(await run({ filters: [{ column: "department_id", op: "eq", value }] }));
      for (const value of ["D11", "D99"].filter((v) => !values.includes(v))) {
        const refused = await run({ filters: [{ column: "department_id", op: "eq", value }] });
        assert.ok(!refused.ok);
        assert.equal(refused.diagnostics[0]?.code, "DOMAIN_VIOLATION");
      }
      assert.equal((await run({ group_by: ["department_id"] })).ok, false);
    }

    const extra = Array.from({ length: MAX_DIMENSION_CANDIDATES + 1 }, (_, i) => `B${i}`);
    const staffWide = ["D10", "D11", "D20", "D21", ...extra];
    const leaversWide = [
      "EXTRA",
      "D20",
      "D10",
      ...extra.slice(0, MAX_DIMENSION_CANDIDATES).toReversed(),
    ];
    const expectedWide = ["D10", "D20", ...extra.slice(0, MAX_DIMENSION_CANDIDATES - 2)];
    const wide = await withDomains(staffWide, leaversWide);
    assert.equal(wide.truncated, true);
    assert.deepEqual(wide.values, expectedWide);

    assert.deepEqual(
      await service.queries.listDimensionValues(admin, {
        source_ids: ["no_such_source"],
        column: "department_id",
      }),
      { column: "department_id", values: [], truncated: false },
    );
    await assert.rejects(
      service.queries.listDimensionValues(admin, { source_ids: [], column: "department_id" }),
      /source_ids/,
    );
    const emptyLookup = await service.catalog.lookupEntities(admin, {
      dimensions: [{ column: "no_such_column" }],
    });
    assert.deepEqual(emptyLookup.found.dimensions?.[0]?.values, []);
  }));

test("枚举值列表遵守字段权限和匿名问卷的样本限制", () =>
  withKernel(async ({ service, publish }) => {
    const catalog = structuredClone(CATALOG);
    const closed = <T extends object>(col: T, ordered_values: string[]) =>
      Object.assign({ ...col }, { ordered_values });
    catalog.sources.staff.columns.perf_rating = closed(catalog.sources.staff.columns.perf_rating, [
      "A",
      "B",
      "C",
    ]);
    catalog.sources.pulse.columns.department_id = closed(
      catalog.sources.pulse.columns.department_id,
      ["D20", "D10", "D21"],
    );
    catalog.sources.pulse.columns.dept_path = closed(catalog.sources.pulse.columns.dept_path, [
      "/1/D10/",
      "/1/D20/",
    ]);
    catalog.sources.leavers.columns.department_id = closed(
      catalog.sources.leavers.columns.department_id,
      ["D10", "D20", "D99"],
    );
    await publish(VINTAGE_2, { catalog });

    // Restricted closed domain is visible to admin and withheld from analystA (both card and general).
    const adminCard = ok(await service.queries.runAlgebraicQuery(admin, query));
    const analystCard = ok(await service.queries.runAlgebraicQuery(analystA, query));
    assert.deepEqual(
      (
        await service.queries.listCardDimensionValues(admin, {
          run_id: adminCard.run_id,
          column: "perf_rating",
        })
      ).values,
      ["A", "B", "C"],
    );
    assert.equal(
      analystCard.controls?.dimensions.some((d) => d.key === "perf_rating"),
      false,
    );
    assert.deepEqual(
      (
        await service.queries.listCardDimensionValues(analystA, {
          run_id: analystCard.run_id,
          column: "perf_rating",
        })
      ).values,
      [],
    );
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(analystA, {
          source_ids: ["staff"],
          column: "perf_rating",
        })
      ).values,
      [],
    );

    // Strict anonymous closed domain keeps k-anonymity + latest wave + declared order (D20 before D10; D21 absent).
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(admin, {
          source_ids: ["pulse"],
          column: "department_id",
        })
      ).values,
      ["D20", "D10"],
    );
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(analystA, {
          source_ids: ["pulse"],
          column: "department_id",
        })
      ).values,
      ["D10"],
    );
    // Non-safe-slice column on strict_anonymous remains closed even with ordered_values.
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(admin, {
          source_ids: ["pulse"],
          column: "dept_path",
        })
      ).values,
      [],
    );
    // Intersecting strict_anonymous closed domain with another closed source keeps only legal common values.
    assert.deepEqual(
      (
        await service.queries.listDimensionValues(admin, {
          source_ids: ["pulse", "leavers"],
          column: "department_id",
        })
      ).values,
      ["D20", "D10"],
    );
  }));

test(
  "Demo 跨来源、离职率与匿名调研卡片的候选筛选值均可执行",
  { skip: !HAS_DEMO_DATA && `missing ${DEMO_DATA_DIR}` },
  () =>
    withDemoService(async ({ service }) => {
      const specs = [
        { metrics: ["active_headcount", "ytd_leavers"], clock: "2026-11", group_by: [] },
        { metrics: ["ytd_total_turnover_rate"], clock: "2026-11" },
        { metrics: ["q12_q01_favorability"], clock: "2026-11" },
      ];
      for (const spec of specs) {
        const card = ok(await service.queries.runAlgebraicQuery(admin, spec));
        const categorical = (card.controls?.dimensions ?? []).filter(
          (d) => d.scalar === "string" || d.scalar === "boolean",
        );
        assert.ok(categorical.length > 0, JSON.stringify(spec));
        for (const dim of categorical) {
          const { values } = await service.queries.listCardDimensionValues(admin, {
            run_id: card.run_id,
            column: dim.key,
          });
          assert.ok(values.length > 0, `${JSON.stringify(spec)} -> ${dim.key}`);
          // Click every value for closed domains and the first value for open dimensions.
          const toClick = dim.ordered_values?.length ? values : values.slice(0, 1);
          for (const value of toClick) {
            ok(
              await service.queries.rerunCard(admin, {
                run_id: card.run_id,
                filters: [{ column: dim.key, op: "eq", value }],
              }),
            );
          }
        }
      }
    }),
);
