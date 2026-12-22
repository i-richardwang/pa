import {
  type AttributionPayload,
  type CardPayload,
  type CrystalBoxPayload,
  isAttribution,
} from "@pa/kernel/protocol";
import { type AgentCard, TILE_ROWS } from "@pa/server/console-protocol";
import { AttributionPanel, clockSummary, TileCaliber, TRUST } from "@pa/result-view";
import { LockKeyholeIcon, Maximize2Icon, RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useRerunCardMutation } from "#/queries";
import { LiveCard } from "#/shared/LiveCard";
import { suggestTileSize } from "#/shared/saved_view";
import { Button } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { describeCell, useEvidenceLink } from "./evidence_link";

type Shown = Extract<AgentCard, { unavailable: false }>;

/** What every exhibit is framed in: the id prose cites it by, and the marks of being cited. */
function ExhibitFrame({
  evidenceId,
  payload,
  actions,
  footer,
  children,
}: {
  evidenceId: string;
  payload: CardPayload;
  actions: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { active, release } = useEvidenceLink();
  const highlighted = active?.evidence_id === evidenceId;
  const place = highlighted && active.cell ? describeCell(payload, active.cell) : undefined;
  const { label, dot } = TRUST[payload.trust_badge];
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
        {actions}
      </header>
      {place ? (
        <p
          className="mx-3.5 mb-1.5 self-start rounded-full bg-blue-weaker px-2.5 py-0.5 text-2xs text-blue-strong dark:text-blue-base"
          data-bound-cell
        >
          {place}
        </p>
      ) : null}
      {children}
      {footer ? (
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-trans-10 border-t px-3.5 py-1.5 text-2xs text-secondary">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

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

function QueryExhibit({
  evidenceId,
  payload,
  stale,
  host,
}: {
  evidenceId: string;
  payload: CrystalBoxPayload;
  stale: boolean;
  host: BriefHost;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const rerun = useRerunCardMutation();
  const { run_id } = payload;
  const compact = suggestTileSize(payload).h === TILE_ROWS.compact;
  return (
    <ExhibitFrame
      actions={
        <>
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
        </>
      }
      evidenceId={evidenceId}
      footer={
        stale || payload.can_drilldown ? (
          <>
            {payload.can_drilldown ? (
              <span className="inline-flex items-center gap-1">
                <LockKeyholeIcon aria-hidden="true" className="size-3" />
                实名明细 · AI 不可见
              </span>
            ) : null}
            {stale ? (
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
          </>
        ) : null
      }
      payload={payload}
    >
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
    </ExhibitFrame>
  );
}

function AttributionExhibit({
  evidenceId,
  payload,
  stale,
  host,
}: {
  evidenceId: string;
  payload: AttributionPayload;
  stale: boolean;
  host: BriefHost;
}): ReactElement {
  return (
    <ExhibitFrame
      actions={
        <Button onClick={() => host.inspect(payload.base_run_id)} size="xs" variant="tertiary">
          <SlidersHorizontalIcon aria-hidden="true" className="size-3.5" />
          打开原卡片
        </Button>
      }
      evidenceId={evidenceId}
      footer={stale ? "数据版本已更新，这里仍是引用时的拆解。" : null}
      payload={payload}
    >
      <div className="px-3.5 pt-1 pb-3">
        <AttributionPanel attribution={payload} />
      </div>
    </ExhibitFrame>
  );
}

/**
 * A card the brief presents, as it was when the turn cited it. Nothing done to it changes it: every
 * edit opens the run it produced where cards are tuned.
 */
export function ExhibitCard({
  card: { payload, stale_publication: stale = false },
  ...exhibit
}: {
  evidenceId: string;
  card: Shown;
  host: BriefHost;
}): ReactElement {
  return isAttribution(payload) ? (
    <AttributionExhibit {...exhibit} payload={payload} stale={stale} />
  ) : (
    <QueryExhibit {...exhibit} payload={payload} stale={stale} />
  );
}
