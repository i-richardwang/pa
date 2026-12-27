import type { AgentTurnView, Clarification, LegalFollowup } from "@pa/server/console-protocol";
import {
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  CornerDownRightIcon,
  PaperclipIcon,
  ListIcon,
} from "lucide-react";
import { memo, type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import {
  Button,
  CopyButton,
  Magpie,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  TextMarkdown,
} from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { ExhibitCard } from "./ExhibitCard";
import { OptionRow } from "./OptionRow";
import { ProposalCard } from "./ProposalCard";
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
    <fieldset className="rounded-2xl border border-hairline p-1.5">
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

/** Next steps the main card admits: asked of the agent, or only its card where that is possible. */
function Followups({
  followups,
  rerun,
  onAsk,
}: {
  followups: readonly LegalFollowup[];
  rerun: BriefHost["rerun"];
  onAsk: (prompt: string) => void;
}): ReactElement {
  const [running, setRunning] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const preview = 2;
  return (
    <fieldset className="-mx-2 flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1">
      <legend className="sr-only">下一步分析</legend>
      {followups.slice(0, expanded ? undefined : preview).map((followup) => {
        const { label, prompt } = followup;
        return (
          <div className="group/next flex min-w-0 max-w-full items-center" key={label}>
            <Magpie.Button
              size="sm"
              variant="ghost"
              icon={<CornerDownRightIcon />}
              disabled={running !== undefined}
              className="min-w-0 max-w-full shrink! text-ink-2! pointer-coarse:min-h-10"
              onClick={() => onAsk(prompt)}
              title={prompt}
            >
              <span className="block truncate">{label}</span>
            </Magpie.Button>
            {rerun && followup.kind !== "explain" ? (
              <Magpie.IconButton
                label={`只看卡片：${label}`}
                icon={<ChartNoAxesColumnIcon />}
                size="sm"
                className="text-secondary opacity-0 transition-opacity group-focus-within/next:opacity-100 group-hover/next:opacity-100 data-loading:opacity-100 pointer-coarse:opacity-100"
                disabled={running !== undefined}
                loading={running === label}
                onClick={() => {
                  setRunning(label);
                  void rerun(followup).finally(() => setRunning(undefined));
                }}
              />
            ) : null}
          </div>
        );
      })}
      {followups.length > preview && (
        <Button
          size="xs"
          variant="tertiary-subtle"
          aria-expanded={expanded}
          disabled={running !== undefined}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "收起" : "更多追问"}
          <ChevronDownIcon aria-hidden="true" className={cn("size-3", expanded && "rotate-180")} />
        </Button>
      )}
    </fieldset>
  );
}

/** Build the index only when opened. It follows the rendered, permission-checked result,
 * including the actual period and grouping of otherwise identical titles. */
