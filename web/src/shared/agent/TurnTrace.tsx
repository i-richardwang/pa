import type { TraceStep, TurnStatus } from "@pa/server/console-protocol";
import {
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  LoaderIcon,
  MessageSquareTextIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { Badge, TextMarkdown } from "#/ui/index";
import { EvidenceBadge } from "./EvidenceBadge";

const TOOL_STATE = {
  running: { icon: <LoaderIcon className="animate-spin" />, label: "进行中" },
  succeeded: { icon: <CheckIcon className="text-positive" />, label: "已完成" },
  failed: { icon: <CircleAlertIcon className="text-negative" />, label: "未成功" },
} as const;

const took = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);

/** How long the tools of a trace took together; none for a trace recorded without durations. */
function totalDuration(trace: readonly TraceStep[]): number | undefined {
  const timed = trace.flatMap((s) =>
    s.kind === "tool" && s.duration_ms !== undefined ? [s.duration_ms] : [],
  );
  return timed.length ? timed.reduce((total, ms) => total + ms, 0) : undefined;
}

function StepRow({ icon, children }: { icon: ReactNode; children: ReactNode }): ReactElement {
  return (
    <li className="flex items-start gap-2 text-2xs text-secondary leading-5">
      <span aria-hidden="true" className="mt-1 flex shrink-0 text-tertiary [&_svg]:size-3">
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}

function Step({ step }: { step: TraceStep }): ReactElement {
  if (step.kind === "reasoning")
    return (
      <StepRow icon={<BrainIcon />}>
        <p className="whitespace-pre-wrap text-tertiary">{step.text.trim()}</p>
      </StepRow>
    );
  if (step.kind === "narration")
    return (
      <StepRow icon={<MessageSquareTextIcon />}>
        <TextMarkdown allowExternalLinks={false} md={step.text} />
      </StepRow>
    );
  const { icon, label } = TOOL_STATE[step.status];
  return (
    <StepRow icon={icon}>
      <span className="flex flex-wrap items-center gap-1">
        {step.title}
        <span className="sr-only">{label}</span>
        {step.evidence_id ? <EvidenceBadge evidenceId={step.evidence_id} /> : null}
        {step.proposal_id ? <Badge>提案</Badge> : null}
        {step.duration_ms === undefined ? null : (
          <span className="text-tertiary tabular-nums">{took(step.duration_ms)}</span>
        )}
      </span>
    </StepRow>
  );
}

/** How the answer was reached: open while the turn works, folded once it has concluded. */
export function TurnTrace({
  trace,
  status,
}: {
  trace: readonly TraceStep[];
  status: TurnStatus | undefined;
}): ReactElement | null {
  const running = status === "running";
  const [chosen, setChosen] = useState<boolean>();
  const id = useId();
  if (trace.length === 0 && !running) return null;
  const open = chosen ?? running;
  const current = trace.findLast((s) => s.kind === "tool" && s.status === "running");
  const steps = [...trace.entries()];
  const total = totalDuration(trace);
  return (
    <div className="rounded-lg border border-trans-10" data-trace>
      <button
        aria-controls={id}
        aria-expanded={open}
        className="pa-focus flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-left text-2xs text-secondary hover:text-primary"
        onClick={() => setChosen(!open)}
        type="button"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={`size-3 shrink-0 transition-transform ${open ? "rotate-90" : ""}`}
        />
        <span aria-live="polite" className="min-w-0 flex-1 truncate">
          {running
            ? `正在分析${current?.kind === "tool" ? ` · ${current.title}` : "…"}`
            : [
                "分析过程",
                `${trace.length} 步`,
                ...(total === undefined ? [] : [took(total)]),
              ].join(" · ")}
        </span>
      </button>
      {open && trace.length > 0 ? (
        <ol className="flex flex-col gap-1.5 border-trans-10 border-t px-3 py-2" id={id}>
          {steps.map(([position, step]) => (
            <Step
              key={step.kind === "tool" ? step.call_id : `${step.kind}-${position}`}
              step={step}
            />
          ))}
        </ol>
      ) : null}
    </div>
  );
}
