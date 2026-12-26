import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { activeGroupBy, agentScope } from "@pa/kernel";
import type { CardResult } from "../src/kernel/inputs.ts";
import { HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import { HEADCOUNT_UNIT, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;
const clock = "2026-11";
function card(result: CardResult) {
  assert.ok(result.ok, JSON.stringify(!result.ok && result.diagnostics));
  return result.payload;
}

test(
  "every Demo measure keeps its top row when the list of metrics is submitted unchanged",
  { skip: !HAS_DEMO_DATA, timeout: 30000 },
  () =>
    withDemoService(async ({ service }) => {
      const { official_views } = await service.catalog.browseCatalog(admin);
      let tested = 0;
      for (const { id: from } of official_views) {
        const overview = card(await service.queries.runAlgebraicQuery(admin, { from, clock }));
        for (const { key } of overview.columns.filter((c) => c.role === "measure")) {
          const first = card(
            await service.queries.runAlgebraicQuery(admin, {
              from,
              clock,
              sort: `-${key}`,
              limit: 1,
            }),
          );
          const repeated = card(
            await service.queries.rerunCard(admin, {
              run_id: first.run_id,
              metrics: first.view_spec.metrics,
            }),
          );
          assert.deepEqual(repeated.view_spec, first.view_spec);
          assert.deepEqual(repeated.rows, first.rows);
          tested++;
        }
      }
      assert.ok(tested >= 35);
    }),
);

test(
  "moving a column keeps the chosen output, wording, ranking and focus",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const presentation = {
        default_view: "chart" as const,
        plot: { kind: "rank" as const, measure: "leaver_count" },
      };
      const first = card(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
          clock,
          sort: "-leaver_count",
          limit: 1,
          presentation,
        }),
      );
      const reordered = first.view_spec.metrics.toReversed();
      const moved = card(
        await service.queries.rerunCard(admin, {
          run_id: first.run_id,
          metrics: reordered.map((m) => m.unit_id),
        }),
      );
      assert.deepEqual(moved.view_spec, { ...first.view_spec, metrics: reordered });
      assert.deepEqual(moved.rows, first.rows);
      assert.equal(moved.rows[0]?.leaver_count?.value, 14);
      const added = card(
        await service.queries.rerunCard(admin, {
          run_id: first.run_id,
          metrics: [...reordered, "avg_age"],
        }),
      );
      assert.notEqual(added.view_spec.id, first.view_spec.id);
      assert.equal(added.view_spec.description, undefined);
      assert.deepEqual(added.view_spec.presentation, presentation);
      assert.deepEqual(added.view_spec.sort, first.view_spec.sort);
    }),
);

test(
  "reopening and editing a ranked run preserves its normalized sort and measure selection",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const single = card(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          group_by: ["organization_name"],
          clock,
          limit: 1,
        }),
      );
      assert.deepEqual(single.view_spec.group_by, ["organization_name"]);
      assert.deepEqual(single.view_spec.sort, [{ column: "active_headcount", direction: "desc" }]);
      const { group_by: singleGroupBy, sort: singleSort } = single.view_spec;
      const reopenedSingle = await service.cards.getCrystalPayload(admin, single.run_id);
      assert.deepEqual(reopenedSingle.view_spec, single.view_spec);
      const savedSingle = await service.views.saveArtifact(admin, { run_id: single.run_id });
      assert.deepEqual(savedSingle.view_spec.group_by, singleGroupBy);
      assert.deepEqual(savedSingle.view_spec.sort, singleSort);
      assert.deepEqual(savedSingle.view_spec.metrics, single.view_spec.metrics);

      // Multi-metric Top N requires an explicit sort so column order never chooses the winners.
      const metrics = ["active_headcount", "monthly_leavers"];
      const unranked = await service.queries.runAlgebraicQuery(admin, { metrics, clock, limit: 1 });
      assert.equal(unranked.ok, false);
      if (!unranked.ok) assert.equal(unranked.diagnostics[0]?.disposition, "ask_user");

      const first = card(
        await service.queries.runAlgebraicQuery(admin, {
          metrics,
          group_by: ["organization_name"],
          clock,
          sort: "-active_headcount",
          limit: 1,
        }),
      );
      assert.deepEqual(first.view_spec.group_by, ["organization_name"]);
      assert.deepEqual(first.view_spec.sort, [{ column: "active_headcount", direction: "desc" }]);
      const { group_by } = first.view_spec;
      const reopened = await service.cards.getCrystalPayload(admin, first.run_id);
      assert.deepEqual(reopened.view_spec, first.view_spec);
      const moved = card(
        await service.queries.rerunCard(admin, {
          run_id: first.run_id,
          metrics: metrics.toReversed(),
        }),
      );
      assert.deepEqual(moved.view_spec.group_by, group_by);
      assert.deepEqual(moved.view_spec.sort, first.view_spec.sort);
      assert.deepEqual(moved.rows, first.rows);
      const saved = await service.views.saveArtifact(admin, { run_id: first.run_id });
      assert.deepEqual(saved.view_spec.group_by, group_by);
      assert.deepEqual(saved.view_spec.sort, first.view_spec.sort);
      assert.deepEqual(saved.view_spec.metrics, first.view_spec.metrics);
    }),
);

