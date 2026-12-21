import { describe, expect, test } from "bun:test";
import { classifyPinIntent } from "@pa/kernel/protocol";
import type { AgentSessionView, CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  applyAgentEvent,
  applySaveIntent,
  assistantTurn,
  crystallizeAssistPrompt,
  defaultPinForm,
  defaultRelativeClock,
  cardLaunch,
  studioTarget,
  targetKey,
  targetSearch,
  parseLiftParamDrafts,
  parseMetricsParam,
  resolvedPinsBadge,
  saveArtifactInput,
  assertionOptions,
  liftOptions,
  suggestUnitId,
  suggestTileSize,
  turnsFromSession,
  userTurn,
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
  unit_id: "active_headcount",
  unit_version: "1.0.0",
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
    const org = { kind: "scoped" as const, organizations: ["产品与技术事业部"] };
    const scope = encodeURIComponent(JSON.stringify(org));
    expect(studioTarget({})).toBeNull();
    expect(studioTarget({ session: "s1" })).toBeNull();
    expect(studioTarget({ run: "r1", view: "v1" })).toEqual({ kind: "run", id: "r1", org: null });
    expect(studioTarget({ run: "r1", scope })).toEqual({ kind: "run", id: "r1", org });
    expect(studioTarget({ run: "r1", scope: "%7Bbad" })).toEqual({
      kind: "invalid",
      message: "组织范围无效",
    });
    expect(studioTarget({ artifact: "a1", view: "v1" })).toEqual({ kind: "artifact", id: "a1" });
    expect(studioTarget({ view: "v1", unit: "u1" })).toEqual({ kind: "view", id: "v1" });
    expect(studioTarget({ metrics: "a_b,c_d", unit: "u1" })).toEqual({
      kind: "metrics",
      ids: ["a_b", "c_d"],
    });
    expect(studioTarget({ metrics: "BAD!", unit: "u1" })).toEqual({ kind: "unit", id: "u1" });
    expect(studioTarget({ fork: "u1" })).toEqual({ kind: "fork", id: "u1" });
  });

  test("目标地址保留当前会话，运行地址带上组织范围，并可往返解析为同一目标", () => {
    const org = { kind: "scoped" as const, organizations: ["产品与技术事业部"] };
    const run = { kind: "run" as const, id: "r1", org };
    expect(targetSearch({ kind: "view", id: "v1" }, "s1")).toEqual({ session: "s1", view: "v1" });
    expect(targetSearch({ kind: "metrics", ids: ["a", "b"] }, undefined)).toEqual({
      metrics: "a,b",
    });
    expect(targetSearch({ kind: "run", id: "r1", org: null }, "s1")).toEqual({
      session: "s1",
      run: "r1",
    });
    expect(studioTarget(targetSearch(run, "s1"))).toEqual(run);
    expect(targetKey(run)).toBe("run:r1");
    expect(targetKey({ kind: "run", id: "r1", org: null })).toBe("run:r1");
    expect(targetKey({ kind: "metrics", ids: ["a", "b"] })).toBe("metrics:a,b");
  });

  test("目标按当前组织范围发起：运行直接读取，其余重新查询或回放已存视图", () => {
    const org = { kind: "scoped" as const, organizations: ["产品与技术事业部"] };
    expect(cardLaunch({ kind: "run", id: "r1", org }, org)).toEqual({ kind: "run", run_id: "r1" });
    expect(cardLaunch({ kind: "artifact", id: "a1" }, org)).toEqual({
      kind: "artifact",
      input: { artifact_id: "a1", org_override: org },
    });
    expect(cardLaunch({ kind: "view", id: "v1" }, null)).toEqual({
      kind: "query",
      input: { from: "v1" },
    });
    expect(cardLaunch({ kind: "metrics", ids: ["a", "b"] }, { kind: "all" })).toEqual({
      kind: "query",
      input: { metrics: [{ unit_id: "a" }, { unit_id: "b" }] },
    });
    for (const kind of ["unit", "fork"] as const)
      expect(cardLaunch({ kind, id: "u1" }, org)).toEqual({
        kind: "query",
        input: { metrics: ["u1"], org_override: org },
      });
  });

  test("applyAgentEvent 累积文本、更新工具状态并去重卡片", () => {
    let turns = [userTurn("u1", "在职人数"), assistantTurn("a1")];
    turns = applyAgentEvent(turns, { type: "text_delta", delta: "正在" });
    turns = applyAgentEvent(turns, { type: "text_delta", delta: "分析" });
    turns = applyAgentEvent(turns, {
      type: "tool_status",
      call_id: "c1",
      tool: "analyze",
      title: "运行分析",
      status: "running",
    });
    turns = applyAgentEvent(turns, {
      type: "tool_status",
      call_id: "c1",
      tool: "analyze",
      title: "运行分析",
      status: "succeeded",
    });
    turns = applyAgentEvent(turns, { type: "card", run_id: "run_1", payload });
    turns = applyAgentEvent(turns, { type: "card", run_id: "run_1", payload });
    turns = applyAgentEvent(turns, { type: "error", code: "MODEL_ERROR", message: "模型超时" });
    const last = turns.at(-1);
    expect(last?.text).toBe("正在分析");
    expect(last?.tools).toEqual([{ call_id: "c1", title: "运行分析", status: "succeeded" }]);
    expect(last?.cards.map((c) => c.run_id)).toEqual(["run_1"]);
    expect(last?.error).toBe("模型超时");
    expect(turns[0]?.text).toBe("在职人数");
  });

  test("saveArtifactInput 默认动态追踪，仅在相对时点模式下携带 relative_clock", () => {
    const form = defaultPinForm(payload);
    expect(saveArtifactInput("run_1", form)).toEqual({
      run_id: "run_1",
      title: "在职人数",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "latest",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
    });
    expect(saveArtifactInput("run_1", applySaveIntent(form, "snapshot", payload))).toEqual({
      run_id: "run_1",
      title: "在职人数",
      visibility: "private",
      logic_mode: "pinned",
      vintage_mode: "pinned",
      clock_mode: "fixed",
    });
    expect(
      saveArtifactInput("run_1", {
        ...form,
        clock_mode: "relative",
        relative: { kind: "trailing", count: 12, unit: "month" },
      }).relative_clock,
    ).toEqual({ kind: "trailing", count: 12, unit: "month" });
  });

  test("resolvedPinsBadge 以业务状态呈现动态追踪、定格快照与自定义规则", () => {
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
    ).toEqual({ label: "动态追踪", tone: "neutral" });
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "u", unit_version: "1" },
          vintage: { mode: "pinned", publication_version: "v2" },
          clock: { mode: "fixed" },
        } as Parameters<typeof resolvedPinsBadge>[0],
        metaStage,
      ),
    ).toEqual({ label: "定格快照 · 2026-11", tone: "success" });
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "u", unit_version: "1" },
          vintage: { mode: "latest", publication_version: "v2" },
          clock: { mode: "fixed" },
        } as Parameters<typeof resolvedPinsBadge>[0],
        metaStage,
      ),
    ).toEqual({ label: "自定义规则", tone: "neutral" });
  });

  test("applySaveIntent 与 classifyPinIntent 支持动态追踪与定格快照双意图及自动匹配相对时钟", () => {
    const certifiedPayload = {
      ...payload,
      trust_badge: "certified" as const,
      clock: { kind: "range" as const, from: "2026-06", to: "2026-11", grain: "month" as const },
      meta: { clock_points: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"] },
    } as unknown as CrystalBoxPayload;
    expect(defaultRelativeClock(certifiedPayload)).toEqual({
      kind: "trailing",
      count: 6,
      unit: "month",
    });

    const base = defaultPinForm(certifiedPayload);
    const dynamic = applySaveIntent(base, "live", certifiedPayload);
    expect(dynamic.logic_mode).toBe("follow");
    expect(dynamic.vintage_mode).toBe("latest");
    expect(dynamic.clock_mode).toBe("relative");
    expect(dynamic.relative).toEqual({ kind: "trailing", count: 6, unit: "month" });
    expect(classifyPinIntent(dynamic, "certified")).toBe("live");

    const snapshot = applySaveIntent(dynamic, "snapshot", certifiedPayload);
    expect(snapshot.logic_mode).toBe("pinned");
    expect(snapshot.vintage_mode).toBe("pinned");
    expect(snapshot.clock_mode).toBe("fixed");
    expect(classifyPinIntent(snapshot, "certified")).toBe("snapshot");

    expect(classifyPinIntent({ ...snapshot, vintage_mode: "latest" }, "certified")).toBe("custom");

    expect(defaultPinForm({ ...payload, trust_badge: "draft" }).logic_mode).toBe("pinned");
    expect(
      resolvedPinsBadge(
        {
          logic: { mode: "pinned", unit_id: "m", unit_version: "1" },
          vintage: { mode: "latest", publication_version: "v" },
          clock: { mode: "relative", clock_spec: { kind: "latest" } },
        },
        { trust_badge: "draft", meta: { clock_points: [] } },
      ).label,
    ).toBe("动态追踪");
    const derivedDynamic = applySaveIntent(defaultPinForm(payload), "live", payload);
    expect(derivedDynamic.logic_mode).toBe("pinned");
    expect(derivedDynamic.vintage_mode).toBe("latest");
    expect(derivedDynamic.clock_mode).toBe("relative");
    expect(classifyPinIntent(derivedDynamic, "derived")).toBe("live");
    expect(classifyPinIntent(derivedDynamic, "certified")).toBe("custom");
  });

  test("suggestTileSize 根据标量、宽表与图表自动匹配看板瓦片宽度", () => {
    const kpi = {
      ...payload,
      columns: [
        { key: "hc", title: "在职人数", scalar: "number", role: "measure", suppressible: true },
      ],
      rows: [{ hc: { value: 1200 } }],
    } as unknown as CrystalBoxPayload;
    expect(suggestTileSize(kpi)).toEqual({ w: 4, h: 4 });

    const wide = {
      ...payload,
      columns: [
        { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
        { key: "m1", title: "人数", scalar: "number", role: "measure", suppressible: true },
        { key: "m2", title: "FTE", scalar: "number", role: "measure", suppressible: true },
        { key: "m3", title: "离职率", scalar: "number", role: "measure", suppressible: true },
        { key: "m4", title: "敬业度", scalar: "number", role: "measure", suppressible: true },
      ],
    } as unknown as CrystalBoxPayload;
    expect(suggestTileSize(wide)).toEqual({ w: 12, h: 8 });
    expect(suggestTileSize(payload)).toEqual({ w: 6, h: 8 });
    expect(crystallizeAssistPrompt(payload)).toContain("在职人数");
    expect(crystallizeAssistPrompt(payload)).toContain("domain");
    expect(crystallizeAssistPrompt(payload)).toContain("primary_measure");
    expect(crystallizeAssistPrompt(payload)).toContain("certify_metric");
  });

  test("合成视图与外部非法标识都生成可用的业务标识", () => {
    for (const unit_id of ["view_deadbeef", "VIEW_DEADBEEF", "42/样例-ID"]) {
      const suggestion = suggestUnitId({ ...payload, unit_id });
      expect(suggestion).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(suggestion).not.toMatch(/^view_[0-9a-f]{8}$/);
    }
  });
  test("assertionOptions 跳过被隐藏单元格并以时点与维度定位行", () => {
    expect(assertionOptions(payload)[0]).toEqual({
      id: "headcount_baseline",
      description: "人数与认证时的取值一致",
      column: "headcount",
      row_where: { period_month: "2026-11", org_name: "Org B" },
      expect: 42,
    });
  });

  test("turnsFromSession 保留 redacted 标记与不可用卡片说明", () => {
    const session: AgentSessionView = {
      id: "s1",
      title: "历史对话",
      created_at: "2026-11-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      turns: [
        {
          id: 1,
          role: "user",
          content: "在职人数",
          created_at: "2026-11-01T00:00:00Z",
          cards: [],
        },
        {
          id: 2,
          role: "assistant",
          content: "当前账号权限或治理策略已变更，该历史回复已隐藏",
          redacted: true,
          created_at: "2026-11-01T00:00:01Z",
          cards: [{ run_id: "run_1", unavailable: true, reason: "该卡片已过期" }],
        },
      ],
    };
    expect(turnsFromSession(session)).toEqual([
      {
        key: "turn-1",
        role: "user",
        text: "在职人数",
        tools: [],
        cards: [],
        redacted: false,
      },
      {
        key: "turn-2",
        role: "assistant",
        text: "当前账号权限或治理策略已变更，该历史回复已隐藏",
        tools: [],
        cards: [{ run_id: "run_1", payload: null, reason: "该卡片已过期" }],
        redacted: true,
      },
    ]);
  });

  test("parseLiftParamDrafts 校验参数名、类型值转换与可选节点限定", () => {
    expect(parseLiftParamDrafts([])).toEqual({ ok: true, value: [] });
    expect(
      parseLiftParamDrafts([
        {
          key: "1",
          name: "target_city",
          type: "string",
          title: "目标城市",
          valueText: "上海",
          nodeIdsText: "filter_city, base",
        },
        {
          key: "2",
          name: "hire_year",
          type: "year",
          title: "入职年份",
          valueText: "2025",
          nodeIdsText: "",
        },
        {
          key: "3",
          name: "include_intern",
          type: "boolean",
          title: "包含实习生",
          valueText: "false",
          nodeIdsText: "",
        },
      ]),
    ).toEqual({
      ok: true,
      value: [
        {
          name: "target_city",
          type: "string",
          title: "目标城市",
          value: "上海",
          node_ids: ["filter_city", "base"],
        },
        { name: "hire_year", type: "year", title: "入职年份", value: 2025 },
        { name: "include_intern", type: "boolean", title: "包含实习生", value: false },
      ],
    });
    expect(
      parseLiftParamDrafts([
        {
          key: "1",
          name: "BadName",
          type: "string",
          title: "标题",
          valueText: "x",
          nodeIdsText: "",
        },
      ]).ok,
    ).toBe(false);
    expect(
      parseLiftParamDrafts([
        {
          key: "1",
          name: "hire_year",
          type: "year",
          title: "年份",
          valueText: "2025.5",
          nodeIdsText: "",
        },
      ]).ok,
    ).toBe(false);
    expect(
      parseLiftParamDrafts([
        {
          key: "1",
          name: "flag",
          type: "boolean",
          title: "开关",
          valueText: "yes",
          nodeIdsText: "",
        },
      ]).ok,
    ).toBe(false);
  });
});

test("提参候选按节点去重并跳过列名、标题和参数引用", () => {
  const fields = liftOptions({
    ...payload,
    hybrid_unit: {
      ...payload.hybrid_unit,
      steps: [
        {
          id: "filter_1",
          label: "筛选 2026",
          op: "filter",
          from: "base",
          where: "city = '上海' or city = '上海'",
        },
        {
          id: "filter_2",
          op: "filter",
          from: "filter_1",
          where: "age >= 30 and p2 = param(level)",
        },
      ],
    },
  });
  expect(fields.map((f) => [f.nodeIdsText, f.valueText, f.type])).toEqual([
    ["filter_1", "上海", "string"],
    ["filter_2", "30", "number"],
  ]);
});
