import { useQuery } from "@tanstack/react-query";
import { LayoutDashboardIcon, SquareChartGanttIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { agentSessionsQueryOptions } from "#/queries";
import { AgentComposer } from "#/shared/agent/AgentComposer";
import { briefSections } from "#/shared/agent/brief_board";
import type { BriefHost } from "#/shared/agent/brief_host";
import { BriefThread } from "#/shared/agent/BriefThread";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { CrystallizeBriefDialog } from "#/shared/agent/CrystallizeBriefDialog";
import { Badge, Button } from "#/ui/index";
import { OfficialViewGrid } from "./OfficialViewGrid";

const STATUS = {
  running: { label: "正在分析", variant: "neutral" },
  completed: { label: "已完成", variant: "success" },
  failed: { label: "未完成", variant: "error" },
  cancelled: { label: "已停止", variant: "neutral" },
} as const;

/** The column the brief is read in; the thread and the composer share it. */
const COLUMN = "mx-auto w-full max-w-215";

/** The conversation at full reading width, with the composer under it. */
export function BriefFocus({
  host,
  cardTitle,
  onInspect,
  onRunView,
}: {
  host: BriefHost;
  /** The card last opened, when there is one to go back to. */
  cardTitle: string | undefined;
  onInspect: () => void;
  onRunView: (id: string) => void;
}): ReactElement {
  const { sessionId, turns, asking } = useAgentCopilot();
  const sessions = useQuery(agentSessionsQueryOptions);
  const [crystallizing, setCrystallizing] = useState(false);
  const title = sessions.data?.find((s) => s.id === sessionId)?.title ?? "新对话";
  const status = turns.at(-1)?.status;
  const ready = briefSections(turns).some((s) => s.pieces.some((p) => p.kind !== "unavailable"));
  return (
    <section
      aria-label="AI 对话"
      className="flex min-h-96 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary"
    >
      <header className="flex min-h-11 flex-wrap items-center gap-2 border-trans-10 border-b px-4 py-1.5">
        <h1 className="min-w-0 truncate font-medium text-primary text-sm">{title}</h1>
        {status ? <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge> : null}
        <span className="flex-1" />
        {cardTitle === undefined ? null : (
          <Button onClick={onInspect} size="xs" title={cardTitle} variant="tertiary">
            <SquareChartGanttIcon aria-hidden="true" />
            查看卡片
          </Button>
        )}
        <Button
          disabled={!ready}
          onClick={() => setCrystallizing(true)}
          size="xs"
          variant="secondary"
        >
          <LayoutDashboardIcon aria-hidden="true" />
          结晶为看板
        </Button>
      </header>
      <BriefThread
        className={COLUMN}
        empty={asking === undefined ? <OfficialViewGrid onRun={onRunView} /> : null}
        host={host}
      />
      <AgentComposer className={`${COLUMN} px-4 pb-4`} />
      <CrystallizeBriefDialog
        onOpenBoard={(id) => host.navigate(`/boards/${encodeURIComponent(id)}`)}
        onOpenChange={setCrystallizing}
        open={crystallizing}
        title={title}
        turns={turns}
      />
    </section>
  );
}