test(
  "a missing ranking key or a reassigned alias requires an explicit order or removal of the limit",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const ranked = "ranked";
      const metrics = ["active_headcount", { unit_id: "monthly_leavers", as: ranked }];
      const sort = ["-active_headcount", `-${ranked}`, "+organization_name"];
      const first = card(
        await service.queries.runAlgebraicQuery(admin, {
          metrics,
          clock,
          group_by: ["organization_name"],
          sort,
          limit: 1,
          presentation: { plot: { kind: "rank", measure: ranked } },
        }),
      );
      const edit = (patch: object) =>
        service.queries.rerunCard(admin, { run_id: first.run_id, ...patch });
      const rename = { metrics: ["active_headcount", { unit_id: "monthly_hires", as: ranked }] };
      for (const patch of [
        { metrics: ["active_headcount"] },
        rename,
        { group_by: [] },
        { sort: [] },
      ]) {
        const rejected = await edit(patch);
        assert.ok(!rejected.ok);
        const [d] = rejected.diagnostics;
        assert.equal(d?.code, "PARAM_INVALID");
        assert.match(d!.message + d!.suggestion, /sort.*limit: null/);
        assert.equal(d!.disposition, "ask_user");
        assert.equal(d!.ranking?.limit, 1);
        assert.deepEqual(
          d!.ranking?.removed,
          "sort" in patch ? [] : ["group_by" in patch ? "organization_name" : ranked],
        );
        for (const { key: column } of d!.ranking!.options) {
          const order = [{ column, direction: "asc" }];
          const revised = card(await edit({ ...patch, sort: order }));
          assert.deepEqual(revised.view_spec.sort, order);
          assert.equal(revised.view_spec.limit, 1);
        }
      }
      const all = card(await edit({ ...rename, limit: null }));
      assert.equal(all.view_spec.limit, undefined);
      assert.deepEqual(
        all.view_spec.sort,
        first.view_spec.sort?.filter((s) => s.column !== ranked),
      );
      assert.deepEqual(all.view_spec.presentation, { default_view: "table" });
      const replaced = card(await edit({ ...rename, sort: `-${ranked}` }));
      assert.equal(replaced.rows.length, 1);
      assert.deepEqual(replaced.view_spec.sort, [{ column: ranked, direction: "desc" }]);
      const missing = await edit({ limit: null, sort: "-missing" });
      assert.ok(!missing.ok && missing.diagnostics[0]?.code === "REFERENCE_UNKNOWN");
    }),
);

test(
  "ranking choices name the actual cohorts and are withheld if the edited view is unauthorized",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const reader = { ...PRINCIPALS.analystA, orgScope: admin.orgScope };
      const { run_id } = card(
        await service.queries.runAlgebraicQuery(reader, {
          metrics: ["active_headcount"],
          clock,
          sort: "-active_headcount",
          limit: 1,
        }),
      );
      const metrics = [2024, 2025].map((hire_year) => ({
        unit_id: "hire_cohort_company_retention",
        as: `cohort_${hire_year}`,
        params: { hire_year },
      }));
      const conflict = await service.queries.rerunCard(reader, { run_id, metrics });
      assert.ok(!conflict.ok);
      const options = conflict.diagnostics[0]!.ranking!.options;
      const all = card(await service.queries.rerunCard(reader, { run_id, metrics, limit: null }));
      assert.deepEqual(
        options,
        all.columns.map(({ key, title }) => ({ key, title })),
      );
      for (const year of [2024, 2025])
        assert.ok(options.find((o) => o.key === `cohort_${year}`)?.title.includes(String(year)));
      const denied = await service.queries.rerunCard(reader, {
        run_id,
        metrics: ["year_end_plan_fulfillment"],
      });
      assert.ok(!denied.ok);
      assert.equal(denied.diagnostics[0]!.code, "ACCESS_UNAUTHORIZED");
      assert.ok(denied.diagnostics.every((d) => !d.ranking));
    }),
);

