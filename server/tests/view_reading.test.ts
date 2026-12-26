import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agentHandoff,
  agentHandoffPrompt,
  comparisonGaps,
  formatMeasureValue,
  observationExclusions,
  resultContext,
  type CrystalBoxPayload,
} from "@pa/kernel";
import { formatQueryForAgent, formatAttributionForAgent } from "../src/kernel/agent_format.ts";
import { projectResultTable } from "../src/kernel/result_table.ts";
import { attributionSummary, comparisonSummary } from "../src/kernel/brief_board.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { DEMO_PACK_IDS, HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import { PRINCIPALS } from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;
const demo = { skip: !HAS_DEMO_DATA };
const query = async (service: KernelService, input: object) => {
  const result = await service.queries.runAlgebraicQuery(admin, { clock: "2026-11", ...input });
  assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result.payload;
};

const cohort = (hire_year: number, as?: string) => ({
  unit_id: "hire_cohort_company_retention",
  params: { hire_year },
  ...(as && { as }),
});

test("入职批次对照按两侧实参解释，重开、切片与历史对照一致", demo, () =>
  withDemoService(async ({ service, db }) => {
    const slice = (year: number) => ({ metrics: [cohort(year)], group_by: [] });
    const reference = await query(service, slice(2024));
    const historical = await query(service, { ...slice(2025), compare_to: reference.run_id });
    const peer = await query(service, { ...slice(2025), compare_to: { metrics: [cohort(2024)] } });
    const reverse = await query(service, { ...slice(2024), compare_to: historical.run_id });
    // Earlier versions stored the alignment itself. Reopening must ignore those stale projections.
    const legacy = JSON.stringify({
      ...historical.comparison,
      current_label: "当前",
      reference_label: "对照",
      deltas: [],
    });
    db.prepare("UPDATE kernel_run_comparison SET comparison_json = ? WHERE id = ?").run(
      legacy,
      historical.run_id,
    );
    const opened = await service.cards.getCrystalPayload(admin, historical.run_id);
    const retained = db
      .prepare("SELECT comparison_json FROM kernel_run_comparison WHERE id = ?")
      .get(historical.run_id) as { comparison_json: string };
    assert.equal(retained.comparison_json, legacy);
    const focused = await query(service, {
      metrics: [cohort(2024, "older")],
      group_by: [],
      compare_to: { metrics: [cohort(2025, "newer")] },
    });
    for (const card of [
      reverse,
      focused,
      await service.cards.getCrystalPayload(admin, reverse.run_id),
    ]) {
      const [gate] = card.comparison!.reference_exclusions!;
      const { current, reference } = card.comparison!.measure_pairs[0]!;
      assert.deepEqual(gate!.columns, [reference.key]);
      assert.equal(current.key, card.columns.find((c) => c.role === "measure")!.key);
      assert.deepEqual(observationExclusions(card, current.key, "reference"), [gate!]);
      assert.deepEqual(observationExclusions(card, "unpaired", "reference"), []);
      assert.deepEqual(gate!.excluded, [{ clock_label: "2026-11", count: 36 }]);
      assert.ok(!("node_id" in gate!));
      assert.deepEqual(formatQueryForAgent(card).comparison!.reference_exclusions, [gate]);
      assert.ok(!card.run_facts.gates.some((g) => g.kind === "censored"));
    }
    assert.equal(historical.comparison!.reference_exclusions, undefined);
    await query(service, { from: reverse.run_id, clock: undefined });
    await service.queries.exportCsv(admin, { run_id: reverse.run_id });
    const log = db
      .prepare("SELECT action, censored_count FROM kernel_audit_log WHERE run_id=? ORDER BY rowid")
      .all(reverse.run_id) as { action: string; censored_count: number }[];
    assert.deepEqual(
      log.map((row) => [row.action, row.censored_count]),
      [
        ["query", 1],
        ["query", 1],
        ["export_csv", 1],
      ],
    );
    for (const card of [historical, peer, opened]) {
      const comparison = card.comparison!;
      assert.equal(comparison.current_label, "入职年份=2025");
      assert.equal(comparison.reference_label, "入职年份=2024");
      const titles = projectResultTable(card).columns.map((c) => c.title);
      assert.match(titles[0]!, /2025/);
      assert.match(titles[1]!, /2024/);
      assert.equal(titles[1]!.match(/2024/g)?.length, 1);
      assert.equal(comparison.comparable, true);
      assert.equal(comparison.deltas.length, 1);
      assert.equal(comparison.deltas[0]!.diff, -reverse.comparison!.deltas[0]!.diff);
      assert.equal(reverse.comparison!.current_label, comparison.reference_label);
      assert.equal(reverse.comparison!.reference_label, comparison.current_label);
    }
    const reordered = await query(service, {
      group_by: [],
      metrics: [cohort(2025, "newer"), cohort(2024, "older")],
    });
    const against = await query(service, {
      group_by: [],
      metrics: [cohort(2024, "older"), cohort(2025, "newer")],
      compare_to: reordered.run_id,
    });
    assert.equal(against.comparison?.deltas.length, 2);
    assert.ok(against.comparison?.deltas.every((d) => d.diff === 0));
    assert.doesNotMatch(against.comparison!.current_label, /入职年份=/);
  }),
);

