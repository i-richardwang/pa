import type {
  AgentTurnView,
  BriefBlock,
  ClarificationOption,
  LegalFollowup,
} from "@pa/server/console-protocol";
import { LoadingMark } from "@pa/result-view";
import { LockIcon, ZapIcon } from "lucide-react";
import { memo, type ReactElement, useState } from "react";
import { Button, TextMarkdown } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { ExhibitCard } from "./ExhibitCard";
import { ProposalCard } from "./ProposalCard";
import { ProseBlock } from "./ProseBlock";
import { TurnTrace } from "./TurnTrace";

function ClarificationBlock({
  question,
  options,
  disabled,
  onAsk,
}: {
  question: string;
  options: readonly ClarificationOption[];
  disabled: boolean;
  onAsk: (prompt: string) => void;
}): ReactElement {
  return (
    <fieldset className="flex flex-col gap-2 rounded-xl border border-trans-10 p-3.5">
      <legend className="sr-only">需要你确认</legend>
      <p className="text-primary text-xs leading-5">{question}</p>
      <div className="flex flex-wrap gap-2">
        {options.map(({ label, prompt }) => (
          <Button
            disabled={disabled}
            key={label}
            onClick={() => onAsk(prompt)}
            size="xs"
            variant="secondary"
          >
            {label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}

/** Next steps the main card admits: asked of the agent, or run at once where that is possible. */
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
    <fieldset className="flex flex-wrap gap-1.5">
      <legend className="sr-only">下一步分析</legend>
      {followups.map((followup) => {
        const { label, prompt } = followup;
        return (
          <span
            className="inline-flex items-center rounded-full border border-trans-10 px-0.5"
            key={label}
          >
            <Button
              className="rounded-full"
              disabled={running !== undefined}
              onClick={() => onAsk(prompt)}
              size="xs"
              variant="tertiary"
            >
              {label}
            </Button>
            {rerun && followup.kind !== "explain" ? (
              <Button
                aria-label={`直接重算：${label}`}
                className="rounded-full"
                disabled={running !== undefined}
                loading={running === label}
                onClick={() => {
                  setRunning(label);
                  void rerun(followup).finally(() => setRunning(undefined));
                }}
                size="icon-xs"
                title="不经 AI，直接重算这张卡片"
                variant="tertiary"
              >
                <ZapIcon aria-hidden="true" className="size-3" />
              </Button>
            ) : null}
          </span>
        );
      })}
    </fieldset>
  );
}

const failed = (text: string): ReactElement => (
  <p className="text-negative text-xs" role="alert">
    {text}
  </p>
);

function Block({
  block,
  turn: { status, evidence = [], cards, proposals = [] },
  host,
  answerable,
  onAsk,
}: {
  block: BriefBlock;
  turn: AgentTurnView;
  host: BriefHost;
  answerable: boolean;
  onAsk: (prompt: string) => void;
}): ReactElement | null {
  switch (block.kind) {
    case "prose":
      return <ProseBlock block={block} />;
    case "exhibit": {
      const { evidence_id } = block;
      const run = evidence.find((e) => e.evidence_id === evidence_id)?.run_id;
      const card = cards.find((c) => c.run_id === run);
      if (card && !card.unavailable)
        return <ExhibitCard card={card} evidenceId={evidence_id} host={host} />;
      // A card the reader may not see never arrives; the snapshot that ends the turn says why.
      return !card && status === "running" ? (
        <LoadingMark className="py-6" />
      ) : (
        <p className="rounded-xl border border-trans-10 px-3.5 py-2 text-2xs text-secondary">
          [{evidence_id}] {card?.reason ?? "这张卡片当前不可查看"}
        </p>
      );
    }
    case "proposal": {
      const proposal = proposals.find((p) => p.id === block.proposal_id);
      return proposal ? <ProposalCard host={host} proposal={proposal} /> : null;
    }
    case "clarification":
      return (
        <ClarificationBlock
          disabled={!answerable}
          onAsk={onAsk}
          options={block.options}
          question={block.question}
        />
      );
  }
}

/**
 * One turn of a conversation: what was asked, or how the answer was reached followed by what it
 * concludes. A turn the reader may no longer see shows nothing but that.
 */
export const BriefTurnView = memo(function BriefTurnView({
  turn,
  tentative = "",
  answerable,
  host,
  onAsk,
}: {
  turn: AgentTurnView;
  /** Text of the step in progress, which may still turn out to be narration. */
  tentative?: string;
  /** Whether the turn is the latest and nothing runs, so its options and next steps are live. */
  answerable: boolean;
  host: BriefHost;
  onAsk: (prompt: string) => void;
}): ReactElement {
  if (turn.redacted)
    return (
      <div
        className="flex items-start gap-2 rounded-lg border border-trans-10 bg-trans-5 px-3 py-2 text-secondary text-xs leading-5"
        data-redacted="true"
      >
        <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>{turn.content}</span>
      </div>
    );
  if (turn.role === "user")
    return (
      <div className="ml-8 self-end whitespace-pre-wrap rounded-lg bg-trans-5 px-3 py-2 text-primary text-xs leading-5">
        {turn.content}
      </div>
    );
  const { id, status, trace = [], brief = [], proposals = [], followups = [], error } = turn;
  const placed = new Set(brief.flatMap((b) => (b.kind === "proposal" ? [b.proposal_id] : [])));
  // A turn that broke off never got to place the writes it had already asked for.
  const loose = status === "running" ? [] : proposals.filter((p) => !placed.has(p.id));
  return (
    <article aria-label="AI 简报" className="flex min-w-0 flex-col gap-3" data-turn={id}>
      <TurnTrace status={status} trace={trace} />
      {tentative.trim() ? (
        <TextMarkdown
          allowExternalLinks={false}
          className="text-secondary text-xs leading-6"
          md={tentative}
        />
      ) : null}
      {brief.map((block, position) => (
        <Block
          answerable={answerable}
          block={block}
          host={host}
          // biome-ignore lint/suspicious/noArrayIndexKey: 简报的内容块只整体替换，位置就是身份
          key={`${block.kind}-${position}`}
          onAsk={onAsk}
          turn={turn}
        />
      ))}
      {loose.map((proposal) => (
        <ProposalCard host={host} key={proposal.id} proposal={proposal} />
      ))}
      {status === "cancelled" ? (
        <p className="text-2xs text-secondary">{error?.message ?? "已停止生成"}</p>
      ) : error ? (
        failed(error.message)
      ) : null}
      {answerable && status === "completed" && followups.length > 0 ? (
        <Followups followups={followups} onAsk={onAsk} rerun={host.rerun} />
      ) : null}
    </article>
  );
});
