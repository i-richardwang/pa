import { describe, expect, test } from "bun:test";
import type { App } from "@modelcontextprotocol/ext-apps";
import type {
  AttributionPayload,
  CanonicalHybridUnit,
  CrystalBoxPayload,
  ScopedOrgScope,
} from "@pa/kernel/protocol";
import { createCrystalCard, WAITING_STATUS } from "./crystal_card.ts";
import { UNTOLD } from "../../tests/definitions.ts";

const recipe: CanonicalHybridUnit = {
  id: "headcount_derived",
  title: "派生在职人数",
  version: "1",
  status: "derived",
  space: "personal",
  params: [],
  steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
  output: "base",
};

const payload: CrystalBoxPayload = {
  run_id: "run-2",
  view_spec: {
    id: "view_00000000",
    title: "派生在职人数",
    space: "personal",
    metrics: [{ unit_id: "headcount_derived", version: "1" }],
  },
  trust_badge: "derived",
  title: "派生在职人数",
  clock: { kind: "point", at: "2026-11" },
  publication_version: "v1",
  effective_watermarks: {},
  columns: [
    { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "hc", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [{ org: { value: "Org A" }, hc: { value: 3 } }],
  meta: {
    vintage: "v1",
    clock_points: ["2026-11"],
    effective_watermarks: {},
    suppressed_cell_count: 0,
  },
  reading: UNTOLD,
  run_facts: {
    bound_params: {},
    clock_points: ["2026-11"],
    watermarks: [],
    view_filters: [],
    gates: [],
  },
};

const attribution: AttributionPayload = {
  run_id: "attr_1",
  base_run_id: "run_a",
  calculation: "各组贡献之和为整体差值。",
  mode: "structure",
  title: "派生在职人数 · 归因拆解",
  trust_badge: "derived",
  publication_version: "v1",
  measure: { default_dimension: "org", key: "hc", title: "人数" },
  measures: [
    { default_dimension: "org", key: "hc", title: "人数" },
    { default_dimension: "org", key: "rate", title: "离职率" },
  ],
  current_label: "2026-11",
  current_total: 3,
  dimensions: [],
  available_dimensions: [{ key: "org", title: "组织" }],
};

type ToolResult = Awaited<ReturnType<App["callServerTool"]>>;
type Call = {
  name: string;
  arguments: Record<string, unknown>;
  signal: AbortSignal;
  answer: (result: Partial<ToolResult>) => Promise<void>;
};

/** Settles everything a delivered answer leads to. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const delivery = (run_id: string, widget_token?: string, extra: object = {}) => ({
  content: [],
  _meta: { payload: { ...payload, run_id, ...extra }, ...(widget_token && { widget_token }) },
});

function widget(app: Partial<Parameters<typeof createCrystalCard>[0]> = {}) {
  const calls: Call[] = [];
  const copied: string[] = [];
  const getHostCapabilities = app.getHostCapabilities ?? (() => ({ serverTools: {} }));
  const card = createCrystalCard(
    {
      getHostCapabilities,
      requestDisplayMode: async () => ({ mode: "inline" }),
      // Like the MCP client, rejects as soon as the caller aborts.
      callServerTool: (params, options) =>
        new Promise((resolve, reject) => {
          const signal = options!.signal!;
          signal.addEventListener("abort", () => reject(signal.reason));
          calls.push({
            name: params.name,
            arguments: params.arguments ?? {},
            signal,
            answer: (result) => {
              resolve(result as ToolResult);
              return settle();
            },
          });
        }),
      ...app,
    },
    {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      download: { document: {} as Document, url: URL },
    },
  );
  card.store.set({ capabilities: getHostCapabilities(), connected: true });
  return {
    ...card,
    calls,
    copied,
    host: () => card.host(card.store.get()),
    state: card.store.get,
    runId: () => card.store.get().payload?.run_id,
  };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => "answered",
    (error: Error) => error.name,
  );

const TOKEN_CAPABILITIES = [
  "edit",
  "listDimensionValues",
  "compareBaseline",
  "metricRecipe",
  "explain",
  "exportCsv",
] as const;

describe("crystal_card", () => {
  test("仅能打开链接的宿主无需凭证即可跳转，链接只携带当前运行和可见单元格坐标", async () => {
    const links: string[] = [];
    const { lifecycle, host, calls, state } = widget({
      getHostCapabilities: () => ({ openLinks: {} }),
      openLink: async ({ url }) => {
        links.push(url);
        return { isError: true };
      },
    });
    const result = (console_url: string) => {
      const card = delivery("run_a", undefined, {
        columns: [
          payload.columns[0],
          {
            ...payload.columns[1],
            drilldown: { kind: "people", dimensions: ["org"] },
          },
        ],
        rows: [...payload.rows, { org: { value: "Org B" }, hc: { value: null, suppressed: true } }],
      });
      return {
        ...card,
        _meta: {
          ...card._meta,
          widget_context: {
            dimensions: [],
            org_hierarchy: [],
            membership_only: false,
            org_directory: { organizations: [], departments: [] },
            available_metrics: [],
            console_url,
          },
        },
      };
    };
    const address = "https://pa.example/explore?run=run_a";
    const input = { measure: "hc", row: 0 };
    const target = { ...input, kind: "people" as const };
    const answer = result(address);
    lifecycle.onToolResult({ ...answer, _meta: { ...answer._meta, records: [target] } });
    expect(state().records).toEqual([target]);
    await host().openRecordsLink!(input);
    await host().openRecordsLink!(target);
    expect(links[0]).toBe(links[1]);
    expect(JSON.parse(new URL(links[0]!).searchParams.get("records")!)).toEqual([target]);
    links.length = 0;
    lifecycle.onToolResult(result(address));
    expect(state().records).toBeUndefined();
    expect(host().drilldown).toBeUndefined();
    const open = host().openRecordsLink!;
    await open({ ...input, row: 1 });
    await open({ ...input, row: "overall" });
    await open({ ...input, measure: "org" });
    expect(links).toHaveLength(0);
    await open(input);
    expect(JSON.parse(new URL(links[0]!).searchParams.get("records")!)).toEqual([target]);
    expect(calls).toHaveLength(0);
    expect(state().actionError).toContain("PA Studio");
    host().feedback!.dismiss!();
    expect(state().actionError).toBeNull();
    for (const url of [
      "javascript:alert(1)",
      "https://pa.example/explore?run=run_b",
      `${address}&more=1`,
      "https://user@pa.example/explore?run=run_a",
    ]) {
      lifecycle.onToolResult(result(url));
      expect(host().openRecordsLink).toBeUndefined();
    }
    await open(input);
    expect(links).toHaveLength(1);
    const unsupported = widget();
    unsupported.lifecycle.onToolResult(result(address));
    expect(unsupported.host().openRecordsLink).toBeUndefined();
  });

  test("卡片有凭证但宿主未声明工具转发时，照常阅读，不提供任何服务端操作", () => {
    for (const capabilities of [undefined, {}, { openLinks: {} }]) {
      const { lifecycle, host, calls, state } = widget({
        getHostCapabilities: () => capabilities,
      });
      lifecycle.onToolResult(delivery("run_a", "tok_a"));
      expect(state().payload).toMatchObject({ run_id: "run_a", rows: payload.rows });
      for (const capability of TOKEN_CAPABILITIES) expect(capability in host()).toBe(false);
      expect(host().copyText).toBeDefined();
      expect(state().contextSync).toBeNull();
      lifecycle.onToolResult({
        content: [],
        _meta: { payload: attribution, widget_token: "tok_a" },
      });
      expect(state().payload).toEqual(attribution);
      expect(host().explain).toBeUndefined();
      expect(calls).toHaveLength(0);
    }
  });
  test("完整定义只从卡片私有载荷读取，兼容仅有 YAML 的旧载荷", async () => {
    const { lifecycle, host, calls } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const load = () => host().metricRecipe!("hc", new AbortController().signal);
    const sql = { blocks: [{ text: "SELECT 1;" }] };
    for (const payload of [{ recipe, sql }, { recipe }]) {
      const result = load();
      const call = calls.at(-1)!;
      expect(call).toMatchObject({
        name: "metric_recipe",
        arguments: { run_id: "run_a", widget_token: "tok_a", measure: "hc" },
      });
      await call.answer({ content: [], _meta: { payload } });
      expect(await result).toEqual(payload);
    }
    const rejected = load().catch((error: Error) => error.message);
    await calls.at(-1)!.answer({ content: [], structuredContent: { recipe, sql } });
    expect(await rejected).toContain("指标定义无法显示");
  });
  test("没有卡片凭证时不提供任何须服务端授权的能力，其余能力保留", () => {
    const { lifecycle, host, state } = widget();
    lifecycle.onToolResult(delivery("run_a"));
    for (const capability of TOKEN_CAPABILITIES) expect(capability in host()).toBe(false);
    expect(host().copyText).toBeDefined();
    expect(state().contextSync).toBeNull();

    lifecycle.onToolResult(delivery("run_b", "tok_b"));
    for (const capability of TOKEN_CAPABILITIES)
      expect(host()[capability]).toBeInstanceOf(Function);
  });

  test("重算携带卡片凭证；结果换上新卡片与它自己的凭证和组织范围", async () => {
    const { lifecycle, host, calls, state, runId } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const org_scope: ScopedOrgScope = { kind: "scoped", organizations: ["Org A"] };
    host().edit!({ org_scope: [org_scope] });
    expect(calls[0]).toMatchObject({
      name: "rerun_card",
      arguments: { run_id: "run_a", widget_token: "tok_a", org_scope: [org_scope] },
    });
    expect(state().busy).toBe(true);
    const view_spec = { ...payload.view_spec, org_scope: [org_scope] };
    await calls[0]!.answer(delivery("run_b", "tok_b", { view_spec }));
    expect(state()).toMatchObject({ busy: false, widgetToken: "tok_b", delivery: 1 });
    expect(state().payload).toMatchObject({ view_spec: { org_scope: [org_scope] } });
    expect(runId()).toBe("run_b");
  });

  test("排名冲突只交回已验证的候选，保留卡片与凭证等待用户选择", async () => {
    const { lifecycle, host, calls, state, runId } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const ranking = { limit: 1, removed: ["org"], options: [{ key: "level", title: "职级" }] };
    const choices: unknown[] = [];
    const ask = () => host().edit!({ group_by: ["level"] }, (value) => choices.push(value));
    const conflict = (value: unknown) => ({
      isError: true,
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({
            disposition: "ask_user",
            diagnostics: [{ ranking: value, message: "请重选排名" }],
          }),
        },
      ],
    });
    ask();
    await calls[0]!.answer(conflict(ranking));
    expect(choices).toEqual([ranking]);
    expect(calls).toHaveLength(1);
    expect(runId()).toBe("run_a");
    expect(state()).toMatchObject({ busy: false, widgetToken: "tok_a", actionError: null });
    ask();
    await calls[1]!.answer(conflict({ ...ranking, options: [{ title: "缺少列名" }] }));
    expect(choices).toHaveLength(1);
    expect(host().feedback?.error).toBe("请重选排名");
  });

  test("新编辑中止上一次重算；重算失败只报错，不动屏幕上的卡片", async () => {
    const { lifecycle, host, calls, state, runId } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    host().edit!({ limit: 1 });
    host().edit!({ limit: 2 });
    await settle();
    expect(calls.map((call) => call.signal.aborted)).toEqual([true, false]);
    expect(state()).toMatchObject({ busy: true, actionError: null });
    await calls[1]!.answer({ isError: true, content: [{ type: "text", text: "无权访问" }] });
    expect(state()).toMatchObject({ busy: false, actionError: "无权访问" });
    expect(runId()).toBe("run_a");
  });

  test("凭证过期后收起服务端操作，保留卡片和原因", async () => {
    const { lifecycle, host, calls, runId, state } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    host().edit!({ limit: 1 });
    const text = JSON.stringify({ code: "FORBIDDEN", message: "这张卡片已过期" });
    await calls[0]!.answer({ isError: true, content: [{ type: "text", text }] });
    expect(runId()).toBe("run_a");
    for (const capability of TOKEN_CAPABILITIES) expect(capability in host()).toBe(false);
    expect(state().contextSync).toBeNull();
    expect(host().feedback).toMatchObject({ error: "这张卡片已过期", dismiss: undefined });

    lifecycle.onToolResult(delivery("run_b", "tok_b"));
    expect(host().feedback?.error).toBeNull();
    expect(host().edit).toBeInstanceOf(Function);
  });

  test("换卡时中止旧卡片的候选值、基线对比、重算与导出", async () => {
    const { lifecycle, host, calls, state, runId } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const reader = new AbortController();
    const values = outcome(host().listDimensionValues!("org", reader.signal));
    const baseline = outcome(host().compareBaseline!(reader.signal));
    host().exportCsv!();
    host().edit!({ limit: 1 });
    expect(calls.map((call) => call.name)).toEqual([
      "list_dimension_values",
      "compare_baseline",
      "export_csv",
      "rerun_card",
    ]);
    lifecycle.onToolResult(delivery("run_b", "tok_b"));
    expect(calls.map((call) => call.signal.aborted)).toEqual([true, true, true, true]);
    expect(await Promise.all([values, baseline])).toEqual(["AbortError", "AbortError"]);
    expect(reader.signal.aborted).toBe(false);
    expect(runId()).toBe("run_b");
    expect(state()).toMatchObject({ busy: false, actionError: null, actionNotice: null });

    // The next card reads under its own lifetime, and the caller can still end a read alone.
    const next = outcome(host().listDimensionValues!("org", reader.signal));
    expect(calls[4]!.arguments).toEqual({ run_id: "run_b", widget_token: "tok_b", column: "org" });
    expect(calls[4]!.signal.aborted).toBe(false);
    reader.abort();
    expect(await next).toBe("AbortError");
  });

  test("归因拆解沿用卡片凭证；对话直接送来的归因可以上屏，换指标时向它解释的卡片重新要", async () => {
    const { lifecycle, host, calls, state } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const { signal } = new AbortController();
    const inline = host().explain!({ measure: "hc" }, signal);
    expect(calls[0]).toMatchObject({
      name: "explain_card",
      arguments: { run_id: "run_a", widget_token: "tok_a", measure: "hc" },
    });
    await calls[0]!.answer({ content: [], _meta: { payload: attribution } });
    expect(await inline).toEqual(attribution);
    expect(state().payload?.run_id).toBe("run_a");

    lifecycle.onToolResult({
      content: [],
      _meta: { payload: attribution, widget_token: "tok_a" },
    });
    expect(state()).toMatchObject({ payload: attribution, delivery: 2, error: null });
    const switched = host().explain!({ measure: "rate", dimensions: ["org"] }, signal);
    expect(calls[1]).toMatchObject({
      name: "explain_card",
      arguments: { run_id: "run_a", widget_token: "tok_a", measure: "rate", dimensions: ["org"] },
    });
    const next = {
      ...attribution,
      run_id: "attr_2",
      measure: { default_dimension: "org", key: "rate", title: "离职率" },
    };
    await calls[1]!.answer({ content: [], _meta: { payload: next } });
    expect(await switched).toEqual(next);
    expect(state()).toMatchObject({ busy: false, payload: attribution, widgetToken: "tok_a" });
    const error = outcome(host().explain!({ measure: "hc" }, signal));
    await calls[2]!.answer({ isError: true, content: [{ type: "text", text: "无权访问" }] });
    expect(await error).toBe("Error");
  });

  test("宿主拆除组件时中止全部请求，此后不再发出新请求", async () => {
    const { lifecycle, host, calls } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const { signal } = new AbortController();
    const values = outcome(host().listDimensionValues!("org", signal));
    const baseline = outcome(host().compareBaseline!(signal));
    host().exportCsv!();
    host().edit!({ limit: 1 });
    lifecycle.onTeardown();
    expect(calls.map((call) => call.signal.aborted)).toEqual([true, true, true, true]);
    expect(await Promise.all([values, baseline])).toEqual(["AbortError", "AbortError"]);
    host().edit!({ limit: 2 });
    host().exportCsv!();
    expect(await outcome(host().compareBaseline!(signal))).toBe("Error");
    expect(calls).toHaveLength(4);
  });

  test("只同步生效的新结果与当前归因，初次交付、失败和旧卡通知保持静默", async () => {
    const updates: unknown[] = [];
    const { lifecycle, host, calls, copied, state } = widget({
      getHostCapabilities: () => ({
        serverTools: {},
        updateModelContext: { structuredContent: {}, text: {} },
      }),
      updateModelContext: async (params) => {
        updates.push(params);
        return {};
      },
    });
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const stale = host().onAttributionChange!;
    stale(null);
    host().edit!({ limit: 1 });
    await calls[0]!.answer({ isError: true, content: [] });
    expect(updates).toEqual([]);
    host().edit!({ limit: 2 });
    await calls[1]!.answer(delivery("run_b", "tok_b"));
    const main = { run_id: "run_b" };
    const focus = { run_id: "attr_2", measure: "rate", dimension: "org" };
    const select = host().onAttributionChange!;
    expect(host().onAttributionChange).toBe(select);
    stale(focus);
    select(null);
    select(focus);
    select({ ...focus });
    select(null);
    lifecycle.onToolResult(delivery("run_c", "tok_c"));
    select(focus);
    expect(updates).toEqual([
      { structuredContent: main },
      { structuredContent: { ...main, attribution: focus } },
      { structuredContent: main },
    ]);
    expect(copied).toEqual([]);
    expect(state().contextSync).toBeNull();
  });

  test("同一对话多卡并存，其他卡片的交付和重绘不改变刚编辑的引用", async () => {
    const updates: unknown[] = [];
    const create = () =>
      widget({
        getHostCapabilities: () => ({
          serverTools: {},
          updateModelContext: { structuredContent: {} },
        }),
        updateModelContext: async (params) => {
          updates.push(params);
          return {};
        },
      });
    const previous = create();
    const current = create();
    previous.lifecycle.onToolResult(delivery("run_a", "tok_a"));
    current.lifecycle.onToolResult(delivery("run_b", "tok_b"));
    current.host().edit!({ limit: 3 });
    await current.calls[0]!.answer(delivery("run_c", "tok_c"));
    previous.host().onAttributionChange!(null);
    previous.lifecycle.onToolResult(delivery("run_d", "tok_d"));
    expect(updates).toEqual([{ structuredContent: { run_id: "run_c" } }]);
  });

  test("独立归因卡只在切换后同步，纯文本宿主仅收到运行、指标和维度引用", () => {
    const updates: unknown[] = [];
    const { lifecycle, host } = widget({
      getHostCapabilities: () => ({ updateModelContext: { text: {} } }),
      updateModelContext: async (params) => {
        updates.push(params);
        return {};
      },
    });
    lifecycle.onToolResult({ content: [], _meta: { payload: attribution, widget_token: "tok_a" } });
    const select = host().onAttributionChange!;
    select({ run_id: "attr_1", measure: "hc" });
    expect(updates).toEqual([]);
    select({ run_id: "attr_2", measure: "rate", dimension: "org" });
    expect(updates).toEqual([
      {
        content: [
          {
            type: "text",
            text: "PA Studio 当前分析结果（run_id: run_a），归因拆解（attr_2，指标 rate，维度 org）",
          },
        ],
      },
    ]);
  });

  test("不支持上下文同步时，偏离对话结果才提供复制，离开归因后旧入口失效", async () => {
    const { lifecycle, host, copied, calls, state } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    expect(state().contextSync).toBeNull();
    const select = host().onAttributionChange!;
    select({ run_id: "attr_1", measure: "hc" });
    expect(copied).toEqual([]);
    expect(state().contextSync).toEqual({
      status: "unsupported",
      reference: "PA Studio 当前分析结果（run_id: run_a），归因拆解（attr_1，指标 hc）",
    });
    select(null);
    expect(state().contextSync).toBeNull();
    expect(host().feedback?.notice).toBeNull();
    host().edit!({ limit: 1 });
    await calls[0]!.answer(delivery("run_b", "tok_b"));
    expect(state().contextSync?.status).toBe("unsupported");
    lifecycle.onToolResult(delivery("run_c", "tok_c"));
    expect(state().contextSync).toBeNull();
    expect(copied).toEqual([]);
  });

  test("归因已同步，返回主卡失败时提供主卡引用，下一次成功后撤回提示与旧入口", async () => {
    let refuse = false;
    const { lifecycle, host, copied, state } = widget({
      getHostCapabilities: () => ({ updateModelContext: { structuredContent: {} } }),
      updateModelContext: async () => {
        if (refuse) throw new Error("unavailable");
        return {};
      },
    });
    lifecycle.onToolResult(delivery("run_a", "tok_private"));
    const select = host().onAttributionChange!;
    const focus = { run_id: "attr_1", measure: "hc", dimension: "org" };
    select(focus);
    await settle();
    refuse = true;
    select(null);
    await settle();
    expect(state().contextSync).toEqual({
      status: "unconfirmed",
      reference: "PA Studio 当前分析结果（run_id: run_a）",
    });
    // The host could have applied the previous update before losing its reply.
    select(focus);
    await settle();
    expect(state().contextSync).toMatchObject({
      status: "unconfirmed",
      reference: expect.stringContaining("attr_1"),
    });
    expect(host().feedback?.notice).toBeNull();
    refuse = false;
    select({ ...focus, run_id: "attr_2" });
    await settle();
    expect(host().feedback?.notice).toBeNull();
    expect(state().contextSync).toBeNull();
    expect(copied).toEqual([]);
  });

  test("连续切换时已发出的更新被中止，返回原卡也失败时允许手动引用，迟到的成功不改确认状态", async () => {
    const pending: { resolve: () => void; reject: () => void }[] = [];
    const { lifecycle, host, state } = widget({
      getHostCapabilities: () => ({ updateModelContext: { structuredContent: {} } }),
      updateModelContext: () =>
        new Promise((resolve, reject) => {
          pending.push({ resolve: () => resolve({}), reject });
        }),
    });
    lifecycle.onToolResult(delivery("run_a"));
    const select = host().onAttributionChange!;
    const focus = { run_id: "attr_1", measure: "hc" };
    select(focus);
    select(null);
    pending[1]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("unconfirmed");
    // Further refusals cannot make the interrupted update's outcome known.
    select(focus);
    pending[2]!.reject();
    await settle();
    select(null);
    pending[3]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("unconfirmed");
    lifecycle.onToolResult(delivery("run_b"));
    pending[0]!.resolve();
    await settle();
    expect(state().contextSync).toBeNull();
    expect(host().feedback?.notice).toBeNull();
    const next = host().onAttributionChange!;
    next({ ...focus, run_id: "attr_2" });
    pending[4]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("unconfirmed");
    next(null);
    pending[5]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("unconfirmed");
  });

  test("宿主拒绝同步只为仍在展示的结果提供复制，新交付与销毁取消旧更新", async () => {
    const pending: { signal: AbortSignal; reject: () => void }[] = [];
    const { lifecycle, host, copied, state } = widget({
      getHostCapabilities: () => ({ updateModelContext: { structuredContent: {} } }),
      updateModelContext: (_, options) =>
        new Promise((_, reject) => {
          pending.push({ signal: options!.signal!, reject });
        }),
    });
    lifecycle.onToolResult(delivery("run_a"));
    const select = host().onAttributionChange!;
    select({ run_id: "attr_1", measure: "hc" });
    select({ run_id: "attr_2", measure: "rate" });
    expect(pending[0]!.signal.aborted).toBe(true);
    pending[0]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("pending");
    pending[1]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("unconfirmed");
    select(null);
    expect(state().contextSync?.status).toBe("pending");
    lifecycle.onToolResult(delivery("run_b"));
    expect(pending[2]!.signal.aborted).toBe(true);
    host().onAttributionChange!({ run_id: "attr_3", measure: "hc" });
    lifecycle.onTeardown();
    expect(pending[3]!.signal.aborted).toBe(true);
    pending[3]!.reject();
    await settle();
    expect(state().contextSync?.status).toBe("pending");
    expect(copied).toEqual([]);
  });

  test("取消分析：已有卡片时留住它并给出可见提示，没有卡片时以状态说明", async () => {
    const { lifecycle, host, calls, state, runId } = widget();
    expect(state().status).toBe(WAITING_STATUS);
    lifecycle.onToolInput();
    lifecycle.onToolCancelled();
    expect(state()).toMatchObject({ busy: false, status: "分析已取消。", actionNotice: null });

    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const values = outcome(host().listDimensionValues!("org", new AbortController().signal));
    host().edit!({ limit: 1 });
    lifecycle.onToolInput();
    expect(state().busy).toBe(true);
    lifecycle.onToolCancelled();
    expect(runId()).toBe("run_a");
    expect(host().busy).toBe(false);
    expect(host().feedback?.notice).toBe("分析已取消，当前仍是上一次的结果");
    // The edit ended with the new analysis; a read of the card that stays on screen goes on.
    expect(calls.map((call) => call.signal.aborted)).toEqual([false, true]);
    await calls[0]!.answer({
      content: [],
      _meta: {
        payload: { column: "org", values: ["A"], truncated: false },
      },
    });
    expect(await values).toBe("answered");
  });

  test("CardVisit 显式绑定下钻路径：重算成功更新访问，失败与新工具结果互不串台", async () => {
    const { lifecycle, host, calls, state } = widget();
    lifecycle.onToolResult(delivery("run_a", "tok_a"));
    const visit0 = state().visit!;
    expect(visit0.drillPath).toEqual([]);

    const step = {
      hierarchyId: "org",
      fromColumn: "org",
      toColumn: "dept",
      valueLabel: "A",
      previousColumnFilters: [{ column: "org", op: "in" as const, values: ["A", "B"] }],
      appliedFilter: { column: "org", op: "eq" as const, value: "A" },
    };
    host().edit!({ group_by: ["dept"] }, undefined, () => [step]);
    await calls[0]!.answer({
      content: [],
      _meta: { payload: { ...payload, run_id: "run_shared" }, widget_token: "tok_b" },
    });
    const visit1 = state().visit!;
    expect(visit1).not.toBe(visit0);
    expect(visit1.drillPath).toEqual([step]);

    // Failed rerun keeps current visit intact without committing a new drillPath.
    host().edit!({ group_by: ["org"] }, undefined, () => []);
    await calls[1]!.answer({ isError: true, content: [{ type: "text", text: "网络故障" }] });
    expect(state().visit).toBe(visit1);

    // A fresh tool result sharing the same run_id starts a clean stateless visit.
    lifecycle.onToolResult(delivery("run_shared", "tok_c"));
    expect(state().visit).not.toBe(visit1);
    expect(state().visit?.drillPath).toEqual([]);

    // Stale FORBIDDEN response from an earlier card whose Promise resolved right before a new tool
    // result arrived must NEVER wipe the new card's widgetToken or write the stale error.
    host().edit!({ limit: 5 });
    const staleCall = calls.at(-1)!;
    const forbidden = JSON.stringify({ code: "FORBIDDEN", message: "旧卡凭证过期" });
    // Resolve Promise first, then deliver a new card synchronously before microtasks resume.
    const resolving = staleCall.answer({
      isError: true,
      content: [{ type: "text", text: forbidden }],
    });
    lifecycle.onToolResult(delivery("run_new", "tok_new"));
    await resolving;
    expect(state()).toMatchObject({
      widgetToken: "tok_new",
      actionError: null,
      payload: { run_id: "run_new" },
    });
  });
});
