import {
  columnDrilldown,
  hasDrilldown,
  recordBlockReason,
  type AttributionPayload,
  type CrystalBoxPayload,
  dotted,
  isAttribution,
  type QueryComparisonKind,
} from "@pa/kernel/protocol";
import type { RecordCell, TurnCard } from "@pa/server/console-protocol";
import {
  type SaveSource,
  AttributionPanel,
  RECORD_BLOCK_TEXT,
  RecordConditions,
  recordLabel,
  clockSummary,
  tableColumns,
  TileCaliber,
  TRUST,
} from "@pa/result-view";
import { useQuery } from "@tanstack/react-query";
import {
  BookmarkPlusIcon,
  LayoutDashboardIcon,
  ChevronDownIcon,
  LockKeyholeIcon,
  Maximize2Icon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { errorText } from "#/lib/errors";
import { fetchAttribution, shownCardQueryOptions, useRerunCardMutation } from "#/queries";
import { definitionHost } from "#/shared/definition_host";
import { ReadingLiveCard, useReadingExport } from "#/shared/ReadingLiveCard";
import { drillContextLabel, RecordsView } from "#/shared/RecordsSheet";
import { LoadFailure } from "#/shared/LoadFailure";
import { PinToBoardDialog } from "#/shared/PinToBoardDialog";
import { SaveArtifactDialog } from "#/shared/SaveArtifactDialog";
import {
  useObjectOverlay,
  Button,
  Menu,
  MenuPopup,
  MenuTrigger,
  MenuItem,
  IconButton,
  Skeleton,
} from "#/ui/index";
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

function StaleResult({ host, run_id }: { host: BriefHost; run_id: string }) {
  const rerun = useRerunCardMutation();
  return (
    <>
      数据已更新，这里仍是当时的结果。
      <Button
        className="text-blue-strong"
        loading={rerun.isPending}
        onClick={() =>
          rerun.mutate(
            { input: { run_id, pin_mode: "latest" } },
            { onSuccess: (next) => host.inspect(next.run_id) },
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
  );
}

function RecordSection({
  payload,
  cell,
  multiple,
}: {
  payload: CrystalBoxPayload;
  cell: RecordCell;
  multiple: boolean;
}): ReactElement {
  const [open, setOpen] = useState(true);
  const target = { payload, cell };
  const blocked = recordBlockReason(payload, cell.measure, cell.row);
  const title = recordLabel(columnDrilldown(payload, cell.measure));
  const context = drillContextLabel(target);
  const label = multiple ? dotted([title, context]) : title;
  return (
    <section
      data-inline-records
      aria-label={label}
      className="flex min-w-0 flex-col border-t border-hairline pt-2"
    >
      <div className="px-3 pb-2 @xs/exhibit:px-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="inline-flex items-center gap-1 text-sm font-medium">
              <LockKeyholeIcon aria-hidden="true" className="size-3.5 text-ink-2" />
              {title}
            </span>
            <span className="wrap-anywhere text-caption text-ink-2 tabular-nums">{context}</span>
          </div>
          {!blocked && (
            <Button
              variant="tertiary-subtle"
              size="xs"
              aria-expanded={open}
              aria-label={`${open ? "收起" : "展开"}${label}`}
              onClick={() => setOpen(!open)}
            >
              {open ? "收起" : "展开"}
              <ChevronDownIcon aria-hidden="true" className={open ? "rotate-180" : undefined} />
            </Button>
          )}
        </div>
        {blocked ? (
          <p className="text-caption text-ink-2">{RECORD_BLOCK_TEXT[blocked]}</p>
        ) : (
          <RecordConditions payload={payload} measure={cell.measure} inline />
        )}
      </div>
      {!blocked && open && <RecordsView inline target={target} />}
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
  const [saving, setSaving] = useState<{ kind: "view" | "board"; source: SaveSource } | null>(null);
  const { shown, overlay } = useObjectOverlay(saving, () =>
    setSaving((current) => (current === saving ? null : current)),
  );
  const compact = grouped || narrow;
  const [expanded, setExpanded] = useState(false);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const { exportCsv } = useReadingExport();
  const { run_id } = payload;
  // The card footer already explains freshness. Keep restrictions a refresh cannot fix.
  const cells = (card.records ?? []).filter(({ measure, row }) => {
    if (!stale) return true;
    const reason = recordBlockReason(payload, measure, row);
    return reason && reason !== "stale";
  });
  const covered =
    payload.rows.length === 1 &&
    payload.columns.every(
      (c) => c.role !== "measure" || cells.some((cell) => cell.measure === c.key && cell.row === 0),
    );
  const inspect = () => {
    setExpanded(false);
    host.inspect(run_id);
  };
  return (
    <ExhibitFrame
      actions={
        <>
          <div className="flex items-center gap-0.5">
            <div className="flex items-center" ref={setTools} />
            <div className="flex items-center opacity-0 transition-opacity group-hover/exhibit:opacity-100 group-focus-within/exhibit:opacity-100 has-[[aria-expanded=true]]:opacity-100 pointer-coarse:opacity-100">
              <TileCaliber payload={payload} host={definitionHost(payload.run_id)} />
            </div>
            <IconButton
              label={`放大查看：${payload.title}`}
              className="text-secondary"
              icon={<Maximize2Icon />}
              onClick={() => setExpanded(true)}
            />
          </div>
          <IconButton icon={<SlidersHorizontalIcon />} label="在探索中调整" onClick={inspect} />
        </>
      }
      card={card}
      footer={
        stale ? (
          <StaleResult host={host} run_id={run_id} />
        ) : !cells.length && hasDrilldown(payload) ? (
          <span className="text-micro text-secondary">AI 看不到实名明细</span>
        ) : null
      }
      subtitle={sliceSummary(payload)}
    >
      <div
        ref={body}
        className={`flex max-h-[min(28rem,65dvh)] min-w-0 flex-col overflow-auto px-3 pb-3 @xs/exhibit:px-4 ${compact ? "has-[[data-slot=chart-canvas]]:h-72" : "has-[[data-slot=chart-canvas]]:h-96"}`}
      >
        <ReadingLiveCard
          saveAction={
            card.view_unsupported
              ? undefined
              : (source) => (
                  <Menu>
                    <MenuTrigger
                      render={<IconButton label="保存这张卡片" icon={<BookmarkPlusIcon />} />}
                    />
                    <MenuPopup align="end" aria-label="保存这张卡片">
                      <MenuItem
                        icon={<BookmarkPlusIcon />}
                        onClick={() => setSaving({ kind: "view", source })}
                      >
                        存为视图
                      </MenuItem>
                      <MenuItem
                        icon={<LayoutDashboardIcon />}
                        onClick={() => setSaving({ kind: "board", source })}
                      >
                        添加到看板
                      </MenuItem>
                    </MenuPopup>
                  </Menu>
                )
          }
          allowDrilldown={expanded || !covered}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onExplore={inspect}
          exportCsv={() => exportCsv(run_id)}
          tools={tools}
          frame={compact ? "compact" : "standard"}
          payload={payload}
        />
      </div>
      {shown?.kind === "view" && (
        <SaveArtifactDialog payload={payload} saveSource={shown.source} overlay={overlay} />
      )}
      {shown?.kind === "board" && (
        <PinToBoardDialog
          payload={payload}
          saveSource={shown.source}
          overlay={overlay}
          onOpenBoard={(id) => host.navigate(`/boards/${encodeURIComponent(id)}`)}
        />
      )}
      {cells.map((cell) => (
        <RecordSection
          key={`${cell.measure}:${cell.row}`}
          payload={payload}
          cell={cell}
          multiple={cells.length > 1}
        />
      ))}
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
        <AttributionPanel
          attribution={payload}
          explain={(input, signal) =>
            fetchAttribution({ run_id: payload.base_run_id, ...input }, signal)
          }
        />
      </div>
    </ExhibitFrame>
  );
}

type ExhibitProps = {
  card: TurnCard;
  host: BriefHost;
  grouped?: boolean;
};

export function ExhibitCard(props: ExhibitProps): ReactElement {
  const { run_id, records } = props.card;
  // 同轮汇总转为名单时重新核验权限，后续追加读数保留已展开或收起的名单。
  return <AdmittedExhibit key={`${run_id}:${!!records?.length}`} {...props} />;
}

function AdmittedExhibit({ card, host, grouped = false }: ExhibitProps): ReactElement {
  const { data, error, refetch, isFetchedAfterMount } = useQuery({
    ...shownCardQueryOptions(card.run_id),
    ...(card.records && { refetchOnMount: "always" as const }),
  });
  if (error || !data || (card.records && !isFetchedAfterMount))
    return (
      <ExhibitFrame card={card}>
        <div className="px-4 pb-4">
          {error ? (
            <LoadFailure error={error} retry={() => void refetch()} />
          ) : (
            <div className="flex flex-col gap-4 py-2 text-caption" role="status">
              <span className="sr-only">正在读取卡片</span>
              <Skeleton className="mb-1 w-2/5" />
              {Array.from({ length: Math.min(5, card.row_count + 1) }, (_, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: 只为尚未显示的表格占位
                <Skeleton className="w-full" key={index} />
              ))}
            </div>
          )}
        </div>
      </ExhibitFrame>
    );
  const { payload, stale } = data;
  if (isAttribution(payload))
    return <AttributionExhibit card={card} host={host} payload={payload} stale={stale} />;
  return <QueryExhibit grouped={grouped} card={card} host={host} payload={payload} stale={stale} />;
}
