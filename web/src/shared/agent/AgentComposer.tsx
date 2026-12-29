import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  AtSignIcon,
  PlusIcon,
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
import { referenceVersion } from "@pa/kernel/protocol";
import { useMetricVersions } from "#/shared/metric_versions";
import { cn } from "#/lib/cn";
import { isComposingKey, Button, Textarea, IconButton } from "#/ui/index";
import {
  MAX_MENTIONS,
  type Mention,
  mentionKey,
  pageReference,
  useAgentCopilot,
} from "./copilot_context";
import { MentionPicker } from "./MentionPicker";
import { typedMention } from "./mentions";

const MENTION_LABELS = {
  card: "卡片",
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
  active = true,
  className,
  jumpToEnd,
}: {
  active?: boolean;
  className?: string;
  jumpToEnd?: () => void;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { draft, setDraft, mentions, page, isRunning, isRunningHere, slotKey } = copilot;
  const { focusKey, claimFocus, runningSessionId, locked, asking } = copilot;
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** Where the `@` that opened the picker stands in the draft. */
  const [typedAt, setTypedAt] = useState<number>();
  const [picking, setPicking] = useState(false);
  const [pickerSlot, setPickerSlot] = useState(slotKey);
  const returnCaret = useRef<number>(undefined);
  if (pickerSlot !== slotKey) {
    setPickerSlot(slotKey);
    if (picking) setPicking(false);
    if (typedAt !== undefined) setTypedAt(undefined);
    returnCaret.current = undefined;
  }
  useEffect(() => {
    if (active) return;
    setPicking(false);
    setTypedAt(undefined);
    returnCaret.current = undefined;
  }, [active]);
  const versions = useMetricVersions(
    mentions.flatMap((m) => (m.kind === "metric" && m.version ? [m.id] : [])),
  );
  const mentionLabel = (mention: Mention) => {
    const { id, title, version, kind, detail } = mention;
    if (kind === "card") {
      const same = mentions.filter((m) => m.kind === "card" && m.title === title);
      const current = page?.run_id === id;
      const different = page?.run_id && !current;
      if (same.length > 1 || different) {
        const qualifier =
          detail && !same.some((m) => m !== mention && m.detail === detail)
            ? detail
            : current
              ? "当前"
              : `引用 ${same.indexOf(mention) + 1}`;
        return `${qualifier} · ${title}`;
      }
    }
    return [title, versions && referenceVersion(version, versions.get(id))]
      .filter(Boolean)
      .join(" ");
  };
  const mentionsFull = mentions.length >= MAX_MENTIONS;
  const sending = asking !== undefined;
  const canStop = isRunningHere && !sending;
  const unavailable = !!copilot.unopened || locked !== undefined;
  const canSend = Boolean(draft.trim()) && !isRunning && !unavailable;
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

  const ref = pageReference(page);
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
    if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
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
        className="flex flex-col rounded-3xl border border-hairline bg-field shadow-control transition-[border-color,box-shadow] duration-(--duration-fast) ease-standard has-[textarea:focus]:border-focus has-[textarea:focus]:shadow-(--cromma-focus-shade)"
        ref={box}
      >
        {ref || mentions.length > 0 ? (
          <div className="mx-3 mt-3 flex max-h-[min(7rem,18dvh)] flex-wrap items-center gap-1.5 overflow-y-auto">
            {mentions.map((mention) => (
              <ContextChip
                icon={<AtSignIcon aria-hidden="true" />}
                key={mentionKey(mention)}
                kind={`@${MENTION_LABELS[mention.kind]}`}
                onRemove={() => {
                  copilot.removeMention(mention);
                  returnToDraft();
                }}
                removeLabel={`移除引用：${mentionLabel(mention)}`}
                title={mentionLabel(mention)}
              />
            ))}
            {ref && !mentions.some((m) => mentionKey(m) === mentionKey(ref)) && (
              <Button
                disabled={mentionsFull}
                title={ref.title}
                size="xs"
                variant="tertiary-subtle"
                onClick={() => {
                  copilot.addMention(ref);
                  returnToDraft();
                }}
              >
                <PlusIcon aria-hidden="true" className="size-3.5" />
                引用当前页
              </Button>
            )}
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
          disabled={unavailable}
          onKeyDown={handleKeyDown}
          placeholder={locked ? "对话已锁定，请开启新对话" : "问一个人员分析问题"}
          ref={input}
          rows={2}
          unstyled
          value={draft}
        />
        <div className="flex items-center gap-2 px-2.5 pb-2.5">
          <MentionPicker
            composer={box}
            disabled={mentionsFull || unavailable}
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
            open={active && picking}
            returnFocus={active ? input : false}
          />
          {jumpToEnd && (
            <IconButton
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