test("adding a metric to a shorthand reference keeps all the original measures", () =>
  withKernel(async ({ service }) => {
    const [base, aggregate] = HEADCOUNT_UNIT.steps;
    const recipe = {
      title: "人数和记录数",
      primary_measure: "people",
      steps: [
        base,
        {
          ...aggregate,
          measures: {
            people: { op: "count_distinct", column: "employee_id", title: "人数" },
            records: { op: "count", title: "记录数" },
          },
        },
      ],
    };
    const first = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [{ inline: recipe }],
        clock,
        sort: "-records",
        limit: 1,
      }),
    );
    const ref = first.view_spec.metrics[0]!;
    assert.equal(ref.measures, "all");
    const moved = card(
      await service.queries.rerunCard(admin, {
        run_id: first.run_id,
        metrics: [HEADCOUNT_UNIT.id, ref.unit_id],
      }),
    );
    assert.deepEqual(
      moved.reading.measures.map((m) => m.key),
      ["headcount", "people", "records"],
    );
    assert.deepEqual(moved.view_spec.metrics[1], ref);
    assert.deepEqual(moved.view_spec.sort, first.view_spec.sort);
  }));

test("fixed grouping follows the metric on edits and on both paths to the official baseline", () =>
  withKernel(async ({ service }) => {
    const [scan, aggregate] = HEADCOUNT_UNIT.steps;
    const derived = await service.metrics.defineMetric(admin, {
      title: "按职级统计人数",
      based_on: { unit_id: HEADCOUNT_UNIT.id },
      steps: [scan, { ...aggregate, by: ["job_level"] }],
    });
    assert.ok(derived.ok);
    const run = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [derived.metric_id],
        clock,
        compare_to: "baseline",
      }),
    );
    assert.equal(run.view_spec.group_by, undefined);
    assert.deepEqual(agentScope(run).group_by, ["job_level"]);
    const opened = await service.queries.compareBaseline(admin, { run_id: run.run_id });
    for (const comparison of [run.comparison, opened.comparison]) {
      assert.ok(comparison);
      assert.equal(comparison.comparable, false);
      assert.match(comparison.note!, /分组维度不同/);
      assert.deepEqual(comparison.deltas, []);
    }
    assert.deepEqual(activeGroupBy(opened.baseline), ["org_name"]);
    const changed = card(
      await service.queries.runAlgebraicQuery(admin, {
        from: run.run_id,
        metrics: [HEADCOUNT_UNIT.id],
      }),
    );
    assert.deepEqual(changed.rows, opened.baseline.rows);
    assert.equal(changed.view_spec.group_by, undefined);
    assert.deepEqual(agentScope(changed).group_by, ["org_name"]);
  }));

