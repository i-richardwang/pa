import assert from "node:assert/strict";
import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { CrystalBoxPayload } from "@pa/kernel";
import { PresentationInputSchema, resolvePresentation } from "@pa/kernel/protocol";
import { formatQueryForAgent } from "../src/kernel/agent_format.ts";
import { describeError } from "../src/core/contracts.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { writeBriefBoard } from "../src/kernel/brief_board.ts";
import { KernelRequestError } from "../src/kernel/errors.ts";
import { KernelStore } from "../src/kernel/store.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import {
  agentFor,
  call,
  converse,
  lastToolResult,
  ofType,
  REVOKE_RUN,
  runIdFrom,
  say,
  scripted,
  sessionOf,
} from "./agent_fixture.ts";
import { demoTest, HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import {
  CATALOG,
  certifyDefinition,
  HEADCOUNT_UNIT,
  ORG_A_OCTOBER,
  PRINCIPALS,
  VINTAGE_1,
  VINTAGE_2,
  withKernel,
} from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;

function okPayload(result: { ok: boolean; payload?: CrystalBoxPayload }): CrystalBoxPayload {
  assert.ok(result.ok && result.payload, JSON.stringify(result));
  return result.payload;
}

test(
  "场景 1 & 2：六列月度人员流动总览组合图、切线与切表零 DuckDB 重算，且底层 kernel_run 不含 presentation",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const executeCard = service.queries.executeCard.bind(service.queries);
      let executions = 0;
      service.queries.executeCard = ((...args) => {
        executions++;
        return executeCard(...args);
      }) as typeof service.queries.executeCard;

      const combo = {
        plot: {
          kind: "series" as const,
          layers: [
            { measure: "hire_count", mark: "bar" as const },
            { measure: "leaver_count", mark: "bar" as const },
            { measure: "month_end_headcount", mark: "line" as const },
          ],
        },
      };
      const first = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
          clock: "2026-06..2026-11",
          group_by: [],
          presentation: combo,
        }),
      );
      assert.equal(executions, 1);

      const formatted = formatQueryForAgent(first);
      assert.deepEqual(
        formatted.plottable_measures.map((m) => m.key),
        [
          "month_end_headcount",
          "hire_count",
          "leaver_count",
          "voluntary_leaver_count",
          "involuntary_leaver_count",
          "net_change",
        ],
      );
      assert.equal(formatted.presentation?.mode, "chart");
      assert.deepEqual(formatted.presentation?.plot, {
        kind: "series",
        layers: [
          { measure: "hire_count", mark: "bar" },
          { measure: "leaver_count", mark: "bar" },
          { measure: "month_end_headcount", mark: "line" },
        ],
      });
      assert.equal(
        PresentationInputSchema.safeParse({ plot: formatted.presentation?.plot }).success,
        true,
      );
      assert.equal(
        formatted.presentation?.summary,
        "柱线组合图（当月入职人数、当月离职人数、在职人数）",
      );

      const storedRuns = db.prepare("SELECT id, view_spec_json FROM kernel_run").all() as {
        id: string;
        view_spec_json: string;
      }[];
      assert.equal(storedRuns.length, 1);
      assert.equal(JSON.parse(storedRuns[0]!.view_spec_json).presentation, undefined);
      assert.notEqual(first.run_id, storedRuns[0]!.id);

      const switched = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: first.run_id,
          presentation: {
            plot: {
              kind: "series",
              layers: [
                { measure: "hire_count", mark: "line" },
                { measure: "leaver_count", mark: "bar" },
                { measure: "month_end_headcount", mark: "line" },
              ],
            },
          },
        }),
      );
      assert.equal(executions, 1, "switching mark on an existing run must not recompute");
      assert.notEqual(switched.run_id, first.run_id);
      assert.equal(
        (db.prepare("SELECT count(*) AS n FROM kernel_run").get() as { n: number }).n,
        1,
      );
      const { presentation: _p1, ...baseSpec1 } = first.view_spec;
      const { presentation: _p2, ...baseSpec2 } = switched.view_spec;
      assert.deepEqual(baseSpec2, baseSpec1);
      assert.deepEqual(switched.rows, first.rows);
      assert.deepEqual(switched.columns, first.columns);
      assert.deepEqual(switched.meta.clock_points, first.meta.clock_points);
      assert.deepEqual(switched.reading, first.reading);

      const sameAgain = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: switched.run_id,
          presentation: combo,
        }),
      );
      assert.equal(executions, 1);
      assert.equal(sameAgain.run_id, first.run_id);

      const asTable = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: switched.run_id,
          presentation: { default_view: "table" },
        }),
      );
      assert.equal(executions, 1);
      assert.equal(asTable.columns.filter((c) => c.role === "measure").length, 6);
      const tableFormat = formatQueryForAgent(asTable);
      assert.equal(tableFormat.presentation?.mode, "table");
      assert.equal(tableFormat.plottable_measures.length, 6);
    }),
);

test(
  "场景 3：同比对比卡换图保留原同比对照、零重算、同轮次两卡并存且重开均走权限校验",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const executeCard = service.queries.executeCard.bind(service.queries);
      let executions = 0;
      service.queries.executeCard = ((...args) => {
        executions++;
        return executeCard(...args);
      }) as typeof service.queries.executeCard;

      let compareCardId = "";
      let rankCardId = "";
      const { provider } = scripted([
        function* () {
          yield call(
            "query",
            {
              metrics: ["ytd_voluntary_turnover_rate"],
              clock: "2026-11",
              group_by: ["organization_name"],
              compare_to: "yoy",
            },
            "c1",
          );
        },
        function* (request) {
          const res = JSON.parse(lastToolResult(request)) as {
            run_id: string;
            plottable_measures: { key: string }[];
            comparison?: { comparable: boolean; reference_run_id: string };
          };
          compareCardId = res.run_id;
          assert.ok(res.comparison?.comparable);
          assert.ok(
            res.plottable_measures.every(
              (m) =>
                !m.key.endsWith("__delta") &&
                !m.key.endsWith("__reference") &&
                !m.key.endsWith("__pct_change"),
            ),
          );
          assert.equal(executions, 2); // current + yoy reference
          yield call(
            "query",
            {
              from: compareCardId,
              presentation: {
                plot: {
                  kind: "rank",
                  measure: "voluntary_turnover_rate",
                  value: "delta",
                },
              },
            },
            "c2",
          );
        },
        function* (request) {
          const res = JSON.parse(lastToolResult(request)) as {
            run_id: string;
            comparison?: { comparable: boolean; reference_run_id: string };
            presentation?: { mode: string; plot?: unknown; summary?: string };
          };
          rankCardId = res.run_id;
          assert.notEqual(rankCardId, compareCardId);
          assert.equal(executions, 2, "switching presentation on a YoY card must not recompute");
          assert.ok(res.comparison?.comparable);
          assert.deepEqual(res.presentation?.plot, {
            kind: "rank",
            measure: "voluntary_turnover_rate",
            value: "delta",
          });
          yield say("已切换为差值排行图。");
        },
      ]);

      const agent = agentFor(service, db, provider);
      const events = await converse(agent, admin, { message: "看各组织同比并切差值排行图" });
      const sessionId = sessionOf(events);
      const cardRefs = ofType(events, "card_ref").map((c) => c.run_id);
      assert.deepEqual(cardRefs, [compareCardId, rankCardId]);

      const session = await agent.getSession(admin, sessionId);
      assert.ok(session);
      const assistantTurn = session.turns.find((t) => t.role === "assistant");
      assert.deepEqual(
        assistantTurn?.cards?.map((c) => c.run_id),
        [compareCardId, rankCardId],
      );

      const openCompare = await service.cards.getCrystalPayload(admin, compareCardId);
      const openRank = await service.cards.getCrystalPayload(admin, rankCardId);
      assert.ok(openCompare.comparison?.comparable);
      assert.ok(openRank.comparison?.comparable);
      assert.equal(openRank.comparison.reference_run_id, openCompare.comparison.reference_run_id);
      assert.deepEqual(openRank.comparison.deltas, openCompare.comparison.deltas);
      assert.deepEqual(openRank.view_spec.presentation, {
        plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
      });

      assert.ok(openCompare.comparison.reference_run_id);
      db.prepare(REVOKE_RUN).run(openCompare.comparison.reference_run_id);
      await assert.rejects(
        service.cards.getCrystalPayload(admin, compareCardId),
        (err: unknown) => err instanceof KernelRequestError && err.code === "FORBIDDEN",
      );
      await assert.rejects(
        service.cards.getCrystalPayload(admin, rankCardId),
        (err: unknown) => err instanceof KernelRequestError && err.code === "FORBIDDEN",
      );
      const locked = await agent.getSession(admin, sessionId);
      assert.equal(locked?.locked, true);
    }),
);

test(
  "场景 4：官方视图仅覆盖 presentation 时 view_spec.space 仍保持 official 且共享底层运行",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const plain = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
        }),
      );
      assert.equal(plain.view_spec.space, "official");

      const withPlot = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
          presentation: { plot: { kind: "rank", measure: "hire_count" } },
        }),
      );
      assert.equal(withPlot.view_spec.space, "official");
      assert.equal(withPlot.view_spec.id, "monthly_workforce_flow");
      assert.notEqual(withPlot.run_id, plain.run_id);
      assert.equal(
        (db.prepare("SELECT count(*) AS n FROM kernel_run").get() as { n: number }).n,
        1,
      );

      const reopened = await service.cards.getCrystalPayload(admin, withPlot.run_id);
      assert.equal(reopened.view_spec.space, "official");
      assert.deepEqual(reopened.view_spec.presentation, {
        plot: { kind: "rank", measure: "hire_count" },
      });
    }),
);

