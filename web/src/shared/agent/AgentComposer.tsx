import { orgScopeLabel } from "@pa/result-view";
import {
  ArrowDownToLineIcon,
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
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "#/lib/cn";
import { Button, Magpie, Textarea } from "#/ui/index";
import {
  MAX_MENTIONS,
  type Mention,
  mentionKey,
  mentionsPage,
  useAgentCopilot,
} from "./copilot_context";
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
const MAX_LENGTH = 4000;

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
      className="inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-lg bg-muted pr-0.5 pl-2 text-micro [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-ink-2"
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
export function AgentComposer({
  className,
  jumpToEnd,
}: {
  className?: string;
  jumpToEnd?: () => void;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { draft, setDraft, mentions, handoff, page, pageExcluded, isRunning, isRunningHere } =
    copilot;
  const { focusKey, claimFocus, runningSessionId, locked, asking } = copilot;
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** Where the `@` that opened the picker stands in the draft. */
  const [typedAt, setTypedAt] = useState<number>();
  const [picking, setPicking] = useState(false);
  const returnCaret = useRef<number>(undefined);
  const mentionsFull = mentions.length >= MAX_MENTIONS;
  const sending = asking !== undefined;
  const canStop = isRunningHere && !sending;
  const canSend = Boolean(draft.trim()) && !isRunning && locked === undefined;
  const action = sending ? "正在发送" : canStop ? "停止生成" : "发送";

  useLayoutEffect(() => {
    if (picking || returnCaret.current === undefined) return;
    const position = returnCaret.current;
    returnCaret.current = undefined;
    input.current?.setSelectionRange(position, position);
  }, [picking]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey 的变化就是取得焦点的时机
  useEffect(() => {
    if (claimFocus() && (draft || !typesOnScreen())) input.current?.focus();
  }, [focusKey, claimFocus]);

  const pageIsCard = page?.run_id !== undefined && page.run_id === handoff?.run_id;
  function returnToDraft(): void {
    if (!typesOnScreen()) input.current?.focus({ preventScroll: true });
  }
  function send(): void {
    if (!canSend) return;
    copilot.sendDraft();
    if (typesOnScreen()) input.current?.blur();
    else returnToDraft();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229
    )
      return;
    event.preventDefault();
    send();
  }

  return (
    <div
      className={cn(
        // The conversation fades out above; a mask on its scroller would clip a card gone full screen.
        "relative flex shrink-0 flex-col gap-2",
        className,
      )}
    >
      {isRunning && !isRunningHere && runningSessionId ? (
        <p className="flex items-center justify-center gap-1 text-caption text-ink-2">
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
        className="flex flex-col rounded-3xl border border-hairline bg-field shadow-xs transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard has-[textarea:focus]:border-focus has-[textarea:focus]:shadow-(--cromma-focus-shade)"
        ref={box}
      >
        {handoff || page || mentions.length > 0 ? (
          <div className="mx-3 mt-3 flex max-h-[min(7rem,18dvh)] flex-wrap items-center gap-1.5 overflow-y-auto">
            {handoff ? (
              <ContextChip
                icon={<SlidersHorizontalIcon aria-hidden="true" />}
                kind="调整卡片"
                onRemove={() => {
                  copilot.attachHandoff(undefined);
                  if (pageIsCard) copilot.excludePage(true);
                  returnToDraft();
                }}
                removeLabel="移除卡片上下文"
                title={`${handoff.title} · ${orgScopeLabel(handoff.org_scope, handoff.department_labels)}`}
              />
            ) : null}
            {page && !pageIsCard && !mentions.some((mention) => mentionsPage(mention, page)) ? (
              pageExcluded ? (
                <Button
                  aria-label={`附上当前页面：${page.label}`}
                  onClick={() => {
                    copilot.excludePage(false);
                    returnToDraft();
                  }}
                  size="xs"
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
                  onRemove={() => {
                    copilot.excludePage(true);
                    returnToDraft();
                  }}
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
                onRemove={() => {
                  if (mentionsPage(mention, page)) copilot.excludePage(true);
                  copilot.removeMention(mention);
                  returnToDraft();
                }}
                removeLabel={`移除引用：${mentionLabel(mention)}`}
                title={mentionLabel(mention)}
              />
            ))}
          </div>
        ) : null}
        <Textarea
          aria-label="向 AI 助手提问"
          className="flex [&_textarea]:max-h-[min(15rem,30dvh)] [&_textarea]:min-h-16 [&_textarea]:px-4 [&_textarea]:pt-3 [&_textarea]:pb-1 [&_textarea]:text-body [&_textarea]:leading-6 pointer-coarse:[&_textarea]:text-base"
          maxLength={MAX_LENGTH}
          onChange={({ target: { value, selectionStart } }) => {
            const at = typedMention(draft, value, selectionStart);
            setDraft(value);
            if (at === undefined || mentionsFull) return;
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
        <div className="flex items-center gap-2 px-2.5 pb-2.5">
          <MentionPicker
            composer={box}
            disabled={mentionsFull || locked !== undefined}
            onOpenChange={(open) => {
              setPicking(open);
              if (!open) setTypedAt(undefined);
            }}
            onPick={(mention) => {
              copilot.addMention(mention);
              if (typedAt !== undefined && draft[typedAt] === "@") {
                returnCaret.current = typedAt;
                setDraft(draft.slice(0, typedAt) + draft.slice(typedAt + 1));
              }
              setTypedAt(undefined);
              setPicking(false);
            }}
            open={picking}
            returnFocus={input}
          />
          {jumpToEnd && (
            <Magpie.IconButton
              icon={<ArrowDownToLineIcon />}
              label="回到最新消息"
              onClick={jumpToEnd}
              size="sm"
            />
          )}
          {mentionsFull ? (
            <span className="text-micro text-ink-2" role="status">
              最多引用 {MAX_MENTIONS} 项
            </span>
          ) : null}
          <span className="ml-auto text-micro text-ink-2 tabular-nums">
            {draft.length >= MAX_LENGTH * 0.9 ? `${draft.length} / ${MAX_LENGTH}` : null}
          </span>
          <Button
            aria-label={action}
            circular
            disabled={!canStop && !canSend}
            loading={sending}
            onClick={canStop ? copilot.cancelTurn : send}
            size="icon"
            title={action}
            variant="primary"
          >
            {canStop ? (
              <SquareIcon aria-hidden="true" className="size-3" fill="currentColor" />
            ) : (
              <ArrowUpIcon aria-hidden="true" />
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
