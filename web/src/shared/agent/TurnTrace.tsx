import { type AgentTurnView, type TraceStep, writeHeadline } from "@pa/server/console-protocol";
import { ChevronRightIcon } from "lucide-react";
import { type ReactElement, useId, useState } from "react";
import { cn } from "#/lib/cn";
import { Button, Magpie, TextMarkdown } from "#/ui/index";

type ToolStep = Extract<TraceStep, { kind: "tool" }>;

const THINKING = "正在思考";
const ANSWERING = "正在回答";
const TOOL_STATE = { running: "进行中", succeeded: "已完成", failed: "未成功" } as const;

/** A wait worth telling, in seconds; anything shorter was none. */
const took = (ms: number | undefined): string | undefined =>
  ms === undefined || ms < 1000 ? undefined : `${(ms / 1000).toFixed(1)} 秒`;

/** What the turn is doing, in the reader's words: the tool at work, or else writing or thinking. */
function progress(trace: readonly TraceStep[], answering: boolean): string {
  const tool = trace.findLast((s): s is ToolStep => s.kind === "tool" && s.status === "running");
  return tool ? `正在${tool.title}` : answering ? ANSWERING : THINKING;
}

function Step({ step, turn }: { step: TraceStep; turn: AgentTurnView }): ReactElement {
  if (step.kind === "narration")
    return <TextMarkdown byModel className="text-caption text-ink-2" md={step.text} />;
  const { status, title, proposal_id } = step;
  const proposal = turn.proposals?.find((p) => p.id === proposal_id);
  const time = took(step.duration_ms);
  return (
    <p className="flex min-w-0 flex-wrap items-center gap-x-2">
      <span>
        {proposal
          ? `提议${proposal.change ? writeHeadline(proposal.change) : proposal.title}`
          : title}
      </span>
      <span
        className={status === "failed" ? "rounded-sm bg-trans-5 px-1.5 text-primary" : "sr-only"}
      >
        {TOOL_STATE[status]}
      </span>
      {time ? <span className="text-tertiary tabular-nums">{time}</span> : null}
    </p>
  );
}

/** How the answer was reached, on one quiet line: what goes on while it works, its steps on demand. */
export function TurnTrace({
  turn,
  answering,
}: {
  turn: AgentTurnView;
  /** Whether the text of a step is being written. */
  answering: boolean;
}): ReactElement | null {
  const { trace: steps = [], status } = turn;
  const running = status === "running";
  const [open, setOpen] = useState(false);
  const id = useId();
  if (steps.length === 0) return running ? <Thinking answering={answering} /> : null;
  const total = took(
    steps.reduce((sum, s) => sum + ((s.kind === "tool" && s.duration_ms) || 0), 0),
  );
  return (
    <div className="min-w-0 flex-1 text-caption text-ink-2" data-trace>
      <Button
        size="xs"
        variant="tertiary-subtle"
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        className="-ml-2 min-h-7 max-w-full gap-1.5 text-left"
        onClick={() => setOpen(!open)}
        title={total && `工具累计用时 ${total}`}
        type="button"
      >
        {running ? <LiveMark /> : null}
        <span aria-live="polite" className="min-w-0 truncate">
          {running ? progress(steps, answering) : `分析过程 · ${steps.length} 步`}
        </span>
        <ChevronRightIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 text-tertiary transition-transform motion-reduce:transition-none",
            open && "rotate-90",
          )}
        />
      </Button>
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
export function Thinking({
  answering = false,
  sending = false,
}: {
  answering?: boolean;
  sending?: boolean;
}): ReactElement {
  return (
    <p className="flex min-h-7 items-center gap-1.5 text-caption text-ink-2" role="status">
      <LiveMark />
      {sending ? "正在发送" : answering ? ANSWERING : THINKING}
    </p>
  );
}

function LiveMark(): ReactElement {
  return (
    <span className="inline-flex text-excite">
      <Magpie.Spinner size="sm" />
    </span>
  );
}