test("同名列交换入职年份，列名与观察期跟随各侧，差值为空仍可辨认两侧", demo, () =>
  withDemoService(async ({ service }) => {
    const slice = (clock: string, a: number, b: number) => ({
      clock,
      group_by: [],
      metrics: [cohort(a, "cohort_a"), cohort(b, "cohort_b")],
    });
    for (const clock of ["2026-11", "2025-11"]) {
      const older = slice(clock, 2024, 2025);
      const newer = slice(clock, 2025, 2024);
      const reference = await query(service, newer);
      const card = await query(service, { ...older, compare_to: reference.run_id });
      const reverse = await query(service, { ...newer, compare_to: card.run_id });
      const expected = card.columns.map(({ key, title }, i) => ({
        current: { key, title },
        reference: { key, title: reference.columns[i]!.title },
      }));
      assert.match(expected[0]!.current.title, /2024/);
      assert.match(expected[0]!.reference.title, /2025/);
      assert.deepEqual(
        reverse.comparison!.measure_pairs,
        expected.map(({ current, reference }) => ({ current: reference, reference: current })),
      );
      assert.equal(card.comparison!.deltas.length, clock === "2026-11" ? 2 : 0);
      assert.equal(card.comparison!.current_label.match(/入职年份/g)?.length, 2);
      assert.deepEqual(
        card.comparison!.deltas.map((d) => d.diff),
        reverse.comparison!.deltas.map((d) => -d.diff),
      );
      for (const result of [card, await service.cards.getCrystalPayload(admin, card.run_id)]) {
        assert.deepEqual(result.comparison!.measure_pairs, expected);
        assert.deepEqual(result.comparison!.reference_exclusions, observationExclusions(reference));
        const model = formatQueryForAgent(result);
        assert.deepEqual(model.comparison!.measure_pairs, expected);
        const projected = projectResultTable(result);
        assert.deepEqual(
          projected.columns.filter((c) => c.key.endsWith("__reference")).map((c) => c.title),
          expected.map(({ reference }) => `${reference.title}（对照）`),
        );
        assert.deepEqual(
          model.columns.map((c) => c.title),
          projected.columns.map((c) => c.title),
        );
      }
      const exported = await service.queries.exportCsv(admin, { run_id: card.run_id });
      const header = exported.content.split("\r\n")[0]!;
      assert.ok(header.includes(`${expected[0]!.reference.title}（对照）`));
    }
  }),
);