test(
  "resubmitting a saved view's implicit or explicit arguments keeps its identity and cache",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const id = "hire_cohort_company_retention";
      const metric = (hire_year: number) => ({ unit_id: id, params: { hire_year } });
      const initial = card(
        await service.queries.runAlgebraicQuery(admin, { metrics: [id], clock }),
      );
      const saved = await service.views.saveArtifact(admin, {
        run_id: initial.run_id,
        title: "入职队列回看",
        description: "跟踪默认入职年份的公司留存情况",
        logic_mode: "follow",
      });
      const query = async (year?: number) =>
        card(
          await service.queries.runAlgebraicQuery(admin, {
            from: saved.id,
            ...(year && { metrics: [metric(year)] }),
          }),
        );
      const original = await query();
      const repeated = await query(2024);
      assert.equal(repeated.run_id, original.run_id);
      assert.deepEqual(repeated.view_spec, original.view_spec);
      assert.equal(repeated.view_spec.title, saved.title);
      assert.equal(repeated.view_spec.description, saved.description);
      assert.equal(repeated.view_spec.metrics[0]!.params, undefined);
      const edit = async (run_id: string, hire_year: number | null) =>
        card(await service.queries.rerunCard(admin, { run_id, params: { hire_year } }));
      assert.deepEqual((await edit(original.run_id, 2024)).view_spec, original.view_spec);
      const changed = await query(2025);
      assert.notEqual(changed.run_id, original.run_id);
      assert.notEqual(changed.view_spec.id, original.view_spec.id);
      assert.notEqual(changed.view_spec.title, original.view_spec.title);
      assert.equal(changed.view_spec.description, undefined);
      assert.deepEqual(changed.view_spec.metrics[0]!.params, { hire_year: 2025 });
      assert.deepEqual((await edit(changed.run_id, 2025)).view_spec, changed.view_spec);
      const reset = await edit(changed.run_id, null);
      assert.equal(reset.view_spec.metrics[0]!.params, undefined);
      assert.deepEqual(reset.rows, original.rows);
      assert.equal(reset.view_spec.title, saved.title);
      assert.equal(reset.view_spec.description, saved.description);
      const other = card(
        await service.queries.rerunCard(admin, {
          run_id: changed.run_id,
          params: { hire_year: null },
          clock: "2026-09",
        }),
      );
      assert.notEqual(other.view_spec.title, saved.title);
      assert.equal(other.view_spec.description, undefined);
      const hireYear = Object.values(reset.reading.uses)[0]!.bound_args.hire_year!;
      assert.equal(hireYear.has_default, true);
      assert.equal(hireYear.value, 2024);
    }),
);

test("adopting a fixed metric's new version cannot change a companion's chosen grouping", () =>
  withKernel(async ({ service, dir, publish }) => {
    const [scan, aggregate] = HEADCOUNT_UNIT.steps;
    const companion = await service.metrics.defineMetric(admin, {
      title: "可分组人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["job_level"] }],
      steps: [scan, { ...aggregate, by: ["param(group_by)"] }],
    });
    assert.ok(companion.ok);
    const current = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [HEADCOUNT_UNIT.id, { unit_id: companion.metric_id, as: "other" }],
        group_by: ["org_name"],
        clock,
      }),
    );
    const saved = await service.views.saveArtifact(admin, {
      run_id: current.run_id,
      logic_mode: "pinned",
    });
    await writeFile(
      join(dir, "package", "units", "headcount_by_org_v2.json"),
      JSON.stringify({
        ...HEADCOUNT_UNIT,
        version: "2",
        assertions: [],
        steps: [scan, { ...aggregate, by: ["department_id"] }],
      }),
    );
    await publish(VINTAGE_2);
    const latest = await service.queries.runArtifactCard(admin, {
      artifact_id: saved.id,
      logic_override: "latest",
    });
    assert.ok(!latest.ok, JSON.stringify(latest.ok && latest.payload.view_spec));
    assert.match(latest.diagnostics[0]!.message, /department_id/);
    const pinned = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
    assert.deepEqual(pinned.view_spec.group_by, ["org_name"]);
  }));

test(
  "both spellings of a metric preserve each official view's calls, labels and rows, and legacy id alias is rejected",
  { skip: !HAS_DEMO_DATA, timeout: 30000 },
  () =>
    withDemoService(async ({ service }) => {
      const { official_views } = await service.catalog.browseCatalog(admin);
      for (const { id: from } of official_views) {
        const source = card(await service.queries.runAlgebraicQuery(admin, { from, clock }));
        const ids = source.view_spec.metrics.map((m) => m.unit_id);
        for (const metrics of [ids, ids.map((unit_id) => ({ unit_id }))]) {
          const edited = card(
            await service.queries.rerunCard(admin, { run_id: source.run_id, metrics }),
          );
          assert.deepEqual(edited.view_spec, source.view_spec, from);
          assert.deepEqual(edited.rows, source.rows, from);
        }
        await assert.rejects(
          service.queries.rerunCard(admin, {
            run_id: source.run_id,
            metrics: ids.map((id) => ({ id })),
          }),
        );
      }
    }),
);

