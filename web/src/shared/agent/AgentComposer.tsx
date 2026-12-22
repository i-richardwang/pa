import { orgScopeLabel } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { SendIcon, SquareIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { orgDirectoryQueryOptions } from "#/queries";
import { Button, Textarea } from "#/ui/index";
import { useAgentCopilot } from "./copilot_context";
import { MentionPicker } from "./MentionPicker";
import { typedMention } from "./mentions";

const MENTION_LABELS = { metric: "指标", view: "视图", board: "看板", source: "数据源" } as const;

function ContextChip({
  kind,
  title,
  removeLabel,
  onRemove,
}: {
  kind: string;
  title: string;
  removeLabel: string;
  onRemove: () => void;
}): ReactElement {
  return (
    <span
      className="inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-trans-10 pl-2.5 text-2xs"
      data-context-chip
    >
      <span className="shrink-0 text-tertiary">{kind}</span>
      <span className="min-w-0 truncate text-primary" title={title}>
        {title}
      </span>
      <Button
        aria-label={removeLabel}
        className="rounded-full"
        onClick={onRemove}
        size="icon-xs"
        variant="tertiary"
      >
        <XIcon aria-hidden="true" className="size-3" />
      </Button>
    </span>
  );
}

/** Writes the next message, with what it points at shown above it and each part removable. */
export function AgentComposer({ className }: { className?: string }): ReactElement {
  const copilot = useAgentCopilot();
  const { draft, setDraft, mentions, handoff, page, pageExcluded, isRunning, isRunningHere } =
    copilot;
  const { focusKey, claimFocus, runningSessionId } = copilot;
  const input = useRef<HTMLTextAreaElement>(null);
  /** Where the `@` that opened the picker stands in the draft. */
  const [typedAt, setTypedAt] = useState<number>();
  const [picking, setPicking] = useState(false);
  const directory = useQuery({
    ...orgDirectoryQueryOptions,
    enabled: Boolean(handoff?.org_scope?.some((clause) => clause.department_ids?.length)),
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey 的变化就是取得焦点的时机
  useEffect(() => {
    if (claimFocus()) input.current?.focus();
  }, [focusKey, claimFocus]);

  const pageIsCard = page?.run_id !== undefined && page.run_id === handoff?.run_id;
  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    copilot.sendDraft();
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {isRunning && !isRunningHere && runningSessionId ? (
        <p className="flex items-center gap-2 text-2xs text-secondary">
          另一段对话正在生成回答
          <Button
            onClick={() => copilot.selectSession(runningSessionId)}
            size="xs"
            variant="tertiary"
          >
            前往查看
          </Button>
        </p>
      ) : null}
      {handoff || page || mentions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {handoff ? (
            <ContextChip
              kind="调整卡片"
              onRemove={() => {
                copilot.attachHandoff(undefined);
                if (pageIsCard) copilot.excludePage(true);
              }}
              removeLabel="移除卡片上下文"
              title={`${handoff.title} · ${orgScopeLabel(handoff.org_scope, directory.data?.departments)}`}
            />
          ) : null}
          {page && !pageIsCard ? (
            pageExcluded ? (
              <Button
                className="max-w-full"
                onClick={() => copilot.excludePage(false)}
                size="xs"
                variant="tertiary"
              >
                <span className="truncate">恢复页面上下文：{page.label}</span>
              </Button>
            ) : (
              <ContextChip
                kind="当前页面"
                onRemove={() => copilot.excludePage(true)}
                removeLabel="移除页面上下文"
                title={page.label}
              />
            )
          ) : null}
          {mentions.map((mention) => (
            <ContextChip
              key={`${mention.kind}:${mention.id}`}
              kind={`@${MENTION_LABELS[mention.kind]}`}
              onRemove={() => copilot.removeMention(mention)}
              removeLabel={`移除引用：${mention.title}`}
              title={mention.title}
            />
          ))}
        </div>
      ) : null}
      <div className="flex flex-col rounded-xl border border-trans-10 bg-surface-primary focus-within:border-trans-25">
        <Textarea
          aria-label="向 AI 助手提问"
          className="max-h-60 overflow-y-auto border-0 focus-within:shadow-none! [&_textarea]:resize-none"
          maxLength={4000}
          onChange={({ target: { value, selectionStart } }) => {
            const at = typedMention(draft, value, selectionStart);
            setDraft(value);
            if (at === undefined) return;
            setTypedAt(at);
            setPicking(true);
          }}
          onKeyDown={handleKeyDown}
          placeholder={
            handoff ? "说明要如何调整这张卡片…" : "问一个人员分析问题，输入 @ 可引用指标或看板"
          }
          ref={input}
          rows={2}
          value={draft}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <MentionPicker
            onOpenChange={(open) => {
              setPicking(open);
              if (!open) setTypedAt(undefined);
            }}
            onPick={(mention) => {
              copilot.addMention(mention);
              if (typedAt !== undefined && draft[typedAt] === "@")
                setDraft(draft.slice(0, typedAt) + draft.slice(typedAt + 1));
              setTypedAt(undefined);
              setPicking(false);
            }}
            open={picking}
            returnFocus={input}
          />
          <span className="flex-1" />
          {isRunningHere ? (
            <Button
              aria-label="停止生成"
              onClick={copilot.cancelTurn}
              size="icon-sm"
              variant="secondary"
            >
              <SquareIcon aria-hidden="true" />
            </Button>
          ) : (
            <Button
              aria-label="发送"
              disabled={!draft.trim() || isRunning}
              onClick={copilot.sendDraft}
              size="icon-sm"
              variant="primary"
            >
              <SendIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