test("一侧只有一次留存率调用，和在职人数同表对比时仍能区分两侧年份", demo, () =>
  withDemoService(async ({ service }) => {
    const slice = (year: number) => ({
      metrics: [cohort(year, "cohort"), "active_headcount"],
      group_by: [],
    });
    const reference = await query(service, slice(2024));
    const card = await query(service, { ...slice(2025), compare_to: reference.run_id });
    const before = card.columns[0]!.title;
    assert.equal(reference.columns[0]!.title, before);
    const table = projectResultTable(card);
    const pair = card.comparison!.measure_pairs[0]!;
    assert.match(pair.current.title, /2025/);
    assert.match(pair.reference.title, /2024/);
    assert.equal(table.columns[0]!.title, pair.current.title);
    assert.ok(
      table.columns
        .find((c) => c.key === "cohort__reference")!
        .title.includes(pair.reference.title),
    );
    assert.equal(card.columns[0]!.title, before);
    assert.deepEqual(formatQueryForAgent(card).columns, table.columns);
  }),
);

test("同一张表中的未配对指标会列出两侧名称，不计为一侧缺值或缺行", demo, () =>
  withDemoService(async ({ service }) => {
    const slice = (unit_id: string) => ({
      metrics: ["active_headcount", { unit_id, as: "events" }],
      group_by: [],
    });
    const reference = await query(service, slice("monthly_hires"));
    const card = await query(service, {
      ...slice("monthly_leavers"),
      compare_to: reference.run_id,
    });
    const c = card.comparison!;
    assert.equal(c.comparable, true);
    assert.deepEqual(
      c.measure_pairs.map((p) => p.current.key),
      ["active_headcount"],
    );
    assert.deepEqual(c.unpaired_measures, {
      current: [card.columns[1]!.title],
      reference: [reference.columns[1]!.title],
    });
    assert.equal(c.current_label, "当前");
    assert.equal(c.reference_label, "对照");
    const paired = projectResultTable(card).columns.find(
      (c) => c.key === "active_headcount__reference",
    );
    assert.equal(paired?.title, "在职人数（对照）");
    assert.equal(c.unpaired_value_count, undefined);
    assert.match(comparisonGaps(c)!, /离职.*入职.*未配对/);
    const model = formatQueryForAgent(card);
    assert.deepEqual(model.comparison!.unpaired_measures, c.unpaired_measures);
    assert.equal(model.comparison!.coverage_note, comparisonGaps(c));
    assert.ok(!model.columns.some((c) => c.key === "events__reference"));
  }),
);

test("两次运行复用同一个列名不会把入职和离职当成同一指标", demo, () =>
  withDemoService(async ({ service }) => {
    const select = (unit_id: string) => ({ metrics: [{ unit_id, as: "count" }], group_by: [] });
    const hires = await query(service, select("monthly_hires"));
    const leavers = await query(service, {
      ...select("monthly_leavers"),
      compare_to: hires.run_id,
    });
    for (const card of [leavers, await service.cards.getCrystalPayload(admin, leavers.run_id)]) {
      assert.equal(card.comparison?.comparable, false);
      assert.deepEqual(card.comparison?.deltas, []);
      assert.match(card.comparison!.current_label, /离职/);
      assert.match(card.comparison!.reference_label, /入职/);
    }
  }),
);

test("失去对照侧的编制权限后，当前侧可读，重开、导出和模型检查均不泄露对照列名", demo, () =>
  withDemoService(async ({ service }) => {
    const group_by = ["organization_name"];
    const current = { metrics: ["active_headcount"], group_by };
    const plain = await query(service, current);
    const reference = await query(service, {
      metrics: [...current.metrics, "planned_headcount"],
      group_by,
    });
    const card = await query(service, { ...current, compare_to: reference.run_id });
    assert.deepEqual(card.comparison?.unpaired_measures?.reference, ["计划编制"]);
    const { run_id } = card;
    const revoked = { ...admin, role: "user" as const, packIds: [DEMO_PACK_IDS.coreHr] };
    await service.cards.getCrystalPayload(revoked, plain.run_id);
    for (const read of [
      () => service.cards.getCrystalPayload(revoked, run_id),
      () => service.queries.exportCsv(revoked, { run_id }),
      () => service.catalog.inspectCatalog(revoked, { inspect: { run_id } }),
    ]) {
      await assert.rejects(read(), (error: unknown) => {
        assert.ok(error instanceof Error && "code" in error && error.code === "FORBIDDEN");
        assert.doesNotMatch(error.message, /计划编制|planned_headcount/);
        return true;
      });
    }
  }),
);

