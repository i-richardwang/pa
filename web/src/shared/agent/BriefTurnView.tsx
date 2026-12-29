import type { AgentTurnView, Clarification, LegalFollowup } from "@pa/server/console-protocol";
import { ChevronDownIcon, CornerDownRightIcon, PaperclipIcon, ListIcon } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import {
  Button,
  CopyButton,
  PopoverRoot,
  PopoverPopup,
  PopoverTrigger,
  TextMarkdown,
  Row,
  RowButton,
  RowList,
} from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { ExhibitCard } from "./ExhibitCard";
import { OptionRow } from "./OptionRow";
import { ProposalCard, ProposalLink } from "./ProposalCard";
import { type TurnAction, TurnNotice } from "./TurnNotice";
import { TurnTrace } from "./TurnTrace";

function ClarificationBlock({
  clarification: { question, options },
  disabled,
  reply,
  onAsk,
}: {
  clarification: Clarification;
  disabled: boolean;
  reply: string | undefined;
  onAsk: (prompt: string) => void;
}): ReactElement {
  return (
    <fieldset
      data-clarification={!disabled || undefined}
      tabIndex={-1}
      className="min-w-0 rounded-2xl border border-hairline p-1.5"
    >
      <legend className="sr-only">需要你确认</legend>
      <p className="px-2.5 pt-1.5 pb-1 font-medium text-heading text-ink leading-6">{question}</p>
      {options.map(({ label, prompt }) => (
        <OptionRow
          chosen={reply === prompt}
          disabled={disabled}
          key={label}
          label={label}
          onPick={() => onAsk(prompt)}
        />
      ))}
    </fieldset>
  );
}

function Followups({
  followups,
  onAsk,
}: {
  followups: readonly LegalFollowup[];
  onAsk: (prompt: string) => void;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const preview = 2;
  return (
    <fieldset className="-mx-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      <legend className="sr-only">下一步分析</legend>
      {followups.slice(0, expanded ? undefined : preview).map(({ label, prompt }) => (
        <Button
          key={label}
          size="xs"
          variant="tertiary"
          icon={<CornerDownRightIcon />}
          className="min-w-0 max-w-full shrink! text-ink-2! pointer-coarse:min-h-10"
          onClick={() => onAsk(prompt)}
          title={prompt}
        >
          <span className="block truncate">{label}</span>
        </Button>
      ))}
      {followups.length > preview && (
        <Button
          size="xs"
          variant="tertiary-subtle"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : "更多追问"}
          <ChevronDownIcon aria-hidden="true" className={cn("size-3", expanded && "rotate-180")} />
        </Button>
      )}
    </fieldset>
  );
}

function AnswerIndex({ cards }: { cards: NonNullable<AgentTurnView["cards"]> }): ReactElement {
  const trigger = useRef<HTMLButtonElement>(null);
  const destination = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <PopoverRoot
      open={open}
      onOpenChange={(next) => {
        if (next) destination.current = null;
        setOpen(next);
      }}
    >
      <PopoverTrigger render={<Button ref={trigger} variant="tertiary-subtle" size="xs" />}>
        <ListIcon aria-hidden="true" className="size-3.5" />
        本轮 {cards.length} 张卡片
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        aria-label="本轮卡片"
        className="w-72 max-w-[85vw] p-1"
        finalFocus={() => {
          const target = destination.current;
          if (!target?.isConnected) return true;
          target.tabIndex = -1;
          target.scrollIntoView({ block: "start" });
          return target;
        }}
      >
        <RowList>
          {cards.map(({ run_id, title }, index) => (
            <Row key={run_id}>
              <RowButton
                onClick={() => {
                  destination.current =
                    trigger.current
                      ?.closest("[data-turn]")
                      ?.querySelector<HTMLElement>(`[data-exhibit="${CSS.escape(run_id)}"]`) ??
                    null;
                  setOpen(false);
                }}
              >
                <span className="block wrap-anywhere">
                  {index + 1}. {title}
                </span>
              </RowButton>
            </Row>
          ))}
        </RowList>
      </PopoverPopup>
    </PopoverRoot>
  );
}

