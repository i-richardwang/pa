import assert from "node:assert/strict";
import { after, test } from "node:test";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { defineCatalog } from "../src/engine/catalog.ts";
import { narrateGraph } from "../src/engine/narrator.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { buildFixture, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const catalog = defineCatalog({ ...fx.catalog, entity_labels: { employee: "员工" } });

function caliber(steps: unknown[], extra: Record<string, unknown> = {}) {
  const unit = compileHybridUnit({ id: "probe", title: "口径", steps, ...extra });
  const checked = typeCheck({
    unit,
    catalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    manifest: fx.manifest,
    clock: { kind: "point", at: "2026-11" },
  });
  if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
  return narrateGraph(checked.checked).caliber;
}
const formulas = (steps: unknown[]) =>
  Object.fromEntries(caliber(steps).metrics.map((m) => [m.key, m.formula]));

test("formulas trace survival columns and entity-layer window columns to where they come from", () => {
  const traced = formulas([
    { id: "promo", op: "scan", source: "promotions", time: "during(start_of_year(clock), clock)" },
    {
      id: "ranked",
      op: "window",
      from: "promo",
      by: ["employee_id"],
      order: ["promotion_date desc"],
      functions: { nth: { fn: "row_number", title: "晋升序号" } },
    },
    {
      id: "seen",
      op: "attach_survival",
      from: "ranked",
      source: "employment_survival",
      time: "at(clock)",
      entity_col: "employee_id",
      right_prefix: "now_",
    },
    {
      id: "agg",
      op: "aggregate",
      from: "seen",
      by: ["org_name"],
      measures: {
        staying: {
          op: "count_distinct",
          column: "employee_id",
          where: "now_employment_status = 'active'",
        },
        latest: { op: "count", where: "nth = 1" },
      },
    },
  ]);
  assert.deepEqual(traced, {
    staying: "「全局在职存续」的「在职状态」 = active 的员工人数",
    latest: "按「员工」分组，按「晋升日期」降序排序，组内行序号（1, 2, 3…） = 1 的记录数",
  });
});

test("an upstream sum or difference keeps its grouping inside a product or quotient", () => {
  const nested = formulas([
    { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" },
    {
      id: "agg",
      op: "aggregate",
      from: "raw",
      by: ["org_name"],
      measures: {
        staff: { op: "count_distinct", column: "employee_id" },
        fte: { op: "sum", column: "fte" },
      },
    },
    { id: "gap", op: "derive", from: "agg", cols: { net: { expr: "staff - fte", title: "差额" } } },
    {
      id: "calc",
      op: "derive",
      from: "gap",
      cols: {
        rate: { expr: "net / staff", title: "差额率" },
        rest: { expr: "staff - net", title: "余量" },
        scaled: { expr: "fte * 100 / staff", title: "折算" },
      },
    },
    { id: "out", op: "select", from: "calc", cols: ["org_name", "rate", "rest", "scaled"] },
  ]);
  assert.deepEqual(nested, {
    rate: "（员工人数 − 「FTE」合计） ÷ 员工人数",
    rest: "员工人数 − （员工人数 − 「FTE」合计）",
    scaled: "「FTE」合计 × 100 ÷ 员工人数",
  });
});

test("the time read is worded from the period observed, and named per source when there are several", () => {
  const time = "during(start_of_year(clock) - 1 month, clock)";
  const count = { op: "count_distinct", column: "employee_id" };
  const agg = (from: string, name: string) => ({
    id: name,
    op: "aggregate",
    from,
    by: ["org_name"],
    measures: { [name]: count },
  });
  const staff = { id: "raw", op: "scan", source: "staff_snapshot", time };
  const [alone] = caliber([staff, agg("raw", "staff")]).metrics;
  assert.equal(alone!.time_window, "上年 12 月至观察时点");
  assert.ok(alone!.source);

  const [survived] = caliber([
    { id: "promo", op: "scan", source: "promotions", time: "during(start_of_year(clock), clock)" },
    {
      id: "seen",
      op: "attach_survival",
      from: "promo",
      source: "employment_survival",
      time: "at(clock)",
      entity_col: "employee_id",
      right_prefix: "now_",
    },
    agg("seen", "staying"),
  ]).metrics;
  assert.match(survived!.time_window!, /^.+：年初至今；.+：观察月末$/);
  assert.equal(survived!.source, undefined);
});

test("a filter on organization-level facts is a population filter worded with the bound value", () => {
  const card = caliber(
    [
      { id: "plan", op: "scan", source: "headcount_plan", time: "at(clock)" },
      { id: "scoped", op: "filter", from: "plan", where: "org_name = param(org)" },
      {
        id: "agg",
        op: "aggregate",
        from: "scoped",
        by: ["org_name"],
        measures: { planned: { op: "sum", column: "planned_headcount", title: "计划编制" } },
      },
      { id: "large", op: "filter", from: "agg", where: "planned > 10" },
    ],
    { params: [{ name: "org", type: "string", title: "组织", default: "Org A" }] },
  );
  assert.deepEqual(card.filters, [
    "人群前置筛选：「组织」 = Org A",
    "结果后置切片：「计划编制」 > 10",
  ]);
});

test("entity labels name only declared entities, and only subject keys count their members", () => {
  assert.throws(
    () => defineCatalog({ ...fx.catalog, entity_labels: { emploee: "员工" } }),
    /CATALOG_INVALID/,
  );
  const counted = formulas([
    { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" },
    {
      id: "agg",
      op: "aggregate",
      from: "raw",
      by: ["org_name"],
      measures: {
        staff: { op: "count_distinct", column: "employee_id" },
        managers: { op: "count_distinct", column: "manager_id" },
      },
    },
  ]);
  assert.deepEqual(counted, { staff: "员工人数", managers: "「直属上级」去重数" });
});