test("排名范围与跨列说明随结果交给模型，保存的文字在目录和重开时一致", demo, () =>
  withDemoService(async ({ service }) => {
    const from = "monthly_workforce_flow";
    const official = await query(service, { from, clock: undefined });
    const description = official.view_spec.description!;
    assert.match(description, /其他离职/);
    const ranked = await query(service, { from, sort: "-leaver_count", limit: 1 });
    assert.equal(ranked.description, undefined);
    const ranking = await service.views.saveArtifact(admin, {
      run_id: ranked.run_id,
      title: "离职人数排名",
      description,
    });
    const card = await query(service, { from: ranking.id });
    const run_id = card.run_id;
    const inspected = (await service.catalog.inspectCatalog(admin, { inspect: { run_id } }))
      .run as Record<string, unknown>;
    const model = formatQueryForAgent(card);
    const handoff = agentHandoff(card);
    const prompt = agentHandoffPrompt(handoff);
    assert.match(prompt, /leaver_count/);
    assert.match(prompt, /取前 1 项/);
    assert.ok(prompt.includes(description));
    for (const result of [inspected, model, handoff]) {
      assert.deepEqual(result.group_by, ["organization_name"]);
      assert.deepEqual(result.sort, [{ column: "leaver_count", direction: "desc" }]);
      assert.equal(result.limit, 1);
      assert.equal(result.description, description);
      assert.ok(!("assertions" in result));
    }
    assert.equal(model.truncated, false);
    assert.equal("rows" in inspected, false);
    const same = (payload: CrystalBoxPayload, title: string, words?: string) => {
      assert.equal(payload.title, title);
      assert.equal(payload.description, words);
      assert.deepEqual(payload.rows, card.rows);
      assert.deepEqual(payload.view_spec.sort, card.view_spec.sort);
    };
    for (const [title, words] of [
      ["流动概览", undefined],
      ["按离职人数排名", "离职总数含其他离职"],
      ["自选排名", ""],
    ] as const) {
      const saved = await service.views.saveArtifact(admin, { run_id, title, description: words });
      const expected = words === undefined ? description : words || undefined;
      assert.equal(saved.title, title);
      assert.equal(saved.description, expected);
      const replay = await service.queries.runArtifactCard(admin, { artifact_id: saved.id });
      assert.ok(replay.ok);
      same(replay.payload, title, expected);
      same(await query(service, { from: saved.id }), title, expected);
    }
    same(await service.cards.getCrystalPayload(admin, run_id), card.title, description);
  }),
);

test("单指标的简介只属于指标，不能回填为一段已清空的视图说明", demo, () =>
  withDemoService(async ({ service }) => {
    const source = await query(service, { metrics: ["active_headcount"] });
    const named = await service.views.saveArtifact(admin, {
      run_id: source.run_id,
      title: "组织规模",
      description: "按月末组织查看",
    });
    const opened = await query(service, { from: named.id });
    assert.equal(opened.description, named.description);
    for (const card of [source, opened]) {
      const saved = await service.views.saveArtifact(admin, {
        run_id: card.run_id,
        description: "  ",
      });
      const replay = await query(service, { from: saved.id });
      for (const item of [saved, replay]) {
        assert.equal(item.description, undefined);
        assert.equal(item.view_spec.description, undefined);
      }
    }
    assert.equal((await query(service, { from: named.id })).description, named.description);
  }),
);