test(
  "场景 5：非法 presentation 忠实拒绝且不发错卡，携带可复用 run_id 供零重算修正",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;

      const unknownField = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        presentation: { sort_by: "active_headcount" },
      });
      assert.equal(unknownField.ok, false);
      assert.equal(unknownField.error.code, "VALIDATION_ERROR");

      const legacyMeasure = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        presentation: {
          measure: "active_headcount",
        },
      });
      assert.equal(legacyMeasure.ok, false);
      assert.equal(legacyMeasure.error.code, "VALIDATION_ERROR");

      const executeCard = service.queries.executeCard.bind(service.queries);
      let executions = 0;
      service.queries.executeCard = ((...args) => {
        executions++;
        return executeCard(...args);
      }) as typeof service.queries.executeCard;

      const threeAxes = await queryTool.execute(admin, {
        metrics: ["active_headcount", "ytd_voluntary_turnover_rate", "avg_age"],
        clock: "2026-06..2026-11",
        group_by: [],
        presentation: {
          plot: {
            kind: "series",
            layers: [
              { measure: "active_headcount" },
              { measure: "voluntary_turnover_rate" },
              { measure: "avg_age" },
            ],
          },
        },
      });
      assert.equal(threeAxes.ok, false);
      assert.equal(threeAxes.error.code, "TOO_MANY_AXES");
      assert.equal(threeAxes.error.disposition, "ask_user");
      assert.ok(threeAxes.error.run_id);
      assert.deepEqual(
        threeAxes.error.plottable_measures?.map((m) => m.key),
        ["active_headcount", "voluntary_turnover_rate", "avg_age"],
      );
      assert.match(threeAxes.error.next_action, new RegExp(threeAxes.error.run_id));
      const execAfterThreeAxes = executions;

      const fixedAxes = await queryTool.execute(admin, {
        from: threeAxes.error.run_id,
        presentation: {
          plot: {
            kind: "series",
            layers: [
              { measure: "active_headcount", mark: "bar" },
              { measure: "voluntary_turnover_rate", mark: "line" },
            ],
          },
        },
      });
      assert.equal(fixedAxes.ok, true);
      assert.equal(executions, execAfterThreeAxes);
      assert.ok(fixedAxes.card);

      const badMatrix = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        presentation: {
          plot: {
            kind: "matrix",
            measure: "active_headcount",
          },
        },
      });
      assert.equal(badMatrix.ok, false);
      assert.equal(badMatrix.error.code, "MATRIX_UNSUPPORTED");
      assert.equal(badMatrix.error.disposition, "retry_with_fix");
      assert.ok(badMatrix.error.run_id);
      const execAfterBadMatrix = executions;

      const fixedLine = await queryTool.execute(admin, {
        from: badMatrix.error.run_id,
        presentation: {
          plot: {
            kind: "series",
            layers: [{ measure: "active_headcount", mark: "line" }],
          },
        },
      });
      assert.equal(fixedLine.ok, true);
      assert.equal(executions, execAfterBadMatrix);
      assert.equal(
        PresentationInputSchema.safeParse({
          plot: (fixedLine.structured.presentation as { plot?: unknown })?.plot,
        }).success,
        true,
      );

      const derivedCol = await queryTool.execute(admin, {
        metrics: ["monthly_hires"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: "yoy",
        presentation: {
          plot: { kind: "rank", measure: "hire_count__delta" },
        },
      });
      assert.equal(derivedCol.ok, false);
      assert.equal(derivedCol.error.code, "MEASURE_UNKNOWN");
      assert.equal(derivedCol.error.disposition, "retry_with_fix");
      assert.ok(derivedCol.error.run_id);
      assert.deepEqual(
        derivedCol.error.plottable_measures?.map((m) => m.key),
        ["hire_count"],
      );
      const execAfterDerived = executions;

      const fixedDelta = await queryTool.execute(admin, {
        from: derivedCol.error.run_id,
        presentation: {
          plot: { kind: "rank", measure: "hire_count", value: "delta" },
        },
      });
      assert.equal(fixedDelta.ok, true);
      assert.equal(executions, execAfterDerived);
      assert.ok(
        fixedDelta.card &&
          "comparison" in fixedDelta.card.payload &&
          fixedDelta.card.payload.comparison?.comparable,
      );

      let healedRunId = "";
      const { provider } = scripted([
        function* () {
          yield call(
            "query",
            {
              metrics: ["active_headcount"],
              clock: "2026-11",
              group_by: ["organization_name"],
              presentation: { plot: { kind: "rank", measure: "unknown_col" } },
            },
            "bad",
          );
        },
        function* (request) {
          const err = JSON.parse(lastToolResult(request)) as {
            code: string;
            run_id: string;
            plottable_measures: { key: string }[];
          };
          assert.equal(err.code, "MEASURE_UNKNOWN");
          assert.ok(err.run_id);
          assert.equal(err.plottable_measures[0]?.key, "active_headcount");
          yield call(
            "query",
            {
              from: err.run_id,
              presentation: { plot: { kind: "rank", measure: "active_headcount" } },
            },
            "fixed",
          );
        },
        function* (request) {
          healedRunId = runIdFrom(request);
          yield say("已展示各组织在职人数排行图。");
        },
      ]);
      const agent = agentFor(service, db, provider);
      const events = await converse(agent, admin, { message: "画各组织在职人数排行图" });
      assert.deepEqual(
        ofType(events, "card_ref").map((c) => c.run_id),
        [healedRunId],
      );
    }),
);

test(
  "场景 6：呈现句柄支持归因（含对比呈现句柄外键安全）、保存视图提案摘要，且数据不足时保留声明并说明",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const plainPresented = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          clock: "2026-11",
          group_by: ["organization_name"],
          presentation: { plot: { kind: "rank", measure: "active_headcount" } },
        }),
      );
      const attrPlain = await service.attributions.explain(admin, {
        run_id: plainPresented.run_id,
      });
      assert.equal(attrPlain.base_run_id, plainPresented.run_id);
      const reopenedPlainAttr = await service.cards.openAttribution(admin, attrPlain.run_id);
      assert.equal(reopenedPlainAttr.run_id, attrPlain.run_id);

      const comparedPresented = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["ytd_voluntary_turnover_rate"],
          clock: "2026-11",
          group_by: ["organization_name"],
          compare_to: "yoy",
          presentation: {
            plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
          },
        }),
      );
      const attrCompared = await service.attributions.explain(admin, {
        run_id: comparedPresented.run_id,
      });
      assert.equal(attrCompared.mode, "change");
      const attrRow = db
        .prepare("SELECT base_run_id, comparison_id FROM kernel_attribution WHERE id = ?")
        .get(attrCompared.run_id) as { base_run_id: string; comparison_id: string | null };
      const presRow = db
        .prepare("SELECT base_run_id, comparison_id FROM kernel_run_presentation WHERE id = ?")
        .get(comparedPresented.run_id) as { base_run_id: string; comparison_id: string | null };
      assert.equal(attrRow.base_run_id, presRow.base_run_id);
      assert.ok(presRow.comparison_id);
      assert.equal(attrRow.comparison_id, presRow.comparison_id);
      assert.notEqual(attrRow.comparison_id, comparedPresented.run_id);

      const surface = createKernelToolSurface({ kernel: service });
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;

      const deltaProposal = await saveTool.propose!(admin, {
        run_id: comparedPresented.run_id,
        title: "主动离职率同比差值排行",
      });
      assert.equal(deltaProposal.ok, false);
      assert.equal(deltaProposal.error.code, "DELTA_UNAVAILABLE");
      assert.match(deltaProposal.error.message, /单侧数据|不保存对照关系|差值排行/);
      await assert.rejects(
        service.views.saveViewByIntent(admin, {
          run_id: comparedPresented.run_id,
          title: "主动离职率同比差值排行",
        }),
        (err: unknown) => err instanceof KernelRequestError && err.code === "DELTA_UNAVAILABLE",
      );

      const currentOverrideProposal = await saveTool.propose!(admin, {
        run_id: comparedPresented.run_id,
        title: "主动离职率排行",
        presentation: { plot: { kind: "rank", measure: "voluntary_turnover_rate" } },
      });
      assert.ok(currentOverrideProposal.ok);
      assert.equal(currentOverrideProposal.change.kind, "view.save");
      assert.equal(currentOverrideProposal.change.opens?.view, "chart");
      assert.equal(currentOverrideProposal.change.opens?.summary, "排行条（年初至今主动离职率）");

      const plainProposal = await saveTool.propose!(admin, {
        run_id: plainPresented.run_id,
        title: "各组织在职人数排行",
      });
      assert.ok(plainProposal.ok);
      assert.equal(plainProposal.change.kind, "view.save");
      assert.equal(plainProposal.change.opens?.view, "chart");
      assert.equal(plainProposal.change.opens?.summary, "排行条（在职人数）");

      const saved = await service.views.saveViewByIntent(admin, {
        run_id: plainPresented.run_id,
        title: "各组织在职人数排行",
      });
      assert.deepEqual(saved.view_spec.presentation, {
        plot: { kind: "rank", measure: "active_headcount" },
      });

      const badSave = await saveTool.propose!(admin, {
        run_id: plainPresented.run_id,
        presentation: {
          plot: { kind: "matrix", measure: "active_headcount" },
        },
      });
      assert.equal(badSave.ok, false);
      assert.equal(badSave.error.code, "MATRIX_UNSUPPORTED");

      const oneClockTrend = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
          clock: { kind: "series", points: ["2020-01", "2026-11"] },
          group_by: [],
          presentation: {
            plot: {
              kind: "series",
              layers: [
                { measure: "hire_count", mark: "bar" },
                { measure: "month_end_headcount", mark: "line" },
              ],
            },
          },
        }),
      );
      assert.deepEqual(oneClockTrend.view_spec.presentation, {
        plot: {
          kind: "series",
          layers: [
            { measure: "hire_count", mark: "bar" },
            { measure: "month_end_headcount", mark: "line" },
          ],
        },
      });
      const insufficientFormatted = formatQueryForAgent(oneClockTrend);
      assert.equal(insufficientFormatted.presentation?.mode, "table");
      assert.ok(insufficientFormatted.presentation?.requested);
      assert.match(insufficientFormatted.presentation?.note ?? "", /1 个观察时点|2 个时点/);

      const emptyChart = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: "monthly_workforce_flow",
          clock: "2026-11",
          filters: [{ column: "organization_name", value: "不存在的组织" }],
          presentation: { plot: { kind: "rank", measure: "hire_count" } },
        }),
      );
      assert.deepEqual(emptyChart.view_spec.presentation, {
        plot: { kind: "rank", measure: "hire_count" },
      });
      const emptyFormatted = formatQueryForAgent(emptyChart);
      assert.equal(emptyFormatted.presentation?.mode, "empty");
      assert.match(emptyFormatted.presentation?.note ?? "", /0 行/);
    }),
);

