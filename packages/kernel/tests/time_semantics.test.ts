import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { defineCatalog } from "../src/engine/catalog.ts";
import { evalTimeExpr } from "../src/engine/temporal.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { formatExpr, formatTimeExpr, parseExpr, parseTimeExpr } from "../src/engine/expr_parser.ts";
import { narrateGraph } from "../src/engine/narrator.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import type { Expr } from "../src/engine/ir.ts";
import type { ViewerContext } from "../src/engine/types.ts";
import { manifestOf, plain } from "./fixture.ts";

const instance = await DuckDBInstance.create(":memory:", { threads: "1" });
after(() => instance.closeSync());
{
  const conn = await instance.connect();
  await conn.run(
    `CREATE TABLE work_events AS SELECT * FROM (VALUES
      ('E1', DATE '2026-02-14', TIMESTAMP '2026-02-14 09:30:00', '集团'),
      ('E2', DATE '2026-05-20', TIMESTAMP '2026-05-20 00:00:00', '集团'),
      ('E3', DATE '2026-11-04', TIMESTAMP '2026-11-04 18:45:00', '集团')
    ) AS t(employee_id, event_date, logged_at, org_name)`,
  );
  // Two waves share March 2026; every wave clears the survey k-anonymity threshold.
  await conn.run(
    `CREATE TABLE pulse_survey AS
      SELECT 'R' || wave || '_' || i AS response_id, CAST(wave AS DATE) AS wave_date, '集团' AS org_name
      FROM (VALUES ('2026-02-10', 6), ('2026-03-05', 12), ('2026-03-20', 8)) AS w(wave, n),
           range(20) AS r(i)
      WHERE i < n`,
  );
  conn.closeSync();
}

const catalog = defineCatalog({
  sources: {
    work_events: {
      id: "work_events",
      title: "工作事件",
      role: "entity_event",
      table_ref: "work_events",
      privacy_tier: "governed_business",
      entity: "employee",
      time_column: "event_date",
      time_grain: "day",
      org_scope: { org_column: "org_name", context_label: "事件时点组织" },
      columns: {
        org_name: { scalar: "string", title: "组织", quantity: "attribute" },
        event_date: { scalar: "date", title: "事件日期", quantity: "attribute" },
        logged_at: { scalar: "timestamp", title: "记录时间", quantity: "attribute" },
        employee_id: {
          scalar: "string",
          title: "员工",
          quantity: "attribute",
          identity: { entity: "employee", class: "entity_key", person_entity: true },
        },
      },
    },
    pulse_survey: {
      id: "pulse_survey",
      title: "脉搏调研",
      role: "anonymous_survey",
      table_ref: "pulse_survey",
      privacy_tier: "strict_anonymous",
      time_column: "wave_date",
      time_grain: "wave",
      org_scope: { org_column: "org_name", context_label: "调研时点组织" },
      safe_slice_dimensions: ["org_name"],
      k_anonymity: 5,
      columns: {
        wave_date: { scalar: "date", title: "调研波次", quantity: "attribute" },
        response_id: {
          scalar: "string",
          title: "答卷",
          quantity: "attribute",
          identity: { entity: "pulse_response", class: "anonymous_key" },
        },
        org_name: { scalar: "string", title: "组织", quantity: "attribute" },
      },
    },
  },
});
const manifest = manifestOf("20261215T080000Z", {
  work_events: "2026-12-31",
  pulse_survey: "2026-03-20",
});
const viewer: ViewerContext = {
  viewer_id: "analyst",
  org_clauses: [],
  capabilities: { pii_drilldown: false, sensitivities: [] },
};
const env = { instance, catalog, manifest, viewer, registry: new UnitRegistry() };
const point = (at: string): ClockSpec => ({ kind: "point", at });

async function rows(steps: unknown[], clock: ClockSpec) {
  const unit = compileHybridUnit({
    id: "probe",
    title: "探针",
    version: "1",
    status: "draft",
    space: "personal",
    steps,
    output: (steps.at(-1) as { id: string }).id,
  });
  const executed = await executeUnit({ ...env, unit, clock });
  if (!executed.ok) assert.fail(JSON.stringify(executed.diagnostics, null, 2));
  return plain(executed.result.rows);
}

