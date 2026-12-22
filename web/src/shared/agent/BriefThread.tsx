import { isAttribution } from "@pa/kernel/protocol";
import type { AgentTurnView, EvidenceItem } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { officialViewsQueryOptions } from "#/queries";
import { Button, ScrollArea } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { BriefTurnView } from "./BriefTurnView";
import { useAgentCopilot } from "./copilot_context";
import { type EvidenceLink, EvidenceLinkContext, type EvidenceRef } from "./evidence_link";

/** How far from the end the thread still counts as being read at its end. */
const FOLLOW_SLACK_PX = 48;

const IDLE_TEXT = "用自然语言提问。AI 助手只调用治理后的分析工具，每个结论都附上可核对的卡片。";

function starters(titles: string[]) {
  const [a, b, c] = [...new Set(titles)];
  return [
    a ? `请解读「${a}」的最新结果` : "有哪些可以查看的人员指标？",
    b ? `「${b}」最近六个月有什么变化？` : "近半年人员规模如何变化？",
    c ? `请按组织对比「${c}」` : "各组织的人员结构有什么差异？",
  ];
}

/** Every piece of evidence, and its card wherever the conversation shows it. */
function evidenceIndex(turns: readonly AgentTurnView[]) {
  const items = new Map<string, EvidenceItem>();
  const cards = new Map<string, Extract<AgentTurnView["cards"][number], { unavailable: false }>>();
  for (const turn of turns) {
    if (turn.redacted) continue;
    for (const item of turn.evidence ?? []) items.set(item.evidence_id, item);
    for (const card of turn.cards) if (!card.unavailable) cards.set(card.run_id, card);
  }
  const cardOf = (evidenceId: string) => cards.get(items.get(evidenceId)?.run_id ?? "")?.payload;
  return { items, cardOf };
}

/**
 * The conversation on screen as a brief: questions, reasoning, conclusions and their evidence. Its
 * scrolling area never fades at the ends: the mask would clip a card shown full screen from it.
 */
export function BriefThread({
  host,
  empty: start,
  className,
}: {
  host: BriefHost;
  /** What a conversation offers beside its first questions, before anything is asked. */
  empty?: ReactNode;
  /** Column of the turns within the scrolling area. */
  className?: string;
}): ReactElement {
  const { turns, loading, asking, tentative, isRunning, failure, reconnect, startTurn, sessionId } =
    useAgentCopilot();
  const officialViews = useQuery(officialViewsQueryOptions);
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [pinned, setPinned] = useState<EvidenceRef>();
  const [hovered, setHovered] = useState<EvidenceRef>();
  const { items, cardOf } = useMemo(() => evidenceIndex(turns), [turns]);

  const ask = useRef(startTurn);
  useLayoutEffect(() => {
    ask.current = startTurn;
  });
  const onAsk = useCallback((prompt: string) => {
    following.current = true;
    ask.current(prompt);
  }, []);

  // A new question or another conversation is read from its end, whatever was scrolled to before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以提问和切换会话为时机
  useLayoutEffect(() => {
    following.current = true;
  }, [asking, sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变化即跟随的时机
  useEffect(() => {
    if (following.current) end.current?.scrollIntoView({ block: "end" });
  }, [turns, tentative, asking]);

  const link = useMemo<EvidenceLink>(
    () => ({
      active: hovered ?? pinned,
      hover: setHovered,
      release: () => setPinned(undefined),
      cardOf,
      reveal: (ref, from) => {
        const selector = `[data-exhibit="${CSS.escape(ref.evidence_id)}"]`;
        const exhibit =
          from.closest("[data-turn]")?.querySelector<HTMLElement>(selector) ??
          [...(root.current?.querySelectorAll<HTMLElement>(selector) ?? [])].at(-1);
        if (!exhibit) {
          const item = items.get(ref.evidence_id);
          const card = cardOf(ref.evidence_id);
          if (item)
            host.inspect(
              item.base_run_id ?? item.run_id,
              card && !isAttribution(card) ? card : undefined,
            );
          return;
        }
        exhibit.focus({ preventScroll: true });
        exhibit.scrollIntoView({ block: "nearest" });
        setPinned(ref);
      },
    }),
    [hovered, pinned, items, cardOf, host],
  );

  const empty = turns.length === 0 && asking === undefined && !loading;
  const last = turns.at(-1);
  return (
    <EvidenceLinkContext value={link}>
      <ScrollArea
        className="min-h-0 flex-1"
        onScrollCapture={({ target }) => {
          if (target instanceof HTMLElement && target.contains(root.current))
            following.current =
              target.scrollHeight - target.scrollTop - target.clientHeight < FOLLOW_SLACK_PX;
        }}
      >
        <div className={cn("flex flex-col gap-5 px-4 py-4", className)} ref={root}>
          {loading ? <LoadingMark className="py-10" /> : null}
          {empty ? (
            <div className="flex flex-col items-start gap-2 py-6">
              <p className="text-secondary text-xs leading-5">{IDLE_TEXT}</p>
              {starters((officialViews.data ?? []).map((view) => view.title)).map((starter) => (
                <Button
                  className="max-w-full justify-start"
                  disabled={isRunning}
                  key={starter}
                  onClick={() => onAsk(starter)}
                  size="xs"
                  variant="secondary"
                >
                  <span className="truncate">{starter}</span>
                </Button>
              ))}
              {start ? <div className="mt-6 w-full">{start}</div> : null}
            </div>
          ) : null}
          {turns.map((turn) => (
            <BriefTurnView
              answerable={turn === last && !isRunning}
              host={host}
              key={turn.id}
              onAsk={onAsk}
              tentative={turn === last && turn.status === "running" ? tentative : undefined}
              turn={turn}
            />
          ))}
          {asking === undefined ? null : (
            <>
              <div className="ml-8 self-end whitespace-pre-wrap rounded-lg bg-trans-5 px-3 py-2 text-primary text-xs leading-5">
                {asking}
              </div>
              <LoadingMark className="self-start" />
            </>
          )}
          {failure ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <p className="text-negative text-xs">{failure}</p>
              {reconnect ? (
                <Button onClick={reconnect} size="xs" variant="secondary">
                  重新连接
                </Button>
              ) : null}
            </div>
          ) : null}
          <div ref={end} />
        </div>
      </ScrollArea>
    </EvidenceLinkContext>
  );
}
