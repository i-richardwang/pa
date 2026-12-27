import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, Trash2Icon } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useState } from "react";
import { matches } from "#/shared/catalog";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { agentSessionsQueryOptions } from "#/queries";
import {
  isComposingKey,
  Button,
  Magpie,
  SearchInput,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  ScrollArea,
  TimeText,
} from "#/ui/index";
import { useAgentCopilot } from "./copilot_context";
import { DeleteSessionDialog } from "./DeleteSessionDialog";

/** Name of the conversation on screen, which has none until its first question. */
export function useSessionTitle(): string {
  const { sessionId } = useAgentCopilot();
  const sessions = useQuery(agentSessionsQueryOptions);
  if (!sessionId) return "新对话";
  return sessions.data?.find((s) => s.id === sessionId)?.title || "当前对话";
}

/** Moves the focus between the conversations of the list; each row's own actions stay on Tab. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-session]")];
  if (!rows.length || isComposingKey(event)) return;
  const at = rows.findIndex((row) => row.parentElement?.contains(document.activeElement));
  event.preventDefault();
  rows[
    at < 0 ? (step === 1 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length
  ]?.focus();
}

/** The conversation on screen by name, and the list to open or delete another one from. */
export function SessionSwitcher({
  onOpen,
  className,
}: {
  onOpen: (id: string) => void;
  className?: string;
}): ReactElement {
  const { sessionId, runningSessionId } = useAgentCopilot();
  const sessions = useQuery(agentSessionsQueryOptions);
  const title = useSessionTitle();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const visible = sessions.data?.filter((session) => matches(search, session.title)) ?? [];
  function show(next: boolean) {
    if (next) setSearch("");
    setOpen(next);
  }
  const [deleting, setDeleting] = useState<string>();
  return (
    <>
      <Popover onOpenChange={show} open={open}>
        <PopoverTrigger
          render={
            <Button
              className={cn("min-w-0 max-w-full rounded-lg px-2 md:px-2", className)}
              title="切换对话"
              variant="tertiary"
            />
          }
        >
          <span className="truncate font-medium text-body">{title}</span>
          <ChevronDownIcon aria-hidden="true" className="size-3.5 text-tertiary" />
        </PopoverTrigger>
        <PopoverPopup
          aria-label="对话列表"
          className="max-h-[min(24rem,var(--available-height))]"
          width="large"
          onKeyDown={moveFocus}
        >
          {sessions.data?.length ? (
            <>
              {(sessions.data.length > 8 || search) && (
                <div className="shrink-0 p-2 pb-1">
                  <SearchInput
                    aria-label="搜索对话"
                    placeholder="搜索对话"
                    value={search}
                    onValueChange={setSearch}
                  />
                </div>
              )}
              {visible.length === 0 && (
                <p role="status" className="px-4 py-3 text-caption text-ink-2">
                  没有匹配的对话
                </p>
              )}
              <ScrollArea scrollFade>
                <ul className="p-1.5">
                  {visible.map(({ id, title: name, updated_at }) => (
                    <li
                      className={cn(
                        "group/session relative flex items-center rounded-xl hover:bg-hover focus-within:bg-hover",
                        id === sessionId && "bg-selected",
                      )}
                      key={id}
                    >
                      <Button
                        variant="tertiary"
                        aria-current={id === sessionId || undefined}
                        className="min-h-9 min-w-0 flex-1 gap-3 rounded-xl! px-2.5 text-left text-caption font-normal! pointer-coarse:min-h-11"
                        data-session={id}
                        title={name}
                        onClick={() => {
                          setOpen(false);
                          onOpen(id);
                        }}
                        type="button"
                      >
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate text-primary",
                            id === sessionId && "font-medium",
                          )}
                        >
                          {name}
                        </span>
                        {id === runningSessionId ? (
                          <span
                            aria-label="正在分析"
                            className="mr-8 size-1.5 shrink-0 rounded-full bg-excite"
                            role="img"
                            title="正在分析"
                          />
                        ) : (
                          <TimeText
                            className="shrink-0 text-micro text-ink-2 tabular-nums group-focus-within/session:invisible group-hover/session:invisible pointer-coarse:mr-8 pointer-coarse:visible!"
                            value={updated_at}
                          />
                        )}
                      </Button>
                      <Button
                        aria-label={`删除对话：${name}`}
                        className="absolute right-1 text-secondary opacity-0 focus-visible:opacity-100 group-focus-within/session:opacity-100 group-hover/session:opacity-100 pointer-coarse:opacity-100"
                        onClick={() => {
                          setOpen(false);
                          setDeleting(id);
                        }}
                        size="icon-xs"
                        title="删除对话"
                        variant="tertiary"
                      >
                        <Trash2Icon aria-hidden="true" className="size-3.5" />
                      </Button>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            </>
          ) : (
            <div className="px-4 py-3 text-secondary text-xs">
              {sessions.isPending ? (
                <Magpie.Spinner aria-label="正在读取对话列表" size="sm" />
              ) : sessions.error ? (
                <p role="alert">{errorText(sessions.error)}</p>
              ) : (
                "还没有对话"
              )}
            </div>
          )}
        </PopoverPopup>
      </Popover>
      <DeleteSessionDialog onClose={() => setDeleting(undefined)} sessionId={deleting} />
    </>
  );
}