const events = { id: "events", op: "scan", source: "work_events", time: "all_history" };
const byCheckpoint = (formula: string) => [
  events,
  { id: "marked", op: "derive", from: "events", cols: { checkpoint: formula } },
  {
    id: "counted",
    op: "aggregate",
    from: "marked",
    by: ["checkpoint"],
    measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
  },
];
const checkpoints = async (formula: string) =>
  (await rows(byCheckpoint(formula), point("2026-12"))).map((r) => r.checkpoint).toSorted();

describe("date_trunc 区间偏移代数", () => {
  test("季、周、日截断后的偏移在 DuckDB 中按各自粒度求值", async () => {
    assert.deepEqual(await checkpoints("date_trunc('quarter', event_date) + 3 month"), [
      "2026-04-01",
      "2026-07-01",
      "2027-01-01",
    ]);
    // 2026-02-14 is a Saturday, 2026-05-20 and 2026-11-04 are Wednesdays; weeks start on Monday.
    assert.deepEqual(await checkpoints("date_trunc('week', event_date) + 7 day"), [
      "2026-02-16",
      "2026-05-25",
      "2026-11-09",
    ]);
    assert.deepEqual(await checkpoints("date_trunc('day', event_date) + 1 day"), [
      "2026-02-15",
      "2026-05-21",
      "2026-11-05",
    ]);
    assert.deepEqual(await checkpoints("date_trunc('month', event_date) + 1 month"), [
      "2026-03-01",
      "2026-06-01",
      "2026-12-01",
    ]);
    assert.deepEqual(await checkpoints("date_trunc('year', event_date) + 6 month"), ["2026-07-01"]);
  });

  test("解析、文本往返与 JS 求值逐粒度一致", () => {
    const shifted = (grain: string) => parseExpr(`date_trunc('${grain}', hire_date) + 1 month`);
    for (const grain of ["week", "month", "quarter", "year"] as const) {
      const expr = shifted(grain);
      assert.deepEqual(expr, {
        kind: "time_eval",
        time: {
          kind: "shift",
          of: { kind: `start_of_${grain}`, of: { kind: "event_col", column: "hire_date" } },
          amount: 1,
          unit: "month",
        },
      } satisfies Expr);
      assert.deepEqual(parseExpr(formatExpr(expr)), expr);
    }
    assert.deepEqual(shifted("day"), {
      kind: "time_eval",
      time: {
        kind: "shift_event",
        of: { kind: "event_col", column: "hire_date" },
        amount: 1,
        unit: "month",
      },
    } satisfies Expr);
    const at = (text: string) =>
      evalTimeExpr(parseTimeExpr(text), { clock: "2026-05-20", params: {} });
    assert.equal(at("start_of_quarter(clock)"), "2026-04-01");
    assert.equal(at("end_of_quarter(clock)"), "2026-06-30");
    assert.equal(at("start_of_week(clock)"), "2026-05-18");
    assert.equal(at("end_of_week(clock)"), "2026-05-24");
    assert.equal(at("end_of_month(clock - 3 month)"), "2026-02-28");
    assert.equal(at("end_of_year(clock)"), "2026-12-31");
    assert.equal(
      formatTimeExpr(parseTimeExpr("end_of_quarter(clock - 1 year)")),
      "end_of_quarter(clock - 1 year)",
    );
  });

  test("时间绑定的季末、周末与 JS 求值在 DuckDB 中一致", async () => {
    const window = (time: string) => [
      { id: "events", op: "scan", source: "work_events", time },
      {
        id: "counted",
        op: "aggregate",
        from: "events",
        by: [],
        measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
      },
    ];
    const people = async (time: string, clock: string) =>
      (await rows(window(time), point(clock)))[0]?.people ?? 0;
    assert.equal(
      await people("during(start_of_quarter(clock), end_of_quarter(clock))", "2026-04-15"),
      1,
    );
    assert.equal(
      await people("during(start_of_quarter(clock), end_of_quarter(clock))", "2026-07-15"),
      0,
    );
    assert.equal(await people("during(start_of_week(clock), end_of_week(clock))", "2026-05-18"), 1);
    assert.equal(await people("during(start_of_week(clock), end_of_week(clock))", "2026-05-25"), 0);
  });

  test("口径叙述按粒度区分", () => {
    const checked = typeCheck({
      ...env,
      unit: compileHybridUnit({
        id: "quarter_to_date",
        title: "季初至今",
        version: "1",
        status: "draft",
        space: "personal",
        steps: [
          {
            id: "events",
            op: "scan",
            source: "work_events",
            time: "during(start_of_quarter(clock), clock)",
          },
          {
            id: "marked",
            op: "derive",
            from: "events",
            cols: { checkpoint: "date_trunc('quarter', event_date) + 3 month" },
          },
          {
            id: "counted",
            op: "aggregate",
            from: "marked",
            by: ["checkpoint"],
            measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
          },
        ],
        output: "counted",
      }),
      clock: point("2026-05"),
    });
    if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics, null, 2));
    const text = JSON.stringify(narrateGraph(checked.checked));
    assert.match(text, /季初/);
    assert.doesNotMatch(text, /年初/);
  });

  test("每期取值与观察期的措辞来自数据源粒度，而非列名", () => {
    const wording = {
      day: ["每日", "观察时点当期"],
      week: ["各周", "观察当周"],
      month: ["各月", "观察月末"],
      quarter: ["各季", "观察季度"],
      year: ["各年", "观察年度"],
      wave: ["各期", "观察时点当期"],
    };
    const read = (time: string) => ({ id: "events", op: "scan", source: "work_events", time });
    const people = { op: "count_distinct", column: "employee_id", title: "人数" };
    for (const [grain, [each, observed]] of Object.entries(wording)) {
      const graph = (steps: unknown[]) => {
        const checked = typeCheck({
          ...env,
          catalog: defineCatalog({
            sources: { work_events: { ...catalog.sources.work_events!, time_grain: grain } },
          }),
          unit: compileHybridUnit({ id: "worded", title: "口径", steps }),
          clock: point("2026-05"),
        });
        if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics, null, 2));
        return narrateGraph(checked.checked);
      };
      const averaged = graph([
        read("during(start_of_year(clock), clock)"),
        { id: "each", op: "aggregate", from: "events", by: ["event_date"], measures: { people } },
        {
          id: "mean",
          op: "aggregate",
          from: "each",
          by: [],
          measures: { mean: { op: "avg", column: "people" } },
        },
      ]).caliber.metrics[0]!;
      assert.ok(averaged.formula.startsWith(each!), `${grain}：${averaged.formula}`);
      assert.equal(averaged.time_window, "年初至今");
      const current = graph([
        read("at(clock)"),
        { id: "now", op: "aggregate", from: "events", by: [], measures: { people } },
      ]);
      assert.equal(current.caliber.metrics[0]!.time_window, observed);
      assert.ok(current.steps[1]!.includes(`取${observed}的记录`), current.steps[1]);
    }
  });
});