/** A question as it was asked, on the reader's side of the conversation. */
export function QuestionBubble({
  children,
  attachments,
}: {
  children: ReactNode;
  attachments?: string[];
}): ReactElement {
  return (
    <div className="flex max-w-full flex-row-reverse items-end gap-1 self-end">
      <p className="min-w-0 max-w-[85cqi] whitespace-pre-wrap wrap-anywhere rounded-2xl bg-muted px-4 py-2.5 text-body text-ink">
        {children}
      </p>
      {attachments?.length ? (
        <PopoverRoot>
          <PopoverTrigger
            render={
              <Button
                variant="tertiary-subtle"
                size="xs"
                className="mb-1 shrink-0 gap-1"
                aria-label={`随问题发送 · ${attachments.length}`}
                title="随问题发送的引用"
              />
            }
          >
            <PaperclipIcon aria-hidden="true" className="size-3.5" />
            {attachments.length}
          </PopoverTrigger>
          <PopoverPopup align="end" aria-label="随问题发送的引用" className="w-72 max-w-[85vw] p-3">
            <ul className="space-y-2 wrap-anywhere text-caption">
              {attachments.map((label, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 同名引用按发送时的固定顺序展示
                <li key={index}>{label}</li>
              ))}
            </ul>
          </PopoverPopup>
        </PopoverRoot>
      ) : null}
    </div>
  );
}

/**
 * One turn of a conversation: what was asked, or how the answer was reached, the cards it rests on
 * and what it concludes from them.
 */
