import { Maximize2Icon, SquarePenIcon, XIcon } from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useMemo, useRef } from "react";
import { Button } from "#/ui/index";
import { AgentComposer } from "./AgentComposer";
import type { BriefHost } from "./brief_host";
import { BriefThread } from "./BriefThread";
import { useAgentCopilot } from "./copilot_context";
import { SessionSwitcher } from "./SessionSwitcher";

/** Address of a conversation in the studio, with one of its cards open when a run is given. */
function studioHref(sessionId: string | undefined, run?: string): string {
  const search = new URLSearchParams({
    ...(run && { run }),
    ...(sessionId && { session: sessionId }),
  });
  return `/studio${search.size > 0 ? `?${search}` : ""}`;
}

function HeaderAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}): ReactElement {
  return (
    <Button
      aria-label={label}
      className="text-secondary"
      onClick={onClick}
      size="icon-sm"
      title={label}
      variant="tertiary"
    >
      {children}
    </Button>
  );
}

/** The conversation beside any page but the studio, which shows the same one in full. */
export function GlobalCopilotDrawer({
  onNavigate,
}: {
  onNavigate: (href: string) => void;
}): ReactElement {
  const { sessionId, selectSession, closeCopilot, focusComposer, stageInspectVisit } =
    useAgentCopilot();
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
      inspect: (runId, visit) => {
        stageInspectVisit(visit);
        closeCopilot();
        onNavigate(studioHref(sessionId, runId));
      },
      navigate: onNavigate,
    }),
    [stageInspectVisit, closeCopilot, onNavigate, sessionId],
  );

  return (
    <aside
      aria-label="AI 助手"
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
      <header className="flex h-titlebar shrink-0 items-center gap-0.5 px-2">
        <div className="min-w-0 flex-1">
          <SessionSwitcher onOpen={selectSession} />
        </div>
        <HeaderAction
          label="新对话"
          onClick={() => {
            selectSession(undefined);
            focusComposer();
          }}
        >
          <SquarePenIcon aria-hidden="true" />
        </HeaderAction>
        <HeaderAction
          label="在探索页展开"
          onClick={() => {
            closeCopilot();
            onNavigate(studioHref(sessionId));
          }}
        >
          <Maximize2Icon aria-hidden="true" />
        </HeaderAction>
        <HeaderAction label="收起 AI 助手" onClick={closeCopilot}>
          <XIcon aria-hidden="true" />
        </HeaderAction>
      </header>
      <BriefThread host={host} />
      <AgentComposer className="px-3 pt-1 pb-3" />
    </aside>
  );
}
