import type { AgentProposal } from "@pa/server/console-protocol";
import { type ReactElement, useId, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useDismissProposalMutation, useExecuteProposalMutation } from "#/queries";
import { Badge, Button, Input, Textarea } from "#/ui/index";
import type { BriefHost } from "./brief_host";

const SETTLED = {
  executed: { label: "已执行", variant: "success" },
  dismissed: { label: "已驳回", variant: "neutral" },
  expired: { label: "已失效", variant: "neutral" },
} as const;

/** The words of a write its reader may still change; everything else is the agent's to redo. */
const EDITABLE = ["title", "description"] as const;
type Wording = Partial<Record<(typeof EDITABLE)[number], string>>;

const wordingOf = (input: Record<string, unknown>): Wording =>
  Object.fromEntries(
    EDITABLE.flatMap((key) => {
      const value = input[key];
      return typeof value === "string" ? [[key, value]] : [];
    }),
  );

/** Where the outcome of an executed proposal can be seen. */
function proposalTarget({
  effect,
  result = {},
}: Pick<AgentProposal, "effect" | "result">): { label: string; href: string } | undefined {
  if (effect === "destructive") return undefined;
  const at = (path: string, id: string) => `${path}${encodeURIComponent(id)}`;
  const { board_id, view_id, metric_id, unit_id } = result;
  if (board_id) return { label: "打开看板", href: at("/boards/", board_id) };
  if (view_id) return { label: "打开视图", href: at("/studio?artifact=", view_id) };
  const metric = metric_id ?? unit_id;
  return metric ? { label: "打开指标", href: at("/studio?unit=", metric) } : undefined;
}

/** A write the agent asked for. Nothing happens until it is confirmed here, by its reader. */
export function ProposalCard({
  proposal,
  host,
}: {
  proposal: AgentProposal;
  host: BriefHost;
}): ReactElement {
  const { id, effect, title, preview, input, status, result, error_message } = proposal;
  const execute = useExecuteProposalMutation();
  const dismiss = useDismissProposalMutation();
  const original = wordingOf(input);
  const [edited, setEdited] = useState<Wording>({});
  const [editing, setEditing] = useState(false);
  const field = useId();

  const destructive = effect === "destructive";
  const pending = status === "pending";
  const executing = execute.isPending || status === "executing";
  const busy = executing || dismiss.isPending;
  const editable = pending && !destructive && Object.keys(original).length > 0;
  const wording = { ...original, ...edited };
  const overrides = Object.fromEntries(
    Object.entries(edited).filter(([key, value]) => value !== original[key as keyof Wording]),
  );
  const blank = editing && wording.title?.trim() === "";
  const failure =
    errorText(execute.error ?? dismiss.error) ?? (pending ? error_message : undefined);
  const target = status === "executed" ? proposalTarget(proposal) : undefined;
  const settled = status === "pending" || status === "executing" ? undefined : SETTLED[status];

  return (
    <section
      aria-label={`提案 · ${title}`}
      className={cn(
        "flex flex-col gap-3 rounded-xl border p-3.5",
        destructive && !settled ? "border-negative-strong/20" : "border-trans-10",
        (status === "dismissed" || status === "expired") && "opacity-60",
      )}
      data-proposal={status}
    >
      <header className="flex items-center gap-2">
        {settled ? null : (
          <Badge variant={destructive ? "error" : "warning"}>
            {destructive ? "不可恢复的更改" : "待确认的更改"}
          </Badge>
        )}
        <h3 className="min-w-0 flex-1 truncate font-medium text-primary text-xs">{title}</h3>
        {settled ? <Badge variant={settled.variant}>{settled.label}</Badge> : null}
      </header>
      {preview.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-2xs leading-5">
          {preview.map(({ label, value }) => (
            <div className="contents" key={label}>
              <dt className="text-secondary">{label}</dt>
              <dd className="whitespace-pre-wrap break-words text-primary">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {editable && editing ? (
        <div className="flex flex-col gap-2 text-2xs text-secondary">
          {wording.title === undefined ? null : (
            <label className="flex flex-col gap-1" htmlFor={`${field}-title`}>
              标题
              <Input
                disabled={busy}
                id={`${field}-title`}
                maxLength={200}
                onChange={(event) => setEdited({ ...edited, title: event.target.value })}
                value={wording.title}
              />
            </label>
          )}
          {wording.description === undefined ? null : (
            <label className="flex flex-col gap-1" htmlFor={`${field}-description`}>
              说明
              <Textarea
                disabled={busy}
                id={`${field}-description`}
                maxLength={1000}
                onChange={(event) => setEdited({ ...edited, description: event.target.value })}
                rows={2}
                value={wording.description}
              />
            </label>
          )}
        </div>
      ) : null}
      {failure ? (
        <p className="text-2xs text-negative" role="alert">
          {failure}
        </p>
      ) : null}
      {settled ? (
        target || (result && Object.keys(result).length > 0) ? (
          <footer className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate font-mono text-2xs text-tertiary">
              {Object.values(result ?? {}).join(" · ")}
            </span>
            {target ? (
              <Button onClick={() => host.navigate(target.href)} size="xs" variant="secondary">
                {target.label}
              </Button>
            ) : null}
          </footer>
        ) : null
      ) : (
        <footer className="flex flex-wrap items-center justify-end gap-2">
          {editable ? (
            <Button
              className="mr-auto"
              disabled={busy}
              onClick={() => {
                setEditing(!editing);
                setEdited({});
              }}
              size="xs"
              variant="tertiary"
            >
              {editing ? "还原文字" : "修改文字"}
            </Button>
          ) : null}
          <Button
            disabled={busy}
            loading={dismiss.isPending}
            onClick={() => dismiss.mutate(id)}
            size="xs"
            variant="tertiary"
          >
            驳回
          </Button>
          <Button
            disabled={busy || blank}
            loading={executing}
            onClick={() =>
              execute.mutate({
                id,
                ...(Object.keys(overrides).length > 0 && { overrides }),
              })
            }
            size="xs"
            variant={destructive ? "primary-destructive" : "primary"}
          >
            确认执行
          </Button>
        </footer>
      )}
    </section>
  );
}