test(
  "an edit keeps one cohort, requires a choice between aliases and can request a fresh cohort",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const unit_id = "hire_cohort_company_retention";
      const cohort = { unit_id, as: "recent", params: { hire_year: 2025 } };
      const query = (metrics: unknown[], from?: string) =>
        service.queries.runAlgebraicQuery(admin, { from, clock, metrics, group_by: [] });
      const source = card(await query([cohort]));
      for (const ref of [unit_id, { unit_id }, { unit_id, params: {} }]) {
        const repeated = card(await query([ref], source.run_id));
        assert.deepEqual(repeated.view_spec, source.view_spec);
        assert.deepEqual(repeated.rows, source.rows);
      }
      const both = card(await query([unit_id, { unit_id, as: "other" }], source.run_id));
      assert.equal(both.view_spec.metrics[1]!.params, undefined);
      assert.notEqual(both.rows[0]!.other!.value, both.rows[0]!.recent!.value);
      for (const ref of [unit_id, { unit_id }]) {
        const ambiguous = await query([ref], both.run_id);
        assert.ok(!ambiguous.ok);
        assert.equal(ambiguous.diagnostics[0]!.disposition, "ask_user");
        assert.match(ambiguous.diagnostics[0]!.message, /recent.*other/);
      }
      const chosen = card(await query([{ unit_id, as: "recent" }], both.run_id));
      assert.deepEqual(chosen.rows, source.rows);
      const unnamed = card(await query([cohort, unit_id]));
      const exact = card(await query([unit_id], unnamed.run_id));
      assert.equal(exact.view_spec.metrics[0]!.as, undefined);
      assert.equal(exact.view_spec.metrics[0]!.params, undefined);
    }),
);

test("定格最新和滚动近三月的视图按重放后的时点恢复，换期不恢复", { skip: !HAS_DEMO_DATA }, () =>
  withDemoService(async ({ service }) => {
    const metrics = ["hire_cohort_company_retention"];
    const period = { kind: "range", from: "2026-08", to: "2026-10", grain: "month" };
    for (const [clock, pins] of [
      ["latest", {}],
      [
        period,
        {
          logic_mode: "follow",
          vintage_mode: "latest",
          clock_mode: "relative",
          relative_clock: { kind: "trailing", count: 3, unit: "month" },
        },
      ],
    ] as const) {
      const run = card(
        await service.queries.runAlgebraicQuery(admin, { metrics, group_by: [], clock }),
      );
      const saved = await service.views.saveArtifact(admin, {
        run_id: run.run_id,
        title: "入职队列回看",
        description: "跟踪默认入职年份",
        ...pins,
      });
      const opened = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
      assert.equal(opened.title, saved.title);
      assert.equal(opened.description, "跟踪默认入职年份");
      const trial = async (clock: unknown) =>
        card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id, clock }));
      assert.equal((await trial(opened.clock)).run_id, opened.run_id);
      const shifted = await trial("2026-09");
      assert.notEqual(shifted.title, saved.title);
      assert.equal(shifted.description, undefined);
      const back = card(
        await service.queries.rerunCard(admin, {
          run_id: shifted.run_id,
          clock: opened.clock,
        }),
      );
      assert.equal(back.run_id, opened.run_id);
      assert.notDeepEqual(opened.clock, run.clock);
      assert.equal(opened.clock.kind, clock === "latest" ? "point" : "series");
      const changed = card(
        await service.queries.rerunCard(admin, {
          run_id: opened.run_id,
          params: { hire_year: 2025 },
        }),
      );
      assert.notEqual(changed.title, saved.title);
      assert.equal(changed.description, undefined);
      const reset = { run_id: changed.run_id, params: { hire_year: null } };
      const other = card(await service.queries.rerunCard(admin, { ...reset, clock: "2026-09" }));
      assert.notEqual(other.title, saved.title);
      assert.equal(other.description, undefined);
      const restored = card(await service.queries.rerunCard(admin, reset));
      assert.deepEqual(restored.view_spec, opened.view_spec);
      assert.equal(restored.run_id, opened.run_id);
    }
  }),
);

