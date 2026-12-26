import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
  bindLegacyUnit,
  parseLegacyUnits,
  compileHybridUnit,
  defineCatalog,
  logicDigest,
  UnitRegistry,
} from "@pa/kernel";
import { formatMeasureValue } from "@pa/kernel/protocol";
import { compilePackageUnit, readDocument } from "../src/kernel/catalog_loader.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { DEMO_KERNEL_DIR, HAS_DEMO_DATA, withDemoService } from "./demo_fixture.ts";
import { CATALOG, HEADCOUNT_UNIT, PRINCIPALS, VINTAGE_2, withKernel } from "./kernel_fixture.ts";

const { admin } = PRINCIPALS;
const demo = { skip: !HAS_DEMO_DATA };
const query = async (service: KernelService, input: object) => {
  const result = await service.queries.runAlgebraicQuery(admin, { clock: "2026-11", ...input });
  assert.ok(result.ok, result.ok ? "" : JSON.stringify(result.diagnostics));
  return result.payload;
};

test("已发布的单位登记保留原始逻辑摘要，新定义不能继承旧版本的登记", async () => {
  const load = (file: string) => readDocument(join(DEMO_KERNEL_DIR, file));
  const catalog = defineCatalog(await load("catalog.yml"));
  const legacyUnits = parseLegacyUnits({ "q12_q01_favorability@1": "percent" });
  assert.throws(() => parseLegacyUnits({ "invalid-key": "percent" }), /历史单位/);
  const current = await load("units/q12_q01_favorability.yml");
  const raw = JSON.parse(JSON.stringify(current), (key, value) =>
    key === "value_unit" ? undefined : value,
  );
  const original = compileHybridUnit(raw);
  const bound = compilePackageUnit(raw, legacyUnits);
  const registry = new UnitRegistry();
  assert.equal(logicDigest(bound, registry, catalog), logicDigest(original, registry, catalog));
  assert.deepEqual(bindLegacyUnit(original, {}, true), bound);
  assert.deepEqual(original, compilePackageUnit(raw));
  assert.deepEqual(compilePackageUnit({ ...original, version: "2" }, legacyUnits), {
    ...original,
    version: "2",
  });
  assert.throws(
    () => compilePackageUnit({ ...original, primary_measure: "unknown" }, legacyUnits),
    /主指标/,
  );
  assert.throws(() => compileHybridUnit(bound), /legacy_unit/);
});

test("部门平均人数换用聚合比值、普通除法或安全除法，数值和单位一致", demo, () =>
  withDemoService(async ({ service }) => {
    const numerator = { op: "count_distinct", column: "employee_id", title: "在职人数" };
    const denominator = { op: "count_distinct", column: "department_name", title: "部门数" };
    const scan = { id: "people", op: "scan", source: "employee_snapshot", time: "at(clock)" };
    const aggregate = { id: "counts", op: "aggregate", from: "people", by: [] };
    for (const formula of [undefined, "n / d", "safe_div(n, d)"]) {
      const steps = formula
        ? [
            scan,
            { ...aggregate, measures: { n: numerator, d: denominator } },
            {
              id: "average",
              op: "derive",
              from: "counts",
              cols: { value: { expr: formula, title: "部门平均人数" } },
            },
            { id: "result", op: "select", from: "average", cols: ["value"] },
          ]
        : [
            scan,
            {
              ...aggregate,
              measures: {
                value: { op: "safe_ratio", title: "部门平均人数", numerator, denominator },
              },
            },
          ];
      const draft = await query(service, {
        metrics: [{ inline: { title: "部门平均人数", steps } }],
      });
      const column = draft.columns[0]!;
      assert.equal(column.value_unit, "number");
      assert.equal(formatMeasureValue(draft.rows[0]!.value!.value, column), "187.17");
    }
  }),
);

test("旧卡片与锁定视图、同口径新查询及变化归因使用相同单位", demo, () =>
  withDemoService(async ({ service, db }) => {
    const request = { metrics: ["ytd_total_turnover_rate"], group_by: [] };
    const prior = await query(service, { ...request, clock: "2026-10" });
    const saved = await service.views.saveArtifact(admin, {
      run_id: prior.run_id,
      logic_mode: "pinned",
      clock_mode: "fixed",
    });
    const read = () =>
      (
        db.prepare("SELECT values_json FROM kernel_run WHERE id=?").get(prior.run_id) as {
          values_json: string;
        }
      ).values_json;
    const legacy = JSON.stringify(JSON.parse(read()), (key, value) =>
      key === "value_unit" ? undefined : value,
    );
    db.prepare("UPDATE kernel_run SET values_json=? WHERE id=?").run(legacy, prior.run_id);
    const opened = await service.cards.getCrystalPayload(admin, prior.run_id);
    const replay = await service.queries.runArtifactCard(admin, { artifact_id: saved.id });
    assert.ok(replay.ok, JSON.stringify(replay));
    const next = await query(service, { ...request, compare_to: prior.run_id });
    for (const card of [opened, replay.payload, next]) {
      const column = card.columns.find((c) => c.role === "measure")!;
      assert.equal(column.value_unit, "percent");
      assert.match(formatMeasureValue(card.rows[0]![column.key]!.value, column), /%$/);
    }
    assert.deepEqual(replay.payload.rows, prior.rows);
    assert.equal(next.comparison!.comparable, true);
    assert.equal(next.comparison!.deltas[0]!.value_unit, "percent");
    const explanation = await service.attributions.explain(admin, {
      run_id: next.run_id,
      dimensions: ["department_name"],
    });
    assert.equal(explanation.measure.value_unit, "percent");
    assert.equal(explanation.mode, "change");
    const row = db
      .prepare("SELECT attribution_json FROM kernel_attribution WHERE id=?")
      .get(explanation.run_id) as { attribution_json: string };
    const oldFindings = JSON.stringify(JSON.parse(row.attribution_json), (key, value) =>
      key === "value_unit" ? undefined : value,
    );
    db.prepare("UPDATE kernel_attribution SET attribution_json=? WHERE id=?").run(
      oldFindings,
      explanation.run_id,
    );
    const reopened = await service.cards.openAttribution(admin, explanation.run_id);
    assert.deepEqual(reopened.measure, explanation.measure);
    assert.deepEqual(reopened.measures, explanation.measures);
    assert.equal(read(), legacy);
  }),
);

