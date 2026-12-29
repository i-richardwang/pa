import { useQuery } from "@tanstack/react-query";
import { SendHorizontalIcon, LockIcon } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { officialViewsQueryOptions } from "#/queries";
import { PageFailure } from "#/shared/PageFailure";
import {
  Button,
  EmptyPanel,
  ScrollArea,
  ConfirmDialog,
  Row,
  RowButton,
  RowList,
  Skeleton,
  Spinner,
} from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { BriefTurnView, QuestionBubble } from "./BriefTurnView";
import { useAgentCopilot } from "./copilot_context";
import { openingOf } from "./starters";
import { type TurnAction, TurnNotice } from "./TurnNotice";
import { Thinking } from "./TurnTrace";
import { type ThreadNavigation, useThreadReading } from "./use_thread_reading";

/** Failures the same question would only run into again. */
const REVISED = new Set(["STEP_LIMIT", "REPLY_TRUNCATED"]);

function StarterQuestions({
  questions,
  pending,
}: {
  questions: string[];
  pending: boolean;
}): ReactElement {
  const copilot = useAgentCopilot();
  return (
    <div aria-busy={pending} className="w-full text-ink-2">
      <RowList>
        {questions.map((question) => (
          <Row key={question}>
            {pending ? (
              <div className="flex min-h-11 items-center">
                <Skeleton className="w-2/3" />
              </div>
            ) : (
              <div className="group/question flex min-h-11 items-center gap-4 text-caption @lg/page:text-body">
                <RowButton
                  disabled={copilot.isRunning}
                  onClick={() => {
                    copilot.sendDraft(question);
                    copilot.focusComposer();
                  }}
                  title="直接发送这个问题"
                >
                  <span className="block text-pretty">{question}</span>
                </RowButton>
                <SendHorizontalIcon
                  aria-hidden="true"
                  className="ml-auto size-4 shrink-0 text-ink-3 transition-opacity pointer-fine:opacity-0 group-hover/question:text-ink group-hover/question:opacity-100 group-focus-within/question:opacity-100"
                />
              </div>
            )}
          </Row>
        ))}
      </RowList>
    </div>
  );
}

/**
 * The conversation on screen: questions, reasoning, cards and conclusions. Its scrolling area
 * never fades at the ends: the mask would clip a card shown full screen from it.
 */
export function BriefThread({
  host,
  composer,
  className,
}: {
  host: BriefHost;
  composer?: (navigation?: ThreadNavigation) => ReactNode;
  /** Column of the turns within the scrolling area. */
  className?: string;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { turns, loading, asking, tentative, isRunning, failure, reconnect } = copilot;
  const { root, navigation } = useThreadReading(copilot);
  const [replacement, setReplacement] = useState<{ slot: string; question: string }>();
  const latest = useRef(copilot);
  useLayoutEffect(() => {
    latest.current = copilot;
  });
  const onAsk = useCallback((prompt: string) => latest.current.startTurn(prompt), []);

  const { unopened, locked } = copilot;
  const empty = turns.length === 0 && asking === undefined && !loading;
  const welcome = empty && !locked && !unopened && !failure;
  const contextual = copilot.mentions.length > 0;
  const views = useQuery({ ...officialViewsQueryOptions, enabled: welcome && !contextual });
  const opening = openingOf(
    copilot,
    (views.data ?? []).map((view) => view.title),
  );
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
    return !copilot.retryTurn || last.status === "cancelled" || REVISED.has(last.error?.code ?? "")
      ? {
          label: "修改问题",
          onClick: () => {
            if (copilot.draft && copilot.draft !== question) {
              setReplacement({ slot: copilot.slotKey, question });
              return;
            }
            copilot.setDraft(question);
            copilot.focusComposer();
          },
        }
      : { label: "重试", onClick: copilot.retryTurn };
  }
  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col",
        welcome && "overflow-y-auto overscroll-contain",
      )}
    >
      <ConfirmDialog
        open={replacement?.slot === copilot.slotKey && !!replacement}
        title="替换当前草稿？"
        description="将上一条问题放回输入框，保留当前引用。"
        confirmLabel="替换草稿"
        onOpenChange={(open) => {
          if (!open) setReplacement(undefined);
        }}
        onConfirm={() => {
          if (!replacement || replacement.slot !== copilot.slotKey) return;
          copilot.setDraft(replacement.question);
          setReplacement(undefined);
          copilot.focusComposer();
        }}
      />
      {welcome && (
        <div className={cn("mx-auto mt-auto w-full shrink-0 px-4 pt-8 pb-4", className)}>
          <h2
            className={cn(
              "text-balance font-medium text-xl leading-snug tracking-tight text-ink",
              className && "text-center @xl/page:text-hero @xl/page:pb-2",
            )}
          >
            {opening.heading}
          </h2>
        </div>
      )}
      {!welcome && (
        <div className="relative min-h-0 flex-1">
          <ScrollArea fill={empty}>
            <div
              className={cn(
                "flex flex-col gap-5 px-4 py-4 @lg/page:gap-7 @lg/page:py-6 [overflow-anchor:none]",
                empty && "min-h-full",
                className,
              )}
              ref={root}
            >
              {loading ? (
                <div className="pa-progress flex justify-center py-10">
                  <Spinner aria-label="正在读取对话" size="lg" />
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
              ) : null}
              {turns.map((turn, i) => (
                <BriefTurnView
                  answerable={turn === last && !isRunning}
                  host={host}
                  key={turn.id}
                  onAsk={onAsk}
                  onReveal={navigation?.reveal}
                  again={turn === last ? askAgain() : undefined}
                  reply={turns[i + 1]?.content}
                  tentative={turn === last ? tentative : undefined}
                  turn={turn}
                />
              ))}
              {asking === undefined ? null : (
                <>
                  <QuestionBubble>{asking}</QuestionBubble>
                  <Thinking>正在发送</Thinking>
                </>
              )}
              {failure ? (
                <TurnNotice action={reconnect && { label: "重新连接", onClick: reconnect }}>
                  {failure}
                </TurnNotice>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      )}
      {composer?.(navigation)}
      {welcome && (
        <div
          className={cn(
            "mx-auto mb-auto flex w-full shrink-0 flex-col px-4 pb-8 @lg/page:pb-12 [&>div]:px-1 @lg/page:[&>div]:px-3",
            className,
          )}
        >
          <StarterQuestions
            questions={opening.questions}
            pending={!contextual && views.isPending}
          />
        </div>
      )}
    </div>
  );
}
