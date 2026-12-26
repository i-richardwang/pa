import assert from "node:assert/strict";
import { after, test } from "node:test";
import { alignComparison, quantitiesCompatible } from "../src/protocol/comparison.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { compileMetricRevision } from "../src/engine/metric_revision.ts";
import { composeView } from "../src/engine/view.ts";
import {
  frameOfView,
  frameToViewSpec,
  QueryFrameSchema,
  transformFrame,
} from "../src/engine/frame.ts";
import { censorScopes, projectRunFacts } from "../src/engine/run_facts.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { KernelError, type QuantityKind } from "../src/protocol/types.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
import type { CrystalBoxPayload } from "../src/protocol/card.ts";
import type { ViewSpec } from "../src/protocol/view_spec.ts";
import { buildFixture, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const env = {
  registry: new UnitRegistry(),
  catalog: fx.catalog,
  viewer: VIEWERS.all,
  manifest: fx.manifest,
};
const clock = { kind: "point", at: "2026-11" } as const;
const scan = { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" };
const count = { op: "count_distinct", column: "employee_id" };
const aggregate = {
  id: "total",
  op: "aggregate",
  from: "raw",
  by: ["org_name"],
  measures: { people: { ...count, title: "在职人数" } },
};
const certified = {
  status: "certified",
  space: "certified",
  primary_measure: "people",
  title: "在职人数",
};
const failure = (code: string) => (e: unknown) =>
  e instanceof KernelError && e.diagnostics[0]?.code === code;

test("律 1 · 固定与可变分组的单指标在直接执行与排序包装下观察等价", async () => {
  for (const variable of [true, false]) {
    const id = variable ? "flexible" : "fixed";
    const by = variable ? ["param(dims)"] : ["org_name"];
    const parent = env.registry.register(
      compileHybridUnit({
        ...certified,
        id,
        steps: [scan, { ...aggregate, by }],
        params: variable
          ? [{ name: "dims", type: "dimensions", title: "分组", default: ["org_name"] }]
          : [],
      }),
    );
    const derived = env.registry.register(
      compileMetricRevision(
        {
          id: `${id}_derived`,
          version: "1",
          title: "筛选人数",
          steps: [
            scan,
            { id: "keep", op: "filter", from: "raw", where: "org_name = 'Org A'" },
            { ...aggregate, by, from: "keep", measures: { people: count } },
          ],
        },
        { ...env, parent },
      ).unit,
    );
    for (const unit of [parent, derived]) {
      async function observe(group_by: string[] | undefined, wrapped: boolean) {
        const view = frameToViewSpec(
          {
            metrics: [{ unit_id: unit.id }],
            group_by,
            clock,
            sort: wrapped ? [{ column: "people", direction: "desc" }] : undefined,
          },
          { id: "summary", title: unit.title },
        );
        try {
          const composed = composeView({ ...env, view });
          assert.equal(composed.unit.id, view.id);
          assert.deepEqual(
            composed.parts.map((part) => part.unit),
            [unit],
          );
          const result = await executeUnit({ ...env, ...composed, instance: fx.instance, clock });
          if (!result.ok) return result.diagnostics[0]!.code;
          const { columns, reading, run_facts, rows } = result.result;
          assert.equal(columns.at(-1)?.title, unit.title);
          assert.equal(composed.diffs?.length, unit === derived ? 1 : undefined);
          return {
            columns,
            reading,
            run_facts,
            diffs: composed.diffs,
            rows: rows.toSorted((a, b) =>
              String(a.org_name?.value).localeCompare(String(b.org_name?.value)),
            ),
          };
        } catch (e) {
          if (!(e instanceof KernelError)) throw e;
          return e.diagnostics[0]!.code;
        }
      }
      for (const group of [undefined, ["org_name"], [], ["missing"]]) {
        const fast = await observe(group, false);
        assert.equal(
          typeof fast === "string",
          group?.[0] === "missing" || (!variable && group?.length === 0),
        );
        assert.deepEqual(await observe(group, true), fast);
      }
    }
  }
});

const measure = { column: "people", direction: "desc" } as const;
const dimension = { column: "org_name", direction: "asc" } as const;
const filters = [{ column: "level", op: "eq" as const, value: "P5" }];
const ref = { unit_id: "cohort", version: "1" };
const other = { unit_id: "other", version: "1" };

test("律 2 · 查询变换只替换给出的坐标，输出引用随查询交给组合验证", () => {
  const official: ViewSpec = {
    id: "preset",
    title: "旧视图",
    description: "旧描述",
    domain: "规模",
    space: "official",
    presentation: { default_view: "table" },
    metrics: [ref],
    group_by: ["org_name"],
    filters,
    limit: 5,
    clock,
  };
  const frame = frameOfView(official);
  assert.deepEqual(Object.keys(QueryFrameSchema.shape).sort(), [
    "clock",
    "compare_to",
    "filters",
    "group_by",
    "limit",
    "metrics",
    "org_scope",
    "sort",
  ]);
  assert.equal(QueryFrameSchema.safeParse(official).success, false);
  // The organization scope is a coordinate like any other: kept unless replaced, cleared by null.
  const alpha = [{ kind: "scoped" as const, department_ids: ["d_a"] }];
  const beta = [{ kind: "scoped" as const, organizations: ["Beta"] }];
  const scoped = transformFrame(frame, { org_scope: alpha });
  assert.deepEqual(scoped.org_scope, alpha);
  assert.deepEqual(transformFrame(scoped, { limit: 3 }).org_scope, alpha);
  assert.deepEqual(transformFrame(scoped, { org_scope: beta }).org_scope, beta);
  assert.equal(transformFrame(scoped, { org_scope: null }).org_scope, undefined);
  assert.deepEqual(frameToViewSpec(scoped, { id: "fresh", title: "新查询" }).org_scope, alpha);
  for (const sort of [undefined, [measure], [dimension], [measure, dimension]]) {
    const base = { ...frame, sort };
    const before = structuredClone(base);
    for (const metrics of [undefined, [other]])
      for (const group_by of [undefined, [], ["level"], ["org_name", "level"]]) {
        const patch = { metrics, group_by };
        const result = transformFrame(base, patch);
        assert.deepEqual(result.sort, sort);
        assert.deepEqual(result.metrics, metrics ?? [ref]);
        assert.deepEqual(result.group_by, group_by ?? ["org_name"]);
        assert.deepEqual(result.filters, filters);
        assert.equal(result.limit, 5);
        const rebuilt = frameToViewSpec(result, { id: "fresh", title: "新查询" });
        assert.deepEqual(rebuilt, { ...result, id: "fresh", title: "新查询", space: "personal" });
        assert.deepEqual(transformFrame(base, { ...patch, sort: [measure] }).sort, [measure]);
        const clear = transformFrame(base, { ...patch, sort: [], limit: null, filters: [] });
        assert.deepEqual(
          [clear.sort, clear.limit, clear.filters],
          [undefined, undefined, undefined],
        );
      }
    const edited = transformFrame(base, {
      group_by: [],
      args: { metric: 0, values: { year: 2023 } },
    });
    assert.deepEqual(edited.metrics[0]?.params, { year: 2023 });
    assert.deepEqual(edited.group_by, []);
    assert.deepEqual(edited.sort, sort);
    assert.deepEqual(base, before);
  }
  const multi = transformFrame(undefined, {
    metrics: [ref, other],
    group_by: [],
    args: { metric: 1, values: { year: 2024 } },
  });
  assert.deepEqual(multi.metrics, [ref, { ...other, params: { year: 2024 } }]);
  assert.deepEqual(multi.group_by, []);
  // Arguments join those the metric already has, and only the named ones change.
  const joined = transformFrame(multi, { args: { metric: 1, values: { band: "P7" } } });
  assert.deepEqual(joined.metrics, [ref, { ...other, params: { year: 2024, band: "P7" } }]);
});

test("律 3 · 五个变化轴的任意组合都能生成精确标签", () => {
  const year = (year: number) => ({ ...ref, params: { year } });
  const card = (metric: ViewSpec["metrics"][number], mask: number) => {
    const dims = mask & 8 ? ["职级", "组织"] : ["组织", "职级"];
    const title = metric.unit_id === "cohort" ? "留存率" : "人数";
    return {
      view_spec: { org_scope: [{ organizations: [mask & 1 ? "乙部" : "甲部"] }] },
      run_facts: {
        gates: [],
        view_filters: mask & 2 ? [{ title: "职级", filter: filters[0] }] : [],
      },
      meta: { clock_points: mask & 4 ? ["2025-01", "2025-02"] : ["2026-11"] },
      columns: [
        ...dims.map((title) => ({ key: title, title, role: "dimension" })),
        { key: "n", role: "measure", scalar: "number", title },
      ],
      reading: {
        uses: {
          n: {
            ...metric,
            title,
            measure_key: "n",
            site: { step: "n" },
            bound_args: {
              year: { type: "year", title: "入职年份", value: metric.params?.year ?? 2024 },
            },
          },
        },
      },
      rows: [],
      title: "总览",
      publication_version: "v1",
    } as unknown as CrystalBoxPayload;
  };
  for (const [left, right, current, reference] of [
    [ref, other, "留存率", "人数"],
    [ref, { ...ref, version: "2" }, "留存率 v1", "留存率 v2"],
    [ref, year(2023), "入职年份=2024", "入职年份=2023"],
    [year(2022), year(2023), "入职年份=2022", "入职年份=2023"],
  ] as const) {
    const axes = [
      ["甲部", "乙部"],
      ["无筛选", "职级：P5"],
      ["2026-11", "2025-01..2025-02"],
      ["组织、职级", "职级、组织"],
      [current, reference],
    ];
    for (let mask = 0; mask < 32; mask++) {
      const selected = axes.filter((_, i) => mask & (1 << i));
      const result = alignComparison(card(left, 0), card(mask & 16 ? right : left, mask), {
        kind: "peer",
      });
      assert.equal(result.current_label, selected.map((pair) => pair[0]).join(" · ") || "当前");
      assert.equal(result.reference_label, selected.map((pair) => pair[1]).join(" · ") || "对照");
    }
  }
});

test("律 4 · 空集、量纲、时点拓扑与隐藏约束逐对成立", async () => {
  const unit = compileHybridUnit({
    ...certified,
    id: "population",
    steps: [scan, { ...aggregate, by: [] }],
  });
  const executed = await executeUnit({ ...env, unit, instance: fx.instance, clock });
  assert.ok(executed.ok);
  const { columns, rows, meta, reading } = executed.result;
  const base: CrystalBoxPayload = {
    run_id: "r",
    view_spec: {
      id: "view_00000000",
      title: unit.title,
      space: "official",
      metrics: [{ unit_id: unit.id, version: unit.version }],
    },
    title: unit.title,
    trust_badge: unit.status,
    clock,
    columns,
    rows,
    reading,
    ...projectRunFacts(executed.result, censorScopes(executed.result.checked)),
    effective_watermarks: meta.effective_watermarks,
    publication_version: meta.vintage,
    can_drilldown: false,
  };
  const compare = (a: CrystalBoxPayload, b: CrystalBoxPayload) =>
    alignComparison(a, b, {
      kind: "yoy",
      point_pairs: a.meta.clock_points.map((current_label, i) => ({
        current_label,
        reference_label: b.meta.clock_points[i]!,
      })),
      current_label: "本期",
      reference_label: "对照",
    });
  const empty = { ...base, rows: [] };
  for (const [a, b, side] of [
    [empty, empty, "两侧"],
    [empty, base, "当前侧"],
    [base, empty, "对照侧"],
  ] as const) {
    const result = compare(a, b);
    assert.equal(result.comparable, false);
    assert.ok(result.note?.startsWith(`${side}结果为空`));
    assert.deepEqual(result.deltas, []);
  }

  const quantities: (QuantityKind | undefined)[] = [
    "stock",
    "flow",
    "rate",
    "duration",
    "ordinal",
    "attribute",
    undefined,
  ];
  const matrix = ["1000001", "0100001", "0010000", "0001000", "0000100", "0000011", "1100011"];
  const quantity = (q?: QuantityKind) => ({
    ...base,
    columns: columns.map((c) => ({ ...c, quantity: q })),
  });
  for (const [i, a] of quantities.entries())
    for (const [j, b] of quantities.entries()) {
      const expected = matrix[i]![j] === "1";
      const result = compare(quantity(a), quantity(b));
      assert.equal(quantitiesCompatible(a, b), expected);
      assert.equal(result.comparable, expected);
      assert.equal(result.deltas.length, Number(expected));
      if (!expected) assert.match(result.note!, /量纲/);
    }

  const clocks = [
    [],
    ["2026-01"],
    ["2026-01", "2026-02", "2026-03"],
    ["2025-01", "2025-02", "2025-03"],
    ["2024-01", "2024-02"],
    ["2026-03", "2026-04", "2026-05"],
  ];
  const series = (points: string[]): CrystalBoxPayload => {
    const p = { ...base, meta: { ...meta, clock_points: points } };
    if (points.length < 2) return p;
    return {
      ...p,
      clock: { kind: "series", points },
      columns: [
        ...columns,
        {
          key: "__clock_label",
          title: "时点",
          role: "clock",
          scalar: "string",
          suppressible: false,
        },
      ],
      rows: points.map((value, i) => ({ __clock_label: { value }, people: { value: i + 1 } })),
    };
  };
  const matches = ["110000", "110000", "003303", "003303", "000020", "003303"];
  for (const [i, a] of clocks.entries())
    for (const [j, b] of clocks.entries()) {
      const result = compare(series(a), series(b));
      const n = Number(matches[i]![j]);
      assert.equal(result.comparable, n > 0);
      assert.equal(result.deltas.length, n);
      if (!n) assert.match(result.note!, a.length > 1 && b.length > 1 ? /期数不同/ : /结构不同/);
      else if (a.length > 1)
        assert.deepEqual(
          result.deltas.map((d) => [d.clock_label, d.reference_clock_label]),
          a.map((point, k) => [point, b[k]]),
        );
    }

  // A period-over-period reference pairs by position, so sharing a label excuses no missing period.
  const months = ["2026-01", "2026-02", "2026-03"];
  for (const kind of ["mom", "yoy"] as const) {
    const against = (points: string[]) =>
      alignComparison(series(months), series(points), {
        kind,
        point_pairs: months.map((current_label, i) => ({
          current_label,
          reference_label: points[i]!,
        })),
        current_label: "本期",
        reference_label: "对照",
      });
    const short = against(["2026-01", "2026-02"]);
    assert.equal(short.comparable, false);
    assert.match(short.note!, /3 期 vs 2 期/);
    assert.deepEqual(short.deltas, []);
    assert.deepEqual(
      against(["2025-12", "2026-01", "2026-02"]).deltas.map((d) => d.reference_clock_label),
      ["2025-12", "2026-01", "2026-02"],
    );
  }

  const hidden = { people: { value: null, suppressed: true as const } };
  const masked = (mask: number) => ({
    ...base,
    rows: mask & 1 ? [hidden] : rows,
    overall_row: mask & 2 ? hidden : rows[0],
  });
  for (let a = 0; a < 4; a++)
    for (let b = 0; b < 4; b++) {
      const result = compare(masked(a), masked(b));
      const row = (a | b) & 1,
        overall = ((a | b) & 2) >> 1;
      assert.equal(result.deltas.length, 1 - row);
      assert.equal(result.overall_delta?.length ?? 0, 1 - overall);
      assert.equal(result.suppressed_delta_count, row + overall);
    }
});

test("律 5 · 修订字段遵守 3 × 3 × 16 继承真值表并拒绝零差异", () => {
  const params = (n: number) => [
    { name: "sample", type: "number" as const, title: "样本", default: n },
  ];
  const parent = env.registry.register(
    compileHybridUnit({
      ...certified,
      id: "official",
      domain: "父域",
      description: "官方说明",
      params: params(1),
      steps: [scan, aggregate],
    }),
  );
  const input = {
    id: "mine",
    version: "2",
    title: "修订人数",
    steps: [scan, { ...aggregate, measures: { people: count, previous: count, chosen: count } }],
  };
  for (const status of [undefined, "draft", "derived"] as const) {
    const prev: AnalysisUnit | undefined = status && {
      ...parent,
      id: input.id,
      space: "personal",
      status,
      description: "个人说明",
      domain: "个人域",
      params: params(2),
      primary_measure: "previous",
      ...(status === "derived" && {
        lineage: { parent_id: parent.id, parent_version: parent.version },
      }),
    };
    for (const basedOn of [undefined, null, parent]) {
      const resolved = basedOn === undefined && prev?.lineage ? parent : (basedOn ?? undefined);
      for (let mask = 0; mask < 16; mask++) {
        const result = compileMetricRevision(
          {
            ...input,
            ...(mask & 1 && { domain: "新域" }),
            ...(mask & 2 && { description: "新说明" }),
            ...(mask & 4 && { params: [] }),
            ...(mask & 8 && { primary_measure: "chosen" }),
          },
          { ...env, prev, parent: resolved },
        );
        const { unit, diff, columns, reading } = result;
        assert.equal(unit.domain, mask & 1 ? "新域" : status ? "个人域" : resolved?.domain);
        assert.equal(unit.description, mask & 2 ? "新说明" : status ? "个人说明" : undefined);
        assert.deepEqual(
          unit.params,
          mask & 4 ? [] : status ? params(2) : resolved ? params(1) : [],
        );
        const key = mask & 8 ? "chosen" : status ? "previous" : resolved ? "people" : undefined;
        assert.equal(unit.primary_measure, key);
        if (key) {
          assert.equal(columns.find((c) => c.key === key)?.title, input.title);
          assert.equal(reading.measures.find((m) => m.key === key)?.title, input.title);
        }
        assert.equal(unit.status, resolved ? "derived" : "draft");
        assert.equal(diff?.equivalence, resolved && "calculation");
        assert.deepEqual(
          [diff?.base.title, diff?.head.title],
          resolved ? [resolved.title, input.title] : [undefined, undefined],
        );
        assert.deepEqual(
          unit.lineage,
          resolved && { parent_id: parent.id, parent_version: parent.version },
        );
      }
    }
  }
  const removed = { ...parent, primary_measure: "removed" };
  const unique = { ...input, steps: [scan, { ...aggregate, measures: { fresh: count } }] };
  const inferred = compileMetricRevision(unique, { ...env, prev: removed, parent });
  assert.equal(inferred.unit.primary_measure, "fresh");
  assert.equal(inferred.columns.at(-1)?.title, input.title);
  assert.equal(inferred.reading.measures[0]?.title, input.title);
  assert.equal(
    compileMetricRevision(input, { ...env, prev: removed, parent }).unit.primary_measure,
    "people",
  );
  assert.throws(
    () => compileMetricRevision({ ...input, steps: [scan, aggregate] }, { ...env, parent }),
    failure("LIFECYCLE_INVALID"),
  );
});
