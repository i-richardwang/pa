import type { AgentTurnView, Clarification, LegalFollowup } from "@pa/server/console-protocol";
import { memo, type ReactElement, type ReactNode, useState } from "react";
import { cn } from "#/lib/cn";
import { Button, CopyButton, TextMarkdown } from "#/ui/index";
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
    <fieldset className="rounded-xl border border-trans-10 p-1.5">
      <legend className="sr-only">需要你确认</legend>
      <p className="px-2.5 pt-1.5 pb-1 font-medium text-primary text-sm leading-6">{question}</p>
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
  return (
    <fieldset className="-mx-2.5">
      <legend className="sr-only">下一步分析</legend>
      {followups.map((followup) => {
        const { label, prompt } = followup;
        return (
          <OptionRow
            aside={
              rerun && followup.kind !== "explain" ? (
                <Button
                  aria-label={`只看卡片：${label}`}
                  className="text-secondary pointer-coarse:border pointer-coarse:border-trans-10"
                  disabled={running !== undefined}
                  loading={running === label}
                  onClick={() => {
                    setRunning(label);
                    void rerun(followup).finally(() => setRunning(undefined));
                  }}
                  size="xs"
                  title="不经 AI 解读，直接打开重算后的卡片"
                  variant="tertiary"
                >
                  只看卡片
                </Button>
              ) : null
            }
            disabled={running !== undefined}
            key={label}
            label={label}
            onPick={() => onAsk(prompt)}
          />
        );
      })}
    </fieldset>
  );
}

/** A question as it was asked, on the reader's side of the conversation. */
export function QuestionBubble({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-2xl bg-trans-5 px-3.5 py-2 text-primary text-sm leading-6">
      {children}
    </p>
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
  if (turn.role === "user") return <QuestionBubble>{turn.content}</QuestionBubble>;
  const { id, status, cards = [], proposals = [], clarification, followups = [], error } = turn;
  const prose = tentative.trim() ? tentative : turn.content;
  return (
    <article aria-label="AI 回答" className="group/turn flex min-w-0 flex-col gap-4" data-turn={id}>
      <TurnTrace answering={tentative.trim() !== ""} turn={turn} />
      {cards.map((card) => (
        <ExhibitCard card={card} host={host} key={card.run_id} />
      ))}
      {prose.trim() ? <TextMarkdown byModel className="text-sm leading-6" md={prose} /> : null}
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
      {status === "cancelled" ? (
        <TurnNotice action={again} quiet>
          {error?.message ?? "已停止生成"}
        </TurnNotice>
      ) : error ? (
        <TurnNotice action={again}>{error.message}</TurnNotice>
      ) : null}
      {status === "completed" && turn.content ? (
        <CopyButton
          className={cn(
            "-mt-2 -ml-1.5 self-start text-tertiary transition-opacity hover:text-secondary focus-visible:opacity-100 group-hover/turn:opacity-100 pointer-coarse:opacity-100",
            !answerable && "opacity-0",
          )}
          iconOnly
          label="复制回答"
          size="icon-xs"
          title="复制回答"
          value={turn.content}
        />
      ) : null}
      {answerable && status === "completed" && followups.length > 0 ? (
        <Followups followups={followups} onAsk={onAsk} rerun={host.rerun} />
      ) : null}
    </article>
  );
});