test("核心持久化校验：kernel_run_presentation 幂等复用、leaseRunById 延寿底层运行与对照运行", () =>
  withKernel(async ({ service, db }) => {
    const compared = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [HEADCOUNT_UNIT.id],
        clock: "2026-10",
        compare_to: "mom",
      }),
    );
    const rank1 = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        from: compared.run_id,
        presentation: { plot: { kind: "rank", measure: "headcount", value: "delta" } },
      }),
    );
    const rank2 = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        from: compared.run_id,
        presentation: { plot: { kind: "rank", measure: "headcount", value: "delta" } },
      }),
    );
    assert.equal(rank1.run_id, rank2.run_id);

    const cleared = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        from: rank1.run_id,
        presentation: { default_view: "auto" },
      }),
    );
    assert.equal(cleared.run_id, compared.run_id);
    assert.equal(cleared.view_spec.presentation, undefined);
    assert.ok(cleared.comparison?.comparable);

    const farFuture = "2099-01-01T00:00:00.000Z";
    new KernelStore(db).leaseRunById(admin.userId, rank1.run_id, farFuture);
    const pres = db
      .prepare("SELECT base_run_id, comparison_id FROM kernel_run_presentation WHERE id = ?")
      .get(rank1.run_id) as { base_run_id: string; comparison_id: string };
    const cmp = db
      .prepare("SELECT reference_run_id FROM kernel_run_comparison WHERE id = ?")
      .get(pres.comparison_id) as { reference_run_id: string };
    const baseExp = db
      .prepare("SELECT expires_at FROM kernel_run WHERE id = ?")
      .get(pres.base_run_id) as { expires_at: string };
    const refExp = db
      .prepare("SELECT expires_at FROM kernel_run WHERE id = ?")
      .get(cmp.reference_run_id) as { expires_at: string };
    assert.equal(baseExp.expires_at, farFuture);
    assert.equal(refExp.expires_at, farFuture);
  }));

test(
  "同比查询指定非法列（hire_count__delta）时，审计日志仅写一条且保留主查询、参照期与可复用 run_id",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;

      const failed = await queryTool.execute(admin, {
        metrics: ["monthly_hires"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: "yoy",
        presentation: { plot: { kind: "rank", measure: "hire_count__delta" } },
      });
      assert.equal(failed.ok, false);
      assert.equal(failed.error.code, "MEASURE_UNKNOWN");
      assert.ok(failed.error.run_id);

      const audits = db
        .prepare(
          "SELECT outcome, error_code, run_id, row_count, request_json FROM kernel_audit_log",
        )
        .all() as {
        outcome: string;
        error_code: string | null;
        run_id: string | null;
        row_count: number | null;
        request_json: string | null;
      }[];
      assert.equal(audits.length, 1, "presentation failure must write exactly one audit entry");
      const entry = audits[0]!;
      assert.equal(entry.outcome, "error");
      assert.equal(entry.error_code, "MEASURE_UNKNOWN");
      assert.equal(entry.run_id, failed.error.run_id);
      assert.ok((entry.row_count ?? 0) > 0);
      assert.ok(entry.request_json);
      const req = JSON.parse(entry.request_json) as {
        kind: string;
        view?: { clock_points?: string[] };
        reference?: { clock_points?: string[] };
      };
      assert.equal(req.kind, "view");
      assert.deepEqual(req.view?.clock_points, ["2026-11"]);
      assert.deepEqual(req.reference?.clock_points, ["2025-11"]);
    }),
);

test(
  "内置 Agent 触发呈现失败（TOO_MANY_AXES + ask_user）后零展示卡、留存依赖过 TTL 仍可复用，撤权后会话锁定",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      let failedRunId = "";
      let failedComparedRunId = "";
      const { provider } = scripted([
        function* () {
          yield call(
            "query",
            {
              metrics: ["active_headcount", "ytd_voluntary_turnover_rate", "avg_age"],
              clock: "2026-06..2026-11",
              group_by: [],
              presentation: {
                plot: {
                  kind: "series",
                  layers: [
                    { measure: "active_headcount" },
                    { measure: "voluntary_turnover_rate" },
                    { measure: "avg_age" },
                  ],
                },
              },
            },
            "axes_err",
          );
        },
        function* (request) {
          const err = JSON.parse(lastToolResult(request)) as {
            code: string;
            disposition: string;
            run_id: string;
          };
          assert.equal(err.code, "TOO_MANY_AXES");
          assert.equal(err.disposition, "ask_user");
          assert.ok(err.run_id);
          failedRunId = err.run_id;
          yield call(
            "query",
            {
              metrics: ["monthly_hires"],
              clock: "2026-11",
              group_by: ["organization_name"],
              compare_to: "yoy",
              presentation: { plot: { kind: "rank", measure: "hire_count__delta" } },
            },
            "yoy_err",
          );
        },
        function* (request) {
          const err = JSON.parse(lastToolResult(request)) as {
            code: string;
            run_id: string;
          };
          assert.equal(err.code, "MEASURE_UNKNOWN");
          assert.ok(err.run_id);
          failedComparedRunId = err.run_id;
          yield say("当前图表超出最多 2 条数值轴的上限，请确认要保留哪 2 个指标。");
        },
      ]);

      const agent = agentFor(service, db, provider);
      const events = await converse(agent, admin, {
        message: "把在职人数、主动离职率和平均年龄画在一张趋势图里",
      });
      const sessionId = sessionOf(events);

      assert.equal(ofType(events, "card_ref").length, 0);
      const session = await agent.getSession(admin, sessionId);
      assert.ok(session);
      const assistantTurn = session.turns.find((t) => t.role === "assistant");
      assert.deepEqual(assistantTurn?.cards, []);

      const retained = db
        .prepare("SELECT run_id, comparison_id, presented FROM kernel_agent_turn_run")
        .all() as { run_id: string; comparison_id: string | null; presented: number }[];
      assert.ok(retained.length >= 3);
      assert.ok(retained.every((r) => r.presented === 0));

      db.prepare("UPDATE kernel_run SET expires_at = '2000-01-01T00:00:00.000Z'").run();
      new KernelStore(db).purgeExpiredRuns();

      const executeCard = service.queries.executeCard.bind(service.queries);
      let executions = 0;
      service.queries.executeCard = ((...args) => {
        executions++;
        return executeCard(...args);
      }) as typeof service.queries.executeCard;

      const fixed = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          from: failedRunId,
          presentation: {
            plot: {
              kind: "series",
              layers: [
                { measure: "active_headcount", mark: "bar" },
                { measure: "voluntary_turnover_rate", mark: "line" },
              ],
            },
          },
        }),
      );
      assert.equal(executions, 0, "retained run_id must be reusable past TTL without recompute");
      assert.equal(fixed.rows.length > 0, true);

      const cmpRow = db
        .prepare("SELECT reference_run_id FROM kernel_run_comparison WHERE id = ?")
        .get(failedComparedRunId) as { reference_run_id: string };
      assert.ok(cmpRow?.reference_run_id);
      db.prepare(REVOKE_RUN).run(cmpRow.reference_run_id);
      const locked = await agent.getSession(admin, sessionId);
      assert.equal(locked?.locked, true);
    }),
);

test(
  "移除对比后残留 rank(delta) 的卡片，再次显式传相同 rank(delta) 仍被拒绝且不发卡、零重算",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;

      const comparedDelta = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["ytd_voluntary_turnover_rate"],
          clock: "2026-11",
          group_by: ["organization_name"],
          compare_to: "yoy",
          presentation: {
            plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
          },
        }),
      );
      const uncompared = okPayload(
        await service.queries.rerunCard(admin, {
          run_id: comparedDelta.run_id,
          compare_to: null,
        }),
      );
      assert.equal(uncompared.comparison, undefined);
      assert.deepEqual(uncompared.view_spec.presentation, {
        plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
      });

      const executeCard = service.queries.executeCard.bind(service.queries);
      let executions = 0;
      service.queries.executeCard = ((...args) => {
        executions++;
        return executeCard(...args);
      }) as typeof service.queries.executeCard;

      const rejected = await queryTool.execute(admin, {
        from: uncompared.run_id,
        presentation: {
          plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
        },
      });
      assert.equal(rejected.ok, false);
      assert.equal(rejected.error.code, "DELTA_UNAVAILABLE");
      assert.equal(rejected.error.run_id, uncompared.run_id);
      assert.equal(executions, 0);
    }),
);

