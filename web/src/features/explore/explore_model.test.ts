import { cardOf } from "../../../tests/agent_harness";
import { describe, expect, test } from "bun:test";
import { consoleRunUrl, consoleAttributionUrl, type CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  cardLaunch,
  savedMetricLaunch,
  certifiable,
  extractableMetric,
  exploreTarget,
  targetKey,
  targetSearch,
  parseMetricsParam,
  resolvedPinsBadge,
  rememberRun,
  validateExploreSearch,
} from "./explore_model";

const payload = {
  run_id: "run_1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数",
    space: "personal",
    metrics: [{ unit_id: "active_headcount", version: "1.0.0" }],
  },
  trust_badge: "derived",
  title: "在职人数",
  clock: { kind: "latest" },
  columns: [
    { key: "period_month", title: "月份", scalar: "string", role: "clock", suppressible: false },
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "headcount", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org A" },
      headcount: { value: null, suppressed: true },
    },
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org B" },
      headcount: { value: 42 },
    },
  ],
} as unknown as CrystalBoxPayload;

describe("explore_model", () => {
  test("多份名单与归因只沿用各自的定位信息", () => {
    const targets = [
      { measure: "high", row: 0, kind: "people" as const },
      { measure: "all", row: "overall" as const, kind: "records" as const },
    ];
    const params = new URL(
      consoleRunUrl("https://test.example", "run_1", [...targets, targets[0]!]),
    ).searchParams;
    const records = JSON.parse(params.get("records")!);
    expect(
      validateExploreSearch({ run: params.get("run"), records, dimension: "level" }),
    ).toMatchObject({ records: targets, dimension: undefined });
    const other = new URL(consoleAttributionUrl("https://test.example", "attr_1", "level"));
    expect(
      validateExploreSearch({
        ...Object.fromEntries(other.searchParams),
        records,
      }),
    ).toMatchObject({ dimension: "level", records: undefined });
    expect(
      validateExploreSearch({ run: "run_1", records: [...records, { ...targets[0], row: -1 }] })
        .records,
    ).toBeUndefined();
  });
  test("明细引用必须指定类型，同一位置的不同请求独立保留", () => {
    const point = { measure: "headcount", row: 0 };
    const run = "run_1";
    expect(validateExploreSearch({ run, records: [point] }).records).toBeUndefined();
    const records = [
      { ...point, kind: "people" as const },
      { ...point, kind: "records" as const },
    ];
    expect(validateExploreSearch({ run, records: [...records, records[0]] }).records).toEqual(
      records,
    );
  });
  test("validateExploreSearch 只保留非空字符串参数并支持 view、metrics 与 saved 页签", () => {
    expect(
      validateExploreSearch({
        unit: " active_headcount ",
        view: " org_health_snapshot ",
        metrics: "active_headcount,active_fte",
        artifact: 3,
        tab: "saved",
        irrelevant: "ignored",
      }),
    ).toEqual({
      unit: "active_headcount",
      view: "org_health_snapshot",
      metrics: "active_headcount,active_fte",
      tab: "saved",
    });
    expect(validateExploreSearch({ tab: "other" })).toEqual({ tab: undefined });
    expect(exploreTarget({ tab: "saved" })).toBeNull();
    expect(parseMetricsParam("active_headcount, active_fte, active_headcount, BAD!")).toEqual([
      "active_headcount",
      "active_fte",
    ]);
  });

  test("地址只指向一个目标：运行优先，其后依次为已存视图、官方视图、指标组合、单指标", () => {
    expect(exploreTarget({})).toBeNull();

    expect(exploreTarget({ run: "r1", view: "v1" })).toEqual({ kind: "run", id: "r1" });
    expect(exploreTarget({ artifact: "a1", view: "v1" })).toEqual({ kind: "artifact", id: "a1" });
    expect(exploreTarget({ view: "v1", unit: "u1" })).toEqual({ kind: "view", id: "v1" });
    expect(exploreTarget({ metrics: "a_b,c_d", unit: "u1" })).toEqual({
      kind: "metrics",
      ids: ["a_b", "c_d"],
    });
    expect(exploreTarget({ metrics: "BAD!", unit: "u1" })).toEqual({ kind: "unit", id: "u1" });
  });

  test("独立目标地址往返解析为同一目标", () => {
    const run = { kind: "run" as const, id: "r1" };
    expect(targetSearch({ kind: "view", id: "v1" })).toEqual({ view: "v1" });
    expect(targetSearch({ kind: "metrics", ids: ["a", "b"] })).toEqual({
      metrics: "a,b",
    });
    expect(targetSearch(run)).toEqual({ run: "r1" });
    expect(exploreTarget(targetSearch(run))).toEqual(run);
    expect(targetKey(run)).toBe("run:r1");
    expect(targetKey({ kind: "metrics", ids: ["a", "b"] })).toBe("metrics:a,b");
  });

  test("独立打开按资产定义构造对应的查询启动参数", () => {
    expect(cardLaunch({ kind: "unit", id: "u1" })).toEqual({
      kind: "query",
      input: { metrics: ["u1"] },
    });
    expect(cardLaunch({ kind: "artifact", id: "a1" })).toEqual({
      kind: "artifact",
      input: { artifact_id: "a1" },
    });
    expect(cardLaunch({ kind: "run", id: "r1" })).toEqual({ kind: "run", run_id: "r1" });
    expect(cardLaunch({ kind: "view", id: "v1" })).toEqual({
      kind: "query",
      input: { from: "v1" },
    });
    expect(cardLaunch({ kind: "metrics", ids: ["a", "b"] })).toEqual({
      kind: "query",
      input: { metrics: [{ unit_id: "a" }, { unit_id: "b" }] },
    });
  });

  test("提取后按新版本保留调用参数、输出别名与空分组，不继承局部标记或目录外组织", () => {
    const clock = { kind: "point" as const, at: "2025-12" };
    const sort = [{ column: "people", direction: "desc" as const }];
    const call = { params: { level: "P5" }, as: "people", measures: "primary" as const };
    const source: CrystalBoxPayload = {
      ...payload,
      view_spec: {
        ...payload.view_spec,
        metrics: [{ unit_id: "local_deadbeef", local: true, version: "local", ...call }],
        group_by: [],
        clock,
        sort,
        limit: 5,
        org_scope: [
          { kind: "scoped", organizations: ["Org A", "Org B"] },
          { kind: "scoped", department_ids: ["D1"] },
        ],
      },
    };
    expect(
      savedMetricLaunch(
        source,
        { metric_id: "m_new", version: "2" },
        {
          organizations: ["Org A", "Org C"],
          departments: [
            {
              department_id: "D1",
              department_name: "研发",
              department_id_path: "/D1/",
              organization: "Org A",
              parent_id: null,
            },
          ],
        },
      ),
    ).toEqual({
      kind: "query",
      input: {
        metrics: [{ unit_id: "m_new", version: "2", ...call }],
        group_by: [],
        clock,
        sort,
        limit: 5,
        org_scope: [
          { kind: "scoped", organizations: ["Org A"] },
          { kind: "scoped", department_ids: ["D1"] },
        ],
      },
    });
    for (const directory of [undefined, { organizations: ["Org A"], departments: [] }])
      expect(() =>
        savedMetricLaunch(source, { metric_id: "m_new", version: "2" }, directory),
      ).toThrow("重新选择组织范围");
  });

  test("提取后保留对照侧的显式清空与时间平移，拒绝丢弃整条不可见的组织子句", () => {
    const launch = (compare_to: CrystalBoxPayload["view_spec"]["compare_to"]) =>
      savedMetricLaunch(
        {
          ...payload,
          view_spec: {
            ...payload.view_spec,
            metrics: [{ unit_id: "local_deadbeef", local: true }],
            compare_to,
          },
        },
        { metric_id: "m_new", version: "1" },
        { organizations: ["Org A"], departments: [] },
      );
    for (const peer of [{ org_scope: null }, { shift: { months: -3 } }, "yoy"] as const)
      expect(launch(peer)).toHaveProperty("input.compare_to", peer);
    expect(() =>
      launch({
        org_scope: [
          { kind: "scoped", organizations: ["Org A"] },
          { kind: "scoped", organizations: ["Org B"] },
        ],
      }),
    ).toThrow("重新选择组织范围");
  });

  test("resolvedPinsBadge 以业务状态呈现随数据更新、固定不变与自定义更新", () => {
    const metaStage = {
      trust_badge: "certified" as const,
      meta: { clock_points: ["2026-11"] },
    };
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "follow", unit_id: "u", unit_version: "1" },
          vintage: { mode: "latest", publication_version: "v2" },
          clock: { mode: "relative" },
        } as Parameters<typeof resolvedPinsBadge>[0],
        metaStage,
      ),
    ).toEqual({ label: "随数据更新", tone: "neutral" });
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "u", unit_version: "1" },
          vintage: { mode: "pinned", publication_version: "v2" },
          clock: { mode: "fixed" },
        } as Parameters<typeof resolvedPinsBadge>[0],
        metaStage,
      ),
    ).toEqual({ label: "固定不变 · 2026年11月", tone: "success" });
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "u", unit_version: "1" },
          vintage: { mode: "latest", publication_version: "v2" },
          clock: { mode: "fixed" },
        } as Parameters<typeof resolvedPinsBadge>[0],
        metaStage,
      ),
    ).toEqual({ label: "自定义更新", tone: "neutral" });
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "m", unit_version: "1" },
          vintage: { mode: "latest", publication_version: "v" },
          clock: { mode: "relative", clock_spec: { kind: "latest" } },
        },
        { trust_badge: "draft", meta: { clock_points: [] } },
      ).label,
    ).toBe("随数据更新");
  });

  test("certifiable 只放行原样展示一个具名非官方指标的卡片，局部指标与筛选、多指标不直接发布", () => {
    const shown = (
      trust_badge: typeof payload.trust_badge,
      metric: { unit_id: string; local?: true },
      view: Partial<typeof payload.view_spec> = {},
    ) =>
      certifiable({
        ...payload,
        trust_badge,
        view_spec: { ...payload.view_spec, metrics: [metric], ...view },
      });
    expect(shown("draft", { unit_id: "m_0a1b2c3d" })).toBe(true);
    expect(shown("derived", { unit_id: "local_0a1b2c3d", local: true })).toBe(false);
    expect(shown("certified", { unit_id: "active_headcount" })).toBe(false);
    const filters = [{ column: "org", op: "eq", value: "Org A" }] as const;
    expect(shown("draft", { unit_id: "m_0a1b2c3d" }, { filters: [...filters] })).toBe(false);
    const metrics = [{ unit_id: "m_0a1b2c3d" }, { unit_id: "headcount" }];
    expect(shown("draft", { unit_id: "m_0a1b2c3d" }, { metrics })).toBe(false);
  });

  test("extractableMetric 只放行无筛选的单一局部指标卡片，并优先取局部指标定义名称", () => {
    const localCard = (
      metrics: typeof payload.view_spec.metrics,
      view: Partial<typeof payload.view_spec> = {},
      uses: Record<string, { unit_id: string; title: string; local?: true }> = {
        headcount: { unit_id: "local_0a1b2c3d", title: "研发部核心人数", local: true },
      },
    ) =>
      extractableMetric({
        ...payload,
        title: "研发部核心人数（按组织）",
        trust_badge: "draft",
        view_spec: { ...payload.view_spec, metrics, ...view },
        reading: {
          measures: [],
          figures: {},
          rows: {},
          result: [],
          uses,
        } as unknown as CrystalBoxPayload["reading"],
      });

    expect(localCard([{ unit_id: "local_0a1b2c3d", local: true }])).toEqual({
      unit_id: "local_0a1b2c3d",
      title: "研发部核心人数",
    });
    expect(localCard([{ unit_id: "local_0a1b2c3d", local: true }], {}, {})).toEqual({
      unit_id: "local_0a1b2c3d",
      title: "研发部核心人数（按组织）",
    });
    expect(localCard([{ unit_id: "m_0a1b2c3d" }])).toBeUndefined();
    expect(
      localCard([{ unit_id: "local_0a1b2c3d", local: true }], {
        filters: [{ column: "org_name", op: "eq", value: "Org A" }],
      }),
    ).toBeUndefined();
    expect(
      localCard([{ unit_id: "local_0a1b2c3d", local: true }, { unit_id: "active_headcount" }]),
    ).toBeUndefined();
  });

  test("最近打开按运行去重并限定为最新二十项", () => {
    let runs = rememberRun([], cardOf("a"));
    for (let i = 0; i < 21; i++) runs = rememberRun(runs, cardOf(String(i)));
    runs = rememberRun(runs, cardOf("12"));
    expect(runs).toHaveLength(20);
    expect(runs.filter((r) => r.run_id === "12")).toHaveLength(1);
    expect(runs[0]).toMatchObject({ run_id: "12", detail: "2026年11月 · 按组织" });
    expect(runs.at(-1)?.run_id).toBe("1");
  });
});
