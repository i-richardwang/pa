import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname, resolve } from "node:path";
import type { CrystalAgentHandoff, CrystalBoxPayload, ScopedOrgScope } from "@pa/kernel/protocol";
import type { AgentEvent, AgentSessionRecord, AgentSessionView } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import * as React from "react";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "Document",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "InputEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

function installHappyDom() {
  const win = new Window({ url: "http://localhost:8788/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globalRecord = globalThis as Record<string, unknown>;

  saved.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" || key === "self" ? win : (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      const bound =
        typeof value === "function" &&
        (key === "getComputedStyle" ||
          key === "requestAnimationFrame" ||
          key === "cancelAnimationFrame")
          ? value.bind(win)
          : value;
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: bound,
      });
    }
  }

  return {
    resetBody() {
      win.document.body.innerHTML = "";
    },
    async teardown() {
      await win.happyDOM.close();
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalRecord[key];
      }
    },
  };
}

describe("AgentChatPanel 隐藏历史回复与会话切换隔离", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let AgentChatPanel: typeof import("./AgentChatPanel").AgentChatPanel;

  const studioFnPath = resolve(import.meta.dir, "../../functions/studio.ts");
  const streamPath = resolve(import.meta.dir, "../../lib/agent_stream.ts");
  let originalStudioFnExports: Record<string, unknown>;
  let originalStreamExports: Record<string, unknown>;

  let sessionsList: AgentSessionRecord[] = [];
  let sessionDetails: Record<string, AgentSessionView> = {};
  let fetchedSessionIds: string[] = [];
  let reruns: unknown[] = [];
  let streamImpl: (
    request: { session_id?: string; message: string },
    opts: { signal?: AbortSignal; onEvent: (event: AgentEvent) => void },
  ) => Promise<void>;

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") runLayoutEffect(effect, deps);
      },
    }));

    originalStudioFnExports = { ...(await import(studioFnPath)) };
    originalStreamExports = { ...(await import(streamPath)) };

    streamImpl = async () => undefined;
    mock.module(studioFnPath, () => ({
      ...originalStudioFnExports,
      listAgentSessionsFn: async () => sessionsList,
      getAgentSessionFn: async ({ data }: { data: { id: string } }) => {
        fetchedSessionIds.push(data.id);
        const found = sessionDetails[data.id];
        if (!found) throw new Error("not found");
        return found;
      },
      deleteAgentSessionFn: async () => ({ ok: true }),
      getOrgDirectoryFn: async () => ({
        organizations: [],
        departments: [
          {
            department_id: "D1",
            department_name: "客户成功部",
            department_id_path: "D1",
            organization: null,
            parent_id: null,
          },
        ],
      }),
      rerunCardFn: async ({ data }: { data: unknown }) => {
        reruns.push(data);
        return { run_id: "r_latest", title: "在职人数" };
      },
    }));
    mock.module(streamPath, () => ({
      ...originalStreamExports,
      streamAgentTurn: (
        request: { session_id?: string; message: string },
        opts: { signal?: AbortSignal; onEvent: (event: AgentEvent) => void },
      ) => streamImpl(request, opts),
    }));

    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    ({ AgentChatPanel } = await import("./AgentChatPanel"));
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
    fetchedSessionIds = [];
    reruns = [];
  });

  afterAll(async () => {
    mock.module(studioFnPath, () => originalStudioFnExports);
    mock.module(streamPath, () => originalStreamExports);
    await dom.teardown();
  });

  test("redacted 历史回复以独立治理提示容器渲染，并展示不可用卡片原因", async () => {
    sessionsList = [
      { id: "s_redacted", title: "历史分析", created_at: "2026-11-01", updated_at: "2026-11-01" },
    ];
    sessionDetails = {
      s_redacted: {
        id: "s_redacted",
        title: "历史分析",
        created_at: "2026-11-01",
        updated_at: "2026-11-01",
        turns: [
          {
            id: 1,
            role: "user",
            content: "查看全公司人数",
            created_at: "2026-11-01",
            cards: [],
          },
          {
            id: 2,
            role: "assistant",
            content: "当前账号权限或治理策略已变更，该历史回复已隐藏",
            redacted: true,
            created_at: "2026-11-01",
            cards: [{ run_id: "r_old", unavailable: true, reason: "该卡片已过期或无权查看" }],
          },
        ],
      },
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <AgentChatPanel
          draft=""
          handoff={null}
          onCard={() => undefined}
          onDraftChange={() => undefined}
          onHandoffClear={() => undefined}
          onSessionChange={() => undefined}
          sessionId="s_redacted"
        />
      </QueryClientProvider>,
    );

    const redactedText = await view.findByText("当前账号权限或治理策略已变更，该历史回复已隐藏");
    expect(redactedText.closest('[data-redacted="true"]')).toBeTruthy();
    expect(view.getByText("该卡片已过期或无权查看")).toBeTruthy();
    expect(fetchedSessionIds).toEqual(["s_redacted"]);
  });

  test("数据版本已更新的历史卡片仍可查看，并可按最新数据重跑后打开新卡片", async () => {
    const stale = { run_id: "r_stale", title: "在职人数" } as unknown as CrystalBoxPayload;
    sessionsList = [
      { id: "s_stale", title: "历史分析", created_at: "2026-11-01", updated_at: "2026-11-01" },
    ];
    sessionDetails = {
      s_stale: {
        ...sessionsList[0]!,
        turns: [
          {
            id: 1,
            role: "assistant",
            content: "上月在职人数如下",
            created_at: "2026-11-01",
            cards: [
              { run_id: "r_stale", unavailable: false, payload: stale, stale_publication: true },
            ],
          },
        ],
      },
    };
    const opened: CrystalBoxPayload[] = [];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <AgentChatPanel
          draft=""
          handoff={null}
          onCard={(payload) => opened.push(payload)}
          onDraftChange={() => undefined}
          onHandoffClear={() => undefined}
          onSessionChange={() => undefined}
          sessionId="s_stale"
        />
      </QueryClientProvider>,
    );

    const card = await view.findByRole("button", { name: /查看卡片：在职人数（数据版本已更新）/ });
    expect(card.closest('[data-redacted="true"]')).toBeNull();
    rtl.fireEvent.click(card);
    expect(opened).toEqual([stale]);
    rtl.fireEvent.click(view.getByRole("button", { name: "按最新重跑" }));
    await rtl.waitFor(() => expect(opened).toHaveLength(2));
    expect(reruns).toEqual([{ run_id: "r_stale", pin_mode: "latest" }]);
    expect(opened[1]?.run_id).toBe("r_latest");
  });

  test("流式输出期间切换会话会中止旧流、忽略迟到事件并重新拉取目标会话", async () => {
    sessionsList = [
      { id: "s_other", title: "另一会话", created_at: "2026-11-01", updated_at: "2026-11-01" },
    ];
    sessionDetails = {
      s_other: {
        id: "s_other",
        title: "另一会话",
        created_at: "2026-11-01",
        updated_at: "2026-11-01",
        turns: [
          { id: 10, role: "user", content: "目标会话提问", created_at: "2026-11-01", cards: [] },
          {
            id: 11,
            role: "assistant",
            content: "目标会话服务端最新回答",
            created_at: "2026-11-01",
            cards: [],
          },
        ],
      },
    };

    let capturedSignal: AbortSignal | undefined;
    let emitStale: ((event: AgentEvent) => void) | undefined;
    let finishStream: (() => void) | undefined;

    streamImpl = (_request, opts) => {
      capturedSignal = opts.signal;
      emitStale = opts.onEvent;
      opts.onEvent({ type: "session", session_id: "s_streaming", title: "新对话" });
      opts.onEvent({ type: "text_delta", delta: "旧流片段" });
      return new Promise<void>((resolve) => {
        finishStream = resolve;
      });
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function Harness() {
      const [sessionId, setSessionId] = React.useState<string | undefined>(undefined);
      const [draft, setDraft] = React.useState("旧问题");
      return (
        <>
          <button onClick={() => setSessionId("s_other")} type="button">
            外部切会话
          </button>
          <AgentChatPanel
            draft={draft}
            handoff={null}
            onCard={() => undefined}
            onDraftChange={setDraft}
            onHandoffClear={() => undefined}
            onSessionChange={setSessionId}
            sessionId={sessionId}
          />
        </>
      );
    }

    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <Harness />
      </QueryClientProvider>,
    );

    rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
    expect(await view.findByText("旧流片段")).toBeTruthy();
    expect(capturedSignal?.aborted).toBe(false);

    // Switch session mid-stream via external prop change.
    rtl.fireEvent.click(view.getByRole("button", { name: "外部切会话" }));
    expect(capturedSignal?.aborted).toBe(true);

    // Late events from the superseded stream must NOT splice into the newly opened session.
    await rtl.act(async () => {
      emitStale?.({ type: "text_delta", delta: "污染新会话的旧内容" });
      finishStream?.();
    });

    expect(await view.findByText("目标会话服务端最新回答")).toBeTruthy();
    expect(view.queryByText(/污染新会话的旧内容/)).toBeNull();
    expect(fetchedSessionIds).toContain("s_other");
  });

  test("新建对话收到 session 事件且路由异步更新 sessionId 时不中断当前流", async () => {
    let capturedSignal: AbortSignal | undefined;
    streamImpl = async (_request, opts) => {
      capturedSignal = opts.signal;
      opts.onEvent({ type: "session", session_id: "s_brand_new", title: "新对话" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      opts.onEvent({ type: "text_delta", delta: "流式完整回答" });
      opts.onEvent({ type: "done", session_id: "s_brand_new", run_ids: [] });
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function AsyncRouterHarness() {
      const [sessionId, setSessionId] = React.useState<string | undefined>(undefined);
      const [draft, setDraft] = React.useState("查人数");
      return (
        <AgentChatPanel
          draft={draft}
          handoff={null}
          onCard={() => undefined}
          onDraftChange={setDraft}
          onHandoffClear={() => undefined}
          onSessionChange={(next) => {
            setTimeout(() => setSessionId(next), 10);
          }}
          sessionId={sessionId}
        />
      );
    }

    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <AsyncRouterHarness />
      </QueryClientProvider>,
    );

    rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
    expect(await view.findByText("流式完整回答")).toBeTruthy();
    expect(capturedSignal?.aborted).toBe(false);
    expect(fetchedSessionIds).toEqual([]);
  });

  test("首个 SSE 事件到达前从已有会话外部导航至空会话时中止旧流且忽略迟到卡片", async () => {
    sessionsList = [
      { id: "s_existing", title: "已有会话", created_at: "2026-11-01", updated_at: "2026-11-01" },
    ];
    sessionDetails = {
      s_existing: {
        id: "s_existing",
        title: "已有会话",
        created_at: "2026-11-01",
        updated_at: "2026-11-01",
        turns: [
          { id: 1, role: "user", content: "历史问题", created_at: "2026-11-01", cards: [] },
          { id: 2, role: "assistant", content: "历史回答", created_at: "2026-11-01", cards: [] },
        ],
      },
    };

    let capturedSignal: AbortSignal | undefined;
    let emitStale: ((event: AgentEvent) => void) | undefined;
    let finishStream: (() => void) | undefined;
    const receivedCards: string[] = [];

    // Hang BEFORE emitting the first `session` SSE event.
    streamImpl = (_request, opts) => {
      capturedSignal = opts.signal;
      emitStale = opts.onEvent;
      return new Promise<void>((resolve) => {
        finishStream = resolve;
      });
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function ExistingToEmptyHarness() {
      const [sessionId, setSessionId] = React.useState<string | undefined>("s_existing");
      const [draft, setDraft] = React.useState("发往旧会话的新问题");
      return (
        <>
          <button onClick={() => setSessionId(undefined)} type="button">
            外部切空会话
          </button>
          <AgentChatPanel
            draft={draft}
            handoff={null}
            onCard={(payload) => receivedCards.push(payload.run_id)}
            onDraftChange={setDraft}
            onHandoffClear={() => undefined}
            onSessionChange={setSessionId}
            sessionId={sessionId}
          />
        </>
      );
    }

    const view = rtl.render(
      <QueryClientProvider client={queryClient}>
        <ExistingToEmptyHarness />
      </QueryClientProvider>,
    );
    expect(await view.findByText("历史回答")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
    expect(capturedSignal?.aborted).toBe(false);

    // Navigate externally to an empty studio (sessionId = undefined) BEFORE any SSE event arrives.
    rtl.fireEvent.click(view.getByRole("button", { name: "外部切空会话" }));
    expect(capturedSignal?.aborted).toBe(true);

    // Late session, text, and card events from the aborted request must all be ignored.
    await rtl.act(async () => {
      emitStale?.({ type: "session", session_id: "s_existing", title: "已有会话" });
      emitStale?.({ type: "text_delta", delta: "迟到的污染文本" });
      emitStale?.({
        type: "card",
        run_id: "stale_run_1",
        payload: {
          run_id: "stale_run_1",
          trust_badge: "certified",
          unit_id: "active_headcount",
          unit_version: "1",
          title: "迟到卡片",
          clock: { kind: "point", at: "2026-10" },
          publication_version: "v1",
          effective_watermarks: {},
          columns: [],
          rows: [],
          meta: {
            clock_points: ["2026-10"],
            suppressed_cell_count: 0,
            censored_counts: [],
            effective_watermarks: {},
          },
          narrative: {
            title: "迟到卡片",
            steps: [],
            watermarks: {},
            privacy_notes: [],
          },
          hybrid_unit: {
            id: "active_headcount",
            title: "迟到卡片",
            version: "1",
            status: "certified",
            space: "certified",
            params: [],
            steps: [],
            output: { node: "out", kind: "table" },
          },
          params: {},
          param_defs: [],
          can_drilldown: false,
        } as unknown as CrystalBoxPayload,
      });
      finishStream?.();
    });

    expect(receivedCards).toEqual([]);
    expect(view.queryByText(/迟到的污染文本/)).toBeNull();
  });

  const HANDOFF: CrystalAgentHandoff = {
    run_id: "r_1",
    title: "在职人数",
    trust_badge: "certified",
    unit_id: "active_headcount",
    unit_version: "1",
    clock: { kind: "point", at: "2026-11" },
    params: {},
  };

  function Panel({
    initialDraft,
    handoff = null,
    orgOverride,
  }: {
    initialDraft: string;
    handoff?: CrystalAgentHandoff | null;
    orgOverride?: ScopedOrgScope;
  }) {
    const [sessionId, setSessionId] = React.useState<string | undefined>(undefined);
    const [draft, setDraft] = React.useState(initialDraft);
    return (
      <AgentChatPanel
        draft={draft}
        handoff={handoff}
        onCard={() => undefined}
        onDraftChange={setDraft}
        onHandoffClear={() => undefined}
        onSessionChange={setSessionId}
        orgOverride={orgOverride}
        sessionId={sessionId}
      />
    );
  }
  const renderPanel = (
    initialDraft: string,
    context: Omit<React.ComponentProps<typeof Panel>, "initialDraft"> = {},
  ) =>
    rtl.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Panel initialDraft={initialDraft} {...context} />
      </QueryClientProvider>,
    );
  const draftOf = (view: ReturnType<typeof renderPanel>) =>
    (view.getByLabelText("向 AI 助手提问") as HTMLTextAreaElement).value;

  test("带入的卡片只看一个部门时，上下文写出部门名称", async () => {
    sessionsList = [];
    sessionDetails = {};
    const view = renderPanel("", {
      handoff: HANDOFF,
      orgOverride: { kind: "scoped", department_ids: ["D1"] },
    });
    expect(await view.findByText("在职人数 · 客户成功部")).toBeTruthy();
  });

  test("停止生成后已发出的问题留在对话里，不回填输入框；会话确认前停止或真正失败才交还问题", async () => {
    sessionsList = [];
    sessionDetails = {};
    const untilAborted = (signal?: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    streamImpl = (_request, opts) => {
      opts.onEvent({ type: "session", session_id: "s_stopped", title: "新对话" });
      opts.onEvent({ type: "text_delta", delta: "已生成的半句" });
      return untilAborted(opts.signal);
    };
    const stopped = renderPanel("本月离职率是多少");
    rtl.fireEvent.click(stopped.getByRole("button", { name: "发送" }));
    expect(await stopped.findByText("已生成的半句")).toBeTruthy();
    expect(draftOf(stopped)).toBe("");
    await rtl.act(async () => {
      rtl.fireEvent.click(stopped.getByRole("button", { name: "停止生成" }));
    });
    expect(await stopped.findByRole("button", { name: "发送" })).toBeTruthy();
    expect(draftOf(stopped)).toBe("");
    expect(stopped.getByText("本月离职率是多少")).toBeTruthy();
    expect(stopped.getByText("已生成的半句")).toBeTruthy();
    expect(stopped.queryByRole("alert")).toBeNull();
    stopped.unmount();

    // Stopped before the server acknowledged the conversation, the question is recorded nowhere.
    streamImpl = (_request, opts) => untilAborted(opts.signal);
    const early = renderPanel("本月离职率是多少");
    rtl.fireEvent.click(early.getByRole("button", { name: "发送" }));
    const stop = await early.findByRole("button", { name: "停止生成" });
    await rtl.act(async () => {
      rtl.fireEvent.click(stop);
    });
    expect(await early.findByRole("button", { name: "发送" })).toBeTruthy();
    expect(draftOf(early)).toBe("本月离职率是多少");
    expect(early.queryByRole("alert")).toBeNull();
    early.unmount();

    streamImpl = () => Promise.reject(new Error("上游模型不可用"));
    const failed = renderPanel("本月离职率是多少");
    await rtl.act(async () => {
      rtl.fireEvent.click(failed.getByRole("button", { name: "发送" }));
    });
    expect(await failed.findByText(/上游模型不可用/)).toBeTruthy();
    expect(draftOf(failed)).toBe("本月离职率是多少");
  });

  /** A conversation with one recorded exchange, ready to send `question` as its second. */
  async function secondQuestion(question: string) {
    sessionsList = [];
    sessionDetails = {};
    streamImpl = async (_request, opts) => {
      opts.onEvent({ type: "session", session_id: "s_kept", title: "新对话" });
      opts.onEvent({ type: "text_delta", delta: "第一问的回答" });
      opts.onEvent({ type: "done", session_id: "s_kept", run_ids: [] });
    };
    const view = renderPanel("第一问");
    rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
    expect(await view.findByText("第一问的回答")).toBeTruthy();
    await view.findByRole("button", { name: "发送" });
    rtl.fireEvent.change(view.getByLabelText("向 AI 助手提问"), { target: { value: question } });
    return {
      view,
      send: () =>
        rtl.act(async () => {
          rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
        }),
      /** The question as a transcript bubble; the input holding it as a draft is not one. */
      bubble: () => view.queryByText(question, { ignore: "textarea" }),
    };
  }

  test("服务端记下问题之前请求失败或返回错误：撤回未记录的一问一答，问题交还输入框", async () => {
    for (const fail of [
      () => Promise.reject(new Error("上游模型不可用")),
      async (onEvent: (event: AgentEvent) => void) =>
        onEvent({ type: "error", code: "MODEL_ERROR", message: "上游模型不可用" }),
    ]) {
      const { view, send, bubble } = await secondQuestion("第二问");
      streamImpl = (_request, opts) => fail(opts.onEvent);
      await send();
      expect((await view.findByRole("alert")).textContent).toBe("上游模型不可用");
      expect(bubble()).toBeNull();
      expect(draftOf(view)).toBe("第二问");
      expect(view.getByText("第一问", { ignore: "textarea" })).toBeTruthy();
      expect(view.getByText("第一问的回答")).toBeTruthy();
      view.unmount();
    }
  });

  test("服务端记下问题之前停止生成：撤回未记录的一问一答，问题交还输入框且不报错", async () => {
    const { view, send, bubble } = await secondQuestion("第二问");
    streamImpl = (_request, opts) =>
      new Promise<void>((_resolve, reject) => {
        opts.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted.", "AbortError")),
        );
      });
    await send();
    expect(bubble()).toBeTruthy();
    await rtl.act(async () => {
      rtl.fireEvent.click(view.getByRole("button", { name: "停止生成" }));
    });
    expect(await view.findByRole("button", { name: "发送" })).toBeTruthy();
    expect(bubble()).toBeNull();
    expect(draftOf(view)).toBe("第二问");
    expect(view.getByText("第一问的回答")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("服务端记下问题之后出错：对话原样保留并附上错误，问题不再回到输入框", async () => {
    for (const [fail, message] of [
      [
        async (onEvent: (event: AgentEvent) => void) =>
          onEvent({ type: "error", code: "MODEL_ERROR", message: "模型超时" }),
        "模型超时",
      ],
      [() => Promise.reject(new Error("连接已中断")), "连接已中断"],
    ] as const) {
      const { view, send, bubble } = await secondQuestion("第二问");
      streamImpl = async (_request, opts) => {
        opts.onEvent({ type: "session", session_id: "s_kept", title: "新对话" });
        opts.onEvent({ type: "text_delta", delta: "已生成的半句" });
        await fail(opts.onEvent);
      };
      await send();
      expect((await view.findByRole("alert")).textContent).toBe(message);
      expect(bubble()).toBeTruthy();
      expect(view.getByText("已生成的半句")).toBeTruthy();
      expect(draftOf(view)).toBe("");
      view.unmount();
    }
  });

  test("流式输出只在读者停在底部时跟随滚动：上翻后不再抢滚动，回到底部或再次发送后恢复", async () => {
    sessionsList = [];
    sessionDetails = {};
    let emit: ((event: AgentEvent) => void) | undefined;
    let finish: (() => void) | undefined;
    streamImpl = (_request, opts) => {
      emit = opts.onEvent;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    };
    const scrolled: Element[] = [];
    const prototype = (globalThis as unknown as { Element: typeof Element }).Element.prototype;
    const original = prototype.scrollIntoView;
    prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };
    try {
      const view = renderPanel("第一问");
      const delta = (text: string) =>
        rtl.act(async () => {
          emit?.({ type: "text_delta", delta: text });
        });
      rtl.fireEvent.click(view.getByRole("button", { name: "发送" }));
      await delta("第一段");
      const following = scrolled.length;
      expect(following).toBeGreaterThan(0);

      const viewport = view.container.querySelector<HTMLElement>(
        '[data-slot="scroll-area-viewport"]',
      )!;
      const place = (scrollTop: number) => {
        for (const [key, value] of Object.entries({
          scrollHeight: 1000,
          clientHeight: 200,
          scrollTop,
        }))
          Object.defineProperty(viewport, key, { configurable: true, value });
        rtl.fireEvent.scroll(viewport);
      };
      place(300);
      await delta("读者上翻时到达的内容");
      await delta("继续到达");
      expect(scrolled.length).toBe(following);

      // Within a short slack of the bottom the reader is following again.
      place(760);
      await delta("回到底部后到达");
      expect(scrolled.length).toBe(following + 1);

      place(0);
      await rtl.act(async () => {
        finish?.();
      });
      const settled = scrolled.length;
      rtl.fireEvent.change(view.getByLabelText("向 AI 助手提问"), { target: { value: "第二问" } });
      rtl.fireEvent.click(await view.findByRole("button", { name: "发送" }));
      await delta("第二问的回答");
      expect(scrolled.length).toBeGreaterThan(settled);
    } finally {
      prototype.scrollIntoView = original;
    }
  });
});
