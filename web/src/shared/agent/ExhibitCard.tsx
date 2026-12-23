import {
  type AttributionPayload,
  type CardPayload,
  type CrystalBoxPayload,
  dotted,
  isAttribution,
  type QueryComparisonKind,
} from "@pa/kernel/protocol";
import type { AgentCard } from "@pa/server/console-protocol";
import {
  AttributionPanel,
  type CardHighlightCell,
  clockSummary,
  tableColumns,
  TileCaliber,
  TRUST,
} from "@pa/result-view";
import { LockKeyholeIcon, Maximize2Icon } from "lucide-react";
import { memo, type ReactElement, type ReactNode, useState } from "react";
import { cn } from "#/lib/cn";
import { errorText } from "#/lib/errors";
import { useRerunCardMutation } from "#/queries";
import { LiveCard } from "#/shared/LiveCard";
import { Button } from "#/ui/index";
import type { BriefHost } from "./brief_host";
import { EVIDENCE_MARK } from "./EvidenceBadge";
import { describeCell, useEvidenceLink } from "./evidence_link";

type Shown = Extract<AgentCard, { unavailable: false }>;

const COMPARED: Record<QueryComparisonKind, string> = {
  yoy: "同比",
  mom: "环比",
  baseline: "对比官方",
  peer: "对比筛选",
  latest: "版本对比",
  run: "对比历史运行",
};

/** What tells apart two exhibits of one metric: its grouping, its comparison and its clock. */
function sliceSummary(payload: CrystalBoxPayload): string {
  const { comparison, clock, meta, trust_badge } = payload;
  const groups = tableColumns(payload)
    .filter(({ column, code }) => column.role === "dimension" && !code)
    .map(({ column }) => column.title);
  return dotted([
    ...(groups.length ? [`按${groups.join("、")}`] : []),
    ...(comparison ? [COMPARED[comparison.kind]] : []),
    clockSummary(clock, meta.clock_points),
    ...(trust_badge === "certified" ? [] : [TRUST[trust_badge].label]),
  ]);
}

/** The evidence of this exhibit while the prose, or a click in it, singles it out. */
function useSingledOut(evidenceId: string) {
  const { active } = useEvidenceLink();
  return active?.evidence_id === evidenceId ? active : undefined;
}

/** Leaves the brief for the card. */
function OpenCardButton({
  label,
  hint,
  onClick,
}: {
  label: string;
  hint: string;
  onClick: () => void;
}): ReactElement {
  return (
    <Button className="text-secondary" onClick={onClick} size="xs" title={hint} variant="tertiary">
      {label}
    </Button>
  );
}

