import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  crystallize,
  diffUnits,
  unfold,
  UnitRegistry,
  type ValidationContext,
} from "../src/engine/lifecycle.ts";
import { executeUnit, verifyAssertions } from "../src/engine/executor.ts";
import { KernelError } from "../src/protocol/types.ts";
import { narrateGraph } from "../src/engine/narrator.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import {
  buildFixture,
  col,
  eq,
  lit,
  orgHealthUnit,
  plain,
  promotedRetentionDraft,
  unit,
  VIEWERS,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const NOV: ClockSpec = { kind: "point", at: "2026-11" };

function validation(registry: UnitRegistry): ValidationContext {
  return { catalog: fx.catalog, registry, viewer: VIEWERS.all, clock: NOV, manifest: fx.manifest };
}

function sealRetention(registry: UnitRegistry): AnalysisUnit {
  const sealed = crystallize(promotedRetentionDraft(), {
    version: "1",
    lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
    validation: validation(registry),
  });
  if (!sealed.ok) assert.fail(JSON.stringify(sealed.diagnostics));
  return registry.register(sealed.unit);
}

const errorCodes = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof KernelError) return error.diagnostics.map((d) => d.code);
    throw error;
  }
  return [];
};

describe("UnitRegistry", () => {
  test("an overlay resolves one more unit without listing it or touching its base", () => {
    const base = new UnitRegistry();
    base.register(ytdTurnoverUnit());
    const unit = { ...promotedRetentionDraft(), id: "metric_0a1b2c3d", version: "draft" };
    const overlaid = base.overlay(unit);
    for (const registry of [overlaid, overlaid.clone()]) {
      assert.equal(registry.resolve(unit.id), unit);
      assert.equal(registry.resolve(unit.id, "draft"), unit);
      assert.equal(registry.resolve(unit.id, "1"), undefined);
      assert.ok(registry.resolve("ytd_voluntary_turnover_rate"));
      assert.deepEqual(registry.listSpace("personal"), []);
    }
    assert.equal(base.resolve(unit.id), undefined);
  });

  test("separates certified discovery from personal and project spaces", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit());
    registry.register(promotedRetentionDraft());
    registry.register({ ...promotedRetentionDraft(), id: "team_retention", space: "project" });
    assert.deepEqual(
      registry.listCertified().map((u) => u.id),
      ["ytd_voluntary_turnover_rate"],
    );
    assert.deepEqual(
      registry.listSpace("personal").map((u) => u.id),
      ["promoted_retention"],
    );
    assert.deepEqual(
      errorCodes(() => registry.register({ ...ytdTurnoverUnit("3"), space: "personal" })),
      ["LIFECYCLE_INVALID"],
    );
  });

  test("resolves the latest version unless a version is pinned", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit("1"));
    registry.register(ytdTurnoverUnit("2", ["voluntary", "mutual"]));
    assert.equal(registry.resolve("ytd_voluntary_turnover_rate")?.version, "2");
    assert.equal(registry.resolve("ytd_voluntary_turnover_rate", "1")?.version, "1");
    assert.deepEqual(registry.versions("ytd_voluntary_turnover_rate"), ["1", "2"]);
  });
});