test(
  "差值排行卡片通过 board(add_tile) 钉看板时也被明确拒绝，改用当前值排行可正常提案",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards }) => {
      const surface = createKernelToolSurface({ kernel: service, boards });
      const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;

      const comparedDelta = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["ytd_voluntary_turnover_rate"],
          clock: "2026-11",
          group_by: ["organization_name"],
          compare_to: "yoy",
          presentation: {
            plot: { kind: "rank", measure: "voluntary_turnover_rate", value: "delta" },
          },
        }),
      );

      const refusedTile = await boardTool.propose!(admin, {
        action: "create",
        title: "测试看板",
        tiles: [{ run_id: comparedDelta.run_id }],
      });
      assert.equal(refusedTile.ok, false);
      assert.equal(refusedTile.error.code, "DELTA_UNAVAILABLE");
      assert.match(refusedTile.error.message, /单侧数据|不保存对照关系|差值排行/);

      const okTile = await boardTool.propose!(admin, {
        action: "create",
        title: "测试看板",
        tiles: [
          {
            run_id: comparedDelta.run_id,
            presentation: { plot: { kind: "rank", measure: "voluntary_turnover_rate" } },
          },
        ],
      });
      assert.ok(okTile.ok);
    }),
);

test("底层运行内嵌 presentation 清除偏好时续租、返回独立句柄且原句柄不变", () =>
  withKernel(async ({ service, db }) => {
    const base = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: [HEADCOUNT_UNIT.id],
        clock: "2026-10",
      }),
    );

    const row = db
      .prepare("SELECT view_spec_json FROM kernel_run WHERE id = ?")
      .get(base.run_id) as { view_spec_json: string };
    const embeddedPres = { plot: { kind: "rank" as const, measure: "headcount" } };
    const legacyViewSpec = {
      ...JSON.parse(row.view_spec_json),
      presentation: embeddedPres,
    };
    const almostExpired = new Date(Date.now() + 2_000).toISOString();
    db.prepare("UPDATE kernel_run SET view_spec_json = ?, expires_at = ? WHERE id = ?").run(
      JSON.stringify(legacyViewSpec),
      almostExpired,
      base.run_id,
    );

    const legacyOpen = await service.cards.getCrystalPayload(admin, base.run_id);
    assert.deepEqual(legacyOpen.view_spec.presentation, embeddedPres);

    const cleared = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        from: base.run_id,
        presentation: { default_view: "auto" },
      }),
    );
    assert.notEqual(cleared.run_id, base.run_id);
    assert.equal(cleared.view_spec.presentation, undefined);

    const updatedExp = db
      .prepare("SELECT expires_at FROM kernel_run WHERE id = ?")
      .get(base.run_id) as { expires_at: string };
    assert.ok(
      updatedExp.expires_at > almostExpired,
      "clearing presentation must extend underlying run lease",
    );

    const afterOriginalTtl = new Date(Date.parse(almostExpired) + 5_000);
    new KernelStore(db, () => afterOriginalTtl).purgeExpiredRuns();

    const reopenedCleared = await service.cards.getCrystalPayload(admin, cleared.run_id);
    assert.equal(reopenedCleared.view_spec.presentation, undefined);
    const reopenedLegacy = await service.cards.getCrystalPayload(admin, base.run_id);
    assert.deepEqual(reopenedLegacy.view_spec.presentation, embeddedPres);
  }));

test(
  "planned_headcount 同比卡重开与换图快路径均记录完整治理审计事实（unit_id、publication_version、accessed_sources、主/参照查询）",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;

      const firstFail = await queryTool.execute(admin, {
        metrics: ["planned_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: "yoy",
        presentation: { plot: { kind: "rank", measure: "planned_headcount__delta" } },
      });
      assert.equal(firstFail.ok, false);
      assert.equal(firstFail.error.code, "MEASURE_UNKNOWN");
      assert.ok(firstFail.error.run_id);

      const retryFail = await queryTool.execute(admin, {
        from: firstFail.error.run_id,
        presentation: { plot: { kind: "rank", measure: "planned_headcount__delta" } },
      });
      assert.equal(retryFail.ok, false);
      assert.equal(retryFail.error.code, "MEASURE_UNKNOWN");
      assert.equal(retryFail.error.run_id, firstFail.error.run_id);

      const fixedOk = await queryTool.execute(admin, {
        from: firstFail.error.run_id,
        presentation: { plot: { kind: "rank", measure: "planned_headcount", value: "delta" } },
      });
      assert.equal(fixedOk.ok, true);

      const audits = db
        .prepare(
          "SELECT outcome, error_code, unit_id, publication_version, accessed_sources_json, run_id, request_json FROM kernel_audit_log ORDER BY rowid ASC",
        )
        .all() as {
        outcome: string;
        error_code: string | null;
        unit_id: string | null;
        publication_version: string | null;
        accessed_sources_json: string | null;
        run_id: string | null;
        request_json: string | null;
      }[];
      assert.equal(audits.length, 3);

      for (const [idx, entry] of audits.entries()) {
        assert.equal(entry.unit_id, "planned_headcount", `audit #${idx} must record unit_id`);
        assert.ok(entry.publication_version, `audit #${idx} must record publication_version`);
        assert.deepEqual(
          JSON.parse(entry.accessed_sources_json ?? "[]"),
          ["headcount_plan"],
          `audit #${idx} must record headcount_plan accessed source`,
        );
        assert.ok(entry.request_json);
        const req = JSON.parse(entry.request_json) as {
          kind: string;
          view?: { clock_points?: string[] };
          reference?: { clock_points?: string[] };
        };
        assert.equal(req.kind, "view");
        assert.deepEqual(req.view?.clock_points, ["2026-11"]);
        assert.deepEqual(req.reference?.clock_points, ["2025-11"]);
      }
      assert.equal(audits[0]!.outcome, "error");
      assert.equal(audits[0]!.error_code, "MEASURE_UNKNOWN");
      assert.equal(audits[1]!.outcome, "error");
      assert.equal(audits[1]!.error_code, "MEASURE_UNKNOWN");
      assert.equal(audits[2]!.outcome, "ok");
      assert.equal(audits[2]!.error_code, null);
    }),
);

test(
  "save_view 与 board(add_tile) 按目标时钟结构校验呈现声明与提案摘要，拒绝跨单/多时点不可重放图表",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards }) => {
      const surface = createKernelToolSurface({ kernel: service, boards });
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
      const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;

      const singleMonthRank = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          clock: "2026-11",
          group_by: ["organization_name"],
          presentation: { plot: { kind: "rank", measure: "active_headcount" } },
        }),
      );
      const badRankSave = await saveTool.propose!(admin, {
        run_id: singleMonthRank.run_id,
        title: "近 6 月组织在职排行",
        trailing_window: "last_6_months",
      });
      assert.equal(badRankSave.ok, false);
      assert.equal(badRankSave.error.code, "RANK_UNSUPPORTED");

      const okSeriesSave = await saveTool.propose!(admin, {
        run_id: singleMonthRank.run_id,
        title: "近 6 月组织在职趋势",
        trailing_window: "last_6_months",
        presentation: { plot: { kind: "series", layers: [{ measure: "active_headcount" }] } },
      });
      assert.ok(okSeriesSave.ok);
      assert.equal(okSeriesSave.change.kind, "view.save");
      assert.equal(okSeriesSave.change.opens?.view, "chart");
      assert.equal(okSeriesSave.change.opens?.summary, "折线图（事业部（一级组织） × 在职人数）");
      const savedTrend = await service.views.saveViewByIntent(admin, {
        run_id: singleMonthRank.run_id,
        title: "近 6 月组织在职趋势",
        trailing_window: "last_6_months",
        presentation: { plot: { kind: "series", layers: [{ measure: "active_headcount" }] } },
      });
      const replayedTrend = await service.queries.runArtifactCard(admin, {
        artifact_id: savedTrend.id,
      });
      assert.ok(replayedTrend.ok);
      const replayedPres = formatQueryForAgent(replayedTrend.payload).presentation;
      assert.ok(replayedPres && "summary" in replayedPres);
      assert.equal(replayedPres.summary, okSeriesSave.change.opens?.summary);

      const sixMonthLine = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          clock: "2026-06..2026-11",
          group_by: [],
          presentation: {
            plot: { kind: "series", layers: [{ measure: "active_headcount", mark: "line" }] },
          },
        }),
      );
      const badLineSave = await saveTool.propose!(admin, {
        run_id: sixMonthLine.run_id,
        title: "最新在职折线",
        trailing_window: "latest",
      });
      assert.equal(badLineSave.ok, false);
      assert.equal(badLineSave.error.code, "SERIES_UNSUPPORTED");

      const okKpiSave = await saveTool.propose!(admin, {
        run_id: sixMonthLine.run_id,
        title: "最新在职人数",
        trailing_window: "latest",
        presentation: { default_view: "kpi" },
      });
      assert.ok(okKpiSave.ok);
      assert.equal(okKpiSave.change.kind, "view.save");
      assert.equal(okKpiSave.change.opens?.view, "kpi");

      const irregularLine = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          clock: { kind: "series", points: ["2026-01", "2026-11"] },
          group_by: [],
          presentation: {
            plot: { kind: "series", layers: [{ measure: "active_headcount", mark: "line" }] },
          },
        }),
      );
      const dashboard = await boards.create(admin, {
        title: "动态看板",
        preset: "dashboard",
        visibility: "private",
      });
      const badTile = await boardTool.propose!(admin, {
        action: "add_tile",
        board_id: dashboard.id,
        tiles: [{ run_id: irregularLine.run_id }],
      });
      assert.equal(badTile.ok, false);
      assert.equal(badTile.error.code, "SERIES_UNSUPPORTED");

      const okDashboardTile = await boardTool.propose!(admin, {
        action: "add_tile",
        board_id: dashboard.id,
        tiles: [{ run_id: irregularLine.run_id, presentation: { default_view: "kpi" } }],
      });
      assert.ok(okDashboardTile.ok);

      const okReportTile = await boardTool.propose!(admin, {
        action: "create",
        title: "静态汇报",
        preset: "report",
        tiles: [{ run_id: irregularLine.run_id }],
      });
      assert.ok(okReportTile.ok);
    }),
);

