import {
  boardLayout,
  type AgentProposal,
  type EditableField,
  type WriteChange,
  writeHeadline,
} from "@pa/server/console-protocol";
import { CheckIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useDismissProposalMutation, useExecuteProposalMutation } from "#/queries";
import {
  Button,
  Hint,
  Input,
  Textarea,
  Field,
  TORN,
  TORN_PIECE,
  Tag,
  TornPieces,
} from "#/ui/index";
import { type BriefHost, PROPOSAL_STATE } from "./brief_host";
import { ProposalChange, wordingOf } from "./ProposalChange";

const FIELDS: Record<EditableField, { label: string; maxLength: number }> = {
  title: { label: "标题", maxLength: 200 },
  description: { label: "说明", maxLength: 1000 },
};

/** What confirming does, in the word its button goes by. */
function verbOf(change: WriteChange): string {
  switch (change.kind) {
    case "metric.define":
      return change.revised ? "保存修订" : "新建指标";
    case "metric.certify":
      return "发布";
    case "view.save":
      return "存为视图";
    case "board.write":
      if ("revision" in change) return "应用修改";
      if (change.mode !== "create") return "添加";
      return boardLayout(change) === "document" ? "新建报告" : "新建看板";
    case "archive":
      return "归档";
    case "freeze":
      return "冻结";
  }
}

/** Where the outcome of an executed proposal can be seen. */
function proposalTarget({
  effect,
  result = {},
}: Pick<AgentProposal, "effect" | "result">): { label: string; href: string } | undefined {
  if (effect === "destructive") return undefined;
  const at = (path: string, id: string) => `${path}${encodeURIComponent(id)}`;
  const { board_id, view_id, metric_id, unit_id } = result;
  if (board_id) return { label: "打开原件", href: at("/boards/", board_id) };
  if (view_id) return { label: "打开视图", href: at("/explore?artifact=", view_id) };
  const metric = metric_id ?? unit_id;
  return metric ? { label: "打开指标", href: at("/explore?unit=", metric) } : undefined;
}

export function ProposalLink({ proposal, host }: { proposal: AgentProposal; host: BriefHost }) {
  if (
    proposal.status !== "executed" ||
    (host.adjacentBoard && host.adjacentBoard === proposal.result?.board_id)
  )
    return null;
  const target = proposalTarget(proposal);
  return target ? (
    <Button onClick={() => host.navigate(target.href)} size="xs" variant="tertiary">
      {target.label}
    </Button>
  ) : null;
}

/**
 * A pending change can only be confirmed against the version on show.
 * A completed change is a receipt, including when the user gave permission before sending.
 */