describe("crystallize", () => {
  test("lifts literals into typed params and seals a certified unit", () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(registry);
    assert.equal(sealed.status, "certified");
    assert.equal(sealed.space, "certified");
    assert.deepEqual(sealed.params, [
      { name: "promo_year", type: "year", title: "晋升年份", default: 2025 },
    ]);
    const text = JSON.stringify(sealed.nodes);
    assert.ok(!text.includes("literal_year"));
    assert.equal(text.split('"param":"promo_year"').length - 1, 2);
    assert.equal(registry.listCertified()[0]?.id, "promoted_retention");
  });

  test("runs identically under default and overridden params", async () => {
    const registry = new UnitRegistry();
    const sealed = sealRetention(registry);
    const draftRun = await executeUnit({
      instance: fx.instance,
      unit: promotedRetentionDraft(),
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    const sealedRun = await executeUnit({
      instance: fx.instance,
      unit: sealed,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(draftRun.ok && sealedRun.ok);
    assert.deepEqual(plain(sealedRun.result.rows), plain(draftRun.result.rows));
    const callerRun = await executeUnit({
      instance: fx.instance,
      unit: unit(
        "caller",
        [{ id: "c", op: "call", unit_id: "promoted_retention", args: { promo_year: lit(2024) } }],
        "c",
      ),
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    const directRun = await executeUnit({
      instance: fx.instance,
      unit: sealed,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      params: { promo_year: 2024 },
    });
    assert.ok(callerRun.ok && directRun.ok);
    assert.deepEqual(plain(callerRun.result.rows), plain(directRun.result.rows));
    assert.notDeepEqual(plain(callerRun.result.rows), plain(sealedRun.result.rows));
  });

  test("rejects missing literals and units that fail type checking", () => {
    const registry = new UnitRegistry();
    const missing = crystallize(promotedRetentionDraft(), {
      version: "1",
      lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 1999 }],
      validation: validation(registry),
    });
    assert.ok(!missing.ok && missing.diagnostics[0]!.code === "LIFECYCLE_INVALID");
    const leaky = promotedRetentionDraft();
    leaky.nodes = leaky.nodes.map((n) =>
      n.id === "agg" ? { ...n, group_by: ["employee_id"] } : n,
    ) as AnalysisUnit["nodes"];
    const rejected = crystallize(leaky, {
      version: "1",
      lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
      validation: validation(registry),
    });
    assert.ok(
      !rejected.ok && rejected.diagnostics.some((d) => d.code === "IDENTITY_LEAK_FORBIDDEN"),
    );
  });

  test("attached regression assertions re-verify against live data", async () => {
    const registry = new UnitRegistry();
    const probe = await executeUnit({
      instance: fx.instance,
      unit: promotedRetentionDraft(),
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(probe.ok);
    const promoted = Number(plain(probe.result.rows)[0]!.promoted);
    const sealed = crystallize(promotedRetentionDraft(), {
      version: "1",
      lift_params: [{ name: "promo_year", type: "year", title: "晋升年份", value: 2025 }],
      assertions: [
        {
          id: "cohort_2025",
          description: "2025 晋升人数",
          clock: NOV,
          column: "promoted",
          expect: promoted,
        },
        {
          id: "cohort_wrong",
          description: "错误期望",
          clock: NOV,
          column: "promoted",
          expect: promoted + 1,
        },
      ],
      validation: validation(registry),
    });
    assert.ok(sealed.ok);
    if (!sealed.ok) return;
    const verified = await verifyAssertions({
      instance: fx.instance,
      unit: sealed.unit,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    });
    assert.ok(verified.ok);
    assert.deepEqual(verified.ok && verified.outcomes.map((o) => [o.id, o.passed]), [
      ["cohort_2025", true],
      ["cohort_wrong", false],
    ]);
  });
});

describe("unfold", () => {
  test("recursively expands calls into namespaced white-box nodes", () => {
    const registry = new UnitRegistry();
    sealRetention(registry);
    registry.register({
      ...unit(
        "retention_wrapper",
        [
          {
            id: "inner",
            op: "call",
            unit_id: "promoted_retention",
            version: "1",
            args: { promo_year: { kind: "param", name: "year" } },
          },
        ],
        "inner",
      ),
      params: [{ name: "year", type: "year", title: "年份", default: 2023 }],
      status: "certified",
      space: "certified",
    });
    const outer = unit(
      "outer",
      [{ id: "c24", op: "call", unit_id: "retention_wrapper", args: { year: lit(2024) } }],
      "c24",
    );
    const flat = unfold(outer, registry);
    assert.ok(flat.nodes.every((n) => n.op !== "call"));
    assert.equal(flat.output, "c24");
    assert.deepEqual(
      flat.nodes.map((n) => n.id),
      ["c24__inner__promo", "c24__inner__cohort", "c24__inner__joined", "c24"],
    );
    const promo = flat.nodes[0]!;
    assert.ok(promo.op === "scan" && promo.time.mode === "during");
    assert.deepEqual(promo.op === "scan" && promo.time.mode === "during" && promo.time.from, {
      kind: "start_of_year",
      of: { kind: "literal_year", value: 2024 },
    });
  });

  test("type-checked calls narrate the callee and keep governance inside it", () => {
    const registry = new UnitRegistry();
    sealRetention(registry);
    const caller = unit(
      "caller",
      [
        { id: "c", op: "call", unit_id: "promoted_retention", args: {} },
        { id: "unknown", op: "call", unit_id: "nope", args: {} },
      ],
      "c",
    );
    const bad = typeCheck({
      unit: caller,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(
      !bad.ok &&
        bad.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN" && d.node_id === "unknown"),
    );
    const ok = typeCheck({
      unit: { ...caller, nodes: caller.nodes.slice(0, 1) },
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.ok(ok.ok);
    if (!ok.ok) return;
    const steps = narrateGraph(ok.checked).steps;
    assert.ok(steps.some((s) => s.startsWith("引用官方指标「晋升人员保留率」")));
    assert.ok(
      steps.some((s) => s.startsWith("  · 【晋升队列】读取「晋升记录」：取2025 年全年的记录")),
    );
  });
});

describe("diffUnits", () => {
  const registry = new UnitRegistry();
  const certified = registry.register(ytdTurnoverUnit());

  test("diff groups a filter with its rewired consumers", () => {
    const derived = structuredClone(certified);
    const at = derived.nodes.findIndex((n) => n.id === "voluntary");
    const voluntary = derived.nodes[at]!;
    assert.ok(voluntary.op === "filter");
    voluntary.input = "org_a_only";
    derived.nodes.splice(at, 0, {
      id: "org_a_only",
      op: "filter",
      input: "leaves",
      predicate: eq(col("org_name"), lit("Org A")),
    });
    const diff = diffUnits(certified, derived, registry);
    assert.deepEqual(
      diff.entries.map((e) => [e.change, e.category, e.node_id]),
      [["added", "filter", "org_a_only"]],
    );
    assert.equal(
      diff.summary,
      "基于官方指标「YTD主动离职率」，新增限定条件：「org_name」等于“Org A”",
    );
  });

  test("a diff read under a catalog names columns by their titles where its sources agree", () => {
    const derived = structuredClone(certified);
    const voluntary = derived.nodes.find((n) => n.id === "voluntary")!;
    assert.ok(voluntary.op === "filter");
    voluntary.predicate = eq(col("org_name"), lit("Org A"));
    const catalog = structuredClone(fx.catalog);
    const sources = Object.values(catalog.sources).filter((s) => s.columns.org_name);
    assert.ok(sources.length > 1);
    const described = () =>
      diffUnits(certified, derived, registry, catalog).entries[0]!.description;

    for (const source of sources) source.columns.org_name!.title = "组织名称";
    assert.match(described(), /→ 「组织名称」等于“Org A”$/);
    sources[0]!.columns.org_name!.title = "归属组织";
    assert.match(described(), /→ 「org_name」等于“Org A”$/);
  });

  test("a diff read under a catalog calls an unnamed step by what it does, never by its id", () => {
    const derived = structuredClone(certified);
    derived.nodes.push({
      id: "top",
      op: "sort_limit",
      input: derived.output,
      order_by: [{ column: "org_name", direction: "asc" }],
      limit: 3,
    });
    derived.output = "top";
    const added = (catalog?: typeof fx.catalog) =>
      diffUnits(certified, derived, registry, catalog).entries.find((e) => e.change === "added")!
        .description;
    assert.equal(added(), "+ 新增步骤「top」");
    assert.equal(added(fx.catalog), "+ 新增步骤「排序并截取」");
  });

  test("diffs measures, grouping, org attribution, derives and params structurally", () => {
    const parent = registry.register({
      ...orgHealthUnit(),
      status: "certified",
      space: "certified",
      params: [{ name: "min_level", type: "number", title: "最低层级", default: 1 }],
    });
    const derived = structuredClone(parent);
    derived.params[0]!.default = 2;
    for (const n of derived.nodes) {
      if (n.id === "depth" && n.op === "aggregate")
        n.measures.min_depth = { op: "min", column: "management_level" };
      if (n.id === "enps_counts" && n.op === "survey_summarize") n.group_by = ["org_name"];
      if (n.id === "health" && n.op === "join") n.org_attribution = { mode: "right" };
    }
    derived.nodes.push({
      id: "flagged",
      op: "derive",
      input: "health",
      columns: {
        big: { expr: { kind: "binary", op: "gt", left: col("headcount"), right: lit(25) } },
      },
    });
    derived.output = "flagged";
    const diff = diffUnits(parent, derived, registry);
    assert.deepEqual(
      diff.entries.map((e) => [e.change, e.category, e.node_id]),
      [
        ["added", "derive", "flagged"],
        ["added", "measure", "depth"],
        ["modified", "group_by", "enps_counts"],
        ["modified", "org_attribution", "health"],
        ["modified", "param", ""],
      ],
    );
    assert.ok(diff.summary.startsWith("基于官方指标「组织结构健康度与 eNPS」，改动 5 处："));
    assert.equal(diff.unchanged_steps, parent.nodes.length - 3);
  });

  test("identical units diff to an unchanged summary", () => {
    const same = structuredClone(certified);
    const diff = diffUnits(certified, same, registry);
    assert.deepEqual(diff.entries, []);
    assert.equal(diff.summary, "基于官方指标「YTD主动离职率」，口径完全一致");
  });
});

describe("narrateGraph", () => {
  test("renders deterministic Chinese caliber steps", () => {
    const registry = new UnitRegistry();
    const checked = typeCheck({
      unit: orgHealthUnit(),
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.deptA,
      clock: { kind: "point", at: "2026-09" },
      manifest: fx.manifest,
    });
    assert.ok(checked.ok);
    if (!checked.ok) return;
    const report = narrateGraph(checked.checked);
    assert.deepEqual(narrateGraph(checked.checked), report);
    assert.equal(report.trust_badge, "draft");
    assert.equal(report.steps[0], "观察时点：2026-09");
    assert.equal(
      report.steps[1],
      "读取「员工月末快照」：取观察月末的记录；默认纳入规则：「员工类型」等于“regular”；按查看者权限限定为部门 10 及其下级；个人标识已在读取边界做会话级不可逆假名化，仅用于关联、去重与计数；实名字段已按权限移除",
    );
    assert.ok(
      report.steps.includes(
        "【部门 eNPS】左关联「eNPS 匿名问卷」（按「部门」匹配）；组织归属以左侧「月末快照组织」口径为准",
      ),
    );
    assert.ok(
      report.steps.includes("计算字段：「eNPS」= （「推荐者」 - 「贬损者」） × 100 ÷ 「答卷数」"),
    );
    assert.ok(report.steps.includes("小样本保护：支持样本数少于 5 的单元格自动隐藏"));
    assert.deepEqual(report.effective_dates, {
      观察时点: "2026-09",
      数据版本: "20261215T080000Z",
      "「员工月末快照」数据截至": "2026-12",
      "「eNPS 匿名问卷」数据截至": "2026-09-18",
    });
  });
});
