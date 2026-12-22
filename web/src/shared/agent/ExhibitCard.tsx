import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { type AgentCard, TILE_ROWS } from "@pa/server/console-protocol";
import { clockSummary, TileCaliber, TRUST } from "@pa/result-view";
import { LockKeyholeIcon, Maximize2Icon, RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { memo, type ReactElement, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useRerunCardMutation } from "#/queries";
import { LiveCard } from "#/shared/LiveCard";
import { suggestTileSize } from "#/shared/saved_view";
import { Button } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { describeCell, useEvidenceLink } from "./evidence_link";

/** Apart from its frame, so that singling evidence out does not lay the card out again. */
const ExhibitView = memo(function ExhibitView({
  payload,
  host,
  expanded,
  onExpandedChange,
}: {
  payload: CrystalBoxPayload;
  host: BriefHost;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}): ReactElement {
  return (
    <LiveCard
      controls={false}
      expanded={expanded}
      onExpandedChange={onExpandedChange}
      onPayloadChange={(next) => {
        onExpandedChange(false);
        host.inspect(next.run_id, next);
      }}
      payload={payload}
      variant="tile"
    />
  );
});

/**
 * A card the brief presents, as it was when the turn cited it. Nothing done to it changes it: every
 * edit opens the run it produced where cards are tuned.
 */
export function ExhibitCard({
  evidenceId,
  card: { payload, run_id, stale_publication },
  host,
}: {
  evidenceId: string;
  card: Extract<AgentCard, { unavailable: false }>;
  host: BriefHost;
}): ReactElement {
  const { active, release } = useEvidenceLink();
  const [expanded, setExpanded] = useState(false);
  const rerun = useRerunCardMutation();
  const highlighted = active?.evidence_id === evidenceId;
  const place = highlighted && active.cell ? describeCell(payload, active.cell) : undefined;
  const { label, dot } = TRUST[payload.trust_badge];
  const compact = suggestTileSize(payload).h === TILE_ROWS.compact;
  return (
    <section
      aria-label={`证据 ${evidenceId} · ${payload.title}`}
      className={cn(
        "flex min-w-0 scroll-my-4 flex-col rounded-xl border border-trans-10 bg-surface-primary outline-none transition-shadow",
        highlighted && "ring-2 ring-interactive-base/60",
      )}
      data-exhibit={evidenceId}
      data-highlighted={highlighted || undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) release();
      }}
      tabIndex={-1}
    >
      <header className="flex items-center gap-2 px-3.5 py-2">
        <span className="shrink-0 font-mono text-2xs text-blue-strong tabular-nums dark:text-blue-base">
          [{evidenceId}]
        </span>
        <span
          aria-label={label}
          className={`size-2 shrink-0 rounded-full ${dot}`}
          role="img"
          title={label}
        />
        <h3 className="min-w-0 flex-1 truncate font-medium text-primary text-xs">
          {payload.title}
        </h3>
        <span className="hidden max-w-1/3 truncate text-2xs text-secondary tabular-nums sm:inline">
          {clockSummary(payload.clock, payload.meta.clock_points)}
        </span>
        <TileCaliber payload={payload} />
        <Button
          aria-label={`放大查看：${payload.title}`}
          onClick={() => setExpanded(true)}
          size="icon-xs"
          title="放大查看"
          variant="tertiary"
        >
          <Maximize2Icon aria-hidden="true" className="size-3.5" />
        </Button>
        <Button onClick={() => host.inspect(run_id, payload)} size="xs" variant="tertiary">
          <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
          在探索中精调
        </Button>
      </header>
      {place ? (
        <p
          className="mx-3.5 mb-1.5 self-start rounded-full bg-blue-weaker px-2.5 py-0.5 text-2xs text-blue-strong dark:text-blue-base"
          data-bound-cell
        >
          {place}
        </p>
      ) : null}
      <div
        className={cn("flex min-w-0 flex-col overflow-auto px-3 pb-2", compact ? "h-44" : "h-96")}
      >
        <ExhibitView
          expanded={expanded}
          host={host}
          onExpandedChange={setExpanded}
          payload={payload}
        />
      </div>
      {stale_publication || payload.can_drilldown ? (
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-trans-10 border-t px-3.5 py-1.5 text-2xs text-secondary">
          {payload.can_drilldown ? (
            <span className="inline-flex items-center gap-1">
              <LockKeyholeIcon aria-hidden="true" className="size-3" />
              实名明细 · AI 不可见
            </span>
          ) : null}
          {stale_publication ? (
            <span className="ml-auto inline-flex items-center gap-1">
              数据版本已更新
              <Button
                loading={rerun.isPending}
                onClick={() =>
                  rerun.mutate(
                    { input: { run_id, pin_mode: "latest" } },
                    { onSuccess: (next) => host.inspect(next.run_id, next) },
                  )
                }
                size="xs"
                variant="tertiary"
              >
                <RefreshCwIcon aria-hidden="true" className="size-3" />
                按最新重跑
              </Button>
            </span>
          ) : null}
          {rerun.error ? (
            <p className="w-full text-negative" role="alert">
              {errorText(rerun.error)}
            </p>
          ) : null}
        </footer>
      ) : null}
    </section>
  );
}
