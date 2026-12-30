import { consoleRunUrl } from "@pa/kernel/protocol";
import { boardLayout } from "@pa/server/console-protocol";
import {
  Maximize2Icon,
  Minimize2Icon,
  LayoutDashboardIcon,
  Trash2Icon,
  SquarePenIcon,
} from "lucide-react";
import { type ReactElement, useLayoutEffect, useMemo, useState, useId, useRef } from "react";
import { usePageTitle } from "#/lib/page_title";
import {
  type AssistantPresentation,
  ASSISTANT,
  RowMenu,
  MenuItem,
  IconButton,
  ResizeEdge,
  widthWithin,
} from "#/ui/index";
import { useEscape } from "../use_escape";
import { AgentComposer } from "./AgentComposer";
import type { BriefHost } from "./brief_host";
import { BriefThread } from "./BriefThread";
import { useAgentCopilot } from "./copilot_context";
import { SessionSwitcher, useSessionTitle } from "./SessionSwitcher";

import { type BriefOrigin, briefSections } from "./brief_board";
import { CrystallizeBriefDialog } from "./CrystallizeBriefDialog";
import { DeleteSessionDialog } from "./DeleteSessionDialog";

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

export function AgentWorkspace({
  presentation,
  bounds = ASSISTANT,
  onNavigate,
  onToggleExpand,
}: {
  presentation: AssistantPresentation;
  bounds?: { min: number; max: number; initial: number } | null;
  onNavigate: (href: string) => void;
  onToggleExpand: () => void;
}): ReactElement {
  const {
    sessionId,
    turns,
    locked,
    page,
    selectSession,
    closeCopilot,
    sidebarSource,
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
  const visible = presentation !== "hidden";
  const sidebar = visible && !full;
  const covering = presentation === "cover";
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
    if (!sidebar) return;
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
  }, [sidebar]);
  useLayoutEffect(() => {
    const drawer = panel.current;
    if (covering && drawer && !drawer.contains(document.activeElement))
      drawer.focus({ preventScroll: true });
  }, [covering]);
  const unsavedBoard = page?.saveDraft ? page.board_id : undefined;
  const adjacent = presentation === "docked" ? page : undefined;
  const [saved, setSaved] = useState<BriefOrigin>();
  const adjacentRun = adjacent?.run_id;
  const adjacentRecords = adjacent?.records;
  const adjacentBoard = adjacent?.board_id;
  const origin =
    saved && saved.boardId === adjacentBoard && saved.sessionId === sessionId ? saved : undefined;
  const host = useMemo<BriefHost>(
    () => ({
      adjacentRun,
      adjacentRecords,
      adjacentBoard,
      origin,
      unsavedBoard,
      inspect: (runId, records) => onNavigate(consoleRunUrl("", runId, records)),
      navigate: onNavigate,
    }),
    [onNavigate, adjacentRun, adjacentRecords, adjacentBoard, unsavedBoard, origin],
  );
  const expanded = presentation === "expanded";
  useEscape(
    sidebar,
    () => {
      if (resizing.current) return;
      if (expanded) onToggleExpand();
      else closeCopilot();
    },
    "assistant",
  );
  const wide = full || expanded;
  // Keep dock controls mounted while hidden so closing can return focus from any of them.
  const dock = !wide && bounds;
  const width = bounds ? widthWithin(bounds, made) : undefined;
  const column = wide
    ? "mx-auto w-full max-w-[832px] px-3 @sm/page:px-4 @2xl/page:px-6"
    : undefined;
  return (
    <>
      {/* Keep the page at its reading width while the same conversation fills the workspace. */}
      {expanded && <div aria-hidden="true" className="shrink-0" style={{ width }} />}
      <aside
        id={id}
        data-presentation={presentation}
        data-panel-motion={!wide && sidebarSource === "interaction" ? "slide" : undefined}
        role={wide ? "region" : "complementary"}
        aria-label={wide ? "AI 对话" : "AI 助手"}
        inert={!visible}
        aria-hidden={!visible || undefined}
        data-placement={wide ? undefined : dock ? "dock" : "cover"}
        className={`@container/page flex min-h-0 min-w-0 flex-col rounded-3xl bg-page outline-none ${full ? "flex-1 overflow-hidden" : dock ? "relative shrink-0" : "absolute inset-0 z-10 overflow-hidden"}`}
        style={wide ? undefined : { width }}
        ref={panel}
        tabIndex={-1}
      >
        {dock && dock.max > dock.min && (
          <ResizeEdge
            className="-left-1.5 w-1.5"
            controls={id}
            label="调整 AI 助手宽度"
            bounds={dock}
            made={made}
            grows="start"
            onResize={resize}
            onResizing={handleResizing}
          />
        )}
        {/* Keep restore under the pointer, with the same clearance as the docked header. */}
        <header
          className={`flex h-titlebar shrink-0 items-center gap-1 pl-3 ${full ? "pr-3" : "pr-14"}`}
        >
          <div className="min-w-0 flex-1">
            <SessionSwitcher visible={visible} onOpen={selectSession} />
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
          {(dock || expanded) && (
            <IconButton
              label={expanded ? "切回右侧边栏" : "展开全屏"}
              onClick={onToggleExpand}
              icon={expanded ? <Minimize2Icon /> : <Maximize2Icon />}
              side="bottom"
            />
          )}
        </header>
        <BriefThread
          host={host}
          className={column}
          composer={(navigation) => (
            <AgentComposer
              active={visible}
              navigation={navigation}
              className={wide ? `${column} pt-2 pb-4 @2xl/page:pb-6` : "px-3 pt-2 pb-3"}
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
    </>
  );
}