const respondents = (time: string) => [
  {
    id: "pulse",
    op: "survey_summarize",
    source: "pulse_survey",
    time,
    by: [],
    measures: { respondents: { op: "count", title: "答卷数" } },
  },
];
const answered = async (time: string, clock: ClockSpec) =>
  (await rows(respondents(time), clock)).map((r) => r.respondents);

describe("wave 粒度按观测日比较", () => {
  test("latest_on_or_before 不返回晚于观察时点的同月波次", async () => {
    assert.deepEqual(await answered("latest_on_or_before(clock)", point("2026-03-10")), [12]);
    assert.deepEqual(await answered("latest_on_or_before(clock)", point("2026-03-04")), [6]);
    assert.deepEqual(await answered("latest_on_or_before(clock)", point("2026-03-20")), [8]);
    assert.deepEqual(await answered("latest_on_or_before(clock)", point("2026-03")), [8]);
    assert.deepEqual(await answered("latest_on_or_before(clock)", point("2026-02")), [6]);
  });

  test("at 在精确日期时钟下逐波次区分，在月份时钟下取该自然月波次", async () => {
    assert.deepEqual(await answered("at(clock)", point("2026-03-05")), [12]);
    assert.deepEqual(await answered("at(clock)", point("2026-03-20")), [8]);
    assert.deepEqual(await answered("at(clock)", point("2026-03-10")), []);
    assert.deepEqual(await answered("at(clock)", point("2026-03")), [20]);
    assert.deepEqual(await answered("at(clock)", point("2026-02")), [6]);
    assert.deepEqual(await answered("at('2026-03-05')", point("2026-03")), [12]);
    assert.deepEqual(await answered("at('2026-03')", point("2026-03")), [20]);
  });

  test("at 在季度与年份时点下取整段区间内的全部波次，平移后精度不变", async () => {
    assert.deepEqual(await answered("at(clock)", point("2026-Q1")), [26]);
    assert.deepEqual(await answered("at(clock)", point("2026")), [26]);
    assert.deepEqual(await answered("at('2026')", point("2026-12-31")), [26]);
    assert.deepEqual(await answered("at(clock)", point("2026-Q2")), []);
    assert.deepEqual(await answered("at(clock - 3 month)", point("2026-Q2")), [26]);
    assert.deepEqual(await answered("at(clock - 1 year)", point("2027")), [26]);
    assert.deepEqual(await answered("at(clock - 1 month)", point("2026-04")), [20]);
    assert.deepEqual(await answered("at(clock - 1 month)", point("2026-04-05")), [12]);
    const mixed = await rows(respondents("at(clock)"), {
      kind: "series",
      points: ["2026-02", "2026-03-05", "2026-Q1", "2026"],
    });
    assert.deepEqual(
      mixed.map((r) => r.respondents),
      [6, 12, 26, 26],
    );
  });

  test("期初与期末是单日，不扩成所在月份", async () => {
    assert.deepEqual(await answered("at(end_of_month(clock))", point("2026-03")), []);
    assert.deepEqual(await answered("at(start_of_month(clock) + 4 day)", point("2026-03")), [12]);
  });

  test("during 以精确日期为界，月中观察不纳入同月更晚波次", async () => {
    assert.deepEqual(
      await answered("during(start_of_year(clock), clock)", point("2026-03-10")),
      [18],
    );
    assert.deepEqual(await answered("during(start_of_year(clock), clock)", point("2026-03")), [26]);
    assert.deepEqual(await answered("during('2026-03-06', '2026-03-31')", point("2026-03")), [8]);
    assert.deepEqual(await answered("during('2026-02', '2026-03')", point("2026-03")), [26]);
  });

  test("同一序列内的日期时点与月份时点各按自身精度取数", async () => {
    const series = await rows(respondents("at(clock)"), {
      kind: "series",
      points: ["2026-02", "2026-03-05", "2026-03-20"],
    });
    assert.deepEqual(
      series.map((r) => r.respondents),
      [6, 12, 8],
    );
  });
});

