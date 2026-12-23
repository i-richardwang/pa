import type { AgentProposal } from "@pa/server/console-protocol";
import { CheckIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useDismissProposalMutation, useExecuteProposalMutation } from "#/queries";
import { Badge, Button, Field, FieldLabel, Input, Textarea } from "#/ui/index";
import type { BriefHost } from "./brief_host";

const SETTLED = { executed: "已完成", dismissed: "已忽略", expired: "已失效" } as const;

/** The words of a write its reader may still change; everything else is the agent's to redo. */
const EDITABLE = [
  { key: "title", label: "标题", maxLength: 200 },
  { key: "description", label: "说明", maxLength: 1000 },
] as const;
type Wording = Partial<Record<(typeof EDITABLE)[number]["key"], string>>;

const wordingOf = (input: Record<string, unknown>): Wording =>
  Object.fromEntries(
    EDITABLE.flatMap(({ key }) => {
      const value = input[key];
      return typeof value === "string" ? [[key, value]] : [];
    }),
  );

/** What confirming does, in the word its button goes by. */
function verbOf({ tool, input }: Pick<AgentProposal, "tool" | "input">): string {
  if (input.action === "archive") return "归档";
  if (tool === "board")
    return input.action === "create" ? "新建看板" : input.action === "add_tile" ? "添加" : "冻结";
  if (tool === "save_view") return "存为视图";
  if (tool === "define_metric") return input.metric_id ? "保存修订" : "新建指标";
  return tool === "certify_metric" ? "发布" : "确认";
}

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
  const { id, effect, title, preview, input, status, error_message } = proposal;
  const execute = useExecuteProposalMutation();
  const dismiss = useDismissProposalMutation();
  const original = wordingOf(input);
  const [edited, setEdited] = useState<Wording>({});
  const [editing, setEditing] = useState(false);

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
  const fields = editable && editing ? EDITABLE.filter(({ key }) => key in original) : [];
  const shown = preview.filter((row) => !fields.some(({ label }) => label === row.label));
  const failure =
    errorText(execute.error ?? dismiss.error) ?? (pending ? error_message : undefined);
  const target = status === "executed" ? proposalTarget(proposal) : undefined;
  const settled = status === "pending" || status === "executing" ? undefined : SETTLED[status];

  return (
    <section
      aria-label={`提案 · ${title}`}
      className={cn(
        "flex flex-col gap-3 rounded-xl border px-4 py-3",
        destructive && !settled ? "border-negative-strong/20" : "border-trans-10",
        (status === "dismissed" || status === "expired") && "text-secondary",
      )}
      data-proposal={status}
    >
      <header className="flex items-start gap-2">
        <h3 className="min-w-0 flex-1 break-words font-medium text-sm leading-6">{title}</h3>
        {settled ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-secondary leading-6">
            {status === "executed" ? (
              <CheckIcon aria-hidden="true" className="size-3.5 text-positive" />
            ) : null}
            {settled}
          </span>
        ) : (
          <Badge className="mt-0.5" variant={destructive ? "error" : "warning"}>
            待确认
          </Badge>
        )}
      </header>
      {shown.length > 0 ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs leading-5">
          {shown.map(({ label, value }) => (
            <div className="contents" key={label}>
              <dt className="text-secondary">{label}</dt>
              <dd className="whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {fields.map(({ key, label, maxLength }) => {
        const text = {
          disabled: busy,
          maxLength,
          onChange: ({ target }: { target: { value: string } }) =>
            setEdited({ ...edited, [key]: target.value }),
          value: wording[key],
        };
        return (
          <Field key={key}>
            <FieldLabel>{label}</FieldLabel>
            {key === "title" ? <Input {...text} /> : <Textarea {...text} rows={2} />}
          </Field>
        );
      })}
      {failure ? (
        <p className="text-2xs text-negative" role="alert">
          {failure}
        </p>
      ) : null}
      {settled ? (
        target ? (
          <Button
            className="self-start"
            onClick={() => host.navigate(target.href)}
            size="xs"
            variant="secondary"
          >
            {target.label}
          </Button>
        ) : null
      ) : (
        <footer className="flex flex-wrap items-center justify-end gap-2">
          {editable ? (
            <Button
              className="-ml-3 mr-auto md:-ml-2.5"
              disabled={busy}
              onClick={() => {
                setEditing(!editing);
                setEdited({});
              }}
              size="xs"
              variant="tertiary"
            >
              {editing ? "取消修改" : "修改文字"}
            </Button>
          ) : null}
          <Button
            disabled={busy}
            loading={dismiss.isPending}
            onClick={() => dismiss.mutate(id)}
            size="xs"
            variant="tertiary"
          >
            忽略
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
            {verbOf(proposal)}
          </Button>
        </footer>
      )}
    </section>
  );
}
