import { useIsFetching, useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpRightIcon, LockIcon } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { officialViewsQueryOptions, queryKeys } from "#/queries";
import { PageFailure } from "#/shared/PageFailure";
import { Button, EmptyPanel, Magpie, ScrollArea } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { BriefTurnView, QuestionBubble } from "./BriefTurnView";
import { useAgentCopilot } from "./copilot_context";
import { openingOf } from "./starters";
import { type TurnAction, TurnNotice } from "./TurnNotice";
import { Thinking } from "./TurnTrace";

/** How far from the end the thread still counts as being read at its end. */
const FOLLOW_SLACK_PX = 48;

/** Failures the same question would only run into again. */
const REVISED = new Set(["STEP_LIMIT", "REPLY_TRUNCATED"]);

function ConversationStart({ children }: { children: ReactNode }): ReactElement {
  const copilot = useAgentCopilot();
  const contextual = Boolean(
    copilot.handoff || (!copilot.pageExcluded && (copilot.page?.board_id || copilot.page?.unit_id)),
  );
  const views = useQuery({ ...officialViewsQueryOptions, enabled: !contextual });
  const opening = openingOf(
    copilot,
    (views.data ?? []).map((view) => view.title),
  );
  const pending = !contextual && views.isPending;
  return (
    <div className="@container/start mx-auto my-auto flex w-full max-w-xl flex-col gap-8">
      <div className="flex flex-col gap-5">
        <h2 className="text-balance px-1 font-medium text-title text-ink @xs/start:text-figure @sm/start:text-hero">
          {opening.heading}
        </h2>
        <div aria-busy={pending} className="rounded-2xl border border-hairline" data-frame="rows">
          <Magpie.RowList>
            {opening.questions.map((question) => (
              <Magpie.Row key={question}>
                {pending ? (
                  <Magpie.Skeleton className="w-2/3" />
                ) : (
                  <div
                    className={cn(
                      "flex items-center justify-between gap-3",
                      copilot.isRunning && "text-ink-3",
                    )}
                  >
                    <Magpie.RowButton
                      disabled={copilot.isRunning}
                      onClick={() => {
                        copilot.sendDraft(question);
                        copilot.focusComposer();
                      }}
                      title="直接发送这个问题"
                    >
                      <span className="block text-balance">{question}</span>
                    </Magpie.RowButton>
                    <ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0 text-ink-2" />
                  </div>
                )}
              </Magpie.Row>
            ))}
          </Magpie.RowList>
        </div>
      </div>
      {!copilot.handoff && children}
    </div>
  );
}

/**
 * The conversation on screen: questions, reasoning, cards and conclusions. Its scrolling area
 * never fades at the ends: the mask would clip a card shown full screen from it.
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
  const root = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const cardsOnTheWay = useIsFetching({ queryKey: queryKeys.shownCards.all });

  const latest = useRef(copilot);
  useLayoutEffect(() => {
    latest.current = copilot;
  });
  const onAsk = useCallback((prompt: string) => latest.current.startTurn(prompt), []);

  const { unopened, locked } = copilot;
  const empty = turns.length === 0 && asking === undefined && !loading;
  // A new question or another conversation is read from its end, whatever was scrolled to before.
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只以提问和切换会话为时机
  useLayoutEffect(() => {
    setFollowing(true);
  }, [asking, sessionId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 内容变化即跟随的时机
  useLayoutEffect(() => {
    if (following && (!empty || failure)) end.current?.scrollIntoView({ block: "end" });
  }, [turns, tentative, asking, cardsOnTheWay, following, empty, failure]);

  const last = turns.at(-1);
  function beginConversation(): void {
    copilot.selectSession(undefined);
    copilot.focusComposer();
  }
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
    if (last.error?.code === "CONTEXT_OVERFLOW")
      return { label: "开始新对话", onClick: beginConversation };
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
    <div className="relative min-h-0 flex-1">
      <ScrollArea
        fill={empty}
        onScrollCapture={({ target }) => {
          if (target instanceof HTMLElement && target.contains(root.current))
            setFollowing(
              target.scrollHeight - target.scrollTop - target.clientHeight < FOLLOW_SLACK_PX,
            );
        }}
      >
        <div
          className={cn("flex flex-col gap-7 px-4 py-6", empty && "min-h-full", className)}
          ref={root}
        >
          {loading ? (
            <div className="flex justify-center py-10">
              <Magpie.Spinner aria-label="正在读取对话" size="lg" />
            </div>
          ) : null}
          {empty && locked ? (
            <div className="flex min-h-0 flex-1 flex-col" role="status">
              <EmptyPanel
                action={<Button onClick={beginConversation}>开始新对话</Button>}
                icon={<LockIcon />}
                text={locked}
              />
            </div>
          ) : empty && unopened ? (
            <PageFailure
              error={unopened.error}
              leave={{ label: "开始新对话", onClick: beginConversation }}
              noun="这段对话"
              retry={unopened.retry}
            />
          ) : empty ? (
            <ConversationStart>{start}</ConversationStart>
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
              <Thinking sending />
            </>
          )}
          {failure ? (
            <TurnNotice action={reconnect && { label: "重新连接", onClick: reconnect }}>
              {failure}
            </TurnNotice>
          ) : null}
          {!empty || failure ? <div ref={end} /> : null}
        </div>
      </ScrollArea>
      {!following && !empty ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
          <Button
            aria-label="回到最新消息"
            circular
            className="pointer-events-auto"
            onClick={() => {
              setFollowing(true);
              copilot.focusComposer();
            }}
            size="icon"
            title="回到最新消息"
          >
            <ArrowDownIcon aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
