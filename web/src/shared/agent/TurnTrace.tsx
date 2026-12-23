import type { AgentTurnView, TraceStep } from "@pa/server/console-protocol";
import { ChevronRightIcon } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { cn } from "#/lib/cn";
import { TextMarkdown } from "#/ui/index";
import { EvidenceBadge } from "./EvidenceBadge";

type ToolStep = Extract<TraceStep, { kind: "tool" }>;
type ShownStep = Exclude<TraceStep, { kind: "reasoning" }>;

const THINKING = "正在思考";
const ANSWERING = "正在回答";
const TOOL_STATE = { running: "进行中", succeeded: "已完成", failed: "未成功" } as const;

/** A wait worth telling, in seconds; anything shorter was none. */
const took = (ms: number | undefined): string | undefined =>
  ms === undefined || ms < 1000 ? undefined : `${(ms / 1000).toFixed(1)} 秒`;

/** What the turn is doing, in the reader's words: the tool at work, or else writing or thinking. */
function progress(trace: readonly ShownStep[], answering: boolean): string {
  const tool = trace.findLast((s): s is ToolStep => s.kind === "tool" && s.status === "running");
  return tool ? `正在${tool.title}` : answering ? ANSWERING : THINKING;
}

function Step({ step, turn }: { step: ShownStep; turn: AgentTurnView }): ReactElement {
  if (step.kind === "narration")
    return <TextMarkdown byModel className="text-2xs text-secondary leading-5" md={step.text} />;
  const { status, title, evidence_id, proposal_id } = step;
  const card = turn.evidence?.find((e) => e.evidence_id === evidence_id);
  const proposal = turn.proposals?.find((p) => p.id === proposal_id);
  const time = took(step.duration_ms);
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2">
      <span className={cn(status === "running" && "pa-shimmer")}>
        {proposal ? `提议${proposal.title}` : title}
      </span>
      {card ? <span className="min-w-0 break-words text-primary">{card.title}</span> : null}
      {evidence_id ? <EvidenceBadge evidenceId={evidence_id} /> : null}
      <span
        className={status === "failed" ? "rounded-sm bg-trans-5 px-1.5 text-primary" : "sr-only"}
      >
        {TOOL_STATE[status]}
      </span>
      {time ? <span className="text-tertiary tabular-nums">{time}</span> : null}
    </p>
  );
}

/**
 * How the answer was reached, on one quiet line: what goes on while it works, its steps on demand.
 * The model's own reasoning is left out: a draft in no set language, full of internal names.
 */
export function TurnTrace({
  turn,
  answering,
}: {
  turn: AgentTurnView;
  /** Whether the text of a step is being written. */
  answering: boolean;
}): ReactElement | null {
  const { trace = [], status } = turn;
  const running = status === "running";
  const [open, setOpen] = useState(false);
  const id = useId();
  const steps = trace.filter((step): step is ShownStep => step.kind !== "reasoning");
  if (steps.length === 0) return running ? <Thinking answering={answering} /> : null;
  const total = took(
    steps.reduce((sum, s) => sum + ((s.kind === "tool" && s.duration_ms) || 0), 0),
  );
  return (
    <div className="text-2xs text-secondary leading-5" data-trace>
      <button
        aria-controls={id}
        aria-expanded={open}
        className="pa-focus group/trace -ml-1 flex max-w-full cursor-pointer items-center gap-1 rounded-md px-1 text-left hover:text-primary"
        onClick={() => setOpen(!open)}
        title={total && `查询用时 ${total}`}
        type="button"
      >
        <span aria-live="polite" className={cn("min-w-0 truncate", running && "pa-shimmer")}>
          {running ? progress(steps, answering) : `分析过程 · ${steps.length} 步`}
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-tertiary transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? (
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
export function Thinking({ answering = false }: { answering?: boolean }): ReactElement {
  return (
    <p className="text-2xs text-secondary leading-5" role="status">
      <span className="pa-shimmer">{answering ? ANSWERING : THINKING}</span>
    </p>
  );
}