test("清空视图的部门条件会解除命名，仅在仍能读取同一来源时恢复", { skip: !HAS_DEMO_DATA }, () =>
  withDemoService(async ({ service }) => {
    const org_scope = [{ kind: "scoped", department_ids: ["finance"] }];
    const run = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["active_headcount"],
        clock,
        org_scope,
        group_by: [],
      }),
    );
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
      title: "财务在职人数",
      description: "仅财务",
    });
    const opened = card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id }));
    const rerun = async (run_id: string, scope: typeof org_scope | null) =>
      card(await service.queries.rerunCard(admin, { run_id, org_scope: scope }));
    const all = await rerun(opened.run_id, null);
    assert.equal(all.title, "在职人数");
    assert.equal(all.description, undefined);
    assert.notEqual(all.view_spec.id, opened.view_spec.id);
    assert.notDeepEqual(all.rows, opened.rows);
    assert.deepEqual((await rerun(all.run_id, org_scope)).view_spec, opened.view_spec);
    await service.views.archiveArtifact(admin, saved.id);
    const orphan = await rerun(all.run_id, org_scope);
    assert.equal(orphan.title, "在职人数");
    assert.equal(orphan.description, undefined);
    assert.deepEqual(orphan.rows, opened.rows);
  }),
);

test("看板重复叠加同一组部门时保留视图名称，不受部门选择顺序影响", () =>
  withKernel(async ({ service }) => {
    const scope = (...department_ids: string[]) => [{ kind: "scoped" as const, department_ids }];
    const run = card(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [HEADCOUNT_UNIT.id],
        clock,
        org_scope: scope("D11", "D20"),
      }),
    );
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
      title: "两部门在职人数",
      description: "D11 与 D20",
    });
    const replay = async (...ids: string[]) =>
      card(
        await service.queries.runArtifactCard(
          admin,
          { artifact_id: saved.id },
          { org_scope: scope(...ids) },
        ),
      );
    const equivalent = await replay("D20", "D11");
    assert.equal(equivalent.title, saved.title);
    assert.equal(equivalent.description, "D11 与 D20");
    const narrower = await replay("D11");
    assert.equal(narrower.title, HEADCOUNT_UNIT.title);
    assert.equal(narrower.description, undefined);
  }));

test("v7 grouping round-trips through storage, reopen, recomputation and saved views", () =>
  withKernel(async ({ service, db }) => {
    const [scan, aggregate] = HEADCOUNT_UNIT.steps;
    const optional = await service.metrics.defineMetric(admin, {
      title: "可选分组人数",
      params: [{ name: "group_by", type: "dimensions", title: "分组", default: ["org_name"] }],
      steps: [scan, { ...aggregate, by: ["param(group_by)"] }],
    });
    assert.ok(optional.ok);
    const total = await service.metrics.defineMetric(admin, {
      title: "固定总人数",
      steps: [scan, { ...aggregate, by: [] }],
    });
    assert.ok(total.ok);
    for (const [id, group_by, normalized, axes] of [
      [HEADCOUNT_UNIT.id, undefined, undefined, ["org_name"]],
      [HEADCOUNT_UNIT.id, ["org_name"], undefined, ["org_name"]],
      [total.metric_id, [], undefined, []],
      [optional.metric_id, undefined, [], []],
      [optional.metric_id, [], [], []],
      [optional.metric_id, ["job_level"], ["job_level"], ["job_level"]],
    ] as const) {
      const first = card(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: [id],
          clock,
          ...(group_by && { group_by }),
        }),
      );
      const { run_id } = first;
      const row = db
        .prepare("SELECT format_version,view_spec_json FROM kernel_run WHERE id=?")
        .get(run_id) as { format_version: number; view_spec_json: string };
      assert.equal(row.format_version, 7);
      assert.deepEqual(JSON.parse(row.view_spec_json).group_by, normalized);
      const saved = await service.views.saveArtifact(admin, { run_id });
      assert.deepEqual(saved.view_spec.group_by, normalized);
      for (const payload of [
        first,
        await service.cards.getCrystalPayload(admin, run_id),
        card(await service.queries.rerunCard(admin, { run_id })),
        card(await service.queries.runArtifactCard(admin, { artifact_id: saved.id })),
      ]) {
        assert.deepEqual(payload.view_spec.group_by, normalized);
        assert.deepEqual(activeGroupBy(payload), axes);
        assert.deepEqual(payload.rows, first.rows);
      }
    }
    const { run_id } = card(
      await service.queries.runAlgebraicQuery(admin, { metrics: [optional.metric_id], clock }),
    );
    db.prepare("UPDATE kernel_run SET format_version=6 WHERE id=?").run(run_id);
    await assert.rejects(service.cards.getCrystalPayload(admin, run_id), /不存在或已过期/);
  }));