test(
  "固定单月区间（2026-11..2026-11）按实际解析时点数判定单时点，允许排行并一致重放；formatQueryForAgent 输出的 plot 原样通过输入校验",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards }) => {
      const surface = createKernelToolSurface({ kernel: service, boards });
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
      const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;

      const singleMonthRange = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount"],
          clock: "2026-11..2026-11",
          group_by: ["organization_name"],
        }),
      );
      assert.deepEqual(singleMonthRange.meta.clock_points, ["2026-11"]);

      const dualNominal = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["active_headcount", "ytd_voluntary_turnover_rate"],
          clock: "2026-11",
          group_by: ["organization_name"],
          presentation: {
            plot: {
              kind: "series",
              layers: [{ measure: "active_headcount" }, { measure: "voluntary_turnover_rate" }],
            },
          },
        }),
      );
      const formattedDual = formatQueryForAgent(dualNominal);
      assert.equal(formattedDual.presentation?.mode, "chart");
      assert.ok("plot" in formattedDual.presentation && formattedDual.presentation.plot);
      assert.deepEqual(formattedDual.presentation.plot, {
        kind: "series",
        layers: [{ measure: "active_headcount" }, { measure: "voluntary_turnover_rate" }],
      });
      assert.equal(
        PresentationInputSchema.safeParse({ plot: formattedDual.presentation.plot }).success,
        true,
      );

      const okSave = await saveTool.propose!(admin, {
        run_id: singleMonthRange.run_id,
        title: "单月区间在职排行",
        intent: "snapshot",
        presentation: { plot: { kind: "rank", measure: "active_headcount" } },
      });
      assert.ok(okSave.ok);
      const committed = await okSave.commit();
      assert.ok(committed.ok);
      const replayed = await service.queries.runArtifactCard(admin, {
        artifact_id: String(committed.structured.view_id),
      });
      assert.ok(replayed.ok);
      assert.equal(resolvePresentation(replayed.payload).verdict.status, "ok");

      const okReport = await boardTool.propose!(admin, {
        action: "create",
        title: "单月区间汇报",
        preset: "report",
        tiles: [
          {
            run_id: singleMonthRange.run_id,
            presentation: { plot: { kind: "rank", measure: "active_headcount" } },
          },
        ],
      });
      assert.ok(okReport.ok);
    }),
);

test(
  "跨指标对照首次查询（成功/呈现失败/按 run_id 对照）审计均完整合并参照侧访问数据源",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;

      const okRes = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: { metrics: ["planned_headcount"] },
      });
      assert.ok(okRes.ok);
      const firstRow = db
        .prepare("SELECT accessed_sources_json FROM kernel_audit_log ORDER BY id DESC LIMIT 1")
        .get() as { accessed_sources_json: string };
      assert.deepEqual(JSON.parse(firstRow.accessed_sources_json), [
        "employee_snapshot",
        "headcount_plan",
      ]);

      const badRes = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: { metrics: ["planned_headcount"] },
        presentation: { plot: { kind: "rank", measure: "active_headcount__delta" } },
      });
      assert.equal(badRes.ok, false);
      assert.equal(badRes.error.code, "MEASURE_UNKNOWN");
      const failedRow = db
        .prepare(
          "SELECT error_code, accessed_sources_json FROM kernel_audit_log ORDER BY id DESC LIMIT 1",
        )
        .get() as { error_code: string | null; accessed_sources_json: string };
      assert.equal(failedRow.error_code, "MEASURE_UNKNOWN");
      assert.deepEqual(JSON.parse(failedRow.accessed_sources_json), [
        "employee_snapshot",
        "headcount_plan",
      ]);

      const planRun = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["planned_headcount"],
          clock: "2026-11",
          group_by: ["organization_name"],
        }),
      );
      const byRun = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        compare_to: planRun.run_id,
      });
      assert.ok(byRun.ok);
      const refRunRow = db
        .prepare("SELECT accessed_sources_json FROM kernel_audit_log ORDER BY id DESC LIMIT 1")
        .get() as { accessed_sources_json: string };
      assert.deepEqual(JSON.parse(refRunRow.accessed_sources_json), [
        "employee_snapshot",
        "headcount_plan",
      ]);
    }),
);

test(
  "多时点跨时钟保存到单时点（latest / 动态看板）按目标时点真实重放校验矩阵嵌套与分类上限",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, boards }) => {
      const surface = createKernelToolSurface({ kernel: service, boards });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
      const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;

      const nestedTrend = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2026-06..2026-11",
        group_by: ["organization_name", "department_name"],
      });
      assert.ok(nestedTrend.ok);
      const badMatrix = await saveTool.execute(admin, {
        run_id: nestedTrend.structured.run_id,
        intent: "live",
        trailing_window: "latest",
        presentation: { plot: { kind: "matrix", measure: "active_headcount" } },
      });
      assert.equal(badMatrix.ok, false);
      assert.equal(badMatrix.error.code, "MATRIX_UNSUPPORTED");

      const ageTrend = await queryTool.execute(admin, {
        metrics: ["active_headcount", "avg_age"],
        clock: "2026-06..2026-11",
        group_by: ["age"],
      });
      assert.ok(ageTrend.ok);
      const badChart = await saveTool.execute(admin, {
        run_id: ageTrend.structured.run_id,
        intent: "live",
        trailing_window: "latest",
        presentation: { default_view: "chart" },
      });
      assert.equal(badChart.ok, false);
      assert.equal(badChart.error.code, "SERIES_UNSUPPORTED");

      const irregular = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: ["2026-01", "2026-11"],
        group_by: ["organization_name", "department_name"],
      });
      assert.ok(irregular.ok);
      const board = await boards.create(admin, {
        title: "动态测试看板",
        preset: "dashboard",
        visibility: "private",
      });
      const badTile = await boardTool.propose!(admin, {
        action: "add_tile",
        board_id: board.id,
        tiles: [
          {
            run_id: irregular.structured.run_id,
            presentation: { plot: { kind: "matrix", measure: "active_headcount" } },
          },
        ],
      });
      assert.equal(badTile.ok, false);
      assert.equal(badTile.error.code, "MATRIX_UNSUPPORTED");

      const designer = await queryTool.execute(admin, {
        metrics: ["active_headcount", "avg_age"],
        clock: "2026-09..2026-10",
        group_by: ["age"],
        filters: [{ column: "job_title", value: "初级体验设计师" }],
      });
      assert.ok(designer.ok);
      const designerLatest = await saveTool.execute(admin, {
        run_id: designer.structured.run_id,
        intent: "live",
        trailing_window: "latest",
        presentation: { default_view: "chart" },
      });
      assert.equal(designerLatest.ok, false);
      assert.equal(designerLatest.error.code, "SERIES_UNSUPPORTED");

      const designerIrregular = await queryTool.execute(admin, {
        metrics: ["active_headcount", "avg_age"],
        clock: ["2024-01", "2026-10"],
        group_by: ["age"],
        filters: [{ column: "job_title", value: "初级体验设计师" }],
      });
      assert.ok(designerIrregular.ok);
      const designerBoardTile = await boardTool.propose!(admin, {
        action: "add_tile",
        board_id: board.id,
        tiles: [
          {
            run_id: designerIrregular.structured.run_id,
            presentation: { default_view: "chart" },
          },
        ],
      });
      assert.equal(designerBoardTile.ok, false);
      assert.equal(designerBoardTile.error.code, "SERIES_UNSUPPORTED");

      const finance = await queryTool.execute(admin, {
        metrics: ["active_headcount", "avg_age"],
        clock: "2026-09..2026-10",
        group_by: ["age"],
        filters: [{ column: "job_title", value: "初级财务专员" }],
      });
      assert.ok(finance.ok);
      const financeSaved = await saveTool.execute(admin, {
        run_id: finance.structured.run_id,
        title: "初级财务专员年龄结构",
        intent: "live",
        trailing_window: "latest",
        presentation: { default_view: "chart" },
      });
      assert.ok(financeSaved.ok);
      const financeReplayed = await service.queries.runArtifactCard(admin, {
        artifact_id: String(financeSaved.structured.view_id),
      });
      assert.ok(financeReplayed.ok);
      assert.equal(resolvePresentation(financeReplayed.payload).verdict.status, "ok");

      const topLimited = await queryTool.execute(admin, {
        metrics: ["active_headcount"],
        clock: "2023-12..2024-01",
        group_by: ["organization_name", "work_location"],
        sort: "-active_headcount",
        limit: 3,
      });
      assert.ok(topLimited.ok);
      const topMatrix = await saveTool.execute(admin, {
        run_id: topLimited.structured.run_id,
        intent: "live",
        trailing_window: "latest",
        presentation: { plot: { kind: "matrix", measure: "active_headcount" } },
      });
      assert.equal(topMatrix.ok, false);
      assert.equal(topMatrix.error.code, "MATRIX_UNSUPPORTED");
    }),
);

