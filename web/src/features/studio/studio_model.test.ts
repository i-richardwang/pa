import { describe, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  certifyAssistPrompt,
  cardLaunch,
  savedMetricLaunch,
  certifiable,
  extractableMetric,
  followupEdit,
  inheritableOrgScope,
  studioTarget,
  targetKey,
  targetSearch,
  parseMetricsParam,
  resolvedPinsBadge,
  studioLedger,
  validateStudioSearch,
} from "./studio_model";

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

describe("studio_model", () => {
  test("validateStudioSearch 只保留非空字符串参数并支持 view 与 metrics", () => {
    expect(
      validateStudioSearch({
        unit: " active_headcount ",
        view: " org_health_snapshot ",
        metrics: "active_headcount,active_fte",
        artifact: 3,
        fork: "",
      }),
    ).toEqual({
      unit: "active_headcount",
      view: "org_health_snapshot",
      metrics: "active_headcount,active_fte",
    });
    expect(parseMetricsParam("active_headcount, active_fte, active_headcount, BAD!")).toEqual([
      "active_headcount",
      "active_fte",
    ]);
  });

  test("地址只指向一个目标：运行优先，其后依次为已存视图、官方视图、指标组合、单指标与派生", () => {
    expect(studioTarget({})).toBeNull();
    expect(studioTarget({ session: "s1" })).toBeNull();
    expect(studioTarget({ run: "r1", view: "v1" })).toEqual({ kind: "run", id: "r1" });
    expect(studioTarget({ artifact: "a1", view: "v1" })).toEqual({ kind: "artifact", id: "a1" });
    expect(studioTarget({ view: "v1", unit: "u1" })).toEqual({ kind: "view", id: "v1" });
    expect(studioTarget({ metrics: "a_b,c_d", unit: "u1" })).toEqual({
      kind: "metrics",
      ids: ["a_b", "c_d"],
    });
    expect(studioTarget({ metrics: "BAD!", unit: "u1" })).toEqual({ kind: "unit", id: "u1" });
    expect(studioTarget({ fork: "u1" })).toEqual({ kind: "fork", id: "u1" });
    expect(studioTarget({ fork: "u1@2" })).toEqual({ kind: "fork", id: "u1", version: "2" });
  });

  test("目标地址保留当前会话，并可往返解析为同一目标", () => {
    const run = { kind: "run" as const, id: "r1" };
    expect(targetSearch({ kind: "view", id: "v1" }, "s1")).toEqual({ session: "s1", view: "v1" });
    expect(targetSearch({ kind: "metrics", ids: ["a", "b"] }, undefined)).toEqual({
      metrics: "a,b",
    });
    expect(targetSearch(run, "s1")).toEqual({ session: "s1", run: "r1" });
    expect(studioTarget(targetSearch(run, "s1"))).toEqual(run);
    expect(targetKey(run)).toBe("run:r1");
    const fork = { kind: "fork" as const, id: "u1", version: "2" };
    expect(studioTarget(targetSearch(fork, "s1"))).toEqual(fork);
    expect(targetKey(fork)).not.toBe(targetKey({ kind: "fork", id: "u1" }));
    expect(targetKey({ kind: "metrics", ids: ["a", "b"] })).toBe("metrics:a,b");
  });

  test("目标按当前组织范围发起：运行直接读取，其余重新查询或回放已存视图", () => {
    const org = [{ kind: "scoped" as const, organizations: ["产品与技术事业部"] }];
    expect(cardLaunch({ kind: "run", id: "r1" }, org)).toEqual({ kind: "run", run_id: "r1" });
    expect(cardLaunch({ kind: "artifact", id: "a1" }, org)).toEqual({
      kind: "artifact",
      input: { artifact_id: "a1", org_scope: org },
    });
    expect(cardLaunch({ kind: "view", id: "v1" }, null)).toEqual({
      kind: "query",
      input: { from: "v1" },
    });
    expect(cardLaunch({ kind: "metrics", ids: ["a", "b"] }, null)).toEqual({
      kind: "query",
      input: { metrics: [{ unit_id: "a" }, { unit_id: "b" }] },
    });
    expect(cardLaunch({ kind: "unit", id: "u1" }, org)).toEqual({
      kind: "query",
      input: { metrics: ["u1"], org_scope: org },
    });
    expect(cardLaunch({ kind: "fork", id: "u1" }, org)).toEqual({
      kind: "query",
      input: { metrics: [{ unit_id: "u1" }], org_scope: org },
    });
    expect(cardLaunch({ kind: "fork", id: "u1", version: "2" }, null)).toEqual({
      kind: "query",
      input: { metrics: [{ unit_id: "u1", version: "2" }] },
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

  test("inheritableOrgScope 只沿用当前目录可见的合法范围，排除历史遗留的 represents_org 部门与归档部门", () => {
    const dir = {
      organizations: ["产品与技术事业部"],
      departments: [
        {
          department_id: "technology",
          department_name: "产品与技术事业部",
          department_id_path: "/technology/",
          organization: "产品与技术事业部",
          parent_id: null,
          represents_org: "产品与技术事业部",
        },
        {
          department_id: "engineering",
          department_name: "工程研发",
          department_id_path: "/technology/engineering/",
          organization: "产品与技术事业部",
          parent_id: "technology",
        },
      ],
    };
    const orgScope = [{ kind: "scoped" as const, organizations: ["产品与技术事业部"] }];
    const deptScope = [{ kind: "scoped" as const, department_ids: ["engineering"] }];
    const combinedScope = [
      {
        kind: "scoped" as const,
        organizations: ["产品与技术事业部"],
        department_ids: ["engineering"],
      },
    ];
    const legacyRepDept = [{ kind: "scoped" as const, department_ids: ["technology"] }];
    const legacyArchivedDept = [{ kind: "scoped" as const, department_ids: ["legacy_support"] }];
    const foreignOrg = [{ kind: "scoped" as const, organizations: ["企业职能中心"] }];

    expect(inheritableOrgScope(orgScope, dir)).toEqual(orgScope);
    expect(inheritableOrgScope(deptScope, dir)).toEqual(deptScope);
    expect(inheritableOrgScope(combinedScope, dir)).toEqual(combinedScope);
    expect(inheritableOrgScope(legacyRepDept, dir)).toBeNull();
    expect(inheritableOrgScope(legacyArchivedDept, dir)).toBeNull();
    expect(inheritableOrgScope(foreignOrg, dir)).toBeNull();
    expect(inheritableOrgScope(orgScope, undefined)).toBeNull();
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

  test("certifyAssistPrompt 只请 AI 起草名称与说明，不改计算方法", () => {
    const prompt = certifyAssistPrompt(payload);
    expect(prompt).toContain("把当前分析「在职人数」发布为官方指标，计算方法保持不变");
    expect(prompt).toContain("certify_metric");
    expect(prompt).not.toMatch(/lift_params|primary_measure|断言|校验用例/);
  });

  test("账本把手动打开的卡片与对话中的卡片并成一列：按时间倒序，同一次运行只列一行并仍算对话中的", () => {
    const opened = (run_id: string, at: number) => ({
      at,
      card: {
        ...payload,
        run_id,
        title: `手动 ${run_id}`,
        meta: { ...payload.meta, clock_points: ["2026-11"] },
      },
    });
    const shown = (run_id: string, at: number) => ({
      run_id,
      at: new Date(at).toISOString(),
      title: `对话 ${run_id}`,
      trust_badge: "certified" as const,
      row_count: 1,
    });
    const items = studioLedger(
      [opened("run_a", 1_000), opened("run_b", 3_000), opened("run_c", 9_000)],
      [shown("run_c", 2_000), shown("run_d", 4_000)],
    );
    expect(items.map((i) => [i.run_id, i.shown, i.point, i.title])).toEqual([
      ["run_d", true, undefined, "对话 run_d"],
      ["run_b", false, "2026-11", "手动 run_b"],
      ["run_c", true, "2026-11", "手动 run_c"],
      ["run_a", false, "2026-11", "手动 run_a"],
    ]);
  });

  test("归因在账本中自成一条，并记下打开时应显示的卡片", () => {
    const [item] = studioLedger(
      [],
      [
        {
          run_id: "attr_a",
          base_run_id: "run_a",
          title: "在职人数 · 归因拆解",
          trust_badge: "certified",
          row_count: 2,
          at: new Date(1_000).toISOString(),
        },
      ],
    );
    expect(item).toMatchObject({ run_id: "attr_a", base_run_id: "run_a", shown: true });
  });

  test("下一步分析对应一次重算：拆分、同环比与官方指标各改一项", () => {
    const step = { run_id: "r1", label: "", prompt: "" };
    expect(followupEdit({ ...step, kind: "group_by", group_by: ["level"] })).toEqual({
      run_id: "r1",
      group_by: ["level"],
    });
    expect(followupEdit({ ...step, kind: "compare_to", compare_to: "yoy" })).toEqual({
      run_id: "r1",
      compare_to: "yoy",
    });
    expect(followupEdit({ ...step, kind: "baseline" })).toEqual({
      run_id: "r1",
      compare_to: "baseline",
    });
  });
});
