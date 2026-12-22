import type { CrystalAgentHandoff, CrystalBoxPayload, ScopedOrgScope } from "@pa/kernel/protocol";
import type { AgentEvent } from "@pa/server/console-protocol";
import { LoadingMark, orgScopeLabel } from "@pa/result-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  CircleAlertIcon,
  LoaderIcon,
  LockIcon,
  MessageSquarePlusIcon,
  SendIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";
import { streamAgentTurn } from "#/lib/agent_stream";
import { errorText } from "#/lib/errors";
import {
  agentSessionQueryOptions,
  agentSessionsQueryOptions,
  orgDirectoryQueryOptions,
  queryKeys,
  useDeleteAgentSessionMutation,
  useRerunCardMutation,
} from "#/queries";
import {
  Badge,
  AlertDialog,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogFooter,
  AlertDialogDescription,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  ScrollArea,
  TextMarkdown,
  Textarea,
} from "#/ui/index";
import {
  applyAgentEvent,
  assistantTurn,
  type ChatTurn,
  handoffRequest,
  turnsFromSession,
  userTurn,
} from "./studio_model";

/** How far from the end the transcript still counts as being read at its end. */
const FOLLOW_SLACK_PX = 48;

function starters(titles: string[]) {
  const [a, b, c] = [...new Set(titles)];
  return [
    a ? `请解读「${a}」的最新结果` : "有哪些可以查看的人员指标？",
    b ? `「${b}」最近六个月有什么变化？` : "近半年人员规模如何变化？",
    c ? `请按组织对比「${c}」` : "各组织的人员结构有什么差异？",
  ];
}
/**
 * The built-in agent: same model-facing tools and instructions as an external MCP agent, streamed
 * over `/api/agent/stream`. It receives card handles, never per-person records.
 */
