import { LoadingMark, TRUST } from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { MessageSquareIcon, MessageSquarePlusIcon, Trash2Icon } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { agentSessionsQueryOptions } from "#/queries";
import { useAgentCopilot } from "#/shared/agent/copilot_context";
import { DeleteSessionDialog } from "#/shared/agent/DeleteSessionDialog";
import { Badge, Button, TextTab, TextTabs, TextTabsList } from "#/ui/index";
import type { LedgerItem } from "./studio_model";

export type RailTab = "work" | "catalog";

const ROW =
  "pa-focus flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs";

function SessionList({ onOpen }: { onOpen: (id: string | undefined) => void }): ReactElement {
  const { sessionId, runningSessionId } = useAgentCopilot();
  const sessions = useQuery(agentSessionsQueryOptions);
  const [deleting, setDeleting] = useState<string>();
  return (
    <section aria-label="会话" className="flex max-h-1/2 min-h-0 flex-col">
      <header className="flex items-center justify-between px-3 pt-2 pb-1">
        <h2 className="font-book text-2xs text-tertiary">会话</h2>
        <Button onClick={() => onOpen(undefined)} size="xs" variant="tertiary">
          <MessageSquarePlusIcon aria-hidden="true" />
          新对话
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {sessions.isPending ? <LoadingMark className="py-4" size="small" /> : null}
        {sessions.error ? (
          <p className="px-2 py-1 text-2xs text-negative" role="alert">
            {errorText(sessions.error)}
          </p>
        ) : null}
        {sessions.data?.length === 0 ? (
          <p className="px-2 py-1 text-2xs text-secondary">还没有对话，提问后会保存在这里。</p>
        ) : null}
        <ul>
          {(sessions.data ?? []).map(({ id, title }) => (
            <li
              className={cn(
                "group flex items-center rounded-md hover:bg-trans-5",
                id === sessionId && "bg-trans-5",
              )}
              key={id}
            >
              <button
                aria-current={id === sessionId || undefined}
                className={ROW}
                onClick={() => onOpen(id)}
                type="button"
              >
                {id === runningSessionId ? (
                  <span
                    aria-label="正在分析"
                    className="size-1.5 shrink-0 animate-pulse rounded-full bg-interactive-base"
                    role="img"
                  />
                ) : (
                  <MessageSquareIcon
                    aria-hidden="true"
                    className="size-3.5 shrink-0 text-tertiary"
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-primary">{title}</span>
              </button>
              <Button
                aria-label={`删除对话：${title}`}
                className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                onClick={() => setDeleting(id)}
                size="icon-xs"
                variant="tertiary"
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      </div>
      <DeleteSessionDialog onClose={() => setDeleting(undefined)} sessionId={deleting} />
    </section>
  );
}

function Ledger({
  items,
  current,
  onOpen,
}: {
  items: readonly LedgerItem[];
  current: string | undefined;
  onOpen: (runId: string) => void;
}): ReactElement {
  return (
    <section
      aria-label="证据与运行账本"
      className="flex min-h-0 flex-1 flex-col border-trans-10 border-t"
    >
      <h2 className="px-3 pt-2.5 pb-1 font-book text-2xs text-tertiary">
        证据与运行{items.length > 0 ? ` · ${items.length}` : ""}
      </h2>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {items.length === 0 ? (
          <p className="px-2 py-1 text-2xs text-secondary leading-5">
            打开或精调过的卡片，以及对话引用的证据，都会列在这里。
          </p>
        ) : null}
        <ul>
          {items.map(({ run_id, base_run_id, title, trust_badge, evidence_id, point }) => (
            <li key={run_id}>
              <button
                aria-current={run_id === current || undefined}
                className={cn(ROW, "w-full hover:bg-trans-5", run_id === current && "bg-trans-5")}
                onClick={() => onOpen(base_run_id ?? run_id)}
                type="button"
              >
                <span
                  aria-label={TRUST[trust_badge].label}
                  className={`size-1.5 shrink-0 rounded-full ${TRUST[trust_badge].dot}`}
                  role="img"
                  title={TRUST[trust_badge].label}
                />
                <span className="min-w-0 flex-1 truncate text-primary">{title}</span>
                {point ? (
                  <span className="shrink-0 text-2xs text-tertiary tabular-nums">{point}</span>
                ) : null}
                <Badge className={evidence_id && "font-mono"}>{evidence_id ?? "手动"}</Badge>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * The two operators' shared index: the conversations and every run made in them or by hand, and
 * the catalog to start from. Without a built-in agent only the catalog is left.
 */
export function StudioRail({
  tab,
  onTab,
  ledger,
  current,
  onOpenSession,
  onOpenRun,
  catalog,
}: {
  tab: RailTab;
  onTab: (tab: RailTab) => void;
  ledger: readonly LedgerItem[];
  /** The run on screen. */
  current: string | undefined;
  onOpenSession: (id: string | undefined) => void;
  onOpenRun: (runId: string) => void;
  catalog: ReactNode;
}): ReactElement {
  const { enabled } = useAgentCopilot();
  if (!enabled) return <>{catalog}</>;
  return (
    <>
      <TextTabs onValueChange={(next: RailTab) => onTab(next)} value={tab}>
        <TextTabsList
          aria-label="探索侧栏模式"
          className="h-10 border-trans-10 border-b px-3 text-xs md:px-3"
        >
          <TextTab value="work">会话与账本</TextTab>
          <TextTab value="catalog">指标与视图</TextTab>
        </TextTabsList>
      </TextTabs>
      <div className={tab === "work" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
        <SessionList onOpen={onOpenSession} />
        <Ledger current={current} items={ledger} onOpen={onOpenRun} />
      </div>
      <div className={tab === "catalog" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>{catalog}</div>
    </>
  );
}