function AnswerIndex({ multiple }: { multiple: boolean }): ReactElement | null {
  const anchor = useRef<HTMLSpanElement>(null);
  const [needed, setNeeded] = useState(multiple);
  useLayoutEffect(() => {
    if (multiple) return;
    const turn = anchor.current?.closest("[data-turn]");
    const text = turn?.querySelector<HTMLElement>("[data-prose]");
    if (!turn || !text) return;
    const headings = text.querySelectorAll("h1,h2,h3,h4,h5,h6");
    if (!headings.length && !turn.querySelector("[data-exhibit], [data-decision]")) return;
    const viewport = turn.closest('[data-slot="scroll-area-viewport"]');
    const measure = () => setNeeded(text.offsetHeight > (viewport?.clientHeight || 640) * 0.6);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    if (viewport) observer.observe(viewport);
    return () => observer.disconnect();
  }, [multiple]);
  const trigger = useRef<HTMLButtonElement>(null);
  const destination = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<HTMLElement[]>([]);
  if (!needed) return <span ref={anchor} hidden />;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          destination.current = null;
          const turn = trigger.current?.closest("[data-turn]");
          setItems(
            Array.from(
              turn?.querySelectorAll<HTMLElement>(
                "[data-prose] :is(h1,h2,h3,h4,h5,h6), [data-exhibit], [data-decision]",
              ) ?? [],
            ),
          );
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger render={<Button ref={trigger} variant="tertiary-subtle" size="xs" />}>
        <ListIcon aria-hidden="true" className="size-3.5" />
        目录
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        aria-label="回答目录"
        className="w-72 max-w-[85vw] p-1"
        finalFocus={() => {
          const target = destination.current;
          if (!target?.isConnected) return true;
          target.tabIndex = -1;
          target.scrollIntoView({ block: "start" });
          return target;
        }}
      >
        <Magpie.RowList>
          {items.map((target, i) => {
            const label = target.getAttribute("aria-label") ?? target.textContent;
            const slice = [
              target.querySelector("[data-exhibit-slice]")?.textContent,
              target.querySelector("[data-conditions]")?.getAttribute("data-conditions"),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: 每次打开时按照当前回答顺序取一次快照
              <Magpie.Row key={i}>
                <Magpie.RowButton
                  onClick={() => {
                    destination.current = target;
                    setOpen(false);
                  }}
                >
                  <span className="block wrap-anywhere">{label}</span>
                  {slice && <span className="block text-caption text-secondary">{slice}</span>}
                </Magpie.RowButton>
              </Magpie.Row>
            );
          })}
        </Magpie.RowList>
      </PopoverPopup>
    </Popover>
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
    <div className="flex max-w-[85%] flex-col items-end gap-1 self-end">
      <p className="max-w-full whitespace-pre-wrap wrap-anywhere rounded-2xl bg-muted px-4 py-2.5 text-body text-ink">
        {children}
      </p>
      {attachments?.length ? (
        <Popover>
          <PopoverTrigger render={<Button variant="tertiary-subtle" size="xs" />}>
            <PaperclipIcon aria-hidden="true" className="size-3.5" />
            随问题发送 · {attachments.length}
          </PopoverTrigger>
          <PopoverPopup align="end" aria-label="随问题发送的引用" className="w-72 max-w-[85vw] p-3">
            <ul className="space-y-2 wrap-anywhere text-caption">
              {attachments.map((label, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 同名引用按发送时的固定顺序展示
                <li key={index}>{label}</li>
              ))}
            </ul>
          </PopoverPopup>
        </Popover>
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
  /** The way to an answer after all; only while the turn broke off and nothing followed. */
  again?: TurnAction;
}): ReactElement {
  if (turn.role === "user")
    return <QuestionBubble attachments={turn.attachments}>{turn.content}</QuestionBubble>;
  const { id, status, cards = [], proposals = [], clarification, followups = [], error } = turn;
  const deciding =
    clarification || proposals.some((p) => p.status === "pending" || p.status === "executing");
  const prose = tentative.trim() ? tentative : turn.content;
  const pending = proposals.some((p) => p.status === "pending");
  return (
    <article aria-label="AI 回答" className="group/turn flex min-w-0 flex-col gap-4" data-turn={id}>
      <div className="flex min-h-7 min-w-0 items-center gap-2 empty:hidden">
        <TurnTrace answering={tentative.trim() !== ""} turn={turn} />
        {status === "completed" && (prose || cards.length > 1) && (
          <AnswerIndex multiple={cards.length > 1} />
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
      </div>
      {prose.trim() ? (
        <div data-prose className="min-w-0 wrap-anywhere [&_:is(h1,h2,h3,h4,h5,h6)]:scroll-mt-4">
          <TextMarkdown byModel className="text-body leading-7" md={prose} />
        </div>
      ) : null}
      {cards.map((card) => (
        <ExhibitCard grouped={cards.length > 1} card={card} host={host} key={card.run_id} />
      ))}
      {(proposals.length > 0 || clarification) && (
        <section
          data-decision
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
        <Followups followups={followups} onAsk={onAsk} rerun={host.rerun} />
      ) : null}
    </article>
  );
});
