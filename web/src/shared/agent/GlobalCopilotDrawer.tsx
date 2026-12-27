import { Maximize2Icon, SquarePenIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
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
      circular
      onClick={onClick}
      size="icon"
      title={label}
      variant="tertiary-subtle"
    >
      {children}
    </Button>
  );
}

/** Only while the panel covers the page can Tab lead to controls hidden underneath it. */
function keepTabInOverlay(event: KeyboardEvent<HTMLElement>): void {
  const panel = event.currentTarget;
  if (getComputedStyle(panel).position !== "fixed") return;
  const stops = [
    ...panel.querySelectorAll<HTMLElement>(
      "button, a[href], input, textarea, select, [tabindex], [contenteditable]",
    ),
  ].filter(
    (node) =>
      node.tabIndex >= 0 &&
      !node.matches(":disabled") &&
      !node.closest("[inert]") &&
      node.getClientRects().length > 0,
  );
  const first = stops[0];
  const last = stops.at(-1);
  if (!first || !last) return;
  if (event.target !== panel && event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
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
    if (drawer && getComputedStyle(drawer).position === "fixed")
      drawer.focus({ preventScroll: true });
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
      className="fixed inset-0 z-30 flex min-h-0 min-w-0 shrink-0 flex-col overflow-hidden bg-page shadow-popover-glow outline-none sm:inset-1.5 sm:left-auto sm:w-105 sm:rounded-3xl @5xl/workspace:static @5xl/workspace:z-auto @5xl/workspace:w-96 @5xl/workspace:shadow-none @7xl/workspace:w-105"
      onKeyDown={(event) => {
        // Popups of the drawer render elsewhere and close themselves first.
        if (
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229 ||
          event.defaultPrevented ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        if (event.key === "Escape") closeCopilot();
        if (event.key === "Tab") keepTabInOverlay(event);
      }}
      ref={panel}
      tabIndex={-1}
    >
      <header className="flex h-titlebar shrink-0 items-center gap-1 px-3">
        <div className="min-w-0 flex-1">
          <SessionSwitcher onOpen={selectSession} />
        </div>
        {sessionId ? (
          <HeaderAction
            label="新对话"
            onClick={() => {
              selectSession(undefined);
              focusComposer();
            }}
          >
            <SquarePenIcon aria-hidden="true" />
          </HeaderAction>
        ) : null}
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
      <BriefThread
        host={host}
        composer={(jumpToEnd) => <AgentComposer jumpToEnd={jumpToEnd} className="px-3 pt-2 pb-3" />}
      />
    </aside>
  );
}
