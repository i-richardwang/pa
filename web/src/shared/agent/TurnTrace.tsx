import {
  type AgentProposal,
  type AgentTurnView,
  type TraceStep,
  writeHeadline,
} from "@pa/server/console-protocol";
import { ChevronRightIcon, CheckIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { PROPOSAL_STATE } from "./brief_host";
import { cn } from "#/lib/cn";
import { Button, TextMarkdown, Spinner } from "#/ui/index";

type ToolStep = Extract<TraceStep, { kind: "tool" }>;

const TOOL_STATE = { running: "进行中", succeeded: "已完成", failed: "未成功" } as const;

/** A wait worth telling, in seconds; anything shorter was none. */
const took = (ms: number | undefined): string | undefined =>
  ms === undefined || ms < 1000 ? undefined : `${(ms / 1000).toFixed(1)} 秒`;

/** 工具和正文流优先，卡片先到时保留已经取得结果的反馈。 */
function progress(turn: AgentTurnView, answering: boolean): string {
  const tool = turn.trace?.findLast(
    (s): s is ToolStep => s.kind === "tool" && s.status === "running",
  );
  if (tool) return `正在${tool.title}`;
  if (answering) return "正在生成";
  return turn.cards?.length ? "正在分析结果" : "正在思考";
}

function Step({ step, turn }: { step: TraceStep; turn: AgentTurnView }): ReactElement {
  if (step.kind === "narration")
    return <TextMarkdown byModel className="text-caption text-ink-2" md={step.text} />;
  const { status, title, proposal_id } = step;
  const proposal = turn.proposals?.find((p) => p.id === proposal_id);
  const time = took(step.duration_ms);
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2">
      <span>{proposal?.change ? writeHeadline(proposal.change) : (proposal?.title ?? title)}</span>
      <span
        className={
          status === "failed"
            ? "rounded-sm bg-trans-5 px-1.5 text-primary"
            : proposal
              ? "text-secondary"
              : "sr-only"
        }
      >
        {proposal && status !== "failed" ? PROPOSAL_STATE[proposal.status] : TOOL_STATE[status]}
      </span>
      {time ? <span className="text-tertiary tabular-nums">{time}</span> : null}
    </p>
  );
}

/** How the answer was reached, on one quiet line: what goes on while it works, its steps on demand. */
export function TurnTrace({
  turn,
  answering,
  receipt,
  children,
}: {
  turn: AgentTurnView;
  receipt?: AgentProposal;
  children: ReactNode;
  /** Whether the text of a step is being written. */
  answering: boolean;
}): ReactElement | null {
  const { trace: steps = [], status } = turn;
  const activity = status === "running" ? progress(turn, answering) : undefined;
  const [open, setOpen] = useState(false);
  const id = useId();
  const total = took(
    steps.reduce((sum, s) => sum + ((s.kind === "tool" && s.duration_ms) || 0), 0),
  );
  return (
    <div
      className="min-w-0 text-caption text-ink-2 has-[>div:empty]:hidden"
      data-trace={steps.length > 0 || undefined}
    >
      <div className="flex min-h-7 min-w-0 items-center gap-1">
        {steps.length ? (
          <Button
            size="xs"
            variant="tertiary-subtle"
            data-proposal={receipt?.status}
            data-proposal-id={receipt?.id}
            aria-controls={open ? id : undefined}
            aria-expanded={open}
            className="-ml-2 min-h-7 min-w-0 shrink! gap-1.5 text-left"
            onClick={() => setOpen(!open)}
            title={receipt ? `${receipt.title} · 查看处理过程` : total && `工具累计用时 ${total}`}
            type="button"
          >
            {receipt ? (
              <>
                <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-positive" />
                <span className="shrink-0">{PROPOSAL_STATE.executed}</span>
                <span className="min-w-0 truncate">{receipt.title}</span>
                <span className="sr-only">处理过程 · {steps.length} 步</span>
              </>
            ) : (
              <>
                {activity && <LiveMark />}
                <span aria-live="polite" className="min-w-0 truncate">
                  {activity ?? `分析过程 · ${steps.length} 步`}
                </span>
              </>
            )}
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 text-tertiary transition-transform motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
          </Button>
        ) : activity ? (
          <Thinking>{activity}</Thinking>
        ) : null}
        {children}
      </div>
      {open && steps.length > 0 ? (
        <ol className="mt-2 flex flex-col gap-2 border-trans-10 border-l pl-3.5" id={id}>
          {[...steps.entries()].map(([position, step]) => (
            <li key={step.kind === "tool" ? step.call_id : `${step.kind}-${position}`}>
              <Step step={step} turn={turn} />
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

/** Stands where the trace will be until the turn has taken its first step. */
export function Thinking({ children }: { children: string }): ReactElement {
  return (
    <p
      className="pa-progress flex min-h-7 items-center gap-1.5 text-caption text-ink-2"
      role="status"
    >
      <LiveMark />
      {children}
    </p>
  );
}

function LiveMark(): ReactElement {
  return (
    <span className="inline-flex text-ink-2">
      <Spinner size="sm" />
    </span>
  );
}