export function AgentChatPanel({
  sessionId,
  onSessionChange,
  onCard,
  orgOverride,
  handoff,
  onHandoffClear,
  onRestore,
  titles = [],
  focusKey,
  draft,
  onDraftChange,
}: {
  sessionId: string | undefined;
  onSessionChange: (id: string | undefined) => void;
  onCard: (payload: CrystalBoxPayload) => void;
  /** The organization narrowing of the card handed off, kept when the agent builds on it. */
  orgOverride?: ScopedOrgScope;
  handoff: CrystalAgentHandoff | null;
  onRestore?: () => void;
  titles?: string[];
  focusKey?: number;
  onHandoffClear: () => void;
  draft: string;
  onDraftChange: (draft: string) => void;
}): ReactElement {
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focusKey) input.current?.focus();
  }, [focusKey]);
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [streamedSessionId, setStreamedSessionId] = useState<string | undefined>(undefined);
  const streamedSessionRef = useRef<string | undefined>(undefined);
  const abortRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);
  const prevSessionIdRef = useRef<string | undefined>(sessionId);
  const pendingSelectRef = useRef<string | undefined | null>(null);
  const turnSeq = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  // 只在读者停在末尾时跟随新内容；向上翻看时流式输出不把视口拉回底部。
  const followRef = useRef(true);

  const sessions = useQuery(agentSessionsQueryOptions);
  const deleteSession = useDeleteAgentSessionMutation();
  const loadedSession = useQuery({
    ...agentSessionQueryOptions(sessionId ?? ""),
    enabled: Boolean(sessionId) && !streaming && sessionId !== streamedSessionId,
  });
  const directory = useQuery({
    ...orgDirectoryQueryOptions,
    enabled: Boolean(handoff && orgOverride?.department_ids?.length),
  });
  const loaded = loadedSession.data;
  const loadedAt = loadedSession.dataUpdatedAt;

  // External navigation away from the streamed session cancels in-flight output and forces a fresh load.
  useEffect(() => {
    if (prevSessionIdRef.current === sessionId) return;
    prevSessionIdRef.current = sessionId;
    if (pendingSelectRef.current !== null && pendingSelectRef.current === sessionId) {
      pendingSelectRef.current = null;
      return;
    }
    pendingSelectRef.current = null;
    if (sessionId === undefined || sessionId !== streamedSessionRef.current) {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
      streamedSessionRef.current = undefined;
      setStreamedSessionId(undefined);
      followRef.current = true;
      setTurns([]);
      setFailure(null);
      if (sessionId) {
        queryClient.removeQueries({ queryKey: queryKeys.agentSessions.detail(sessionId) });
      }
    }
  }, [sessionId, queryClient]);

  // A reopened conversation replaces the transcript; the one just streamed is already on screen.
  useEffect(() => {
    if (!sessionId) {
      if (!streamedSessionId && !streaming) setTurns([]);
      return;
    }
    if (sessionId !== streamedSessionId && loaded?.id === sessionId && loadedAt > 0) {
      setTurns(turnsFromSession(loaded));
    }
  }, [sessionId, streamedSessionId, streaming, loaded, loadedAt]);

  useEffect(() => {
    if (turns.length > 0 && followRef.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  useEffect(
    () => () => {
      requestSeqRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  function nextKey(prefix: string): string {
    turnSeq.current += 1;
    return `${prefix}-${turnSeq.current}`;
  }

  async function send(message: string): Promise<void> {
    const text = message.trim();
    if (!text || streaming) return;
    const reqId = ++requestSeqRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setFailure(null);
    setStreaming(true);
    followRef.current = true;
    onDraftChange("");
    const question = userTurn(nextKey("u"), text);
    const answer = assistantTurn(nextKey("a"));
    setTurns((current) => [...current, question, answer]);
    const usedHandoff = handoff;
    // 收到 session 事件即表示服务端已记下问题；在此之前失败或停止，问题要退出对话并交还输入框。
    let recorded = false;
    const takeBack = () => {
      setTurns((current) =>
        current.filter(({ key }) => key !== question.key && key !== answer.key),
      );
      onDraftChange(message);
    };

    try {
      await streamAgentTurn(
        {
          ...(sessionId && { session_id: sessionId }),
          message: text,
          ...(usedHandoff && { handoff: handoffRequest(usedHandoff.run_id, orgOverride) }),
        },
        {
          signal: controller.signal,
          onEvent: (event: AgentEvent) => {
            if (requestSeqRef.current !== reqId) return;
            if (event.type === "session") {
              recorded = true;
              streamedSessionRef.current = event.session_id;
              setStreamedSessionId(event.session_id);
              if (event.session_id !== sessionId) onSessionChange(event.session_id);
            }
            if (event.type === "error" && !recorded) {
              takeBack();
              setFailure(event.message);
              return;
            }
            if (event.type === "card") onCard(event.payload);
            setTurns((current) => applyAgentEvent(current, event));
          },
        },
      );
    } catch (error) {
      if (requestSeqRef.current !== reqId) return;
      if (!recorded) takeBack();
      if (!controller.signal.aborted) setFailure(errorText(error) ?? "AI 助手暂时不可用");
    } finally {
      if (requestSeqRef.current === reqId) {
        setStreaming(false);
        abortRef.current = null;
      }
      for (const queryKey of [
        queryKeys.agentSessions.list,
        queryKeys.personalMetrics,
        queryKeys.artifacts.all,
        queryKeys.boards.lists,
      ]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    }
  }

  function selectSession(nextId: string | undefined): void {
    requestSeqRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    streamedSessionRef.current = undefined;
    setStreamedSessionId(undefined);
    pendingSelectRef.current = nextId;
    followRef.current = true;
    setTurns([]);
    setFailure(null);
    if (nextId) {
      if (nextId === sessionId) {
        void queryClient.resetQueries({ queryKey: queryKeys.agentSessions.detail(nextId) });
      } else {
        queryClient.removeQueries({ queryKey: queryKeys.agentSessions.detail(nextId) });
      }
    }
    onSessionChange(nextId);
  }

  function startNew(): void {
    selectSession(undefined);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  }

  return (
    <section aria-label="AI 对话" className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center justify-between gap-2 border-trans-10 border-b px-3 py-2">
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="tertiary" />}>
            {sessions.data?.find((s) => s.id === sessionId)?.title ?? "新对话"}
          </MenuTrigger>
          <MenuPopup align="start" className="max-w-80">
            {(sessions.data ?? []).length === 0 ? (
              <MenuItem disabled>暂无历史对话</MenuItem>
            ) : (
              (sessions.data ?? []).map((session) => (
                <MenuItem key={session.id} onClick={() => selectSession(session.id)}>
                  <span className="min-w-0 flex-1 truncate">{session.title}</span>
                  {session.id === sessionId ? <CheckIcon aria-hidden="true" /> : null}
                </MenuItem>
              ))
            )}
          </MenuPopup>
        </Menu>
        <div className="flex items-center gap-1">
          {sessionId ? (
            <Button
              aria-label="删除当前对话"
              disabled={streaming || deleteSession.isPending}
              onClick={() => setConfirm(true)}
              size="icon-xs"
              variant="tertiary"
            >
              <Trash2Icon aria-hidden="true" />
            </Button>
          ) : null}
          <Button onClick={startNew} size="xs" variant="tertiary">
            <MessageSquarePlusIcon aria-hidden="true" />
            新对话
          </Button>
        </div>
      </header>

      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>删除当前对话？</AlertDialogTitle>
            <AlertDialogDescription>对话和其中的卡片将永久删除。</AlertDialogDescription>
          </AlertDialogHeader>
          {deleteSession.error ? (
            <p className="px-6 text-negative text-xs" role="alert">
              {errorText(deleteSession.error)}
            </p>
          ) : null}
          <AlertDialogFooter>
            <Button onClick={() => setConfirm(false)} variant="tertiary">
              取消
            </Button>
            <Button
              disabled={deleteSession.isPending}
              loading={deleteSession.isPending}
              onClick={() =>
                sessionId &&
                deleteSession.mutate(sessionId, {
                  onSuccess: () => {
                    setConfirm(false);
                    startNew();
                  },
                })
              }
              variant="primary-destructive"
            >
              确认删除
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <ScrollArea
        className="min-h-0 flex-1"
        onScrollCapture={(event) => {
          const el = event.target;
          if (el instanceof HTMLElement && el.dataset.slot === "scroll-area-viewport")
            followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < FOLLOW_SLACK_PX;
        }}
        scrollFade
      >
        <div className="flex flex-col gap-4 px-3 py-4">
          {loadedSession.isFetching && turns.length === 0 ? (
            <LoadingMark className="py-10" />
          ) : null}
          {turns.length === 0 && !loadedSession.isFetching ? (
            <div className="flex flex-col gap-2 py-6">
              <p className="text-secondary text-xs">
                用自然语言提问。AI 助手只调用治理后的分析工具，结果以卡片呈现在右侧。
              </p>
              {starters(titles).map((starter) => (
                <Button
                  className="justify-start"
                  key={starter}
                  onClick={() => void send(starter)}
                  size="xs"
                  variant="secondary"
                >
                  {starter}
                </Button>
              ))}
            </div>
          ) : null}
          {turns.map((turn) => (
            <ChatTurnView key={turn.key} onCard={onCard} turn={turn} />
          ))}
          {failure ? (
            <p className="text-negative text-xs" role="alert">
              {failure}
            </p>
          ) : null}
          <div ref={bottomRef} />
        </div>
      </ScrollArea>

      <footer className="flex flex-col gap-2 border-trans-10 border-t p-3">
        {handoff ? (
          <div className="flex items-center gap-2 text-2xs">
            <Badge>当前视图上下文</Badge>
            <span className="min-w-0 flex-1 truncate text-secondary">
              {handoff.title} · {orgScopeLabel(orgOverride, directory.data?.departments)}
            </span>
            <Button
              aria-label="移除卡片上下文"
              onClick={onHandoffClear}
              size="icon-xs"
              variant="tertiary"
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        ) : onRestore ? (
          <Button size="xs" variant="tertiary" onClick={onRestore}>
            恢复当前视图上下文
          </Button>
        ) : null}
        <div className="flex items-end gap-2">
          <Textarea
            ref={input}
            readOnly={streaming}
            aria-label="向 AI 助手提问"
            className="min-h-16 flex-1"
            maxLength={4000}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={handoff ? "说明要如何调整这张卡片…" : "问一个人员分析问题…"}
            rows={2}
            value={draft}
          />
          {streaming ? (
            <Button
              aria-label="停止生成"
              onClick={() => abortRef.current?.abort()}
              size="icon"
              variant="secondary"
            >
              <SquareIcon aria-hidden="true" />
            </Button>
          ) : (
            <Button
              aria-label="发送"
              disabled={!draft.trim()}
              onClick={() => void send(draft)}
              size="icon"
              variant="primary"
            >
              <SendIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      </footer>
    </section>
  );
}

/** Runs a card of an earlier publication again on the current one and opens the fresh card. */
function RerunLatest({
  runId,
  onCard,
}: {
  runId: string;
  onCard: (payload: CrystalBoxPayload) => void;
}): ReactElement {
  const rerun = useRerunCardMutation();
  return (
    <>
      <Button
        disabled={rerun.isPending}
        onClick={() =>
          rerun.mutate({ input: { run_id: runId, pin_mode: "latest" } }, { onSuccess: onCard })
        }
        size="xs"
        variant="tertiary"
      >
        {rerun.isPending ? "正在重跑…" : "按最新重跑"}
      </Button>
      {rerun.error ? (
        <p className="w-full text-negative text-2xs" role="alert">
          {errorText(rerun.error)}
        </p>
      ) : null}
    </>
  );
}

function ChatTurnView({
  turn,
  onCard,
}: {
  turn: ChatTurn;
  onCard: (payload: CrystalBoxPayload) => void;
}): ReactElement {
  if (turn.role === "user") {
    return (
      <div className="ml-8 self-end rounded-lg bg-trans-5 px-3 py-2 text-primary text-xs whitespace-pre-wrap">
        {turn.text}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {turn.tools.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {turn.tools.map((tool) => (
            <li className="flex items-center gap-1.5 text-secondary text-2xs" key={tool.call_id}>
              {tool.status === "running" ? (
                <LoaderIcon aria-hidden="true" className="size-3 animate-spin" />
              ) : tool.status === "succeeded" ? (
                <CheckIcon aria-hidden="true" className="size-3 text-positive" />
              ) : (
                <CircleAlertIcon aria-hidden="true" className="size-3 text-negative" />
              )}
              {tool.title}
            </li>
          ))}
        </ul>
      ) : null}
      {turn.redacted ? (
        <div
          className="flex items-start gap-2 rounded-lg border border-trans-10 bg-trans-5 px-3 py-2 text-secondary text-xs leading-5"
          data-redacted="true"
        >
          <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>{turn.text}</span>
        </div>
      ) : turn.text ? (
        <TextMarkdown className="text-xs leading-6" md={turn.text} />
      ) : null}
      {turn.cards.map((card) =>
        card.payload ? (
          <div className="flex flex-wrap items-center gap-1.5" key={card.run_id}>
            <Button
              className="min-w-0 flex-1 justify-start"
              onClick={() => card.payload && onCard(card.payload)}
              size="xs"
              variant="secondary"
            >
              查看卡片：{card.payload.title}
              {card.stale_publication && "（数据版本已更新）"}
            </Button>
            {card.stale_publication ? <RerunLatest onCard={onCard} runId={card.run_id} /> : null}
          </div>
        ) : (
          <p className="text-secondary text-2xs" key={card.run_id}>
            {card.reason}
          </p>
        ),
      )}
      {turn.error ? (
        <p className="text-negative text-xs" role="alert">
          {turn.error}
        </p>
      ) : null}
    </div>
  );
}
