import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowUpIcon,
  AtSignIcon,
  CheckIcon,
  PlusIcon,
  PencilIcon,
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
import { PRODUCT_NAME } from "#/lib/page_title";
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
import type { ThreadNavigation } from "./use_thread_reading";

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
  children,
  onRemove,
}: {
  kind: string;
  icon: ReactNode;
  title: string;
  removeLabel: string;
  children?: ReactNode;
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
      {children}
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
  navigation,
}: {
  active?: boolean;
  className?: string;
  navigation?: ThreadNavigation;
}): ReactElement {
  const copilot = useAgentCopilot();
  const { draft, setDraft, mentions, page, isRunning, isRunningHere, slotKey } = copilot;
  const { focusKey, claimFocus, runningSessionId, locked, asking } = copilot;
  // A reference belongs to one draft. Removing it, leaving the page or changing chats ends the scope.
  const [editing, setEditing] = useState<Mention>();
  const editable =
    page?.editRevision !== undefined &&
    mentions.find((m) => m.kind === "board" && m.id === page.board_id);
  if (editing && (editing !== editable || !active)) setEditing(undefined);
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
  const pending = navigation?.pending;
  const pendingLabel =
    pending &&
    (pending.count > 1 ? `查看待确认提案（${pending.count} 项）` : `查看${pending.label}`);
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

  // Recheck at delivery too. A modal can open between a focus request and its effect.
  function availableInput() {
    const field = input.current;
    return field?.closest('[inert], [aria-hidden="true"]') ? null : field;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusKey 的变化就是取得焦点的时机
  useEffect(() => {
    if (claimFocus() && (draft || !typesOnScreen()))
      availableInput()?.focus({ preventScroll: true });
  }, [focusKey, claimFocus]);

  const ref = pageReference(page);
  function returnToDraft(): void {
    if (!typesOnScreen()) availableInput()?.focus({ preventScroll: true });
  }
  const offerPage = ref && !mentions.some((m) => mentionKey(m) === mentionKey(ref)) && (
    <Button
      disabled={mentionsFull}
      title={`引用当前页：${ref.title}`}
      size="xs"
      variant="tertiary-subtle"
      onClick={() => {
        copilot.addMention(ref);
        returnToDraft();
      }}
    >
      <PlusIcon aria-hidden="true" className="size-3.5" />
      <span className={pending && !mentions.length ? "sr-only @lg/page:not-sr-only" : undefined}>
        引用当前页
      </span>
    </Button>
  );
  function send(): void {
    if (!canSend || !availableInput()) return;
    copilot.sendDraft(undefined, editing);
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
        {mentions.length > 0 ? (
          <div className="mx-3 mt-3 flex max-h-[min(7rem,18dvh)] flex-wrap items-center gap-1.5 overflow-y-auto">
            {mentionsFull && (
              <span className="text-micro text-ink-2" role="status">
                最多引用 {MAX_MENTIONS} 项
              </span>
            )}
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
              >
                {mention === editable && (
                  <Button
                    size="xs"
                    variant={editing ? "secondary" : "tertiary-subtle"}
                    aria-pressed={!!editing}
                    title={
                      editing
                        ? "关闭后，后续修改需逐次确认"
                        : "本次对话直接改正文、调整顺序或换用已有视图，仅限这份原件"
                    }
                    onClick={() => {
                      setEditing(editing ? undefined : mention);
                      returnToDraft();
                    }}
                    className="shrink-0"
                  >
                    {editing ? (
                      <CheckIcon aria-hidden="true" className="size-3" />
                    ) : (
                      <PencilIcon aria-hidden="true" className="size-3" />
                    )}
                    直接修改
                  </Button>
                )}
              </ContextChip>
            ))}

            {offerPage}
          </div>
        ) : null}
        <Textarea
          aria-label="向 AI 助手提问"
          className="flex [&_textarea]:max-h-[min(15rem,30dvh)] [&_textarea]:min-h-11 @lg/page:[&_textarea]:min-h-16 [&_textarea]:px-4 [&_textarea]:pt-3 [&_textarea]:pb-1 [&_textarea]:text-body [&_textarea]:leading-6 pointer-coarse:[&_textarea]:text-base"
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
          placeholder={
            locked
              ? "对话已锁定，请开启新对话"
              : mentions.length
                ? "围绕引用内容提问"
                : `向 ${PRODUCT_NAME} 提问`
          }
          ref={input}
          rows={1}
          unstyled
          value={draft}
        />
        <div className="flex items-center gap-1 px-2.5 pb-2.5 @md/page:gap-2">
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
          {mentions.length === 0 && offerPage}
          {pending && (
            <Button
              aria-label={pendingLabel}
              title={pendingLabel}
              className="min-w-0 shrink!"
              onClick={() => navigation.reveal(pending.node)}
              size="xs"
              variant="secondary"
            >
              {pending.above ? (
                <ArrowUpIcon aria-hidden="true" />
              ) : (
                <ArrowDownIcon aria-hidden="true" />
              )}
              <span className="truncate">{pending.label}</span>
            </Button>
          )}
          {navigation?.latest && (
            <IconButton
              icon={<ArrowDownToLineIcon />}
              label="回到最新消息"
              onClick={navigation.latest}
              size="sm"
            />
          )}
          <span className="ml-auto shrink-0 text-micro text-ink-2 tabular-nums">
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