/** What every exhibit is framed in: the id prose cites it by, and the marks of being cited. */
function ExhibitFrame({
  evidenceId,
  payload,
  subtitle,
  actions,
  footer,
  children,
}: {
  evidenceId: string;
  payload: CardPayload;
  subtitle?: string;
  actions: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}): ReactElement {
  const { release, cited } = useEvidenceLink();
  const singled = useSingledOut(evidenceId);
  const highlighted = singled !== undefined;
  const place = singled?.cell && describeCell(payload, singled.cell);
  return (
    <section
      aria-label={`证据 ${evidenceId} · ${payload.title}`}
      className={cn(
        "group/exhibit flex min-w-0 scroll-my-6 flex-col rounded-xl border border-trans-10 bg-surface-primary outline-none transition-shadow",
        highlighted && "border-interactive-base shadow-focus-glow",
      )}
      data-exhibit={evidenceId}
      data-highlighted={highlighted || undefined}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) release();
      }}
      tabIndex={-1}
    >
      <header className="px-4 pt-3 pb-2">
        <div className="flex items-start gap-2">
          <h3
            className="min-w-0 truncate font-medium text-primary text-sm leading-5 pointer-coarse:line-clamp-2 pointer-coarse:whitespace-normal"
            title={payload.title}
          >
            {payload.title}
          </h3>
          {highlighted || cited(evidenceId) ? (
            <span
              className={cn(
                "mt-0.5",
                EVIDENCE_MARK,
                highlighted && "bg-blue-weaker text-blue-strong",
              )}
            >
              {evidenceId}
            </span>
          ) : null}
          <div className="relative -mr-2 ml-auto flex h-5 shrink-0 items-center">{actions}</div>
        </div>
        {/* The place of a cited figure takes the line of the slice, so that nothing moves. */}
        {place ? (
          <p className="truncate text-2xs text-blue-strong leading-5" data-bound-cell>
            {place}
          </p>
        ) : subtitle ? (
          <p
            className="truncate text-2xs text-secondary leading-5 tabular-nums"
            data-exhibit-slice
            title={subtitle}
          >
            {subtitle}
          </p>
        ) : null}
      </header>
      {children}
      {footer ? (
        <footer className="flex flex-wrap items-center gap-x-1 gap-y-1 px-4 pb-3 text-2xs text-secondary">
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
  highlightedCell,
  tools,
  expanded,
  onExpandedChange,
}: {
  payload: CrystalBoxPayload;
  host: BriefHost;
  /** Where the card shows its own switches. */
  tools: HTMLElement | null;
  highlightedCell: CardHighlightCell | undefined;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
}): ReactElement {
  return (
    <LiveCard
      controls={false}
      expanded={expanded}
      highlightedCell={highlightedCell}
      onExpandedChange={onExpandedChange}
      onPayloadChange={(next) => {
        onExpandedChange(false);
        host.inspect(next.run_id, next);
      }}
      payload={payload}
      tools={tools}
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
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const rerun = useRerunCardMutation();
  const highlightedCell = useSingledOut(evidenceId)?.cell;
  const { run_id } = payload;
  return (
    <ExhibitFrame
      actions={
        <>
          <div className="absolute top-0 right-full flex h-5 items-center bg-surface-primary pl-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/exhibit:opacity-100 has-data-popup-open:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:static pointer-coarse:h-auto pointer-coarse:pl-0 pointer-coarse:opacity-100">
            {payload.can_drilldown ? (
              <span
                aria-label="实名明细只有你能看到，AI 看不到"
                className="p-1 text-tertiary pointer-coarse:hidden"
                role="img"
                title="实名明细只有你能看到，AI 看不到"
              >
                <LockKeyholeIcon aria-hidden="true" className="size-3.5" />
              </span>
            ) : null}
            <div className="flex items-center" ref={setTools} />
            <TileCaliber payload={payload} />
            <Button
              aria-label={`放大查看：${payload.title}`}
              className="text-secondary pointer-coarse:hidden"
              onClick={() => setExpanded(true)}
              size="icon-xs"
              title="放大查看"
              variant="tertiary"
            >
              <Maximize2Icon aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
          <OpenCardButton
            hint="打开这张卡片，更换分组、时间或指标"
            label="调整"
            onClick={() => host.inspect(run_id, payload)}
          />
        </>
      }
      evidenceId={evidenceId}
      footer={
        stale ? (
          <>
            数据已更新，这里仍是当时的结果。
            <Button
              className="text-blue-strong"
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
              查看最新结果
            </Button>
            {rerun.error ? (
              <p className="w-full text-negative" role="alert">
                {errorText(rerun.error)}
              </p>
            ) : null}
          </>
        ) : null
      }
      payload={payload}
      subtitle={sliceSummary(payload)}
    >
      <div className="flex max-h-96 min-w-0 flex-col overflow-auto px-4 pb-3">
        <ExhibitView
          expanded={expanded}
          highlightedCell={highlightedCell}
          host={host}
          onExpandedChange={setExpanded}
          payload={payload}
          tools={tools}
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
        <OpenCardButton
          hint="打开被拆解的卡片"
          label="打开原卡片"
          onClick={() => host.inspect(payload.base_run_id)}
        />
      }
      evidenceId={evidenceId}
      footer={stale ? "数据已更新，这里仍是当时的拆解。" : null}
      payload={payload}
    >
      <div className="px-4 pt-1 pb-3">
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