test("对照只取榜首时说明排序和未配对的行，不把其他组织称作新增", demo, () =>
  withDemoService(async ({ service }) => {
    const all = { metrics: ["monthly_leavers"], group_by: ["organization_name"] };
    const top = await query(service, { ...all, sort: "-leaver_count", limit: 1 });
    const full = await query(service, { ...all, compare_to: top.run_id });
    for (const card of [full, await service.cards.getCrystalPayload(admin, full.run_id)]) {
      const c = card.comparison!;
      assert.equal(c.current_label, "不限条数");
      assert.match(c.reference_label, /离职人数降序.*前 1 项/);
      assert.equal(c.deltas.length, 1);
      assert.equal(c.unmatched_limited_count, 2);
      assert.equal(c.unmatched_current_count, undefined);
      const inspected = (
        await service.catalog.inspectCatalog(admin, { inspect: { run_id: card.run_id } })
      ).run;
      const answer = formatQueryForAgent(card).comparison!;
      assert.deepEqual((inspected as { comparison: unknown }).comparison, answer);
      assert.equal(answer.unmatched_limited_count, 2);
      assert.match(answer.coverage_note!, /2 项.*排名范围/);
    }
  }),
);

test("组织范围随比较、归因和 CSV 离开原卡片，归因解释全体而非前 N 项", demo, () =>
  withDemoService(async ({ service }) => {
    const metrics = ["active_headcount"];
    for (const name of ["产品与技术事业部", "客户解决方案事业部"]) {
      const filters = [{ column: "organization_name", value: name }];
      const card = await query(service, { metrics, filters, group_by: [], compare_to: "mom" });
      const match = new RegExp(name);
      assert.match(comparisonSummary(card, card.comparison!), match);
      const exported = await service.queries.exportCsv(admin, { run_id: card.run_id });
      assert.match(exported.content.split("\r\n")[0]!, match);
      assert.match(exported.filename, /2026-11/);
      const split = await service.attributions.explain(admin, {
        run_id: card.run_id,
        dimensions: ["department_name"],
      });
      assert.match(attributionSummary(split), match);
      const reopened = await service.cards.openAttribution(admin, split.run_id);
      assert.deepEqual(reopened.scope, split.scope);
      assert.match(formatAttributionForAgent(reopened).scope!.join(" "), match);
    }
    const ranked = await query(service, {
      metrics,
      group_by: ["organization_name"],
      sort: "-active_headcount",
      limit: 1,
    });
    const all = await service.attributions.explain(admin, {
      run_id: ranked.run_id,
      dimensions: ["department_name"],
    });
    assert.equal(all.current_total, ranked.overall_row!.active_headcount!.value);
    assert.doesNotMatch(attributionSummary(all), /前 1 项/);
  }),
);

test("默认与手动设置的入职年份在 CSV 上完全相同，每列只解释自身", demo, () =>
  withDemoService(async ({ service }) => {
    const local = ["hire_cohort_company_retention", "new_hire_90d_attrition"];
    const plain = await query(service, { metrics: local, group_by: [] });
    const set = await query(service, {
      metrics: local.map((unit_id, i) => ({ unit_id, params: { hire_year: 2024 + i } })),
      group_by: [],
    });
    const titles = (payload: CrystalBoxPayload) =>
      projectResultTable(payload).columns.map((c) => c.title);
    assert.deepEqual(titles(plain), titles(set));
    const [retention, attrition] = titles(plain);
    assert.match(retention!, /2024/);
    assert.doesNotMatch(retention!, /2025/);
    assert.match(attrition!, /2025/);
    assert.doesNotMatch(attrition!, /2024/);
  }),
);

