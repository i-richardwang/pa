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
import { filteredHeadcount, HEADCOUNT_UNIT, PRINCIPALS, withKernel } from "./kernel_fixture.ts";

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
        metrics: [{ id: metric.metric_id, version: metric.version }],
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
    const next = ok(await service.queries.rerunCard(admin, { run_id: against.run_id, limit: 1 }));
    assert.equal(next.comparison, undefined);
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
        metrics: [{ id: survey.metric_id, version: survey.version }],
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
    assert.ok(context.dimensions.every((d) => d.groupable && d.scalar === "string"));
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