test(
  "主查询与参照命中同一底层运行（自对照）时保留完整主查询审计事实（成功与呈现失败）",
  { skip: !HAS_DEMO_DATA },
  () =>
    withDemoService(async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const queryTool = surface.modelToolsFor(admin).find((t) => t.name === "query")!;
      const baseInput = {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
      };
      const first = await queryTool.execute(admin, baseInput);
      assert.ok(first.ok);

      const selfOk = await queryTool.execute(admin, {
        ...baseInput,
        compare_to: first.structured.run_id,
      });
      assert.ok(selfOk.ok);
      const okAudit = db
        .prepare(
          "SELECT unit_id, unit_version, publication_version FROM kernel_audit_log ORDER BY id DESC LIMIT 1",
        )
        .get() as {
        unit_id: string | null;
        unit_version: string | null;
        publication_version: string | null;
      };
      assert.equal(okAudit.unit_id, "active_headcount");
      assert.equal(okAudit.unit_version, "1");
      assert.ok(okAudit.publication_version);

      const selfBad = await queryTool.execute(admin, {
        ...baseInput,
        compare_to: first.structured.run_id,
        presentation: { plot: { kind: "rank", measure: "bad" } },
      });
      assert.equal(selfBad.ok, false);
      assert.equal(selfBad.error.code, "MEASURE_UNKNOWN");
      const badAudit = db
        .prepare(
          "SELECT error_code, unit_id, unit_version, publication_version FROM kernel_audit_log ORDER BY id DESC LIMIT 1",
        )
        .get() as {
        error_code: string | null;
        unit_id: string | null;
        unit_version: string | null;
        publication_version: string | null;
      };
      assert.equal(badAudit.error_code, "MEASURE_UNKNOWN");
      assert.equal(badAudit.unit_id, "active_headcount");
      assert.equal(badAudit.unit_version, "1");
      assert.ok(badAudit.publication_version);
    }),
);

test("跨版本固定口径预检在 default_predicate 漂移时与重放一致返回 409 CONFLICT", () =>
  withKernel(async ({ service, publish }) => {
    const v1Run = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        group_by: ["org_name"],
      }),
    );

    const ruleChange = structuredClone(CATALOG);
    delete (ruleChange.sources.staff as { default_predicate?: unknown }).default_predicate;
    await publish(VINTAGE_2, { catalog: ruleChange });

    const req = {
      run_id: v1Run.run_id,
      title: "跨版本固定口径排行",
      visibility: "private" as const,
      logic_mode: "pinned" as const,
      vintage_mode: "latest" as const,
      clock_mode: "fixed" as const,
      presentation: { plot: { kind: "rank" as const, measure: "headcount" } },
    };
    await assert.rejects(
      service.views.saving(admin, req).plan({}),
      (err: unknown) =>
        err instanceof KernelRequestError &&
        err.status === 409 &&
        err.code === "CONFLICT" &&
        /口径已无法原样重算/.test(err.message),
    );
    await assert.rejects(
      service.views.saveArtifact(admin, req),
      (err: unknown) =>
        err instanceof KernelRequestError && err.status === 409 && err.code === "CONFLICT",
    );

    const { presentation: _, ...withoutPres } = req;
    await assert.rejects(
      service.views.saving(admin, withoutPres).plan({}),
      (err: unknown) =>
        err instanceof KernelRequestError &&
        err.status === 409 &&
        err.code === "CONFLICT" &&
        /口径已无法原样重算/.test(err.message),
    );
    await assert.rejects(
      service.views.saveArtifact(admin, withoutPres),
      (err: unknown) =>
        err instanceof KernelRequestError && err.status === 409 && err.code === "CONFLICT",
    );
  }));

test("预检与提交之间切换发布版本时，排队保存与提案提交均返回 409 CONFLICT 且不写入视图", () =>
  withKernel(
    async ({ service, db, publish }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
      const v1Run = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["headcount_by_org"],
          clock: "2026-10",
          group_by: ["org_name"],
        }),
      );

      const proposal = await saveTool.propose!(admin, {
        run_id: v1Run.run_id,
        title: "提案期间发布版本变更",
        intent: "live",
        trailing_window: "latest",
        presentation: { plot: { kind: "rank", measure: "headcount" } },
      });
      assert.ok(proposal.ok);

      let releaseSlot!: () => void;
      const slotReady = new Promise<void>((resolve) => {
        void service.gate.run({}, () => {
          resolve();
          return new Promise<void>((done) => {
            releaseSlot = done;
          });
        });
      });
      await slotReady;

      const queuedSave = service.views.saveArtifact(admin, {
        run_id: v1Run.run_id,
        title: "排队期间发布版本变更",
        visibility: "private",
        logic_mode: "pinned",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
        presentation: { plot: { kind: "rank", measure: "headcount" } },
      });
      await new Promise((r) => setTimeout(r, 15));

      const ruleChange = structuredClone(CATALOG);
      delete (ruleChange.sources.staff as { default_predicate?: unknown }).default_predicate;
      await publish(VINTAGE_2, { catalog: ruleChange });

      releaseSlot();
      await assert.rejects(
        queuedSave,
        (err: unknown) =>
          err instanceof KernelRequestError && err.status === 409 && err.code === "CONFLICT",
      );

      const staleCommit = await proposal.commit();
      assert.equal(staleCommit.ok, false);
      assert.equal(staleCommit.error.code, "CONFLICT");

      const count = (db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number })
        .n;
      assert.equal(count, 0);
    },
    { maxConcurrentQueries: 1, maxQueuedQueries: 4 },
  ));

test("基于 run_id 换图快路径遵守 ExecutionEnvelope.maxRows，超限时返回 RESULT_TOO_LARGE 且不创建呈现句柄", () =>
  withKernel(async ({ service, db }) => {
    const run = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        group_by: ["org_name"],
      }),
    );
    assert.equal(run.rows.length, 2);

    const limited = await service.queries.runAlgebraicQuery(
      admin,
      {
        from: run.run_id,
        presentation: { plot: { kind: "rank", measure: "headcount" } },
      },
      undefined,
      { maxRows: 1 },
    );
    assert.equal(limited.ok, false);
    assert.equal(limited.diagnostics[0]?.code, "RESULT_TOO_LARGE");

    const presCount = (
      db.prepare("SELECT COUNT(*) AS n FROM kernel_run_presentation").get() as { n: number }
    ).n;
    assert.equal(presCount, 0);
  }));

test("跨时钟保存预检遵守 ExecutionEnvelope 取消与超时，取消后绝不提交视图", () =>
  withKernel(
    async ({ service, db }) => {
      const surface = createKernelToolSurface({ kernel: service });
      const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
      const run = okPayload(
        await service.queries.runAlgebraicQuery(admin, {
          metrics: ["headcount_by_org"],
          clock: "2026-10",
          group_by: ["org_name"],
        }),
      );

      let releaseSlot!: () => void;
      const slotReady = new Promise<void>((resolve) => {
        void service.gate.run({}, () => {
          resolve();
          return new Promise<void>((done) => {
            releaseSlot = done;
          });
        });
      });
      await slotReady;

      try {
        const controller = new AbortController();
        const aborted = assert.rejects(
          saveTool.execute(
            admin,
            {
              run_id: run.run_id,
              title: "已取消的跨时钟保存",
              intent: "live",
              trailing_window: "latest",
              presentation: { plot: { kind: "rank", measure: "headcount" } },
            },
            { signal: controller.signal, timeoutMs: 25 },
          ),
          (err: unknown) => err instanceof Error && err.name === "AbortError",
        );
        await new Promise((r) => setTimeout(r, 10));
        controller.abort(new DOMException("cancelled", "AbortError"));
        await new Promise((r) => setTimeout(r, 30));
        await aborted;

        const timedOut = await saveTool.execute(
          admin,
          {
            run_id: run.run_id,
            title: "超时的跨时钟保存",
            intent: "live",
            trailing_window: "latest",
            presentation: { plot: { kind: "rank", measure: "headcount" } },
          },
          { timeoutMs: 20 },
        );
        assert.equal(timedOut.ok, false);
        assert.equal(timedOut.error.code, "QUERY_TIMEOUT");
      } finally {
        releaseSlot();
      }

      const count = (db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number })
        .n;
      assert.equal(count, 0);
    },
    { maxConcurrentQueries: 1, maxQueuedQueries: 4 },
  ));