test("临时指标的分母是部门数时保留原值，声明人均单位后不改变计算", demo, () =>
  withDemoService(async ({ service }) => {
    const run = (value_unit?: { symbol: string }) =>
      query(service, {
        metrics: [
          {
            inline: {
              title: "部门平均人数",
              steps: [
                { id: "people", op: "scan", source: "employee_snapshot", time: "at(clock)" },
                {
                  id: "counts",
                  op: "aggregate",
                  from: "people",
                  by: [],
                  measures: {
                    employees: { op: "count_distinct", column: "employee_id", title: "在职人数" },
                    departments: {
                      op: "count_distinct",
                      column: "department_name",
                      title: "部门数",
                    },
                  },
                },
                {
                  id: "computed",
                  op: "derive",
                  from: "counts",
                  cols: {
                    average: {
                      expr: "safe_div(employees, departments)",
                      title: "部门平均人数",
                      value_unit,
                    },
                  },
                },
                { id: "result", op: "select", from: "computed", cols: ["average"] },
              ],
            },
          },
        ],
      });
    const draft = await run();
    const typed = await run({ symbol: "人/部门" });
    const column = draft.columns[0]!;
    assert.equal(column.quantity, "rate");
    assert.equal(column.value_unit, "number");
    assert.equal(formatMeasureValue(draft.rows[0]!.average!.value, column), "187.17");
    assert.deepEqual(typed.rows, draft.rows);
    assert.deepEqual(typed.columns[0]!.value_unit, { symbol: "人/部门" });
  }),
);

test("部门范围只投影当前可见的选项，读表、导出、对比、归因和重开一致", demo, () =>
  withDemoService(async ({ service, db }) => {
    const scope = (department: string) => [{ kind: "scoped", department_ids: [department] }];
    const org_scope = scope("finance");
    const inputs = { metrics: ["active_headcount"], group_by: [], org_scope };
    const card = await query(service, {
      ...inputs,
      compare_to: { org_scope: scope("operations") },
    });
    const exported = await service.queries.exportCsv(admin, { run_id: card.run_id });
    const header = exported.content.split("\r\n")[0]!;
    assert.match(header, /财务/);
    assert.doesNotMatch(header, /finance|operations/);
    for (const result of [card, await service.cards.getCrystalPayload(admin, card.run_id)]) {
      assert.deepEqual(result.view_spec.org_scope, org_scope);
      assert.deepEqual(result.department_labels, { finance: "财务" });
      assert.equal(resultContext(result).org, "组织范围：财务");
      assert.match(result.comparison!.current_label, /财务/);
      assert.match(result.comparison!.reference_label, /运营/);
      assert.match(comparisonSummary(result, result.comparison!), /组织范围：财务/);
      assert.match(formatQueryForAgent(result).columns[0]!.title, /组织范围：财务/);
      assert.match(agentHandoffPrompt(agentHandoff(result)), /财务/);
    }
    const split = await service.attributions.explain(admin, {
      run_id: card.run_id,
      dimensions: ["job_family_name"],
    });
    const stored = db
      .prepare("SELECT attribution_json FROM kernel_attribution WHERE id = ?")
      .get(split.run_id) as { attribution_json: string };
    assert.doesNotMatch(stored.attribution_json, /"current_label"|"reference_label"|"scope"/);
    for (const read of [split, await service.cards.openAttribution(admin, split.run_id)]) {
      assert.match(read.scope!.join(" "), /组织范围：财务/);
      assert.match(read.current_label, /财务/);
      assert.match(read.reference_label!, /运营/);
      assert.match(attributionSummary(read), /组织范围：财务/);
    }
    const run = await query(service, inputs);
    const saved = await service.views.saveArtifact(admin, {
      run_id: run.run_id,
      visibility: "shared",
    });
    const reader = {
      ...PRINCIPALS.analystA,
      orgScope: { kind: "scoped" as const, department_ids: ["engineering"] },
    };
    const outside = await service.queries.runArtifactCard(reader, { artifact_id: saved.id });
    assert.ok(outside.ok);
    assert.deepEqual(outside.payload.view_spec.org_scope, org_scope);
    assert.deepEqual(outside.payload.rows, []);
    const hidden = await service.cards.getCrystalPayload(reader, outside.payload.run_id);
    assert.equal(resultContext(hidden).org, "组织范围：部门名称不可用");
    assert.doesNotMatch(JSON.stringify(hidden), /财务/);
  }),
);
