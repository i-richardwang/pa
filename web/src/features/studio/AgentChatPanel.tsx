import type { AgentEvent, CrystalAgentHandoff, CrystalBoxPayload } from "@pa/kernel/protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckIcon,
  CircleAlertIcon,
  LoaderIcon,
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
  queryKeys,
  useDeleteAgentSessionMutation,
} from "#/queries";
import {
  Badge,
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
  turnsFromSession,
  userTurn,
} from "./studio_model";

const STARTERS = [
  "各组织当前在职人数是多少？",
  "今年以来的主动离职率走势如何？",
  "新员工 90 天内流失情况怎样？",
];

/**
 * The built-in agent: same model-facing tools and instructions as an external MCP agent, streamed
 * over `/api/agent/stream`. It receives card handles, never per-person records.
 */
export function AgentChatPanel({
  sessionId,
  onSessionChange,
  onCard,
  handoff,
  onHandoffClear,
  draft,
  onDraftChange,
}: {
  sessionId: string | undefined;
  onSessionChange: (id: string | undefined) => void;
  onCard: (payload: CrystalBoxPayload) => void;
  handoff: CrystalAgentHandoff | null;
  onHandoffClear: () => void;
  draft: string;
  onDraftChange: (draft: string) => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const streamedSessionRef = useRef<string | undefined>(undefined);
  const turnSeq = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const sessions = useQuery(agentSessionsQueryOptions);
  const deleteSession = useDeleteAgentSessionMutation();
  const loadedSession = useQuery({
    ...agentSessionQueryOptions(sessionId ?? ""),
    enabled: Boolean(sessionId) && !streaming && sessionId !== streamedSessionRef.current,
  });
  const loaded = loadedSession.data;

  // A reopened conversation replaces the transcript; the one just streamed is already on screen.
  useEffect(() => {
    if (!sessionId) {
      if (!streamedSessionRef.current) setTurns([]);
      return;
    }
    if (loaded?.id === sessionId) setTurns(turnsFromSession(loaded));
  }, [sessionId, loaded]);

  useEffect(() => {
    if (turns.length > 0) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [turns]);

  useEffect(() => () => abortRef.current?.abort(), []);

  function nextKey(prefix: string): string {
    turnSeq.current += 1;
    return `${prefix}-${turnSeq.current}`;
  }

  async function send(message: string): Promise<void> {
    const text = message.trim();
    if (!text || streaming) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setFailure(null);
    setStreaming(true);
    onDraftChange("");
    setTurns((current) => [...current, userTurn(nextKey("u"), text), assistantTurn(nextKey("a"))]);
    const usedHandoff = handoff;
    onHandoffClear();
    try {
      await streamAgentTurn(
        {
          ...(sessionId && { session_id: sessionId }),
          message: text,
          ...(usedHandoff && { handoff: usedHandoff }),
        },
        {
          signal: controller.signal,
          onEvent: (event: AgentEvent) => {
            if (event.type === "session") {
              streamedSessionRef.current = event.session_id;
              if (event.session_id !== sessionId) onSessionChange(event.session_id);
            }
            if (event.type === "card") onCard(event.payload);
            setTurns((current) => applyAgentEvent(current, event));
          },
        },
      );
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorText(error) ?? "智能体暂时不可用");
    } finally {
      setStreaming(false);
      abortRef.current = null;
      void queryClient.invalidateQueries({ queryKey: queryKeys.agentSessions.all });
    }
  }

  function startNew(): void {
    abortRef.current?.abort();
    streamedSessionRef.current = undefined;
    setTurns([]);
    setFailure(null);
    onSessionChange(undefined);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft);
    }
  }

  return (
    <section aria-label="智能体对话" className="flex min-h-0 flex-1 flex-col">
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
                <MenuItem key={session.id} onClick={() => onSessionChange(session.id)}>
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
              onClick={() => deleteSession.mutate(sessionId, { onSuccess: () => startNew() })}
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

      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <div className="flex flex-col gap-4 px-3 py-4">
          {loadedSession.isFetching && turns.length === 0 ? (
            <LoadingMark className="py-10" />
          ) : null}
          {turns.length === 0 && !loadedSession.isFetching ? (
            <div className="flex flex-col gap-2 py-6">
              <p className="text-secondary text-xs">
                用自然语言提问。智能体只调用治理后的分析工具，结果以卡片呈现在右侧。
              </p>
              {STARTERS.map((starter) => (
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
            <Badge>基于卡片</Badge>
            <span className="min-w-0 flex-1 truncate text-secondary">{handoff.title}</span>
            <Button
              aria-label="移除卡片上下文"
              onClick={onHandoffClear}
              size="icon-xs"
              variant="tertiary"
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        ) : null}
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="向智能体提问"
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
      {turn.text ? <TextMarkdown className="text-xs leading-6" md={turn.text} /> : null}
      {turn.cards.map((card) =>
        card.payload ? (
          <Button
            className="justify-start"
            key={card.run_id}
            onClick={() => card.payload && onCard(card.payload)}
            size="xs"
            variant="secondary"
          >
            查看卡片：{card.payload.title}
          </Button>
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
