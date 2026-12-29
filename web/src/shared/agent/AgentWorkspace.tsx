import { boardLayout } from "@pa/server/console-protocol";
import {
  Maximize2Icon,
  Minimize2Icon,
  LayoutDashboardIcon,
  Trash2Icon,
  SquarePenIcon,
  XIcon,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  useLayoutEffect,
  useMemo,
  useState,
  useId,
  useRef,
} from "react";
import { usePageTitle } from "#/lib/page_title";
import { isComposingKey, RowMenu, MenuItem, IconButton, ResizeEdge, widthWithin } from "#/ui/index";
import { AgentComposer } from "./AgentComposer";
import type { BriefHost } from "./brief_host";
import { BriefThread } from "./BriefThread";
import { useAgentCopilot } from "./copilot_context";
import { SessionSwitcher, useSessionTitle } from "./SessionSwitcher";

import { type BriefOrigin, briefSections } from "./brief_board";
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
  const {
    sessionId,
    turns,
    locked,
    page,
    selectSession,
    closeCopilot,
    focusComposer,
    draft,
    mentions,
    addMention,
  } = useAgentCopilot();
  const title = useSessionTitle();
  const [dialog, setDialog] = useState<{ kind: "brief" | "delete"; id: string }>();
  if (dialog && dialog.id !== sessionId) setDialog(undefined);
  const close = () => setDialog((current) => (current === dialog ? undefined : current));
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
  const unsavedBoard = page?.saveDraft ? page.board_id : undefined;
  const adjacent = docked && !overlay ? page : undefined;
  const [saved, setSaved] = useState<BriefOrigin>();
  const adjacentRun = adjacent?.run_id;
  const adjacentBoard = adjacent?.board_id;
  const origin =
    saved && saved.boardId === adjacentBoard && saved.sessionId === sessionId ? saved : undefined;
  const host = useMemo<BriefHost>(
    () => ({
      adjacentRun,
      adjacentBoard,
      origin,
      unsavedBoard,
      inspect: (runId) => onNavigate(`/explore?run=${encodeURIComponent(runId)}`),
      navigate: onNavigate,
    }),
    [onNavigate, adjacentRun, adjacentBoard, unsavedBoard, origin],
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
      inert={!visible}
      aria-hidden={!visible || undefined}
      data-placement={full ? undefined : overlay ? "cover" : "dock"}
      className={`@container/page flex min-h-0 min-w-0 flex-col bg-page outline-none ${full ? "flex-1 overflow-hidden rounded-3xl" : overlay ? "fixed inset-0 z-30 shadow-popover-glow sm:inset-1.5 sm:left-auto sm:w-105 sm:rounded-3xl" : "relative shrink-0 rounded-3xl"}`}
      style={
        !full && !overlay
          ? ({ "--assistant-width": `${widthWithin(bounds, made)}px` } as CSSProperties)
          : undefined
      }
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
        <ResizeEdge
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
        <IconButton
          label="新建对话"
          onClick={() => {
            selectSession(undefined);
            focusComposer();
          }}
          icon={<SquarePenIcon />}
          side="bottom"
        />
        {sessionId && (turns.length > 0 || locked) ? (
          <RowMenu label="对话操作" reveal="always">
            {briefSections(turns).length > 0 && (
              <MenuItem
                icon={<LayoutDashboardIcon />}
                onClick={() => setDialog({ kind: "brief", id: sessionId })}
              >
                整理为看板或报告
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
          <IconButton
            label={hasOrigin ? "切回右侧边栏" : "在看板旁打开"}
            onClick={onDock}
            icon={<Minimize2Icon />}
            side="bottom"
          />
        ) : (
          <>
            <IconButton
              label="展开全屏"
              onClick={onExpand}
              icon={<Maximize2Icon />}
              side="bottom"
            />
            <IconButton
              label="收起 AI 助手"
              onClick={closeCopilot}
              icon={<XIcon />}
              side="bottom"
            />
          </>
        )}
      </header>
      <BriefThread
        host={host}
        className={column}
        composer={(navigation) => (
          <AgentComposer
            active={visible}
            navigation={navigation}
            className={full ? `${column} pt-2 pb-4 @2xl/page:pb-6` : "px-3 pt-2 pb-3"}
          />
        )}
      />
      <DeleteSessionDialog
        sessionId={dialog?.kind === "delete" && dialog.id === sessionId ? dialog.id : undefined}
        onClose={close}
      />
      {sessionId && (
        <CrystallizeBriefDialog
          open={dialog?.id === sessionId && dialog.kind === "brief"}
          key={sessionId}
          onClose={close}
          onOpenBoard={(board, turnIds) => {
            const layout = boardLayout(board);
            setSaved({ boardId: board.id, sessionId, layout, turnIds });
            if (!draft && !mentions.length)
              addMention({
                kind: "board",
                id: board.id,
                title: `${layout === "document" ? "报告" : "看板"}「${board.title}」`,
              });
            onNavigate(`/boards/${encodeURIComponent(board.id)}`);
          }}
          sessionId={sessionId}
          title={title}
          turns={turns}
        />
      )}
    </aside>
  );
}