describe("日期与时间戳字面量编译", () => {
  const lit = (value: string): Expr => ({ kind: "lit", value });
  const col = (name: string): Expr => ({ kind: "col", name });

  test("date_trunc 与 extract 接受未强转的日期字符串字面量", async () => {
    const out = await rows(
      [
        events,
        {
          id: "marked",
          op: "derive",
          from: "events",
          cols: {
            anchor_month: { expr: { kind: "date_trunc", unit: "month", arg: lit("2026-03-17") } },
            anchor_year: { expr: { kind: "extract", part: "year", arg: lit("2026-03-17") } },
            logged_month: "date_trunc('month', logged_at)",
            logged_year: "year(logged_at)",
          },
        },
        {
          id: "counted",
          op: "aggregate",
          from: "marked",
          by: ["anchor_month", "anchor_year", "logged_year"],
          measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
      point("2026-12"),
    );
    assert.deepEqual(out, [
      { anchor_month: "2026-03-01", anchor_year: 2026, logged_year: 2026, people: 3 },
    ]);
  });

  test("时间戳列与日期、时间戳字面量比较时保留时分秒", async () => {
    const matching = async (predicate: string | Expr) =>
      (
        await rows(
          [
            events,
            { id: "kept", op: "filter", from: "events", where: predicate },
            {
              id: "counted",
              op: "aggregate",
              from: "kept",
              by: [],
              measures: { people: { op: "count_distinct", column: "employee_id", title: "人数" } },
            },
          ],
          point("2026-12"),
        )
      )[0]?.people;
    assert.equal(await matching("logged_at > DATE '2026-02-14'"), 3);
    assert.equal(await matching("logged_at > DATE '2026-05-20'"), 1);
    assert.equal(await matching("logged_at = DATE '2026-05-20'"), 1);
    assert.equal(await matching("logged_at >= TIMESTAMP '2026-02-14 09:30:00'"), 3);
    assert.equal(await matching("logged_at > TIMESTAMP '2026-02-14 09:30:00'"), 2);
    assert.equal(await matching("logged_at < TIMESTAMP '2026-11-04 18:45:00'"), 2);
    assert.equal(
      await matching({
        kind: "binary",
        op: "gt",
        left: col("logged_at"),
        right: lit("2026-11-04 12:00:00"),
      }),
      1,
    );
    assert.equal(await matching("event_date >= DATE '2026-05-20'"), 2);
  });
});
