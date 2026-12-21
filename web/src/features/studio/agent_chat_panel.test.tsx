import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { dirname, resolve } from "node:path";
import type {
  AgentEvent,
  AgentSessionRecord,
  AgentSessionView,
  CrystalBoxPayload,
} from "@pa/kernel/protocol";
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
});