export const BriefTurnView = memo(function BriefTurnView({
  turn,
  tentative = "",
  answerable,
  reply,
  host,
  onAsk,
  onReveal,
  again,
}: {
  turn: AgentTurnView;
  /** Text of the step in progress, which may still turn out to be narration. */
  tentative?: string;
  /** Whether the turn is the latest and nothing runs, so its options and next steps are live. */
  answerable: boolean;
  /** What the reader said next, which may have been one of the options offered. */
  reply?: string;
  host: BriefHost;
  onAsk: (prompt: string) => void;
  onReveal?: (node: HTMLElement) => void;
  /** The way to an answer after all; only while the turn broke off and nothing followed. */
  again?: TurnAction;
}): ReactElement {
  const article = useRef<HTMLElement>(null);
  const [expandedIn, setExpandedIn] = useState<string>();
  const [preview, setPreview] = useState(false);
  useLayoutEffect(() => {
    const first = preview && article.current?.querySelector<HTMLElement>("[data-exhibit]");
    if (first) onReveal?.(first);
  }, [preview, onReveal]);

  function review(id: string) {
    const nodes = article.current?.querySelectorAll<HTMLElement>("[data-proposal-id]");
    const target = nodes && Array.from(nodes).find((node) => node.dataset.proposalId === id);
    if (target) onReveal?.(target);
  }
  if (turn.role === "user")
    return <QuestionBubble attachments={turn.attachments}>{turn.content}</QuestionBubble>;
  const { id, status, cards = [], proposals = [], clarification, followups = [], error } = turn;
  const deciding =
    clarification || proposals.some((p) => p.status === "pending" || p.status === "executing");
  const origin =
    !deciding && !error && !proposals.length && host.origin?.turnIds.has(id)
      ? host.origin
      : undefined;
  const folded = origin && expandedIn !== origin.boardId;
  const prose = tentative.trim() ? tentative : turn.content;
  const deferred = status === "running" && !preview && cards.length > 0;
  const pending = proposals.some((p) => p.status === "pending");
  // One in-place edit already has a line in the trace. Use it as the receipt, with details on demand.
  const single = proposals.length === 1 ? proposals[0] : undefined;
  const receipt =
    single?.status === "executed" &&
    single.result?.board_id &&
    status === "completed" &&
    !cards.length &&
    !clarification &&
    turn.trace?.some((step) => step.kind === "tool" && step.proposal_id === single.id)
      ? single
      : undefined;
  return (
    <article
      ref={article}
      aria-label="AI 回答"
      className="group/turn flex min-w-0 flex-col gap-3 @lg/page:gap-4"
      data-turn={id}
    >
      {origin && (
        <Button
          variant="tertiary-subtle"
          size="xs"
          className="-ml-2 min-w-0 max-w-full self-start"
          aria-expanded={!folded}
          onClick={() => setExpandedIn(folded ? origin.boardId : undefined)}
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 transition-transform motion-reduce:transition-none",
              folded && "-rotate-90",
            )}
          />
          已整理到{origin.layout === "document" ? "报告" : "看板"}
          <span className="truncate text-secondary">· {folded ? "查看原回答" : "收起原回答"}</span>
        </Button>
      )}
      {!folded && (
        <>
          <TurnTrace answering={tentative.trim() !== ""} turn={turn} receipt={receipt}>
            {receipt && <ProposalLink proposal={receipt} host={host} />}
            {deferred ? (
              <Button
                variant="tertiary"
                size="xs"
                icon={<ListIcon />}
                className="min-w-0 max-w-[55%] shrink!"
                aria-label={`查看 ${cards.length} 张卡片`}
                title={cards.length === 1 ? cards[0]?.title : undefined}
                onClick={() => setPreview(true)}
              >
                <span className="shrink-0">查看 {cards.length} 张卡片</span>
                {cards.length === 1 && (
                  <span className="hidden min-w-0 truncate text-secondary @lg/page:inline">
                    · {cards[0]?.title}
                  </span>
                )}
              </Button>
            ) : (
              cards.length > 1 && <AnswerIndex cards={cards} />
            )}
            {status === "completed" && turn.content ? (
              <CopyButton
                className="ml-auto text-tertiary opacity-0 transition-opacity hover:text-secondary focus-visible:opacity-100 group-hover/turn:opacity-100 pointer-coarse:opacity-100"
                iconOnly
                label="复制回答"
                size="icon-xs"
                title="复制回答"
                value={turn.content}
              />
            ) : null}
          </TurnTrace>
          {prose.trim() ? (
            <div data-prose className="min-w-0 wrap-anywhere">
              <TextMarkdown byModel className="text-body leading-6 @lg/page:leading-7" md={prose} />
            </div>
          ) : null}
          {!deferred &&
            cards.map((card) => {
              const save = proposals.find(
                (p) =>
                  p.status === "pending" &&
                  p.change?.kind === "view.save" &&
                  p.change.run_id === card.run_id,
              );
              return (
                <ExhibitCard
                  grouped={cards.length > 1}
                  card={card}
                  host={host}
                  key={card.run_id}
                  onReviewProposal={save ? () => review(save.id) : undefined}
                />
              );
            })}
          {!deferred && !receipt && (proposals.length > 0 || clarification) && (
            <section
              aria-label={
                pending || (clarification && answerable)
                  ? "待确认"
                  : proposals.some((p) => p.status === "executing")
                    ? "执行中"
                    : clarification
                      ? "追问"
                      : "处理结果"
              }
              className="flex min-w-0 flex-col gap-4"
            >
              {proposals.map((proposal) => (
                <ProposalCard host={host} key={proposal.id} proposal={proposal} />
              ))}
              {clarification ? (
                <ClarificationBlock
                  clarification={clarification}
                  disabled={!answerable}
                  onAsk={onAsk}
                  reply={reply}
                />
              ) : null}
            </section>
          )}
          {status === "cancelled" ? (
            <TurnNotice action={again} quiet>
              {error?.message ?? "已停止生成"}
            </TurnNotice>
          ) : error ? (
            <TurnNotice action={again}>{error.message}</TurnNotice>
          ) : null}
          {answerable && !deciding && status === "completed" && followups.length > 0 ? (
            <Followups followups={followups} onAsk={onAsk} />
          ) : null}
        </>
      )}
    </article>
  );
});
