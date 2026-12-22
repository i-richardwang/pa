import { useQuery } from "@tanstack/react-query";
import { CheckIcon, Maximize2Icon, MessageSquarePlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import { agentSessionsQueryOptions } from "#/queries";
import { Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "#/ui/index";
import { AgentComposer } from "./AgentComposer";
import type { BriefHost } from "./brief_host";
import { BriefThread } from "./BriefThread";
import { useAgentCopilot } from "./copilot_context";
import { DeleteSessionDialog } from "./DeleteSessionDialog";

/** Address of a conversation in the studio, with one of its cards open when a run is given. */
function studioHref(sessionId: string | undefined, run?: string): string {
  const search = new URLSearchParams({
    ...(run && { run }),
    ...(sessionId && { session: sessionId }),
  });
  return `/studio${search.size > 0 ? `?${search}` : ""}`;
}

/** The conversation beside any page but the studio, which shows the same one in full. */
export function GlobalCopilotDrawer({
  onNavigate,
}: {
  onNavigate: (href: string) => void;
}): ReactElement {
  const { sessionId, selectSession, closeCopilot } = useAgentCopilot();
  const sessions = useQuery(agentSessionsQueryOptions);
  const [deleting, setDeleting] = useState<string>();
  const panel = useRef<HTMLElement>(null);

  // Focus goes back to whatever opened the drawer, unless it has already moved on.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const drawer = panel.current;
    return () => {
      if (drawer?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const host = useMemo<BriefHost>(
    () => ({
      inspect: (runId) => {
        closeCopilot();
        onNavigate(studioHref(sessionId, runId));
      },
      navigate: onNavigate,
    }),
    [closeCopilot, onNavigate, sessionId],
  );

  return (
    <aside
      aria-label="AI 副驾"
      className="fixed inset-y-0 right-0 z-30 flex w-full flex-col border-trans-10 border-l bg-surface-primary shadow-popover-glow sm:w-105 xl:static xl:z-auto xl:w-96 xl:shrink-0 xl:shadow-none 2xl:w-105"
      onKeyDown={(event) => {
        // Popups of the drawer render elsewhere and close themselves first.
        if (
          event.key === "Escape" &&
          !event.nativeEvent.isComposing &&
          !event.defaultPrevented &&
          event.target instanceof Node &&
          event.currentTarget.contains(event.target)
        )
          closeCopilot();
      }}
      ref={panel}
    >
      <header className="flex h-titlebar shrink-0 items-center gap-1 border-trans-10 border-b px-2">
        <Menu>
          <MenuTrigger
            render={<Button className="min-w-0 max-w-full" size="xs" variant="tertiary" />}
          >
            <span className="truncate">
              {sessions.data?.find((s) => s.id === sessionId)?.title ?? "新对话"}
            </span>
          </MenuTrigger>
          <MenuPopup align="start" className="max-w-80">
            {sessions.data?.length ? (
              sessions.data.map(({ id, title }) => (
                <MenuItem key={id} onClick={() => selectSession(id)}>
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  {id === sessionId ? <CheckIcon aria-hidden="true" /> : null}
                </MenuItem>
              ))
            ) : (
              <MenuItem disabled>暂无历史对话</MenuItem>
            )}
          </MenuPopup>
        </Menu>
        <span className="flex-1" />
        <Button
          aria-label="新对话"
          onClick={() => selectSession(undefined)}
          size="icon-xs"
          title="新对话"
          variant="tertiary"
        >
          <MessageSquarePlusIcon aria-hidden="true" />
        </Button>
        {sessionId ? (
          <Button
            aria-label="删除当前对话"
            onClick={() => setDeleting(sessionId)}
            size="icon-xs"
            title="删除当前对话"
            variant="tertiary"
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        ) : null}
        <Button
          aria-label="在探索页展开"
          onClick={() => {
            closeCopilot();
            onNavigate(studioHref(sessionId));
          }}
          size="icon-xs"
          title="在探索页展开"
          variant="tertiary"
        >
          <Maximize2Icon aria-hidden="true" />
        </Button>
        <Button
          aria-label="收起 AI 副驾"
          onClick={closeCopilot}
          size="icon-xs"
          title="收起"
          variant="tertiary"
        >
          <XIcon aria-hidden="true" />
        </Button>
      </header>
      <BriefThread host={host} />
      <AgentComposer className="border-trans-10 border-t p-3" />
      <DeleteSessionDialog onClose={() => setDeleting(undefined)} sessionId={deleting} />
    </aside>
  );
}
