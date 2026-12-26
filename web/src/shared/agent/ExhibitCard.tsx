import {
  hasDrilldown,
  type AttributionPayload,
  type CrystalBoxPayload,
  dotted,
  isAttribution,
  type QueryComparisonKind,
} from "@pa/kernel/protocol";
import type { TurnCard } from "@pa/server/console-protocol";
import {
  AttributionPanel,
  cardVisit,
  clockSummary,
  tableColumns,
  TileCaliber,
  TRUST,
} from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import { LockKeyholeIcon, Maximize2Icon } from "lucide-react";
import { type ReactElement, type ReactNode, useMemo, useState } from "react";
import { errorText } from "#/lib/errors";
import { shownCardQueryOptions, useRerunCardMutation } from "#/queries";
import { definitionHost, LiveCard } from "#/shared/LiveCard";
import { LoadFailure } from "#/shared/LoadFailure";
import { Button, Magpie } from "#/ui/index";
import type { BriefHost } from "./brief_host";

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

/** Leaves the answer for the card. */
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
    <Button onClick={onClick} size="xs" title={hint}>
      {label}
    </Button>
  );
}

/** What every exhibit is framed in, also while its card is on the way. */
function ExhibitFrame({
  card: { run_id, title },
  subtitle,
  actions,
  footer,
  children,
}: {
  card: TurnCard;
  subtitle?: string;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-label={`卡片 · ${title}`}
      className="flex min-w-0 flex-col rounded-2xl border border-hairline bg-page"
      data-exhibit={run_id}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 px-4 pt-3 pb-2">
        <div className="min-w-0 flex-[1_1_11rem]">
          <h3 className="text-pretty font-medium text-heading text-ink leading-6" title={title}>
            {title}
          </h3>
          {subtitle ? (
            <p
              className="mt-0.5 wrap-anywhere text-caption text-ink-2 tabular-nums"
              data-exhibit-slice
            >
              {subtitle}
            </p>
          ) : null}
        </div>
        {actions ? (
          <div className="ml-auto flex flex-wrap items-center gap-1">{actions}</div>
        ) : null}
      </header>
      {children}
      {footer ? (
        <footer className="flex flex-wrap items-center gap-x-1 gap-y-1 px-4 pb-3 text-caption text-ink-2">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

function QueryExhibit({
  card,
  payload,
  stale,
  host,
}: {
  card: TurnCard;
  payload: CrystalBoxPayload;
  stale: boolean;
  host: BriefHost;
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const rerun = useRerunCardMutation();
  const visit = useMemo(() => cardVisit(payload), [payload]);
  const { run_id } = payload;
  return (
    <ExhibitFrame
      actions={
        <>
          <div className="flex items-center gap-0.5">
            {hasDrilldown(payload) ? (
              <span
                aria-label="实名明细只有你能看到，AI 看不到"
                className="p-1 text-ink-2"
                role="img"
                title="实名明细只有你能看到，AI 看不到"
              >
                <LockKeyholeIcon aria-hidden="true" className="size-3.5" />
              </span>
            ) : null}
            <div className="flex items-center" ref={setTools} />
            <TileCaliber payload={payload} host={definitionHost(payload.run_id)} />
            <Button
              aria-label={`放大查看：${payload.title}`}
              className="text-secondary"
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
            onClick={() => host.inspect(run_id, visit)}
          />
        </>
      }
      card={card}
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
                  { onSuccess: (next) => host.inspect(next.run_id, cardVisit(next)) },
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
      subtitle={sliceSummary(payload)}
    >
      <div className="flex max-h-96 min-w-0 flex-col overflow-auto px-4 pb-3">
        <LiveCard
          controls={false}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onVisitChange={(next) => {
            setExpanded(false);
            host.inspect(next.payload.run_id, next);
          }}
          tools={tools}
          variant="tile"
          visit={visit}
        />
      </div>
    </ExhibitFrame>
  );
}

function AttributionExhibit({
  card,
  payload,
  stale,
  host,
}: {
  card: TurnCard;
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
      card={card}
      footer={stale ? "数据已更新，这里仍是当时的拆解。" : null}
    >
      <div className="px-4 pt-1 pb-3">
        <AttributionPanel attribution={payload} />
      </div>
    </ExhibitFrame>
  );
}

/**
 * A card an answer shows, as it was in that turn. Nothing done to it changes it: every edit opens
 * the run it produced where cards are tuned.
 */
export function ExhibitCard({ card, host }: { card: TurnCard; host: BriefHost }): ReactElement {
  const { data, error, refetch } = useQuery(shownCardQueryOptions(card.run_id));
  if (error || !data)
    return (
      <ExhibitFrame card={card}>
        <div className="px-4 pb-4">
          {error ? (
            <LoadFailure error={error} retry={() => void refetch()} />
          ) : (
            <div className="flex flex-col gap-4 py-2 text-caption" role="status">
              <span className="sr-only">正在读取卡片</span>
              <Magpie.Skeleton className="mb-1 w-2/5" />
              {Array.from({ length: Math.min(5, card.row_count + 1) }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 只为尚未显示的表格占位
                <Magpie.Skeleton className="w-full" key={index} />
              ))}
            </div>
          )}
        </div>
      </ExhibitFrame>
    );
  const { payload, stale } = data;
  return isAttribution(payload) ? (
    <AttributionExhibit card={card} host={host} payload={payload} stale={stale} />
  ) : (
    <QueryExhibit card={card} host={host} payload={payload} stale={stale} />
  );
}
