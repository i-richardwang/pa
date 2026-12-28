import {
  Maximize2Icon,
  Minimize2Icon,
  LayoutDashboardIcon,
  Trash2Icon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useState,
  useId,
  useRef,
} from "react";
import { usePageTitle } from "#/lib/page_title";
import { isComposingKey, Button, Magpie, RowMenu, MenuItem } from "#/ui/index";
import { AgentComposer } from "./AgentComposer";
import type { BriefHost } from "./brief_host";
import { BriefThread } from "./BriefThread";
import { useAgentCopilot } from "./copilot_context";
import { SessionSwitcher, useSessionTitle } from "./SessionSwitcher";

import { briefSections } from "./brief_board";
import { CrystallizeBriefDialog } from "./CrystallizeBriefDialog";
import { DeleteSessionDialog } from "./DeleteSessionDialog";

import { AGENT_PANEL_BOUNDS } from "./use_workspace_layout";

const WIDTH_KEY = "pa.agent.width";
function useAgentWidth() {
  const [made, setMade] = useState<number | null>(null);
  useLayoutEffect(() => {
    try {
      const stored = Number(localStorage.getItem(WIDTH_KEY));
      if (stored && Number.isFinite(stored)) setMade(stored);
    } catch {
      /* Storage may be disabled. */
    }
  }, []);
  function resize(width: number | null) {
    setMade(width);
    try {
      if (width === null) localStorage.removeItem(WIDTH_KEY);
      else localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      /* Keep the in-memory preference. */
    }
  }
  return { made, resize };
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

export function AgentWorkspace({
  presentation,
  overlay,
  bounds = AGENT_PANEL_BOUNDS,
  onNavigate,
  onExpand,
  onDock,
  hasOrigin,
}: {
  presentation: "docked" | "full" | "hidden";
  overlay: boolean;
  bounds?: { min: number; max: number; initial: number };
  onNavigate: (href: string) => void;
  onExpand: () => void;
  onDock: () => void;
  hasOrigin: boolean;
}): ReactElement {
  const { sessionId, turns, locked, selectSession, closeCopilot, focusComposer } =
    useAgentCopilot();
  const title = useSessionTitle();
  const [dialog, setDialog] = useState<{ kind: "brief" | "delete"; id: string }>();
  if (dialog && dialog.id !== sessionId) setDialog(undefined);
  const close = () => setDialog(undefined);
  const panel = useRef<HTMLElement>(null);
  const full = presentation === "full";
  usePageTitle(full && sessionId ? title : undefined);
  const docked = presentation === "docked";
  const visible = presentation !== "hidden";
  const covering = docked && overlay;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const resizing = useRef(false);
  const handleResizing = (active: boolean) => {
    if (active) {
      resizing.current = true;
    } else {
      // Capture-phase Escape cancels the drag before bubbling here; keep the guard for this tick.
      queueMicrotask(() => {
        resizing.current = false;
      });
    }
  };
  const id = useId();
  const { made, resize } = useAgentWidth();
  useLayoutEffect(() => {
    if (!docked) return;
    const opener = document.activeElement;
    const drawer = panel.current;
    return () => {
      if (
        !visibleRef.current &&
        drawer?.contains(document.activeElement) &&
        opener instanceof HTMLElement &&
        opener.isConnected
      )
        opener.focus({ preventScroll: true });
    };
  }, [docked]);
  useLayoutEffect(() => {
    const drawer = panel.current;
    if (covering && drawer && !drawer.contains(document.activeElement))
      drawer.focus({ preventScroll: true });
  }, [covering]);
  const host = useMemo<BriefHost>(
    () => ({
      inspect: (runId) => onNavigate(`/explore?run=${encodeURIComponent(runId)}`),
      navigate: onNavigate,
    }),
    [onNavigate],
  );
  const column = full
    ? "mx-auto w-full max-w-[832px] px-3 @sm/page:px-4 @2xl/page:px-6"
    : undefined;
  return (
    <aside
      id={id}
      data-presentation={presentation}
      role={full ? "region" : "complementary"}
      aria-label={full ? "AI 对话" : "AI 助手"}
      className={
        !visible
          ? "hidden"
          : `@container/page flex min-h-0 min-w-0 flex-col bg-page outline-none ${full ? "flex-1 overflow-hidden rounded-3xl" : covering ? "fixed inset-0 z-30 shadow-popover-glow sm:inset-1.5 sm:left-auto sm:w-105 sm:rounded-3xl" : "relative shrink-0 rounded-3xl"}`
      }
      style={docked && !overlay ? { width: Magpie.widthWithin(bounds, made) } : undefined}
      onKeyDown={(event) => {
        if (
          !docked ||
          isComposingKey(event) ||
          event.defaultPrevented ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        if (event.key === "Escape" && !resizing.current) closeCopilot();
        if (covering && event.key === "Tab") keepTabInOverlay(event);
      }}
      ref={panel}
      tabIndex={-1}
    >
      {docked && !overlay && (
        <Magpie.ResizeEdge
          className="-left-1.5 w-1.5"
          controls={id}
          label="调整 AI 助手宽度"
          bounds={bounds}
          made={made}
          grows="start"
          onResize={resize}
          onResizing={handleResizing}
        />
      )}
      <header className="flex h-titlebar shrink-0 items-center gap-1 px-3">
        <div className="min-w-0 flex-1">
          <SessionSwitcher onOpen={selectSession} />
        </div>
        <HeaderAction
          label="新建对话"
          onClick={() => {
            selectSession(undefined);
            focusComposer();
          }}
        >
          <SquarePenIcon aria-hidden="true" />
        </HeaderAction>
        {sessionId && (turns.length > 0 || locked) ? (
          <RowMenu label="对话操作" reveal="always">
            {briefSections(turns).length > 0 && (
              <MenuItem
                icon={<LayoutDashboardIcon />}
                onClick={() => setDialog({ kind: "brief", id: sessionId })}
              >
                存为看板
              </MenuItem>
            )}
            <MenuItem
              variant="danger"
              icon={<Trash2Icon />}
              onClick={() => setDialog({ kind: "delete", id: sessionId })}
            >
              删除对话
            </MenuItem>
          </RowMenu>
        ) : null}
        {full ? (
          <HeaderAction label={hasOrigin ? "切回右侧边栏" : "在看板旁打开"} onClick={onDock}>
            <Minimize2Icon aria-hidden="true" />
          </HeaderAction>
        ) : (
          <>
            <HeaderAction label="展开全屏" onClick={onExpand}>
              <Maximize2Icon aria-hidden="true" />
            </HeaderAction>
            <HeaderAction label="收起 AI 助手" onClick={closeCopilot}>
              <XIcon aria-hidden="true" />
            </HeaderAction>
          </>
        )}
      </header>
      <BriefThread
        host={host}
        className={column}
        composer={(jumpToEnd) => (
          <AgentComposer
            active={visible}
            jumpToEnd={jumpToEnd}
            className={full ? `${column} pt-2 pb-4 @2xl/page:pb-6` : "px-3 pt-2 pb-3"}
          />
        )}
      />
      {dialog?.id === sessionId && dialog?.kind === "delete" && (
        <DeleteSessionDialog sessionId={dialog.id} onClose={close} />
      )}
      {dialog?.id === sessionId && dialog?.kind === "brief" && (
        <CrystallizeBriefDialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
          onOpenBoard={(id) => onNavigate(`/boards/${encodeURIComponent(id)}`)}
          sessionId={dialog.id}
          title={title}
          turns={turns}
        />
      )}
    </aside>
  );
}