test("字段单位传给求和，允许更改显示倍率并拒绝改写基本单位", () =>
  withKernel(async ({ service, publish }) => {
    const plan = CATALOG.sources.hc_plan;
    const catalog = {
      ...CATALOG,
      sources: {
        ...CATALOG.sources,
        hc_plan: {
          ...plan,
          columns: {
            ...plan.columns,
            planned_headcount: { ...plan.columns.planned_headcount, value_unit: { symbol: "人" } },
          },
        },
      },
    };
    await publish(VINTAGE_2, { catalog });
    const request = (value_unit?: object) => ({
      metrics: [
        {
          inline: {
            title: "计划人数",
            steps: [
              { id: "plan", op: "scan", source: "hc_plan", time: "at(clock)" },
              {
                id: "total",
                op: "aggregate",
                from: "plan",
                by: [],
                measures: {
                  total: { op: "sum", column: "planned_headcount", title: "计划人数", value_unit },
                },
              },
            ],
          },
        },
      ],
    });
    const raw = await query(service, request());
    const scaled = await query(service, request({ symbol: "人", scale: "万" }));
    assert.deepEqual(raw.columns[0]!.value_unit, { symbol: "人" });
    assert.deepEqual(scaled.columns[0]!.value_unit, { symbol: "人", scale: "万" });
    assert.deepEqual(raw.rows, scaled.rows);
    const mismatch = await service.queries.runAlgebraicQuery(admin, {
      ...request({ symbol: "元" }),
      clock: "2026-11",
    });
    assert.ok(!mismatch.ok && mismatch.diagnostics.some((d) => d.code === "TYPE_MISMATCH"));
  }));

test("只有整包早于单位声明的历史快照保留旧百分比约定", () =>
  withKernel(async ({ service, publish, dir }) => {
    const ratio = {
      ...HEADCOUNT_UNIT,
      id: "employee_ratio",
      title: "P5 人员占比",
      primary_measure: "ratio",
      assertions: [],
      steps: [
        HEADCOUNT_UNIT.steps[0],
        {
          id: "result",
          op: "aggregate",
          from: "base",
          by: [],
          measures: {
            ratio: {
              title: "P5 人员占比",
              op: "safe_ratio",
              numerator: {
                op: "count_distinct",
                column: "employee_id",
                where: "job_level = 'P5'",
                title: "P5 人数",
              },
              denominator: { op: "count_distinct", column: "employee_id", title: "员工人数" },
            },
          },
        },
      ],
    };
    const read = async () => (await query(service, { metrics: [ratio.id] })).columns[0]!.value_unit;
    const write = (root: string) =>
      writeFile(join(root, "package", "units", "ratio.json"), JSON.stringify(ratio));
    await write(dir);
    assert.equal(await read(), "number");
    await publish(VINTAGE_2, { catalog: CATALOG });
    await write(join(dir, "data", "current"));
    assert.equal(await read(), "percent");
    await publish("20261221T000000Z", { catalog: CATALOG });
    await writeFile(join(dir, "data", "current", "package", "legacy_units.json"), "{}");
    await write(join(dir, "data", "current"));
    assert.equal(await read(), "number");
  }));

test("定格视图可以补全同一份旧定义的单位，修改过的同名声明不能替它注解", () =>
  withKernel(async ({ service, publish, dir }) => {
    const unit = { ...HEADCOUNT_UNIT, id: "staff_count", primary_measure: "headcount" };
    const release = async (vintage: string, title: string, symbol?: string, checks = {}) => {
      await publish(vintage, { catalog: CATALOG });
      if (symbol)
        await writeFile(
          join(dir, "data", "current", "package", "legacy_units.json"),
          JSON.stringify({ "staff_count@1": { symbol } }),
        );
      await writeFile(
        join(dir, "data", "current", "package", "units", "staff_count.json"),
        JSON.stringify({ ...unit, title, ...checks }),
      );
    };
    await release(VINTAGE_2, unit.title);
    const card = await query(service, { metrics: [unit.id] });
    assert.equal(card.columns.at(-1)?.value_unit, undefined);
    const saved = await service.views.saveArtifact(admin, {
      run_id: card.run_id,
      logic_mode: "pinned",
      vintage_mode: "pinned",
    });
    const replay = async () => {
      const run = await service.queries.runArtifactCard(admin, { artifact_id: saved.id });
      assert.ok(run.ok);
      assert.deepEqual(run.payload.rows, card.rows);
      return run.payload.columns.at(-1)?.value_unit;
    };
    await release("20261221T000000Z", "其他统计", "件");
    assert.equal(await replay(), undefined);
    await release("20261222T000000Z", unit.title, "人");
    assert.deepEqual(await replay(), { symbol: "人" });
    await release("20261223T000000Z", unit.title, "人", {
      assertions: undefined,
      invariants: [
        {
          id: "positive",
          description: "每个有在职记录的组织至少一人",
          clock: { kind: "latest" },
          scope: "row",
          expr: "headcount > 0",
        },
      ],
    });
    assert.deepEqual(await replay(), { symbol: "人" });
    await release("20261224T000000Z", "其他统计", "件");
    assert.equal(await replay(), undefined);
  }));
