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
import { LockKeyholeIcon, Maximize2Icon, SlidersHorizontalIcon } from "lucide-react";
import {
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
function sliceSummary(payload: CrystalBoxPayload): ReactNode {
  const { comparison, clock, meta, trust_badge } = payload;
  const groups = tableColumns(payload)
    .filter(({ column, code }) => column.role === "dimension" && !code)
    .map(({ column }) => column.title);
  const summary = dotted([
    ...(comparison ? [COMPARED[comparison.kind]] : []),
    clockSummary(clock, meta.clock_points),
    ...(trust_badge === "certified" ? [] : [TRUST[trust_badge].label]),
  ]);
  return (
    <>
      {groups.length > 0 && (
        <span className="group-has-[[data-stage=table],[data-stage=matrix]]/exhibit:sr-only">
          按{groups.join("、")}
          {summary && " · "}
        </span>
      )}
      {summary}
    </>
  );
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
  subtitle?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <section
      aria-label={`卡片 · ${title}`}
      className="@container/exhibit group/exhibit flex min-w-0 scroll-mt-4 flex-col rounded-2xl border border-hairline bg-page"
      data-exhibit={run_id}
      tabIndex={-1}
    >
      <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 px-3 pt-3 pb-2 @xs/exhibit:px-4">
        <h3
          className="wrap-anywhere text-pretty font-medium text-heading text-ink leading-6"
          title={title}
        >
          {title}
        </h3>
        {subtitle ? (
          <p
            className="col-span-full row-start-2 mt-0.5 wrap-anywhere text-caption text-ink-2 tabular-nums"
            data-exhibit-slice
          >
            {subtitle}
          </p>
        ) : null}
        {actions ? (
          <div className="col-start-2 row-start-1 -mr-1 flex items-center gap-0.5 text-ink-2">
            {actions}
          </div>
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
  grouped,
  card,
  payload,
  stale,
  host,
}: {
  card: TurnCard;
  grouped: boolean;
  payload: CrystalBoxPayload;
  stale: boolean;
  host: BriefHost;
}): ReactElement {
  const body = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || grouped || typeof ResizeObserver === "undefined") return;
    const measure = () => setNarrow(node.clientWidth < 480);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [grouped]);
  const compact = grouped || narrow;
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
            <div className="flex items-center opacity-0 transition-opacity group-hover/exhibit:opacity-100 group-focus-within/exhibit:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
              <div className="flex items-center" ref={setTools} />
              <TileCaliber payload={payload} host={definitionHost(payload.run_id)} />
            </div>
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
            <Magpie.IconButton
              label={`放大查看：${payload.title}`}
              className="text-secondary"
              icon={<Maximize2Icon />}
              onClick={() => setExpanded(true)}
            />
          </div>
          <Magpie.IconButton
            icon={<SlidersHorizontalIcon />}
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
      <div
        ref={body}
        className={`flex max-h-[min(28rem,65dvh)] min-w-0 flex-col overflow-auto px-3 pb-3 @xs/exhibit:px-4 ${compact ? "has-[[data-slot=chart-canvas]]:h-72" : "has-[[data-slot=chart-canvas]]:h-96"}`}
      >
        <LiveCard
          controls={false}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onVisitChange={(next) => {
            setExpanded(false);
            host.inspect(next.payload.run_id, next);
          }}
          tools={tools}
          variant={compact ? "compact" : "standard"}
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
export function ExhibitCard({
  card,
  host,
  grouped = false,
}: {
  card: TurnCard;
  host: BriefHost;
  grouped?: boolean;
}): ReactElement {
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
    <QueryExhibit grouped={grouped} card={card} host={host} payload={payload} stale={stale} />
  );
}