test("等价快照预检零 DuckDB 槽位复用源结果；组织权限扩大后不再误复用旧窄范围结果", () =>
  withKernel(
    async ({ service }) => {
      const scopedPrincipal = PRINCIPALS.analystA;
      const expandedPrincipal = {
        ...PRINCIPALS.analystA,
        orgScope: { kind: "scoped" as const, organizations: ["Org A", "Org B"] },
      };
      const run = okPayload(
        await service.queries.runAlgebraicQuery(scopedPrincipal, {
          metrics: ["headcount_by_org"],
          clock: "2026-10",
          group_by: ["org_name"],
        }),
      );

      let releaseSlot!: () => void;
      const slotReady = new Promise<void>((resolve) => {
        void service.gate.run({}, () => {
          resolve();
          return new Promise<void>((done) => {
            releaseSlot = done;
          });
        });
      });
      await slotReady;

      try {
        const fastPlan = await service.views
          .saving(scopedPrincipal, {
            run_id: run.run_id,
            title: "同范围等价快照",
            visibility: "private",
            logic_mode: "pinned",
            vintage_mode: "pinned",
            clock_mode: "fixed",
            presentation: { plot: { kind: "rank", measure: "headcount" } },
          })
          .plan({});
        assert.equal(fastPlan.change.kind, "view.save");
        assert.equal(fastPlan.change.opens?.view, "chart");

        await assert.rejects(
          service.views
            .saving(expandedPrincipal, {
              run_id: run.run_id,
              title: "扩权后必须重算校验",
              visibility: "private",
              logic_mode: "pinned",
              vintage_mode: "pinned",
              clock_mode: "fixed",
              presentation: { plot: { kind: "rank", measure: "headcount" } },
            })
            .plan({}),
          (err: unknown) => err instanceof KernelRequestError && err.code === "TOO_MANY_REQUESTS",
        );
      } finally {
        releaseSlot();
      }
    },
    { maxConcurrentQueries: 1, maxQueuedQueries: 0 },
  ));

test("固定历史版本目录被清理时，快照保存、定稿看板、pinRun 与简报看板均在提交前返回 409 且零写入", () =>
  withKernel(async ({ service, db, dir, publish }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const surface = createKernelToolSurface({ kernel: service, boards });
    const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;
    const boardTool = surface.modelToolsFor(admin).find((t) => t.name === "board")!;

    const v1Run = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        group_by: ["org_name"],
      }),
    );
    await publish(VINTAGE_2);

    const viewProposal = await saveTool.propose!(admin, {
      run_id: v1Run.run_id,
      title: "历史版本快照",
      intent: "snapshot",
      presentation: { plot: { kind: "rank", measure: "headcount" } },
    });
    assert.ok(viewProposal.ok);

    const reportProposal = await boardTool.propose!(admin, {
      action: "create",
      title: "历史版本定稿看板",
      preset: "report",
      tiles: [
        {
          run_id: v1Run.run_id,
          presentation: { plot: { kind: "rank", measure: "headcount" } },
        },
      ],
    });
    assert.ok(reportProposal.ok);

    const v1Dir = join(dir, "data", "versions", VINTAGE_1);
    const pruneAfterPreflight = async (runWrite: () => Promise<unknown>) => {
      const originalPrepare = service.views.prepareSave.bind(service.views);
      let pruned = false;
      service.views.prepareSave = (async (...args) => {
        const prepared = await originalPrepare(...args);
        if (!pruned) {
          pruned = true;
          await rm(v1Dir, { recursive: true, force: true });
        }
        return prepared;
      }) as typeof service.views.prepareSave;
      try {
        await assert.rejects(
          runWrite(),
          (err: unknown) =>
            err instanceof KernelRequestError && err.status === 409 && err.code === "CONFLICT",
        );
      } finally {
        service.views.prepareSave = originalPrepare;
      }
    };

    const backupDir = join(dir, "v1_backup");
    await cp(v1Dir, backupDir, { recursive: true });

    await pruneAfterPreflight(() =>
      service.views.saveArtifact(admin, {
        run_id: v1Run.run_id,
        title: "直接保存历史快照",
        visibility: "private",
        logic_mode: "pinned",
        vintage_mode: "pinned",
        clock_mode: "fixed",
        presentation: { plot: { kind: "rank", measure: "headcount" } },
      }),
    );

    await cp(backupDir, v1Dir, { recursive: true });
    await pruneAfterPreflight(() =>
      boards.pinRun(admin, {
        artifact: {
          run_id: v1Run.run_id,
          title: "钉入历史快照",
          visibility: "private",
          logic_mode: "pinned",
          vintage_mode: "pinned",
          clock_mode: "fixed",
          presentation: { plot: { kind: "rank", measure: "headcount" } },
        },
        board: { kind: "new", title: "历史钉板", preset: "report", visibility: "private" },
        size: { w: 6, h: 4 },
      }),
    );

    await cp(backupDir, v1Dir, { recursive: true });
    await pruneAfterPreflight(() =>
      writeBriefBoard(service, boards, admin, {
        title: "历史简报看板",
        preset: "report",
        visibility: "private",
        pieces: [{ kind: "card", payload: v1Run, title: "历史卡片", intent: "snapshot" }],
      }),
    );

    const committedView = await viewProposal.commit();
    assert.equal(committedView.ok, false);
    assert.equal(committedView.error.code, "CONFLICT");

    const committedReport = await reportProposal.commit();
    assert.equal(committedReport.ok, false);
    assert.equal(committedReport.error.code, "CONFLICT");

    const artifactCount = (
      db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number }
    ).n;
    const boardCount = (db.prepare("SELECT COUNT(*) AS n FROM kernel_board").get() as { n: number })
      .n;
    assert.equal(artifactCount, 0);
    assert.equal(boardCount, 0);
  }));

test("跟随最新口径的保存守卫指标版本与显示名称变更，旧提案 commit 与旧 expect_digest 均被拒绝", () =>
  withKernel(async ({ service, db }) => {
    const surface = createKernelToolSurface({ kernel: service });
    const saveTool = surface.modelToolsFor(admin).find((t) => t.name === "save_view")!;

    const v1Run = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        group_by: ["org_name"],
      }),
    );

    const v1Proposal = await saveTool.propose!(admin, {
      run_id: v1Run.run_id,
      title: "动态组织人数排行",
      intent: "live",
      presentation: { plot: { kind: "rank", measure: "headcount" } },
    });
    assert.ok(v1Proposal.ok);
    assert.equal(v1Proposal.change.kind, "view.save");
    assert.equal(v1Proposal.change.opens?.summary, "排行条（在职人数）");

    const renamedV2 = {
      title: "在岗人数（按组织）",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          id: "by_org",
          op: "aggregate",
          from: "base",
          by: ["org_name"],
          measures: {
            headcount: { op: "count_distinct", column: "employee_id", title: "在岗人数" },
          },
        },
      ],
    };
    await certifyDefinition(service, admin, renamedV2, {
      id: HEADCOUNT_UNIT.id,
      version: "2",
      checks: [ORG_A_OCTOBER],
    });

    const v2Proposal = await saveTool.propose!(admin, {
      run_id: v1Run.run_id,
      title: "动态组织人数排行",
      intent: "live",
      presentation: { plot: { kind: "rank", measure: "headcount" } },
    });
    assert.ok(v2Proposal.ok);
    assert.equal(v2Proposal.change.kind, "view.save");
    assert.equal(v2Proposal.change.opens?.summary, "排行条（在岗人数）");
    assert.notEqual(v2Proposal.change.digest, v1Proposal.change.digest);

    const staleTitleCommit = await v1Proposal.commit();
    assert.equal(staleTitleCommit.ok, false);
    assert.equal(staleTitleCommit.error.code, "CONFLICT");

    const staleDigestExec = await saveTool.execute(admin, {
      run_id: v1Run.run_id,
      title: "动态组织人数排行",
      intent: "live",
      presentation: { plot: { kind: "rank", measure: "headcount" } },
      expect_digest: v1Proposal.change.digest,
    });
    assert.equal(staleDigestExec.ok, false);
    assert.equal(staleDigestExec.error.code, "CONFLICT");

    const renamedKeyV3 = {
      title: "在岗人数（列键变更）",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          id: "by_org",
          op: "aggregate",
          from: "base",
          by: ["org_name"],
          measures: {
            hc: { op: "count_distinct", column: "employee_id", title: "在岗人数" },
          },
        },
      ],
    };
    await certifyDefinition(service, admin, renamedKeyV3, {
      id: HEADCOUNT_UNIT.id,
      version: "3",
      checks: [{ ...ORG_A_OCTOBER, column: "hc" }],
    });

    const staleSchemaCommit = await v2Proposal.commit();
    assert.equal(staleSchemaCommit.ok, false);
    assert.equal(staleSchemaCommit.error.code, "CONFLICT");

    const v3Proposal = await saveTool.propose!(admin, {
      run_id: v1Run.run_id,
      title: "动态组织人数排行",
      intent: "live",
      presentation: { plot: { kind: "rank", measure: "headcount" } },
    });
    assert.equal(v3Proposal.ok, false);
    assert.equal(v3Proposal.error.code, "MEASURE_UNKNOWN");

    const count = (db.prepare("SELECT COUNT(*) AS n FROM kernel_artifact").get() as { n: number })
      .n;
    assert.equal(count, 0);
  }));

