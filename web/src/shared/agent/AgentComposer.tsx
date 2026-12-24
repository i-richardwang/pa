import { orgScopeLabel } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowUpIcon,
  AtSignIcon,
  PanelTopIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { orgDirectoryQueryOptions } from "#/queries";
import { Button, Textarea } from "#/ui/index";
import { type Mention, mentionKey, useAgentCopilot } from "./copilot_context";
import { MentionPicker } from "./MentionPicker";
import { typedMention } from "./mentions";

const mentionLabel = ({ title, version }: Mention): string =>
  version === undefined ? title : `${title} v${version}`;
const MENTION_LABELS = {
  metric: "指标",
  view: "视图",
  board: "看板",
  term: "业务术语",
  source: "数据源",
} as const;

/** One thing the message points at. The icon tells its kind; the name has the room. */
function ContextChip({
  kind,
  icon,
  title,
  removeLabel,
  onRemove,
}: {
  kind: string;
  icon: ReactNode;
  title: string;
  removeLabel: string;
  onRemove: () => void;
}): ReactElement {
  return (
    <span
      className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-lg bg-trans-5 pr-0.5 pl-2 text-2xs [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-secondary"
      data-context-chip
      title={`${kind}：${title}`}
    >
      {icon}
      <span className="sr-only">{kind}</span>
      <span className="min-w-0 truncate text-primary">{title}</span>
      <Button
        aria-label={removeLabel}
        className="text-secondary"
        onClick={onRemove}
        size="icon-xs"
        variant="tertiary"
      >
        <XIcon aria-hidden="true" className="size-3" />
      </Button>
    </span>
  );
}

/** An on-screen keyboard would cover the conversation, so there it opens only for text to edit. */
const typesOnScreen = () => window.matchMedia("(pointer: coarse)").matches;

/** Writes the next message, with what it points at shown in it and each part removable. */
export function AgentComposer({ className }: { className?: string }): ReactElement {
  const copilot = useAgentCopilot();
  const { draft, setDraft, mentions, handoff, page, pageExcluded, isRunning, isRunningHere } =
    copilot;
  const { focusKey, claimFocus, runningSessionId, locked } = copilot;
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** Where the `@` that opened the picker stands in the draft. */
  const [typedAt, setTypedAt] = useState<number>();
  const [picking, setPicking] = useState(false);
  const directory = useQuery({
    ...orgDirectoryQueryOptions,
    enabled: Boolean(handoff?.org_scope?.some((clause) => clause.department_ids?.length)),
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey 的变化就是取得焦点的时机
  useEffect(() => {
    if (claimFocus() && (draft || !typesOnScreen())) input.current?.focus();
  }, [focusKey, claimFocus]);

  const pageIsCard = page?.run_id !== undefined && page.run_id === handoff?.run_id;
  function send(): void {
    copilot.sendDraft();
    if (typesOnScreen()) input.current?.blur();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  }

  return (
    <div
      className={cn(
        // The conversation fades out above; a mask on its scroller would clip a card gone full screen.
        "relative flex flex-col gap-2 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-10 before:bg-linear-to-t before:from-surface-primary before:to-transparent",
        className,
      )}
    >
      {isRunning && !isRunningHere && runningSessionId ? (
        <p className="flex items-center justify-center gap-1 text-2xs text-secondary">
          另一段对话正在分析
          <Button
            onClick={() => copilot.selectSession(runningSessionId)}
            size="xs"
            variant="tertiary"
          >
            前往查看
          </Button>
        </p>
      ) : null}
      <div
        className="flex flex-col rounded-2xl border border-trans-10 bg-surface-primary shadow-control transition-[border-color,box-shadow] duration-200 not-has-[textarea:focus]:hover:border-trans-15 has-[textarea:focus]:border-interactive-base has-[textarea:focus]:shadow-focus-glow"
        ref={box}
      >
        {handoff || page || mentions.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5 px-2.5 pt-2.5">
            {handoff ? (
              <ContextChip
                icon={<SlidersHorizontalIcon aria-hidden="true" />}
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
                  aria-label={`附上当前页面：${page.label}`}
                  className="h-7 rounded-lg px-2 text-2xs md:h-7 md:px-2"
                  onClick={() => copilot.excludePage(false)}
                  title={page.label}
                  variant="tertiary-subtle"
                >
                  <PlusIcon aria-hidden="true" className="size-3.5" />
                  附上当前页面
                </Button>
              ) : (
                <ContextChip
                  icon={<PanelTopIcon aria-hidden="true" />}
                  kind="当前页面"
                  onRemove={() => copilot.excludePage(true)}
                  removeLabel="移除页面上下文"
                  title={page.label}
                />
              )
            ) : null}
            {mentions.map((mention) => (
              <ContextChip
                icon={<AtSignIcon aria-hidden="true" />}
                key={mentionKey(mention)}
                kind={`@${MENTION_LABELS[mention.kind]}`}
                onRemove={() => copilot.removeMention(mention)}
                removeLabel={`移除引用：${mentionLabel(mention)}`}
                title={mentionLabel(mention)}
              />
            ))}
          </div>
        ) : null}
        <Textarea
          aria-label="向 AI 助手提问"
          className="flex [&_textarea]:max-h-60 [&_textarea]:min-h-16 [&_textarea]:px-4 [&_textarea]:pt-3 [&_textarea]:pb-1 [&_textarea]:text-sm [&_textarea]:leading-6"
          maxLength={4000}
          onChange={({ target: { value, selectionStart } }) => {
            const at = typedMention(draft, value, selectionStart);
            setDraft(value);
            if (at === undefined) return;
            setTypedAt(at);
            setPicking(true);
          }}
          disabled={locked !== undefined}
          onKeyDown={handleKeyDown}
          placeholder={
            locked
              ? "对话已锁定，请开启新对话"
              : handoff
                ? "想怎么调整这张卡片？"
                : "问一个人员分析问题"
          }
          ref={input}
          rows={2}
          unstyled
          value={draft}
        />
        <div className="flex items-center justify-between px-2.5 pb-2.5">
          <MentionPicker
            composer={box}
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
          {isRunningHere ? (
            <Button
              aria-label="停止生成"
              circular
              onClick={copilot.cancelTurn}
              size="icon-sm"
              title="停止生成"
              variant="primary"
            >
              <SquareIcon aria-hidden="true" className="size-2.5" fill="currentColor" />
            </Button>
          ) : (
            <Button
              aria-label="发送"
              circular
              disabled={!draft.trim() || isRunning || locked !== undefined}
              onClick={send}
              size="icon-sm"
              title="发送"
              variant="primary"
            >
              <ArrowUpIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