export function ProposalCard({
  proposal,
  host,
}: {
  proposal: AgentProposal;
  host: BriefHost;
}): ReactElement {
  const { id, effect, change, changed, status, error_message, unavailable_reason } = proposal;
  const execute = useExecuteProposalMutation();
  const dismiss = useDismissProposalMutation();
  const [edited, setEdited] = useState<Partial<Record<EditableField, string>>>({});
  const [editing, setEditing] = useState(false);

  const draftConflict =
    !!host.unsavedBoard &&
    change &&
    (("board_id" in change && change.board_id === host.unsavedBoard) ||
      (change.kind === "archive" &&
        change.target_kind === "board" &&
        change.target_id === host.unsavedBoard));
  const destructive = effect === "destructive";
  const pending = status === "pending";
  const executing = execute.isPending || status === "executing";
  const busy = executing || dismiss.isPending;
  const editable = pending && change ? change.editable : [];
  const original = change && wordingOf(change);
  const overrides = Object.fromEntries(
    editable.flatMap((field) => {
      const text = edited[field];
      return text === undefined || text === original?.[field] ? [] : [[field, text]];
    }),
  );
  const blank = overrides.title?.trim() === "";
  const failure =
    errorText(execute.error ?? dismiss.error) ?? (pending ? error_message : undefined);
  const settled =
    status === "pending" || status === "executing" ? undefined : PROPOSAL_STATE[status];
  const title = change ? writeHeadline(change) : proposal.title;

  if (settled) {
    return (
      <section
        aria-label={`提案 · ${title}`}
        className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-caption text-secondary leading-5"
        data-proposal={status}
        data-proposal-id={id}
        tabIndex={-1}
      >
        <span className="inline-flex shrink-0 items-center gap-1">
          {status === "executed" && (
            <CheckIcon aria-hidden="true" className="size-3.5 text-positive" />
          )}
          {settled}
        </span>
        <span className="min-w-0 flex-1 basis-32 wrap-anywhere">{title}</span>
        <ProposalLink proposal={proposal} host={host} />
      </section>
    );
  }

  return (
    <section
      aria-label={`提案 · ${title}`}
      className={TORN}
      data-proposal={status}
      data-proposal-id={id}
      data-change={change?.kind}
      tabIndex={-1}
    >
      <TornPieces>
        <div
          className={cn(
            "flex min-w-0 flex-col gap-3 p-4",
            TORN_PIECE,
            destructive && "border-negative-strong/20",
          )}
        >
          <header className="flex items-start gap-2">
            <h3 className="min-w-0 flex-1 wrap-anywhere text-balance font-medium text-heading leading-6">
              {title}
            </h3>
            {busy ? (
              <span className="shrink-0 text-caption text-ink-2 leading-6" role="status">
                {executing ? PROPOSAL_STATE.executing : "正在忽略"}
              </span>
            ) : (
              <Tag tone={destructive ? "danger" : "warning"}>{PROPOSAL_STATE.pending}</Tag>
            )}
          </header>
          {pending && changed ? (
            <Hint role="status">对象状态已更新，以下为最新将写入的内容。</Hint>
          ) : null}
          {editing
            ? editable.map((field) => {
                const { label, maxLength } = FIELDS[field];
                const text = {
                  disabled: busy,
                  maxLength,
                  onChange: ({ target }: { target: { value: string } }) =>
                    setEdited({ ...edited, [field]: target.value }),
                  value: edited[field] ?? original?.[field] ?? "",
                };
                return (
                  <Field label={label} key={field}>
                    {field === "title" ? <Input {...text} /> : <Textarea {...text} rows={2} />}
                  </Field>
                );
              })
            : null}
          {change ? <ProposalChange change={change} editing={editing} /> : null}
          {pending && draftConflict && !unavailable_reason && (
            <p role="status" className="text-caption text-secondary">
              当前页有未保存的修改，保存后请重新核对提案。
            </p>
          )}
          {pending && unavailable_reason ? (
            <p className="text-secondary text-xs leading-5">暂时无法执行：{unavailable_reason}</p>
          ) : null}
          {failure && failure !== unavailable_reason ? (
            <p className="text-2xs text-negative" role="alert">
              {failure}
            </p>
          ) : null}
        </div>
        <footer
          className={cn(
            TORN_PIECE,
            "flex flex-wrap items-center justify-end gap-2 px-4 py-3",
            destructive && "border-negative-strong/20",
          )}
        >
          {editable.length > 0 ? (
            <Button
              className="-ml-3 mr-auto md:-ml-2.5"
              disabled={busy}
              onClick={() => {
                setEditing(!editing);
                setEdited({});
              }}
              size="default"
              variant="tertiary"
            >
              {editing ? "取消修改" : "修改文字"}
            </Button>
          ) : null}
          <Button
            disabled={busy}
            loading={dismiss.isPending}
            onClick={() => dismiss.mutate(id)}
            size="default"
            variant="tertiary"
          >
            忽略
          </Button>
          <Button
            disabled={busy || blank || !change || draftConflict || Boolean(unavailable_reason)}
            loading={executing}
            onClick={() =>
              change &&
              execute.mutate({
                id,
                expect_digest: change.digest,
                ...(Object.keys(overrides).length > 0 && { overrides }),
              })
            }
            size="default"
            variant={destructive ? "primary-destructive" : "primary"}
          >
            {change ? verbOf(change) : "确认"}
          </Button>
        </footer>
      </TornPieces>
    </section>
  );
}
