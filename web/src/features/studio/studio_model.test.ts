import { describe, expect, test } from "bun:test";
import type { AgentSessionView } from "@pa/server/console-protocol";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  applyAgentEvent,
  assistantTurn,
  crystallizeAssistPrompt,
  cardLaunch,
  certifiable,
  inheritableOrgScope,
  studioTarget,
  targetKey,
  targetSearch,
  parseMetricsParam,
  resolvedPinsBadge,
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
    for (const kind of ["unit", "fork"] as const)
      expect(cardLaunch({ kind, id: "u1" }, org)).toEqual({
        kind: "query",
        input: { metrics: ["u1"], org_scope: org },
      });
  });

  test("inheritableOrgScope 只沿用当前目录可见的组织范围，超出目录的共享范围不污染新查询", () => {
    const dir = {
      organizations: ["Org A"],
      departments: [
        {
          department_id: "D1",
          department_name: "研发部",
          department_id_path: "/D1/",
          organization: "Org A",
          parent_id: null,
        },
      ],
    };
    const visible = [{ kind: "scoped" as const, organizations: ["Org A"], department_ids: ["D1"] }];
    const foreignOrg = [{ kind: "scoped" as const, organizations: ["Org B"] }];
    const foreignDept = [{ kind: "scoped" as const, department_ids: ["D99"] }];
    expect(inheritableOrgScope(visible, dir)).toEqual(visible);
    expect(inheritableOrgScope(foreignOrg, dir)).toBeNull();
    expect(inheritableOrgScope(foreignDept, dir)).toBeNull();
    expect(inheritableOrgScope(visible, undefined)).toBeNull();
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
  });

  test("certifiable 只放行具名的非官方指标，临时配方须先保存命名", () => {
    const shown = (trust_badge: typeof payload.trust_badge, unit_id: string) =>
      certifiable({
        ...payload,
        trust_badge,
        view_spec: { ...payload.view_spec, metrics: [{ unit_id }] },
      });
    expect(shown("draft", "m_0a1b2c3d")).toBe(true);
    expect(shown("derived", "metric_0a1b2c3d")).toBe(false);
    expect(shown("certified", "active_headcount")).toBe(false);
  });

  test("crystallizeAssistPrompt 交代目标指标与需要补齐的认证字段", () => {
    expect(crystallizeAssistPrompt(payload)).toContain("在职人数");
    expect(crystallizeAssistPrompt(payload)).toContain("domain");
    expect(crystallizeAssistPrompt(payload)).toContain("primary_measure");
    expect(crystallizeAssistPrompt(payload)).toContain("certify_metric");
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

  test("turnsFromSession 带上失败轮次的原因", () => {
    const session: AgentSessionView = {
      id: "s1",
      title: "历史对话",
      created_at: "2026-12-22T00:00:00Z",
      updated_at: "2026-12-22T00:00:00Z",
      turns: [
        {
          id: 2,
          role: "assistant",
          content: "",
          status: "failed",
          error: { code: "INTERRUPTED", message: "服务重启或连接异常导致任务中断" },
          created_at: "2026-12-22T00:00:01Z",
          cards: [],
        },
      ],
    };
    expect(turnsFromSession(session)).toEqual([
      {
        key: "turn-2",
        role: "assistant",
        text: "",
        tools: [],
        cards: [],
        error: "服务重启或连接异常导致任务中断",
        redacted: false,
      },
    ]);
  });
});