test("视图升级在指标列键变更导致原 presentation 失效时自动清理失效声明，定稿保留合法声明", () =>
  withKernel(async ({ service, db }) => {
    const boards = new KernelBoardService({ db, kernel: service });
    const v1Run = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["headcount_by_org"],
        clock: "2026-10",
        group_by: ["org_name"],
        presentation: {
          default_view: "chart",
          plot: { kind: "rank", measure: "headcount" },
        },
      }),
    );
    const saved = await service.views.saveArtifact(admin, {
      run_id: v1Run.run_id,
      title: "在岗人数排行",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "latest",
      clock_mode: "fixed",
    });
    assert.deepEqual(saved.view_spec.presentation, {
      default_view: "chart",
      plot: { kind: "rank", measure: "headcount" },
    });

    // 定稿看板：原声明仍合法，定稿副本完整保留 presentation
    const liveBoard = await boards.create(admin, {
      title: "经营看板",
      preset: "dashboard",
      visibility: "private",
      tiles: [{ kind: "artifact", artifact_id: saved.id, layout: { x: 0, y: 0, w: 6, h: 8 } }],
    });
    const report = await boards.cloneFreeze(admin, liveBoard.id, { title: "月度定稿" });
    const frozenTile = report.tiles[0]!;
    assert.equal(frozenTile.kind, "artifact");
    if (frozenTile.kind === "artifact" && frozenTile.available) {
      assert.deepEqual(frozenTile.artifact.view_spec.presentation, {
        default_view: "chart",
        plot: { kind: "rank", measure: "headcount" },
      });
    }

    // 指标 v2 将列键 headcount 改名为 hc 后升级视图：失效 presentation 应被清理为自动展示
    const renamedV2 = {
      title: "在岗人数（列键变更）",
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          id: "by_org",
          op: "aggregate",
          from: "base",
          by: ["org_name"],
          measures: {
            hc: { op: "count_distinct", column: "employee_id", title: "在岗人数" },
          },
        },
      ],
    };
    await certifyDefinition(service, admin, renamedV2, {
      id: HEADCOUNT_UNIT.id,
      version: "2",
      checks: [{ ...ORG_A_OCTOBER, column: "hc" }],
    });
    await service.queries.upgradeArtifact(admin, saved.id, "logic");
    const upgraded = await service.views.getArtifact(admin, saved.id);
    assert.equal(upgraded.view_spec.presentation, undefined);
    const replayed = okPayload(
      await service.queries.runArtifactCard(admin, { artifact_id: saved.id }),
    );
    assert.equal(resolvePresentation(replayed).verdict.status, "ok");
  }));

demoTest(
  "P1-1：Demo 零行显式差值排行拒绝省略 presentation 继承，携带单侧 rank(current) 动态与定稿保存均通过",
  async ({ service }) => {
    const emptyDelta = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["active_headcount"],
        clock: "2026-11",
        group_by: ["organization_name"],
        filters: [{ column: "organization_name", op: "eq", value: "__NO_SUCH_ORG__" }],
        compare_to: "yoy",
        presentation: {
          default_view: "chart",
          plot: { kind: "rank", measure: "active_headcount", value: "delta" },
        },
      }),
    );
    assert.equal(emptyDelta.rows.length, 0);

    // 未覆盖 presentation 时服务端正确拦截 DELTA_UNAVAILABLE
    await assert.rejects(
      service.views.prepareSave(admin, {
        run_id: emptyDelta.run_id,
        title: "空结果差值",
        visibility: "private",
        logic_mode: "follow",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
      }),
      (err: unknown) => err instanceof KernelRequestError && err.code === "DELTA_UNAVAILABLE",
    );

    // 传入单侧 rank(current) 覆盖后，动态保存与固定快照均可通过服务端预检
    const livePrepared = await service.views.prepareSave(admin, {
      run_id: emptyDelta.run_id,
      title: "空结果单侧动态",
      visibility: "private",
      logic_mode: "follow",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "active_headcount" },
      },
    });
    assert.equal(livePrepared.draft.view_spec.presentation?.plot?.kind, "rank");

    const snapPrepared = await service.views.prepareSave(admin, {
      run_id: emptyDelta.run_id,
      title: "空结果单侧快照",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "active_headcount" },
      },
    });
    assert.equal(snapPrepared.draft.view_spec.presentation?.plot?.kind, "rank");
  },
);

demoTest(
  "S1 & S2 & S5 真实 Demo 闭环：11→13 组显式双层动态保存通过、非连续双月 pinRun 动静分流、显式 auto 清理冲突",
  async ({ service, boards }) => {
    // 1. P1-4 / S2: 2026-09 有 11 个年龄分组，latest(2026-11) 有 13 个分组
    const sep11 = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["active_headcount", "avg_age"],
        clock: "2026-09",
        group_by: ["age"],
        filters: [{ column: "job_title", op: "eq", value: "初级体验设计师" }],
      }),
    );
    assert.ok(sep11.rows.length <= 12);

    // 裸 chart 在 13 组的 latest 上仍被服务端正确拒绝
    await assert.rejects(
      service.views.prepareSave(admin, {
        run_id: sep11.run_id,
        title: "裸 chart 动态保存",
        visibility: "private",
        logic_mode: "follow",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
        presentation: { default_view: "chart" },
      }),
      (err: unknown) => err instanceof KernelRequestError && err.code === "SERIES_UNSUPPORTED",
    );

    // S2 产出的显式双层 series 动态保存与真实重放全部成功
    const explicitLive = await service.views.saveViewByIntent(admin, {
      run_id: sep11.run_id,
      title: "显式双层动态保存",
      intent: "live",
      presentation: {
        default_view: "chart",
        plot: {
          kind: "series",
          layers: [{ measure: "active_headcount" }, { measure: "avg_age" }],
        },
      },
    });
    const replayedLive = okPayload(
      await service.queries.runArtifactCard(admin, { artifact_id: explicitLive.id }),
    );
    assert.ok(replayedLive.rows.length > 12);
    assert.equal(resolvePresentation(replayedLive).verdict.status, "ok");

    // 2. P1-3 / S1: 非连续双月折线图 pinRun 到动态看板（kpi/table）与定稿汇报（继承折线）均成功
    const twoMonths = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["active_headcount"],
        clock: ["2026-01", "2026-11"],
        group_by: [],
        presentation: {
          plot: {
            kind: "series",
            layers: [{ measure: "active_headcount", mark: "line" }],
          },
        },
      }),
    );
    const liveDash = await boards.create(admin, {
      title: "动态看板",
      preset: "dashboard",
      visibility: "private",
    });
    const reportBoard = await boards.create(admin, {
      title: "定稿汇报",
      preset: "report",
      visibility: "private",
    });

    // 动态看板若错误继承双月折线，服务端拒绝 SERIES_UNSUPPORTED
    await assert.rejects(
      boards.pinRun(admin, {
        artifact: {
          run_id: twoMonths.run_id,
          title: "非法继承",
          visibility: "private",
          logic_mode: "follow",
          vintage_mode: "latest",
          clock_mode: "relative",
          relative_clock: { kind: "latest" },
        },
        board: { kind: "existing", id: liveDash.id, revision: liveDash.revision },
        size: { w: 6, h: 4 },
      }),
      (err: unknown) => err instanceof KernelRequestError && err.code === "SERIES_UNSUPPORTED",
    );

    // S1 规划出的 { default_view: "kpi" } 或 S5 恢复选项 { default_view: "auto" } 均成功入看板
    const pinnedKpi = await boards.pinRun(admin, {
      artifact: {
        run_id: twoMonths.run_id,
        title: "单点指标卡",
        visibility: "private",
        logic_mode: "follow",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
        presentation: { default_view: "kpi" },
      },
      board: { kind: "existing", id: liveDash.id, revision: liveDash.revision },
      size: { w: 6, h: 4 },
    });
    assert.equal(pinnedKpi.tiles.length, 1);

    const pinnedAuto = await boards.pinRun(admin, {
      artifact: {
        run_id: twoMonths.run_id,
        title: "自动适配恢复",
        visibility: "private",
        logic_mode: "follow",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
        presentation: { default_view: "auto" },
      },
      board: { kind: "existing", id: pinnedKpi.id, revision: pinnedKpi.revision },
      size: { w: 6, h: 4 },
    });
    assert.equal(pinnedAuto.tiles.length, 2);

    // 定稿汇报固定双月时点，原样继承折线图成功
    const pinnedReport = await boards.pinRun(admin, {
      artifact: {
        run_id: twoMonths.run_id,
        title: "双月折线定稿",
        visibility: "private",
        logic_mode: "pinned",
        vintage_mode: "pinned",
        clock_mode: "fixed",
      },
      board: { kind: "existing", id: reportBoard.id, revision: reportBoard.revision },
      size: { w: 6, h: 4 },
    });
    assert.equal(pinnedReport.tiles.length, 1);

    // 3. P1-1 / S5: 真实 23→25 列矩阵超限在 describeError 中保持 VALIDATION_ERROR + node_id: "presentation" 合同，且零写入
    const matrix23 = okPayload(
      await service.queries.runAlgebraicQuery(admin, {
        metrics: ["active_headcount"],
        clock: "2026-09",
        group_by: ["gender", "age"],
        filters: [
          {
            column: "job_title",
            op: "in",
            values: ["人力资源经理", "初级产品经理"],
          },
        ],
        presentation: {
          default_view: "chart",
          plot: { kind: "matrix", measure: "active_headcount" },
        },
      }),
    );
    let capturedError: unknown;
    try {
      await service.views.prepareSave(admin, {
        run_id: matrix23.run_id,
        title: "23→25矩阵动态",
        visibility: "private",
        logic_mode: "follow",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: { kind: "latest" },
      });
    } catch (err) {
      capturedError = err;
    }
    assert.ok(capturedError instanceof KernelRequestError);
    assert.equal(capturedError.code, "MATRIX_UNSUPPORTED");
    const wire = describeError(capturedError);
    assert.equal(wire.status, 422);
    assert.equal(wire.error.code, "VALIDATION_ERROR");
    assert.ok(
      wire.error.diagnostics?.some(
        (d) => d.code === "PARAM_INVALID" && d.node_id === "presentation",
      ),
    );
  },
);
