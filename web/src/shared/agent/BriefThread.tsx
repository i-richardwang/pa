import { isAttribution } from "@pa/kernel/protocol";
import type { AgentTurnView, EvidenceItem } from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { SparklesIcon } from "lucide-react";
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
import { PageFailure } from "#/shared/PageFailure";
import { Button, ScrollArea } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { BriefTurnView, QuestionBubble } from "./BriefTurnView";
import { useAgentCopilot } from "./copilot_context";
import { type EvidenceLink, EvidenceLinkContext, type EvidenceRef } from "./evidence_link";
import { openingOf } from "./starters";
import { type TurnAction, TurnNotice } from "./TurnNotice";
import { Thinking } from "./TurnTrace";

/** How far from the end the thread still counts as being read at its end. */
const FOLLOW_SLACK_PX = 48;

/** Failures the same question would only run into again. */
const REVISED = new Set(["STEP_LIMIT", "REPLY_TRUNCATED"]);

/** Every piece of evidence, whether prose cites it, and its card wherever the conversation shows it. */
function evidenceIndex(turns: readonly AgentTurnView[]) {
  const items = new Map<string, EvidenceItem>();
  const citations = new Set<string>();
  const cards = new Map<string, Extract<AgentTurnView["cards"][number], { unavailable: false }>>();
  for (const turn of turns) {
    if (turn.redacted) continue;
    for (const item of turn.evidence ?? []) items.set(item.evidence_id, item);
    for (const block of turn.brief ?? [])
      if (block.kind === "prose") for (const c of block.citations) citations.add(c.evidence_id);
    for (const card of turn.cards) if (!card.unavailable) cards.set(card.run_id, card);
  }
  const cardOf = (evidenceId: string) => cards.get(items.get(evidenceId)?.run_id ?? "")?.payload;
  return { items, cardOf, cited: (evidenceId: string) => citations.has(evidenceId) };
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
  const copilot = useAgentCopilot();
  const { turns, loading, asking, tentative, isRunning, failure, reconnect, sessionId } = copilot;
  const officialViews = useQuery(officialViewsQueryOptions);
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [pinned, setPinned] = useState<EvidenceRef>();
  const [hovered, setHovered] = useState<EvidenceRef>();
  const { items, cardOf, cited } = useMemo(() => evidenceIndex(turns), [turns]);

  const latest = useRef(copilot);
  useLayoutEffect(() => {
    latest.current = copilot;
  });
  const onAsk = useCallback((prompt: string) => latest.current.startTurn(prompt), []);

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
      cited,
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
    [hovered, pinned, items, cited, cardOf, host],
  );

  const { unopened } = copilot;
  const empty = turns.length === 0 && asking === undefined && !loading;
  const last = turns.at(-1);
  const opening = openingOf(
    copilot,
    (officialViews.data ?? []).map((view) => view.title),
  );
  /** What to do about a last turn whose answer broke off. */
  function askAgain(): TurnAction | undefined {
    const question = turns.at(-2)?.content;
    if (
      !question ||
      isRunning ||
      failure ||
      !(last?.status === "failed" || last?.status === "cancelled")
    )
      return undefined;
    // Asked the same way it would end the same way, or its reader has thought better of it.
    return last.status === "cancelled" || REVISED.has(last.error?.code ?? "")
      ? {
          label: "修改问题",
          onClick: () => {
            copilot.setDraft(question);
            copilot.focusComposer();
          },
        }
      : { label: "重试", onClick: () => copilot.retryTurn(question) };
  }
  return (
    <EvidenceLinkContext value={link}>
      <ScrollArea
        className="min-h-0 flex-1"
        fill={empty}
        onScrollCapture={({ target }) => {
          if (target instanceof HTMLElement && target.contains(root.current))
            following.current =
              target.scrollHeight - target.scrollTop - target.clientHeight < FOLLOW_SLACK_PX;
        }}
      >
        <div
          className={cn("flex flex-col gap-7 px-4 py-6", empty && "min-h-full", className)}
          ref={root}
        >
          {loading ? <LoadingMark className="py-10" /> : null}
          {empty && unopened ? (
            <PageFailure
              error={unopened.error}
              leave={{ label: "开始新对话", onClick: () => copilot.selectSession(undefined) }}
              noun="这段对话"
              retry={unopened.retry}
            />
          ) : empty ? (
            <div
              className={cn(
                "my-auto flex flex-col items-center gap-2",
                // The questions name the official views, so they wait for them rather than change.
                officialViews.isPending && "invisible",
              )}
            >
              <h2 className="mb-4 text-center font-medium text-2xl text-primary">
                {opening.heading}
              </h2>
              {opening.questions.map((question) => (
                <Button
                  className="h-auto max-w-full whitespace-normal py-2 text-left md:h-auto md:px-3.5 md:py-1.5"
                  disabled={isRunning}
                  key={question}
                  onClick={() => copilot.sendDraft(question)}
                >
                  <SparklesIcon aria-hidden="true" className="size-3.5 text-secondary" />
                  {question}
                </Button>
              ))}
              {start && !copilot.handoff ? <div className="mt-10 w-full">{start}</div> : null}
            </div>
          ) : null}
          {turns.map((turn, i) => (
            <BriefTurnView
              answerable={turn === last && !isRunning}
              host={host}
              key={turn.id}
              onAsk={onAsk}
              again={turn === last ? askAgain() : undefined}
              reply={turns[i + 1]?.content}
              tentative={turn === last && turn.status === "running" ? tentative : undefined}
              turn={turn}
            />
          ))}
          {asking === undefined ? null : (
            <>
              <QuestionBubble>{asking}</QuestionBubble>
              <Thinking />
            </>
          )}
          {failure ? (
            <TurnNotice action={reconnect && { label: "重新连接", onClick: reconnect }}>
              {failure}
            </TurnNotice>
          ) : null}
          <div ref={end} />
        </div>
      </ScrollArea>
    </EvidenceLinkContext>
  );
}
